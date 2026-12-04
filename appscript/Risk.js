/**
 * JOBVERSE - Risk.gs
 * Risk tiers for form questions: how sure an answer has to be before it goes on
 * an application, decided by what the question is about, not by how confident
 * the AI sounds.
 *
 *  high   - a wrong answer misrepresents the candidate (right to work, criminal
 *           record, diversity data, health, professional standing, ID numbers,
 *           conflicts). Answered only from something on file: the candidate's
 *           own profile field for that topic, or an answer a person gave before
 *           (AnswerBank, Source "person"). Nothing on file: the "prefer not to
 *           say" option for diversity and health questions when the form offers
 *           one, left blank when optional, otherwise a person answers. Never
 *           inferred (no ethnicity from nationality, no "No" to convictions
 *           because nothing says otherwise).
 *  medium - answered as before (salary, declarations, background-check consent),
 *           but listed for the reviewer to check.
 *  low    - everything else.
 *
 * Every high or medium answer that goes on a form is listed for the reviewer
 * as "CHECK" (see autofill.js riskChecks).
 */

/**
 * First match wins, so the narrow topics come first. `evidence`: the Candidates
 * columns that can answer it. `decline`: a "prefer not to say" option is a true
 * answer when nothing is on file.
 */
var RISK_RULES_ = [
  { category: 'identity number', tier: 'high', evidence: [],
    match: /national insurance|\bni (no|number)\b|social security|\bssn\b|passport (no|number)|(id|identity) (card )?(no|number)|date of birth|\bd\.?o\.?b\b|birth ?date|(driver'?s?|driving) licen[cs]e (no|number)|tax (id|number|reference)|\butr\b/i },
  { category: 'criminal record', tier: 'high', evidence: ['NHSUnspentConvictions'],
    match: /criminal|convict|offen[cs]es?\b|\bdbs\b|disclosure and barring|police (record|check|caution)|arrest|felony|misdemeanou?r|pending (charges?|prosecution)|rehabilitation of offenders/i },
  { category: 'professional standing', tier: 'high', evidence: ['NHSFitnessToPractice'],
    match: /fitness to practi[sc]e|struck off|(subject (of|to)|under) (an? )?(investigation|disciplinary|regulatory)|been (dismissed|suspended|barred|disciplined)|regulatory (action|sanction)|removed from (a|the) register/i },
  // Before health: "a long-term health condition" is the disability question, which the profile can answer
  { category: 'diversity: disability', tier: 'high', evidence: ['NHSDisabilityGIS'], decline: true,
    match: /disab|impairment|long.term (health )?condition|reasonable adjustment|guaranteed interview|disability confident/i },
  { category: 'health', tier: 'high', evidence: [], decline: true,
    match: /medical (condition|history|questionnaire|declaration)|health (condition|declaration|questionnaire|problem)|occupational health|vaccinat|immuni[sz]ation|hepatitis|tuberculosis/i },
  { category: 'diversity: gender', tier: 'high', evidence: ['Gender'], decline: true,
    match: /gender|\bsex\b|pronoun|transgender|trans (man|woman|person)/i },
  { category: 'diversity: ethnicity', tier: 'high', evidence: ['NHSEthnicity'], decline: true,
    match: /ethnic|\brace\b|racial/i },
  { category: 'diversity: religion', tier: 'high', evidence: ['NHSReligion'], decline: true,
    match: /religio|\bbelief|\bfaith\b/i },
  { category: 'diversity: sexual orientation', tier: 'high', evidence: ['NHSSexualOrientation'], decline: true,
    match: /sexual orientation|sexuality|\blgbt/i },
  { category: 'diversity: socio-economic background', tier: 'high', evidence: ['NHSSocioEconomicBackground'], decline: true,
    match: /socio.?economic|parents?'? (main )?occupation|main (household )?earner|free school meals|type of school|first (person in your family|generation)|household income/i },
  { category: 'diversity: other', tier: 'high', evidence: [], decline: true,
    match: /veteran|armed forces|military service|marital|married|civil partnership|pregnan|maternity|caring responsibilit|\bcarer\b|\bage (range|group|bracket|band)\b|what is your age|how old are you/i },
  { category: 'right to work', tier: 'high', evidence: ['NHSImmigrationStatus', 'RightToWork', 'VisaStatus', 'Nationality'],
    match: /right to work|authori[sz]ed to work|eligib\w* to (work|be employed)|legally (able|entitled|permitted|allowed) to work|work (permit|authori[sz]ation|visa)|sponsor|\bvisa\b|immigration|citizen(ship)?\b|settled status|indefinite leave|nationality|share code/i },
  { category: 'conflict of interest', tier: 'high', evidence: [],
    match: /are you related to|related to (anyone|any (employee|member|director|person|staff))|relatives? (who )?(work|are employed)|family members? (who )?(work|are employed)|conflict of interest|non.?compete|restrictive covenant|previously (been )?(employed|worked) (by|for|at) (us|this|our)|worked (for|at) (us|our company) before/i },
  { category: 'salary', tier: 'medium',
    match: /salary|compensation|pay (expectation|rate)|rate of pay|expected (pay|rate)|remuneration|day rate|hourly rate/i },
  { category: 'declaration', tier: 'medium',
    match: /\bdeclar|certify|attest|i confirm|true(,)? (and|&) (accurate|complete|correct)|signature|\bsign (here|below)\b|\be-?sign(ature|ed)?\b/i },
  { category: 'background check', tier: 'medium',
    match: /background check|credit check|drug (test|screen)|reference check/i }
];

/**
 * The risk of a question: { tier, category, evidence, decline }. The label decides first; only
 * when it says nothing sensitive do the help text and the section it sits in count - equal
 * opportunities forms ask "Which best describes you?" under a "Diversity monitoring" heading.
 */
function classifyRisk_(label, description, section) {
  var find = function (text) {
    for (var i = 0; i < RISK_RULES_.length; i++) {
      var r = RISK_RULES_[i];
      if (r.match.test(text)) return { tier: r.tier, category: r.category, evidence: r.evidence || [], decline: !!r.decline };
    }
    return null;
  };
  return find(String(label || '')) ||
    find(String(description || '').slice(0, 300)) ||
    (EQUAL_OPPS_SECTION_.test(String(section || '').slice(0, 300))
      ? { tier: 'high', category: 'diversity: other', evidence: [], decline: true } : null) ||
    find(String(section || '').slice(0, 300)) ||
    { tier: 'low', category: '', evidence: [], decline: false };
}

var EQUAL_OPPS_SECTION_ = /equal (employment )?opportunit|diversity|monitoring (form|information|questions)|\beeo\b|voluntary (self.?identification|disclosure)|self.?identif/i;

/** The candidate's own answers on file for this topic: { column: value }, placeholders ("N/A") left out. */
function riskEvidence_(cand, risk) {
  var out = {};
  (risk.evidence || []).forEach(function (col) {
    var v = cand && cand[col];
    if (v != null && String(v).trim() !== '' && !isPlaceholderValue_(v)) out[col] = String(v).trim();
  });
  return out;
}

var DECLINE_OPTION_ = /prefer not|rather not|decline|not (wish|want) to|don'?t (wish|want) to|choose not to|not to (say|disclose|answer|specify)|no answer|withheld|undisclosed|not disclosed/i;

/** The form's "prefer not to say" option (its value), or ''. */
function declineOption_(options) {
  var hit = (options || []).map(function (o) {
    return typeof o === 'string' ? { value: o, text: o } : { value: o && o.value != null && o.value !== '' ? String(o.value) : String((o && o.text) || ''), text: String((o && (o.text || o.label || o.value)) || '') };
  }).filter(function (o) { return DECLINE_OPTION_.test(o.text); });
  return hit.length ? hit[0].value : '';
}

/**
 * What to do with a high-risk question before any AI call. Returns a finished
 * decision when nothing on file can answer it, else null (the AI answers, held
 * to the evidence by riskPrompt_ and checkRiskDecision_).
 */
function highRiskWithoutEvidence_(risk, evidence, fieldInfo) {
  if (risk.tier !== 'high' || Object.keys(evidence).length) return null;
  var why = 'Sensitive question (' + risk.category + ')';
  var options = fieldInfo.options || [];
  var decline = risk.decline ? declineOption_(options) : '';
  if (decline) {
    return { action: 'select', value: decline, confidence: 1,
      reason: why + ': nothing on file, so "prefer not to say"' };
  }
  if (!fieldInfo.required) {
    return { action: 'skip', value: '', confidence: 1, reason: why + ': nothing on file, and it is optional - left blank' };
  }
  return { action: 'human', value: '', confidence: 1,
    reason: why + ': nothing on file to answer it from, and Jobverse never guesses these - a person must answer' +
      (risk.evidence.length ? ' (fill ' + risk.evidence.join(' / ') + ' on the candidate to answer it automatically next time)' : '') };
}

/** Extra instructions for the AI on a high-risk question that has something on file. */
function riskPrompt_(risk, evidence) {
  if (risk.tier !== 'high') return '';
  return '\n\nSENSITIVE QUESTION (' + risk.category + '). Answer it ONLY from these candidate fields, which are the candidate\'s ' +
    'own answers: ' + JSON.stringify(evidence) + '. Do not infer from anything else in the profile (not from nationality, ' +
    'name, location or CV). If these fields do not clearly answer this exact question, return action "human". ' +
    (risk.decline ? 'If they say the candidate prefers not to say, choose the form\'s "prefer not to say" option. ' : '') +
    'Add "basis": the name of the field your answer comes from.';
}

/** Holds the AI to the evidence: a high-risk answer that names no field on file goes to a person. */
function checkRiskDecision_(decision, risk, evidence, fieldInfo) {
  if (risk.tier !== 'high' || !decision || (decision.action !== 'fill' && decision.action !== 'select' && decision.action !== 'check')) return decision;
  var basis = String(decision.basis || '');
  var named = Object.keys(evidence).some(function (k) { return basis.toLowerCase().indexOf(k.toLowerCase()) > -1; });
  if (named) return decision;
  // Something is on file but the AI didn't answer from it: a person decides (never "prefer not to say" over the candidate's data)
  var why = 'Sensitive question (' + risk.category + '): the AI\'s answer did not come from the candidate\'s own fields (' +
    Object.keys(evidence).join(', ') + ')';
  return fieldInfo.required
    ? { action: 'human', value: '', confidence: 1, reason: why + ' - a person must answer' }
    : { action: 'skip', value: '', confidence: 1, reason: why + ' - left blank as it is optional' };
}
