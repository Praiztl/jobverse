/**
 * JOBVERSE - Reset.gs
 * One-off go-live reset: removes testing data so the client starts clean.
 *
 *   previewTestDataWipe()  - changes nothing; logs what would be removed.
 *   wipeTestData()         - copies the spreadsheet as a backup, then removes it.
 *
 * Removed: every row (header kept) in Candidates, Jobs, Prospects, Applications,
 *   ReviewQueue, FollowUps, CVVersions, CoverLetters, NHSStatements, AIOutputs,
 *   ActivityLog, Reports, PlatformAccounts, AnswerBank, Snapshots; the site-account
 *   passwords (PLATFORM_PW_*) and the NHS search queue in Script Properties; the
 *   intake forms' responses; the files inside the Jobverse Drive subfolders
 *   (candidate folders, generated CVs, letters, screenshots, reports) and the
 *   failure-snapshot folder - moved to Drive's Bin, recoverable for 30 days.
 *
 * Kept: Config (API keys, tokens, dashboard key, form IDs), ToneProfiles, Users,
 *   SiteRecipes (learned site navigation, no candidate data), the API key and
 *   other Script Properties, the forms themselves, triggers, the Drive folders.
 */

var RESET_WIPE_TABS_ = ['Candidates', 'Jobs', 'Prospects', 'Applications', 'ReviewQueue', 'FollowUps',
  'CVVersions', 'CoverLetters', 'NHSStatements', 'AIOutputs', 'ActivityLog', 'Reports',
  'PlatformAccounts', 'AnswerBank', 'Snapshots'];

function previewTestDataWipe() { return resetRun_(true); }

function wipeTestData() { return resetRun_(false); }

function resetRun_(dryRun) {
  var lock = LockService.getScriptLock();
  if (!dryRun && !lock.tryLock(60000)) throw new Error('Another Jobverse task holds the lock - try again in a minute.');
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var report = [], keepIds = {};
    keepIds[ss.getId()] = true;
    keepIds[ScriptApp.getScriptId()] = true;
    ['FORM_ID', 'NHS_INTAKE_FORM_ID'].forEach(function (k) { var v = getConfig_(k); if (v) keepIds[v] = true; });

    if (!dryRun) {
      var backup = DriveApp.getFileById(ss.getId()).makeCopy(
        'Jobverse BACKUP before go-live ' + Utilities.formatDate(new Date(), 'Europe/London', 'yyyy-MM-dd HH:mm'));
      report.push('Backup spreadsheet: ' + backup.getUrl());
    }

    // 1. Sheet rows
    RESET_WIPE_TABS_.forEach(function (name) {
      var sh = ss.getSheetByName(name);
      if (!sh) return;
      var last = sh.getLastRow(), rows = Math.max(0, last - 1);
      report.push(name + ': ' + rows + ' rows');
      if (dryRun || !rows) return;
      sh.getRange(2, 1, rows, sh.getMaxColumns()).clearContent();
      if (last > 2) sh.deleteRows(3, last - 2);   // a sheet can't lose every non-frozen row
    });

    // 2. Script Properties: site-account passwords and the NHS search queue only
    var props = PropertiesService.getScriptProperties(), all = props.getProperties();
    var propKeys = Object.keys(all).filter(function (k) {
      return k.indexOf(ACCOUNT_PW_PREFIX_) === 0 || k === NHS_SEARCH_QUEUE_KEY_;
    });
    report.push('Script Properties (site passwords, NHS queue): ' + propKeys.length);
    if (!dryRun) propKeys.forEach(function (k) { props.deleteProperty(k); });

    // 3. Intake form responses
    ['FORM_ID', 'NHS_INTAKE_FORM_ID'].forEach(function (k) {
      var id = getConfig_(k);
      if (!id) return;
      try {
        var form = FormApp.openById(id), n = form.getResponses().length;
        report.push(k + ' responses: ' + n);
        if (!dryRun && n) form.deleteAllResponses();
      } catch (e) { report.push(k + ': could not open (' + e.message + ')'); }
    });

    // 4. Drive: contents of the Jobverse subfolders and the snapshot folder (to the Bin)
    var folders = [];
    var rootId = getConfig_('ROOT_FOLDER_ID');
    if (rootId) {
      try {
        var subs = DriveApp.getFolderById(rootId).getFolders();
        while (subs.hasNext()) folders.push(subs.next());
      } catch (e) { report.push('Root folder: could not open (' + e.message + ')'); }
    }
    var snapId = getConfig_('SNAPSHOT_FOLDER_ID');
    if (snapId) { try { folders.push(DriveApp.getFolderById(snapId)); } catch (e) { /* gone already */ } }
    folders.forEach(function (folder) {
      var files = 0, subfolders = 0, it = folder.getFiles();
      while (it.hasNext()) {
        var f = it.next();
        if (keepIds[f.getId()]) continue;
        files++;
        if (!dryRun) f.setTrashed(true);
      }
      var fit = folder.getFolders();
      while (fit.hasNext()) {
        var sf = fit.next();
        subfolders++;
        if (!dryRun) sf.setTrashed(true);
      }
      report.push('Drive "' + folder.getName() + '": ' + files + ' files, ' + subfolders + ' folders');
    });

    if (!dryRun) {
      dashTouch_();
      logActivity_('system', 'test_data_wiped', 'system', '', 'Go-live reset');
    }
    var out = (dryRun ? 'PREVIEW - nothing changed. Would remove:\n' : 'Test data removed:\n') + report.join('\n');
    Logger.log(out);
    return out;
  } finally {
    if (!dryRun) lock.releaseLock();
  }
}
