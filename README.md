# HWH Media Tracker

Upload a media plan and spec sheets. The tracker uses Claude to read them, merges duplicate units into the fewest builds, and gives the team one place to tick off HWH review, Brand review, Brand approved and Delivered.

## Setup (about 15 minutes, once)

Do this signed in with the HWH Google account that should **own** the app and its files. Use a shared or admin account if you have one, not a personal one. The app runs as this account.

1. Go to <https://script.google.com> → **New project**. Name it `HWH Media Tracker`.
2. **Project Settings** (gear icon) → tick **Show "appsscript.json" manifest file in editor**. Set the time zone if HWH isn't on Pacific time.
3. Create the files and paste in the contents of this folder:
   - `Code.gs`: paste into the default `Code.gs`
   - `Shared.gs`: **+** → Script → name it `Shared`
   - `Index.html`: **+** → HTML → name it `Index`
   - `appsscript.json`: replace its contents
4. **Project Settings → Script properties → Add script property**
   - `ANTHROPIC_API_KEY`: your key from console.anthropic.com
   - `ROOT_FOLDER_ID` (optional): the ID of an HWH shared-drive folder for campaign files. Without it, the app makes a `HWH Media Tracker` folder in the owner's My Drive.
5. In the editor, choose the function `setup` and click **Run**. This creates the campaign list (`HWH Media Tracker — Campaigns`) in the root folder. Approve the permissions: Drive, Sheets, Docs, and connecting to an external service (the Claude API).
6. **Deploy → New deployment → Web app**
   - Execute as: **Me**
   - Who has access: **Anyone within HWH**
   - Copy the URL and share it with the team.

After editing code later, use **Deploy → Manage deployments → Edit → Version: New version** so the URL stays the same.

## How it works

- **Upload.** Add any mix of PDF, Excel, CSV, Word, screenshots or Google Sheet links. Every upload re-reads *all* the campaign's current documents together. That's how a spec PDF gets matched to the plan rows it describes. Remove an old document when a new one replaces it.
- **Review.** Before anything is saved, you see the proposed builds. Merged groups show which placements were combined and which weight limit won. Set a placement to **Separate build** if it needs its own version.
- **Merge rule.** Placements become one build when dimensions, media type, video length and file type (image / HTML5 / video) all match. The smallest weight limit wins, guidelines are combined, and CTA is Yes if any placement needs one. Copy limits never split a build. The rule lives in `Shared.gs`.
- **Progress survives new plans.** A build's ID is its merge key, so re-uploading a revised plan keeps every checkbox, note and dashboard edit for builds that still exist. Builds that drop off the plan stay under "No longer on the plan" if anyone ticked a box or wrote a note. Otherwise they're removed.
- **Google Sheet.** Each campaign has one sheet with four tabs:
  - **Builds:** the tracker
  - **Full Media Plan:** every unit, with all 12 spec columns plus placement, source and build ID
  - **Sources:** the documents read
  - **Plan History:** earlier plan versions

  The sheet is shared as editable with anyone at HWH who has the link, if your Workspace admin allows it.
- **Editing.** On the Tracker, click ratio, weight, format, guidelines or CTA to change it. Those edits are kept across uploads; a pink dot marks them. Fixes made in the **Full Media Plan** tab apply after **menu → Rebuild from Google Sheet**, but the next upload overwrites them.
- **Campaigns.** Anyone at HWH can start a campaign from the home screen with **+ New campaign**. Each one gets its own Drive folder, Google Sheet and tracker, and the home screen shows progress for all of them. Creating a campaign with the same name as a live one asks before making a duplicate.
- **Links.** Every campaign has its own link (**menu → Copy link to this campaign**). Open it to go straight to that tracker.
- **Archive.** Archiving moves a finished campaign to the collapsed Archived list and makes it read-only. Nothing is deleted, and anyone can restore it. The campaign list is also a Google Sheet in the root folder; it's the app's index, so don't delete rows from it by hand.

## Things to know

- **Not tested against live Google or Claude.** The merge logic and the interface were tested locally with sample data. The Drive, Sheets and Claude calls were checked for syntax only, so run a real plan through it before the team relies on it.
- **Timeouts.** Apps Script stops any request after 6 minutes. A very large campaign (hundreds of placements, or long spec PDFs) could hit that limit or the 64k-token output cap. You'll get an error message, not wrong data.
- **Cost.** Uses `claude-opus-5-5` ($4 / $20 per million input / output tokens). A typical upload costs roughly $0.10–$1 depending on PDF length. Re-uploads re-read every document, so they cost about the same each time. This is an estimate, not a measurement.
- **Refusal fallback.** Requests include the API's server-side fallback (`fallbacks: "default"`). If a safety check wrongly declines a media plan, another model finishes the read. Remove those two lines in `callClaude_` if you don't want it.
- **Google Sheet links** must be shared with the account that owns the app.
- **Spec-only uploads.** If you upload only spec sheets with no media plan, Claude lists every unit in the specs, not just what's been bought.
