/**
 * JOBVERSE - LocationFit.gs
 * Every job a source returns is checked against where the candidate wants to work before it is
 * saved. Asking a source for a place is not enough: some ignore it, some have no place search,
 * and an employer's own job board lists the same title in many countries.
 *
 * A job may carry { location, country (two-letter), remote, scope }. The answer is
 *   'ok'      - in one of the candidate's countries (the source's own radius is trusted for towns)
 *   'no'      - another country, or remote work that leaves theirs out
 *   'unknown' - the listing doesn't say: saved for a person to check, never run by itself
 */

var LOCATION_NOTE_ = 'Check the location: ';

var US_STATES_ = /,\s*(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)(\s+\d{5})?\s*$/;

/** Wider areas a remote job may be limited to, and the countries inside each. */
var REGIONS_ = [
  [/\beurope(an)?\b|\beu\b|\beea\b/i, ['gb', 'ie', 'de', 'nl']],
  [/\bemea\b/i, ['gb', 'ie', 'de', 'nl', 'ae', 'za', 'ng', 'gh', 'ke']],
  [/\bafrica\b/i, ['ng', 'za', 'gh', 'ke']],
  [/\bamericas?\b|north america/i, ['us', 'ca']],
  [/\bapac\b|\basia\b|\boceania\b/i, ['au', 'in']],
  [/middle east/i, ['ae']]
];

/** Every location string as typed, so "Uk" still counts as a country after candidatePlaces_ drops it. */
function candidateWants_(cand) {
  var raw = String(cand.Location || '').trim() || String(cand.PreferredLocations || '');
  var places = candidatePlaces_(cand);
  var countries = {}, unknown = false, anywhere = false;
  raw.split(/[,;\/|\n]+/).map(function (s) { return s.trim(); }).filter(Boolean).forEach(function (p) {
    if (/^(remote|hybrid)$/i.test(p)) return;
    if (GLOBAL_PLACE_.test(p)) { anywhere = true; return; }
    var c = countryOf_(p);
    // "Anywhere in the UK" still means the UK; plain "Anywhere" means anywhere
    if (!c && /^any$|anywhere|any ?where|any location|worldwide/i.test(p)) { anywhere = true; return; }
    if (c) countries[c] = true; else unknown = true;
  });
  return {
    places: places,
    countries: Object.keys(countries),
    // Nothing named (blank), or "anywhere": no country to hold a job to
    anywhere: !raw.trim() || anywhere,
    // Only "Remote": no country to compare, so remote jobs pass and the rest wait for a person
    remoteOnly: !anywhere && !!raw.trim() && !unknown && !Object.keys(countries).length,
    // Only places we can't put in a country: nothing to compare with
    unsure: unknown && !Object.keys(countries).length
  };
}

/** The country a free-text location is in, or ''. "Cambridge, MA" is American; "Leeds, England" British. */
function countryOf_(text) {
  var t = String(text || '');
  if (US_STATES_.test(t)) return 'us';
  // The last part usually names the country or region, so it decides
  var parts = t.split(/[,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
  for (var i = parts.length - 1; i >= 0; i--) {
    var c = knownCountry_(parts[i]);
    if (c) return c;
  }
  return '';
}

function jobFit_(job, wants) {
  if (wants.anywhere) return 'ok';
  if (wants.remoteOnly) return job.remote ? 'ok' : 'unknown';
  var where = String(job.location || '');
  var scope = String(job.scope || '');
  if (job.remote && (scope || !job.country)) {
    var area = scope || where;
    if (/worldwide|anywhere|global/i.test(area)) return 'ok';
    var named = area.split(/[,;\/|]+|\bor\b|\band\b/i).map(countryOf_).filter(Boolean);
    REGIONS_.forEach(function (r) { if (r[0].test(area)) named = named.concat(r[1]); });
    if (!named.length) return area.replace(/remote|[^a-z]/gi, '') && !wants.unsure ? 'no' : 'unknown';
    if (wants.unsure) return 'unknown';
    return named.some(function (c) { return wants.countries.indexOf(c) > -1; }) ? 'ok' : 'no';
  }
  var country = String(job.country || '').toLowerCase() || countryOf_(where);
  if (country === 'uk') country = 'gb';
  if (wants.unsure || !country) return 'unknown';
  return wants.countries.indexOf(country) > -1 ? 'ok' : 'no';
}

/** Does the location text name one of these places? Country names don't count as a town. */
function namesPlace_(location, places) {
  var t = ' ' + String(location || '').toLowerCase().replace(/[^a-z]+/g, ' ') + ' ';
  return places.some(function (p) {
    if (COUNTRY_ONLY_.test(p)) return false;
    var town = String(p).toLowerCase().replace(/[^a-z]+/g, ' ').trim();
    return !!town && t.indexOf(' ' + town + ' ') > -1;
  });
}

/**
 * Which of an employer's postings with the right title is the same job as the one found: it must
 * suit the candidate, and be in the found job's town (or one of theirs) when they named towns.
 */
function samePlacePosting_(posting, found, wants) {
  if (jobFit_(posting, wants) !== 'ok') return false;
  if (wants.anywhere) return true;
  var towns = wants.places.filter(function (p) { return !COUNTRY_ONLY_.test(p) && !/remote|hybrid/i.test(p); });
  var foundTown = String((found && found.location) || '').split(',')[0].trim();
  if (foundTown && !COUNTRY_ONLY_.test(foundTown)) return namesPlace_(posting.location, [foundTown].concat(towns));
  return !towns.length || namesPlace_(posting.location, towns);
}

/**
 * Jobs already on a candidate's list that are certainly in the wrong country (found before this
 * check, or before their location changed) are taken off it. Only listings whose country is known.
 * Returns how many.
 */
function dropOffLocationProspects_(candidateId) {
  var cand = findRow_('Candidates', 'CandidateID', candidateId, ['CandidateID', 'Location', 'PreferredLocations']);
  if (!cand) return 0;
  var wants = candidateWants_(cand);
  if (wants.anywhere || wants.unsure || wants.remoteOnly) return 0;
  var dropped = 0;
  readRows_('Prospects', ['CandidateID', 'Status', 'Source', 'JobLocation', 'SearchedFor']).forEach(function (p) {
    // Jobs someone searched for on purpose stay, wherever they are
    if (p.CandidateID !== candidateId || DASH_FOUND_STATUSES_.indexOf(p.Status) < 0 || p.SearchedFor) return;
    var source = String(p.Source || '');
    var fromSource = /^(Reed|NHS Jobs)/.test(source) ? 'gb' : (source.match(/^Adzuna \((\w\w)\)/) || [])[1] || '';
    var job = { location: String(p.JobLocation || ''), country: fromSource, remote: /remote/i.test(String(p.JobLocation || '')) };
    if (jobFit_(job, wants) !== 'no') return;
    updateRow_('Prospects', p._row, { Status: 'Skipped - Outside Location',
      Notes: 'Outside the places this candidate wants to work' + (job.location ? ' (' + job.location + ')' : '') });
    dropped++;
  });
  return dropped;
}
