# HWH Media Tracker

Upload a media plan and spec sheets. Claude reads them, merges duplicate units into the fewest builds, and gives the team one place to tick off **HWH review**, **Brand review**, **Brand approved** and **Delivered**.

**Open the tracker:** <https://claude.ai/artifact/PX5ycPKF98fMVvuVPiEGss>

The app runs entirely on Claude. There is no Google Apps Script, no server to maintain and no API key. This GitHub repo is the master copy of the code.

## Giving the team access

The tracker is private to its owner until shared. To open it to HWH:

1. Open the tracker link above.
2. **Share** → give the HWH organization (or named people) **Contributor** access.
   - **Contributor:** can create campaigns, upload documents, tick boxes, edit and leave notes.
   - **Viewer:** can look but not change anything.
   - **Editor:** can also republish the app.

Everyone signs in with their own Claude account, so the tracker records who ticked each box.

## How to use it

1. **New campaign.** On the Campaigns screen, choose **+ New campaign** and name it.
2. **Upload.** Add the media plan and spec sheets: PDF, Excel, CSV, Word (.docx) or screenshots. For a Google Sheet, use *File → Download → Microsoft Excel* and upload that file.
3. **Read.** Choose **Read documents**. The first time, Claude asks you to allow it to read for this page. Reading usually takes one to three minutes.
4. **Review.** Check the proposed builds before anything is saved. Merged groups show which placements were combined and which weight limit won. Set a placement to **Separate build** if it needs its own version, or fix a dimension, length or weight in place.
5. **Save**, then track. Tick the four checkboxes as work moves along. Click ratio, weight, format, guidelines or CTA on the Tracker to correct them. A pink dot marks edited values.
6. **Download Excel** gives a workbook with three tabs (Builds, Full Media Plan, Sources) to send to the brand or keep on file.

## How it works

- **Reading.** Claude can only receive text and images from a hosted page. So the page first pulls the text out of each document in your browser: PDFs page by page, spreadsheets tab by tab (hidden tabs are skipped) and Word files with their tables intact. Scanned PDF pages and screenshots are sent as images. Every upload re-reads *all* the campaign's current documents together, which is how a spec PDF gets matched to the plan rows it describes. Remove an old document when a new one replaces it.
- **Merge rule.** Placements become one build when dimensions, media type, video length and file type (image / HTML5 / video) all match. The smallest weight limit wins, guidelines are combined, and CTA is Yes if any placement needs one. Copy limits never split a build. The rule lives in `merge.js`.
- **Progress survives new plans.** A build is identified by its merge key, so re-uploading a revised plan keeps every checkbox, note and tracker edit for builds that still exist. Builds that drop off the plan stay under **No longer on the plan** if anyone ticked a box or wrote a note. Otherwise they're removed.
- **Live for everyone.** Campaigns, checkboxes and notes are saved in the tracker's own shared storage on Claude. When one person ticks a box, everyone else sees it straight away.
- **Archive.** Archiving moves a finished campaign to the collapsed Archived list and makes it read-only. Nothing is deleted, and anyone with Contributor access can restore it.
- **Links.** Each campaign has its own link (**menu → Copy link to this campaign**).

## Cost

Reading documents uses the Claude account of the person who clicks **Read documents**, the same way a chat message does. It draws on that person's normal Claude usage, with no separate bill or key. Ticking boxes, editing and downloading use no Claude usage. Re-uploads re-read every document, so each read costs about the same.

## Limits to know

- **About 250,000 characters per read.** That's the most text Claude takes in one go from a page, roughly 100 pages of dense specs. If a campaign's documents are longer, the app says so before sending. Remove an outdated document or split a long spec PDF.
- **Scanned pages.** Up to 12 scanned pages per PDF are read as images. Text-based PDFs have no page limit beyond the character limit.
- **Very large plans.** A plan with several hundred placements may not fit in one answer. The app then asks you to read the plan and specs in smaller batches.
- **Old formats.** Old Word `.doc` files can't be read. Save them as `.docx` or PDF.
- **Not yet run against a real plan.** The full flow was tested with sample documents and stand-ins for Claude and the storage. Run a real campaign through it before the team relies on it.

## The code

| File | What it does |
|---|---|
| `index.html` | The page layout: header, screens, upload and review dialogs |
| `styles.css` | HWH colors and type (Space Grotesk, pink `#e335c7`, warm grays) |
| `app.js` | Screens and everything the team clicks |
| `store.js` | Shared storage: campaigns, plan, team progress, documents |
| `reader.js` | The instructions Claude follows to turn documents into ad units |
| `extract.js` | Turns PDF, Excel, Word and images into text/images in the browser |
| `merge.js` | The merge rule that groups ad units into builds |
| `lib/` | PDF and Word reading libraries (pdf.js, Apache-2.0; mammoth, BSD-2-Clause). SheetJS (Apache-2.0) for Excel loads from cdnjs. |

### Changing the app

Edit the code here in GitHub, then republish it to the tracker link above. The easiest way is to ask Claude in the **Media Deliverables Tracking App (MDT)** project: *"Pull the latest from GitHub and republish the tracker."* Republishing keeps all saved campaigns and progress.

Earlier versions of this app ran on Google Apps Script. That code is still in this repo's history (commit `52ef054`) if it's ever needed.
