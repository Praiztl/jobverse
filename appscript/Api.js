/**
 * JOBVERSE MVP - Api.gs
 * One web app deployment serves both:
 *  - GET  (no params)      -> the dashboard (Dashboard.html)
 *  - POST (JSON + token)   -> the Chrome extension API
 *
 * Extension requests are authenticated with the shared API_TOKEN from Config.
 *
 * The deployment has to stay "Anyone, even anonymous" so the extension and
 * worker can POST without a Google login, which means anyone holding the
 * /exec URL can GET it too. The dashboard is therefore only served to a
 * known person (Users.gs): their personal ?key= link, the deploying account,
 * or the old shared DASHBOARD_KEY link (as the Owner). Every dash* RPC
 * re-checks the key and the person's role. Everything else server-side is
 * private (trailing underscore), so google.script.run can't reach it.
 */

function doGet(e) {
  var key = (e && e.parameter && e.parameter.key) || '';
  var user = dashUser_(key);
  if (!user) {
    // Plain text, not HtmlService: an HtmlService page would carry google.script.run
    return ContentService.createTextOutput('Access denied. Open the Jobverse Console with your personal sign-in link ' +
      '(ask an admin for a new one if it stopped working).');
  }
  try { noteUserSeen_(user); } catch (ignored) {}
  var t = HtmlService.createTemplateFromFile('Dashboard');
  t.dashKey = key;
  t.me = { id: user.id, name: user.name, email: user.email, role: user.role, perms: ROLE_PERMS_[user.role] || [] };
  return t.evaluate()
    .setTitle('Jobverse Console')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * First line of every dash* RPC: google.script.run calls are reachable by anyone
 * who has the page. perm: 'view' (default), 'work' or 'admin' - see ROLE_PERMS_.
 * Returns the person, who is also what the log records (dashActor_).
 */
function requireDashAccess_(key, perm) {
  var user = dashUser_(key);
  if (!user) throw new Error('Access denied - reopen the Jobverse Console with your personal sign-in link.');
  if (!userCan_(user, perm || 'view')) {
    throw new Error('Your role (' + user.role + ') cannot do this' +
      (perm === 'admin' ? ' - only an Admin can.' : ' - ask an Admin to change your role.'));
  }
  DASH_USER_ = user;
  return user;
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    var token = getConfig_('API_TOKEN');
    if (!token || req.token !== token) throw new Error('Unauthorised');
    setCaller_(req.userKey, req.ext);
    var handlers = {
      listCandidates: apiListCandidates_,
      getCandidatePayload: apiGetCandidatePayload_,
      analyseJob: apiAnalyseJob_,
      analyseJobPosting: apiAnalyseJobPosting_,
      buildTailoredCV: apiBuildTailoredCV_,
      buildCoverLetter: apiBuildCoverLetter_,
      startApplication: apiStartApplication_,
      precheckApplication: apiPrecheckApplication_,
      answerQuestion: apiAnswerQuestion_,
      answerField: apiAnswerField_,
      decideClick: apiDecideClick_,
      chooseNextStep: apiChooseNextStep_,
      visualCheck: apiVisualCheck_,
      requestReview: apiRequestReview_,
      checkApproval: apiCheckApproval_,
      captchaPause: apiCaptchaPause_,
      confirmSubmission: apiConfirmSubmission_,
      claimSubmission: apiClaimSubmission_,
      reportError: apiReportError_,
      listProspects: apiListProspects_,
      updateProspectStatus: apiUpdateProspectStatus_,
      claimProspect: apiClaimProspect_,
      nextQueuedProspect: apiNextQueuedProspect_,
      getCandidateCVText: apiGetCandidateCVText_,
      generateNHSStatement: apiGenerateNHSStatement_,
      createNHSFollowUp: apiCreateNHSFollowUp_,
      checkPlatformAccount: apiCheckPlatformAccount_,
      recordPlatformAccount: apiRecordPlatformAccount_,
      platformAccount: apiPlatformAccount_,
      reviewDocument: apiReviewDocument_,
      approvedAnswers: apiApprovedAnswers_,
      recordAnswers: apiRecordAnswers_,
      answerBank: apiAnswerBank_,
      siteRecipe: apiSiteRecipe_,
      recordSiteRecipe: apiRecordSiteRecipe_,
      saveSnapshot: apiSaveSnapshot_,
      listSnapshots: apiListSnapshots_,
      getSnapshot: apiGetSnapshot_,
      setSnapshotStatus: apiSetSnapshotStatus_,
      otherCandidateIdentities: apiOtherCandidateIdentities_,
      updatePlatformAccount: apiUpdatePlatformAccount_,
      findAccountEmail: apiFindAccountEmail_,
      exportDocumentPdf: apiExportDocumentPdf_,
      listApplicationsByStatus: apiListApplicationsByStatus_,
      whoAmI: apiWhoAmI_,
      queueSummary: apiQueueSummary_,
      takeOverQueue: apiTakeOverQueue_,
      previewNHSJobs: apiPreviewNHSJobs_,
      nextNHSSearch: apiNextNHSSearch_,
      dashProfile: apiDashProfile_,
      runHealth: apiRunHealth_,
      updateReview: apiUpdateReview_,
      resolveLinks: apiResolveLinks_,
      resolveProspectLinks: apiResolveProspectLinks_,
      emailApplication: apiEmailApplication_,
      emailProspectsBackfill: apiEmailProspectsBackfill_,
      exportLearning: apiExportLearning_,
      importLearning: apiImportLearning_,
      nhsSearchQueue: apiNHSSearchQueue_,
      staffLogCheck: apiStaffLogCheck_,
      confirmation: apiConfirmation_,
      saveNHSSearchResults: apiSaveNHSSearchResults_
    };
    if (!handlers[req.action]) throw new Error('Unknown action: ' + req.action);
    out = { ok: true, data: handlers[req.action](req) };
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}
 
/* --------------------------- extension handlers -------------------------- */
 
function apiListCandidates_(req) {
  return readRows_('Candidates', ['CandidateID', 'FullName', 'Email', 'Status', 'Active'])
    .filter(function (c) { return c.Status !== 'Archived' && String(c.Active).toUpperCase() !== 'FALSE'; })
    .map(function (c) {
      return { id: c.CandidateID, name: c.FullName, email: c.Email, status: c.Status };
    });
}
 
function apiGetCandidatePayload_(req) {
  var c = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (!c) throw new Error('Candidate not found');
  var profile = {};
  try { profile = JSON.parse(c.AIProfileJSON || '{}'); } catch (ignored) {}
  // Profiles often say "nil" / "N/A" for a link the candidate doesn't have: that is no link, not text to type
  var link = function (v) { return isPlaceholderValue_(v) ? '' : v; };
  return {
    id: c.CandidateID,
    fields: {
      fullName: c.FullName, email: c.Email, phone: c.Phone, location: c.Location, address: link(c.Address), preferredLocations: c.PreferredLocations,
      rightToWork: c.RightToWork, visa: c.VisaStatus, licence: c.DrivingLicence,
      minSalary: c.MinSalary, noticePeriod: c.NoticePeriod, linkedin: link(c.LinkedIn),
      github: link(c.GitHub), portfolio: link(c.Portfolio), relocate: c.WillingToRelocate,
      workModel: c.WorkModel, employmentType: c.EmploymentType,
      registrations: c.Registrations, nationality: c.Nationality, gender: c.Gender,
      NHSUnspentConvictions: c.NHSUnspentConvictions, NHSFitnessToPractice: c.NHSFitnessToPractice,
      NHSDisabilityGIS: c.NHSDisabilityGIS, NHSEthnicity: c.NHSEthnicity,
      NHSReligion: c.NHSReligion, NHSSexualOrientation: c.NHSSexualOrientation,
      NHSSocioEconomicBackground: c.NHSSocioEconomicBackground, NHSImmigrationStatus: c.NHSImmigrationStatus,
      applicationEmail: c.ApplicationEmail, applicationPassword: c.ApplicationPassword
    },
    profile: profile,
    cvFileId: c.CVFileID,
    autoConsent: String(getConfig_('AUTO_TICK_CONSENT') || '').toLowerCase() !== 'off'
  };
}
 
function apiAnalyseJob_(req) {
  var jobId = analysedJobId_(req.candidateId, req.jobUrl) || runJobAnalyst_(req.candidateId, req.jobUrl, req.jdText, req.ats);
  var job = findRow_('Jobs', 'JobID', jobId);
  var cv = currentDocForJob_('CVVersions', jobId, req.candidateId) ||
    findRow_('CVVersions', 'VersionID', runResumeBuilder_(req.candidateId, jobId, req.tone));
  var letter = currentDocForJob_('CoverLetters', jobId, req.candidateId) ||
    findRow_('CoverLetters', 'LetterID', runCoverLetterBuilder_(req.candidateId, jobId, req.tone));

  return {
    jobId: jobId, company: job.Company, title: job.JobTitle, suitability: job.SuitabilityScore,
    cvUrl: cv.DocURL, letterUrl: letter.DocURL
  };
}

/**
 * The job this candidate already has analysed for this URL, if any. A job run
 * again - its tab reloaded mid-way, a retry, the worker and the extension on
 * the same prospect - reuses its analysis and documents instead of writing
 * (and queueing for review) another CV and cover letter every time.
 */
function analysedJobId_(candidateId, jobUrl) {
  if (!jobUrl) return '';
  var key = normaliseJobKey_(jobUrl);
  var jobs = readRows_('Jobs', ['JobID', 'CandidateID', 'JobURL']);
  for (var i = jobs.length - 1; i >= 0; i--) {
    if (jobs[i].CandidateID === candidateId && jobs[i].JobURL && normaliseJobKey_(jobs[i].JobURL) === key) return jobs[i].JobID;
  }
  return '';
}

/** Newest CV version / cover letter written for a job, or null. Revisions are newer rows, so they win. */
function latestDocForJob_(sheetName, jobId) {
  var rows = readRows_(sheetName, ['JobID', 'DocURL', 'CreatedAt']).filter(function (r) { return r.JobID === jobId && r.DocURL; });
  return rows.length ? rows[rows.length - 1] : null;
}

/** latestDocForJob_, but null when it was written from a CV the candidate has since replaced. */
function currentDocForJob_(sheetName, jobId, candidateId) {
  var doc = latestDocForJob_(sheetName, jobId);
  if (!doc) return null;
  var cand = findRow_('Candidates', 'CandidateID', candidateId, ['CVUpdatedAt']);
  var replaced = cand ? toEpochMs_(cand.CVUpdatedAt) : 0;
  return replaced && toEpochMs_(doc.CreatedAt) < replaced ? null : doc;
}

/*
 * analyseJob split into three calls so the extension can show each stage and
 * build the CV and cover letter in parallel (two concurrent executions).
 * analyseJob stays for the worker and older extension builds.
 */
function apiAnalyseJobPosting_(req) {
  var jobId = analysedJobId_(req.candidateId, req.jobUrl) || runJobAnalyst_(req.candidateId, req.jobUrl, req.jdText, req.ats);
  var job = findRow_('Jobs', 'JobID', jobId);
  // Build the candidate profile now, so the parallel CV and letter calls
  // don't both try to create it.
  var cand = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (cand && !cand.AIProfileJSON) runResumeAnalyst_(req.candidateId);
  return { jobId: jobId, company: job.Company, title: job.JobTitle, suitability: job.SuitabilityScore };
}

function apiBuildTailoredCV_(req) {
  var existing = currentDocForJob_('CVVersions', req.jobId, req.candidateId);
  if (existing) return { cvUrl: existing.DocURL };
  var cvId = runResumeBuilder_(req.candidateId, req.jobId, req.tone, null, !!req.deferReview);
  return { cvUrl: findRow_('CVVersions', 'VersionID', cvId).DocURL, versionId: cvId };
}

function apiBuildCoverLetter_(req) {
  var existing = currentDocForJob_('CoverLetters', req.jobId, req.candidateId);
  if (existing) return { letterUrl: existing.DocURL };
  var letterId = runCoverLetterBuilder_(req.candidateId, req.jobId, req.tone, null, !!req.deferReview);
  return { letterUrl: findRow_('CoverLetters', 'LetterID', letterId).DocURL, letterId: letterId };
}

/** The Reviewer Agent's check of a document built with deferReview. It runs while the form is being filled. */
function apiReviewDocument_(req) {
  var isCV = req.type === 'CV';
  var doc = findRow_(isCV ? 'CVVersions' : 'CoverLetters', isCV ? 'VersionID' : 'LetterID', req.refId, ['DocID']);
  if (!doc) throw new Error('Document not found: ' + req.refId);
  var done = readRows_('ReviewQueue', ['Type', 'RefID']).some(function (t) { return t.Type === req.type && t.RefID === req.refId; });
  if (done) return { reviewed: false };
  runReviewerAgent_(req.type, req.refId, req.candidateId, req.jobId, DocumentApp.openById(doc.DocID).getBody().getText());
  return { reviewed: true };
}

/** Created on that yyyy-MM-dd day. A row with a blank or unreadable date, added by hand, simply isn't - it must not stop the queue. */
function createdOn_(app, day) {
  var ms = toEpochMs_(app.CreatedAt);
  return !!ms && Utilities.formatDate(new Date(ms), 'GMT', 'yyyy-MM-dd') === day;
}

function apiPrecheckApplication_(req) {
  var cand = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (!cand) throw new Error('Candidate not found');
  if (String(cand.Active).toUpperCase() === 'FALSE') return { block: 'inactive' };
 
  var allApps = readRows_('Applications', ['CandidateID', 'Status', 'JobURL', 'Company', 'JobTitle', 'CreatedAt']);
  if (alreadyApplied_(allApps, req)) return { block: 'duplicate' };

  var target = parseInt(cand.TargetApplications || getConfig_('DEFAULT_TARGET_APPLICATIONS') || '50', 10);
  var totalForCand = allApps.filter(function (a) { return a.CandidateID === req.candidateId && countsAsApplication_(a.Status); }).length;
  if (target > 0 && totalForCand >= target) return { block: 'targetMet', target: target };
 
  var limit = parseInt(getConfig_('MAX_APPS_PER_CANDIDATE_PER_DAY') || '15', 10);
  var today = Utilities.formatDate(new Date(), 'GMT', 'yyyy-MM-dd');
  var todayCount = allApps.filter(function (a) {
    return a.CandidateID === req.candidateId && countsAsApplication_(a.Status) && createdOn_(a, today);
  }).length;
  if (todayCount >= limit) return { block: 'throttled', limit: limit };

  // If this job URL was already analysed, check suitability before spending more API credits.
  if (req.jobUrl) {
    var existingJobId = analysedJobId_(req.candidateId, req.jobUrl);
    if (existingJobId) {
      var existingJob = findRow_('Jobs', 'JobID', existingJobId);
      var minSuit = parseInt(getConfig_('MIN_SUITABILITY_SCORE') || '40', 10);
      if (existingJob && existingJob.SuitabilityScore != null && existingJob.SuitabilityScore < minSuit) {
        return { block: 'lowSuitability', score: existingJob.SuitabilityScore, min: minSuit };
      }
    }
  }

  return { block: null, target: target, doneSoFar: totalForCand };
}
 
/**
 * This candidate already has this job: the same link, or the same company and
 * title under another link. Compared from each row's own link and names rather
 * than a stored hash, so a change to what counts as the same link applies to
 * every past application too.
 */
function alreadyApplied_(apps, req) {
  var link = req.jobUrl ? normaliseJobKey_(req.jobUrl) : '';
  var host = req.jobUrl ? normaliseDomain_(req.jobUrl) : '';
  var job = prospectJobKey_(req.company, req.jobTitle);
  return apps.some(function (a) {
    if (a.CandidateID !== req.candidateId || !countsAsApplication_(a.Status)) return false;
    if (link && a.JobURL && normaliseJobKey_(a.JobURL) === link) return true;
    if (!job || prospectJobKey_(a.Company, a.JobTitle) !== job) return false;
    // Same company and title, but two different links on the same site are two vacancies: an ATS gives
    // each its own link, and the job analysis drops the location from titles ("Senior Java Developer"
    // in London and in Montreal). Different sites are the same job found twice (a board and the employer).
    return !(host && a.JobURL && normaliseDomain_(a.JobURL) === host);
  });
}

function apiStartApplication_(req) {
  // The worker and the extension can start the same job at once: check-then-append under one lock
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return startApplicationLocked_(req); } finally { lock.releaseLock(); }
}

function startApplicationLocked_(req) {
  var cand = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (!cand) throw new Error('Candidate not found');
 
  if (String(cand.Active).toUpperCase() === 'FALSE') return { inactive: true };
 
  var basis = req.candidateId + '|' + normaliseJobKey_(req.jobUrl, req.company, req.jobTitle);
  var hash = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, basis)).slice(0, 24);
 
  var allApps = readRows_('Applications', ['CandidateID', 'Status', 'JobURL', 'Company', 'JobTitle', 'CreatedAt']);
  if (alreadyApplied_(allApps, req)) return { duplicate: true };

  var target = parseInt(cand.TargetApplications || getConfig_('DEFAULT_TARGET_APPLICATIONS') || '50', 10);
  var totalForCand = allApps.filter(function (a) {
    return a.CandidateID === req.candidateId && countsAsApplication_(a.Status);
  }).length;
  if (target > 0 && totalForCand >= target) return { targetMet: true, target: target };
 
  var limit = parseInt(getConfig_('MAX_APPS_PER_CANDIDATE_PER_DAY') || '15', 10);
  var today = Utilities.formatDate(new Date(), 'GMT', 'yyyy-MM-dd');
  var todayCount = allApps.filter(function (a) {
    return a.CandidateID === req.candidateId && countsAsApplication_(a.Status) && createdOn_(a, today);
  }).length;
  if (todayCount >= limit) return { throttled: true, limit: limit };

  var appId = newId_('APP');
  ensureColumns_('Applications', req.closingDate ? ['Owner', 'ClosingDate'] : ['Owner']);
  appendObject_('Applications', {
    Owner: callerId_(), ClosingDate: req.closingDate || '',
    ApplicationID: appId, CreatedAt: new Date(), CandidateID: req.candidateId,
    JobID: req.jobId || '', Company: req.company || '', JobTitle: req.jobTitle || '',
    JobURL: req.jobUrl || '', ATS: req.ats || '', Status: 'In Progress', DedupeHash: hash
  });
  logActivity_('extension', 'application_started', 'application', appId, req.company + ' - ' + req.jobTitle);
  return { duplicate: false, applicationId: appId };
}
 
function apiAnswerQuestion_(req) {
  var a = answerScreeningQuestion_(req.candidateId, req.jobId, req.question);
  return { answer: a, needsHuman: a === 'NEEDS_HUMAN' };
}

/**
 * NEW: AI-powered field answering for individual form fields. The ATS module
 * extracts field info (label, type, options) and asks the AI what to fill in.
 * This replaces hardcoded field mapping with dynamic AI decision-making.
 * ENHANCED: Now accepts semantic field representation with context and returns structured actions.
 */
function apiAnswerField_(req) {
  var cand = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (!cand) throw new Error('Candidate not found');
  var job = req.jobId ? findRow_('Jobs', 'JobID', req.jobId) : null;

  var fieldInfo = req.fieldInfo || {};
  var formContext = req.formContext || {};

  // How sure an answer must be (Risk.gs): a sensitive question is answered only from what is on file
  var risk = classifyRisk_(fieldInfo.label, fieldInfo.ariaDescribedBy || fieldInfo.describedByText || fieldInfo.description,
    [fieldInfo.fieldset, fieldInfo.formGroup].filter(function (s) { return typeof s === 'string'; }).join(' '));
  var evidence = riskEvidence_(cand, risk);
  var riskInfo = { tier: risk.tier, category: risk.category };
  var finish = function (decision) {
    decision.risk = Object.assign({}, riskInfo, decision.basis ? { basis: String(decision.basis) } : {});
    return { answer: (decision.action === 'fill' || decision.action === 'select') ? decision.value : null,
      needsHuman: decision.action === 'human', structuredDecision: decision };
  };

  // The answer this candidate already sent for the same question: no AI call, and the same answer every time.
  // A sensitive question takes it only if a person gave it - Jobverse's own earlier answer is not evidence.
  var bank = { exact: null, similar: [] };
  try { bank = bankLookup_(req.candidateId, fieldInfo); } catch (e) { /* the bank is a help, never a blocker */ }
  if (bank.exact && (risk.tier !== 'high' || bank.exact.entry.source === 'person')) {
    return finish({
      action: (fieldInfo.options && fieldInfo.options.length) ? 'select' : 'fill', value: bank.exact.value, confidence: 1,
      reason: 'Answer bank: ' + (bank.exact.entry.source === 'person' ? 'a person gave this answer' : 'sent on an earlier application') +
        ' (used ' + bank.exact.entry.uses + 'x)', source: 'bank', basis: 'AnswerBank'
    });
  }
  // Nothing on file for a sensitive question: "prefer not to say", blank, or a person - never an AI guess
  var noEvidence = highRiskWithoutEvidence_(risk, evidence, fieldInfo);
  if (noEvidence) {
    saveAIOutput_('FieldAnswerer', req.candidateId, req.jobId, { fieldInfo: fieldInfo, decision: noEvidence, risk: riskInfo });
    return finish(noEvidence);
  }
  
  var prompt = 'You are an intelligent form-filling assistant. Decide what action to take for a single form field. ' +
    'Return a structured JSON response with your decision.';

  // Handle semantic field information
  if (fieldInfo.semanticType && fieldInfo.semanticType !== 'custom_question') {
    prompt += ' This field has been semantically classified as "' + fieldInfo.semanticType + '" with ' +
      Math.round(fieldInfo.confidence * 100) + '% confidence.';
  }

  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var exampleStartDate_ = Utilities.formatDate(new Date(Date.now() + 30*24*60*60*1000), Session.getScriptTimeZone(), 'd MMMM yyyy');

  if (fieldInfo.options && fieldInfo.options.length > 0) {
    prompt += ' This is a dropdown/radio/checkbox field with specific options.';
  } else if (fieldInfo.dateKind) {
    prompt += ' This is a DATE field. Today is ' + today + '. Return the value strictly as YYYY-MM-DD ' +
      '(the extension converts it to the format the form expects). For start/availability dates, ' +
      'add the candidate\'s notice period to today. For dates of birth or other personal dates not ' +
      'present in the candidate data, return action "human". Respect min/max if given.';
  } else {
    prompt += ' This is a text input field.';
  }

  // Add form context if available
  var contextInfo = '';
  if (formContext.ats) {
    contextInfo += '\nFORM CONTEXT:\n' +
      'ATS Platform: ' + formContext.ats +
      '\nMulti-step form: ' + (formContext.isMultiStep ? 'Yes (step ' + formContext.currentStep + ' of ' + formContext.totalSteps + ')' : 'No') +
      '\nForm URL: ' + (formContext.url || 'unknown');
  }

  var decision = callClaudeJSON_(
    prompt + ' Return JSON with this exact structure: {"action": "fill|select|check|uncheck|skip|human", "value": "string", "reason": "string", "confidence": 0.0-1.0}. ' +
    'Action types: "fill" for text fields, "select" for dropdowns (use option value), "check"/"uncheck" for checkboxes, "skip" to ignore, "human" as a last resort. ' +
    'Answer from the candidate data and profile whenever they support an answer, including open questions, which get a short honest reply built from the profile. ' +
    'Questions about the application itself have safe answers: "how did you hear about us" is a job board or "Other". ' +
    'Expected salary comes from minSalary, always with its currency (e.g. "GBP 55,000"). minSalary is often in the candidate\'s home ' +
    'currency or has no currency at all ("1.5m"): when its currency is missing, or differs from the currency of the job\'s country, ' +
    'do not put that number on the form. If the field label asks for a specific currency figure or amount ' +
    '(e.g. mentions "currency", "yearly", "monthly", "per year", "per month", "amount", or names a currency like "GBP"), ' +
    'use "human" action so a person can enter a concrete figure; otherwise answer "Negotiable" in a text box, or the closest "open/negotiable" option; never convert it yourself. ' +
    'Never invent a fact. If the field is optional and the data has no answer, use "skip". ' +
    'A text box asking about notice period or availability is answered in words from noticePeriod (e.g. "1 month"); when it also ' +
    'asks for a start date, add the date that notice period gives from today (' + today + '), e.g. "1 month - available from ' + exampleStartDate_ + '". ' +
    'A bare date is only right for a DATE field. ' +
    'Education questions are about the degree in the candidate profile: "school"/"university" is the institution\'s name alone ' +
    '(e.g. "Obafemi Awolowo University", no city or abbreviation), "degree" is its level (e.g. "Bachelor\'s Degree"), and ' +
    '"discipline", "field of study" or "major" is the subject studied (e.g. "Engineering Physics") - never the candidate\'s job. ' +
    'Address fields (street, address line, city, state, county, zip/postcode) take only the candidate\'s own home address: ' +
    'use "address" (and the city or country in "location" when it names one place). "preferredLocations" and any list of ' +
    'several countries or cities is where they would like to work, never an address - do not put it in an address field. ' +
    'When the address data does not give the part a field asks for, use "human" if the field is required, else "skip". ' +
    'Use "human" only for a required field whose answer is not in the data and could misrepresent the candidate if guessed, such as an ID number, a legal declaration, a home address or a date of birth.',
    'SEMANTIC FIELD INFO:\n' + JSON.stringify({
      id: fieldInfo.id,
      label: fieldInfo.label,
      semanticType: fieldInfo.semanticType,
      confidence: fieldInfo.confidence,
      type: fieldInfo.type,
      elementType: fieldInfo.elementType,
      required: fieldInfo.required,
      fieldset: fieldInfo.fieldset,
      formGroup: fieldInfo.formGroup,
      placeholder: fieldInfo.placeholder,
      pattern: fieldInfo.pattern,
      min: fieldInfo.min,
      max: fieldInfo.max,
      maxLength: fieldInfo.maxLength,
      description: fieldInfo.ariaDescribedBy,
      dateKind: fieldInfo.dateKind,
      options: fieldInfo.options
    }) +
    '\nTODAY: ' + today +
    contextInfo +
    '\n\nCANDIDATE STRUCTURED FIELDS:\n' + JSON.stringify({
      // The address applications use: the dedicated application inbox (replies and verification emails go there)
      fullName: cand.FullName, email: cand.ApplicationEmail || cand.Email, phone: cand.Phone, location: cand.Location, address: isPlaceholderValue_(cand.Address) ? "" : cand.Address, preferredLocations: cand.PreferredLocations,
      rightToWork: cand.RightToWork, visa: cand.VisaStatus, licence: cand.DrivingLicence,
      minSalary: cand.MinSalary, noticePeriod: cand.NoticePeriod, linkedin: isPlaceholderValue_(cand.LinkedIn) ? "" : cand.LinkedIn,
      github: isPlaceholderValue_(cand.GitHub) ? "" : cand.GitHub, portfolio: isPlaceholderValue_(cand.Portfolio) ? "" : cand.Portfolio, relocate: cand.WillingToRelocate,
      workModel: cand.WorkModel, employmentType: cand.EmploymentType,
      registrations: cand.Registrations, nationality: cand.Nationality,
      NHSUnspentConvictions: cand.NHSUnspentConvictions, NHSFitnessToPractice: cand.NHSFitnessToPractice,
      NHSDisabilityGIS: cand.NHSDisabilityGIS, NHSEthnicity: cand.NHSEthnicity,
      NHSReligion: cand.NHSReligion, NHSSexualOrientation: cand.NHSSexualOrientation,
      NHSSocioEconomicBackground: cand.NHSSocioEconomicBackground, NHSImmigrationStatus: cand.NHSImmigrationStatus,
      applicationEmail: cand.ApplicationEmail // passwords are never sent to the AI
    }) +
    (bank.similar.length ? '\n\nPAST ANSWERS (this candidate\'s answers to similar questions on earlier applications, as sent - ' +
      'when the field asks the same thing, give the same answer, fitted to this field\'s options; ignore any that ask something ' +
      'different, e.g. another country or another kind of licence):\n' + JSON.stringify(bank.similar) : '') +
    '\n\nCANDIDATE PROFILE:\n' + cand.AIProfileJSON +
    (job ? '\n\nJOB CONTEXT:\n' + job.AnalysisJSON : '') +
    riskPrompt_(risk, evidence) +
    '\n\nReturn JSON: {"action": "fill|select|check|uncheck|skip|human", "value": "string", "reason": "string", "confidence": 0.0-1.0' +
    (risk.tier === 'high' ? ', "basis": "field name"' : '') + '}',
    800
  );

  saveAIOutput_('FieldAnswerer', req.candidateId, req.jobId, { 
    fieldInfo: fieldInfo, 
    formContext: formContext,
    decision: decision 
  });

  // A sensitive answer must name the candidate's field it came from (checkRiskDecision_)
  return finish(checkRiskDecision_(decision, risk, evidence, fieldInfo));
}

/**
 * NEW: AI-powered click decision for buttons/links. The unified form filler
 * extracts element info and asks the AI whether to click it, handling complex
 * navigation decisions that can't be determined mechanically.
 */
function apiDecideClick_(req) {
  var cand = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (!cand) throw new Error('Candidate not found');
  var job = req.jobId ? findRow_('Jobs', 'JobID', req.jobId) : null;

  var elementInfo = req.elementInfo || {};
  var prompt = 'Decide whether to click a button/link during job application form filling. ' +
    'Consider the context and whether clicking would help complete the application. ' +
    'Return JSON with { "shouldClick": boolean, "reason": string }. ' +
    'If uncertain, set shouldClick to false and explain why in reason.';

  var decision = callClaudeJSON_(
    prompt,
    'ELEMENT INFO: ' + JSON.stringify(elementInfo) +
    '\n\nCANDIDATE CONTEXT:\n' + JSON.stringify({
      fullName: cand.FullName, email: cand.Email, currentStatus: cand.Status
    }) +
    (job ? '\n\nJOB CONTEXT:\n' + job.AnalysisJSON : '') +
    '\n\nCURRENT URL: ' + (req.currentUrl || 'unknown') +
    '\n\nReturn JSON: { "shouldClick": boolean, "reason": string }',
    300
  );

  saveAIOutput_('ClickDecider', req.candidateId, req.jobId, { elementInfo: elementInfo, decision: decision });

  return {
    shouldClick: decision.shouldClick || false,
    reason: decision.reason || '',
    needsHuman: !decision.shouldClick && /human/i.test(String(decision.reason || ''))
  };
}

/**
 * The last look a person would take before submitting: screenshots of the
 * filled form (top to bottom, JPEG base64), checked by the AI for anything
 * unanswered, showing an error, or wrong for this candidate. The extension
 * calls it before the form goes to review and again right before Submit.
 * Config VISUAL_CHECK = off turns it off. -> { issues: [{ field, problem }] }
 */
/** Strip everything that is not a digit from a phone string. */
function phoneDigits_(s) {
  return String(s || '').replace(/\D/g, '');
}

/** Normalize an email for comparison: lowercase + trim. */
function normEmail_(s) {
  return String(s || '').toLowerCase().trim();
}

/** Normalize a name: lowercase, collapse whitespace. */
function normName_(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Deterministic field-level comparison: takes the filled [{label,value}] array
 * sent by the extension and checks them against the candidate record using
 * normalised comparators. Returns [{field, problem}] for genuine mismatches.
 */
function deterministicIssues_(filled, cand) {
  var issues = [];
  var candPhone  = phoneDigits_(cand.Phone);
  var candEmail  = normEmail_(cand.ApplicationEmail || cand.Email);
  var candName   = normName_(cand.FullName);

  (filled || []).forEach(function (f) {
    var label = String(f.label || '').toLowerCase();
    var val   = String(f.value || '');

    // Phone
    if (/phone|mobile|tel/.test(label) && val && candPhone) {
      var filledDigits = phoneDigits_(val);
      // Accept if stored digits appear as a suffix of filled (handles +countrycode prefix)
      if (filledDigits && candPhone && filledDigits !== candPhone &&
          !filledDigits.endsWith(candPhone) && !candPhone.endsWith(filledDigits)) {
        issues.push({ field: f.label, problem: 'Phone filled as "' + val + '" but candidate record has ' + cand.Phone });
      }
    }

    // Email
    if (/\bemail\b/.test(label) && val && candEmail) {
      if (normEmail_(val) !== candEmail) {
        issues.push({ field: f.label, problem: 'Email filled as "' + val + '" but candidate application email is ' + (cand.ApplicationEmail || cand.Email) });
      }
    }

    // Full name (first+last combined fields)
    if (/full.?name|your name/.test(label) && val && candName) {
      if (normName_(val) !== candName) {
        issues.push({ field: f.label, problem: 'Name filled as "' + val + '" but candidate name is ' + cand.FullName });
      }
    }
  });

  return issues;
}

function apiVisualCheck_(req) {
  if (String(getConfig_('VISUAL_CHECK') || '').toLowerCase() === 'off') return { issues: [], skipped: true };
  var cand = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (!cand) throw new Error('Candidate not found');
  var images = (req.images || []).slice(0, 8);
  if (!images.length) return { issues: [], skipped: true };

  // --- Layer 1: deterministic comparison (zero false positives) ---
  var detIssues = deterministicIssues_(req.filled || [], cand);

  // --- Layer 2: vision-only AI check ---
  // AI is restricted to things only a visual pass can find; it does NOT compare
  // values against candidate data (the deterministic layer already does that).
  var content = images.map(function (b64) {
    return { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } };
  });
  content.push({ type: 'text', text:
    'These are screenshots of one online job application form, top to bottom, filled in by a bot. ' +
    (req.stage === 'submit' ? 'A reviewer has approved it and Submit is about to be pressed.' : 'It is about to go to a human reviewer.') +
    '\n\nWHAT THE BOT SAYS IT FILLED: ' + JSON.stringify((req.filled || []).map(function(f){ return f.label; })).slice(0, 2000) +
    '\n\nYour job is ONLY to spot things visible in the screenshots that a person would need to fix before submitting. ' +
    'Report ONLY these categories:\n' +
    '1. Required fields (marked with * or the word "required" on screen) that are still blank or show a placeholder like "Select...".\n' +
    '2. Visible error or warning messages on the form (red text, error banners, field-level validation messages).\n' +
    '3. Required consent or declaration checkboxes that are not ticked.\n' +
    '4. Dropdowns still showing a default placeholder (e.g. "Select an option", "Choose...").\n' +
    'Do NOT check whether values match candidate data — that is handled separately. ' +
    'Do NOT flag optional fields left blank. Do NOT flag coloured highlights or outlines added by the bot. ' +
    'Do NOT flag anything outside the form. If you cannot tell whether something is required, do not list it. ' +
    'Return JSON: {"issues": [{"field": "label as shown on the page", "problem": "one short sentence"}]} ' +
    '- empty list when nothing needs fixing.' });

  var result = callClaudeJSON_('You check filled-in job application forms for visible errors and blank required fields.', content, 800);
  var visionIssues = (result.issues || []).filter(function (i) { return i && (i.field || i.problem); });

  // Merge: deterministic first, then vision-only (skip vision duplicates for same field)
  var seen = {};
  detIssues.forEach(function(i){ seen[String(i.field||'').toLowerCase()] = true; });
  visionIssues.forEach(function(i){
    if (!seen[String(i.field||'').toLowerCase()]) detIssues.push(i);
  });
  var issues = detIssues.slice(0, 15);

  saveAIOutput_('VisualCheck', req.candidateId, req.jobId, { stage: req.stage || 'review', shots: images.length, issues: issues, det: detIssues.length, vis: visionIssues.length });
  return { issues: issues };
}

/**
 * Navigation step for the extension's application driver: given a page that
 * is not yet the application form, pick which clickable element most likely
 * leads towards it (job board -> company site -> ATS form can take several
 * hops). The extension sends the candidates it found; we return one index.
 */
function apiChooseNextStep_(req) {
  var candidates = (req.candidates || []).slice(0, 40);
  var decision = callClaudeJSON_(
    'You are navigating a web browser towards the online application FORM for a specific job. ' +
    'The current page is not the form yet. Choose the ONE clickable element most likely to lead to ' +
    'the application form for this job (e.g. "Apply", "Apply now", "Apply on company website", ' +
    '"Start application", "I\'m interested", "Continue"). ' +
    'The browser CAN sign in and create accounts for the candidate (it has saved credentials and fills ' +
    'sign-up forms itself), so when the site requires an account, choose the element that leads to ' +
    'registration or sign-in ("Register", "Create account", "Sign up", "Sign in to apply") - but prefer ' +
    '"Apply as guest"/"Apply without an account" when offered, and prefer a real Apply button over a ' +
    'generic header "Sign in". Never choose share/save/job-alert/similar-job/cookie elements, never ' +
    '"Sign in with Google/LinkedIn/Facebook/Apple" (social login), and never an element listed under ' +
    'ALREADY TRIED. Job posts (Notion pages, blogs, careers pages) often end with "How to apply: please apply ' +
    'via this form -> <link>" where the link text is just a name (e.g. "The Acme Creative Network") - each ' +
    'candidate\'s "context" field is the text around it and HOW-TO-APPLY TEXT quotes those instructions, so a ' +
    'link the instructions point to IS the way to apply, whatever its own text says. Pages may be in any language (e.g. German "Jetzt bewerben", "Weiter", "Registrieren"). ' +
    'If the page says the job is closed or expired, answer "closed". If the page still looks like it is ' +
    'loading (spinner, "Loading...", skeleton placeholders, almost no text or elements) answer "wait". ' +
    'A site requiring an account or sign-in is NEVER a reason to answer "human". If the current page IS itself a ' +
    'sign-up, registration, "create account" or sign-in form (boxes for name/email/password and a Create account / ' +
    'Sign up / Register / Sign in button), answer "account" - the browser fills and submits it. But when the job post tells ' +
    'applicants to apply by EMAIL (e.g. "send your CV and cover letter to jobs@acme.com", "apply by email") and no link ' +
    'leads to an employer application form, answer "human" with a reason starting "Apply by email:" and the address - ' +
    'never choose the job board\'s Apply/Sign up/Register button then, as it only creates a job-board account. Answer "human" only ' +
    'for things the browser cannot do (payment, identity documents, an assessment to sit) or when no ' +
    'element plausibly leads towards the application. ' +
    'Return JSON: {"action": "click|closed|wait|account|human", "index": number|null, "reason": "short string"}',
    'TARGET JOB: ' + (req.jobTitle || 'unknown') + ' at ' + (req.company || 'unknown') +
    '\nCURRENT URL: ' + (req.url || '') +
    '\nPAGE TITLE: ' + (req.title || '') +
    (req.loading ? '\nNOTE: the browser thinks this page may still be loading.' : '') +
    '\n\nPAGE TEXT (start):\n' + String(req.pageText || '').slice(0, 3000) +
    (req.applySection ? '\n\nHOW-TO-APPLY TEXT (found further down the page):\n' + String(req.applySection).slice(0, 1500) : '') +
    '\n\nCLICKABLE CANDIDATES:\n' + JSON.stringify(candidates) +
    '\n\nALREADY TRIED: ' + JSON.stringify(req.tried || []),
    300
  );
  saveAIOutput_('NextStepChooser', req.candidateId || '', '', { url: req.url, candidates: candidates, decision: decision });

  var action = ['click', 'closed', 'wait', 'account', 'human'].indexOf(decision.action) > -1 ? decision.action : 'human';
  var index = action === 'click' ? Number(decision.index) : null;
  if (action === 'click' && !candidates.some(function (c) { return c.index === index; })) action = 'human';
  return { action: action, index: action === 'click' ? index : null, reason: decision.reason || '' };
}

function apiRequestReview_(req) {
  // A page after the submission (a confirmation with a job-alert form, say) must not put a
  // sent application back to "Awaiting Review" - that took it out of the Submitted count
  var sent = req.applicationId ? findRow_('Applications', 'ApplicationID', req.applicationId, ['Status']) : null;
  if (sent && sent.Status === 'Submitted') return { taskId: '', alreadySubmitted: true };
  var taskId = newId_('REV');
  ensureColumns_('ReviewQueue', ['Answers', 'PersonReasons']);
  appendObject_('ReviewQueue', {
    TaskID: taskId, CreatedAt: new Date(), Type: 'Submission',
    CandidateID: req.candidateId, JobID: req.jobId || '', RefID: req.applicationId,
    Summary: req.company + ' - ' + req.jobTitle,
    AIFindings: JSON.stringify(req.snapshot || {}).slice(0, 40000),
    Answers: answersForCell_(req.answers),
    PersonReasons: personItemsForCell_(req.personReasons),
    Status: 'Awaiting Human'
  });
  var app = findRow_('Applications', 'ApplicationID', req.applicationId);
  if (app) {
    // Who filled it decides who submits it after approval (see dashDecide) - never both
    ensureColumns_('Applications', ['FilledBy', 'NeedsPerson']);
    // NeedsPerson: questions the extension left blank or could not get past - shown on the row before approving
    updateRow_('Applications', app._row, { Status: 'Awaiting Review', FilledBy: req.filledBy === 'worker' ? 'worker' : 'extension',
      NeedsPerson: Number(req.needsPerson) || 0 });
  }
  dashTouch_();
  notifyReviewers_('Review needed: ' + req.company + ' - ' + req.jobTitle,
    'A completed application is paused for approval. Open the Jobverse Console review queue. Task ' + taskId);
  return { taskId: taskId };
}

/** The answers as JSON that fits a sheet cell, dropping the last ones if a form is enormous. */
function answersForCell_(answers) {
  var list = (answers || []).slice();
  var json = JSON.stringify(list);
  while (json.length > 45000 && list.length) { list.pop(); json = JSON.stringify(list); }
  return json;
}

/** What the reviewer approved, so a form filled again after approval gets those answers and not new ones. */
function apiApprovedAnswers_(req) {
  var t = findRow_('ReviewQueue', 'TaskID', req.taskId, ['Answers']);
  try { return JSON.parse((t && t.Answers) || '[]'); } catch (e) { return []; }
}

/**
 * Polled by the tab waiting for a decision. req.cvUrl and req.letterUrl (what that
 * tab attached, and req.docsSince, when) are compared with the job's documents now.
 * While it waits (req.lookForDocs), `newDocs` gives it newer ones to put into the
 * form. On approval, `docsChanged` tells it the form holds an old file and must not
 * be sent as it is.
 */
function apiCheckApproval_(req) {
  var t = findRow_('ReviewQueue', 'TaskID', req.taskId, ['Status', 'Decision', 'Notes', 'JobID', 'CreatedAt', 'PersonAnswers', 'PersonAnswersAt']);
  if (!t) throw new Error('Task not found');
  var out = { status: t.Status, decision: t.Decision || '', notes: t.Notes || '' };
  // Answers given in the Console since the tab last looked (PersonAnswers.gs): the tab puts them into the form
  var answersAt = toEpochMs_(t.PersonAnswersAt);
  if (answersAt && answersAt > (Number(req.answersAfter) || 0)) {
    var given = parseJsonCell_(t.PersonAnswers, {});
    out.personAnswersAt = answersAt;
    out.personAnswers = Object.keys(given).map(function (label) { return { label: label, value: given[label] }; });
  }
  var approved = t.Status === 'Decided' && t.Decision === 'approve';
  if (req.checkDocs && t.JobID && (approved || (req.lookForDocs && t.Status === 'Awaiting Human'))) {
    // Taken before the documents are read, so an edit made meanwhile is seen next time
    var at = Date.now();
    var since = Number(req.docsSince) || toEpochMs_(t.CreatedAt) + 60000;
    // While waiting, a document still being typed in is left until it has been quiet for a bit
    var changed = changedDocs_(t.JobID, since, req.cvUrl, req.letterUrl, approved ? 0 : 30000);
    if (Object.keys(changed).length) { changed.at = at; out.newDocs = changed; }
    if (approved) out.docsChanged = !!out.newDocs;
  }
  return out;
}

/**
 * { cvUrl, letterUrl } - only those where the job's newest document isn't the one given, or was
 * edited in Google Docs after `sinceMs` (and not within the last `quietMs`).
 */
function changedDocs_(jobId, sinceMs, cvUrl, letterUrl, quietMs) {
  var out = {};
  [['cvUrl', 'CVVersions', cvUrl], ['letterUrl', 'CoverLetters', letterUrl]].forEach(function (d) {
    var latest = latestDocForJob_(d[1], jobId), attached = extractDocId_(d[2]);
    if (!latest) return;
    var id = extractDocId_(latest.DocURL);
    if (attached && id !== attached) { out[d[0]] = latest.DocURL; return; }
    try {
      var edited = DriveApp.getFileById(id).getLastUpdated().getTime();
      if (edited > sinceMs && Date.now() - edited >= quietMs) out[d[0]] = latest.DocURL;
    } catch (e) {} // can't tell: never hold an approved application up over it
  });
  return out;
}

/**
 * Every open Chrome looks for approved applications, so each one must take the
 * application here before it presses Submit: the first gets it, the others
 * leave it alone, and the employer receives one application. A claim is never
 * handed on by itself - a Chrome that dies after claiming may already have
 * pressed Submit - so an application stuck like that goes to a person (Retry /
 * Mark submitted on the dashboard).
 */
function apiClaimSubmission_(req) {
  if (!req.deviceId) throw new Error('claimSubmission needs a deviceId');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureColumns_('Applications', ['SubmitClaimedBy', 'SubmitClaimedAt']);
    ensureColumns_('Applications', ['Owner']);
    var app = findRow_('Applications', 'ApplicationID', req.applicationId, ['Status', 'SubmitClaimedBy', 'Owner']);
    if (!app) throw new Error('Application not found');
    if (!ownedByCaller_(app.Owner)) return { claimed: false, by: 'owner', owner: app.Owner };
    if (!/^Approved - /.test(String(app.Status))) return { claimed: false, status: app.Status };
    if (app.SubmitClaimedBy && app.SubmitClaimedBy !== req.deviceId) return { claimed: false, by: app.SubmitClaimedBy };
    if (!app.SubmitClaimedBy) {
      updateRow_('Applications', app._row, { SubmitClaimedBy: req.deviceId, SubmitClaimedAt: new Date() });
      SpreadsheetApp.flush();
    }
    return { claimed: true };
  } finally {
    lock.releaseLock();
  }
}
 
/**
 * A human must resolve something the extension can't push through itself.
 * `reason` defaults to 'CAPTCHA' so any existing caller that doesn't pass it
 * behaves exactly as before this was extended - new callers (e.g. the
 * account-creation flow hitting an email-verification wall) pass their own
 * reason instead.
 */
function apiCaptchaPause_(req) {
  var app = findRow_('Applications', 'ApplicationID', req.applicationId);
  var reason = req.reason || 'CAPTCHA';
  if (app && app.Status === 'Submitted') return { paused: false }; // it went through: nothing may undo that
  if (app) updateRow_('Applications', app._row, { Status: reason + ' - Human Needed' });
  logActivity_('extension', 'automation_pause', 'application', req.applicationId, reason + ': ' + (req.jobUrl || ''));
  notifyReviewers_(reason + ' needs a human: ' + (req.company || ''),
    'Application ' + req.applicationId + ' hit "' + reason + '" at ' + (req.jobUrl || '') +
    '. Open the tab and resolve it' + (reason === 'CAPTCHA' ? ', then the extension resumes automatically.' : '.'));
  return { paused: true };
}
 
function apiConfirmSubmission_(req) {
  var app = findRow_('Applications', 'ApplicationID', req.applicationId);
  if (!app) throw new Error('Application not found');
  // The tab and the page-load check can both report it, and a failed report is sent again
  if (app.Status === 'Submitted') return { recorded: true, already: true, screenshotUrl: app.ConfirmationScreenshotURL || '' };
 
  // The screenshot is a nice-to-have: a Drive problem (folder renamed or missing, quota) must never
  // stop the submission being recorded, or it never reaches Submitted and the Reports
  var shotUrl = '';
  if (req.screenshotBase64) {
    try {
      var blob = Utilities.newBlob(Utilities.base64Decode(req.screenshotBase64), 'image/png',
        req.applicationId + '-confirmation.png');
      var root = DriveApp.getFolderById(getConfig_('ROOT_FOLDER_ID'));
      var shots = root.getFoldersByName('Screenshots');
      shotUrl = (shots.hasNext() ? shots.next() : root.createFolder('Screenshots')).createFile(blob).getUrl();
    } catch (e) {
      logActivity_('system', 'screenshot_error', 'application', req.applicationId, e.message);
    }
  }
  var submittedAt = new Date();
  updateRow_('Applications', app._row, {
    Status: 'Submitted', SubmittedAt: submittedAt, ConfirmationScreenshotURL: shotUrl
  });
  logActivity_('extension', 'application_submitted', 'application', req.applicationId,
    app.Company + (req.byPerson ? ' (Submit clicked by a person in the tab)' : ''));
  // A person may have pressed Submit in the tab before anyone approved: the review is over either way
  closeSubmissionReviews_(req.applicationId, req.byPerson ? 'person in tab' : 'extension', 'Submitted');
  app.SubmittedAt = submittedAt;
  // The submission is recorded either way - a follow-up hiccup mustn't make the caller think it wasn't
  try { createSubmissionFollowUp_(app); }
  catch (e) { logActivity_('system', 'followup_error', 'application', req.applicationId, e.message); }
  // NHS applications are claimed and verified on Trac once the vacancy closes
  if (/^(NHS Jobs|Trac)$/.test(app.ATS || '')) {
    try { createNHSTracFollowUp_(app.CandidateID, app.ApplicationID, app.Company, app.JobTitle, app.ClosingDate || ''); }
    catch (e) { logActivity_('system', 'followup_error', 'application', req.applicationId, 'Trac follow-up: ' + e.message); }
  }
  return { recorded: true, screenshotUrl: shotUrl };
}
 
/**
 * The application went out without an approval (a person pressed Submit in the
 * tab, or used Mark submitted): any Submission review still waiting for it is
 * decided as 'submitted', so it leaves Ready to approve and the tab polling it
 * stops waiting instead of submitting again.
 */
function closeSubmissionReviews_(applicationId, who, notes) {
  var now = new Date();
  readRows_('ReviewQueue', ['TaskID', 'Type', 'RefID', 'Status']).forEach(function (t) {
    if (t.Type !== 'Submission' || t.RefID !== applicationId || t.Status !== 'Awaiting Human') return;
    updateRow_('ReviewQueue', t._row, { Status: 'Decided', Decision: 'submitted', Notes: notes || '', Reviewer: who, DecidedAt: now });
  });
}

/**
 * Logs an error on the application. It becomes Failed only while being filled or
 * waiting to submit: a late error must not undo a submission or a pending review,
 * and logOnly (one field that wouldn't fill) never changes the status.
 */
function apiReportError_(req) {
  var app = req.applicationId ? findRow_('Applications', 'ApplicationID', req.applicationId) : null;
  if (app) {
    var patch = { ErrorLog: (String(app.ErrorLog || '') + '\n' + req.message).slice(0, 5000) };
    if (!req.logOnly && /^(In Progress$|Approved - )/.test(String(app.Status))) patch.Status = 'Failed';
    updateRow_('Applications', app._row, patch);
  }
  logActivity_('extension', 'error', 'application', req.applicationId || '-', req.message);
  return { logged: true };
}
 
/**
 * FIXED: now includes an `ats` field the worker needs to pick the right
 * automation module - Prospects.gs only ever stored ATS support as a Status
 * flag ('Found' vs 'Found - Manual Review'), never the ATS name itself, so
 * this had nothing to give the worker until now.
 */
function apiListProspects_(req) {
  // Extensions before 1.2 send no version and no sign-in key, so every job queued from the console
  // (which records who queued it) is hidden from them and they report an empty queue
  if (req.status === 'Queued' && !CALLER_EXT_ && !CALLER_) {
    throw new Error('This Chrome runs an old copy of the Jobverse extension that cannot see jobs queued from the console. ' +
      'Remove it from chrome://extensions, load the current one (version ' + CURRENT_EXTENSION_VERSION_ + '), ' +
      'then paste your console sign-in link into its Connection settings.');
  }
  return readRows_('Prospects', ['ProspectID', 'CandidateID', 'Status', 'JobURL', 'ApplyURL', 'ApplyEmail', 'Company', 'JobTitle', 'QueuedBy'])
    .filter(function (p) {
      return p.CandidateID === req.candidateId && (!req.status || p.Status === req.status) &&
        (p.Status !== 'Queued' || ownedByCaller_(p.QueuedBy));
    })
    .map(function (p) {
      var url = p.ApplyURL || p.JobURL; // the employer's page behind a job-board link, when found
      return { id: p.ProspectID, url: url, boardUrl: p.ApplyURL ? p.JobURL : '', applyEmail: p.ApplyEmail || '',
        company: p.Company, title: p.JobTitle, ats: p.ApplyEmail ? 'Email' : detectATSName_(url) };
    });
}
 
/** Same domains Prospects.gs's detectATSFromUrl_ checks, but returns the name instead of a boolean. */
function detectATSName_(url) {
  var u = String(url || '').toLowerCase();
  if (u.indexOf('greenhouse.io') > -1) return 'greenhouse';
  if (u.indexOf('myworkdayjobs') > -1 || u.indexOf('workday.com') > -1) return 'workday';
  if (u.indexOf('lever.co') > -1) return 'lever';
  if (u.indexOf('ashbyhq.com') > -1) return 'ashby';
  if (u.indexOf('jobs.nhs.uk') > -1) return 'nhs';
  return '';
}
 
function apiUpdateProspectStatus_(req) {
  var p = findRow_('Prospects', 'ProspectID', req.prospectId);
  if (!p) throw new Error('Prospect not found');
  updateRow_('Prospects', p._row, { Status: req.status, Notes: req.notes || p.Notes });
  logActivity_('extension', 'prospect_status', 'prospect', req.prospectId, req.status);
  return { updated: true };
}
 
/*
 * Queue pickup for the Chrome extension, which fills queued prospects itself
 * (the Playwright worker is retired). A prospect is claimed - Queued ->
 * 'In Progress - Extension' under the script lock - before a tab is opened
 * for it, so two Chromes running the queue never work on the same job.
 */
var CLAIMED_STATUS_ = 'In Progress - Extension';
var CLAIM_STALE_MS_ = 45 * 60 * 1000; // longer than the extension's 20-minute application timeout

/** Claims one queued prospect (manual "Run queue"). { claimed: false } if it is no longer Queued. */
function apiClaimProspect_(req) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureColumns_('Prospects', ['ClaimedAt', 'ClaimedBy']);
    var p = findRow_('Prospects', 'ProspectID', req.prospectId);
    if (!p) throw new Error('Prospect not found');
    if (p.Status !== 'Queued') return { claimed: false, status: p.Status };
    if (!ownedByCaller_(p.QueuedBy)) return { claimed: false, status: 'Queued by someone else' };
    updateRow_('Prospects', p._row, { Status: CLAIMED_STATUS_, ClaimedAt: new Date(), ClaimedBy: req.deviceId || 'extension' });
    return { claimed: true };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Auto-run: claims the next queued prospect of any active candidate who can
 * still apply today (not inactive, under target and daily cap), oldest row
 * first. Claims left behind by a Chrome that closed mid-application go back
 * to Queued first. Returns { prospect: null } when there is nothing to do.
 */
function apiNextQueuedProspect_(req) {
  noteAgentSeen_('autorun');
  // Most checks find nothing to do: answer those without queueing for the lock every Chrome shares
  var anything = readRows_('Prospects', ['Status', 'ClaimedAt', 'QueuedBy']).some(function (p) {
    return (p.Status === 'Queued' && ownedByCaller_(p.QueuedBy)) ||
      (p.Status === CLAIMED_STATUS_ && p.ClaimedAt && Date.now() - toEpochMs_(p.ClaimedAt) > CLAIM_STALE_MS_);
  });
  if (!anything) return { prospect: null, remaining: 0 };
  // Jobs started now would only fill the mechanical boxes and leave everything else for a person: wait for the AI
  var outage = aiOutage_();
  if (outage) return { prospect: null, remaining: 0, paused: outage.reason };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureColumns_('Prospects', ['ClaimedAt', 'ClaimedBy']);
    var prospects = readRows_('Prospects', ['ProspectID', 'CandidateID', 'Status', 'JobURL', 'ApplyURL', 'ApplyEmail', 'Company', 'JobTitle', 'ClaimedAt', 'QueuedBy']);

    var stale = prospects.filter(function (p) {
      return p.Status === CLAIMED_STATUS_ && p.ClaimedAt && Date.now() - toEpochMs_(p.ClaimedAt) > CLAIM_STALE_MS_;
    });
    if (stale.length) {
      setColumnForRows_('Prospects', 'Status', stale.map(function (p) { return p._row; }), 'Queued');
      stale.forEach(function (p) { p.Status = 'Queued'; });
      logActivity_('system', 'prospects_reclaimed', 'prospect', '-', stale.length + ' unfinished claim(s) put back in the queue');
    }

    // Each person's Chrome runs only the jobs they queued; jobs from before queues had owners go to anyone
    var queued = prospects.filter(function (p) { return p.Status === 'Queued' && ownedByCaller_(p.QueuedBy); });
    if (!queued.length) return { prospect: null, remaining: 0 };
    // Jobs this run already put back, e.g. waiting on an open tab, mustn't hold up the rest of the queue
    var exclude = req.exclude || [];
    var candidatesToRun = queued.filter(function (p) { return exclude.indexOf(p.ProspectID) === -1; });

    var cands = {};
    readRows_('Candidates', ['CandidateID', 'Active', 'TargetApplications', 'Status']).forEach(function (c) { cands[c.CandidateID] = c; });
    var apps = readRows_('Applications', ['CandidateID', 'Status', 'CreatedAt']);
    var blocked = {};
    var canApply = function (candId) {
      if (!(candId in blocked)) blocked[candId] = candidateBlock_(cands[candId], apps);
      return !blocked[candId];
    };

    var pick = null;
    for (var i = 0; i < candidatesToRun.length && !pick; i++) {
      if (canApply(candidatesToRun[i].CandidateID)) pick = candidatesToRun[i];
    }
    if (!pick) return { prospect: null, remaining: queued.length, waiting: 'All queued jobs belong to candidates who are inactive, at their target or at today\'s cap' };

    updateRow_('Prospects', pick._row, { Status: CLAIMED_STATUS_, ClaimedAt: new Date(), ClaimedBy: req.deviceId || 'extension' });
    return {
      // The employer's application page when one was found behind a job-board link (LinkResolver.gs)
      prospect: { id: pick.ProspectID, candidateId: pick.CandidateID, url: pick.ApplyURL || pick.JobURL, boardUrl: pick.ApplyURL ? pick.JobURL : '',
        applyEmail: pick.ApplyEmail || '', // applied for by email (EmailApply.gs)
        company: pick.Company, title: pick.JobTitle },
      remaining: queued.length - 1
    };
  } finally {
    lock.releaseLock();
  }
}

/** Why a candidate can't start another application right now ('inactive', 'targetMet', 'throttled'), or '' if they can. */
function candidateBlock_(cand, allApps) {
  if (!cand || cand.Status === 'Archived' || String(cand.Active).toUpperCase() === 'FALSE') return 'inactive';
  var id = cand.CandidateID;
  var mine = allApps.filter(function (a) { return a.CandidateID === id; });
  var target = parseInt(cand.TargetApplications || getConfig_('DEFAULT_TARGET_APPLICATIONS') || '50', 10);
  if (target > 0 && mine.filter(function (a) { return countsAsApplication_(a.Status); }).length >= target) return 'targetMet';
  var limit = parseInt(getConfig_('MAX_APPS_PER_CANDIDATE_PER_DAY') || '15', 10);
  var today = Utilities.formatDate(new Date(), 'GMT', 'yyyy-MM-dd');
  var todayCount = mine.filter(function (a) { return countsAsApplication_(a.Status) && createdOn_(a, today); }).length;
  return todayCount >= limit ? 'throttled' : '';
}

function apiGetCandidateCVText_(req) {
  var c = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (!c) throw new Error('Candidate not found');
  if (!c.CVFileID) return { text: '' };
  return { text: extractFileText_(c.CVFileID).slice(0, 40000) };
}
 
function apiGenerateNHSStatement_(req) {
  var jobId = runJobAnalyst_(req.candidateId, req.jobUrl, req.jdText, 'NHS Jobs');
  var result = runNHSSupportingStatement_(req.candidateId, jobId, req.tone || 'NHS');
  var job = findRow_('Jobs', 'JobID', jobId) || {};
  return { jobId: jobId, statementText: result.text, docUrl: result.docUrl, company: job.Company || '', title: job.Title || job.JobTitle || '' };
}
 
function apiCreateNHSFollowUp_(req) {
  var id = createNHSTracFollowUp_(req.candidateId, req.applicationId, req.company, req.jobTitle, req.closingDate);
  return { followUpId: id };
}
 
/**
 * NEW: checks whether an account already exists for this candidate on this
 * ATS tenant (by domain). The worker calls this before attempting to sign
 * up or sign in on a wall it detects.
 */
function apiCheckPlatformAccount_(req) {
  var domain = normaliseDomain_(req.atsDomain || req.jobUrl);
  var matches = readRows_('PlatformAccounts').filter(function (a) {
    return a.CandidateID === req.candidateId && a.ATSDomain === domain;
  });
  if (!matches.length) return { found: false };
  matches.sort(function (a, b) { return new Date(b.CreatedAt) - new Date(a.CreatedAt); });
  var latest = matches[0];
  return { found: true, status: latest.Status, notes: latest.Notes || '' };
}
 
/**
 * NEW: records the outcome of an account creation/sign-in attempt for a
 * candidate + ATS tenant, so future runs know whether to sign in, retry, or
 * leave a known block alone until a human resolves it.
 */
function apiRecordPlatformAccount_(req) {
  var domain = normaliseDomain_(req.atsDomain || req.jobUrl);
  var id = newId_('ACC');
  appendObject_('PlatformAccounts', {
    AccountID: id, CreatedAt: new Date(), CandidateID: req.candidateId,
    ATSDomain: domain, Status: req.status, Notes: req.notes || '', UpdatedAt: new Date()
  });
  logActivity_('extension', 'platform_account_' + req.status, 'candidate', req.candidateId, domain);
  return { recorded: true, accountId: id };
}
 
/* ------------------------- candidate site accounts ------------------------- */

/**
 * Accounts created for candidates on job sites that require one (Workday
 * tenants, iCIMS, company career portals...): one per candidate per site
 * host, reused on every later application to that host.
 *
 * Each account gets its own random password, kept in Script Properties
 * (PLATFORM_PW_<AccountID>) - never in the sheet, which only shows site,
 * email and status. Reviewers who need to log in by hand reveal a password
 * from the dashboard (allowlisted Google accounts only).
 *
 * Status: Pending (sign-up submitted, not confirmed yet), Created (usable),
 * Blocked-EmailVerification, Blocked-CAPTCHA, LoginFailed, Failed.
 */
var ACCOUNT_PW_PREFIX_ = 'PLATFORM_PW_';

/** Saved account for this candidate + site; with req.create, makes one (password generated here) if none exists. */
function apiPlatformAccount_(req) {
  if (!req.create) return platformAccount_(req);
  // Two Chromes reaching a new site for one candidate must get the same account and password
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return platformAccount_(req); } finally { lock.releaseLock(); }
}

function platformAccount_(req) {
  ensureColumns_('PlatformAccounts', ['Email', 'LoginURL']);
  var cand = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (!cand) throw new Error('Candidate not found');
  var domain = normaliseDomain_(req.atsDomain || req.jobUrl);
  var email = String(cand.ApplicationEmail || cand.Email || '').trim();

  var existing = latestAccount_(req.candidateId, domain);
  if (existing) {
    var saved = PropertiesService.getScriptProperties().getProperty(ACCOUNT_PW_PREFIX_ + existing.AccountID);
    return {
      found: true, created: false, accountId: existing.AccountID, status: existing.Status,
      email: existing.Email || email,
      // Accounts the Workday worker made before per-site passwords used the intake password
      password: saved || String(cand.ApplicationPassword || '') || null
    };
  }
  if (!req.create) return { found: false };
  // Trac accounts are made by a person and saved on the NHS jobs page (Trac.gs), never by the extension
  if (isTracDomain_(domain)) return { found: false, tracRequired: true };
  if (!email) throw new Error('Candidate has no application email on file - add ApplicationEmail before creating site accounts.');

  var id = newId_('ACC');
  var password = generateSitePassword_();
  // Saved before the sign-up form is even submitted, so the password is never lost
  PropertiesService.getScriptProperties().setProperty(ACCOUNT_PW_PREFIX_ + id, password);
  appendObject_('PlatformAccounts', {
    AccountID: id, CreatedAt: new Date(), CandidateID: req.candidateId, ATSDomain: domain, Email: email,
    LoginURL: req.jobUrl || '', Status: 'Pending', Notes: 'Sign-up started by the extension', UpdatedAt: new Date()
  });
  logActivity_('extension', 'platform_account_signup', 'candidate', req.candidateId, domain);
  return { found: true, created: true, accountId: id, status: 'Pending', email: email, password: password };
}

/** Every other candidate's name and emails, so the extension can spot a site signed in as the wrong person. */
function apiOtherCandidateIdentities_(req) {
  return readRows_('Candidates', ['CandidateID', 'FullName', 'Email', 'ApplicationEmail'])
    .filter(function (c) { return c.CandidateID !== req.candidateId; })
    .map(function (c) { return { name: c.FullName || '', emails: [c.Email, c.ApplicationEmail].filter(Boolean) }; });
}

function apiUpdatePlatformAccount_(req) {
  var acct = findRow_('PlatformAccounts', 'AccountID', req.accountId);
  if (!acct) throw new Error('Platform account not found: ' + req.accountId);
  updateRow_('PlatformAccounts', acct._row, { Status: req.status, Notes: req.notes || acct.Notes, UpdatedAt: new Date() });
  logActivity_('extension', 'platform_account_' + req.status, 'candidate', acct.CandidateID, acct.ATSDomain);
  return { updated: true };
}

/* ------------------ account emails (verify / reset password) ------------------ */

/**
 * The newest email a job site sent to the candidate's application address
 * since req.since (ms), with the link and/or code in it, so the extension can
 * verify a new account or reset a password without a person.
 *
 * Reads THIS script's Gmail, read-only (Gmail advanced service). That works
 * when the candidate's application inbox forwards to this account (Gmail
 * settings > Forwarding) or is this account / one of its aliases - forwarded
 * mail keeps the original To:, which is what the search matches on.
 * req.skipIds: messages already used this run. Config ACCOUNT_EMAIL_LOOKUP=off
 * turns this off (a person then verifies by hand, as before).
 */
function apiFindAccountEmail_(req) {
  if (String(getConfig_('ACCOUNT_EMAIL_LOOKUP')).toLowerCase() === 'off') return { found: false, off: true };
  var cand = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (!cand) throw new Error('Candidate not found');
  var acct = req.accountId ? findRow_('PlatformAccounts', 'AccountID', req.accountId) : null;
  var email = String((acct && acct.Email) || cand.ApplicationEmail || cand.Email || '').trim();
  if (!email) return { found: false };
  var since = Number(req.since) || (Date.now() - 30 * 60000);
  var skip = req.skipIds || [];
  // 2 minutes' slack for clock differences; after: takes epoch seconds
  var q = '{to:' + email + ' deliveredto:' + email + '} after:' + Math.floor((since - 120000) / 1000);
  var list;
  try {
    list = Gmail.Users.Messages.list('me', { q: q, maxResults: 10, includeSpamTrash: true });
  } catch (e) {
    return { found: false, error: 'Could not read the Jobverse inbox: ' + e.message };
  }
  var tokens = siteTokens_(normaliseDomain_(req.jobUrl));
  var best = null;
  (list.messages || []).forEach(function (m) {
    if (skip.indexOf(m.id) > -1) return;
    var msg = Gmail.Users.Messages.get('me', m.id, { format: 'full' });
    var head = {};
    (msg.payload.headers || []).forEach(function (h) { head[h.name.toLowerCase()] = h.value; });
    var body = messageBodies_(msg.payload);
    var text = body.text || body.html.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
    var from = String(head.from || '').toLowerCase(), subject = String(head.subject || '');
    var score = 0;
    tokens.forEach(function (t) {
      if (from.indexOf(t) > -1) score += 3;
      else if ((subject + ' ' + text).toLowerCase().indexOf(t) > -1) score += 2;
    });
    if (ACCOUNT_MAIL_WORDS_.test(subject)) score += 2;
    if (score < 2) return; // neither from this site nor an account email
    var found = {
      messageId: m.id, score: score, at: Number(msg.internalDate), from: head.from || '', subject: subject,
      link: bestAccountLink_(body.html, text, req.purpose), code: accountCode_(subject + '\n' + text)
    };
    if (!found.link && !found.code) return;
    if (!best || found.score > best.score || (found.score === best.score && found.at > best.at)) best = found;
  });
  if (!best) return { found: false };
  logActivity_('extension', 'account_email_used', 'candidate', req.candidateId, normaliseDomain_(req.jobUrl) + ': ' + best.subject);
  return { found: true, messageId: best.messageId, subject: best.subject, from: best.from, link: best.link, code: best.code };
}

var ACCOUNT_MAIL_WORDS_ = /verif|confirm|activat|validat|reset|password|passwort|mot de passe|contrase|code|welcome|account|registr|sign.?up|bestätig|vérif/i;

/** Distinctive parts of a site host: acme.wd5.myworkdayjobs.com -> ['acme', 'myworkdayjobs', 'workday']. */
function siteTokens_(host) {
  var generic = /^(www|jobs?|careers?|apply|recruit(ing|ment)?|portal|hr|talent|com|co|org|net|io|uk|us|de|fr|nl|ie|ca|au|gov|nhs|wd\d+|eu|app|my)$/;
  var tokens = String(host || '').split('.').filter(function (t) { return t.length > 2 && !generic.test(t); });
  // ATS vendors send mail from their own domain, not the employer's
  ['workday', 'icims', 'taleo', 'successfactors', 'smartrecruiters', 'greenhouse', 'lever', 'jobvite', 'oracle', 'teamtailor', 'personio']
    .forEach(function (v) { if (host.indexOf(v) > -1 && tokens.indexOf(v) === -1) tokens.push(v); });
  return tokens;
}

/** Decoded text/plain and text/html parts of a Gmail API message payload. */
function messageBodies_(part, out) {
  out = out || { text: '', html: '' };
  if (part.body && part.body.data) {
    var s = Utilities.newBlob(Utilities.base64DecodeWebSafe(part.body.data)).getDataAsString();
    if (part.mimeType === 'text/html') out.html += s;
    else if (part.mimeType === 'text/plain') out.text += s;
  }
  (part.parts || []).forEach(function (p) { messageBodies_(p, out); });
  return out;
}

/** The verify / activate / reset link in an account email, scored by its URL and link text. */
function bestAccountLink_(html, text, purpose) {
  var links = [];
  var re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, m;
  while ((m = re.exec(html || ''))) links.push({ url: m[1].replace(/&amp;/g, '&'), label: m[2].replace(/<[^>]+>/g, ' ') });
  if (!links.length) {
    (String(text || '').match(/https?:\/\/[^\s<>"')\]]+/g) || []).forEach(function (u) { links.push({ url: u, label: '' }); });
  }
  var best = null, bestScore = 0;
  links.forEach(function (l) {
    if (!/^https?:\/\//i.test(l.url)) return;
    var both = (l.url + ' ' + l.label).toLowerCase(), score = 0;
    if (/unsubscribe|privacy|terms|cookie|help|support|faq|facebook|twitter|linkedin|instagram|youtube|\.(png|jpe?g|gif|svg)(\?|$)/.test(both)) return;
    if (/verif|confirm|activat|validat|bestätig|vérif|confirma/.test(both)) score += 3;
    if (/reset|password|passwort|mot.de.passe|contrase|wachtwoord/.test(both)) score += purpose === 'reset' ? 4 : 1;
    if (/token|key=|code=|ticket|[?&](t|k|id)=|[a-f0-9]{24,}/.test(l.url.toLowerCase())) score += 2;
    if (/sign.?in|log.?in|account|register/.test(both)) score += 1;
    if (score > bestScore) { best = l.url; bestScore = score; }
  });
  return bestScore >= 2 ? best : null;
}

/** A one-time code ("Your verification code is 482913"), if the email has one. */
function accountCode_(text) {
  var re = /(?:code|passcode|pin|otp|one[- ]time|verification|bestätigungscode|code de vérification|código|verificatiecode|codice)[^A-Za-z0-9]{0,40}([A-Z0-9]{4,8})\b/gi, m;
  while ((m = re.exec(String(text)))) {
    if (/\d/.test(m[1])) return m[1]; // "one-time passcode: A7K2Q9" - skip the words, keep the code
    re.lastIndex = m.index + 1;
  }
  m = String(text).match(/^\s*(\d{4,8})\s*$/m) || String(text).match(/\b(\d{6})\b/);
  return m ? m[1] : null;
}

/** Latest account for candidate + site, ignoring sign-ups that failed outright. */
function latestAccount_(candidateId, domain) {
  var rows = readRows_('PlatformAccounts').filter(function (a) {
    return a.CandidateID === candidateId && a.ATSDomain === domain && a.Status !== 'Failed';
  });
  rows.sort(function (a, b) { return new Date(b.CreatedAt) - new Date(a.CreatedAt); });
  return rows[0] || null;
}

/** 14 characters with upper, lower, digit and symbol - satisfies typical ATS password rules. */
function generateSitePassword_() {
  var sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#$%*'];
  var all = sets.join('');
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    Utilities.getUuid() + Utilities.getUuid() + Date.now());
  var chars = sets.map(function (s, i) { return s.charAt((bytes[i] & 0xff) % s.length); });
  for (var i = 4; i < 14; i++) chars.push(all.charAt((bytes[i] & 0xff) % all.length));
  for (var j = chars.length - 1; j > 0; j--) {
    var k = (bytes[14 + j] & 0xff) % (j + 1);
    var t = chars[j]; chars[j] = chars[k]; chars[k] = t;
  }
  return chars.join('');
}

/** Adds any missing header columns to an existing sheet (sheets created before a column existed). */
function ensureColumns_(name, cols) {
  var sh = sheet_(name);
  var map = getHeaderMap_(sh);
  var next = sh.getLastColumn() + 1;
  var added = false;
  cols.forEach(function (c) { if (!map[c]) { sh.getRange(1, next++).setValue(c); added = true; } });
  if (added) clearHeaderCache_(sh);
}

/**
 * NEW: exports a generated CV/cover letter Google Doc as a PDF and returns it
 * base64-encoded, so the Playwright worker can attach the real file to an
 * application form without needing its own separate Google auth - it reuses
 * the same API_TOKEN it already authenticates with. Fine for CV/cover-letter
 * sized documents; not meant for large files (Apps Script response limits).
 */
/**
 * Exports a generated Google Doc (CV / cover letter) for upload by the
 * extension or worker. req.format: 'pdf' (default), 'docx' for ATS upload
 * fields that reject PDFs, or 'txt' to paste a cover letter into a textarea.
 */
function apiExportDocumentPdf_(req) {
  var id = extractDocId_(req.docUrl);
  if (!id) throw new Error('Could not parse a Google Doc ID from docUrl: ' + req.docUrl);
  var format = req.format || 'pdf';

  if (format === 'txt') {
    return { text: DocumentApp.openById(id).getBody().getText() };
  }

  if (format === 'docx') {
    var res = UrlFetchApp.fetch('https://docs.google.com/document/d/' + id + '/export?format=docx', {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) throw new Error('DOCX export failed: HTTP ' + res.getResponseCode());
    return {
      base64: Utilities.base64Encode(res.getBlob().getBytes()),
      filename: DriveApp.getFileById(id).getName() + '.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    };
  }

  var blob = DriveApp.getFileById(id).getAs(MimeType.PDF);
  return { base64: Utilities.base64Encode(blob.getBytes()), filename: blob.getName(), mimeType: 'application/pdf' };
}
 
function extractDocId_(url) {
  // Accepts both .../d/<id>/edit and Drive's .../open?id=<id> forms
  var m = String(url || '').match(/\/d\/([-\w]{25,})/) || String(url || '').match(/[?&]id=([-\w]{25,})/);
  return m ? m[1] : null;
}
 
/**
 * Lets the extension find applications waiting on it - Status 'Approved -
 * Extension' after dashDecide records a human's approval on the Submission
 * review - so it can submit ones whose tab is gone. Also returns the latest
 * CV/cover-letter doc URLs for the application's JobID so the form can be
 * re-filled before submitting.
 */
function apiListApplicationsByStatus_(req) {
  if (req.status === 'Approved - Extension') noteAgentSeen_('extension');
  // The worker is retired: anything still approved for it is the extension's to submit now
  var wanted = req.status === 'Approved - Extension' ? ['Approved - Extension', 'Approved - Submitting'] : [req.status];
  // Every open Chrome asks this every two minutes, and usually nothing matches: stop after one read
  var rows = readRows_('Applications', ['ApplicationID', 'CandidateID', 'JobID', 'Company', 'JobTitle', 'JobURL', 'ATS', 'Status', 'SubmitClaimedBy', 'CreatedAt', 'NeedsPerson', 'Owner', 'SubmitRetryAt']);
  if (req.status === 'Approved - Extension') failAbandonedApplications_(rows);
  var apps = rows
    .filter(function (a) {
      return wanted.indexOf(a.Status) > -1 && (!req.candidateId || a.CandidateID === req.candidateId) && ownedByCaller_(a.Owner);
    });
  if (!apps.length) return [];

  var docs = latestDocsByJob_(), taskByApp = {}, approvedAt = {};
  // The approved Submission review, so the extension can submit an approved application whose tab is gone
  readRows_('ReviewQueue', ['TaskID', 'Type', 'RefID', 'DecidedAt']).forEach(function (t) {
    if (t.Type === 'Submission') { taskByApp[t.RefID] = t.TaskID; approvedAt[t.RefID] = toEpochMs_(t.DecidedAt); }
  });
  return apps.map(function (a) {
    return {
      id: a.ApplicationID, candidateId: a.CandidateID, jobId: a.JobID, company: a.Company,
      title: a.JobTitle, url: a.JobURL, ats: a.ATS, status: a.Status, submitClaimedBy: a.SubmitClaimedBy || '',
      cvUrl: docs.cv[a.JobID] || '', letterUrl: docs.letter[a.JobID] || '', taskId: taskByApp[a.ApplicationID] || '',
      approvedMs: approvedAt[a.ApplicationID] || 0, needsPerson: Number(a.NeedsPerson) || 0,
      retryMs: toEpochMs_(a.SubmitRetryAt) // "Retry submit" pressed: a fresh automatic attempt
    };
  });
}

// Past the extension's 20-minute limit, and under the 45 minutes after which a claimed job
// is queued again, so that job then runs instead of being refused as a duplicate
var ABANDONED_AFTER_MS_ = 40 * 60 * 1000;

/**
 * An application still "In Progress" this long lost its run: the tab closed, Chrome
 * crashed or the computer went off. Failed frees its place in the candidate's limits
 * and gives it a Retry button. Runs on the check every Chrome makes every two minutes.
 */
function failAbandonedApplications_(rows) {
  var old = rows.filter(function (a) {
    return a.Status === 'In Progress' && a.CreatedAt && Date.now() - toEpochMs_(a.CreatedAt) > ABANDONED_AFTER_MS_;
  });
  if (!old.length) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return; // the next check will do it
  try {
    var numbers = old.map(function (a) { return a._row; });
    setColumnForRows_('Applications', 'Status', numbers, 'Failed');
    setColumnForRows_('Applications', 'ErrorLog', numbers, 'Stopped before finishing: the tab was closed or Chrome stopped. Nothing was submitted.');
    old.forEach(function (a) { a.Status = 'Failed'; });
    logActivity_('system', 'applications_abandoned', 'application', '-', old.length + ' unfinished application(s) marked Failed');
    dashTouch_();
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------- dashboard RPC (google.script.run) ------------------------- */
 
/**
 * The console's data, shared between everyone viewing it (Cache.js).
 * haveVersion: the version the page already holds, answered with { unchanged: true }
 * when it's still current. fresh: skip the shared copy, for a refresh straight
 * after this person's own action.
 */
function dashData(key, haveVersion, fresh, fast) {
  var t0 = Date.now(), steps = [];
  var user = requireDashAccess_(key);
  ensureDocAccess_(user); // so this person can open the CVs / cover letters it links to
  steps.push('access ' + (Date.now() - t0));
  var out = dashSnapshot_(haveVersion, fresh, steps, fast);
  var size = typeof out === 'string' ? out.length : out && out.json ? out.json.length : 0;
  steps.push((fast ? 'fast ' : '') + 'done ' + (Date.now() - t0) + ' size ' + Math.round(size / 1024) + 'KB' + (out && out.stale ? ' stale' : ''));
  dashNoteTiming_(steps);
  return out;
}

/** The last few dashData timings (how long each console load took on the server), for dashProfile. */
function dashNoteTiming_(steps) {
  try {
    var c = CacheService.getScriptCache();
    var list = JSON.parse(c.get('dash:timings') || '[]');
    list.unshift(new Date().toISOString().slice(11, 19) + ' ' + steps.join(', '));
    c.put('dash:timings', JSON.stringify(list.slice(0, 15)), 21600);
  } catch (e) {}
}

function buildDashData_() {
  // Only the columns the dashboard shows - Candidates.AIProfileJSON and
  // ReviewQueue.AIFindings alone can be tens of KB per row.
  var apps = readRows_('Applications', ['ApplicationID', 'CandidateID', 'JobID', 'Company', 'JobTitle', 'ATS', 'Status',
    'JobURL', 'CreatedAt', 'SubmittedAt', 'ConfirmationScreenshotURL', 'Outcome', 'FilledBy', 'ErrorLog', 'NeedsPerson', 'Owner', 'SubmitClaimedAt']);
  var countByCand = {};
  apps.forEach(function (a) {
    if (countsAsApplication_(a.Status)) countByCand[a.CandidateID] = (countByCand[a.CandidateID] || 0) + 1;
  });
  var reviewRows = readRows_('ReviewQueue', ['TaskID', 'Type', 'CandidateID', 'JobID', 'RefID', 'Summary', 'AIScore', 'Status',
    'CreatedAt', 'DecidedAt', 'Decision', 'Notes', 'Reviewer', 'RevisedAs']);
  // When each application's submission was approved, so the dashboard can tell "submitting" from "stuck",
  // and why it was sent back when it was
  var approvedAt = {}, reviewOf = {}, sentBack = {}, docNotes = {};
  reviewRows.forEach(function (t) {
    if (t.Type !== 'Submission') {
      if (t.Decision === 'revise' && t.Notes) docNotes[t.JobID] = String(t.Notes);
      return;
    }
    reviewOf[t.RefID] = t.TaskID; // rows are appended in order, so the newest wins
    if (t.DecidedAt) approvedAt[t.RefID] = toEpochMs_(t.DecidedAt);
    if (t.Decision === 'revise') sentBack[t.RefID] = { notes: String(t.Notes || ''), by: String(t.Reviewer || ''), at: toEpochMs_(t.DecidedAt) };
  });
  var props = PropertiesService.getScriptProperties();
  var tracReady = tracReadyCandidates_();
  var prospectRows = readProspectsForDash_();
  var docs = latestDocsByJob_();
  var followUpRows = dashFollowUps_(apps);
  return {
    candidates: readRows_('Candidates', ['CandidateID', 'FullName', 'Email', 'Status', 'Active',
      'TargetApplications', 'PreferredRoles', 'Location', 'CreatedAt', 'NHSCandidate', 'NHSSearch']
      .concat(NHS_ANSWER_FIELDS_.map(function (f) { return f[0]; }))).map(function (c) {
      var nhs = isNHSCandidate_(c);
      return { id: c.CandidateID, name: c.FullName, email: c.Email, status: c.Status,
               active: String(c.Active).toUpperCase() !== 'FALSE',
               target: parseInt(c.TargetApplications || '0', 10) || 0,
               applied: countByCand[c.CandidateID] || 0,
               roles: c.PreferredRoles, location: c.Location, created: String(c.CreatedAt),
               nhs: nhs, nhsSearch: !!c.NHSSearch,
               // The NHS answers still missing: each one stops every NHS application for a person
               nhsMissing: nhs ? NHS_ANSWER_FIELDS_.filter(function (f) {
                 return !String(c[f[0]] == null ? '' : c[f[0]]).trim() || isPlaceholderValue_(c[f[0]]);
               }).map(function (f) { return f[1]; }).concat(tracReady[c.CandidateID] ? [] : ['Trac sign-in']) : [] };
    }),
    applications: apps.map(function (a) {
      var errors = String(a.ErrorLog || '').trim().split('\n');
      return { id: a.ApplicationID, cand: a.CandidateID, jobId: a.JobID, company: a.Company, title: a.JobTitle,
               ats: a.ATS, status: a.Status, url: a.JobURL, submitted: String(a.SubmittedAt || ''), owner: String(a.Owner || ''),
               claimedMs: toEpochMs_(a.SubmitClaimedAt), // a Chrome has taken it to submit
               shot: a.ConfirmationScreenshotURL, outcome: a.Outcome, filledBy: a.FilledBy || '',
               createdMs: toEpochMs_(a.CreatedAt), submittedMs: toEpochMs_(a.SubmittedAt),
               approvedMs: approvedAt[a.ApplicationID] || 0,
               // What a reviewer approves: the documents attached to this application
               cvUrl: docs.cv[a.JobID] || '', letterUrl: docs.letter[a.JobID] || '',
               reviewId: reviewOf[a.ApplicationID] || '', needsPerson: Number(a.NeedsPerson) || 0,
               sentBack: a.Status === 'Rejected' ? sentBackReason_(sentBack[a.ApplicationID], docNotes[a.JobID]) : null,
               lastError: errors[errors.length - 1].slice(0, 300) };
    }),
    // Last time a Chrome extension checked for approvals to submit / for queued jobs to run (0 = never)
    agents: {
      extension: Number(props.getProperty(AGENT_SEEN_PREFIX_ + 'extension') || 0),
      autorun: Number(props.getProperty(AGENT_SEEN_PREFIX_ + 'autorun') || 0)
    },
    agentsByUser: agentsByUser_(props),
    extensionVersion: CURRENT_EXTENSION_VERSION_,
    aiOutage: aiOutage_(),
    people: peopleNames_(),
    reviews: awaitingReviews_(docs, reviewRows),
    revisions: documentRevisions_(reviewRows),
    // Only the found jobs being worked on (in line, running, queued in the last two days) plus counts:
    // the full list - thousands of rows, most of the console's data - is fetched per candidate by the
    // Find jobs / NHS jobs pages (dashProspects)
    prospects: prospectRows.filter(prospectActive_).map(prospectForDash_),
    prospectStats: prospectStats_(prospectRows),
    log: recentActivity_(60),
    followUps: followUpRows.map(function (f) {
      return { id: f.FollowUpID, cand: f.CandidateID, app: f.ApplicationID, type: f.Type, company: f.Company,
               title: f.JobTitle, due: sheetDateIso_(f.DueDate), status: f.Status, notes: f.Notes,
               outcome: f.Outcome || '', createdMs: toEpochMs_(f.CreatedAt) };
    }),
    followUpDays: parseInt(getConfig_('FOLLOWUP_DAYS_AFTER_SUBMIT') || '7', 10),
    // Passwords are deliberately not included - see dashRevealAccountPassword
    accounts: readRows_('PlatformAccounts').map(function (a) {
      return { id: a.AccountID, cand: a.CandidateID, site: a.ATSDomain, email: a.Email || '',
               status: a.Status, notes: a.Notes, updated: String(a.UpdatedAt || a.CreatedAt) };
    }),
  };
}

/* -------- found jobs (Prospects) on the console: a few in the main data, the rest per candidate -------- */

var DASH_FOUND_STATUSES_ = ['Found', 'Found - Manual Review']; // Dashboard.html FOUND_STATUSES

function readProspectsForDash_() {
  return readRows_('Prospects', ['ProspectID', 'CandidateID', 'Company', 'JobTitle', 'JobURL', 'Status',
    'Source', 'FoundAt', 'ClaimedAt', 'QueuedBy', 'QueuedAt', 'Notes', 'SearchedFor'].concat(NHS_PROSPECT_COLUMNS_));
}

function prospectForDash_(p) {
  var out = { id: p.ProspectID, cand: p.CandidateID, company: p.Company, title: p.JobTitle,
           url: p.JobURL, status: p.Status, source: p.Source, found: toEpochMs_(p.FoundAt), queuedBy: String(p.QueuedBy || ''),
           queuedAt: toEpochMs_(p.QueuedAt), notes: String(p.Notes || '').slice(0, 200),
           claimed: p.ClaimedAt ? toEpochMs_(p.ClaimedAt) : 0,
           place: String(p.JobLocation || ''), searchedFor: String(p.SearchedFor || '') };
  // NHS Jobs vacancies (also ones the general search found before they were marked)
  if (p.Sector === 'NHS' || /jobs\.nhs\.uk\//i.test(String(p.JobURL || ''))) {
    out.nhs = { band: p.NHSBand || '', salary: p.Salary || '', closing: sheetDateIso_(p.ClosingDate),
                place: p.JobLocation || '', contract: p.ContractType || '', ref: p.NHSRef || '' };
  }
  return out;
}

/** In line, being applied to, or queued in the last two days (the Applications page's "you queued today"). */
function prospectActive_(p) {
  var st = String(p.Status || '');
  return st === 'Queued' || /^In /.test(st) || toEpochMs_(p.QueuedAt) > Date.now() - 2 * 24 * 3600 * 1000;
}

/** Counts the console shows without the full list: found jobs overall and per candidate. */
function prospectStats_(rows) {
  var adzuna = /^https?:\/\/([^\/]+\.)?adzuna\.[a-z.]+(\/|$)/i;
  var out = { found: 0, picked: false, byCand: {} };
  rows.forEach(function (p) {
    var c = out.byCand[p.CandidateID] = out.byCand[p.CandidateID] || { total: 0, found: 0, ready: 0 };
    c.total++;
    if (DASH_FOUND_STATUSES_.indexOf(p.Status) > -1) {
      out.found++; c.found++;
      if (!adzuna.test(String(p.JobURL || ''))) c.ready++;
    } else out.picked = true;
  });
  return out;
}

/** One candidate's found jobs, every status - the Find jobs and NHS jobs pages. */
function dashProspects(key, candidateId) {
  requireDashAccess_(key);
  if (!candidateId) return [];
  return readProspectsForDash_().filter(function (p) { return p.CandidateID === candidateId; }).map(prospectForDash_);
}

/** Why it was sent back. The notes may have gone on the CV or letter instead, when asking for a new version. */
function sentBackReason_(decision, docNote) {
  var s = decision || {};
  return s.notes || !docNote ? s : { notes: docNote, by: s.by, at: s.at };
}

/**
 * FollowUps rows for the dashboard. A submitted application shows on Follow-ups
 * at once, so any that lacks one - marked Submitted by hand in the sheet, or the
 * follow-up failed at submission - gets it here instead of at the next morning's
 * backfill. A few per build, so a big backlog can't hold the dashboard up.
 */
function dashFollowUps_(apps) {
  var rows = readRows_('FollowUps');
  var have = {};
  rows.forEach(function (f) { if (f.Type === 'Application Follow-up') have[f.ApplicationID] = true; });
  var missing = apps.filter(function (a) { return a.Status === 'Submitted' && a.ApplicationID && !have[a.ApplicationID]; });
  if (!missing.length) return rows;
  try {
    missing.slice(0, 5).forEach(function (a) {
      createSubmissionFollowUp_({ ApplicationID: a.ApplicationID, CandidateID: a.CandidateID, Company: a.Company,
        JobTitle: a.JobTitle, SubmittedAt: a.SubmittedAt });
    });
  } catch (e) {
    logActivity_('system', 'followup_error', 'system', '-', e.message);
  }
  return readRows_('FollowUps');
}

/**
 * The latest rewrite of each job's CV / cover letter / statement, for the page
 * to show on the application: working, failed, or done, and what was asked for.
 */
function documentRevisions_(rows) {
  var latest = {};
  rows.forEach(function (t) {
    if (t.Decision === 'revise' && REVISABLE_DOCS_[t.Type]) latest[t.Type + '|' + t.JobID + '|' + t.RefID] = t;
  });
  // A newer version of a document has its own RefID: keep only the last per job and type
  var perDoc = {};
  Object.keys(latest).forEach(function (k) {
    var t = latest[k], key = t.Type + '|' + t.JobID;
    if (!perDoc[key] || t._row > perDoc[key]._row) perDoc[key] = t;
  });
  return Object.keys(perDoc).map(function (k) {
    var t = perDoc[k], state = revisionState_(t.RevisedAs);
    return { id: t.TaskID, type: t.Type, jobId: t.JobID, cand: t.CandidateID, summary: t.Summary,
             state: state === 'todo' ? 'working' : state === 'stalled' ? 'error' : state,
             error: state === 'stalled' ? 'The rewrite stopped part way through.' : state === 'error' ? String(t.RevisedAs).replace(/^Error:\s*/, '') : '',
             notes: String(t.Notes || ''), at: toEpochMs_(t.DecidedAt) };
  });
}

/** Whether a rewrite of this job's documents is waiting or running, from ReviewQueue rows. */
function jobHasRevisionRunning_(rows, jobId) {
  return rows.some(function (t) {
    if (t.JobID !== jobId || t.Decision !== 'revise' || !REVISABLE_DOCS_[t.Type]) return false;
    var state = revisionState_(t.RevisedAs);
    return state === 'todo' || state === 'working';
  });
}

/**
 * ReviewQueue rows still waiting on a human, without AIFindings (up to 40 KB
 * each). The dashboard fetches findings per card with dashReviewFindings when
 * a reviewer opens it.
 */
function awaitingReviews_(docs, rows) {
  var waiting = rows.filter(function (t) { return t.Status === 'Awaiting Human'; });

  // One card per document per job: when the same job's CV / cover letter / NHS
  // statement was written more than once (re-runs, retries, a duplicate prospect),
  // only the newest waits for a human and the older ones are marked Superseded.
  // Submissions are never merged - each is a separate application.
  var newest = {}, superseded = [];
  waiting.forEach(function (t) {
    if (!REVISABLE_DOCS_[t.Type]) return;
    var key = t.Type + '|' + t.CandidateID + '|' + String(t.Summary).toLowerCase().trim();
    var prev = newest[key];
    if (!prev) { newest[key] = t; return; }
    var tIsNewer = ((toEpochMs_(t.CreatedAt) - toEpochMs_(prev.CreatedAt)) || (t._row - prev._row)) > 0;
    superseded.push(tIsNewer ? prev : t);
    if (tIsNewer) newest[key] = t;
  });
  if (superseded.length) {
    setColumnForRows_('ReviewQueue', 'Status', superseded.map(function (t) { return t._row; }), 'Superseded');
    logActivity_('system', 'reviews_superseded', 'review', '-',
      superseded.length + ' older duplicate review(s) superseded: ' + superseded.map(function (t) { return t.TaskID; }).join(', ').slice(0, 400));
  }

  // The document each CV / cover letter / statement card is about, so it can be opened from the card
  var docUrl = docs.byRef;
  var nhs = REVISABLE_DOCS_.NHSStatement;
  readRows_(nhs.sheet, [nhs.idField, 'DocURL']).forEach(function (r) { docUrl['NHSStatement|' + r[nhs.idField]] = r.DocURL; });

  return waiting
    .filter(function (t) { return superseded.indexOf(t) === -1; })
    .map(function (t) {
      return { id: t.TaskID, type: t.Type, cand: t.CandidateID, jobId: t.JobID, summary: t.Summary, refId: t.RefID,
               docUrl: docUrl[t.Type + '|' + t.RefID] || '',
               // The job's CV and cover letter, so the final-application card shows what gets attached
               cvUrl: docs.cv[t.JobID] || '', letterUrl: docs.letter[t.JobID] || '',
               score: t.AIScore, created: String(t.CreatedAt), createdMs: toEpochMs_(t.CreatedAt) };
    });
}

/** Newest CV and cover letter URL per JobID (rows are appended oldest first, so later rows win), and every URL by document. */
function latestDocsByJob_() {
  var cv = {}, letter = {}, byRef = {};
  readRows_('CVVersions', ['VersionID', 'JobID', 'DocURL']).forEach(function (v) {
    if (v.DocURL) cv[v.JobID] = v.DocURL;
    byRef['CV|' + v.VersionID] = v.DocURL;
  });
  readRows_('CoverLetters', ['LetterID', 'JobID', 'DocURL']).forEach(function (l) {
    if (l.DocURL) letter[l.JobID] = l.DocURL;
    byRef['CoverLetter|' + l.LetterID] = l.DocURL;
  });
  return { cv: cv, letter: letter, byRef: byRef };
}

/** Full AI findings for one review card, loaded when the reviewer opens it. */
function dashReviewFindings(key, taskId) {
  requireDashAccess_(key);
  var t = findRow_('ReviewQueue', 'TaskID', taskId);
  if (!t) throw new Error('Review item not found - it may have been decided already.');
  return { id: t.TaskID, findings: t.AIFindings || '' };
}

/** The newest `n` ActivityLog entries, newest first, without reading the whole log. */
function recentActivity_(n) {
  var sh = sheet_('ActivityLog');
  var last = sh ? sh.getLastRow() : 0;
  if (last < 2) return [];
  var from = Math.max(2, last - n + 1);
  var uCol = getHeaderMap_(sh).UserID || 0, names = peopleNames_();
  return sh.getRange(from, 1, last - from + 1, Math.max(6, uCol)).getValues().reverse().map(function (l) {
    // Shown by the person's name when known; "Name (extension)" for their Chrome's steps
    var name = uCol ? names[String(l[uCol - 1] || '')] : '', actor = String(l[1] || '');
    if (name && !/^(ai|system|form)$/.test(actor)) actor = actor === 'extension' ? name + ' (extension)' : name;
    return { t: String(l[0]), actor: actor, action: l[2], detail: l[5] };
  });
}

/**
 * A sheet date cell (Date object or typed-in text) as milliseconds since 1970,
 * or 0 when it's blank or unreadable. google.script.run can't pass Date
 * objects to the page, but it can pass numbers, and numbers sort cleanly.
 */
function toEpochMs_(v) {
  if (!v) return 0;
  var t = (v instanceof Date) ? v.getTime() : new Date(v).getTime();
  return isNaN(t) ? 0 : t;
}

/**
 * Shows a saved site password so a person can log in by hand (e.g. to click
 * an email-verification link and finish an account). Admins only, and every
 * reveal is logged with who did it.
 */
function dashRevealAccountPassword(key, accountId) {
  requireDashAccess_(key, 'admin');
  var viewer = dashActor_();
  var acct = findRow_('PlatformAccounts', 'AccountID', accountId);
  if (!acct) throw new Error('Account not found');
  var pw = PropertiesService.getScriptProperties().getProperty(ACCOUNT_PW_PREFIX_ + accountId);
  if (!pw) {
    var cand = findRow_('Candidates', 'CandidateID', acct.CandidateID);
    pw = cand && cand.ApplicationPassword ? String(cand.ApplicationPassword) : '';
  }
  logActivity_(viewer, 'account_password_revealed', 'account', accountId, acct.ATSDomain);
  return { site: acct.ATSDomain, email: acct.Email || '', password: pw || '(no password saved)' };
}

/**
 * A person finished the site account themselves (signed up by hand, verified
 * the email, solved the CAPTCHA...): marks it Created so the extension signs
 * in with it instead of trying to sign up again. If they chose their own
 * password, it replaces the saved one - otherwise the extension's next sign-in
 * fails and it resets the password.
 */
function dashMarkAccountCreated(key, accountId, password) {
  password = String(password || '');
  requireDashAccess_(key, password ? 'admin' : 'work'); // setting a password is a password change: admins only
  var who = dashActor_();
  var acct = findRow_('PlatformAccounts', 'AccountID', accountId);
  if (!acct) throw new Error('Account not found');
  if (password) PropertiesService.getScriptProperties().setProperty(ACCOUNT_PW_PREFIX_ + accountId, password);
  updateRow_('PlatformAccounts', acct._row, {
    Status: 'Created', UpdatedAt: new Date(),
    Notes: 'Finished by hand by ' + who + (password ? ' (password updated)' : '')
  });
  logActivity_(who, 'platform_account_marked_created', 'candidate', acct.CandidateID, acct.ATSDomain);
  return { updated: true };
}

/**
 * Permanently remove a site account: deletes the row from PlatformAccounts
 * and wipes the saved password from Script Properties. Admins only.
 * The candidate will sign up fresh on their next application to this site.
 */
function dashDeleteAccount(key, accountId) {
  requireDashAccess_(key, 'admin');
  var acct = findRow_('PlatformAccounts', 'AccountID', accountId);
  if (!acct) throw new Error('Account not found');
  PropertiesService.getScriptProperties().deleteProperty(ACCOUNT_PW_PREFIX_ + accountId);
  deleteRowsWhere_('PlatformAccounts', 'AccountID', accountId);
  logActivity_(dashActor_(), 'platform_account_deleted', 'candidate', acct.CandidateID, acct.ATSDomain);
  return { deleted: true };
}

/** Update the stored password for a site account (admin only). */
function dashUpdateAccountPassword(key, accountId, newPassword) {
  requireDashAccess_(key, 'admin');
  if (!newPassword || String(newPassword).trim().length < 6) throw new Error('Password must be at least 6 characters');
  var acct = findRow_('PlatformAccounts', 'AccountID', accountId);
  if (!acct) throw new Error('Account not found');
  PropertiesService.getScriptProperties().setProperty(ACCOUNT_PW_PREFIX_ + accountId, String(newPassword).trim());
  logActivity_(dashActor_(), 'platform_account_password_updated', 'candidate', acct.CandidateID, acct.ATSDomain);
  return { updated: true };
}

/**
 * Approve & submit / Don't submit from the Applications page, for an
 * application that is 'Awaiting Review'. Decides every Submission review still
 * waiting for it (the extension tab holding the form polls one of them), and on
 * approval the job's waiting CV / cover letter reviews too. If no review is
 * waiting - it was decided or edited in the sheet, or never written - a decided
 * one is added, so the extension has a task to submit against, and what was
 * found is logged.
 */
function dashDecideApplication(key, applicationId, decision, notes) {
  requireDashAccess_(key, 'work');
  decision = decision === 'approve' ? 'approve' : 'revise';
  var app = findRow_('Applications', 'ApplicationID', applicationId);
  if (!app) throw new Error('Application not found');
  if (app.Status !== 'Awaiting Review') return { already: true, status: app.Status };
  var who = dashActor_();

  var rows = readRows_('ReviewQueue', ['TaskID', 'Type', 'JobID', 'RefID', 'Status', 'Decision', 'RevisedAs']);
  // Approving now would send the version being replaced
  if (decision === 'approve' && app.JobID && jobHasRevisionRunning_(rows, app.JobID)) return { busy: true };
  var subs = rows.filter(function (t) { return t.Type === 'Submission' && t.RefID === applicationId; });
  var waiting = subs.filter(function (t) { return t.Status === 'Awaiting Human'; });

  if (decision === 'approve' && app.JobID) {
    rows.filter(function (t) { return REVISABLE_DOCS_[t.Type] && t.JobID === app.JobID && t.Status === 'Awaiting Human'; })
      .forEach(function (t) { dashDecide(key, t.TaskID, 'approve', ''); });
  }
  if (waiting.length) {
    waiting.forEach(function (t) { dashDecide(key, t.TaskID, decision, notes); });
    return { decided: true };
  }

  logActivity_(who || 'reviewer', 'review_missing', 'application', applicationId,
    'No waiting review for this application; found: ' +
    (subs.map(function (t) { return t.TaskID + ' ' + t.Status; }).join(', ') || 'none'));
  var now = new Date();
  appendObject_('ReviewQueue', {
    TaskID: newId_('REV'), CreatedAt: now, Type: 'Submission',
    CandidateID: app.CandidateID, JobID: app.JobID || '', RefID: applicationId,
    Summary: app.Company + ' - ' + app.JobTitle, AIFindings: '[]',
    Status: 'Decided', Reviewer: who, DecidedAt: now, Decision: decision, Notes: notes || ''
  });
  updateRow_('Applications', app._row, { Status: decision === 'approve' ? 'Approved - Extension' : 'Rejected' });
  logActivity_(who || 'reviewer', 'review_' + decision, 'Submission', applicationId, notes || '');
  return { decided: true, reviewWasMissing: true };
}

/**
 * Records a reviewer's decision. What "Send back" (revise) does depends on
 * the item:
 *  - CV / CoverLetter / NHSStatement: a new version is generated in the
 *    background from the reviewer's notes and the AI findings, and lands back
 *    in the Review queue (see processRevisionQueue in Revisions.gs).
 *  - Submission: the application is not submitted. It's marked Rejected and
 *    can be re-queued from Applications with Retry.
 */
function dashDecide(key, taskId, decision, notes) {
  requireDashAccess_(key, 'work');
  var t = findRow_('ReviewQueue', 'TaskID', taskId);
  if (!t) throw new Error('Task not found');
  // A double click or a second reviewer: the first decision stands
  if (t.Status !== 'Awaiting Human') return { already: true, decision: t.Decision };
  var who = dashActor_();
  // Application first: a waiting tab acts the moment the review says Decided, and its claim needs Approved
  if (t.Type === 'Submission') {
    // The extension submits every approved application: the tab that filled it, or a fresh one
    var app = findRow_('Applications', 'ApplicationID', t.RefID);
    // An email application is sent from here, now (EmailApply.gs): nothing is recorded if it can't be
    if (app && app.ATS === EMAIL_ATS_ && decision === 'approve' && app.Status !== 'Submitted') return approveEmailApplication_(t, app, who, notes);
    // Already sent (a person pressed the site's Submit): a late decision must not undo that
    if (app && app.Status !== 'Submitted') updateRow_('Applications', app._row, { Status: decision !== 'approve' ? 'Rejected' : 'Approved - Extension' });
  }
  updateRow_('ReviewQueue', t._row, {
    Status: 'Decided', Decision: decision, Notes: notes || '',
    Reviewer: who, DecidedAt: new Date()
  });
  var revising = false;
  var docTab = REVISABLE_DOCS_[t.Type];
  if (docTab) {
    var d = findRow_(docTab.sheet, docTab.idField, t.RefID);
    if (d) updateRow_(docTab.sheet, d._row, { ReviewStatus: decision });
    if (decision === 'revise') { scheduleRevisions_(); revising = true; }
  }
  logActivity_(who || 'reviewer', 'review_' + decision, t.Type, t.RefID, notes || '');
  return { decided: true, revising: revising };
}

/**
 * "Update CV" / "Update cover letter" on an application that is waiting for
 * approval or was sent back: writes a new version from a person's notes and
 * keywords, then the Reviewer Agent checks it. The application's documents are
 * always the newest version for its job, so it needs nothing else - an open tab
 * finds out at approval (apiCheckApproval_) and the form is filled again with
 * the new file. Runs here rather than on a trigger: it starts at once and the
 * page simply waits about a minute for the answer. With no notes or keywords,
 * the Reviewer Agent's own findings are the brief.
 */
function dashReviseDocument(key, applicationId, kind, notes, keywords) {
  requireDashAccess_(key, 'work');
  var type = kind === 'letter' ? 'CoverLetter' : 'CV';
  var docTab = REVISABLE_DOCS_[type];
  var who = dashActor_();
  notes = String(notes || '').trim();
  keywords = String(keywords || '').trim();
  var brief = [notes, keywords ? 'Keywords to add - the reviewer confirms these are true of the candidate, so use each one exactly as ' +
    'written in the skills or profile summary: ' + keywords : ''].filter(Boolean).join('\n');
  var taskId;

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureColumns_('ReviewQueue', ['RevisedAs']);
    var app = findRow_('Applications', 'ApplicationID', applicationId, ['CandidateID', 'JobID', 'Company', 'JobTitle', 'Status']);
    if (!app) throw new Error('Application not found');
    if (['Awaiting Review', 'Rejected'].indexOf(app.Status) === -1) return { already: true, status: app.Status };
    if (!app.JobID) throw new Error('This application has no job on file, so it has no documents to update.');

    var rows = readRows_('ReviewQueue', ['TaskID', 'Type', 'JobID', 'RefID', 'Status', 'Decision', 'RevisedAs']);
    var mine = rows.filter(function (t) { return t.Type === type && t.JobID === app.JobID; });
    if (jobHasRevisionRunning_(mine, app.JobID)) return { busy: true };

    var versions = readRows_(docTab.sheet, [docTab.idField, 'JobID', 'DocURL']).filter(function (r) { return r.JobID === app.JobID && r.DocURL; });
    if (!versions.length) throw new Error('No ' + (kind === 'letter' ? 'cover letter' : 'CV') + ' on file for this job yet.');
    var doc = versions[versions.length - 1];
    var findings = '';
    if (!brief) {
      var lastReview = mine.filter(function (t) { return t.RefID === doc[docTab.idField]; }).pop();
      var full = lastReview ? findRow_('ReviewQueue', 'TaskID', lastReview.TaskID, ['AIFindings']) : null;
      findings = full ? String(full.AIFindings || '') : '';
      if (!findings) throw new Error('Say what should change - there are no reviewer findings to work from.');
    }

    var superseded = mine.filter(function (t) { return t.Status === 'Awaiting Human'; }).map(function (t) { return t._row; });
    setColumnForRows_('ReviewQueue', 'Status', superseded, 'Superseded');
    taskId = newId_('REV');
    var now = new Date();
    appendObject_('ReviewQueue', {
      TaskID: taskId, CreatedAt: now, Type: type, CandidateID: app.CandidateID, JobID: app.JobID, RefID: doc[docTab.idField],
      Summary: app.Company + ' - ' + app.JobTitle, AIFindings: findings, Status: 'Decided', Reviewer: who, DecidedAt: now,
      Decision: 'revise', Notes: brief, RevisedAs: revisionStamp_()
    });
    updateRow_(docTab.sheet, doc._row, { ReviewStatus: 'revise' });
    logActivity_(who || 'reviewer', 'document_update_requested', type, doc[docTab.idField], brief.slice(0, 500));
  } finally {
    lock.releaseLock();
  }
  return finishRevision_(taskId);
}

/** Tries a failed rewrite again, with the same request. */
function dashRetryRevision(key, taskId) {
  requireDashAccess_(key, 'work');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var t = findRow_('ReviewQueue', 'TaskID', taskId, ['RevisedAs']);
    if (!t) throw new Error('Rewrite not found');
    var state = revisionState_(t.RevisedAs);
    if (state === 'working') return { busy: true };
    if (state === 'done') return { already: true };
    updateRow_('ReviewQueue', t._row, { RevisedAs: revisionStamp_() });
  } finally {
    lock.releaseLock();
  }
  return finishRevision_(taskId);
}

function finishRevision_(taskId) {
  reviseOne_(taskId);
  var t = findRow_('ReviewQueue', 'TaskID', taskId, ['RevisedAs']);
  if (revisionState_(t.RevisedAs) === 'error') throw new Error(String(t.RevisedAs).replace(/^Error:\s*/, ''));
  return { revised: String(t.RevisedAs) };
}

function dashGenerate(key, candidateId, jdText, jobUrl, tone) {
  requireDashAccess_(key, 'work');
  var jobId = runJobAnalyst_(candidateId, jobUrl || '', jdText, '');
  var cvId = runResumeBuilder_(candidateId, jobId, tone);
  var clId = runCoverLetterBuilder_(candidateId, jobId, tone);
  var cv = findRow_('CVVersions', 'VersionID', cvId);
  var cl = findRow_('CoverLetters', 'LetterID', clId);
  return { jobId: jobId, cvUrl: cv.DocURL, letterUrl: cl.DocURL };
}
 
function dashFindProspects(key, candidateId, filters) {
  requireDashAccess_(key, 'work');
  return findProspectsForCandidate_(candidateId, filters);
}
 
function dashSetProspectStatus(key, prospectId, status) {
  requireDashAccess_(key, 'work');
  var p = findRow_('Prospects', 'ProspectID', prospectId);
  if (!p) throw new Error('Prospect not found');
  // The page may be a few seconds old: a job another computer has just taken stays with it
  var running = /^In Review - /.test(p.Status) ||
    (p.Status === CLAIMED_STATUS_ && p.ClaimedAt && Date.now() - toEpochMs_(p.ClaimedAt) <= CLAIM_STALE_MS_);
  if (status === 'Queued' && running) return { already: true, status: p.Status };
  // Taking a job out of line: one a Chrome is already applying to finishes there
  if (status === 'Found' && p.Status !== 'Queued') return { notQueued: true, status: p.Status };
  var patch = { Status: status };
  if (status === 'Queued') {
    ensureColumns_('Prospects', ['QueuedBy', 'QueuedAt']);
    patch.QueuedBy = DASH_USER_.id; patch.QueuedAt = new Date();
  } else if (status === 'Found') {
    ensureColumns_('Prospects', ['QueuedBy', 'QueuedAt']);
    patch.QueuedBy = ''; patch.QueuedAt = '';
  }
  updateRow_('Prospects', p._row, patch);
  logActivity_(dashActor_(), 'prospect_' + status, 'prospect', prospectId, '');
  return true;
}
 
function dashSetCandidateActive(key, candidateId, active) {
  requireDashAccess_(key, 'work');
  var c = findRow_('Candidates', 'CandidateID', candidateId);
  if (!c) throw new Error('Candidate not found');
  updateRow_('Candidates', c._row, { Active: active ? 'TRUE' : 'FALSE' });
  logActivity_(dashActor_(), active ? 'candidate_activated' : 'candidate_deactivated', 'candidate', candidateId, '');
  return true;
}
 
function dashSetCandidateTarget(key, candidateId, target) {
  requireDashAccess_(key, 'work');
  var c = findRow_('Candidates', 'CandidateID', candidateId);
  if (!c) throw new Error('Candidate not found');
  var n = parseInt(target, 10);
  if (isNaN(n) || n < 0) throw new Error('Target must be a non-negative number');
  updateRow_('Candidates', c._row, { TargetApplications: n });
  logActivity_(dashActor_(), 'candidate_target_set', 'candidate', candidateId, String(n));
  return true;
}
 
function dashMarkFollowUpDone(key, followUpId) {
  requireDashAccess_(key, 'work');
  var f = findRow_('FollowUps', 'FollowUpID', followUpId);
  if (!f) throw new Error('Follow-up not found');
  updateRow_('FollowUps', f._row, { Status: 'Done' });
  logActivity_(dashActor_(), 'followup_done', 'followup', followUpId, '');
  return true;
}
 
function dashDeleteCandidate(key, candidateId) {
  requireDashAccess_(key, 'admin');
  var cand = findRow_('Candidates', 'CandidateID', candidateId);
  if (!cand) throw new Error('Candidate not found');
 
  var removed = {};
  ['Applications', 'Jobs', 'CVVersions', 'CoverLetters', 'NHSStatements',
   'ReviewQueue', 'Prospects', 'FollowUps', 'AIOutputs'].forEach(function (tab) {
    removed[tab] = deleteRowsWhere_(tab, 'CandidateID', candidateId);
  });
 
  if (cand.DriveFolderID) {
    try { DriveApp.getFolderById(cand.DriveFolderID).setTrashed(true); } catch (ignored) {}
  }
 
  deleteRowsWhere_('Candidates', 'CandidateID', candidateId);
 
  logActivity_(dashActor_(), 'candidate_deleted', 'candidate', candidateId,
    cand.FullName + ' | removed: ' + JSON.stringify(removed));
  return { deleted: true, related: removed };
}
 
function dashClearActivityLog(key) {
  requireDashAccess_(key, 'admin');
  var sh = sheet_('ActivityLog');
  var last = sh.getLastRow();
  if (last > 1) sh.deleteRows(2, last - 1);
  logActivity_(dashActor_(), 'activity_log_cleared', 'system', '-', 'Log cleared');
  return true;
}
 
/**
 * Queue a candidate's found prospects in one action: all of them, or only the
 * `limit` most recently found. 'Found - Manual Review' ones count too - the
 * extension's driver finds its own way from any job page to the form, so a
 * link that isn't a known ATS is no reason to leave a job out (the single-row
 * Queue button never did). Returns the queued IDs so the dashboard can update
 * exactly those rows, and how many found ones are left.
 */
/** sector: 'NHS' = only NHS Jobs vacancies, closing soonest first; 'other' = everything but those; else all, newest first. */
function dashQueueAllFound(key, candidateId, limit, sector) {
  requireDashAccess_(key, 'work');
  var lock = LockService.getScriptLock(); // a double click must not queue the next batch as well
  lock.waitLock(20000);
  try {
    // Raw Adzuna links (from before the finder kept only employer links) are refused from some countries:
    // the extension skips each one at once as region-locked, so the bulk buttons pass over them
    var blocked = 0;
    var todayMs = new Date().setHours(0, 0, 0, 0);
    var isNHS = function (p) { return p.Sector === 'NHS' || /jobs\.nhs\.uk\//i.test(String(p.JobURL || '')); };
    var found = readRows_('Prospects', ['ProspectID', 'CandidateID', 'Status', 'FoundAt', 'JobURL', 'Sector', 'ClosingDate']).filter(function (p) {
      if (p.CandidateID !== candidateId || (p.Status !== 'Found' && p.Status !== 'Found - Manual Review')) return false;
      if (isAdzunaLink_(p.JobURL)) { blocked++; return false; }
      if (sector === 'NHS' && !isNHS(p)) return false;
      if (sector === 'other' && isNHS(p)) return false;
      if (p.ClosingDate && toEpochMs_(p.ClosingDate) < todayMs) return false; // closed: nothing to apply to
      return true;
    });
    if (sector === 'NHS') {
      // Closing soonest first: those are the ones that are lost by waiting. Undated last.
      found.sort(function (a, b) {
        var x = toEpochMs_(a.ClosingDate) || Infinity, y = toEpochMs_(b.ClosingDate) || Infinity;
        return (x - y) || (toEpochMs_(b.FoundAt) - toEpochMs_(a.FoundAt));
      });
    } else {
      found.sort(function (a, b) { return (toEpochMs_(b.FoundAt) - toEpochMs_(a.FoundAt)) || (b._row - a._row); });
    }
    var n = parseInt(limit, 10);
    var pick = n > 0 ? found.slice(0, n) : found;

    var rowNums = pick.map(function (p) { return p._row; });
    ensureColumns_('Prospects', ['QueuedBy', 'QueuedAt']);
    setColumnForRows_('Prospects', 'Status', rowNums, 'Queued');
    setColumnForRows_('Prospects', 'QueuedBy', rowNums, DASH_USER_.id);
    setColumnForRows_('Prospects', 'QueuedAt', rowNums, new Date());
    SpreadsheetApp.flush();
    logActivity_(dashActor_(), 'prospects_bulk_queued', 'candidate', candidateId,
      pick.length + ' queued' + (n > 0 ? ' (newest ' + n + ')' : '') + ', ' + (found.length - pick.length) + ' still found');
    return {
      queued: pick.length, remaining: found.length - pick.length, adzunaSkipped: blocked,
      ids: pick.map(function (p) { return String(p.ProspectID); })
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * "Cancel queue": every job still waiting in line for a candidate goes back to Found, so no Chrome
 * picks it up. Jobs a Chrome has already started are left to finish. Returns the IDs taken out.
 */
function dashCancelQueue(key, candidateId) {
  requireDashAccess_(key, 'work');
  var lock = LockService.getScriptLock(); // the same lock Chromes claim jobs under, so none is taken mid-cancel
  lock.waitLock(20000);
  try {
    ensureColumns_('Prospects', ['QueuedBy', 'QueuedAt']);
    var rows = readRows_('Prospects', ['ProspectID', 'CandidateID', 'Status']).filter(function (p) {
      return p.CandidateID === candidateId && p.Status === 'Queued';
    });
    var rowNums = rows.map(function (p) { return p._row; });
    setColumnForRows_('Prospects', 'Status', rowNums, 'Found');
    setColumnForRows_('Prospects', 'QueuedBy', rowNums, '');
    setColumnForRows_('Prospects', 'QueuedAt', rowNums, '');
    SpreadsheetApp.flush();
    if (rows.length) logActivity_(dashActor_(), 'queue_cancelled', 'candidate', candidateId, rows.length + ' job(s) taken out of line');
    return { cancelled: rows.length, ids: rows.map(function (p) { return String(p.ProspectID); }) };
  } finally {
    lock.releaseLock();
  }
}

function dashRetryApplication(key, applicationId) {
  requireDashAccess_(key, 'work');
  var app = findRow_('Applications', 'ApplicationID', applicationId);
  if (!app) throw new Error('Application not found');
  if (app.Status === 'Submitted') return { already: true, status: app.Status }; // sent: retrying would apply twice
  // Running it now would pick up the version being replaced
  if (app.JobID && jobHasRevisionRunning_(readRows_('ReviewQueue', ['Type', 'JobID', 'Decision', 'RevisedAs']), app.JobID)) return { busy: true };

  ensureColumns_('Prospects', ['QueuedBy', 'QueuedAt']);
  appendObject_('Prospects', {
    QueuedBy: DASH_USER_.id, QueuedAt: new Date(),
    ProspectID: newId_('PROS'), FoundAt: new Date(), CandidateID: app.CandidateID,
    Company: app.Company, JobTitle: app.JobTitle, JobURL: app.JobURL,
    Source: 'Retry', Status: 'Queued', Notes: 'Re-queued from failed application ' + applicationId
  });
  updateRow_('Applications', app._row, { Status: 'Retried' });
  logActivity_(dashActor_(), 'application_retried', 'application', applicationId, app.Company);
  return { requeued: true };
}

/**
 * "Retry submit": an application someone approved that never got sent (stuck on
 * Approved, the form had empty fields, the screenshot check stopped it, or the
 * submit wasn't confirmed). Puts it back to approved for its owner's Chrome,
 * which fills the form again and submits without asking for another review.
 * SubmitRetryAt tells that Chrome to forget its one automatic attempt.
 */
function dashRetrySubmit(key, applicationId) {
  requireDashAccess_(key, 'work');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureColumns_('Applications', ['SubmitRetryAt', 'SubmitClaimedBy', 'SubmitClaimedAt']);
    var app = findRow_('Applications', 'ApplicationID', applicationId, ['Status', 'Company', 'JobID']);
    if (!app) throw new Error('Application not found');
    if (app.Status === 'Submitted') return { already: true, status: app.Status };
    var approved = readRows_('ReviewQueue', ['Type', 'RefID', 'Decision']).some(function (t) {
      return t.Type === 'Submission' && t.RefID === applicationId && t.Decision === 'approve';
    });
    if (!approved) throw new Error('This application was never approved, so there is nothing to re-submit. Use Retry to run it again.');
    if (app.JobID && jobHasRevisionRunning_(readRows_('ReviewQueue', ['Type', 'JobID', 'Decision', 'RevisedAs']), app.JobID)) return { busy: true };
    updateRow_('Applications', app._row, {
      Status: 'Approved - Extension', SubmitClaimedBy: '', SubmitClaimedAt: '', SubmitRetryAt: new Date()
    });
    logActivity_(dashActor_(), 'application_submit_retried', 'application', applicationId, app.Company + ' (was ' + app.Status + ')');
  } finally {
    lock.releaseLock();
  }
  return { retried: true };
}

/** A sent-back application nobody will run again: moves it out of Sent back. Still counts as applied, like any other closed one. */
function dashDropApplication(key, applicationId) {
  requireDashAccess_(key, 'work');
  var app = findRow_('Applications', 'ApplicationID', applicationId, ['Status', 'Company']);
  if (!app) throw new Error('Application not found');
  if (app.Status !== 'Rejected') return { already: true, status: app.Status };
  updateRow_('Applications', app._row, { Status: 'Dropped' });
  logActivity_(dashActor_(), 'application_dropped', 'application', applicationId, app.Company);
  return { dropped: true };
}

/**
 * "Allow again": a dropped application, or one recorded as submitted that never reached the
 * employer, stops counting as applied. Nothing is queued: the job goes back to Find jobs as
 * Found, and a person presses Apply there.
 */
function dashAllowAgain(key, applicationId) {
  requireDashAccess_(key, 'work');
  var app = findRow_('Applications', 'ApplicationID', applicationId, ['Status', 'Company', 'CandidateID', 'JobURL']);
  if (!app) throw new Error('Application not found');
  if (app.Status !== 'Dropped' && app.Status !== 'Submitted') return { already: true, status: app.Status };
  updateRow_('Applications', app._row, { Status: 'Reset' });
  // A follow-up for an application that never arrived has nothing to chase
  readRows_('FollowUps', ['ApplicationID', 'Status']).forEach(function (f) {
    if (f.ApplicationID === applicationId && f.Status === 'Pending') updateRow_('FollowUps', f._row, { Status: 'Done' });
  });
  var link = app.JobURL ? normaliseJobKey_(app.JobURL) : '', listed = 0;
  readRows_('Prospects', ['CandidateID', 'JobURL', 'ApplyURL', 'Status']).forEach(function (p) {
    if (!link || p.CandidateID !== app.CandidateID || p.Status === 'Queued') return;
    if (![p.JobURL, p.ApplyURL].some(function (u) { return u && normaliseJobKey_(u) === link; })) return;
    updateRow_('Prospects', p._row, { Status: 'Found', Notes: 'Allowed again after application ' + applicationId });
    listed++;
  });
  logActivity_(dashActor_(), 'application_allowed_again', 'application', applicationId, app.Company + ' (was ' + app.Status + ')');
  return { allowed: true, listed: listed };
}

/**
 * A person checked the employer's site and the application did go through -
 * for ones stuck at "Approved - ..." or flagged "Submit Unconfirmed". Recorded
 * like any other submission, follow-up included.
 */
function dashMarkApplicationSubmitted(key, applicationId) {
  requireDashAccess_(key, 'work');
  var app = findRow_('Applications', 'ApplicationID', applicationId);
  if (!app) throw new Error('Application not found');
  if (app.Status === 'Submitted') return { already: true };
  var who = dashActor_();
  var submittedAt = new Date();
  updateRow_('Applications', app._row, { Status: 'Submitted', SubmittedAt: submittedAt });
  app.SubmittedAt = submittedAt;
  closeSubmissionReviews_(applicationId, who, 'Marked submitted by hand');
  logActivity_(who, 'application_marked_submitted', 'application', applicationId,
    app.Company + ' (was ' + app.Status + ')');
  try { createSubmissionFollowUp_(app); }
  catch (e) { logActivity_('system', 'followup_error', 'application', applicationId, e.message); }
  return { submitted: true };
}

/** What a follow-up can record. Interview / Offer / Rejected are also saved on the application, each with its own date. */
var FOLLOWUP_OUTCOMES_ = ['Interview', 'Offer', 'Rejected', 'No reply', 'Done', 'Not needed'];

/**
 * Records what actually happened, instead of a bare "done". An interview is
 * a step, not an ending: the follow-up stays open and falls due again, so the
 * offer or rejection can be added. Every other result closes it. Each stage
 * keeps its own date on the application, so a later one never erases an
 * earlier one; Outcome is just the latest. A follow-up closed by an interview
 * before this worked can still take its next result.
 */
function dashResolveFollowUp(key, followUpId, outcome, note) {
  requireDashAccess_(key, 'work');
  if (FOLLOWUP_OUTCOMES_.indexOf(outcome) === -1) throw new Error('Unknown follow-up outcome: ' + outcome);
  ensureColumns_('FollowUps', ['Outcome', 'ClosedAt']);
  ensureColumns_('Applications', ['OfferDate', 'RejectedDate']);
  var f = findRow_('FollowUps', 'FollowUpID', followUpId);
  if (!f) throw new Error('Follow-up not found');
  // Someone else has just finished it: the page may be a few seconds old
  if (f.Status !== 'Pending' && f.Outcome !== 'Interview') return { already: true, outcome: f.Outcome || f.Status };
  var who = dashActor_();
  var line = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd') + ' ' + outcome + (note ? ': ' + note : '');
  var notes = (f.Notes ? f.Notes + '\n' : '') + line;
  if (outcome === 'Interview') {
    var days = parseInt(getConfig_('FOLLOWUP_DAYS_AFTER_SUBMIT') || '7', 10);
    updateRow_('FollowUps', f._row, { Status: 'Pending', Outcome: outcome, ClosedAt: '', Notes: notes,
      DueDate: new Date(Date.now() + days * 24 * 60 * 60 * 1000) });
  } else {
    updateRow_('FollowUps', f._row, { Status: 'Done', Outcome: outcome, ClosedAt: new Date(), Notes: notes });
  }
  if (f.ApplicationID && /^(Interview|Offer|Rejected)$/.test(outcome)) {
    var app = findRow_('Applications', 'ApplicationID', f.ApplicationID);
    if (app) {
      var patch = { Outcome: outcome };
      if (outcome === 'Interview' && !app.InterviewDate) patch.InterviewDate = new Date();
      if (outcome === 'Offer' && !app.OfferDate) patch.OfferDate = new Date();
      if (outcome === 'Rejected' && !app.RejectedDate) patch.RejectedDate = new Date();
      updateRow_('Applications', app._row, patch);
    }
  }
  logActivity_(who, 'followup_' + outcome.toLowerCase().replace(/\s+/g, '_'), 'followup', followUpId, note || '');
  return { closed: outcome !== 'Interview' };
}

/** "No reply yet": pushes the follow-up `days` days on from today (or from its due date, if that's later). */
function dashSnoozeFollowUp(key, followUpId, days) {
  requireDashAccess_(key, 'work');
  var n = parseInt(days, 10);
  if (!(n > 0 && n <= 60)) throw new Error('Snooze must be between 1 and 60 days');
  var f = findRow_('FollowUps', 'FollowUpID', followUpId);
  if (!f) throw new Error('Follow-up not found');
  var from = Math.max(Date.now(), toEpochMs_(f.DueDate));
  var due = new Date(from + n * 24 * 60 * 60 * 1000);
  updateRow_('FollowUps', f._row, {
    DueDate: due,
    Notes: (f.Notes ? f.Notes + '\n' : '') + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd') +
      ' No reply yet - checking again in ' + n + ' days'
  });
  logActivity_(dashActor_(), 'followup_snoozed', 'followup', followUpId, n + ' days');
  return { due: sheetDateIso_(due) };
}

/*
 * Heartbeats: every open extension asks for approved applications to submit
 * every two minutes ('extension'), and one with Auto-run switched on asks for
 * queued jobs ('autorun'). The dashboard shows how long ago each was last
 * seen, so work that is waiting because no Chrome is running says so.
 */
var AGENT_SEEN_PREFIX_ = 'AGENT_SEEN_';

function noteAgentSeen_(agent) {
  var props = PropertiesService.getScriptProperties();
  // Anyone's Chrome, and this person's own (the console tells each person whether theirs is running)
  [AGENT_SEEN_PREFIX_ + agent].concat(callerId_() ? [AGENT_SEEN_PREFIX_ + agent + '|' + callerId_()] : []).forEach(function (k) {
    var last = Number(props.getProperty(k) || 0);
    if (Date.now() - last > 60000) props.setProperty(k, String(Date.now())); // spares the property quota
  });
}

/** { userId: { extension: ms, autorun: ms } } from the per-person heartbeats. */
function agentsByUser_(props) {
  var all = props.getProperties(), out = {};
  Object.keys(all).forEach(function (k) {
    var m = k.match(/^AGENT_SEEN_(extension|autorun|ext)\|(.+)$/);
    if (!m) return;
    out[m[2]] = out[m[2]] || { extension: 0, autorun: 0, ext: '' };
    out[m[2]][m[1]] = m[1] === 'ext' ? all[k] : Number(all[k]) || 0;
  });
  return out;
}
 
/* ------------------------------- helpers -------------------------------- */

/**
 * Whether an Applications row still stands for a real application, for the
 * duplicate check and the target count. Failed ones can be tried again, and
 * Retried ones have been re-queued as a fresh prospect (dashRetryApplication).
 */
function countsAsApplication_(status) {
  // 'Error' is the older spelling of Failed (the console shows both as Failed): never sent either
  return status !== 'Failed' && status !== 'Error' && status !== 'Retried' && status !== 'Reset';
}

/** A sheet date cell as yyyy-MM-dd in the script's time zone, or '' if blank/unreadable. */
function sheetDateIso_(v) {
  var ms = toEpochMs_(v);
  return ms ? Utilities.formatDate(new Date(ms), Session.getScriptTimeZone(), 'yyyy-MM-dd') : '';
}
 
// Query parts that say how someone arrived, not which job it is
var TRACKING_PARAM_ = /^(utm_.*|mc_.*|_ga|gclid|fbclid|msclkid|ref|refid|referrer|source|src|gh_src|lever-.*|trk|trackingid|tk|vjs|from|campaign|cmp|ccuid|sid|sessionid|jsessionid|lang|locale|share|shared)$/;

/** Many sites keep the job's ID in the query (?jk=, ?gh_jid=), so only tracking parts are dropped. */
function normaliseJobKey_(url, company, title) {
  if (url) {
    var parts = String(url).toLowerCase().replace(/^https?:\/\//, '').replace(/#.*$/, '').split('?');
    var query = (parts[1] || '').split('&').filter(function (p) {
      return p && !TRACKING_PARAM_.test(p.split('=')[0]);
    }).sort().join('&');
    return parts[0].replace(/\/$/, '') + (query ? '?' + query : '');
  }
  return (String(company) + '::' + String(title)).toLowerCase().trim();
}
 
/** Extracts just the hostname from a URL, or passes a bare domain through unchanged. */
function normaliseDomain_(urlOrDomain) {
  var s = String(urlOrDomain || '');
  var m = s.match(/^https?:\/\/([^\/]+)/i);
  var host = (m ? m[1] : s).toLowerCase().replace(/^www\./, '');
  // One Trac account works for every employer's Trac site (apps.trac.jobs, ...): Trac.gs
  if (isTracDomain_(host)) return TRAC_DOMAIN_;
  // www.lemon.io and lemon.io are the same account
  return host;
}
 
function notifyReviewers_(subject, body) {
  var emails = getConfig_('REPORT_EMAILS');
  if (!emails) return;
  sendMailToList_(emails, '[Jobverse] ' + subject, body);
}
 





































/**
 * "Dismiss" on Documents to check: CV / cover letter / statement checks for jobs nobody is applying to any
 * more leave the list without being approved. Never a final application (those are approved or sent back).
 */
function dashDismissReviews(key, taskIds) {
  requireDashAccess_(key, 'work');
  var want = {};
  (taskIds || []).forEach(function (id) { want[String(id)] = true; });
  var rows = readRows_('ReviewQueue', ['TaskID', 'Type', 'Status']).filter(function (t) {
    return want[t.TaskID] && t.Status === 'Awaiting Human' && t.Type !== 'Submission';
  });
  var nums = rows.map(function (t) { return t._row; });
  setColumnForRows_('ReviewQueue', 'Status', nums, 'Decided');
  setColumnForRows_('ReviewQueue', 'Decision', nums, 'dismissed');
  setColumnForRows_('ReviewQueue', 'Reviewer', nums, dashActor_());
  setColumnForRows_('ReviewQueue', 'DecidedAt', nums, new Date());
  if (rows.length) logActivity_(dashActor_(), 'documents_dismissed', 'review', '-', rows.length + ' document check(s) dismissed');
  return { dismissed: rows.length };
}

/** Fields the console shows and edits on a candidate (Candidates > Details). Passwords are never among them. */
var CANDIDATE_EDITABLE_ = ['FullName', 'ApplicationEmail', 'Phone', 'Address', 'Location', 'PreferredRoles', 'PreferredLocations',
  'LinkedIn', 'MinSalary', 'NoticePeriod', 'RightToWork',
  // The candidate's own NHS answers (NHSJobs.gs NHS_ANSWER_FIELDS_)
  'NHSUnspentConvictions', 'NHSFitnessToPractice', 'NHSDisabilityGIS', 'NHSEthnicity', 'NHSReligion',
  'NHSSexualOrientation', 'NHSSocioEconomicBackground', 'NHSImmigrationStatus'];

function dashCandidateDetails(key, candidateId) {
  requireDashAccess_(key);
  var c = findRow_('Candidates', 'CandidateID', candidateId, CANDIDATE_EDITABLE_);
  if (!c) throw new Error('Candidate not found');
  var out = {};
  CANDIDATE_EDITABLE_.forEach(function (k) { out[k] = String(c[k] == null ? '' : c[k]); });
  return out;
}

/** Saves edited candidate details; only the fields above, and each change is logged with who made it. */
function dashSaveCandidateDetails(key, candidateId, fields) {
  requireDashAccess_(key, 'work');
  ensureColumns_('Candidates', ['NHSImmigrationStatus']);
  var c = findRow_('Candidates', 'CandidateID', candidateId, CANDIDATE_EDITABLE_.concat(['NHSSearch']));
  if (!c) throw new Error('Candidate not found');
  var patch = {}, changes = [];
  Object.keys(fields || {}).forEach(function (k) {
    if (CANDIDATE_EDITABLE_.indexOf(k) < 0) return;
    var v = String(fields[k] == null ? '' : fields[k]).trim().slice(0, 2000);
    if (v === String(c[k] == null ? '' : c[k])) return;
    if (k === 'ApplicationEmail' && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new Error('That application email does not look right');
    patch[k] = v;
    changes.push(k);
  });
  if (!changes.length) return { saved: 0 };
  // The form fills both location fields from one answer: changing one moves the other while they still match
  [['Location', 'PreferredLocations'], ['PreferredLocations', 'Location']].forEach(function (pair) {
    if (patch[pair[0]] !== undefined && patch[pair[1]] === undefined && String(c[pair[1]] || '') === String(c[pair[0]] || '')) {
      patch[pair[1]] = patch[pair[0]];
    }
  });
  // The search reads Location first: a change to the preferred places alone would otherwise change nothing
  if (patch.PreferredLocations !== undefined && patch.Location === undefined) patch.Location = patch.PreferredLocations;
  var moved = patch.Location !== undefined || patch.PreferredLocations !== undefined;
  // A saved NHS search keeps its own places, which would go on searching the old ones
  if (moved && c.NHSSearch) {
    try {
      var search = JSON.parse(c.NHSSearch);
      search.locations = [];
      patch.NHSSearch = JSON.stringify(search);
    } catch (ignored) {}
  }
  updateRow_('Candidates', c._row, patch);
  logActivity_(dashActor_(), 'candidate_details_updated', 'candidate', candidateId, changes.join(', '));
  // Jobs already listed that are now in the wrong country come off the list straight away
  return { saved: changes.length, moved: moved, cleared: moved ? dropOffLocationProspects_(candidateId) : 0 };
}

/* ------------------------------- a new CV ------------------------------- */

var CV_TYPES_ = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain'
};

/**
 * A client's updated CV, uploaded from Candidates > Details. It replaces the one from the intake
 * form: the profile is rebuilt from it, documents written from the old one are not reused, and
 * applications waiting for approval get a new CV and cover letter (which the tab holding each
 * filled form then swaps in). file: { name, base64 }.
 */
function dashReplaceCV(key, candidateId, file) {
  requireDashAccess_(key, 'work');
  var cand = findRow_('Candidates', 'CandidateID', candidateId, ['CandidateID', 'FullName', 'DriveFolderID']);
  if (!cand) throw new Error('Candidate not found');
  var name = String((file && file.name) || '').trim();
  var ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1];
  var type = CV_TYPES_[String(ext || '').toLowerCase()];
  if (!type) throw new Error('Upload the CV as a PDF, Word (.doc, .docx) or text file');
  var bytes = Utilities.base64Decode(String(file.base64 || ''));
  if (!bytes.length) throw new Error('That file is empty');
  if (bytes.length > 10 * 1024 * 1024) throw new Error('That file is over 10 MB');

  var folder;
  try { folder = DriveApp.getFolderById(cand.DriveFolderID); }
  catch (e) {
    folder = DriveApp.getFolderById(getConfig_('ROOT_FOLDER_ID')).getFoldersByName('Candidates').next()
      .createFolder(((cand.FullName || 'Unnamed') + ' ' + candidateId).trim());
    ensureColumns_('Candidates', ['DriveFolderID']);
    updateRow_('Candidates', cand._row, { DriveFolderID: folder.getId() });
  }
  var saved = folder.createFile(Utilities.newBlob(bytes, type, name));
  // Read before anything is changed: a file with no text in it must not take over from a good one
  var text = '';
  try { text = extractFileText_(saved.getId()); } catch (e) { logActivity_('system', 'cv_text_unavailable', 'candidate', candidateId, e.message); }
  if (text.trim().length < 100) {
    saved.setTrashed(true);
    throw new Error('No text could be read from that file, so the old CV is kept. Try a PDF or Word copy.');
  }

  ensureColumns_('Candidates', ['CVUpdatedAt']);
  updateRow_('Candidates', cand._row, { CVFileID: saved.getId(), CVUpdatedAt: new Date(), AIProfileJSON: '' });
  logActivity_(dashActor_(), 'cv_replaced', 'candidate', candidateId, name);
  var profiled = true;
  try { runResumeAnalyst_(candidateId); }
  catch (e) { profiled = false; logActivity_('system', 'profile_error', 'candidate', candidateId, e.message); } // rebuilt before the next CV

  var queued = queueNewCVRewrites_(candidateId, dashActor_());
  dashTouch_();
  return { profiled: profiled, rewriting: queued.rewriting, approved: queued.approved };
}

/** New CVs and letters for this candidate's applications still waiting for approval. */
function queueNewCVRewrites_(candidateId, who) {
  var apps = readRows_('Applications', ['ApplicationID', 'CandidateID', 'JobID', 'Company', 'JobTitle', 'Status'])
    .filter(function (a) { return a.CandidateID === candidateId; });
  var waiting = apps.filter(function (a) { return a.Status === 'Awaiting Review' && a.JobID; });
  var approved = apps.filter(function (a) { return /^Approved - /.test(String(a.Status)); }).length;
  if (!waiting.length) return { rewriting: 0, approved: approved };

  var queued = {}, lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureColumns_('ReviewQueue', ['RevisedAs']);
    var rows = readRows_('ReviewQueue', ['TaskID', 'Type', 'JobID', 'Status', 'Decision', 'RevisedAs']);
    var now = new Date();
    ['CV', 'CoverLetter'].forEach(function (type) {
      var tab = REVISABLE_DOCS_[type];
      var versions = readRows_(tab.sheet, [tab.idField, 'JobID', 'DocURL']);
      waiting.forEach(function (app) {
        var doc = versions.filter(function (v) { return v.JobID === app.JobID && v.DocURL; }).pop();
        if (!doc) return;
        var mine = rows.filter(function (t) { return t.Type === type && t.JobID === app.JobID; });
        setColumnForRows_('ReviewQueue', 'Status',
          mine.filter(function (t) { return t.Status === 'Awaiting Human'; }).map(function (t) { return t._row; }), 'Superseded');
        appendObject_('ReviewQueue', {
          TaskID: newId_('REV'), CreatedAt: now, Type: type, CandidateID: candidateId, JobID: app.JobID, RefID: doc[tab.idField],
          Summary: app.Company + ' - ' + app.JobTitle, Status: 'Decided', Reviewer: who, DecidedAt: now,
          Decision: 'revise', Notes: NEW_CV_NOTE_, RevisedAs: ''
        });
        queued[app.ApplicationID] = true;
      });
    });
  } finally {
    lock.releaseLock();
  }
  var n = Object.keys(queued).length;
  if (n) scheduleRevisions_();
  return { rewriting: n, approved: approved };
}

/** "nil", "N/A", "none", "-" and the like: what a profile says when it has no value. */
function isPlaceholderValue_(v) {
  return /^\s*(nil|none|null|n\/?a|-+|\.|nothing|not applicable)\s*$/i.test(String(v == null ? '' : v));
}

/**
 * A submitted application's confirmation, for anyone who can open the console: the screenshot is a
 * Drive file and an email application's record is a Gmail thread, both owned by the Jobverse account,
 * so a staff member opening the link got Google's "request access" page. This reads it as that
 * account instead. { kind: 'image', dataUrl } | { kind: 'email', to, subject, date, body, attachments } | { kind: 'link', url }.
 */
function dashConfirmation(key, applicationId) {
  requireDashAccess_(key);
  return confirmationOf_(applicationId);
}
/** doPost confirmation { applicationId } - the same, for the extension token (and tests). */
function apiConfirmation_(req) { return confirmationOf_(req.applicationId); }

function confirmationOf_(applicationId) {
  var a = findRow_('Applications', 'ApplicationID', applicationId, ['ApplicationID', 'ConfirmationScreenshotURL']);
  if (!a) throw new Error('Application not found');
  var url = String(a.ConfirmationScreenshotURL || '');
  if (!url) throw new Error('No confirmation saved for this application');
  var thread = url.match(/mail\.google\.com\/.*#[a-z]+\/([0-9a-f]{10,})/i);
  if (thread) {
    var t = Gmail.Users.Threads.get('me', thread[1], { format: 'full' });
    var m = (t.messages || [])[0] || {}, head = {};
    ((m.payload && m.payload.headers) || []).forEach(function (h) { head[h.name.toLowerCase()] = h.value; });
    var text = '', files = [];
    var walk = function (p) {
      if (!p) return;
      if (p.filename) files.push(p.filename);
      else if (p.mimeType === 'text/plain' && p.body && p.body.data && !text) {
        text = Utilities.newBlob(Utilities.base64DecodeWebSafe(p.body.data)).getDataAsString('UTF-8');
      }
      (p.parts || []).forEach(walk);
    };
    walk(m.payload);
    return { kind: 'email', to: head.to || '', from: head.from || '', subject: head.subject || '', date: head.date || '',
             body: (text || m.snippet || '').slice(0, 20000), attachments: files };
  }
  var id = extractDocId_(url);
  if (!id) return { kind: 'link', url: url };
  var blob = DriveApp.getFileById(id).getBlob();
  var type = blob.getContentType() || 'image/png';
  if (!/^image\//.test(type)) return { kind: 'link', url: url };
  return { kind: 'image', dataUrl: 'data:' + type + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
}
