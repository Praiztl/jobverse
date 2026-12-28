/**
 * JOBVERSE - NHSJobs.gs
 * A search of NHS Jobs for one candidate, on its own terms: the roles, places,
 * distance, pay bands, contract and working pattern chosen for them on the
 * Console's NHS jobs page - not whatever the general job search happens to
 * bring back. Uses NHS Jobs' official search feed (sourceNHSJobs_ in
 * Prospects.gs). Found vacancies go into Prospects marked Sector = NHS, with
 * their band, salary, closing date, place and NHS reference, and are applied
 * to like any other found job.
 *
 * A search can be saved on the candidate (Candidates.NHSSearch, JSON). A saved
 * search also runs every morning with the general job search.
 */

/** Agenda for Change pay bands, as NHS Jobs' feed names them. */
var NHS_BANDS_ = ['BAND_2', 'BAND_3', 'BAND_4', 'BAND_5', 'BAND_6', 'BAND_7', 'BAND_8A', 'BAND_8B', 'BAND_8C', 'BAND_8D', 'BAND_9'];
var NHS_CONTRACTS_ = ['Permanent', 'Fixed-Term', 'Bank'];
var NHS_PATTERNS_ = ['full-time', 'part-time'];
var NHS_SEARCH_MAX_FEEDS_ = 30;   // feed pages one search may ask for (each is quick; Apps Script stops a run at 6 minutes)
var NHS_LIST_MAX_ = 5;            // roles or places one search takes

/** The candidate's own answers NHS applications ask for, and what each covers. Blank ones are flagged on every application. */
var NHS_ANSWER_FIELDS_ = [
  ['NHSUnspentConvictions', 'Unspent criminal convictions', 'e.g. "No", or "Yes" followed by the details'],
  ['NHSFitnessToPractice', 'Fitness to practise', 'Any fitness to practise investigation or proceedings, e.g. "No"'],
  ['NHSDisabilityGIS', 'Guaranteed interview scheme', 'Whether to apply under the scheme, e.g. "No"'],
  ['NHSEthnicity', 'Ethnic group', 'Worded as NHS Jobs lists it, e.g. "White - Irish"'],
  ['NHSReligion', 'Religion or belief', 'Worded as NHS Jobs lists it, e.g. "Christianity" or "Prefer not to say"'],
  ['NHSSexualOrientation', 'Sexual orientation', 'Worded as NHS Jobs lists it, e.g. "Prefer not to say"'],
  ['NHSSocioEconomicBackground', 'Socio-economic background', 'Worded as NHS Jobs lists it'],
  ['NHSImmigrationStatus', 'UK immigration status', 'The status the candidate holds, e.g. "British citizen", "Indefinite leave to remain", "Health and Care Worker visa" or "Needs visa sponsorship"']
];

function nhsBandLabel_(code) {
  var m = String(code || '').match(/^BAND_(\w+)$/);
  return m ? 'Band ' + m[1].toLowerCase().replace(/^(\d)([a-d])$/, '$1$2') : '';
}

function splitList_(v) {
  return (Array.isArray(v) ? v : String(v || '').split(','))
    .map(function (s) { return String(s).trim(); }).filter(Boolean);
}

/*
 * NHS Jobs reads a place as a town, city or postcode: "UK" or "Germany" finds nothing at all. It only
 * lists jobs in England and Wales, so country-wide words mean "anywhere", and other countries are
 * left out (and the person told).
 */
var NHS_ANYWHERE_ = /^(uk|u\.k\.?|united kingdom|great britain|gb|britain|england|wales|england and wales|nationwide|national|anywhere|any|all|everywhere|remote|hybrid|flexible|united kingdom \(uk\))$/i;
var NHS_ABROAD_ = /^(scotland|northern ireland|ireland|republic of ireland|germany|france|spain|portugal|italy|netherlands|belgium|switzerland|austria|poland|sweden|norway|denmark|finland|europe|eu|usa|us|u\.s\.a?\.?|united states( of america)?|america|canada|australia|new zealand|nigeria|ghana|kenya|south africa|india|pakistan|philippines|uae|dubai|qatar|saudi arabia|singapore|worldwide|international|abroad|overseas)$/i;
function nhsPlaces_(list) {
  var out = { places: [], anywhere: false, abroad: [] };
  splitList_(list).forEach(function (p) {
    var t = p.replace(/\s+/g, ' ').trim();
    if (NHS_ANYWHERE_.test(t)) out.anywhere = true;
    else if (NHS_ABROAD_.test(t)) out.abroad.push(t);
    else out.places.push(t);
  });
  return out;
}
function nhsAbroadNote_(abroad) {
  return abroad && abroad.length ? 'NHS Jobs only lists jobs in England and Wales, so ' + abroad.join(', ') + ' ' +
    (abroad.length > 1 ? 'were' : 'was') + ' left out of the search.' : '';
}

/** Only what the feed understands, within limits; anything else is dropped rather than sent. */
function nhsCleanCriteria_(c) {
  c = c || {};
  var distance = parseInt(c.distance, 10);
  return {
    keywords: splitList_(c.keywords).slice(0, NHS_LIST_MAX_),
    locations: splitList_(c.locations).slice(0, NHS_LIST_MAX_),
    distance: distance > 0 && distance <= 200 ? distance : '',
    bands: splitList_(c.bands).filter(function (b) { return NHS_BANDS_.indexOf(b) > -1; }),
    contract: NHS_CONTRACTS_.indexOf(c.contract) > -1 ? c.contract : '',
    pattern: NHS_PATTERNS_.indexOf(c.pattern) > -1 ? c.pattern : '',
    loose: c.loose === true
  };
}

// Words that say nothing about the kind of job: "staff nurse" is about nursing, not about "staff"
var NHS_GENERIC_WORDS_ = /^(staff|senior|junior|band|nhs|team|lead|leader|manager|management|officer|worker|specialist|trainee|newly|qualified|registered|deputy|assistant|associate|head|principal|advanced|practitioner|clinical|community|the|and|of|in|for|to|a|an|with|or|job|jobs|role|post)$/;

function nhsRoot_(w) { return w.replace(/(ing|ers|er|es|s|e)$/, ''); }

/**
 * NHS Jobs' keyword search also returns jobs that merely mention a word somewhere ("staff" brings
 * back electricians and finance leads), after the real matches. A job is kept when its title has a
 * core word of one of the searched roles - or, for a role made only of generic words, all of them.
 */
function nhsTitleMatches_(title, keywords) {
  var t = String(title || '').toLowerCase();
  return keywords.some(function (k) {
    var words = String(k).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    var core = words.filter(function (w) { return !NHS_GENERIC_WORDS_.test(w); });
    var need = core.length ? core : words;
    var has = function (w) { return t.indexOf(nhsRoot_(w)) > -1; };
    return core.length ? need.some(has) : need.every(has);
  });
}

/**
 * The search to run: the one given, else the candidate's saved one, with their
 * preferred roles and places filling in for any left empty.
 */
function nhsSearchCriteria_(cand, given) {
  var saved = null;
  try { saved = cand.NHSSearch ? JSON.parse(cand.NHSSearch) : null; } catch (e) { saved = null; }
  var c = nhsCleanCriteria_(given || saved || {});
  if (!c.keywords.length) c.keywords = splitList_(cand.PreferredRoles).slice(0, 3);
  // Places as NHS Jobs understands them: "UK" means anywhere (and doesn't fall back to the
  // candidate's preferred places), other countries are left out
  var typed = nhsPlaces_(c.locations);
  var anywhere = typed.anywhere;
  c.abroad = typed.abroad;
  c.locations = typed.places;
  if (!c.locations.length && !typed.anywhere) {
    var pref = nhsPlaces_(candidatePlaces_(cand).slice(0, 3));
    c.locations = pref.places;
    anywhere = pref.anywhere;
    pref.abroad.forEach(function (a) { if (c.abroad.indexOf(a) === -1) c.abroad.push(a); });
  }
  // Only places outside England and Wales: searching with no place would list every NHS job there
  c.outsideNHS = !c.locations.length && !anywhere && c.abroad.length > 0;
  return c;
}

/*
 * WHY THE EXTENSION RUNS THE SEARCH: NHS Jobs' feed answers 403 to Google's servers (it turns
 * them away by network address), so Apps Script can't search it. A search is put on a short
 * list here; the Chrome extension (background.js runNHSSearches) takes it within a minute, asks
 * NHS Jobs from the staff member's own connection, and sends the vacancies back to be filtered
 * and saved here. Kept in a script property: a handful of entries, newest last.
 */
var NHS_SEARCH_QUEUE_KEY_ = 'NHS_SEARCH_QUEUE';
var NHS_SEARCH_CLAIM_MS_ = 10 * 60000;  // a Chrome that took a search and went quiet: another may take it
var NHS_SEARCH_KEEP_DONE_ = 20;

function nhsQueue_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(NHS_SEARCH_QUEUE_KEY_) || '[]'); }
  catch (e) { return []; }
}
function saveNHSQueue_(q) {
  // Every search still to run, and the most recent finished ones (the Console reads their results)
  var open = q.filter(function (e) { return e.status !== 'done'; });
  // Newest kept by when they finished, not by position: an entry that was waiting sits before older
  // finished ones, and trimming by position dropped every search the moment it finished
  var done = q.filter(function (e) { return e.status === 'done'; })
    .sort(function (a, b) { return (a.doneAt || a.at || 0) - (b.doneAt || b.at || 0); }).slice(-NHS_SEARCH_KEEP_DONE_);
  PropertiesService.getScriptProperties().setProperty(NHS_SEARCH_QUEUE_KEY_, JSON.stringify(open.concat(done)));
}
function withNHSQueue_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { var q = nhsQueue_(); var out = fn(q); saveNHSQueue_(q); return out; } finally { lock.releaseLock(); }
}

/**
 * Puts a search on the list. criteria = the search to run, or null for the candidate's saved one.
 * The same search already waiting for the candidate is reused, not added twice.
 */
function requestNHSSearch_(candidateId, criteria, by) {
  return withNHSQueue_(function (q) {
    var key = JSON.stringify(criteria || null);
    var same = q.filter(function (e) { return e.cand === candidateId && e.status !== 'done' && JSON.stringify(e.criteria || null) === key; })[0];
    if (same) return same;
    var entry = { id: newId_('NHSQ'), cand: candidateId, criteria: criteria || null, by: by || '', at: Date.now(), status: 'waiting' };
    q.push(entry);
    return entry;
  });
}

/** The feed searches one NHS search is made of: each role x place x band, at most NHS_SEARCH_MAX_FEEDS_ / 2 of them. */
function nhsSearchPlan_(c) {
  if (c.outsideNHS) return { plan: [], stoppedEarly: false, wanted: 0 };
  var bands = c.bands.length ? c.bands : [''];
  var locations = c.locations.length ? c.locations : [''];
  var plan = [], max = NHS_SEARCH_MAX_FEEDS_ / 2, wanted = 0;
  c.keywords.forEach(function (what) {
    locations.forEach(function (where) {
      bands.forEach(function (band) {
        wanted++;
        if (plan.length < max) plan.push({ keyword: what, location: where, band: band, distance: where ? c.distance : '', contract: c.contract, pattern: c.pattern });
      });
    });
  });
  return { plan: plan, stoppedEarly: wanted > plan.length, wanted: wanted };
}

/**
 * Extension: the next NHS search to run, claimed for this Chrome. { request: { id, candidateId, plan,
 * perSearch } } or { request: null }.
 */
function apiNextNHSSearch_(req) {
  var claimed = withNHSQueue_(function (q) {
    var now = Date.now();
    var e = q.filter(function (x) { return x.status === 'waiting' || (x.status === 'running' && now - (x.claimedAt || 0) > NHS_SEARCH_CLAIM_MS_); })[0];
    if (!e) return null;
    e.status = 'running'; e.claimedBy = String(req.deviceId || ''); e.claimedAt = now;
    return JSON.parse(JSON.stringify(e));
  });
  if (!claimed) return { request: null };
  var cand = findRow_('Candidates', 'CandidateID', claimed.cand);
  var c = cand ? nhsSearchCriteria_(cand, claimed.criteria) : null;
  if (!c || !c.keywords.length) {
    finishNHSSearch_(claimed.id, { found: 0, added: 0, errors: [cand ? 'No role to search for: give one, or add preferred roles to the candidate.' : 'Candidate not found'] });
    return { request: null, skipped: claimed.id };
  }
  var p = nhsSearchPlan_(c);
  if (!p.plan.length) {
    finishNHSSearch_(claimed.id, { found: 0, added: 0, errors: [], note: nhsAbroadNote_(c.abroad) });
    return { request: null, skipped: claimed.id };
  }
  return { request: { id: claimed.id, candidateId: claimed.cand, plan: p.plan, stoppedEarly: p.stoppedEarly,
    perSearch: parseInt(getConfig_('NHS_RESULTS_PER_SEARCH') || '20', 10) || 20 } };
}

/**
 * Extension: the vacancies NHS Jobs returned for a search it ran. req: { id, jobs: [{ title, employer,
 * url, ref, salary, closeDate, type, locations: [], band }], errors: [] }. Filtered and saved here.
 */
function apiSaveNHSSearchResults_(req) {
  var e = nhsQueue_().filter(function (x) { return x.id === req.id; })[0];
  if (!e) throw new Error('No NHS search ' + req.id);
  if (e.status === 'done') return e.result; // sent twice: the first one counted
  var cand = findRow_('Candidates', 'CandidateID', e.cand);
  if (!cand) throw new Error('Candidate not found');
  var c = nhsSearchCriteria_(cand, e.criteria);
  var errors = (req.errors || []).map(String).slice(0, 20);
  if (req.stoppedEarly) errors.push('Only the first ' + NHS_SEARCH_MAX_FEEDS_ / 2 + ' role/place/band combinations were searched - pick fewer to cover them all.');
  var jobs = (req.jobs || []).slice(0, 1000).map(function (j) {
    return { source: 'NHS Jobs', company: String(j.employer || ''), title: String(j.title || ''),
             url: String(j.url || '').replace('://beta.jobs.nhs.uk/', '://www.jobs.nhs.uk/'),
             nhs: { ref: String(j.ref || ''), band: j.band ? nhsBandLabel_(j.band) : '', salary: String(j.salary || ''),
                    closing: String(j.closeDate || ''), contract: String(j.type || ''),
                    location: (j.locations || []).map(String).join('; ') } };
  });
  // Not behind the "one search per candidate" flag: a general search running at the same time can't
  // add these (Google's servers can't reach NHS Jobs), and refusing left this search hanging
  var result = ingestNHSJobs_(e.cand, c, jobs, errors);
  result.note = nhsAbroadNote_(c.abroad);
  delete result.criteria;
  finishNHSSearch_(e.id, result);
  return result;
}

function finishNHSSearch_(id, result) {
  withNHSQueue_(function (q) {
    q.forEach(function (x) { if (x.id === id) { x.status = 'done'; x.doneAt = Date.now(); x.result = result; } });
  });
}

/** Keeps the vacancies that are still open, on topic and new for the candidate, and adds them to Prospects. */
function ingestNHSJobs_(candidateId, c, results, errors) {
  var today = Utilities.formatDate(new Date(), 'Europe/London', 'yyyy-MM-dd');
  var seen = seenJobsFor_(candidateId);
  var added = 0, closed = 0, offTopic = 0;
  if (c.outsideNHS) results = [];
  results.forEach(function (job) {
    if (job.nhs && !job.location) job.location = job.nhs.location;
    if (job.nhs && job.nhs.closing && job.nhs.closing.slice(0, 10) < today) { closed++; return; }
    if (!c.loose && !nhsTitleMatches_(job.title, c.keywords)) { offTopic++; return; }
    if (!job.url || seen.has(job.url, job.company, job.title)) return;
    seen.mark(job.url, job.company, job.title);
    appendProspect_(candidateId, job);
    added++;
  });
  if (errors.length) logActivity_('system', 'prospect_source_error', 'candidate', candidateId, errors.join(' | '));
  logActivity_('system', 'nhs_jobs_found', 'candidate', candidateId, added + ' new NHS jobs (' + c.keywords.join('/') +
    (c.locations.length ? ' in ' + c.locations.join('/') : '') + (c.bands.length ? ', ' + c.bands.map(nhsBandLabel_).join('/') : '') + ')');
  return { found: results.length, added: added, closedSkipped: closed, offTopic: offTopic, errors: errors, criteria: c };
}

/**
 * Searches NHS Jobs from this script itself. Not used for real searches - NHS Jobs turns Google's
 * servers away (see above) - but kept for tests run from a normal connection.
 */
function searchNHSJobs_(candidateId, given) {
  var cand = findRow_('Candidates', 'CandidateID', candidateId);
  if (!cand) throw new Error('Candidate not found: ' + candidateId);
  var c = nhsSearchCriteria_(cand, given);
  if (!c.keywords.length) throw new Error('Give at least one role to search NHS Jobs for, or add preferred roles to the candidate.');
  var perSearch = parseInt(getConfig_('NHS_RESULTS_PER_SEARCH') || '20', 10) || 20;
  var p = nhsSearchPlan_(c), results = [], errors = [];
  p.plan.forEach(function (s) {
    try {
      results = results.concat(sourceNHSJobs_(s.keyword, s.location, perSearch,
        { distance: s.distance, band: s.band, contract: s.contract, pattern: s.pattern, maxPages: 2 }));
    } catch (e) {
      errors.push('NHS Jobs (' + [s.keyword, s.location, nhsBandLabel_(s.band)].filter(Boolean).join(', ') + '): ' + e.message);
    }
  });
  if (p.stoppedEarly) errors.push('Only the first ' + NHS_SEARCH_MAX_FEEDS_ / 2 + ' role/place/band combinations were searched - pick fewer to cover them all.');
  return ingestNHSJobs_(candidateId, c, results, errors);
}

/* ------------------------------------ Console ------------------------------------ */

/** The NHS jobs page for one candidate: their search (saved or suggested) and which NHS answers are on file. */
function dashNHSSetup(key, candidateId) {
  requireDashAccess_(key);
  var cand = findRow_('Candidates', 'CandidateID', candidateId);
  if (!cand) throw new Error('Candidate not found');
  var filled = function (v) { return !!String(v == null ? '' : v).trim() && !isPlaceholderValue_(v); };
  return {
    criteria: nhsSearchCriteria_(cand, null),
    saved: !!cand.NHSSearch,
    nhsCandidate: isNHSCandidate_(cand),
    intakeReady: nhsIntakeQuestionsAdded_(),
    bands: NHS_BANDS_.map(function (b) { return { code: b, label: nhsBandLabel_(b) }; }),
    contracts: NHS_CONTRACTS_, patterns: NHS_PATTERNS_,
    answers: NHS_ANSWER_FIELDS_.map(function (f) { return { key: f[0], label: f[1], filled: filled(cand[f[0]]) }; }),
    basics: [
      { label: 'Right to work', filled: filled(cand.RightToWork) },
      { label: 'Home address with postcode', filled: /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(String(cand.Address || '')) },
      { label: 'CV file', filled: filled(cand.CVFileID) },
      { label: 'Application email', filled: filled(cand.ApplicationEmail) }
    ],
    // Trac.gs: for adverts that apply through the employer's Trac site
    trac: (function () {
      var a = tracAccount_(candidateId);
      var ready = !!(a && a.Status === 'Created' && PropertiesService.getScriptProperties().getProperty(ACCOUNT_PW_PREFIX_ + a.AccountID));
      return { label: 'Trac sign-in', filled: ready, email: a ? String(a.Email || '') : '', status: a ? a.Status : '' };
    })()
  };
}

/**
 * Puts an NHS Jobs search on the list for the extension to run (see above); with save, the search
 * becomes the candidate's own and runs every morning too. The Console follows it with dashNHSSearchStatus.
 */
function dashFindNHSJobs(key, candidateId, criteria, save) {
  requireDashAccess_(key, 'work');
  var clean = nhsCleanCriteria_(criteria);
  if (save) {
    var cand = findRow_('Candidates', 'CandidateID', candidateId, ['CandidateID']);
    if (!cand) throw new Error('Candidate not found');
    ensureColumns_('Candidates', ['NHSSearch', 'NHSCandidate']);
    // A saved NHS search makes them an NHS candidate
    updateRow_('Candidates', cand._row, { NHSSearch: JSON.stringify(clean), NHSCandidate: 'Yes' });
    logActivity_(dashActor_(), 'nhs_search_saved', 'candidate', candidateId, JSON.stringify(clean).slice(0, 300));
  }
  var e = requestNHSSearch_(candidateId, clean, dashActor_());
  var who = findRow_('Candidates', 'CandidateID', candidateId, ['CandidateID', 'PreferredRoles', 'Location', 'PreferredLocations', 'NHSSearch']);
  return { queued: true, id: e.id, note: who ? nhsAbroadNote_(nhsSearchCriteria_(who, clean).abroad) : '', extensionSeen: Number(PropertiesService.getScriptProperties().getProperty(AGENT_SEEN_PREFIX_ + 'extension') || 0) };
}

/** Where a search sent from the NHS jobs page has got to: waiting, running (a Chrome has it) or done, with its result. */
function dashNHSSearchStatus(key, id) {
  requireDashAccess_(key);
  var e = nhsQueue_().filter(function (x) { return x.id === id; })[0];
  if (!e) return { status: 'gone' };
  return { status: e.status, result: e.result || null, at: e.at, claimedAt: e.claimedAt || 0 };
}

/** Stops the candidate's daily NHS search. Jobs already found stay. */
function dashClearNHSSearch(key, candidateId) {
  requireDashAccess_(key, 'work');
  var cand = findRow_('Candidates', 'CandidateID', candidateId, ['CandidateID', 'NHSSearch']);
  if (!cand) throw new Error('Candidate not found');
  if (cand.NHSSearch) {
    updateRow_('Candidates', cand._row, { NHSSearch: '' });
    logActivity_(dashActor_(), 'nhs_search_cleared', 'candidate', candidateId, '');
  }
  return true;
}

/**
 * Read-only check that this deployment can reach NHS Jobs: one search, nothing saved.
 * req: { keywords, locations, bands, ... } as on the NHS jobs page.
 */
function apiPreviewNHSJobs_(req) {
  var c = nhsCleanCriteria_(req);
  if (!c.keywords.length) throw new Error('Give a role to search for');
  var started = Date.now();
  var jobs = sourceNHSJobs_(c.keywords[0], c.locations[0] || '', 10,
    { distance: c.distance, band: c.bands[0] || '', contract: c.contract, pattern: c.pattern, maxPages: 1 });
  var kept = jobs.filter(function (j) { return c.loose || nhsTitleMatches_(j.title, c.keywords); });
  return { ms: Date.now() - started, found: jobs.length, kept: kept.length,
           jobs: kept.slice(0, 5).map(function (j) { return { title: j.title, employer: j.company, band: j.nhs.band, salary: j.nhs.salary, closing: j.nhs.closing, place: j.nhs.location }; }) };
}

/** doPost nhsSearchQueue: where every NHS search on the list has got to, and which candidates have a search running. */
function apiNHSSearchQueue_() {
  var cache = CacheService.getScriptCache();
  var q = nhsQueue_().map(function (e) {
    var r = e.result || {};
    return { id: e.id, cand: e.cand, by: /@/.test(String(e.by)) ? 'staff' : e.by, status: e.status, at: e.at ? new Date(e.at).toISOString() : '',
      claimedAt: e.claimedAt ? new Date(e.claimedAt).toISOString() : '', doneAt: e.doneAt ? new Date(e.doneAt).toISOString() : '',
      found: r.found, added: r.added, offTopic: r.offTopic, closedSkipped: r.closedSkipped, errors: (r.errors || []).slice(0, 3) };
  });
  var busy = {};
  q.forEach(function (e) { if (cache.get('finding:' + e.cand)) busy[e.cand] = true; });
  var props = PropertiesService.getScriptProperties(), raw = props.getProperty(NHS_SEARCH_QUEUE_KEY_) || "";
  var all = props.getProperties(), storeBytes = 0, writable = true, writeError = '';
  Object.keys(all).forEach(function (k) { storeBytes += k.length + String(all[k]).length; });
  try { props.setProperty('JV_WRITE_PROBE', String(Date.now())); props.deleteProperty('JV_WRITE_PROBE'); } catch (e) { writable = false; writeError = String(e.message || e); }
  var sh = sheet_('ActivityLog'), recent = [];
  if (sh && sh.getLastRow() > 1) {
    var n = Math.min(400, sh.getLastRow() - 1);
    recent = sh.getRange(sh.getLastRow() - n + 1, 1, n, 6).getValues()
      .filter(function (r) { return /prospect|nhs|search|error|fail/i.test(r[2]); })
      .slice(-25).map(function (r) { return [r[0] instanceof Date ? r[0].toISOString() : r[0], r[2], r[4], String(r[5]).slice(0, 200)]; });
  }
  return { now: new Date().toISOString(), rawBytes: Utilities.newBlob(raw).getBytes().length, storeBytes: storeBytes, propertyCount: Object.keys(all).length, writable: writable, writeError: writeError,
    searchCursor: props.getProperty(SEARCH_CURSOR_KEY_), recentActivity: recent, queue: q, searchFlagSet: Object.keys(busy),
    extensionSeen: new Date(Number(PropertiesService.getScriptProperties().getProperty(AGENT_SEEN_PREFIX_ + 'extension') || 0)).toISOString() };
}
