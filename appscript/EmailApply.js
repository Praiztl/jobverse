/**
 * JOBVERSE - EmailApply.gs
 * Jobs that ask for applications by email ("send your CV to hr@...").
 *
 * The extension starts one like any queued job - a found job whose ad gives an
 * address (ApplyEmail, LinkResolver.gs), or a job page it reached that turned
 * out to ask for email - and asks here, in steps:
 *   analyse - the ad (from the extension's tab, or fetched), as for any job
 *   (the extension then has the CV and cover letter written, in parallel)
 *   draft   - registers the application and writes the email: a subject and a
 *             short note in the candidate's name, following the ad's own
 *             instructions. It waits for approval like any application, as
 *             "What will be sent", which the Console lets a person edit.
 * Approve & send in the Console sends it from the candidate's application
 * address with the CV and cover letter as PDFs, and records it as submitted.
 *
 * Sending as the candidate needs their application address set up in this
 * account's Gmail as a "Send mail as" address (Gmail settings > Accounts).
 * Without that nothing is sent from the wrong address: the Console says how to
 * set it up, or offers the email to send by hand and Mark submitted.
 */

var EMAIL_ATS_ = 'Email';
var EMAIL_OK_ = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function apiEmailApplication_(req) {
  if (!EMAIL_OK_.test(String(req.applyEmail || '').trim())) throw new Error('No email address to apply to');
  if (req.step === 'analyse') return emailAnalyse_(req);
  if (req.step === 'draft') return emailDraft_(req);
  throw new Error('Unknown email application step: ' + req.step);
}

/** The ad's own words about how to apply: the text around its email address. */
function howToApplyFrom_(text, email) {
  text = String(text || '');
  var at = text.toLowerCase().indexOf(String(email || '').toLowerCase());
  if (at < 0) {
    var m = text.search(/how to apply|method of application|to apply[,:]/i);
    return m < 0 ? '' : text.slice(m, m + 500).trim();
  }
  var from = Math.max(0, at - 350), to = Math.min(text.length, at + 200);
  var cut = text.slice(from, to);
  var start = cut.search(/(how to apply|method of application|to apply|interested|applicants|candidates|please send|send (your|a|an))/i);
  return (start > -1 && start < at - from ? cut.slice(start) : cut).replace(/\s+/g, ' ').trim();
}

var EMAIL_BLOCK_REASON_ = {
  inactive: 'This candidate is marked inactive',
  duplicate: 'Already applied to this job for this candidate',
  targetMet: 'This candidate has met their application target',
  throttled: 'Daily cap reached for this candidate',
  lowSuitability: 'Job suitability is below the minimum'
};

function emailAnalyse_(req) {
  var pre = apiPrecheckApplication_({ candidateId: req.candidateId, jobUrl: req.jobUrl, company: req.company || '', jobTitle: req.jobTitle || '' });
  if (pre.block) return { block: pre.block, reason: EMAIL_BLOCK_REASON_[pre.block] || pre.block };
  var text = String(req.jdText || '');
  if (text.length < 400 && /^https?:/i.test(req.jobUrl || '')) {
    try {
      var res = UrlFetchApp.fetch(req.jobUrl, { muteHttpExceptions: true, followRedirects: true,
        headers: { 'User-Agent': RESOLVE_UA_, 'Accept': 'text/html', 'Accept-Language': 'en-GB,en;q=0.9' } });
      if (res.getResponseCode() === 404 || res.getResponseCode() === 410) return { block: 'closed', reason: 'The job board says this job has closed' };
      if (res.getResponseCode() === 200) text = htmlText_(res.getContentText().slice(0, 600000)).slice(0, 25000);
    } catch (e) { /* the analysis works from what there is */ }
  }
  var how = String(req.howToApply || '').trim() || howToApplyFrom_(text, req.applyEmail);
  var listed = req.jobTitle ? 'JOB AS LISTED WHERE IT WAS FOUND: ' + req.jobTitle + (req.company ? ' at ' + req.company : '') + '\n\n' : '';
  var a = apiAnalyseJobPosting_({ candidateId: req.candidateId, jobUrl: req.jobUrl, jdText: (listed + text).slice(0, 25000), ats: EMAIL_ATS_ });
  var min = parseInt(getConfig_('MIN_SUITABILITY_SCORE') || '40', 10);
  if (a.suitability != null && a.suitability !== '' && Number(a.suitability) < min) {
    return { block: 'lowSuitability', reason: 'Job suitability score ' + a.suitability + '/100 is below the minimum ' + min };
  }
  return { jobId: a.jobId, company: a.company, title: a.title, suitability: a.suitability, howToApply: how };
}

/** The candidate's latest CV and cover letter for the job: { cvUrl, letterUrl }. */
function emailDocs_(jobId) {
  var cv = latestDocForJob_('CVVersions', jobId), letter = latestDocForJob_('CoverLetters', jobId);
  return { cvUrl: cv ? cv.DocURL : '', letterUrl: letter ? letter.DocURL : '' };
}

/** Subject and body for the application email, in the candidate's name. */
function writeApplicationEmail_(cand, job, howToApply, letterText) {
  var name = String(cand.FullName || '').trim();
  var title = String(job.JobTitle || '').trim(), company = String(job.Company || '').trim();
  var fallback = {
    subject: 'Application for ' + (title || 'the advertised role') + (name ? ' - ' + name : ''),
    body: 'Dear Hiring Manager,\n\nI am writing to apply for the ' + (title || 'advertised') + ' position' + (company ? ' at ' + company : '') +
      '. Please find my CV and cover letter attached.\n\nThank you for your time and consideration. I look forward to hearing from you.\n\n' +
      'Kind regards,\n' + name + (cand.Phone ? '\n' + cand.Phone : '')
  };
  try {
    var d = callClaudeJSON_(
      'You write the short email that carries a job application. The CV and cover letter are attached as PDFs, so the email is a ' +
      'brief, professional note (80-160 words), not a second cover letter. Write in the first person as the candidate. Use only facts ' +
      'from the cover letter given - never invent experience, qualifications or details. Follow the job ad\'s own instructions on how to ' +
      'apply exactly: if it says what the subject must be (for example "use the position as the subject"), the subject is exactly that. ' +
      'If the ad asks for something that is not attached (a portfolio, references, a GitHub link), mention it only with a link given in ' +
      'the candidate details; otherwise do not promise it. Plain text, no markdown, no placeholders in brackets. End with the candidate\'s ' +
      'name and phone number. Return {"subject": "...", "body": "..."}.',
      'JOB: ' + title + (company ? ' at ' + company : '') +
      '\n\nHOW THE AD SAYS TO APPLY:\n' + (howToApply || '(not stated)') +
      '\n\nCANDIDATE: ' + name + (cand.Phone ? ', phone ' + cand.Phone : '') +
      (cand.LinkedIn && !isPlaceholderValue_(cand.LinkedIn) ? ', LinkedIn ' + cand.LinkedIn : '') +
      (cand.Portfolio && !isPlaceholderValue_(cand.Portfolio) ? ', portfolio ' + cand.Portfolio : '') +
      (cand.GitHub && !isPlaceholderValue_(cand.GitHub) ? ', GitHub ' + cand.GitHub : '') +
      '\n\nCOVER LETTER (attached; the source of every fact you use):\n' + String(letterText || '').slice(0, 6000), 900);
    var subject = String((d && d.subject) || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    var body = String((d && d.body) || '').trim().slice(0, 5000);
    if (subject && body && !/\[[^\]]{2,40}\]/.test(body)) return { subject: subject, body: body };
  } catch (e) {
    logActivity_('system', 'email_draft_ai_failed', 'job', job.JobID, e.message);
  }
  return fallback;
}

function emailDraft_(req) {
  var cand = findRow_('Candidates', 'CandidateID', req.candidateId);
  if (!cand) throw new Error('Candidate not found');
  var job = findRow_('Jobs', 'JobID', req.jobId);
  if (!job) throw new Error('Job not found: ' + req.jobId);
  var start = apiStartApplication_({ candidateId: req.candidateId, jobId: req.jobId, company: job.Company || req.company || '',
    jobTitle: job.JobTitle || req.jobTitle || '', jobUrl: req.jobUrl || '', ats: EMAIL_ATS_ });
  var stop = start.duplicate ? 'duplicate' : start.inactive ? 'inactive' : start.targetMet ? 'targetMet' : start.throttled ? 'throttled' : '';
  if (stop) return { block: stop, reason: EMAIL_BLOCK_REASON_[stop] };

  var docs = emailDocs_(req.jobId);
  var letterText = '';
  try { if (docs.letterUrl) letterText = DocumentApp.openById(extractDocId_(docs.letterUrl)).getBody().getText(); } catch (e) {}
  var how = String(req.howToApply || '').trim();
  var mail = writeApplicationEmail_(cand, job, how, letterText);
  var from = String(cand.ApplicationEmail || cand.Email || '').trim();
  var draft = { to: String(req.applyEmail).trim(), from: from, subject: mail.subject, body: mail.body, howToApply: how.slice(0, 1500) };

  var rev = apiRequestReview_({
    candidateId: req.candidateId, jobId: req.jobId, applicationId: start.applicationId,
    company: job.Company || req.company || '', jobTitle: job.JobTitle || req.jobTitle || '', filledBy: 'email',
    needsPerson: 0, personReasons: [], answers: [],
    snapshot: emailSnapshot_(draft, docs)
  });
  ensureColumns_('ReviewQueue', ['EmailDraft']);
  var t = findRow_('ReviewQueue', 'TaskID', rev.taskId, ['TaskID']);
  if (t) updateRow_('ReviewQueue', t._row, { EmailDraft: JSON.stringify(draft) });
  logActivity_('extension', 'email_application_drafted', 'application', start.applicationId, (job.Company || '') + ' - to ' + draft.to);
  return { applicationId: start.applicationId, taskId: rev.taskId };
}

/** "What will be sent" for an email application. */
function emailSnapshot_(draft, docs) {
  return [
    { label: 'Sent by email to', value: draft.to },
    { label: 'From', value: draft.from },
    { label: 'Subject', value: draft.subject },
    { label: 'Email', value: draft.body },
    { label: 'Attached CV', value: docs.cvUrl || '(none - check before sending)' },
    { label: 'Attached cover letter', value: docs.letterUrl || '(none)' },
    { label: 'How the ad says to apply', value: draft.howToApply || '(not stated)' }
  ];
}

/* ------------------------------- sending ------------------------------- */

/**
 * Whether this account's Gmail can send as `address`: its own address, or a "Send mail as"
 * address Gmail has verified. { ok, problem }.
 */
function emailSendAs_(address) {
  address = String(address || '').trim().toLowerCase();
  if (!address) return { ok: false, problem: 'The candidate has no application email' };
  var cache = CacheService.getScriptCache(), hit = cache.get('sendas:list');
  var list;
  if (hit) list = JSON.parse(hit);
  else {
    try {
      list = (Gmail.Users.Settings.SendAs.list('me').sendAs || []).map(function (s) {
        return { email: String(s.sendAsEmail || '').toLowerCase(), ok: !!s.isPrimary || s.verificationStatus === 'accepted' };
      });
      cache.put('sendas:list', JSON.stringify(list), 600);
    } catch (e) {
      return { ok: false, problem: 'Could not read this account\'s Gmail send-as addresses: ' + e.message };
    }
  }
  var me = list.filter(function (s) { return s.email === address; })[0];
  if (me && me.ok) return { ok: true };
  var primary = (list.filter(function (s) { return s.ok; })[0] || {}).email || 'the Jobverse Gmail account';
  return { ok: false, problem: me ? address + ' is waiting for Gmail verification on ' + primary + ' (Gmail settings > Accounts > Send mail as)'
    : primary + ' cannot send as ' + address + ' yet. In that Gmail: Settings > Accounts > Send mail as > Add another email address, ' +
      'add ' + address + ', and confirm the code Gmail sends to it' };
}

function mimeWord_(s) { return '=?UTF-8?B?' + Utilities.base64Encode(String(s), Utilities.Charset.UTF_8) + '?='; }

/** Base64 in 76-character lines, of bytes or of text (as UTF-8). */
function base64Lines_(bytesOrText) {
  var b64 = typeof bytesOrText === 'string' ? Utilities.base64Encode(bytesOrText, Utilities.Charset.UTF_8) : Utilities.base64Encode(bytesOrText);
  return b64.replace(/(.{76})/g, '$1\r\n');
}

/** A Google Doc as a PDF attachment named for the candidate: { name, bytes }, or null. */
function docAsPdf_(docUrl, name) {
  var id = docUrl ? extractDocId_(docUrl) : '';
  if (!id) return null;
  return { name: name, bytes: DriveApp.getFileById(id).getAs(MimeType.PDF).getBytes() };
}

/** Sends the approved email from the candidate's address. Returns { id, threadId, to }. Throws if it can't. */
function sendEmailApplication_(t, app) {
  var draft = parseJsonCell_(t.EmailDraft, null);
  if (!draft || !draft.to) throw new Error('This application has no email saved to send');
  var cand = findRow_('Candidates', 'CandidateID', app.CandidateID);
  if (!cand) throw new Error('Candidate not found');
  var from = String(cand.ApplicationEmail || cand.Email || '').trim();
  var can = emailSendAs_(from);
  if (!can.ok) throw new Error('Not sent: ' + can.problem + '. Or send it yourself and press Mark submitted.');

  // The documents as they are now: a CV updated after the email was written is the one that goes
  var docs = emailDocs_(app.JobID);
  if (!docs.cvUrl) throw new Error('Not sent: there is no CV for this job to attach');
  var who = String(cand.FullName || 'Candidate').replace(/[\\\/:*?"<>|]+/g, ' ').trim();
  var files = [docAsPdf_(docs.cvUrl, who + ' - CV.pdf'), docAsPdf_(docs.letterUrl, who + ' - Cover letter.pdf')].filter(Boolean);

  var boundary = 'jv' + Utilities.getUuid().replace(/-/g, '');
  var parts = [
    'From: ' + mimeWord_(cand.FullName || from) + ' <' + from + '>',
    'To: ' + draft.to,
    'Reply-To: ' + from,
    'Subject: ' + mimeWord_(draft.subject),
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="' + boundary + '"',
    '',
    '--' + boundary,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines_(draft.body)
  ];
  files.forEach(function (f) {
    parts.push('--' + boundary,
      'Content-Type: application/pdf; name="' + mimeWord_(f.name) + '"',
      'Content-Disposition: attachment; filename="' + mimeWord_(f.name) + '"',
      'Content-Transfer-Encoding: base64', '', base64Lines_(f.bytes));
  });
  parts.push('--' + boundary + '--', '');
  var sent = Gmail.Users.Messages.send({ raw: Utilities.base64EncodeWebSafe(parts.join('\r\n'), Utilities.Charset.UTF_8) }, 'me');
  return { id: sent.id, threadId: sent.threadId, to: draft.to, attached: files.length };
}

/** Console "Approve & send" on an email application: sends it, then records it as submitted. */
function approveEmailApplication_(t, app, who, notes) {
  var sent = sendEmailApplication_(t, app);
  updateRow_('ReviewQueue', t._row, { Status: 'Decided', Decision: 'approve', Notes: notes || '', Reviewer: who, DecidedAt: new Date() });
  apiConfirmSubmission_({ applicationId: app.ApplicationID });
  var a = findRow_('Applications', 'ApplicationID', app.ApplicationID, ['ApplicationID']);
  if (a) updateRow_('Applications', a._row, { ConfirmationScreenshotURL: 'https://mail.google.com/mail/u/0/#all/' + sent.threadId });
  logActivity_(who || 'reviewer', 'email_application_sent', 'application', app.ApplicationID,
    'To ' + sent.to + ' with ' + sent.attached + ' attachment(s)');
  dashTouch_();
  return { decided: true, sent: true, to: sent.to };
}

/* ------------------------------- Console ------------------------------- */

/** The email of an email application waiting for approval: { to, from, subject, body, cvUrl, letterUrl, howToApply, canSend, problem }. */
function dashEmailDraft(key, taskId) {
  requireDashAccess_(key);
  ensureColumns_('ReviewQueue', ['EmailDraft']);
  var t = findRow_('ReviewQueue', 'TaskID', taskId, ['TaskID', 'JobID', 'CandidateID', 'Status', 'EmailDraft']);
  if (!t) throw new Error('Review item not found - it may have been decided already.');
  var draft = parseJsonCell_(t.EmailDraft, null);
  if (!draft) return { none: true };
  var docs = emailDocs_(t.JobID);
  var can = emailSendAs_(draft.from);
  return { to: draft.to, from: draft.from, subject: draft.subject, body: draft.body, howToApply: draft.howToApply || '',
    cvUrl: docs.cvUrl, letterUrl: docs.letterUrl, canSend: can.ok, problem: can.problem || '', status: t.Status };
}

/** Console: a person's edits to the email before it is approved. */
function dashSaveEmailDraft(key, taskId, subject, body, to) {
  requireDashAccess_(key, 'work');
  var t = findRow_('ReviewQueue', 'TaskID', taskId, ['TaskID', 'Status', 'EmailDraft']);
  if (!t) throw new Error('Review item not found');
  if (t.Status !== 'Awaiting Human') throw new Error('This application has already been decided.');
  var draft = parseJsonCell_(t.EmailDraft, null);
  if (!draft) throw new Error('This is not an email application');
  subject = String(subject || '').replace(/\s+/g, ' ').trim();
  body = String(body || '').trim();
  to = String(to || draft.to).trim();
  if (!subject || !body) throw new Error('The email needs a subject and a message');
  if (!EMAIL_OK_.test(to)) throw new Error('That address does not look right');
  draft.subject = subject.slice(0, 200);
  draft.body = body.slice(0, 5000);
  draft.to = to;
  updateRow_('ReviewQueue', t._row, { EmailDraft: JSON.stringify(draft) });
  logActivity_(dashActor_(), 'email_application_edited', 'review', taskId, '');
  return { saved: true };
}
