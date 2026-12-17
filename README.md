# HWH Media Tracker

Upload a media plan and spec sheets. Claude reads them, merges duplicate units into the fewest builds, and gives the team one place to tick off **HWH review**, **Brand review**, **Brand approved** and **Delivered**.

It's a website anyone at HWH can use: they sign in with their HWH Google account. No Claude membership is needed. The code lives here in GitHub, and every change to `main` publishes itself to Firebase (Google's app hosting).

## How to use it

1. **Sign in** with your HWH Google account. Other accounts are turned away.
2. **New campaign.** On the Campaigns screen, choose **+ New campaign** and name it.
3. **Upload.** Add the media plan and spec sheets: PDF, Excel, CSV, Word (.docx) or screenshots. **For a Google Sheet, paste its link** and choose **Add sheet**. The tracker reads every visible tab and keeps the link, so each new read picks up the sheet's latest version, with no re-uploading when the plan changes. The first time, Google asks you to let the tracker *view* your spreadsheets (read-only). You need at least view access to the sheet.
4. **Read.** Choose **Read documents**. Reading usually takes one to three minutes.
5. **Review.** Check the proposed builds before anything is saved. Merged groups show which placements were combined and which weight limit won. Set a placement to **Separate build** if it needs its own version, or fix a dimension, length or weight in place.
6. **Save**, then track. Tick the four checkboxes as work moves along; hover a ticked box to see who ticked it and when. Click ratio, weight, format, guidelines or CTA on the Tracker to correct them. A pink dot marks edited values.
7. **Share the results.**
   - **Google Sheet** (top right) creates the campaign's sheet in your Google Drive with three tabs: Builds, Full Media Plan and Sources. Anyone at HWH with the link can edit it. Click it again any time to refresh the same sheet with the latest progress. The first time, Google asks you to let the tracker create files. It can only touch files it made, never the rest of your Drive.
   - **Download Excel** (menu, or the Full media plan screen) saves the same three tabs as an .xlsx file.

## How it works

- **Reading.** The browser pulls the text out of each document: PDFs page by page, spreadsheets and linked Google Sheets tab by tab (hidden tabs are skipped) and Word files with their tables intact. Linked Google Sheets are fetched fresh on every read; if Google can't be reached, the last saved copy is used and the review screen says so.
- **Links to spec pages.** Links in the documents are followed too: addresses typed out in the text and links hidden behind text in Excel, Google Sheets, Word and PDFs. The server opens up to 15 public spec pages (web pages or PDFs) per read and Claude reads them as spec sheets. The review screen lists which pages were read and which couldn't be opened. Pages behind a login, or that block automated visits, can't be read: download those specs and upload them. Only public web addresses are opened; private or internal addresses are refused. Scanned PDF pages and screenshots become images. A small server function then sends all of it to Claude with the instructions in `functions/instructions.js`. Every upload re-reads *all* the campaign's current documents together, which is how a spec PDF gets matched to the plan rows it describes. Remove an old document when a new one replaces it.
- **Spec sheets without a media plan.** If you upload only spec sheets, the tracker assumes one deliverable per size the specs mention (for video, per size and length), and the summary says so.
- **Plans with several campaigns.** A full-year plan that covers several campaigns (a Campaign column, or a section per campaign) is split on the review screen: a box lists each campaign found with a tracker name (plan name – campaign), and each section is reviewed on its own. Untick a campaign to leave it out; give two the same name to combine them. On Save each becomes its own campaign (or updates the live campaign with that name), with a copy of the documents. The original campaign keeps the documents and links to each one, so uploading an updated plan there updates them all. Re-reading inside one of them keeps only its own placements. Spec sheets apply to every campaign.
- **Due dates.** When the plan gives a date needed or due date, the Tracker shows it in the **Due** column (editable; red once it's past and not delivered). A merged build takes the earliest date.
- **Merge rule.** Placements become one build when dimensions, media type, video length and file type (image / HTML5 / video) all match. The smallest weight limit wins, guidelines are combined, and CTA is Yes if any placement needs one. Copy limits never split a build. The rule lives in `public/merge.js`.
- **Progress survives new plans.** A build is identified by its merge key, so re-uploading a revised plan keeps every checkbox, note and tracker edit for builds that still exist. Builds that drop off the plan stay under **No longer on the plan** if anyone ticked a box or wrote a note. Otherwise they're removed.
- **Live for everyone.** Campaigns, checkboxes and notes are saved in Firebase. When one person ticks a box, everyone else sees it straight away.
- **Archive.** Archiving moves a finished campaign to the collapsed Archived list and makes it read-only. Nothing is deleted, and anyone can restore it.
- **Links.** Each campaign has its own link (**menu → Copy link to this campaign**).

## Setup (once, about an hour)

Do this signed in with an HWH Google Workspace account that should own the app, ideally a shared admin account. You'll need a **Claude API key** from <https://console.anthropic.com> (API keys).

### A. Firebase project — <https://console.firebase.google.com>

1. **Add project**, e.g. `hwh-media-tracker`. Google Analytics isn't needed.
2. **Upgrade to the Blaze plan** (pay as you go). The server function that calls Claude needs it. Set a budget alert while you're there.
3. **Build → Authentication → Get started → Sign-in method → Google → Enable.**
4. **Build → Firestore Database → Create database.** Choose production mode and a US location.
5. **Project settings → General → Your apps → Web (`</>`).** Register an app called `HWH Media Tracker`. Copy the `firebaseConfig` block it shows. You'll paste it in step 10.

### B. Same project in Google Cloud — <https://console.cloud.google.com>

6. **APIs & Services → Library.** Enable **Google Sheets API** and **Google Drive API**. These are for reading linked Google Sheets and for the Google Sheet export.
7. **APIs & Services → OAuth consent screen.** Choose user type **Internal**, so only HWH accounts can sign in, and name the app `HWH Media Tracker`.
8. **Security → Secret Manager → Create secret.** Name it exactly `ANTHROPIC_API_KEY` and paste the Claude API key as its value.
9. **IAM & Admin → Service Accounts → Create service account**, e.g. `github-deploy`. Give it these roles:
   - Firebase Admin
   - Cloud Functions Admin
   - Service Account User
   - Secret Manager Admin
   - Cloud Build Editor
   - Artifact Registry Administrator

   Then open the account → **Keys → Add key → JSON** and download the file. If your Workspace admin policy blocks key creation, ask the admin to allow it for this project.

### C. GitHub — this repository

10. **Settings → Secrets and variables → Actions.**
    - **Secrets** tab → New repository secret:
      - `FIREBASE_SERVICE_ACCOUNT`: the whole contents of the JSON key file from step 9.
    - **Variables** tab → New repository variable:
      - `HWH_DOMAIN`: the HWH email domain, meaning the part after `@` in a work email address, with no `@`.
      - `FIREBASE_PROJECT_ID`: the project ID from step 1, e.g. `hwh-media-tracker`.
      - `FIREBASE_WEB_CONFIG`: the `firebaseConfig` block from step 5, pasted as-is.
11. **Actions → Deploy to Firebase → Run workflow.** When it turns green, the tracker is live at `https://<project-id>.web.app`. Share that link with the team.
12. *(Optional)* For a friendlier address like `tracker.yourdomain.com`: Firebase → **Hosting → Add custom domain**, then add the same domain under **Authentication → Settings → Authorized domains**.

After setup, every change merged into `main` deploys automatically. You can follow each deploy in the **Actions** tab.

## Cost

- **Claude API:** billed to the API key's account each time someone clicks **Read documents**. The cost scales with how long the documents are, and re-uploads re-read every document. See current prices at <https://www.anthropic.com/pricing> and set a monthly spend limit in the Claude Console. It uses Claude Sonnet (`claude-sonnet-5-5`), which costs much less per read than Opus. To use the more capable (and pricier) Opus instead, change the default `CLAUDE_MODEL` in `functions/index.js` to `claude-opus-5-5`.
- **Firebase:** an agency-sized team is likely to stay within the free allowances for hosting, sign-in and storage, but check your usage in the Firebase console after the first month.

## Limits to know

- **About 600,000 characters per read**, plus up to 20 images. If a campaign's documents are longer, the app says so before sending. Remove an outdated document or split a long spec PDF.
- **Scanned pages.** Up to 12 scanned pages per PDF are read as images.
- **Very large plans.** A plan with several hundred placements may not fit in one answer. The app then asks you to read in smaller batches.
- **Old formats.** Old Word `.doc` files can't be read. Save them as `.docx` or PDF.
- **Linked pages.** Up to 15 per read, each read for up to 15 seconds and 60,000 characters. Sign-in pages and pages built in the browser may not be readable.
- **Not yet run against live Firebase, Google or Claude.** The full flow was tested in a browser with stand-ins for Firebase, Google Sheets and Claude, and the server function was tested with a stand-in for Claude. The first real deploy and first real campaign may turn up a setting to adjust.

## The code

| Path | What it does |
|---|---|
| `public/index.html` | Page layout: header, screens, upload and review dialogs |
| `public/styles.css` | HWH colors and type (Space Grotesk, pink `#e335c7`, warm grays) |
| `public/app.js` | Screens, sign-in, exports and everything the team clicks |
| `public/store.js` | Firebase: Google sign-in and the shared campaign data |
| `public/reader.js` | Sends documents to the server function |
| `public/gsheet.js` | Reads a linked Google Sheet; shared helper for Google's APIs |
| `public/extract.js` | Turns PDF, Excel, Word and images into text/images in the browser |
| `public/merge.js` | The merge rule that groups ad units into builds |
| `public/config.js` | Site settings, filled in automatically at deploy |
| `public/lib/` | Bundled libraries: Firebase (Apache-2.0), pdf.js (Apache-2.0), SheetJS (Apache-2.0), mammoth (BSD-2-Clause) |
| `functions/index.js` | Server function: checks the HWH sign-in, calls Claude with the API key |
| `functions/instructions.js` | What Claude is told about reading plans and specs |
| `functions/links.js` | Opens spec pages linked from the documents (public addresses only) |
| `firestore.rules` | Who can read and write data: verified HWH accounts only |
| `.github/workflows/deploy.yml` | Publishes to Firebase on every change to `main` |
| `tests/` | Browser tests with sample documents (`python3 tests/e2e.py`, `e2e_conflicts.py`, `e2e_links.py`). Server tests: `cd functions && npm install && npm test` |

Earlier versions ran on Google Apps Script (commit `52ef054`) and as a page hosted on Claude (commit `d39740f`). Both are still in this repo's history.
