/**
 * JOBVERSE - Trac.gs
 * Trac sign-ins for NHS candidates.
 *
 * Many NHS Jobs adverts send the application to the employer's Trac site
 * (apps.trac.jobs), which needs a Trac account. One Trac account works for
 * every Trac employer, so each NHS candidate has one Trac sign-in, kept as a
 * site account for the domain "trac.jobs" (PlatformAccounts row; the password
 * in Script Properties like every site account - never in the sheet).
 *
 * Trac's sign-up has a CAPTCHA and an email check, so Jobverse never makes a
 * Trac account itself: a person creates it, saves the email and password on
 * the Console's NHS jobs page, and the extension signs in with it. With none
 * saved (or one Trac rejected), a Trac application stops for a person to sign
 * in. NHS Jobs' own applications don't need it.
 */

var TRAC_DOMAIN_ = 'trac.jobs';

function isTracDomain_(domain) {
  return /(^|\.)trac\.jobs$/i.test(String(domain || ''));
}

/** The candidate's saved Trac account row (newest), or null. */
function tracAccount_(candidateId) {
  return latestAccount_(candidateId, TRAC_DOMAIN_);
}

/** Candidate ids with a Trac sign-in Jobverse can use (status Created, password saved). */
function tracReadyCandidates_() {
  var props = PropertiesService.getScriptProperties();
  var newest = {};
  readRows_('PlatformAccounts', ['AccountID', 'CandidateID', 'ATSDomain', 'Status', 'CreatedAt']).forEach(function (a) {
    if (a.ATSDomain !== TRAC_DOMAIN_ || a.Status === 'Failed') return;
    var cur = newest[a.CandidateID];
    if (!cur || new Date(a.CreatedAt) >= new Date(cur.CreatedAt)) newest[a.CandidateID] = a;
  });
  var ready = {};
  Object.keys(newest).forEach(function (id) {
    var a = newest[id];
    if (a.Status === 'Created' && props.getProperty(ACCOUNT_PW_PREFIX_ + a.AccountID)) ready[id] = true;
  });
  return ready;
}

/**
 * Saves (or replaces) a candidate's Trac email and password from the NHS jobs page. Admins only:
 * it stores a password. The account is marked Created - the extension signs in with it next time.
 */
function dashSetTracAccount(key, candidateId, email, password) {
  requireDashAccess_(key, 'admin');
  email = String(email || '').trim();
  password = String(password || '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter the email the Trac account signs in with');
  if (password.length < 6) throw new Error('Enter the Trac password (at least 6 characters)');
  if (!findRow_('Candidates', 'CandidateID', candidateId)) throw new Error('Candidate not found');
  ensureColumns_('PlatformAccounts', ['Email', 'LoginURL']);
  var who = dashActor_();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var acct = tracAccount_(candidateId);
    var id;
    if (acct) {
      id = acct.AccountID;
      updateRow_('PlatformAccounts', acct._row, { Email: email, Status: 'Created', UpdatedAt: new Date(),
        Notes: 'Trac sign-in saved by ' + who });
    } else {
      id = newId_('ACC');
      appendObject_('PlatformAccounts', {
        AccountID: id, CreatedAt: new Date(), CandidateID: candidateId, ATSDomain: TRAC_DOMAIN_, Email: email,
        LoginURL: 'https://apps.trac.jobs/', Status: 'Created', Notes: 'Trac sign-in saved by ' + who, UpdatedAt: new Date()
      });
    }
    PropertiesService.getScriptProperties().setProperty(ACCOUNT_PW_PREFIX_ + id, password);
    logActivity_(who, 'trac_account_saved', 'candidate', candidateId, TRAC_DOMAIN_);
    return { saved: true, accountId: id };
  } finally {
    lock.releaseLock();
  }
}
