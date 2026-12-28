/**
 * JOBVERSE MVP - Reports.gs
 * One set of numbers, worked out from the sheet: the Reports page asks for any
 * period (dashReport), and runDailyReport (07:00 trigger) emails yesterday's.
 * Weekly and monthly can be run by hand or given their own triggers.
 *
 * Two questions are kept apart, because mixing them gives nonsense rates:
 *  - activity: what happened in the period, each thing by the date it happened
 *  - sent: of the jobs sent in the period, how far each one has got since
 *    (so the rates can't pass 100%)
 *
 * A job tried more than once counts once: its attempts are grouped.
 */

function runDailyReport() { buildReport_('Daily', 1); }
function runWeeklyReport() { buildReport_('Weekly', 7); }
function runMonthlyReport() { buildReport_('Monthly', 30); }

var REPORT_DAY_MS_ = 24 * 60 * 60 * 1000;

/** Live numbers for the Reports page. from and to are yyyy-MM-dd, both included. */
function dashReport(key, from, to) {
  requireDashAccess_(key);
  var start = reportDay_(from), end = reportDay_(to);
  if (!start || !end || end < start) throw new Error('Pick a start date on or before the end date');
  end.setDate(end.getDate() + 1);
  // Working a period out reads every application (often 15-20 seconds). The answer is kept for
  // everyone until the data changes (dash:gen moves on every logged action, see Cache.js) or 10 minutes pass.
  var cache = CacheService.getScriptCache(), gen = '', ckey = '';
  try { gen = cache.get('dash:gen') || ''; ckey = 'report:' + from + ':' + to + ':' + gen; } catch (ignored) {}
  if (ckey) {
    try { var hit = cache.get(ckey); if (hit) return JSON.parse(hit); } catch (ignored) {}
  }
  var metrics = reportMetrics_(start.getTime(), end.getTime());
  if (ckey) { try { cache.put(ckey, JSON.stringify(metrics), 600); } catch (ignored) { /* too big to keep */ } }
  return metrics;
}

/** Midnight of a yyyy-MM-dd day in the script's time zone, or null. */
function reportDay_(iso) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

function pct_(part, whole) { return whole ? Math.round(100 * part / whole) : 0; }

function median_(numbers) {
  if (!numbers.length) return 0;
  var s = numbers.slice().sort(function (a, b) { return a - b; }), mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Each job once, however many attempts it took: { candidateId, startedMs, latest, sent }. */
function reportJobs_(apps) {
  var jobs = {};
  apps.slice().sort(function (a, b) { return toEpochMs_(a.CreatedAt) - toEpochMs_(b.CreatedAt); }).forEach(function (a) {
    var key = a.CandidateID + '|' + (prospectJobKey_(a.Company, a.JobTitle) || normaliseJobKey_(a.JobURL, a.Company, a.JobTitle));
    var job = jobs[key] || (jobs[key] = { candidateId: a.CandidateID, startedMs: toEpochMs_(a.CreatedAt), latest: a, sent: null });
    if (a.Status !== 'Retried' && a.Status !== 'Reset') job.latest = a;
    // SubmittedAt is only ever written when the employer got it, so it counts even if the
    // status was later overwritten (a page after the submission re-requesting review, a late decision)
    if (a.Status === 'Submitted' || toEpochMs_(a.SubmittedAt)) job.sent = a;
  });
  return Object.keys(jobs).map(function (k) { return jobs[k]; });
}

/** A reason a filled application was left for a person, as one of a few causes. */
function personCause_(item) {
  var label = String(item.label || ''), why = String(item.reason || '');
  if (/^Screenshot check/.test(label)) return 'Screenshot check raised something';
  if (/AI was unavailable/i.test(why)) return 'AI service failed';
  if (/AI could not|AI requested|AI gave/i.test(why)) return 'AI could not answer a required question';
  if (/box not ticked/i.test(why)) return 'Required box not ticked';
  if (/required|unanswered|no option/i.test(why)) return 'Required question left blank';
  if (/upload|attach|document/i.test(why)) return 'CV or letter upload';
  if (/phone|country code/i.test(why)) return 'Phone number';
  if (/did not move/i.test(why)) return 'Form would not move to the next step';
  if (/password/i.test(why)) return 'Site password';
  if (/invalid/i.test(why)) return 'Form showed an error';
  return 'Other';
}

/** Why a job stopped before reaching a filled form. */
function stoppedCause_(note) {
  var n = String(note || '');
  if (/^apply by email/i.test(n)) return 'Applies by email - send it by hand';
  if (/captcha|security check/i.test(n)) return 'CAPTCHA or security check';
  if (/account|sign.?(in|up)|log.?in|password|verif/i.test(n)) return 'Account or sign-in';
  if (/vpn|country|region/i.test(n)) return 'Blocked by location';
  if (/form/i.test(n)) return 'Could not find the application form';
  return 'Other';
}

/** { cause: count } as a list, biggest first. */
function causeList_(counts) {
  return Object.keys(counts).map(function (k) { return { cause: k, count: counts[k] }; })
    .sort(function (a, b) { return b.count - a.count; });
}

function reportMetrics_(fromMs, toMs) {
  var now = Date.now();
  var inPeriod = function (ms) { return ms >= fromMs && ms < toMs; };
  var tz = Session.getScriptTimeZone();
  var day = function (ms) { return Utilities.formatDate(new Date(ms), tz, 'yyyy-MM-dd'); };

  var apps = readRows_('Applications', ['ApplicationID', 'CandidateID', 'Company', 'JobTitle', 'JobURL', 'Status',
    'CreatedAt', 'SubmittedAt', 'Outcome', 'InterviewDate', 'OfferDate', 'RejectedDate']);
  // Results recorded before OfferDate and RejectedDate existed are dated by the follow-up that closed
  var closedAt = {};
  readRows_('FollowUps', ['ApplicationID', 'Outcome', 'ClosedAt']).forEach(function (f) {
    if (f.ApplicationID && f.ClosedAt) closedAt[f.ApplicationID + '|' + f.Outcome] = toEpochMs_(f.ClosedAt);
  });
  var stages = function (a) {
    var o = String(a.Outcome || ''), id = a.ApplicationID;
    var dated = {
      interview: toEpochMs_(a.InterviewDate) || closedAt[id + '|Interview'] || 0,
      offer: toEpochMs_(a.OfferDate) || closedAt[id + '|Offer'] || 0,
      rejected: toEpochMs_(a.RejectedDate) || closedAt[id + '|Rejected'] || 0
    };
    return {
      dated: dated,
      interview: !!dated.interview || /interview/i.test(o),
      offer: !!dated.offer || /offer/i.test(o),
      rejected: !!dated.rejected || /reject/i.test(o)
    };
  };

  var names = {};
  readRows_('Candidates', ['CandidateID', 'FullName']).forEach(function (c) { names[c.CandidateID] = c.FullName || c.CandidateID; });
  var people = {};
  var person = function (id) {
    return people[id] || (people[id] = { id: id, name: names[id] || id, submitted: 0, interviews: 0, offers: 0 });
  };

  var jobs = reportJobs_(apps);

  // Activity: each thing on the day it happened
  var activity = { submitted: 0, interviews: 0, offers: 0, rejections: 0, undated_results: 0 };
  var sentJobs = [];
  jobs.forEach(function (j) {
    if (!j.sent) return;
    var sentMs = toEpochMs_(j.sent.SubmittedAt) || toEpochMs_(j.sent.CreatedAt);
    var s = stages(j.sent);
    if (inPeriod(sentMs)) {
      activity.submitted++;
      person(j.candidateId).submitted++;
      sentJobs.push({ sentMs: sentMs, stages: s });
    }
    if (inPeriod(s.dated.interview)) { activity.interviews++; person(j.candidateId).interviews++; }
    if (inPeriod(s.dated.offer)) { activity.offers++; person(j.candidateId).offers++; }
    if (inPeriod(s.dated.rejected)) activity.rejections++;
    if ((s.interview && !s.dated.interview) || (s.offer && !s.dated.offer) || (s.rejected && !s.dated.rejected)) activity.undated_results++;
  });

  // Sent: how far those jobs have got since
  var followUpDays = parseInt(getConfig_('FOLLOWUP_DAYS_AFTER_SUBMIT') || '7', 10);
  var count = function (test) { return sentJobs.filter(test).length; };
  var sent = {
    jobs: sentJobs.length,
    interviews: count(function (j) { return j.stages.interview; }),
    offers: count(function (j) { return j.stages.offer; }),
    rejected: count(function (j) { return j.stages.rejected; }),
    no_result_yet: count(function (j) { return !j.stages.interview && !j.stages.offer && !j.stages.rejected; }),
    // Sent too recently for silence to mean anything
    too_early: count(function (j) {
      return !j.stages.interview && !j.stages.offer && !j.stages.rejected && now - j.sentMs < followUpDays * REPORT_DAY_MS_;
    }),
    too_early_days: followUpDays
  };
  sent.interview_rate_pct = pct_(sent.interviews, sent.jobs);
  sent.offer_rate_pct = pct_(sent.offers, sent.jobs);

  // Started: where the jobs first tried in the period stand now
  var started = { jobs: 0, sent: 0, in_progress: 0, not_sent: 0 };
  jobs.forEach(function (j) {
    if (!inPeriod(j.startedMs)) return;
    started.jobs++;
    if (j.sent) started.sent++;
    else if (/^(Failed|Error|Rejected|Dropped)$/.test(String(j.latest.Status))) started.not_sent++;
    else started.in_progress++;
  });
  started.sent_pct = pct_(started.sent, started.jobs);

  // Reviews: applications only, by when they were decided. An application with no real wait
  // (the review row was written at the moment of the decision) says nothing about review time.
  var status = {};
  apps.forEach(function (a) { status[a.ApplicationID] = a.Status; });
  var subs = readRows_('ReviewQueue', ['Type', 'Status', 'RefID', 'CreatedAt', 'DecidedAt', 'PersonReasons']).filter(function (t) { return t.Type === 'Submission'; });
  var waits = subs.filter(function (t) { return inPeriod(toEpochMs_(t.DecidedAt)); })
    .map(function (t) { return (toEpochMs_(t.DecidedAt) - toEpochMs_(t.CreatedAt)) / 60000; })
    .filter(function (m) { return m > 0; });
  var waiting = subs.filter(function (t) { return t.Status === 'Awaiting Human' && status[t.RefID] === 'Awaiting Review'; });
  var oldest = waiting.reduce(function (min, t) { return Math.min(min, toEpochMs_(t.CreatedAt) || now); }, now);
  var reviews = {
    decided: waits.length,
    median_minutes: Math.round(median_(waits)),
    waiting_now: waiting.length,
    oldest_waiting_minutes: waiting.length ? Math.round((now - oldest) / 60000) : 0
  };

  var prospects = readRows_('Prospects', ['FoundAt', 'Source', 'Status', 'Notes', 'ClaimedAt']);
  var jobsFound = prospects.filter(function (p) {
    return inPeriod(toEpochMs_(p.FoundAt)) && p.Source !== 'Retry';
  }).length;

  // Why a person was needed. Filled forms record their reasons at review; older reviews have none and aren't counted.
  var needed = { filled: 0, with_items: 0, clean_pct: 0, stopped: 0, causes: [], stopped_causes: [] };
  var causes = {}, stoppedCauses = {};
  subs.forEach(function (t) {
    if (!t.PersonReasons || !inPeriod(toEpochMs_(t.CreatedAt))) return;
    var items;
    try { items = JSON.parse(t.PersonReasons); } catch (e) { return; }
    needed.filled++;
    if (items.length) needed.with_items++;
    items.forEach(function (i) { var c = personCause_(i); causes[c] = (causes[c] || 0) + 1; });
  });
  needed.clean_pct = pct_(needed.filled - needed.with_items, needed.filled);
  prospects.forEach(function (p) {
    if (p.Status !== 'Needs Human - Extension' || /need a person before approval/.test(String(p.Notes || ''))) return;
    if (!inPeriod(toEpochMs_(p.ClaimedAt) || toEpochMs_(p.FoundAt))) return;
    needed.stopped++;
    var c = stoppedCause_(p.Notes);
    stoppedCauses[c] = (stoppedCauses[c] || 0) + 1;
  });
  needed.causes = causeList_(causes);
  needed.stopped_causes = causeList_(stoppedCauses);

  return {
    from: day(fromMs), to: day(toMs - 1), generated: now,
    activity: activity, sent: sent, started: started, reviews: reviews, people: needed, jobs_found: jobsFound,
    candidates: Object.keys(people).map(function (k) { return people[k]; })
      .sort(function (a, b) { return b.submitted - a.submitted || String(a.name).localeCompare(String(b.name)); })
  };
}

/** What each person on the team did (StaffActivity.gs). A problem there must never stop the report going out. */
function teamLines_(fromMs, toMs) {
  try { return staffActivityLines_(fromMs, toMs); }
  catch (e) { return ['', 'Team activity: could not be worked out (' + e.message + ')']; }
}

/** Whole days up to last midnight, so reports never overlap or miss anything whenever the trigger fires. */
function buildReport_(period, days) {
  var end = new Date(); end.setHours(0, 0, 0, 0);
  var start = new Date(end.getTime()); start.setDate(start.getDate() - days);
  var m = reportMetrics_(start.getTime(), end.getTime());

  var a = m.activity, s = m.sent, t = m.started, r = m.reviews;
  var summary = period + ' ' + m.from + (m.from === m.to ? '' : ' to ' + m.to) + ': ' + a.submitted + ' submitted, ' +
    a.interviews + ' interviews, ' + a.offers + ' offers, ' + a.rejections + ' rejections.';

  appendObject_('Reports', { GeneratedAt: new Date(), Period: period, MetricsJSON: JSON.stringify(m), Summary: summary });

  var emails = getConfig_('REPORT_EMAILS');
  if (emails) {
    var body = [summary, '',
      'Jobs started: ' + t.jobs + ' (' + t.sent + ' sent so far, ' + t.in_progress + ' still in progress, ' + t.not_sent + ' not sent)',
      'Jobs found: ' + m.jobs_found,
      'Applications reviewed: ' + r.decided + ', typical wait ' + r.median_minutes + ' min',
      'Waiting for review now: ' + r.waiting_now + (r.waiting_now ? ' (oldest ' + r.oldest_waiting_minutes + ' min)' : ''),
      'Filled with nothing left for a person: ' + m.people.clean_pct + '% of ' + m.people.filled + '. Stopped before the form: ' + m.people.stopped,
      '',
      'Of the ' + s.jobs + ' sent in this period: ' + s.interviews + ' interview (' + s.interview_rate_pct + '%), ' +
        s.offers + ' offer (' + s.offer_rate_pct + '%), ' + s.rejected + ' rejected, ' + s.no_result_yet + ' no result yet' +
        (s.too_early ? ' (' + s.too_early + ' sent under ' + s.too_early_days + ' days ago)' : ''),
      '', 'By candidate:'].concat(m.candidates.map(function (c) {
        return '- ' + c.name + ': ' + c.submitted + ' submitted, ' + c.interviews + ' interviews, ' + c.offers + ' offers';
      })).concat(teamLines_(start.getTime(), end.getTime())).concat(['', 'Any other period: the Reports and Staff activity pages in the dashboard.', 'Full data: ' + SpreadsheetApp.getActiveSpreadsheet().getUrl()]).join('\n');
    sendMailToList_(emails, '[Jobverse] ' + period + ' report', body);
  }
  logActivity_('system', 'report_generated', 'report', period, summary);
  return m;
}
