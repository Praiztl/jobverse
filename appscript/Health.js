/**
 * JOBVERSE - Health.gs
 * How runs are going: where applications end up and why they stop, by site.
 * Read-only. Feeds the console's health view and failure analysis.
 */

/** The host of a job link ("acme.wd5.myworkdayjobs.com"), or ''. */
function healthHost_(url) {
  var m = String(url || '').match(/^https?:\/\/([^\/?#]+)/i);
  return m ? m[1].toLowerCase().replace(/^www\./, '') : '';
}

/** The application system a host belongs to (Workday, Greenhouse...), else the host itself. */
function healthPlatform_(host, ats) {
  var known = [
    [/myworkdayjobs|workday/, 'Workday'], [/greenhouse/, 'Greenhouse'], [/lever\.co/, 'Lever'],
    [/smartrecruiters/, 'SmartRecruiters'], [/icims/, 'iCIMS'], [/taleo/, 'Taleo'], [/trac\.jobs/, 'Trac'],
    [/jobs\.nhs\.uk/, 'NHS Jobs'], [/ashbyhq/, 'Ashby'], [/workable/, 'Workable'], [/bamboohr/, 'BambooHR'],
    [/teamtailor/, 'Teamtailor'], [/successfactors|sapsf/, 'SuccessFactors'], [/oraclecloud|taleo/, 'Oracle'],
    [/linkedin/, 'LinkedIn'], [/indeed/, 'Indeed'], [/jobvite/, 'Jobvite'], [/recruitee/, 'Recruitee'],
    [/pinpointhq/, 'Pinpoint'], [/eploy/, 'Eploy'], [/jobtrain/, 'Jobtrain'], [/networx/, 'Networx']
  ];
  for (var i = 0; i < known.length; i++) if (known[i][0].test(host)) return known[i][1];
  return String(ats || '').trim() || host || 'unknown';
}

/** A failure reason with ids, numbers and links taken out, so the same reason groups together. */
function healthReason_(text) {
  return String(text || '').replace(/https?:\/\/\S+/g, '<url>').replace(/\b[A-Z]{2,5}-[\w-]{6,}\b/g, '<id>')
    .replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 160);
}

function healthCount_(map, key, n) { map[key] = (map[key] || 0) + (n || 1); }
function healthTop_(map, n) {
  return Object.keys(map).map(function (k) { return [k, map[k]]; })
    .sort(function (a, b) { return b[1] - a[1]; }).slice(0, n || 30);
}

/**
 * { days, applications: {byStatus, byPlatform: {platform: {status: n}}, errors}, prospects: {...},
 *   reviews: {...}, activity: {...} } over the last `days` (default 30).
 */
function runHealth_(days) {
  days = Number(days) || 30;
  var since = Date.now() - days * 86400000;
  var recent = function (v) { var t = toEpochMs_(v); return !t || t >= since; };

  var apps = { total: 0, byStatus: {}, byPlatform: {}, errors: {}, errorsByPlatform: {}, needsPerson: 0 };
  readRows_('Applications', ['CreatedAt', 'JobURL', 'ATS', 'Status', 'ErrorLog', 'NeedsPerson']).forEach(function (a) {
    if (!recent(a.CreatedAt)) return;
    var p = healthPlatform_(healthHost_(a.JobURL), a.ATS);
    apps.total++;
    healthCount_(apps.byStatus, a.Status || '(blank)');
    apps.byPlatform[p] = apps.byPlatform[p] || {};
    healthCount_(apps.byPlatform[p], a.Status || '(blank)');
    if (Number(a.NeedsPerson)) apps.needsPerson++;
    String(a.ErrorLog || '').split('\n').filter(String).slice(-2).forEach(function (line) {
      var r = healthReason_(line.replace(/^\[[^\]]*\]\s*/, ''));
      healthCount_(apps.errors, r);
      healthCount_(apps.errorsByPlatform, p + ' | ' + r);
    });
  });

  var pros = { total: 0, byStatus: {}, byPlatform: {}, notes: {} };
  readRows_('Prospects', ['FoundAt', 'JobURL', 'Status', 'Notes']).forEach(function (r) {
    if (!recent(r.FoundAt) || /^(New|Found|Queued)$/i.test(r.Status)) return;
    var p = healthPlatform_(healthHost_(r.JobURL), '');
    pros.total++;
    healthCount_(pros.byStatus, r.Status || '(blank)');
    pros.byPlatform[p] = pros.byPlatform[p] || {};
    healthCount_(pros.byPlatform[p], r.Status || '(blank)');
    if (r.Notes) healthCount_(pros.notes, r.Status + ' | ' + healthReason_(r.Notes));
  });

  var reviews = { byType: {}, summaries: {} };
  readRows_('ReviewQueue', ['CreatedAt', 'Type', 'Summary', 'Status']).forEach(function (t) {
    if (!recent(t.CreatedAt)) return;
    healthCount_(reviews.byType, t.Type + ' / ' + t.Status);
    if (t.Type !== 'Submission') healthCount_(reviews.summaries, t.Type + ' | ' + healthReason_(t.Summary));
  });

  var activity = { byAction: {}, details: {} };
  readRows_('ActivityLog', ['Timestamp', 'Action', 'Detail']).forEach(function (l) {
    if (!recent(l.Timestamp)) return;
    healthCount_(activity.byAction, l.Action);
    if (/fail|error|stuck|human|person|captcha|blocked|skip/i.test(l.Action)) healthCount_(activity.details, l.Action + ' | ' + healthReason_(l.Detail));
  });

  return {
    days: days,
    applications: { total: apps.total, needsPerson: apps.needsPerson, byStatus: apps.byStatus, byPlatform: apps.byPlatform,
      errors: healthTop_(apps.errors, 40), errorsByPlatform: healthTop_(apps.errorsByPlatform, 40) },
    prospects: { total: pros.total, byStatus: pros.byStatus, byPlatform: pros.byPlatform, notes: healthTop_(pros.notes, 40) },
    reviews: { byType: reviews.byType, summaries: healthTop_(reviews.summaries, 30) },
    activity: { byAction: healthTop_(activity.byAction, 50), details: healthTop_(activity.details, 50) }
  };
}

function apiRunHealth_(req) { return runHealth_(req.days); }
