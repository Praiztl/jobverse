/**
 * JOBVERSE - PersonAnswers.gs
 * Questions a filled form left for a person, answered in the Console.
 *
 * When the extension can't answer a question, the review it sends lists it
 * (ReviewQueue.PersonReasons) with what kind of answer it takes and the form's
 * options. The Console asks it on the review card; the answer is
 *  - added to the review's Answers, so a form filled again (after approval,
 *    or by Retry) gets it,
 *  - saved to the candidate's answer bank as a person's answer (Learning.gs),
 *    so the next form that asks it is answered without anyone, and
 *  - picked up by the tab waiting for approval (checkApproval), which puts it
 *    into the form there and reports what is still left (updateReview).
 */

var PERSON_ITEM_COLS_ = ['PersonReasons', 'PersonAnswers', 'PersonAnswersAt'];

/** The items as JSON that fits a sheet cell: options trimmed, then dropped from the last items if still too big. */
function personItemsForCell_(items) {
  var list = (items || []).slice(0, 40).map(function (i) {
    var out = { label: String(i.label || '').slice(0, 300), reason: String(i.reason || '').slice(0, 300) };
    if (i.type) out.type = String(i.type).slice(0, 12);
    if (i.required) out.required = true;
    if (i.answered) out.answered = String(i.answered).slice(0, 500);
    if (i.options && i.options.length) out.options = i.options.slice(0, 80).map(function (o) { return String(o).slice(0, 250); });
    return out;
  });
  var json = JSON.stringify(list);
  for (var k = list.length - 1; json.length > 45000 && k >= 0; k--) {
    if (list[k].options) { delete list[k].options; list[k].type = 'text'; json = JSON.stringify(list); }
  }
  while (json.length > 45000 && list.length) { list.pop(); json = JSON.stringify(list); }
  return json;
}

function parseJsonCell_(v, fallback) {
  try { return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
}

/**
 * Console: the questions on a final-application review that need a person, with the answers given so far.
 * { taskId, items: [{label, reason, type, options, required}], answers: {label: value}, answersAt }
 */
function dashPersonItems(key, taskId) {
  requireDashAccess_(key);
  ensureColumns_('ReviewQueue', PERSON_ITEM_COLS_);
  var t = findRow_('ReviewQueue', 'TaskID', taskId, ['TaskID', 'Status'].concat(PERSON_ITEM_COLS_));
  if (!t) throw new Error('Review item not found - it may have been decided already.');
  return { taskId: t.TaskID, status: t.Status, items: parseJsonCell_(t.PersonReasons, []),
    answers: parseJsonCell_(t.PersonAnswers, {}), answersAt: toEpochMs_(t.PersonAnswersAt) };
}

/**
 * Console: answers to those questions. answers: [{label, value}] (blank values are ignored).
 * Saved on the review (and its Answers, for any re-fill), and in the candidate's answer bank.
 */
function dashAnswerPersonItems(key, taskId, answers) {
  requireDashAccess_(key, 'work');
  ensureColumns_('ReviewQueue', PERSON_ITEM_COLS_.concat(['Answers']));
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var t, given = [], items;
  try {
    t = findRow_('ReviewQueue', 'TaskID', taskId);
    if (!t) throw new Error('Review item not found - it may have been decided already.');
    if (t.Status !== 'Awaiting Human') throw new Error('This application has already been decided.');
    items = parseJsonCell_(t.PersonReasons, []);
    var typeOf = {};
    items.forEach(function (i) { typeOf[questionKey_(i.label)] = i; });
    var saved = parseJsonCell_(t.PersonAnswers, {});
    (answers || []).forEach(function (a) {
      var label = String((a && a.label) || '').trim(), value = String((a && a.value) == null ? '' : a.value).trim();
      if (!label || !value) return;
      var item = typeOf[questionKey_(label)] || {};
      if (item.options && item.options.length && item.type !== 'multi' && item.options.indexOf(value) < 0) {
        throw new Error('"' + value.slice(0, 60) + '" is not one of the options for "' + label.slice(0, 60) + '"');
      }
      saved[label] = value.slice(0, 5000);
      given.push({ label: label, value: value.slice(0, 5000), action: item.type === 'choice' || item.type === 'multi' ? 'select' : 'fill',
        options: item.options || [], by: 'person' });
    });
    if (!given.length) throw new Error('Enter at least one answer');

    // A re-fill takes the answers in form order by label: replace any earlier answer to the same question
    var keys = {};
    given.forEach(function (g) { keys[questionKey_(g.label)] = true; });
    var list = parseJsonCell_(t.Answers, []).filter(function (a) { return !keys[questionKey_(a.label)]; })
      .concat(given.map(function (g) { return { label: g.label, value: g.value, action: g.action, byPerson: true }; }));
    updateRow_('ReviewQueue', t._row, { PersonAnswers: JSON.stringify(saved).slice(0, 48000), PersonAnswersAt: new Date(),
      Answers: answersForCell_(list) });
  } finally {
    lock.releaseLock();
  }
  try {
    apiRecordAnswers_({ candidateId: t.CandidateID, applicationId: t.RefID, answers: given });
  } catch (e) {
    logActivity_('system', 'error', 'review', taskId, 'Answer bank not updated: ' + e.message);
  }
  logActivity_(dashActor_(), 'person_answers_given', 'review', taskId,
    given.length + ' answer(s): ' + given.map(function (g) { return g.label.slice(0, 60); }).join('; ').slice(0, 400));
  dashTouch_();
  return { saved: given.length };
}

/**
 * Extension: after putting a person's answers into the waiting form, what the review shows now.
 * { taskId, applicationId, personReasons, needsPerson, answers?, snapshot? }
 */
function apiUpdateReview_(req) {
  ensureColumns_('ReviewQueue', PERSON_ITEM_COLS_.concat(['Answers']));
  var t = findRow_('ReviewQueue', 'TaskID', req.taskId);
  if (!t) throw new Error('Task not found');
  if (t.Status !== 'Awaiting Human') return { updated: false };
  var patch = { PersonReasons: personItemsForCell_(req.personReasons) };
  if (req.snapshot) patch.AIFindings = JSON.stringify(req.snapshot).slice(0, 40000);
  if (req.answers) {
    // Keep the person's answers even if the page no longer showed them (an earlier page of the form)
    var mine = parseJsonCell_(t.Answers, []).filter(function (a) { return a.byPerson; });
    var have = {};
    req.answers.forEach(function (a) { have[questionKey_(a.label)] = true; });
    patch.Answers = answersForCell_(req.answers.concat(mine.filter(function (a) { return !have[questionKey_(a.label)]; })));
  }
  updateRow_('ReviewQueue', t._row, patch);
  var app = req.applicationId ? findRow_('Applications', 'ApplicationID', req.applicationId, ['Status']) : null;
  if (app) updateRow_('Applications', app._row, { NeedsPerson: Number(req.needsPerson) || 0 });
  dashTouch_();
  return { updated: true };
}
