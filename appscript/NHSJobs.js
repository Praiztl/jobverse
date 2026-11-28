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
  ['NHSSocioEconomicBackground', 'Socio-economic background', 'Worded as NHS Jobs lists it']
];

function nhsBandLabel_(code) {
  var m = String(code || '').match(/^BAND_(\w+)$/);
  return m ? 'Band ' + m[1].toLowerCase().replace(/^(\d)([a-d])$/, '$1$2') : '';
}

function splitList_(v) {
  return (Array.isArray(v) ? v : String(v || '').split(','))
    .map(function (s) { return String(s).trim(); }).filter(Boolean);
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
  if (!c.locations.length) c.locations = splitList_(cand.PreferredLocations).slice(0, 3);
  return c;
}

/** Runs one NHS Jobs search for the candidate and adds the new, still-open vacancies to Prospects. */
function searchNHSJobs_(candidateId, given) {
  var cand = findRow_('Candidates', 'CandidateID', candidateId);
  if (!cand) throw new Error('Candidate not found: ' + candidateId);
  var c = nhsSearchCriteria_(cand, given);
  if (!c.keywords.length) throw new Error('Give at least one role to search NHS Jobs for, or add preferred roles to the candidate.');

  var perSearch = parseInt(getConfig_('NHS_RESULTS_PER_SEARCH') || '20', 10) || 20;
  var bands = c.bands.length ? c.bands : [''];
  var locations = c.locations.length ? c.locations : [''];
  var today = Utilities.formatDate(new Date(), 'Europe/London', 'yyyy-MM-dd');
  var results = [], errors = [], feeds = 0, stoppedEarly = false;

  c.keywords.forEach(function (what) {
    locations.forEach(function (where) {
      bands.forEach(function (band) {
        if (feeds >= NHS_SEARCH_MAX_FEEDS_) { stoppedEarly = true; return; }
        feeds += 2; // up to two feed pages each
        try {
          results = results.concat(sourceNHSJobs_(what, where, perSearch,
            { distance: c.distance, band: band, contract: c.contract, pattern: c.pattern, maxPages: 2 }));
        } catch (e) {
          errors.push('NHS Jobs (' + [what, where, nhsBandLabel_(band)].filter(Boolean).join(', ') + '): ' + e.message);
        }
      });
    });
  });
  if (stoppedEarly) errors.push('Only the first ' + NHS_SEARCH_MAX_FEEDS_ / 2 + ' role/place/band combinations were searched - pick fewer to cover them all.');

  var seen = seenJobsFor_(candidateId);
  var added = 0, closed = 0, offTopic = 0;
  results.forEach(function (job) {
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
    ]
  };
}

/** Searches NHS Jobs now; with save, the search becomes the candidate's own and runs every morning too. */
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
  return withCandidateSearch_(candidateId, function () { return searchNHSJobs_(candidateId, clean); });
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
