/**
 * JOBVERSE MVP - Prospects.gs
 * Finds job openings for a candidate using legitimate third-party job search
 * APIs and public feeds (never scraping LinkedIn/Indeed/Glassdoor directly,
 * which forbid it, actively fight it and would put the client's accounts at
 * risk). Each source is optional; PROSPECT_SOURCES in Config lists the ones
 * to use, by the key in brackets:
 *
 *   - Adzuna [adzuna]      - developer.adzuna.com key, strong UK/Western Europe coverage
 *   - Reed [reed]          - reed.co.uk/developers key, UK-only
 *   - JSearch [jsearch]    - rapidapi.com key. Reads Google for Jobs, so it brings
 *                            in jobs listed on LinkedIn, Indeed, Glassdoor, Civil
 *                            Service Jobs, Jobberman... - the Source column names
 *                            the site each one came from ("JSearch→LinkedIn")
 *   - Remotive [remotive]  - no key, remote jobs
 *   - NHS Jobs [nhs]       - no key, the official NHS Jobs search feed. Covers the
 *                            NHS vacancies that are applied for through Trac
 *   - Canada Job Bank [jobbank] - no key, the Government of Canada's search feed
 *   - Workable [workable]  - no key, jobs.workable.com search across employers
 *   - MyJobMag [myjobmag]  - no key, Nigeria; the latest-jobs feed filtered by role
 *
 * Any source with no key configured is skipped silently - this is deliberate
 * so the daily trigger never errors just because one source isn't set up yet.
 */

/** Sources searched once per preferred location: key -> [label, fn(what, where, n)]. */
var PROSPECT_SOURCES_ = {
  adzuna: ['Adzuna', function (w, l, n) { return sourceAdzuna_(w, l, n); }],
  reed: ['Reed', function (w, l, n) { return sourceReed_(w, l, n); }],
  jsearch: ['JSearch', function (w, l, n) { return sourceJSearch_(w, l, n); }],
  nhs: ['NHS Jobs', function (w, l, n) { return sourceNHSJobs_(w, l, n); }],
  workable: ['Workable', function (w, l, n) { return sourceWorkable_(w, l, n); }]
};
/** Sources with no location search - asked once per run. */
var PROSPECT_SOURCES_ONCE_ = {
  jobbank: ['Canada Job Bank', function (w, l, n) { return sourceJobBank_(w, l, n); }],
  remotive: ['Remotive', function (w, l, n) { return sourceRemotive_(w, l, n); }],
  myjobmag: ['MyJobMag', function (w, l, n) { return sourceMyJobMag_(w, l, n); }]
};

var SEARCH_RUNNING_SECONDS_ = 360; // Apps Script stops any run at 6 minutes, so a crashed search can't hold this for longer

/**
 * One search per candidate at a time, or two people pressing "Find new jobs"
 * would both add the same jobs. A short flag, not the script lock: a search
 * takes minutes, and every Chrome needs that lock.
 */
function findProspectsForCandidate_(candidateId, filters) {
  var once = cleanSearchFilters_(filters);
  return withCandidateSearch_(candidateId, function () {
    var r = searchProspects_(candidateId, once);
    // The candidate's saved NHS search (NHSJobs.gs) goes on the list for the extension to run:
    // NHS Jobs turns Google's servers away, so this script can't search it itself
    var cand = findRow_('Candidates', 'CandidateID', candidateId, ['CandidateID', 'NHSSearch']);
    if (cand && cand.NHSSearch && !once) {
      try { r.nhsQueued = requestNHSSearch_(candidateId, null, 'daily').id; }
      catch (e) { r.errors.push('NHS Jobs saved search: ' + e.message); }
    }
    return r;
  });
}

/** fn() unless a search for this candidate is already running, in which case { busy: true }. */
function withCandidateSearch_(candidateId, fn) {
  var cache = CacheService.getScriptCache(), key = 'finding:' + candidateId;
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var running = cache.get(key);
    if (running) {
      var info = {};
      try { info = JSON.parse(running); } catch (e) {}
      return { found: 0, added: 0, errors: [], busy: true, startedAt: info.at || 0, startedBy: info.by || '' };
    }
    // Who and when, so a second press can say "started 2 minutes ago by Ada" rather than just "busy"
    cache.put(key, JSON.stringify({ at: Date.now(), by: DASH_USER_ ? (DASH_USER_.name || DASH_USER_.email || '') : 'the morning search' }), SEARCH_RUNNING_SECONDS_);
  } finally {
    lock.releaseLock();
  }
  try { return fn(); } finally { cache.remove(key); }
}

/** The one-off choices from Find jobs: { place, role, type: 'remote' | 'onsite' }, or null when none is filled in. */
function cleanSearchFilters_(f) {
  var text = function (v) { return String(v || '').trim().slice(0, 100); };
  var out = { place: text(f && f.place), role: text(f && f.role), type: /^(remote|onsite)$/.test(f && f.type) ? f.type : '' };
  return out.place || out.role || out.type ? out : null;
}

/** The candidate as this one search sees them. Their saved profile is not changed. */
function searchCandidate_(cand, once) {
  var c = {};
  Object.keys(cand).forEach(function (k) { c[k] = cand[k]; });
  if (once.role) c.PreferredRoles = once.role;
  if (once.type) c.WorkModel = once.type === 'remote' ? 'Remote' : 'Onsite';
  if (once.place) {
    c.Location = once.place;
    c.PreferredLocations = '';
    if (candidateWants_(c).unsure) {
      throw new Error('Jobverse does not know which country "' + once.place + '" is in. Add the country, e.g. "Ibadan, Nigeria". ' +
        'Countries it can check: Nigeria, UK, Ireland, Canada, USA, Australia, Germany, Netherlands, UAE, South Africa, Ghana, Kenya, India.');
    }
  }
  return c;
}

function searchLabel_(once) {
  return [once.role, once.place, once.type === 'remote' ? 'remote' : once.type === 'onsite' ? 'on-site' : ''].filter(Boolean).join(', ');
}

/** The listing says it is remote work. */
function saysRemote_(job) {
  return !!(job.remote || job.scope || /\bremote\b/i.test((job.title || '') + ' ' + (job.location || '')));
}

function searchProspects_(candidateId, once) {
  var cand = findRow_('Candidates', 'CandidateID', candidateId);
  if (!cand) throw new Error('Candidate not found: ' + candidateId);
  if (once) cand = searchCandidate_(cand, once);

  // Search all preferred roles (up to 3), not just the first one.
  var roles = (cand.PreferredRoles || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  if (!roles.length) roles = ['software engineer'];
  roles = roles.slice(0, 3);

  // Add "remote" to the query when the candidate only wants remote work, so keyword-match sources
  // (Adzuna, Reed, JSearch) surface more remote listings without needing a location.
  var wantsRemote = /^remote$/i.test(String(cand.WorkModel || '').trim());
  if (wantsRemote) roles = roles.map(function (r) { return r + ' remote'; });

  var resultsWanted = parseInt(getConfig_('ADZUNA_RESULTS_PER_CANDIDATE') || '15', 10);

  var enabledSources = (getConfig_('PROSPECT_SOURCES') || 'adzuna,reed,jsearch,nhs,workable,myjobmag')
    .split(',').map(function (s) { return s.trim().toLowerCase(); });

  var places = candidatePlaces_(cand);
  var wants = candidateWants_(cand);
  var locations = places.length ? places : [''];

  var allResults = [];
  var sourceErrors = [];

  var run = function (src, what, where) {
    try { allResults = allResults.concat(src[1](what, where, resultsWanted)); }
    catch (e) { sourceErrors.push(src[0] + ' (' + what + (where ? ', ' + where : '') + '): ' + e.message); }
  };
  // Loop over every role × location combination, then sources searched once per run.
  roles.forEach(function (what) {
    enabledSources.forEach(function (key) {
      // NHS Jobs refuses Google's servers (403): it is searched by the extension, from the NHS jobs page
      if (key === 'nhs') return;
      if (key === 'adzuna') locations.forEach(function (where) {
        try { allResults = allResults.concat(sourceAdzuna_(what, where, resultsWanted, wants.countries)); }
        catch (e) { sourceErrors.push('Adzuna (' + what + ', ' + where + '): ' + e.message); }
      });
      else if (PROSPECT_SOURCES_[key]) locations.forEach(function (where) {
        // Reed only lists UK jobs: asked about anywhere else it answers with UK ones
        if (key === 'reed' && knownCountry_(where) && knownCountry_(where) !== 'gb') return;
        run(PROSPECT_SOURCES_[key], what, where);
      });
      else if (PROSPECT_SOURCES_ONCE_[key]) {
        if (sourceFitsPlaces_(key, places, wantsRemote)) run(PROSPECT_SOURCES_ONCE_[key], what, '');
      }
      else if (key) sourceErrors.push('Unknown source "' + key + '" in PROSPECT_SOURCES');
    });
  });

  var seenJobs = seenJobsFor_(candidateId), markSeen = seenJobs.mark, isSeen = seenJobs.has;

  var added = 0, addedIds = [], already = 0;
  var adzunaDropped = 0;
  var aiFiltered = 0;
  var companyCache = {};
  var isAdzunaJob = function (job) { return isAdzunaLink_(job.url); };
  // Adzuna goes last: when a job also came from another source, that source's working link is kept
  var ordered = allResults.filter(function (job) { return !isAdzunaJob(job); }).concat(allResults.filter(isAdzunaJob));

  // Jobs outside where the candidate wants to work go no further, before anything is spent on them
  var offLocation = 0, wrongType = 0;
  if (once && once.type) {
    ordered = ordered.filter(function (job) {
      var fits = saysRemote_(job) === (once.type === 'remote');
      if (!fits) wrongType++;
      return fits;
    });
  }
  ordered = ordered.filter(function (job) {
    var fit = jobFit_(job, wants);
    if (fit === 'no') { offLocation++; return false; }
    job.locationUnsure = fit === 'unknown';
    if (once) job.searchedFor = searchLabel_(once);
    return true;
  });
  // Jobs already listed for them that are in the wrong country (an earlier search, or they have moved)
  var cleared = dropOffLocationProspects_(candidateId);

  // Resolve Adzuna links and deduplicate before the AI filter so it sees clean candidates.
  var candidates = [];
  ordered.forEach(function (job) {
    if (isAdzunaJob(job)) {
      if (isSeen(job.url, job.company, job.title)) { already++; return; }
      var resolved = resolveToATS_(job.company, job.title, companyCache, job, wants);
      if (!resolved) { adzunaDropped++; return; }
      job.url = resolved.url;
      job.location = resolved.location;
      job.source = 'Adzuna→' + resolved.ats;
    }
    if (!job.url) return;
    if (isSeen(job.url, job.company, job.title)) { already++; return; }
    markSeen(job.url, job.company, job.title);
    candidates.push(job);
  });

  // AI relevance filter: one batch call scores every candidate job title against the
  // candidate's profile. Jobs scoring below the threshold (default 5/10) are dropped.
  // Disabled by setting PROSPECT_AI_FILTER=false in Config.
  var aiFilterEnabled = getConfig_('PROSPECT_AI_FILTER');
  if (aiFilterEnabled !== 'false' && aiFilterEnabled !== '0' && candidates.length && cand.AIProfileJSON) {
    try {
      var before = candidates.length;
      candidates = aiFilterProspects_(candidates, cand);
      aiFiltered = before - candidates.length;
    } catch (e) {
      logActivity_('system', 'prospect_ai_filter_error', 'candidate', candidateId, e.message);
      // Fail open: if the AI filter errors, keep all candidates
    }
  }

  // Board jobs (Remotive, Reed, MyJobMag): the employer's own application page, or how else to apply
  var closedOnBoard = 0;
  try { resolveBoardLinks_(candidates); } catch (e) { sourceErrors.push('Finding application pages: ' + e.message); }
  candidates = candidates.filter(function (job) {
    if (job.closed) { closedOnBoard++; return false; }
    if (job.applyUrl && isSeen(job.applyUrl, '', '')) { already++; return false; } // the same employer page found another way
    if (job.applyUrl) markSeen(job.applyUrl, '', '');
    return true;
  });

  candidates.forEach(function (job) {
    addedIds.push(appendProspect_(candidateId, job));
    added++;
  });

  if (sourceErrors.length) {
    logActivity_('system', 'prospect_source_error', 'candidate', candidateId, sourceErrors.join(' | '));
  }
  logActivity_('system', 'prospects_found', 'candidate', candidateId,
    added + ' new prospects from ' + enabledSources.join('/') +
    (adzunaDropped ? ' (' + adzunaDropped + ' Adzuna jobs left out: no employer application page found)' : '') +
    (aiFiltered ? ' (' + aiFiltered + ' filtered out as poor matches)' : '') +
    (closedOnBoard ? ' (' + closedOnBoard + ' already closed on the job board)' : '') +
    (offLocation ? ' (' + offLocation + ' left out: outside their locations)' : '') +
    (cleared ? ' (' + cleared + ' listed earlier taken off: outside their locations)' : '') +
    (once ? ' (one-off search: ' + searchLabel_(once) + (wrongType ? '; ' + wrongType + ' left out for work type' : '') + ')' : ''));
  return { found: allResults.length, added: added, addedIds: addedIds, already: already, offLocation: offLocation,
    wrongType: wrongType, closed: closedOnBoard, adzunaDropped: adzunaDropped, aiFiltered: aiFiltered, errors: sourceErrors };
}

var COUNTRY_ONLY_ = /^(uk|united kingdom|great britain|britain|england|nigeria|canada|ireland|usa|united states|australia|germany|netherlands|uae|united arab emirates|south africa|ghana|kenya|india)$/i;

/**
 * Where this candidate's jobs are searched: "Where to search for jobs" (Location), else their
 * preferred work locations. A country written after a town ("Leeds, UK") only says which Leeds,
 * so it isn't searched on its own - that would bring in the whole country.
 */
// "Remote global", "Worldwide (remote)", "International": remote work from anywhere
var GLOBAL_PLACE_ = /^\W*(remote\W+)?(global(ly)?|worldwide|international(ly)?)(\W+remote)?\W*$/i;

function candidatePlaces_(cand) {
  var list = String(cand.Location || '').trim() || String(cand.PreferredLocations || '');
  var places = list.split(/[,;\/|\n]+/).map(function (s) {
    // "Anywhere in the UK" searches the UK; "Any" on its own names no place; "Nigerian" means Nigeria
    return s.trim().replace(/^(anywhere|any ?where|any location|any)\b(\s+(in|within)(\s+the)?)?\s*/i, '')
      .replace(/^nigerian$/i, 'Nigeria').replace(/^british$/i, 'UK').replace(GLOBAL_PLACE_, 'Remote');
  }).filter(Boolean);
  return places.filter(function (p) {
    if (!COUNTRY_ONLY_.test(p)) return true;
    var code = knownCountry_(p);
    return !places.some(function (q) {
      if (COUNTRY_ONLY_.test(q) || /^(remote|anywhere|worldwide|hybrid)$/i.test(q)) return false;
      var other = knownCountry_(q);
      return !other || other === code;
    });
  });
}

/** Sources with no location search are only asked when everything they list can suit the candidate. */
function sourceFitsPlaces_(key, places, wantsRemote) {
  if (!places.length || places.some(function (p) { return /anywhere|worldwide/i.test(p); })) return true;
  if (key === 'remotive') return wantsRemote || places.some(function (p) { return /remote/i.test(p); });
  var country = { jobbank: 'ca', myjobmag: 'ng' }[key];
  return !country || places.some(function (p) { return knownCountry_(p) === country; });
}

/**
 * One AI batch call that scores each job title + company against the candidate's profile.
 * Returns only jobs that score >= the threshold (default 5). One call for all jobs,
 * never one per job, so cost and latency stay low.
 */
function aiFilterProspects_(jobs, cand) {
  var profile;
  try { profile = JSON.parse(cand.AIProfileJSON); } catch (e) { return jobs; }

  var threshold = parseInt(getConfig_('PROSPECT_AI_THRESHOLD') || '5', 10);

  var brief = [
    'Target roles: ' + (cand.PreferredRoles || ''),
    'Preferred industries: ' + (cand.PreferredIndustries || ''),
    'Work model: ' + (cand.WorkModel || ''),
    'Wants to work in: ' + candidatePlaces_(cand).join('; '),
    'Employment type: ' + (cand.EmploymentType || ''),
    'Min salary: ' + (cand.MinSalary || ''),
    'Experience level: ' + (profile.experience_level || profile.seniority || ''),
    'Key skills: ' + ((profile.skills || profile.technical_skills || []).slice(0, 15).join(', ')),
    'Summary: ' + String(profile.summary || profile.professional_summary || '').slice(0, 400)
  ].filter(function (l) { return l.split(': ')[1]; }).join('\n');

  var list = jobs.map(function (j, i) { return (i + 1) + '. ' + j.title + ' — ' + (j.company || 'Unknown') + (j.location ? ' — ' + j.location : ''); }).join('\n');

  var result = callClaudeJSON_(
    'You score job listings for fit against a candidate profile. Be strict but fair. ' +
    'Respond only with valid JSON.',
    'CANDIDATE PROFILE:\n' + brief +
    '\n\nJOBS TO SCORE:\n' + list +
    '\n\nReturn {"scores":[n,...]} with one integer 1-10 per job in the same order. ' +
    '10 = strong match, 1 = completely wrong field. Score below ' + threshold + ' if the ' +
    'job title is in a clearly different profession, requires skills the candidate lacks, ' +
    'or is a seniority level far above/below their experience.',
    Math.min(200 + jobs.length * 8, 1000)
  );

  var scores = result && Array.isArray(result.scores) ? result.scores : [];
  return jobs.filter(function (j, i) {
    // Keep when no score returned (fail open) or score meets threshold
    return scores[i] === undefined || scores[i] === null || Number(scores[i]) >= threshold;
  });
}
var SEARCH_CURSOR_KEY_ = 'PROSPECT_SEARCH_NEXT';
var SEARCH_BATCH_MS_ = 4 * 60 * 1000;        // start no new candidate after this: Apps Script stops a run at 6 minutes
var SEARCH_CONTINUE_MS_ = 7 * 60 * 1000;     // long enough for this run to have ended, however it ended

/**
 * Run for every active candidate. Safe to run on a daily trigger - skips
 * inactive/archived candidates and silently skips any source with no key set.
 * One run can't reach everyone once there are many candidates, so each picks up
 * where the last stopped, with a one-off trigger set up first in case this run is killed.
 */
function findProspectsForAllCandidates() {
  var props = PropertiesService.getScriptProperties();
  var started = Date.now();
  var ids = readRows_('Candidates', ['CandidateID', 'Status', 'Active']).filter(function (c) {
    return c.Status !== 'Archived' && String(c.Active).toUpperCase() !== 'FALSE';
  }).map(function (c) { return c.CandidateID; });

  clearSearchContinuation_();
  ScriptApp.newTrigger('continueProspectSearch').timeBased().after(SEARCH_CONTINUE_MS_).create();

  var summary = [];
  var next = parseInt(props.getProperty(SEARCH_CURSOR_KEY_) || '0', 10) || 0;
  while (next < ids.length && Date.now() - started < SEARCH_BATCH_MS_) {
    var id = ids[next++];
    props.setProperty(SEARCH_CURSOR_KEY_, String(next)); // before searching: a candidate that kills the run isn't tried for ever
    try {
      var r = findProspectsForCandidate_(id);
      summary.push(id + ': +' + r.added);
    } catch (e) {
      logActivity_('system', 'prospect_search_error', 'candidate', id, String(e.message || e));
    }
  }
  if (next >= ids.length) {
    props.deleteProperty(SEARCH_CURSOR_KEY_);
    clearSearchContinuation_();
  }
  return summary.join(', ');
}

/** The one-off trigger's target, so the daily trigger on findProspectsForAllCandidates is never touched. */
function continueProspectSearch() {
  return findProspectsForAllCandidates();
}

function clearSearchContinuation_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'continueProspectSearch') ScriptApp.deleteTrigger(t);
  });
}

/* -------------------------------- sources -------------------------------- */

function sourceAdzuna_(what, where, resultsWanted, wanted) {
  var appId = getConfig_('ADZUNA_APP_ID');
  var appKey = getConfig_('ADZUNA_APP_KEY');
  if (!appId || !appKey) return []; // not configured - skip silently

  // Adzuna's API is per-country (no single global endpoint), so support a
  // comma separated list here and query each one, merging results.
  var countries = (getConfig_('ADZUNA_COUNTRY') || 'gb')
    .split(',').map(function (c) { return c.trim().toLowerCase(); }).filter(Boolean);
  // Only the candidate's own countries: "London" asked of Canada finds London, Ontario
  if (wanted && wanted.length) countries = wanted;

  var allResults = [];
  countries.forEach(function (country) {
    var url = 'https://api.adzuna.com/v1/api/jobs/' + encodeURIComponent(country) + '/search/1'
      + '?app_id=' + encodeURIComponent(appId) + '&app_key=' + encodeURIComponent(appKey)
      + '&results_per_page=' + resultsWanted + '&what=' + encodeURIComponent(what)
      + (where ? '&where=' + encodeURIComponent(where) : '') + '&content-type=application/json';

    // A country Adzuna doesn't cover (Nigeria...) is skipped for six hours and logged once, not asked and logged every search
    var cache = CacheService.getScriptCache();
    if (cache.get('adzuna:nocountry:' + country)) return;
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    var code = res.getResponseCode();
    if (code === 404) {
      cache.put('adzuna:nocountry:' + country, '1', 21600);
      if (!PropertiesService.getScriptProperties().getProperty('ADZUNA_NOCOUNTRY_LOGGED_' + country)) {
        PropertiesService.getScriptProperties().setProperty('ADZUNA_NOCOUNTRY_LOGGED_' + country, '1');
        logActivity_('system', 'adzuna_country_skipped', 'source', country, 'Country not in Adzuna coverage (404) - use JSearch for this market');
      }
      return;
    }
    if (code !== 200) {
      logActivity_('system', 'adzuna_country_error', 'source', country, 'HTTP ' + code);
      return;
    }
    var data = JSON.parse(res.getContentText());
    allResults = allResults.concat((data.results || []).map(function (job) {
      return {
        source: 'Adzuna (' + country + ')', company: (job.company && job.company.display_name) || '',
        title: job.title || '', url: job.redirect_url || '',
        country: country, location: (job.location && job.location.display_name) || ''
      };
    }));
  });
  return allResults;
}

function sourceReed_(what, where, resultsWanted) {
  var apiKey = getConfig_('REED_API_KEY');
  if (!apiKey) return []; // not configured - skip silently

  var url = 'https://www.reed.co.uk/api/1.0/search?keywords=' + encodeURIComponent(what)
    + (where ? '&locationName=' + encodeURIComponent(where) : '')
    + '&resultsToTake=' + resultsWanted;

  // Reed uses HTTP Basic auth with the API key as the username and a blank password.
  var res = UrlFetchApp.fetch(url, {
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(apiKey + ':') },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  var data = JSON.parse(res.getContentText());
  return (data.results || []).map(function (job) {
    return {
      source: 'Reed', company: job.employerName || '',
      title: job.jobTitle || '', url: job.jobUrl || '', country: 'gb', location: job.locationName || ''
    };
  });
}

function sourceJSearch_(what, where, resultsWanted) {
  var rapidKey = getConfig_('RAPIDAPI_KEY');
  if (!rapidKey) return []; // not configured - skip silently

  // JSearch searches US postings unless told the country, so a UK or Nigerian location found
  // next to nothing (and with it, almost no LinkedIn jobs). "Remote" is a filter, not a place.
  var remote = /^(remote|anywhere|worldwide)$/i.test(String(where || '').trim());
  var query = what + (where && !remote ? ' in ' + where : '');
  var url = 'https://jsearch.p.rapidapi.com/search?query=' + encodeURIComponent(query) + '&num_pages=1' +
    '&country=' + encodeURIComponent(jsearchCountry_(where)) + (remote ? '&remote_jobs_only=true' : '');

  var res = UrlFetchApp.fetch(url, {
    headers: { 'X-RapidAPI-Key': rapidKey, 'X-RapidAPI-Host': 'jsearch.p.rapidapi.com' },
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code === 404) return []; // no jobs found for this query/location - not an error, just no coverage
  if (code !== 200) {
    logActivity_('system', 'jsearch_error', 'source', 'HTTP ' + code,
      res.getContentText().slice(0, 400));
    throw new Error('HTTP ' + code);
  }
  var data = JSON.parse(res.getContentText());
  return ((data.data || []).slice(0, resultsWanted)).map(function (job) {
    // Google sometimes lists Adzuna first when the same job has other places to apply
    var otherLink = (job.apply_options || []).map(function (o) { return o.apply_link; })
      .filter(function (u) { return u && !isAdzunaLink_(u); })[0];
    if (otherLink && isAdzunaLink_(job.job_apply_link)) job.job_apply_link = otherLink;
    return {
      // job_publisher is the site Google found the listing on: LinkedIn, Indeed, Glassdoor, Jobberman...
      source: 'JSearch' + (job.job_publisher ? '→' + job.job_publisher : ''), company: job.employer_name || '',
      title: job.job_title || '', url: job.job_apply_link || job.job_google_link || '',
      country: String(job.job_country || '').toLowerCase().slice(0, 2), remote: !!job.job_is_remote,
      location: [job.job_city, job.job_state].filter(Boolean).join(', ')
    };
  });
}

/** Place names (whole words, lowercase) -> the two-letter country code JSearch takes. */
var JSEARCH_PLACES_ = {
  gb: ['british', 'uk', 'united kingdom', 'england', 'scotland', 'wales', 'northern ireland', 'great britain', 'britain',
       'london', 'manchester', 'birmingham', 'leeds', 'liverpool', 'bristol', 'sheffield', 'newcastle', 'nottingham',
       'leicester', 'coventry', 'cardiff', 'edinburgh', 'glasgow', 'belfast', 'aberdeen', 'cambridge', 'oxford',
       'reading', 'brighton', 'southampton', 'portsmouth', 'milton keynes', 'york', 'bradford', 'derby', 'luton'],
  ng: ['nigeria', 'nigerian', 'lagos', 'abuja', 'ibadan', 'port harcourt', 'kano', 'enugu', 'benin city', 'abeokuta', 'ikeja', 'lekki', 'kaduna'],
  ca: ['canada', 'toronto', 'vancouver', 'montreal', 'calgary', 'ottawa', 'edmonton', 'winnipeg', 'mississauga', 'halifax'],
  ie: ['ireland', 'dublin', 'cork', 'galway', 'limerick'],
  us: ['usa', 'united states', 'new york', 'san francisco', 'los angeles', 'chicago', 'seattle', 'boston', 'austin', 'texas', 'california'],
  au: ['australia', 'sydney', 'melbourne', 'brisbane', 'perth'],
  de: ['germany', 'berlin', 'munich', 'hamburg', 'frankfurt'],
  nl: ['netherlands', 'amsterdam', 'rotterdam', 'utrecht'],
  ae: ['uae', 'united arab emirates', 'dubai', 'abu dhabi'],
  za: ['south africa', 'johannesburg', 'cape town', 'pretoria', 'durban'],
  gh: ['ghana', 'accra', 'kumasi'],
  ke: ['kenya', 'nairobi', 'mombasa'],
  in: ['india', 'bangalore', 'bengaluru', 'mumbai', 'delhi', 'hyderabad', 'pune', 'chennai']
};

/**
 * The country to search JSearch in for a location. Unknown or blank places use
 * JSEARCH_COUNTRY from Config, else the first ADZUNA_COUNTRY, else gb.
 */
function knownCountry_(where) {
  var w = ' ' + String(where || '').toLowerCase().replace(/[^a-z]+/g, ' ') + ' ';
  for (var cc in JSEARCH_PLACES_) {
    if (JSEARCH_PLACES_[cc].some(function (p) { return w.indexOf(' ' + p + ' ') > -1; })) return cc;
  }
  return '';
}

function jsearchCountry_(where) {
  var known = knownCountry_(where);
  if (known) return known;
  var fallback = (getConfig_('JSEARCH_COUNTRY') || getConfig_('ADZUNA_COUNTRY') || 'gb').split(',')[0].trim().toLowerCase();
  return fallback === 'uk' ? 'gb' : (fallback || 'gb');
}

/** Child element text of an XmlService element ('' when missing). */
function xmlText_(el, name, ns) {
  var c = ns ? el.getChild(name, ns) : el.getChild(name);
  return c ? c.getText().trim() : '';
}

function fetchFeed_(url) {
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { Accept: 'application/xml, application/json' } });
  if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
  return res;
}

/**
 * NHS Jobs' official search feed (10 per page). Many trusts' adverts here are applied for through Trac.
 * filters (all optional): { distance: miles, band: 'BAND_5' (one, so each job can be labelled with it),
 * contract: 'Permanent' | 'Fixed-Term' | 'Bank' ..., pattern: 'full-time' | 'part-time' ..., maxPages }.
 * Each job carries nhs: { ref, band, salary, closing (yyyy-MM-dd), location, contract }.
 */
function sourceNHSJobs_(what, where, resultsWanted, filters) {
  var f = filters || {};
  var out = [];
  var maxPages = f.maxPages || 3;
  for (var page = 1; page <= maxPages && out.length < resultsWanted; page++) {
    var res = fetchFeed_('https://www.jobs.nhs.uk/api/v1/search_xml?keyword=' + encodeURIComponent(what) +
      (where ? '&location=' + encodeURIComponent(where) : '') +
      (where && f.distance ? '&distance=' + encodeURIComponent(f.distance) : '') +
      (f.band ? '&payBand=' + encodeURIComponent(f.band) : '') +
      (f.contract ? '&contractType=' + encodeURIComponent(f.contract) : '') +
      (f.pattern ? '&workingPattern=' + encodeURIComponent(f.pattern) : '') +
      '&page=' + page);
    var root = XmlService.parse(res.getContentText()).getRootElement();
    var items = root.getChildren('vacancyDetails');
    items.forEach(function (v) {
      var locs = v.getChild('locations');
      out.push({ source: 'NHS Jobs', country: 'gb', company: xmlText_(v, 'employer'), title: xmlText_(v, 'title'),
                 url: xmlText_(v, 'url').replace('://beta.jobs.nhs.uk/', '://www.jobs.nhs.uk/'),
                 nhs: {
                   ref: xmlText_(v, 'reference'), band: f.band ? nhsBandLabel_(f.band) : '',
                   salary: xmlText_(v, 'salary'), closing: xmlText_(v, 'closeDate'), contract: xmlText_(v, 'type'),
                   location: locs ? locs.getChildren('location').map(function (l) { return l.getText().trim(); }).join('; ') : ''
                 } });
    });
    if (items.length < 10 || page >= parseInt(xmlText_(root, 'totalPages') || '1', 10)) break;
  }
  return out.slice(0, resultsWanted);
}

/**
 * Government of Canada Job Bank search feed (Atom), newest first. Canada-wide:
 * the feed ignores any location, so it's only useful for candidates who can work anywhere in Canada.
 */
function sourceJobBank_(what, where, resultsWanted) {
  var res = fetchFeed_('https://www.jobbank.gc.ca/jobsearch/feed/jobSearchRSSfeed?searchstring=' + encodeURIComponent(what));
  var atom = XmlService.getNamespace('http://www.w3.org/2005/Atom');
  return XmlService.parse(res.getContentText()).getRootElement().getChildren('entry', atom)
    .slice(0, resultsWanted).map(function (e) {
      var link = e.getChild('link', atom);
      var employer = (xmlText_(e, 'summary', atom).match(/Employer:<\/strong>\s*([^<]+)/) || [])[1] || '';
      return { source: 'Canada Job Bank', country: 'ca', company: employer.trim(), title: xmlText_(e, 'title', atom),
               url: link ? link.getAttribute('href').getValue() : '' };
    });
}

/** jobs.workable.com - one search across every employer hiring through Workable. */
function sourceWorkable_(what, where, resultsWanted) {
  var res = fetchFeed_('https://jobs.workable.com/api/v1/jobs?query=' + encodeURIComponent(what) +
    (where ? '&location=' + encodeURIComponent(where) : ''));
  return (JSON.parse(res.getContentText()).jobs || []).slice(0, resultsWanted).map(function (j) {
    var l = j.location || {};
    return { source: 'Workable', company: (j.company && j.company.title) || '', title: j.title || '', url: j.url || '',
             location: [l.city, l.countryName].filter(Boolean).join(', '), remote: j.workplace === 'remote' };
  });
}

/**
 * MyJobMag (Nigeria) publishes its latest ~100 jobs as one feed with no
 * search, so keep the ones whose title has every word of the role.
 * Titles read "Role at Company".
 */
function sourceMyJobMag_(what, where, resultsWanted) {
  var res = fetchFeed_('https://www.myjobmag.com/jobsxml.xml');
  // "HR" and "IT" count: dropping short words made "HR manager" match every manager's job
  var words = String(what).toLowerCase().replace(/human resources?/g, 'hr').split(/[^a-z0-9]+/)
    .filter(function (w) { return w.length > 1 && !/^(of|in|to|an|and|the|for|at|on|or|remote)$/.test(w); });
  var channel = XmlService.parse(res.getContentText('ISO-8859-1')).getRootElement().getChild('channel');
  return channel.getChildren('item').map(function (it) {
    var full = xmlText_(it, 'title'), at = full.lastIndexOf(' at ');
    return { source: 'MyJobMag', title: at > 0 ? full.slice(0, at) : full,
             company: at > 0 ? full.slice(at + 4) : '', url: xmlText_(it, 'link'), country: 'ng' };
  }).filter(function (j) {
    var t = j.title.toLowerCase();
    return words.length && words.every(function (w) {
      if (w === 'hr') return /\bhr\b|human resources?/.test(t);
      return w.length > 2 ? t.indexOf(w) > -1 : new RegExp('\\b' + w + '\\b').test(t);
    });
  }).slice(0, resultsWanted);
}

/* =====================================================================
   JOBVERSE — Adzuna geo-block fix (ATS resolver) + Remotive source
   Paste the functions below into Prospects.gs, then apply the three small
   wiring changes described at the very bottom of this file.
   ===================================================================== */


/* ---------------------------------------------------------------------
   PART 1 — ATS RESOLVER
   Turns an Adzuna job (company name + title, whose redirect_url is
   geo-blocked) into a direct application URL on the employer's own
   Greenhouse / Lever / Ashby board. These are free, keyless, public
   JSON APIs. If we can't resolve it, we return null and the caller
   leaves the job out.

   NOTE ON COST: this makes a few extra UrlFetch calls per Adzuna job.
   To stay well within Apps Script's daily UrlFetch quota, resolution is
   only attempted for Adzuna results (not JSearch/Remotive, which are
   already direct), and it caches negative company lookups within a run.
   --------------------------------------------------------------------- */

/**
 * Try to find a direct apply URL on a supported ATS for a given company +
 * job title. Returns { url, ats } or null.
 * companyCache is a plain object reused across one findProspects run so we
 * don't re-probe the same company repeatedly.
 */
function resolveToATS_(companyName, jobTitle, companyCache, found, wants) {
  if (!companyName) return null;
  var slugs = companySlugCandidates_(companyName);
  var wantTitle = normaliseTitle_(jobTitle);

  if (!wantTitle) return null;
  var nameWords = String(companyName).trim().split(/\s+/).length;

  for (var i = 0; i < slugs.length; i++) {
    var slug = slugs[i];
    // Just the first word of a longer name ("software" for Software Business Solutions) is usually
    // another company's board, where the same common job title would send the candidate to the wrong employer
    if (nameWords > 1 && i > 0 && slug.indexOf('-') < 0 && slugs.length > 2 && i === slugs.length - 1) continue;
    var cacheKey = slug;
    var jobs = companyCache[cacheKey];
    if (jobs === undefined) {
      jobs = probeAllATS_(slug);          // array of {title, url, ats} or []
      companyCache[cacheKey] = jobs;      // cache even empty results
    }
    // Same title elsewhere is another job: only postings in the right place are considered
    if (wants) jobs = jobs.filter(function (j) { return samePlacePosting_(j, found, wants); });
    if (!jobs.length) continue;

    // Exact-ish title match first, then loose contains match.
    var exact = jobs.find(function (j) { return normaliseTitle_(j.title) === wantTitle; });
    if (exact) return { url: exact.url, ats: exact.ats, location: exact.location };
    // A loose match needs titles of two words or more: "engineer" fits any engineering job
    var loose = jobs.find(function (j) {
      var t = normaliseTitle_(j.title);
      return t.split(' ').length >= 2 && wantTitle.split(' ').length >= 2 && (t.indexOf(wantTitle) > -1 || wantTitle.indexOf(t) > -1);
    });
    if (loose) return { url: loose.url, ats: loose.ats, location: loose.location };
  }
  return null;
}

/** Probe Greenhouse, Lever and Ashby for a slug. Returns merged job list. */
/**
 * Every application system with a public job list per company, asked at once:
 * Greenhouse, Lever, Ashby, Workable, SmartRecruiters and Recruitee.
 */
function probeAllATS_(slug) {
  var s = encodeURIComponent(slug);
  var probes = [
    ['https://api.greenhouse.io/v1/boards/' + s + '/jobs', function (d) {
      return (d.jobs || []).map(function (j) { return { title: j.title || '', url: j.absolute_url || '', ats: 'Greenhouse', location: (j.location && j.location.name) || '' }; }); }],
    ['https://api.lever.co/v0/postings/' + s + '?mode=json', function (d) {
      return (Array.isArray(d) ? d : []).map(function (j) { return { title: j.text || '', url: j.hostedUrl || j.applyUrl || '', ats: 'Lever',
        location: (j.categories && j.categories.location) || '', remote: j.workplaceType === 'remote' }; }); }],
    ['https://api.ashbyhq.com/posting-api/job-board/' + s, function (d) {
      return (d.jobs || []).filter(function (j) { return j.isListed !== false; })
        .map(function (j) { return { title: j.title || '', url: j.jobUrl || j.applyUrl || '', ats: 'Ashby', location: j.location || '', remote: !!j.isRemote }; }); }],
    ['https://apply.workable.com/api/v1/widget/accounts/' + s, function (d) {
      return (d.jobs || []).map(function (j) { return { title: j.title || '', url: j.url || j.application_url || '', ats: 'Workable',
        location: [j.city, j.country].filter(Boolean).join(', '), remote: !!j.telecommuting }; }); }],
    ['https://api.smartrecruiters.com/v1/companies/' + s + '/postings?limit=100', function (d) {
      return (d.content || []).map(function (j) { return { title: j.name || '', url: 'https://jobs.smartrecruiters.com/' + s + '/' + j.id, ats: 'SmartRecruiters',
        location: j.location ? [j.location.city, j.location.region].filter(Boolean).join(', ') : '',
        country: (j.location && j.location.country) || '', remote: !!(j.location && j.location.remote) }; }); }]
  ];
  // Recruitee boards live on the company's own subdomain, which must be a valid host name
  if (/^[a-z0-9-]+$/.test(slug)) probes.push(['https://' + slug + '.recruitee.com/api/offers/', function (d) {
    return (d.offers || []).map(function (j) { return { title: j.title || '', url: j.careers_url || '', ats: 'Recruitee', location: j.location || '', remote: !!j.remote }; }); }]);
  var responses;
  try { responses = UrlFetchApp.fetchAll(probes.map(function (p) { return { url: p[0], muteHttpExceptions: true }; })); }
  catch (e) { return []; }
  var out = [];
  responses.forEach(function (r, i) {
    if (r.getResponseCode() !== 200) return;
    try { out = out.concat(probes[i][1](JSON.parse(r.getContentText())).filter(function (j) { return j.title && j.url; })); } catch (e) {}
  });
  return out;
}

function probeGreenhouse_(slug) {
  try {
    var res = UrlFetchApp.fetch(
      'https://api.greenhouse.io/v1/boards/' + encodeURIComponent(slug) + '/jobs?content=true',
      { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return [];
    var data = JSON.parse(res.getContentText());
    return (data.jobs || []).map(function (j) {
      return { title: j.title || '', url: j.absolute_url || '', ats: 'Greenhouse' };
    });
  } catch (e) { return []; }
}

function probeLever_(slug) {
  try {
    var res = UrlFetchApp.fetch(
      'https://api.lever.co/v0/postings/' + encodeURIComponent(slug) + '?mode=json',
      { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return [];
    var data = JSON.parse(res.getContentText());
    if (!Array.isArray(data)) return [];
    return data.map(function (j) {
      return { title: (j.text || '') , url: j.hostedUrl || j.applyUrl || '', ats: 'Lever' };
    });
  } catch (e) { return []; }
}

function probeAshby_(slug) {
  try {
    var res = UrlFetchApp.fetch(
      'https://api.ashbyhq.com/posting-api/job-board/' + encodeURIComponent(slug),
      { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return [];
    var data = JSON.parse(res.getContentText());
    return (data.jobs || []).filter(function (j) { return j.isListed !== false; }).map(function (j) {
      return { title: j.title || '', url: j.jobUrl || j.applyUrl || '', ats: 'Ashby' };
    });
  } catch (e) { return []; }
}

/**
 * Generate plausible ATS board slugs from a company display name.
 * "Acme Corp Ltd." -> ["acmecorp", "acme-corp", "acme", ...]
 * ATS slugs are lowercase, no spaces/punctuation; we try a few shapes.
 */
function companySlugCandidates_(name) {
  var base = String(name).toLowerCase()
    .replace(/&/g, 'and')
    .replace(/\b(ltd|limited|inc|llc|plc|gmbh|corp|corporation|co|company|group|holdings)\b/g, '')
    .replace(/[^a-z0-9 ]/g, '')
    .trim();
  var words = base.split(/\s+/).filter(Boolean);
  var cands = {};
  if (words.length) {
    cands[words.join('')] = 1;      // acmecorp
    cands[words.join('-')] = 1;     // acme-corp
    cands[words[0]] = 1;            // acme
  }
  return Object.keys(cands).filter(Boolean);
}

function normaliseTitle_(t) {
  return String(t).toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\b(senior|junior|lead|staff|principal|sr|jr|i|ii|iii|remote|hybrid|contract|permanent|full time|part time)\b/g, '')
    .replace(/\s+/g, ' ').trim();
}


/* ---------------------------------------------------------------------
   PART 2 — REMOTIVE SOURCE
   Free, no key, remote jobs. Returns direct apply/listing links (no
   aggregator redirect, so no geo-block). Especially useful for
   Nigeria/remote candidates that Adzuna/Reed can't serve.
   Remotive asks that you keep their job URL and credit Remotive as the
   source — we store their url and tag Source = "Remotive", satisfying that.
   --------------------------------------------------------------------- */

function sourceRemotive_(what, where, resultsWanted) {
  // Remotive has no per-country filter (jobs are remote); we search by term.
  var url = 'https://remotive.com/api/remote-jobs?search=' + encodeURIComponent(what) +
            '&limit=' + resultsWanted;
  try {
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return [];
    var data = JSON.parse(res.getContentText());
    return (data.jobs || []).slice(0, resultsWanted).map(function (j) {
      return {
        source: 'Remotive', company: j.company_name || '',
        title: j.title || '', url: j.url || '',
        remote: true, scope: j.candidate_required_location || ''
      };
    });
  } catch (e) { return []; }
}

/**
 * The jobs a candidate already has (found or applied to). A job counts as seen by its
 * link OR by company + title: the same vacancy comes back from several sources (Adzuna,
 * Reed, JSearch, NHS Jobs...) and several searched locations under different URLs.
 */
function seenJobsFor_(candidateId) {
  var seen = {};
  var mark = function (url, company, title) {
    if (url) seen['url|' + normaliseJobKey_(url)] = true;
    var k = prospectJobKey_(company, title);
    if (k) seen['job|' + k] = true;
  };
  var has = function (url, company, title) {
    var k = prospectJobKey_(company, title);
    return !!((url && seen['url|' + normaliseJobKey_(url)]) || (k && seen['job|' + k]));
  };
  readRows_('Prospects', ['CandidateID', 'JobURL', 'Company', 'JobTitle'])
    .concat(readRows_('Applications', ['CandidateID', 'JobURL', 'Company', 'JobTitle']))
    .forEach(function (r) { if (r.CandidateID === candidateId) mark(r.JobURL, r.Company, r.JobTitle); });
  return { mark: mark, has: has };
}

var NHS_PROSPECT_COLUMNS_ = ['Sector', 'NHSRef', 'NHSBand', 'Salary', 'ClosingDate', 'JobLocation', 'ContractType'];
var nhsColumnsReady_ = false; // once per run

var COUNTRY_NAMES_ = { gb: 'United Kingdom', ng: 'Nigeria', ca: 'Canada', ie: 'Ireland', us: 'United States', au: 'Australia',
  de: 'Germany', nl: 'Netherlands', ae: 'UAE', za: 'South Africa', gh: 'Ghana', ke: 'Kenya', in: 'India' };

/** One found job into Prospects. NHS Jobs vacancies carry their reference, band, salary, closing date and place. */
function appendProspect_(candidateId, job) {
  var status = prospectStartStatus_(job);
  ensureProspectApplyColumn_();
  var row = {
    ProspectID: newId_('PROS'),
    FoundAt: new Date(),
    CandidateID: candidateId,
    Company: job.company || '',
    JobTitle: job.title || '',
    JobURL: job.url,
    Source: job.source,
    ApplyURL: job.applyUrl || '',
    ApplyEmail: job.email || '',
    Status: status.status,
    Notes: status.notes
  };
  if (job.locationUnsure) {
    row.Status = 'Found - Manual Review';
    row.Notes = LOCATION_NOTE_ + 'the listing does not say clearly where this job is. Open it before queueing.';
  }
  var place = job.location || (job.scope ? 'Remote: ' + job.scope : COUNTRY_NAMES_[job.country] || '');
  if (place) {
    if (!nhsColumnsReady_) { ensureColumns_('Prospects', NHS_PROSPECT_COLUMNS_); nhsColumnsReady_ = true; }
    row.JobLocation = place;
  }
  if (job.searchedFor) {
    ensureColumns_('Prospects', ['SearchedFor']);
    row.SearchedFor = job.searchedFor;
  }
  if (job.nhs) {
    if (!nhsColumnsReady_) { ensureColumns_('Prospects', NHS_PROSPECT_COLUMNS_); nhsColumnsReady_ = true; }
    var d = String(job.nhs.closing || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    row.Sector = 'NHS';
    row.NHSRef = job.nhs.ref || '';
    row.NHSBand = job.nhs.band || '';
    row.Salary = job.nhs.salary || '';
    row.ClosingDate = d ? new Date(+d[1], +d[2] - 1, +d[3]) : '';
    row.JobLocation = job.nhs.location || '';
    row.ContractType = job.nhs.contract || '';
  }
  appendObject_('Prospects', row);
  return row.ProspectID;
}

/**
 * Company + title as one comparable key ("Acme Ltd" / "Data Analyst (Remote)"
 * and "ACME" / "Data Analyst - remote" match), or '' when either is missing -
 * a job with no company name can only be matched by its link.
 */
function prospectJobKey_(company, title) {
  var c = String(company || '').toLowerCase().replace(/&/g, 'and')
    .replace(/\b(ltd|limited|inc|llc|plc|gmbh|corp|corporation|co|company|group|holdings|uk)\b/g, '')
    .replace(/[^a-z0-9]+/g, '');
  var t = String(title || '').toLowerCase()
    .replace(/\((remote|hybrid|on-?site|contract|permanent|full[ -]?time|part[ -]?time)\)|[-–|,]\s*(remote|hybrid|on-?site)\s*$/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  return c && t ? c + '|' + t : '';
}

function isAdzunaLink_(url) {
  return /^https?:\/\/([^\/]+\.)?adzuna\.[a-z.]+(\/|$)/i.test(String(url || ''));
}

var prospectApplyColumnReady_ = false;
function ensureProspectApplyColumn_() {
  if (prospectApplyColumnReady_) return;
  ensureColumns_('Prospects', ['ApplyURL', 'ApplyEmail']);
  prospectApplyColumnReady_ = true;
}

/**
 * Found jobs the extension can run start as Found: an employer's own site or application
 * system, a board job whose application page was found (LinkResolver.gs), or one that asks
 * for an email (EmailApply.gs). Manual Review is for a board page nobody got past.
 */
function prospectStartStatus_(job) {
  var where = job.applyUrl || job.url;
  if (job.email) return { status: 'Found', notes: 'Apply by email to ' + job.email + ': Jobverse writes the email with the CV and cover letter attached, for approval before it is sent.' };
  if (job.onBoard) return { status: 'Found', notes: job.onBoard };
  if (detectATSFromUrl_(where) || !isBoardHost_(linkHost_(where))) {
    return { status: 'Found', notes: job.applyUrl ? 'Application page found on the employer\'s site (' + linkHost_(job.applyUrl) + ').' : '' };
  }
  return { status: 'Found - Manual Review', notes: 'Jobverse could not find the employer\'s application page from this ' +
    (linkHost_(job.url).replace(/^www\./, '') || 'job board') + ' link. Open it, find the application page, and paste that link in to let the extension apply.' };
}

function detectATSFromUrl_(url) {
  var u = String(url).toLowerCase();
  return /myworkdayjobs|workday\.com|greenhouse\.io|lever\.co|ashbyhq\.com|jobs\.nhs\.uk/.test(u);
}

