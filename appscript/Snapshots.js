/**
 * JOBVERSE - Snapshots.gs
 * Failure snapshots: pages where a run needed a person, kept so a fix can be
 * tested against the real page offline and kept from breaking again.
 *
 * The extension sends the page as standalone HTML (taken before filling, the
 * candidate's details replaced with placeholders) with the problems found on it
 * and how its code read the page then. The HTML goes to a private Drive folder
 * (Config SNAPSHOT_FOLDER_ID, created on first use); the Snapshots tab lists them.
 * The same problem on the same site is kept once a fortnight, not on every run.
 *
 * tests/replay.js (extension repo) pulls them, replays each against the current
 * code and compares with the reading a person accepted (golden files in git).
 * Status in the tab: New -> Fixed (a golden file covers it) or Ignored.
 * Config FAILURE_SNAPSHOTS = off stops saving.
 */

var SNAP_SHEET_ = 'Snapshots';
var SNAP_COLS_ = ['SnapshotID', 'CreatedAt', 'Kind', 'Host', 'URL', 'ApplicationID', 'CandidateID', 'Issues', 'Reading',
  'FileID', 'FileURL', 'Signature', 'ExtVersion', 'Status', 'Notes'];
var SNAP_DEDUPE_DAYS_ = 14;
var SNAP_MAX_CHARS_ = 6 * 1024 * 1024;

function snapshotFolder_() {
  var id = getConfig_('SNAPSHOT_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* deleted: make a new one */ } }
  var folder = DriveApp.createFolder('Jobverse failure snapshots');
  folder.setDescription('Pages where a Jobverse run needed a person (Snapshots.gs). Candidate details are replaced with placeholders.');
  setConfig_('SNAPSHOT_FOLDER_ID', folder.getId());
  return folder;
}

/** The same kind of problem on the same site: host + kind + the questions it was about. */
function snapshotSignature_(kind, host, issues) {
  var labels = (issues || []).map(function (i) { return questionKey_(i.label).slice(0, 60); }).filter(Boolean).sort();
  var basis = [String(host || '').replace(/^www\./, ''), kind || ''].concat(labels).join('|');
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, basis)).slice(0, 22);
}

function apiSaveSnapshot_(req) {
  if (String(getConfig_('FAILURE_SNAPSHOTS')).toLowerCase() === 'off') return { skipped: 'off' };
  var html = String(req.html || '');
  if (!html) return { skipped: 'empty' };
  if (html.length > SNAP_MAX_CHARS_) return { skipped: 'too big' };
  var issues = (req.issues || []).slice(0, 40);
  var sig = snapshotSignature_(req.kind, req.host, issues);

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    learningSheet_(SNAP_SHEET_, SNAP_COLS_);
    var since = Date.now() - SNAP_DEDUPE_DAYS_ * 24 * 3600 * 1000;
    var dup = readRows_(SNAP_SHEET_, ['SnapshotID', 'CreatedAt', 'Signature', 'Status']).some(function (r) {
      return r.Signature === sig && r.Status !== 'Fixed' && toEpochMs_(r.CreatedAt) > since;
    });
    if (dup) return { skipped: 'duplicate' };
    var id = newId_('SNAP');
    var file = snapshotFolder_().createFile(Utilities.newBlob(html, 'text/html', id + ' ' + String(req.host || '').slice(0, 60) + '.html'));
    appendObject_(SNAP_SHEET_, {
      SnapshotID: id, CreatedAt: new Date(), Kind: String(req.kind || 'form').slice(0, 20), Host: String(req.host || '').slice(0, 120),
      URL: String(req.url || '').slice(0, 500), ApplicationID: req.applicationId || '', CandidateID: req.candidateId || '',
      Issues: JSON.stringify(issues).slice(0, 20000), Reading: JSON.stringify(req.reading || null).slice(0, 45000),
      FileID: file.getId(), FileURL: file.getUrl(), Signature: sig, ExtVersion: String(req.extVersion || '').slice(0, 20), Status: 'New'
    });
    return { saved: id };
  } finally {
    lock.releaseLock();
  }
}

/** Snapshots newest first (no HTML): [{ id, createdAt, kind, host, url, issues, status, extVersion }]. */
function apiListSnapshots_(req) {
  if (!sheet_(SNAP_SHEET_)) return [];
  var want = req.status ? [].concat(req.status) : null;
  return readRows_(SNAP_SHEET_, ['SnapshotID', 'CreatedAt', 'Kind', 'Host', 'URL', 'Issues', 'Status', 'ExtVersion'])
    .filter(function (r) { return r.SnapshotID && (!want || want.indexOf(r.Status) > -1); })
    .reverse().slice(0, Number(req.limit) || 300)
    .map(function (r) {
      var issues = [];
      try { issues = JSON.parse(r.Issues || '[]'); } catch (e) {}
      return { id: r.SnapshotID, createdAt: toEpochMs_(r.CreatedAt), kind: r.Kind, host: r.Host, url: r.URL, issues: issues,
        status: r.Status, extVersion: r.ExtVersion };
    });
}

/** One snapshot with its page: { id, kind, host, url, issues, reading, status, html }. */
function apiGetSnapshot_(req) {
  var r = sheet_(SNAP_SHEET_) ? findRow_(SNAP_SHEET_, 'SnapshotID', req.id) : null;
  if (!r) throw new Error('Snapshot not found: ' + req.id);
  var parse = function (v, d) { try { return JSON.parse(v); } catch (e) { return d; } };
  return {
    id: r.SnapshotID, createdAt: toEpochMs_(r.CreatedAt), kind: r.Kind, host: r.Host, url: r.URL,
    issues: parse(r.Issues || '[]', []), reading: parse(r.Reading || 'null', null), status: r.Status, extVersion: r.ExtVersion,
    html: DriveApp.getFileById(r.FileID).getBlob().getDataAsString('UTF-8')
  };
}

/** Marks a snapshot Fixed (a golden file now covers it), Ignored, or New again. */
function apiSetSnapshotStatus_(req) {
  if (['New', 'Fixed', 'Ignored'].indexOf(req.status) === -1) throw new Error('Status must be New, Fixed or Ignored');
  var r = sheet_(SNAP_SHEET_) ? findRow_(SNAP_SHEET_, 'SnapshotID', req.id, ['SnapshotID']) : null;
  if (!r) throw new Error('Snapshot not found: ' + req.id);
  var patch = { Status: req.status };
  if (req.notes != null) patch.Notes = String(req.notes).slice(0, 1000);
  updateRow_(SNAP_SHEET_, r._row, patch);
  return { ok: true };
}
