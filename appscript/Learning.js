/**
 * JOBVERSE - Learning.gs
 * What the extension learns from finished applications, so each edge case is
 * solved once instead of on every form.
 *
 * AnswerBank - per candidate: the answer that was actually sent for a question,
 *   taken from the form at the moment it is submitted (after review, and after a
 *   person filled or corrected anything). Before the AI answers a field
 *   (apiAnswerField_), the bank is checked: the same question gets the same answer
 *   without an AI call; a similar question is shown to the AI as a past answer.
 *   Source "person" (a person typed or changed it) is never overwritten by
 *   Jobverse's own later answers. Staff can edit or delete rows in the tab.
 *
 * SiteRecipes - per site (host): the buttons that led from a job page to the
 *   application form, and the buttons that moved a multi-page form to its next
 *   step (including ones a person pressed). The extension tries these before
 *   asking the AI, and only when exactly one button on the page matches.
 */

var BANK_SHEET_ = 'AnswerBank';
var BANK_COLS_ = ['AnswerID', 'CandidateID', 'QuestionKey', 'Question', 'Answer', 'Options', 'Source', 'Uses',
  'LastJobID', 'LastHost', 'CreatedAt', 'UpdatedAt'];
var RECIPE_SHEET_ = 'SiteRecipes';
var RECIPE_COLS_ = ['Host', 'RecipeJSON', 'Runs', 'UpdatedAt'];
var LEARN_CACHE_SECONDS_ = 600;

/** The tab, created with its header the first time it's needed. */
function learningSheet_(name, cols) {
  var sh = sheet_(name);
  if (!sh) {
    sh = SpreadsheetApp.getActiveSpreadsheet().insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
    SHEET_CACHE_[name] = sh;
    clearHeaderCache_(sh);
  } else {
    ensureColumns_(name, cols);
  }
  return sh;
}

/* ------------------------------ question matching ----------------------------- */

var QUESTION_STOPWORDS_ = ('a an the you your yours do does did are is am be been were was have has had of to in on for with ' +
  'this that these those please kindly if any or and we our us i my me will would can could should may as at by from it ' +
  'what which who whom whose how currently').split(' ').reduce(function (m, w) { m[w] = true; return m; }, {});

/** The same question written slightly differently gets the same key ("Do you require sponsorship? *" = "do you require sponsorship"). */
function questionKey_(label) {
  return String(label || '').toLowerCase()
    .replace(/\((required|optional|mandatory)\)/g, ' ')
    .replace(/[*?:.!,;"'()\[\]{}]/g, ' ')
    .replace(/[^a-z0-9À-ɏ]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function questionTokens_(key) {
  return key.split(' ').filter(function (w) { return w && !QUESTION_STOPWORDS_[w]; })
    .map(function (w) { return w.replace(/(ies)$/, 'y').replace(/(s)$/, ''); });
}

/** Overlap of the meaningful words of two questions, 0..1. */
function questionSimilarity_(a, b) {
  var ta = questionTokens_(a), tb = questionTokens_(b);
  if (!ta.length || !tb.length) return 0;
  var sb = {}; tb.forEach(function (w) { sb[w] = true; });
  var both = 0, seen = {};
  ta.forEach(function (w) { if (sb[w] && !seen[w]) { both++; seen[w] = true; } });
  var union = Object.keys(ta.concat(tb).reduce(function (m, w) { m[w] = true; return m; }, {})).length;
  // A long question can contain a short one ("Will you now or in future require sponsorship to work?"
  // vs "Do you require visa sponsorship?"): two or more shared words also count by the shorter one's share.
  // Only ever used to show the AI past answers, which it ignores when the question differs.
  var ua = Object.keys(ta.reduce(function (m, w) { m[w] = true; return m; }, {})).length;
  var shorter = Math.min(Object.keys(sb).length, ua);
  var overlap = both >= 2 ? 0.8 * both / shorter : 0;
  return Math.max(both / union, overlap);
}

var normOption_ = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); };

/**
 * The option a stored answer stands for on this field: the same text, or the one
 * option that starts with it ("Yes" -> "Yes, I have the right to work"). '' if none / ambiguous.
 */
function bankOptionFor_(answer, options) {
  var want = normOption_(answer);
  if (!want) return '';
  // Options come as strings or { value, text } (a native <select> is set by value, the rest by text)
  var opts = (options || []).map(function (o) {
    if (typeof o === 'string') return { value: o, text: o };
    var text = (o && (o.text || o.label || o.value)) || '';
    return { value: o && o.value != null && o.value !== '' ? String(o.value) : text, text: text };
  }).filter(function (o) { return o.text; });
  var exact = opts.filter(function (o) { return normOption_(o.text) === want || normOption_(o.value) === want; });
  if (exact.length === 1) return exact[0].value;
  var starts = opts.filter(function (o) { var n = normOption_(o.text); return n.indexOf(want + ' ') === 0 || want.indexOf(n + ' ') === 0; });
  return starts.length === 1 ? starts[0].value : '';
}

/* -------------------------------- answer bank -------------------------------- */

/**
 * Questions whose answer depends on the job, the day or the candidate's profile -
 * never replayed: the AI or the profile answers them fresh each time.
 */
var NOT_REUSABLE_QUESTION_ = new RegExp([
  '\\bwhy\\b', 'this (role|position|job|company|opportunit|vacanc|post)', 'cover ?letter', 'tell us', 'describe', 'motivat',
  'interest(ed)? in', 'about yourself', 'additional (information|comments)', 'anything else', 'salary', 'compensation',
  'pay (expectation|rate)', 'rate of pay', 'expected (pay|rate)', 'start date', 'available to start', 'when can you start', '\\bdate\\b',
  'today', 'signature', 'sign here', '\\bname\\b', 'e ?mail', 'phone', 'mobile', 'telephone', 'address', 'street', 'city', 'town',
  'post ?code', 'zip', 'linkedin', 'github', 'website', 'portfolio', '\\burl\\b', 'password', 'resume', '\\bcv\\b', 'upload',
  'captcha', 'screenshot check', '^step \\d', 'reference', 'referee'
].join('|'), 'i');

/** Whether an answer sent on one application may be given again on another. */
function reusableAnswer_(a, company, jobTitle) {
  var q = String(a.label || ''), v = String(a.value || '').trim();
  if (!q || !v || v.length > 300 || q.length > 400) return false;
  if (NOT_REUSABLE_QUESTION_.test(q)) return false;
  if (/^https?:\/\/|@[\w-]+\./i.test(v)) return false;
  // Mentions the employer or the job: written for this one application
  var lower = (q + ' ' + v).toLowerCase();
  return [company, jobTitle].every(function (s) { s = String(s || '').trim().toLowerCase(); return s.length < 3 || lower.indexOf(s) === -1; });
}

/** The candidate's bank, cached for a few minutes (it is read for every field of every form). */
function candidateBank_(candidateId) {
  if (!candidateId) return [];
  var cache = CacheService.getScriptCache(), ckey = 'bank:' + candidateId;
  var hit = cache.get(ckey);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  var sh = sheet_(BANK_SHEET_);
  if (!sh) return [];
  var rows = readRows_(BANK_SHEET_, ['AnswerID', 'CandidateID', 'QuestionKey', 'Question', 'Answer', 'Options', 'Source', 'Uses'])
    .filter(function (r) { return r.CandidateID === candidateId && String(r.Answer).trim() !== ''; })
    .map(function (r) {
      return { id: r.AnswerID, key: r.QuestionKey || questionKey_(r.Question), question: r.Question, answer: String(r.Answer),
        source: r.Source, uses: Number(r.Uses) || 0, _row: r._row };
    });
  var json = JSON.stringify(rows);
  if (json.length < 90000) cache.put(ckey, json, LEARN_CACHE_SECONDS_);
  return rows;
}

/**
 * What the bank knows for this field: `exact` - the same question, ready to use as it
 * is (and, for a choice, matching one of the options); `similar` - past answers to
 * questions that look alike, for the AI to judge.
 */
function bankLookup_(candidateId, fieldInfo) {
  var label = fieldInfo && fieldInfo.label;
  if (!label || NOT_REUSABLE_QUESTION_.test(label) || fieldInfo.dateKind) return { exact: null, similar: [] };
  var key = questionKey_(label);
  if (!key) return { exact: null, similar: [] };
  var bank = candidateBank_(candidateId);
  var options = fieldInfo.options || [];
  var exact = null;
  var same = bank.filter(function (b) { return b.key === key; })
    .sort(function (a, b) { return (b.source === 'person') - (a.source === 'person') || b.uses - a.uses; })[0];
  if (same) {
    if (!options.length) exact = { value: same.answer, entry: same };
    else {
      var opt = bankOptionFor_(same.answer, options);
      if (opt) exact = { value: opt, entry: same };
    }
  }
  var similar = bank.map(function (b) { return { b: b, s: b.key === key ? 1 : questionSimilarity_(key, b.key) }; })
    .filter(function (x) { return x.s >= 0.45; })
    .sort(function (a, b) { return b.s - a.s; })
    .slice(0, 5)
    .map(function (x) { return { question: x.b.question, answer: x.b.answer, by: x.b.source === 'person' ? 'a person' : 'approved' }; });
  return { exact: exact, similar: similar };
}

/**
 * The answers on a form as it was sent: [{ label, value, options, by: 'person'|'jobverse' }].
 * Called by the extension right before Submit, and when a person presses the site's Submit.
 */
function apiRecordAnswers_(req) {
  if (!req.candidateId) throw new Error('recordAnswers needs a candidateId');
  var app = req.applicationId ? findRow_('Applications', 'ApplicationID', req.applicationId, ['Company', 'JobTitle', 'JobID']) : null;
  var company = (app && app.Company) || req.company || '', jobTitle = (app && app.JobTitle) || req.jobTitle || '';
  var answers = (req.answers || []).filter(function (a) { return reusableAnswer_(a, company, jobTitle); }).slice(0, 150);
  if (!answers.length) return { saved: 0, updated: 0 };

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    learningSheet_(BANK_SHEET_, BANK_COLS_);
    CacheService.getScriptCache().remove('bank:' + req.candidateId);
    var bank = candidateBank_(req.candidateId);
    CacheService.getScriptCache().remove('bank:' + req.candidateId);
    var byKey = {};
    bank.forEach(function (b) { if (!byKey[b.key]) byKey[b.key] = b; });
    var now = new Date(), saved = 0, updated = 0, seen = {};
    answers.forEach(function (a) {
      var key = questionKey_(a.label);
      if (!key || seen[key]) return; // one answer per question per form (the first)
      seen[key] = true;
      var value = String(a.value).trim();
      var by = a.by === 'person' ? 'person' : 'jobverse';
      var old = byKey[key];
      if (!old) {
        appendObject_(BANK_SHEET_, {
          AnswerID: newId_('ANS'), CandidateID: req.candidateId, QuestionKey: key, Question: String(a.label).slice(0, 400),
          Answer: value, Options: a.options && a.options.length ? JSON.stringify(a.options.slice(0, 40)).slice(0, 2000) : '',
          Source: by, Uses: 1, LastJobID: (app && app.JobID) || req.jobId || '', LastHost: req.host || '', CreatedAt: now, UpdatedAt: now
        });
        saved++;
        return;
      }
      var patch = { Uses: old.uses + 1, LastJobID: (app && app.JobID) || req.jobId || '', LastHost: req.host || '', UpdatedAt: now };
      if (normOption_(old.answer) !== normOption_(value)) {
        // A person's answer stands until a person changes it
        if (old.source === 'person' && by !== 'person') return;
        patch.Answer = value;
        patch.Source = by;
        patch.Uses = 1;
      }
      updateRow_(BANK_SHEET_, old._row, patch);
      updated++;
    });
    return { saved: saved, updated: updated };
  } finally {
    lock.releaseLock();
  }
}

/** The candidate's whole bank, for the Console or a person checking it. */
function apiAnswerBank_(req) {
  return candidateBank_(req.candidateId).map(function (b) {
    return { question: b.question, answer: b.answer, source: b.source, uses: b.uses };
  });
}

/* -------------------------------- site recipes -------------------------------- */

function recipeHost_(host) {
  return String(host || '').toLowerCase().replace(/^www\./, '').trim();
}

function readRecipe_(host) {
  host = recipeHost_(host);
  if (!host) return null;
  var cache = CacheService.getScriptCache(), ckey = 'recipe:' + host;
  var hit = cache.get(ckey);
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  var r = sheet_(RECIPE_SHEET_) ? findRow_(RECIPE_SHEET_, 'Host', host) : null;
  var recipe = { host: host, applyClicks: {}, nextButtons: {}, runs: 0, _row: r ? r._row : 0 };
  if (r) {
    try { var j = JSON.parse(r.RecipeJSON || '{}'); recipe.applyClicks = j.applyClicks || {}; recipe.nextButtons = j.nextButtons || {}; } catch (e) {}
    recipe.runs = Number(r.Runs) || 0;
  }
  var json = JSON.stringify(recipe);
  if (json.length < 90000) cache.put(ckey, json, LEARN_CACHE_SECONDS_);
  return recipe;
}

/** What is known about a site: { applyClicks: [text], nextButtons: [text] }, most used first. */
function apiSiteRecipe_(req) {
  var r = readRecipe_(req.host);
  var list = function (m) {
    return Object.keys(m || {}).map(function (k) { return m[k]; })
      .filter(function (x) { return x && x.text && (x.ok || 0) > (x.bad || 0); })
      .sort(function (a, b) { return (b.ok || 0) - (a.ok || 0); })
      .map(function (x) { return x.text; });
  };
  return r ? { host: r.host, applyClicks: list(r.applyClicks), nextButtons: list(r.nextButtons), runs: r.runs } : {};
}

/**
 * Adds what one run found on a site: applyClicks (button texts that led to the form),
 * nextButtons (texts that moved the form on a step), badClicks (a recipe click that
 * led nowhere: counted against it).
 */
function apiRecordSiteRecipe_(req) {
  var host = recipeHost_(req.host);
  if (!host) throw new Error('recordSiteRecipe needs a host');
  var norm = function (t) { return String(t || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 80); };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    learningSheet_(RECIPE_SHEET_, RECIPE_COLS_);
    CacheService.getScriptCache().remove('recipe:' + host);
    var r = readRecipe_(host);
    CacheService.getScriptCache().remove('recipe:' + host);
    var add = function (map, texts, field) {
      (texts || []).slice(0, 20).forEach(function (t) {
        var k = norm(t);
        if (!k || k.length < 2) return;
        var e = map[k] || (map[k] = { text: String(t).replace(/\s+/g, ' ').trim().slice(0, 80), ok: 0, bad: 0 });
        e[field] = (e[field] || 0) + 1;
        e.last = new Date().toISOString().slice(0, 10);
      });
    };
    add(r.applyClicks, req.applyClicks, 'ok');
    add(r.applyClicks, req.badClicks, 'bad');
    add(r.nextButtons, req.nextButtons, 'ok');
    var json = JSON.stringify({ applyClicks: r.applyClicks, nextButtons: r.nextButtons });
    var runs = r.runs + (req.applyClicks && req.applyClicks.length ? 1 : 0);
    if (r._row) updateRow_(RECIPE_SHEET_, r._row, { RecipeJSON: json.slice(0, 45000), Runs: runs, UpdatedAt: new Date() });
    else appendObject_(RECIPE_SHEET_, { Host: host, RecipeJSON: json.slice(0, 45000), Runs: runs, UpdatedAt: new Date() });
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}
