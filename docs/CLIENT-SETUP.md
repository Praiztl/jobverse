# Setting up Jobverse in a client's own Google account

This guide sets up a fresh copy of Jobverse in the client's own Google account. You end up with:

- their own spreadsheet
- their own Drive folder
- their own Gmail sending applications and reading sign-up emails
- their own API keys

None of the existing candidate data goes across. What Jobverse has learned about job sites can be copied over with no candidate data in it (step 6).

It takes about an hour, most of it signing in and pasting settings.

---

## Before you start: what the client needs

| What | Why | Where |
|---|---|---|
| A Google account just for Jobverse (Google Workspace is best) | It owns the spreadsheet, the Drive folder and the backend. Its Gmail sends email applications and reads the verification emails job sites send. | Their Google Workspace admin, or a new Gmail account |
| An Anthropic API key | Writes CVs and cover letters, reads job ads, answers form questions. Usage is billed to this key. | console.anthropic.com |
| Job search keys (optional) | Each one adds a job source. A source with no key is skipped. | Reed: reed.co.uk/developers · Adzuna: developer.adzuna.com · JSearch: rapidapi.com |
| Google Chrome on each staff computer | The Jobverse extension runs there | |

Do every step below **signed in as the client's Jobverse Google account**. In Chrome, use a separate profile for it so nothing gets mixed with your own account.

---

## 1. Create the spreadsheet and the script

1. Go to sheets.google.com and create a blank spreadsheet. Name it **Jobverse**.
2. In that spreadsheet, open **Extensions → Apps Script**. Name the project **Jobverse**.
3. Copy the script's ID from **Project settings** (the gear icon): **Script ID**.

## 2. Copy the Jobverse code in

On the computer that has the Jobverse code, with `clasp` installed:

```powershell
cd jobverse\appscript
clasp logout
clasp login
```

Sign in as the **client's** Jobverse account when the browser opens.

Then point a copy of the code at their script. Don't change the main folder, which still points at your own install.

```powershell
Copy-Item -Recurse . ..\appscript-client
cd ..\appscript-client
```

Open `.clasp.json` in that copy, replace `scriptId` with the client's Script ID from step 1, then:

```powershell
clasp push -f
```

The client's Apps Script editor should now show every Jobverse file (`Api.gs`, `Setup.gs`, `Dashboard.html`…).

When you're done, run `clasp logout` and `clasp login` again as your own account before working on your own install.

> No clasp? You can copy each file by hand: create a file with the same name in the editor and paste its contents in. Copy `appsscript.json` too. To see it, tick **Project settings → Show "appsscript.json" manifest file in editor**.

## 3. Build the empty install

1. In the Apps Script editor, open **Setup.gs**, pick **setupJobverse** in the function menu at the top, and press **Run**.
2. Google asks for permissions: Sheets, Drive, Docs, Forms, sending email and reading email. Choose the Jobverse account, then **Advanced → Go to Jobverse**, then **Allow**. These are needed for:
   - writing CVs and cover letters (Docs, Drive)
   - sending email applications (Gmail send)
   - reading sign-up verification emails (Gmail read)

   Nothing is sent anywhere else.
3. When it finishes, the spreadsheet has every tab, and setup has made these:
   - **Config tab** with default settings, plus a new extension token (`API_TOKEN`) and console key (`DASHBOARD_KEY`)
   - **Drive folder** "Jobverse Platform" with its subfolders
   - **ToneProfiles tab** with the writing styles
   - **Daily jobs:** search for jobs at 6am, the daily report and follow-up reminders at 7am, and redo sent-back documents every 10 minutes

## 4. Add the keys

1. **Anthropic key**: **Project settings → Script properties → Add script property**. Name it `ANTHROPIC_API_KEY` and paste the key as the value. It goes here, not in the sheet, so staff who can see the sheet can't see it.
2. In the spreadsheet's **Config** tab, fill in the Value column:

   | Key | What to put |
   |---|---|
   | `REED_API_KEY`, `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `RAPIDAPI_KEY` | Their job search keys, if they have them |
   | `PROSPECT_SOURCES` | Which job sources to search, e.g. `reed,adzuna,jsearch,nhs` |
   | `ADZUNA_COUNTRY` | e.g. `gb` |
   | `DASHBOARD_EMAILS` | Their staff Google accounts that open the console as Admin (Workspace accounts only) |
   | `REPORT_EMAILS` | Who gets the daily report |

   Every other row has a working default and a note explaining it.

## 5. The candidate intake form

1. In the editor, run **createJobverseForm**. It creates the Google Form candidates fill in and saves its ID in Config → `FORM_ID`.
2. Run **installFormTrigger**, so new form answers become candidates automatically.
3. For NHS candidates, also run **addNHSQuestionsToIntakeForm**. It adds the NHS questions (right to work, immigration status…) to the same form. The console's **NHS jobs** page can do this too.

Send candidates the form's link: in the Form, **Send → link**.

## 6. Bring over what Jobverse has learned (optional, recommended)

This copies, with **no candidate data**:
- **Site recipes:** for each job site, the buttons that lead to the application form and move it on a step. Any button wording containing an email address, a long number or a candidate's name is left out.
- **Tone profiles:** the writing styles, as edited on your install.
- **Tuning settings:** thresholds, job sources, CV look, safety limits and so on.

Keys, tokens, IDs, links and email lists are never copied. Each install keeps its own.

**On your own install** (signed in as your account):
1. In the Apps Script editor, open **Handover.gs**, pick **exportLearnedKnowledge**, and press **Run**.
2. The log (**Execution log** at the bottom) shows a link to a new sheet, *Jobverse learned knowledge (date)*. Open it to see exactly what will go across.
3. Share that sheet with the client's Jobverse account as **Viewer**.

**On the client's install** (signed in as their account):
1. In the **Config** tab, add a row: Key `LEARNED_KNOWLEDGE_URL`, Value = the link to that sheet.
2. In the editor, open **Handover.gs**, pick **importLearnedKnowledge**, and press **Run**.
3. The log lists what was added. It only adds and updates, never deletes, and running it twice is harmless.

## 7. Publish the backend

1. In the Apps Script editor: **Deploy → New deployment**. Pick type **Web app**.
2. Description: `Jobverse`. **Execute as: Me** (the Jobverse account). **Who has access: Anyone**.
   The extension and the console both carry a secret key, so "Anyone" only means Google doesn't ask for a sign-in. Without the key nothing is shown or changed.
3. Press **Deploy** and copy the **Web app URL** (ends in `/exec`).
4. In the Config tab, set `CONSOLE_URL` to that URL.

When you update the code later, use **Deploy → Manage deployments → edit (pencil) → Version: New version** on the same deployment. Never create a new deployment, or the URL changes and every staff computer has to be reconnected.

## 8. Open the console

Open `<Web app URL>?key=<DASHBOARD_KEY from Config>`. This is the **owner's link**: it has full Admin rights, so keep it private.

For each member of staff, open the console's **Team & access** page and add them. Each person gets their own sign-in link, and you can remove them there later. Don't hand out the owner's link.

## 9. Install the extension on each staff computer

1. Get the Jobverse extension folder (`jobverse-extension`) onto the computer.
2. In Chrome, go to `chrome://extensions`, turn on **Developer mode** (top right), press **Load unpacked**, and pick the folder.
3. Click the Jobverse icon and open its settings. Either:
   - paste the person's **sign-in link** from the Team & access page into the first box, or
   - fill in **Backend URL** (the Web app URL) and **API token** (`API_TOKEN` from Config).
4. Pin the extension to the toolbar.

To update the extension later, open the Jobverse popup and press **Update Jobverse to v…** (it shows when a newer version has been published; **Updates** under Connection settings opens the same page). The first time on each computer, pick the folder Jobverse was loaded from (`chrome://extensions` → Jobverse → **Details** → **Loaded from**). Keep that folder where it is, and leave Developer mode on.

A computer still on 1.3.42 or earlier has no button yet: replace the folder's contents by hand once, then press the reload arrow on its card in `chrome://extensions`. The same applies if an update ever leaves the extension unable to start.

### Publishing an extension update

The button installs whatever the backend was last given. After changing the extension, raise `version` in its `manifest.json`, then run this from the backend repo before `clasp push`:

```
node tools/pack-extension.js
clasp push        (from appscript/)
```

and deploy a new version (step 7). The script expects `jobverse-extension` next to the backend repo, or takes its path as an argument. A file added to the extension outside `content/` must be added to the list in the script. Anyone who can edit the Apps Script project can change what staff computers run, so keep that access tight.

## 10. For each candidate

As each candidate is added (through the form, or in the console):

1. **An application inbox.** Each candidate needs an email address used only for applications (`ApplicationEmail`). Job sites send their verification emails there.
2. **Forward it to the Jobverse Gmail.** In that inbox's settings, forward all mail to the client's Jobverse Gmail address. Jobverse reads the verification codes and links from there.
3. **Let the Jobverse Gmail send as it** (needed for email applications). In the Jobverse Gmail: **Settings → See all settings → Accounts → Send mail as → Add another email address**. Add the candidate's application address. Gmail emails a code to that address (which forwards it to the Jobverse Gmail), and you enter it.
   Until this is done, approving an email application in the console shows these instructions instead of sending. Jobverse never sends from the wrong address.

## 11. Check it works

1. Open the console with the owner's link. The Overview page should load with zero candidates.
2. Fill in the intake form once with a test candidate (your own details). They should appear in the console within a minute.
3. In the console, find jobs for them (or wait for the 6am search). Jobs appear on the **Find jobs** page.
4. On a staff computer, open the extension and run one job. It should fill the form and stop at **review**. Nothing is submitted until someone approves it in the console.
5. Delete the test candidate when you're done.

---

## Who keeps it up to date

Every Jobverse update has to be pushed to the client's script, then deployed as a new version (step 7). Pick one:

- **The client gives the Jobverse developer access.** Add the developer's Google account as an **Editor** of the Apps Script project. Updates go to both installs the same day.
- **The client updates it on a schedule.** Run `node tools/pack-extension.js` against the new extension code, repeat step 2's `clasp push -f`, then step 7's *New version*.

Extension updates then reach staff through the **Update** button (step 9).

## If something goes wrong

| Problem | Fix |
|---|---|
| The extension says it can't reach the backend | Check the Backend URL ends in `/exec` and the API token matches Config → `API_TOKEN`. |
| "Unknown action" in the extension | The backend is older than the extension. Deploy a new version (step 7). |
| No AI answers, or "ANTHROPIC_API_KEY missing" | Step 4.1: the key is in Script properties, not the Config tab. |
| No jobs found | Config → `PROSPECT_SOURCES` lists a source whose key is blank, or the candidate has no target roles. |
| Email application approved but not sent | The candidate's application address isn't set up in "Send mail as" yet (step 10.3). The console says exactly what's missing. |
| Verification emails not picked up | The application inbox isn't forwarding to the Jobverse Gmail (step 10.2), or Config → `ACCOUNT_EMAIL_LOOKUP` is `off`. |
| Console link stopped working | Someone changed `DASHBOARD_KEY` in Config. That cancels every old owner link on purpose. |
