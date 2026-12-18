/**
 * JOBVERSE - BackfillNames.js
 * One-off repair: candidates who submitted the intake form after it moved to
 * "first / middle / last name" were saved with an empty FullName.
 *
 *   previewBackfillNames()  - dry run: logs who would get which name, changes nothing
 *   backfillNames()         - fills FullName on rows where it is empty (never overwrites)
 *                             and renames the candidate's Drive folder from "Unnamed ..."
 *
 * Each blank candidate is matched to the form response whose submit time is
 * closest to CreatedAt (within 10 minutes), preferring the same respondent email.
 */
function previewBackfillNames() { return backfillNames_(true); }
function backfillNames() { return backfillNames_(false); }

function backfillNames_(dryRun) {
  var formId = getConfig_('FORM_ID');
  if (!formId) throw new Error('Config > FORM_ID is empty - no intake form to read names from.');
  var form;
  try { form = FormApp.openById(formId); }
  catch (err) { throw new Error('Cannot open the form in Config > FORM_ID (' + formId.slice(0, 8) + '...' + formId.slice(-4) + ', ' + formId.length + ' chars): ' + err.message); }
  var responses = form.getResponses().map(function (r) {
    var name = nameFromResponse_(r);
    return { name: name, email: String(r.getRespondentEmail() || '').toLowerCase(), ms: r.getTimestamp().getTime() };
  }).filter(function (r) { return r.name; });

  var blanks = readRows_('Candidates', ['CandidateID', 'FullName', 'Email', 'CreatedAt', 'DriveFolderID'])
    .filter(function (c) { return !String(c.FullName || '').trim() && c.CandidateID; });

  var used = {}, lines = [], filled = 0;
  blanks.forEach(function (c) {
    var created = toEpochMs_(c.CreatedAt), email = String(c.Email || '').toLowerCase(), best = null, bestScore = Infinity;
    responses.forEach(function (r, i) {
      var gap = Math.abs(r.ms - created);
      if (used[i] || gap > 10 * 60 * 1000) return;
      var score = gap + (email && r.email === email ? 0 : 5 * 60 * 1000); // same email wins ties
      if (score < bestScore) { bestScore = score; best = i; }
    });
    if (best === null) { lines.push(c.CandidateID + ': no matching form response - fill by hand'); return; }
    used[best] = true;
    var name = responses[best].name;
    lines.push(c.CandidateID + ' (' + (c.Email || 'no email') + ') -> ' + name);
    if (dryRun) return;
    updateRow_('Candidates', c._row, { FullName: name });
    filled++;
    try {
      if (c.DriveFolderID) DriveApp.getFolderById(c.DriveFolderID).setName(name + ' ' + c.CandidateID);
    } catch (err) { lines.push('  (folder not renamed: ' + err.message + ')'); }
  });

  var summary = (dryRun ? 'DRY RUN - nothing changed. ' : 'Filled ' + filled + ' name(s). ') +
    blanks.length + ' candidate(s) had no name.';
  Logger.log(summary + '\n' + lines.join('\n'));
  return summary + '\n' + lines.join('\n');
}

/** "First Middle Last" from a response, or its single full-name answer. */
function nameFromResponse_(response) {
  var a = {};
  response.getItemResponses().forEach(function (ir) {
    var key = matchField_(ir.getItem().getTitle().toLowerCase());
    if (key === 'FullName' || key === 'FirstName' || key === 'MiddleName' || key === 'LastName') a[key] = String(ir.getResponse() || '').trim();
  });
  return a.FullName || [a.FirstName, a.MiddleName, a.LastName].filter(Boolean).join(' ');
}
