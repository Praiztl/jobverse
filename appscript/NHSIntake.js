/**
 * JOBVERSE - NHSIntake.gs
 * The NHS part of the intake form. The live form was created once by
 * createJobverseForm() and then had its CV upload questions added by hand, so
 * it is never rebuilt: addNHSQuestionsToIntakeForm() adds these questions to it
 * in place, once (it does nothing if they are already there).
 *
 * At the end of the form: "Are you applying for NHS jobs?". Yes opens a page
 * with the questions NHS Jobs applications ask - legal declarations and
 * equality monitoring - in NHS Jobs' own wording and options, so the
 * extension can give exactly the candidate's answer. No submits the form.
 * Intake.gs stores the answers on the Candidates row (NHSCandidate and the
 * NHS... columns). Nothing here is ever answered by the AI.
 */

var NHS_INTAKE_GATE_TITLE_ = 'ARE YOU APPLYING FOR NHS JOBS?';

/** NHS Jobs' equality monitoring options (NHS ESR categories). */
var NHS_ETHNIC_GROUPS_ = [
  'White - British', 'White - Irish', 'White - Any other White background',
  'Mixed - White & Black Caribbean', 'Mixed - White & Black African', 'Mixed - White & Asian', 'Mixed - Any other mixed background',
  'Asian or Asian British - Indian', 'Asian or Asian British - Pakistani', 'Asian or Asian British - Bangladeshi', 'Asian or Asian British - Any other Asian background',
  'Black or Black British - Caribbean', 'Black or Black British - African', 'Black or Black British - Any other Black background',
  'Chinese', 'Any other ethnic group', 'I do not wish to disclose my ethnic origin'
];
var NHS_RELIGIONS_ = ['Atheism', 'Buddhism', 'Christianity', 'Hinduism', 'Islam', 'Jainism', 'Judaism', 'Sikhism', 'Other',
  'I do not wish to disclose my religion/belief'];
var NHS_ORIENTATIONS_ = ['Bisexual', 'Gay', 'Heterosexual', 'Lesbian', 'Other sexual orientation', 'Undecided',
  'I do not wish to disclose my sexual orientation'];
var NHS_HOUSEHOLD_EARNER_ = [
  'Modern professional occupations', 'Clerical and intermediate occupations', 'Senior managers or administrators',
  'Technical and craft occupations', 'Routine manual and service occupations', 'Middle or junior managers',
  'Traditional professional occupations', 'Long-term unemployed', 'Other such as retired or this question does not apply to me',
  "I don't know", 'I prefer not to say'
];

var NHS_IMMIGRATION_TITLE_ = 'WHAT IS YOUR UK IMMIGRATION STATUS?';
/** The statuses NHS and Trac applications ask about (worded close to Trac's options). */
var NHS_IMMIGRATION_STATUSES_ = [
  'British citizen', 'Irish national', 'EU Settlement Scheme - Settled status', 'EU Settlement Scheme - Pre-Settled status',
  'EU/EEA or Swiss national (not applied to the EU Settlement Scheme)', 'Indefinite Leave to Remain',
  'Skilled Worker visa (sponsored by my current employer)', 'Health and Care Worker visa (sponsored by my current employer)',
  'British National (Overseas) visa', 'Intra-company visa', 'Graduate visa', 'Student visa', 'Dependant visa',
  'I do not yet have the right to work in the UK and need visa sponsorship', 'Other'
];

/** Adds the immigration status question at the end of the NHS page (the form's last page), once. */
function addNHSImmigrationQuestion_(form) {
  if (form.getItems().some(function (i) { return i.getTitle().trim().toUpperCase() === NHS_IMMIGRATION_TITLE_; })) return false;
  form.addListItem().setTitle(NHS_IMMIGRATION_TITLE_)
    .setHelpText('The status you hold now. NHS and Trac applications ask it as a legal declaration, so it is given exactly as you choose it.')
    .setChoiceValues(NHS_IMMIGRATION_STATUSES_).setRequired(true);
  return true;
}

function nhsIntakeQuestionsAdded_() { return getConfig_('NHS_INTAKE_FORM_ID') === String(getConfig_('FORM_ID') || '') && !!getConfig_('FORM_ID'); }

/** Run once from the Apps Script editor (or the Console's NHS jobs page, as an Admin). Safe to run again. */
function addNHSQuestionsToIntakeForm() {
  var formId = getConfig_('FORM_ID');
  if (!formId) throw new Error('Config > FORM_ID is empty - there is no intake form to add the NHS questions to.');
  var form = FormApp.openById(formId);
  var done = function (already) {
    setConfig_('NHS_INTAKE_FORM_ID', formId);
    return { already: already, editUrl: form.getEditUrl(), liveUrl: form.getPublishedUrl() };
  };
  if (form.getItems().some(function (i) { return i.getTitle().trim().toUpperCase() === NHS_INTAKE_GATE_TITLE_; })) {
    // Forms made before the immigration question existed get it added at the end of their NHS page
    if (addNHSImmigrationQuestion_(form)) logActivity_('system', 'nhs_intake_question_added', 'form', formId, NHS_IMMIGRATION_TITLE_);
    return done(true);
  }

  var gate = form.addMultipleChoiceItem().setTitle(NHS_INTAKE_GATE_TITLE_)
    .setHelpText('NHS applications ask some legal declarations and equality questions. If you answer Yes, the next page asks them, ' +
      'so your applications give exactly your answers.')
    .setRequired(true);
  var page = form.addPageBreakItem().setTitle('NHS APPLICATIONS')
    .setHelpText('Your own answers, given word for word on NHS Jobs applications. The equality questions are used for monitoring only ' +
      'and never affect shortlisting - each has an option not to say.');
  gate.setChoices([gate.createChoice('Yes', page), gate.createChoice('No', FormApp.PageNavigationType.SUBMIT)]);

  var yesNo = function (title, help) {
    var q = form.addMultipleChoiceItem().setTitle(title).setRequired(true);
    if (help) q.setHelpText(help);
    q.setChoiceValues(['Yes', 'No']);
  };
  yesNo('DO YOU HAVE ANY UNSPENT CONVICTIONS, CAUTIONS, REPRIMANDS OR FINAL WARNINGS?',
    'Under the Rehabilitation of Offenders Act 1974. If you are unsure, answer as you would on the application itself.');
  form.addParagraphTextItem().setTitle('IF YES, GIVE DETAILS OF YOUR UNSPENT CONVICTIONS').setRequired(false);
  yesNo('ARE YOU CURRENTLY SUBJECT TO ANY FITNESS TO PRACTISE INVESTIGATION OR PROCEEDINGS BY A LICENSING OR REGULATORY BODY?');
  form.addParagraphTextItem().setTitle('IF YES, GIVE DETAILS OF THE FITNESS TO PRACTISE INVESTIGATION').setRequired(false);
  yesNo('DO YOU WANT TO APPLY UNDER THE GUARANTEED INTERVIEW SCHEME (DISABILITY CONFIDENT)?',
    'For applicants with a disability who meet the essential criteria for a job.');
  form.addListItem().setTitle('WHAT IS YOUR ETHNIC GROUP?').setChoiceValues(NHS_ETHNIC_GROUPS_).setRequired(true);
  form.addListItem().setTitle('WHAT IS YOUR RELIGION OR BELIEF?').setChoiceValues(NHS_RELIGIONS_).setRequired(true);
  form.addListItem().setTitle('WHAT IS YOUR SEXUAL ORIENTATION?').setChoiceValues(NHS_ORIENTATIONS_).setRequired(true);
  form.addListItem().setTitle('WHAT WAS THE OCCUPATION OF YOUR MAIN HOUSEHOLD EARNER WHEN YOU WERE ABOUT 14?')
    .setChoiceValues(NHS_HOUSEHOLD_EARNER_).setRequired(true);
  addNHSImmigrationQuestion_(form);

  logActivity_('system', 'nhs_intake_questions_added', 'form', formId, form.getEditUrl());
  return done(false);
}

/** Console (Admins): add the NHS questions to the live intake form. */
function dashAddNHSIntakeQuestions(key) {
  requireDashAccess_(key, 'admin');
  return addNHSQuestionsToIntakeForm();
}

/**
 * The Candidates fields from an intake response's NHS answers. "Yes" to a
 * declaration is stored with the details the candidate gave ("Yes - ..."), the
 * way the NHS flow expects it.
 */
function nhsIntakeFields_(answers) {
  var out = {};
  if (!answers.NHSCandidate) return out;
  out.NHSCandidate = /^yes/i.test(answers.NHSCandidate) ? 'Yes' : '';
  if (!out.NHSCandidate) return out;
  var withDetails = function (answer, details) {
    answer = String(answer || '').trim();
    details = String(details || '').trim();
    return /^yes$/i.test(answer) && details ? 'Yes - ' + details : answer;
  };
  out.NHSUnspentConvictions = withDetails(answers.NHSUnspentConvictions, answers.NHSConvictionDetails);
  out.NHSFitnessToPractice = withDetails(answers.NHSFitnessToPractice, answers.NHSFitnessDetails);
  ['NHSDisabilityGIS', 'NHSEthnicity', 'NHSReligion', 'NHSSexualOrientation', 'NHSSocioEconomicBackground', 'NHSImmigrationStatus'].forEach(function (k) {
    out[k] = String(answers[k] || '').trim();
  });
  return out;
}

/** Console toggle: marks a candidate as one who applies for NHS jobs (or not). */
function dashSetCandidateNHS(key, candidateId, on) {
  requireDashAccess_(key, 'work');
  var c = findRow_('Candidates', 'CandidateID', candidateId, ['CandidateID']);
  if (!c) throw new Error('Candidate not found');
  ensureColumns_('Candidates', ['NHSCandidate']);
  updateRow_('Candidates', c._row, { NHSCandidate: on ? 'Yes' : 'No' });
  logActivity_(dashActor_(), on ? 'candidate_nhs_on' : 'candidate_nhs_off', 'candidate', candidateId, '');
  return true;
}

/** An NHS candidate: marked so (intake or the Console), or has a saved NHS search - unless someone switched it off. */
function isNHSCandidate_(c) {
  var flag = String(c.NHSCandidate || '').trim();
  if (/^no$/i.test(flag)) return false;
  return /^yes$/i.test(flag) || !!c.NHSSearch;
}
