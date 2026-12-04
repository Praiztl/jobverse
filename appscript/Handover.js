/**
 * JOBVERSE - Handover.gs
 * Moves what one Jobverse install has learned into another (a client's own Google account),
 * with no candidate data: no candidates, applications, answers, accounts or documents.
 *
 * What goes across:
 *   SiteRecipes  - per site, the buttons that lead to the form and move it on a step
 *                  (button wording only; any wording with an email, a long number or a
 *                  candidate's name is left out)
 *   ToneProfiles - the writing styles, as edited here
 *   Settings     - Config values that tune Jobverse (thresholds, sources, CV look...).
 *                  Never keys, tokens, IDs, links or email lists: those belong to each install.
 *
 * In this install's editor:   exportLearnedKnowledge()   -> a new Google Sheet; its link is in the log.
 *   Share that sheet (Viewer) with the client's Jobverse Google account.
 * In the client's editor:     add a Config row LEARNED_KNOWLEDGE_URL = that link, then run
 *   importLearnedKnowledge(). It merges: nothing already there is deleted. Safe to run twice.
 */

var HANDOVER_PRIVATE_CONFIG_ = /^(API_TOKEN|DASHBOARD_KEY|ROOT_FOLDER_ID|SNAPSHOT_FOLDER_ID|FORM_ID|NHS_INTAKE_FORM_ID|CONSOLE_URL|DASHBOARD_EMAILS|REPORT_EMAILS|LEARNED_KNOWLEDGE_URL)$|KEY|TOKEN|SECRET|PASSWORD|WEBHOOK|_APP_ID|_EMAILS?$|_URL$|_ID$/;
var HANDOVER_TABS_ = {
  SiteRecipes: ['Host', 'RecipeJSON', 'Runs', 'UpdatedAt'],
  ToneProfiles: ['ProfileName', 'Description', 'StyleInstructions'],
  Settings: ['Key', 'Value', 'Notes']
};

/** Words that would tie button wording to a person: candidates' names (3+ letters). */
function handoverNameWords_() {
  var words = {};
  if (!sheet_('Candidates')) return words;
  readRows_('Candidates', ['FullName']).forEach(function (c) {
    String(c.FullName || '').toLowerCase().split(/[^a-zÀ-ɏ'-]+/).forEach(function (w) { if (w.length >= 3) words[w] = true; });
  });
  return words;
}

function handoverCleanText_(text, names) {
  var t = String(text || '');
  if (/@|\d{5,}/.test(t)) return false;
  return !t.toLowerCase().split(/[^a-zÀ-ɏ'-]+/).some(function (w) { return names[w]; });
}

/** This install's learned knowledge, candidate-free: { SiteRecipes: [[...]], ToneProfiles, Settings }. */
function handoverRows_() {
  var names = handoverNameWords_(), out = { SiteRecipes: [], ToneProfiles: [], Settings: [] };
  if (sheet_(RECIPE_SHEET_)) {
    readRows_(RECIPE_SHEET_, ['Host', 'RecipeJSON', 'Runs', 'UpdatedAt']).forEach(function (r) {
      var j;
      try { j = JSON.parse(r.RecipeJSON || '{}'); } catch (e) { return; }
      var clean = function (m) {
        var o = {};
        Object.keys(m || {}).forEach(function (k) { if (m[k] && handoverCleanText_(m[k].text, names) && handoverCleanText_(k, names)) o[k] = m[k]; });
        return o;
      };
      var rec = { applyClicks: clean(j.applyClicks), nextButtons: clean(j.nextButtons) };
      if (!r.Host || (!Object.keys(rec.applyClicks).length && !Object.keys(rec.nextButtons).length)) return;
      out.SiteRecipes.push([r.Host, JSON.stringify(rec), Number(r.Runs) || 0, r.UpdatedAt || '']);
    });
  }
  if (sheet_('ToneProfiles')) {
    readRows_('ToneProfiles').forEach(function (t) {
      if (t.ProfileName) out.ToneProfiles.push([t.ProfileName, t.Description || '', t.StyleInstructions || '']);
    });
  }
  readRows_('Config').forEach(function (c) {
    var key = String(c.Key || '').trim();
    if (key && !HANDOVER_PRIVATE_CONFIG_.test(key)) out.Settings.push([key, c.Value === undefined ? '' : String(c.Value), c.Notes || '']);
  });
  return out;
}

/** Run from the editor. Writes the learned knowledge to a new Google Sheet and logs its link. */
function exportLearnedKnowledge() {
  var rows = handoverRows_();
  var ss = SpreadsheetApp.create('Jobverse learned knowledge ' + Utilities.formatDate(new Date(), 'Europe/London', 'yyyy-MM-dd'));
  var about = ss.getSheets()[0].setName('About');
  about.getRange(1, 1, 4, 1).setValues([
    ['What one Jobverse install learned, for another: site recipes, tone profiles, settings. No candidate data.'],
    ['To use it: share this sheet (Viewer) with the other install\'s Google account. There, add a Config row'],
    ['LEARNED_KNOWLEDGE_URL with this sheet\'s link and run importLearnedKnowledge() in its Apps Script editor.'],
    ['Exported ' + new Date().toISOString()]
  ]);
  Object.keys(HANDOVER_TABS_).forEach(function (name) {
    var cols = HANDOVER_TABS_[name], data = rows[name];
    var sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
    if (data.length) sh.getRange(2, 1, data.length, cols.length).setValues(data);
  });
  var res = { url: ss.getUrl(), recipes: rows.SiteRecipes.length, tones: rows.ToneProfiles.length, settings: rows.Settings.length };
  logActivity_('system', 'learning_exported', 'sheet', ss.getId(), JSON.stringify(res));
  Logger.log('Learned knowledge exported: ' + res.url + ' (' + res.recipes + ' site recipes, ' + res.tones +
    ' tone profiles, ' + res.settings + ' settings). Share it (Viewer) with the client\'s Jobverse account.');
  return res;
}

/** Two recipe maps as one: each button keeps the higher counts seen on either side. */
function handoverMergeMap_(mine, theirs) {
  var out = JSON.parse(JSON.stringify(mine || {})), changed = false;
  Object.keys(theirs || {}).forEach(function (k) {
    var t = theirs[k], m = out[k];
    if (!t || !t.text) return;
    if (!m) { out[k] = t; changed = true; return; }
    if ((t.ok || 0) > (m.ok || 0)) { m.ok = t.ok; changed = true; }
    if ((t.bad || 0) > (m.bad || 0)) { m.bad = t.bad; changed = true; }
    if (t.last && (!m.last || t.last > m.last)) m.last = t.last;
  });
  return { map: out, changed: changed };
}

/**
 * Run from the client's editor (Config LEARNED_KNOWLEDGE_URL set), or pass the link.
 * dryRun: only say what would change. Returns { recipesAdded, recipesMerged, tonesAdded, tonesUpdated, settingsChanged: [keys] }.
 */
function importLearnedKnowledge(url, dryRun) {
  url = String(url || getConfig_('LEARNED_KNOWLEDGE_URL') || '').trim();
  if (!url) throw new Error('Add a Config row LEARNED_KNOWLEDGE_URL with the exported sheet\'s link first.');
  var src = SpreadsheetApp.openByUrl(url);
  var read = function (name) {
    var sh = src.getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return [];
    var vals = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues(), head = vals.shift();
    return vals.map(function (r) { var o = {}; head.forEach(function (h, i) { o[h] = r[i]; }); return o; });
  };
  var res = { recipesAdded: 0, recipesMerged: 0, tonesAdded: 0, tonesUpdated: 0, settingsChanged: [], dryRun: !!dryRun };
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    // Site recipes
    learningSheet_(RECIPE_SHEET_, RECIPE_COLS_);
    var have = {};
    readRows_(RECIPE_SHEET_, ['Host', 'RecipeJSON', 'Runs']).forEach(function (r) { have[recipeHost_(r.Host)] = r; });
    read('SiteRecipes').forEach(function (t) {
      var host = recipeHost_(t.Host), j;
      try { j = JSON.parse(t.RecipeJSON || '{}'); } catch (e) { return; }
      if (!host) return;
      var mine = have[host];
      if (!mine) {
        res.recipesAdded++;
        if (!dryRun) appendObject_(RECIPE_SHEET_, { Host: host, RecipeJSON: JSON.stringify({ applyClicks: j.applyClicks || {}, nextButtons: j.nextButtons || {} }).slice(0, 45000),
          Runs: Number(t.Runs) || 0, UpdatedAt: new Date() });
        return;
      }
      var m;
      try { m = JSON.parse(mine.RecipeJSON || '{}'); } catch (e) { m = {}; }
      var a = handoverMergeMap_(m.applyClicks, j.applyClicks), n = handoverMergeMap_(m.nextButtons, j.nextButtons);
      var runs = Math.max(Number(mine.Runs) || 0, Number(t.Runs) || 0);
      if (!a.changed && !n.changed && runs === (Number(mine.Runs) || 0)) return;
      res.recipesMerged++;
      if (!dryRun) {
        updateRow_(RECIPE_SHEET_, mine._row, { RecipeJSON: JSON.stringify({ applyClicks: a.map, nextButtons: n.map }).slice(0, 45000), Runs: runs, UpdatedAt: new Date() });
        CacheService.getScriptCache().remove('recipe:' + host);
      }
    });

    // Tone profiles: same name takes the exported wording
    var tones = {};
    readRows_('ToneProfiles').forEach(function (t) { tones[String(t.ProfileName)] = t; });
    read('ToneProfiles').forEach(function (t) {
      var name = String(t.ProfileName || ''), mine = tones[name];
      if (!name) return;
      if (!mine) { res.tonesAdded++; if (!dryRun) appendObject_('ToneProfiles', { ProfileName: name, Description: t.Description, StyleInstructions: t.StyleInstructions }); return; }
      if (String(mine.Description) === String(t.Description) && String(mine.StyleInstructions) === String(t.StyleInstructions)) return;
      res.tonesUpdated++;
      if (!dryRun) updateRow_('ToneProfiles', mine._row, { Description: t.Description, StyleInstructions: t.StyleInstructions });
    });

    // Settings: never this install's own keys, IDs or links, whatever the sheet says
    var cfg = {};
    readRows_('Config').forEach(function (c) { cfg[String(c.Key)] = c; });
    read('Settings').forEach(function (s) {
      var key = String(s.Key || '').trim(), value = s.Value === undefined ? '' : String(s.Value);
      if (!key || HANDOVER_PRIVATE_CONFIG_.test(key)) return;
      if (cfg[key] && String(cfg[key].Value) === value) return;
      res.settingsChanged.push(key);
      if (dryRun) return;
      if (cfg[key]) updateRow_('Config', cfg[key]._row, { Value: value });
      else appendObject_('Config', { Key: key, Value: value, Notes: s.Notes || '' });
    });
    if (!dryRun && res.settingsChanged.length) { CONFIG_CACHE_ = null; CacheService.getScriptCache().remove(CONFIG_SHARED_KEY_); }
  } finally {
    lock.releaseLock();
  }
  if (!dryRun) logActivity_('system', 'learning_imported', 'sheet', src.getId(), JSON.stringify(res));
  Logger.log('Learned knowledge ' + (dryRun ? 'would be' : '') + ' imported: ' + JSON.stringify(res));
  return res;
}

/** doPost: exportLearning {} and importLearning { url, dryRun } (the extension token, like every action). */
function apiExportLearning_() { return exportLearnedKnowledge(); }
function apiImportLearning_(req) { return importLearnedKnowledge(req.url, req.dryRun !== false); }
