/**
 * JOBVERSE - LinkResolver.gs
 * Job boards list a job under their own link; the application is usually on
 * the employer's site. For each board Jobverse searches, this finds that page
 * from the board's own data - never by guessing at links on the page, where
 * other jobs' Apply buttons sit too:
 *
 *   Remotive  - the job's own "Apply for this position" button (its apply-modal block).
 *               No link there means the ad asks for an email instead.
 *   Reed      - the Reed API's externalUrl. None means the job is applied for on Reed itself.
 *   MyJobMag  - the ad's "Method of Application" section: a link, or an email address.
 *   Adzuna    - refuses automated visits (and some countries) outright, so its jobs are
 *               matched to the employer's own job board instead (Prospects.gs resolveToATS_).
 *
 * The board link stays the job's link (JobURL: boards ask to be credited, and it is how
 * duplicates are spotted); the employer's page goes in ApplyURL, where the extension starts.
 */

var BOARD_HOSTS_ = /(^|\.)(adzuna\.[a-z.]+|reed\.co\.uk|remotive\.com|myjobmag\.com|indeed\.[a-z.]+|totaljobs\.com|cv-library\.co\.uk|glassdoor\.[a-z.]+|jooble\.org|talent\.com|ziprecruiter\.[a-z.]+|simplyhired\.[a-z.]+|careerjet\.[a-z.]+|jobrapido\.com|whatjobs\.com)$/i;
var RESOLVE_UA_ = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
var EMAIL_RE_ = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig;

function linkHost_(url) {
  var m = String(url || '').match(/^https?:\/\/([^\/?#:]+)/i);
  return m ? m[1].toLowerCase() : '';
}

function isBoardHost_(host) { return BOARD_HOSTS_.test(String(host || '')); }

function boardOf_(url) {
  var h = linkHost_(url);
  if (/(^|\.)remotive\.com$/.test(h)) return 'remotive';
  if (/(^|\.)reed\.co\.uk$/.test(h)) return 'reed';
  if (/(^|\.)myjobmag\.com$/.test(h)) return 'myjobmag';
  return '';
}

function htmlText_(html) {
  return String(html || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}

/** An email address an ad asks applications to go to (not the board's own, not a placeholder). */
function applyEmail_(text, boardHost) {
  var found = String(text || '').match(EMAIL_RE_) || [];
  var board = String(boardHost || '').replace(/^www\./, '');
  for (var i = 0; i < found.length; i++) {
    var e = found[i].replace(/\.$/, '');
    if (board && e.toLowerCase().indexOf(board) > -1) continue;
    if (/example\.|sentry|wixpress|\.png$|\.jpg$/i.test(e)) continue;
    return e;
  }
  return '';
}

/** Remotive: the job's own apply button. */
function parseRemotive_(job, code, html) {
  if (code === 404 || code === 410) return { closed: true };
  var id = (String(job.url).match(/-(\d+)(?:[\/?#]|$)/) || [])[1];
  if (code !== 200 || !id) return {};
  var at = html.indexOf('id="apply-modal-action-' + id + '"');
  if (at < 0) return /no longer (available|accepting)|job (has )?expired|position (has been )?filled/i.test(htmlText_(html).slice(0, 20000)) ? { closed: true } : {};
  var block = html.slice(at, at + 2000);
  var href = (block.match(/<a\b[^>]*href="([^"]+)"/i) || [])[1];
  if (href && !/(^|\.)remotive\.com$/i.test(linkHost_(href))) return { applyUrl: href.replace(/&amp;/g, '&') };
  // No link: the ad says how to apply, usually by email. The description can sit in the page's
  // data (a script block), so the address is looked for in the raw page: a mailto: link first.
  var mailto = (html.match(/mailto:[^"'?\\\s>]+/gi) || []).map(function (m) { return m.slice(7); });
  var email = applyEmail_(mailto.join(' '), 'remotive.com') || applyEmail_(htmlText_(html), 'remotive.com');
  return email ? { email: email } : {};
}

/** MyJobMag: the "Method of Application" section. */
function parseMyJobMag_(job, code, html) {
  if (code === 404 || code === 410) return { closed: true };
  if (code !== 200) return {};
  var at = html.indexOf('id="application-method"');
  if (at < 0) return /this job has expired|no longer available/i.test(html) ? { closed: true } : {};
  var section = html.slice(at, at + 4000);
  var end = section.search(/<p style="clear:both|<h2\b(?![^>]*application-method)/i);
  if (end > 0) section = section.slice(0, end);
  var links = [], re = /<a\b[^>]*href="([^"]+)"/gi, m;
  while ((m = re.exec(section))) links.push(m[1].replace(/&amp;/g, '&'));
  var link = links.filter(function (u) { return /^https?:/i.test(u) && !/(^|\.)myjobmag\.com$/i.test(linkHost_(u)); })[0];
  if (link) return { applyUrl: link };
  var email = applyEmail_(htmlText_(section), 'myjobmag.com');
  return email ? { email: email } : {};
}

/** Reed API job details: externalUrl when the employer takes applications on its own site. */
function parseReed_(job, code, text) {
  if (code === 404 || code === 410) return { closed: true };
  if (code !== 200) return {};
  try {
    var d = JSON.parse(text);
    // Reed's own jobs come back with Reed's page as their "external" link
    if (d.externalUrl && !/(^|\.)reed\.co\.uk$/i.test(linkHost_(d.externalUrl))) return { applyUrl: String(d.externalUrl) };
    if (d.expirationDate && /^\d{2}\/\d{2}\/\d{4}$/.test(d.expirationDate)) {
      var p = d.expirationDate.split('/');
      if (new Date(+p[2], +p[1] - 1, +p[0], 23, 59) < new Date()) return { closed: true };
    }
    return { onBoard: 'Applied for on Reed itself (with the candidate\'s Reed account)' };
  } catch (e) { return {}; }
}

/** The request that finds a board job's application page, or null. */
function boardRequest_(job) {
  var board = boardOf_(job.url);
  if (board === 'reed') {
    var apiKey = getConfig_('REED_API_KEY');
    var id = (String(job.url).match(/\/(\d+)(?:[\/?#]|$)/) || [])[1];
    if (!apiKey || !id) return null;
    return { url: 'https://www.reed.co.uk/api/1.0/jobs/' + id, muteHttpExceptions: true,
      headers: { Authorization: 'Basic ' + Utilities.base64Encode(apiKey + ':') } };
  }
  if (board === 'remotive' || board === 'myjobmag') {
    return { url: job.url, muteHttpExceptions: true, followRedirects: true,
      headers: { 'User-Agent': RESOLVE_UA_, 'Accept': 'text/html', 'Accept-Language': 'en-GB,en;q=0.9' } };
  }
  return null;
}

/**
 * Finds the application page of every board job in `jobs` (Remotive, Reed, MyJobMag), a
 * batch of requests at a time. Each job gets what was found:
 *   applyUrl  - the employer's application page
 *   email     - the ad asks for applications by email, to this address
 *   closed    - the board says the job is gone
 *   onBoard   - applied for on the board itself (Reed's own applications)
 * Returns how many jobs it looked up.
 */
function resolveBoardLinks_(jobs) {
  var todo = (jobs || []).filter(function (j) { return j && j.url && !j.applyUrl && boardRequest_(j); });
  for (var start = 0; start < todo.length; start += 20) {
    var batch = todo.slice(start, start + 20);
    var responses;
    try { responses = UrlFetchApp.fetchAll(batch.map(boardRequest_)); }
    catch (e) { continue; } // one bad batch must not stop a search
    batch.forEach(function (job, i) {
      var r = responses[i], code = r.getResponseCode(), body = '';
      try { body = r.getContentText(); } catch (e) {}
      var board = boardOf_(job.url), found = {};
      try {
        found = board === 'reed' ? parseReed_(job, code, body)
          : board === 'remotive' ? parseRemotive_(job, code, body.slice(0, 600000))
          : parseMyJobMag_(job, code, body.slice(0, 600000));
      } catch (e) { found = {}; }
      Object.keys(found).forEach(function (k) { job[k] = found[k]; });
      job.resolvedBy = board;
    });
  }
  return todo.length;
}

/** Diagnostic: { urls: [...] } -> what each board link resolves to. */
function apiResolveLinks_(req) {
  var jobs = (req.urls || []).slice(0, 40).map(function (u) { return { url: u }; });
  resolveBoardLinks_(jobs);
  return jobs;
}

/**
 * Goes back over jobs found before this existed (still "Found - Manual Review"): board jobs
 * get their application page or a clear reason; links that were never on a board (Workable,
 * an employer's own site) become plain Found; recent Adzuna jobs are matched to the employer's
 * job board. Closed jobs are marked so. A slice at a time (Apps Script stops a run at 6 minutes):
 * { limit, adzunaDays } -> { looked, found, email, closed, stillManual, left }.
 */
function resolveManualReviewProspects_(limit, adzunaDays) {
  var started = Date.now();
  ensureProspectApplyColumn_();
  limit = Math.min(Number(limit) || 200, 400);
  var adzunaSince = Date.now() - (Number(adzunaDays) || 14) * 86400000;
  var rows = readRows_('Prospects', ['ProspectID', 'CandidateID', 'FoundAt', 'Company', 'JobTitle', 'JobURL', 'ApplyURL', 'Status', 'Notes'])
    .filter(function (p) {
      if (p.Status !== 'Found - Manual Review' || p.ApplyURL || !/^https?:/i.test(p.JobURL)) return false;
      if (/^Apply by email|^Check the location|could not find the employer\'s application page/.test(p.Notes)) return false; // already looked at, or waiting for a person
      if (isAdzunaLink_(p.JobURL)) return toEpochMs_(p.FoundAt) >= adzunaSince;
      return true;
    });
  var left = Math.max(0, rows.length - limit);
  rows = rows.slice(0, limit);
  var out = { looked: rows.length, found: 0, email: 0, closed: 0, stillManual: 0, left: left };

  var jobs = rows.map(function (p) { return { url: p.JobURL, company: p.Company, title: p.JobTitle, row: p }; });
  resolveBoardLinks_(jobs.filter(function (j) { return boardOf_(j.url); }));
  var companyCache = {};
  jobs.forEach(function (j) {
    if (Date.now() - started > 4.5 * 60 * 1000) { out.left++; return; }
    if (isAdzunaLink_(j.url)) {
      var cand = findRow_('Candidates', 'CandidateID', j.row.CandidateID, ['CandidateID', 'Location', 'PreferredLocations']);
      var hit = cand && resolveToATS_(j.company, j.title, companyCache, null, candidateWants_(cand));
      if (hit) j.applyUrl = hit.url;
    }
    var patch;
    if (j.closed) {
      patch = { Status: 'Skipped - Job Closed', Notes: 'The job board says this job has closed' };
      out.closed++;
    } else {
      var st = prospectStartStatus_(j);
      patch = { Status: st.status, Notes: st.notes, ApplyURL: j.applyUrl || '', ApplyEmail: j.email || '' };
      if (j.email) out.email++;
      else if (st.status === 'Found') out.found++;
      else out.stillManual++;
    }
    updateRow_('Prospects', j.row._row, patch);
  });
  logActivity_('system', 'prospect_links_resolved', 'prospect', '-', JSON.stringify(out));
  dashTouch_();
  return out;
}

function apiResolveProspectLinks_(req) { return resolveManualReviewProspects_(req.limit, req.adzunaDays); }

/**
 * Jobs an earlier run (or the first backfill) marked "Apply by email" become ordinary found jobs
 * with their address (ApplyEmail), so queueing one has Jobverse write the email (EmailApply.gs).
 * -> { updated }.
 */
function emailProspectsBackfill_() {
  ensureProspectApplyColumn_();
  var n = 0;
  readRows_('Prospects', ['ProspectID', 'Status', 'Notes', 'ApplyEmail']).forEach(function (p) {
    if (p.ApplyEmail || !/^(Found - Manual Review|Needs Human - Extension)$/.test(p.Status)) return;
    var m = String(p.Notes || '').match(/^Apply by email[^@]*?([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i);
    if (!m) return;
    var email = m[1].replace(/\.$/, '');
    updateRow_('Prospects', p._row, { Status: 'Found', ApplyEmail: email,
      Notes: 'Apply by email to ' + email + ': Jobverse writes the email with the CV and cover letter attached, for approval before it is sent.' });
    n++;
  });
  if (n) { logActivity_('system', 'prospect_email_backfill', 'prospect', '-', n + ' job(s) can now be applied for by email'); dashTouch_(); }
  return { updated: n };
}

function apiEmailProspectsBackfill_() { return emailProspectsBackfill_(); }
