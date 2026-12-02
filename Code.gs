/**
 * HWH Media Tracker — server (Google Apps Script).
 *
 * Several campaigns can be live at once. A registry sheet ("HWH Media Tracker — Campaigns",
 * in the root folder) lists every campaign; its ID is the campaign's Google Sheet ID.
 *
 * Storage: one Google Sheet per campaign, in a Drive folder per campaign.
 *   Builds          the deduplicated "lowest common denominator" build list + review checkboxes
 *   Full Media Plan every ad unit Claude extracted, with every spec column
 *   Sources         the documents the plan was read from
 *   Plan History    earlier versions of the Full Media Plan, appended on each upload
 *
 * Script properties (Project Settings → Script properties):
 *   ANTHROPIC_API_KEY   required — your Anthropic API key
 *   ROOT_FOLDER_ID      optional — Drive folder (e.g. on an HWH shared drive) that holds campaign folders
 *   REGISTRY_ID         managed by the app — the campaign list sheet
 */

const MODEL = 'claude-opus-5-5';
const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = '2026-10-21';
const MAX_OUTPUT_TOKENS = 64000;

const SHEETS = { builds: 'Builds', plan: 'Full Media Plan', sources: 'Sources', history: 'Plan History' };

const PLAN_COLS = [
  ['publisher', 'Publisher'],
  ['ad_unit_size', 'Ad unit size'],
  ['media_type', 'Media type'],
  ['length', 'Length'],
  ['platform', 'Platform'],
  ['dimensions', 'Dimensions'],
  ['ratio', 'Ratio'],
  ['max_weight', 'Max weight'],
  ['file_format', 'File format'],
  ['creative_guidelines', 'Creative guidelines'],
  ['cta', 'CTA'],
  ['other_info', 'Other info'],
  ['placement', 'Placement / line item'],
  ['build_type', 'Build type'],
  ['note', 'Parser note'],
  ['source', 'Source documents'],
  ['variant', 'Build separately'],
  ['build_id', 'Build ID'],
  ['id', 'Unit ID']
];

const TRACK = ['hwh_review', 'brand_review', 'brand_approved', 'delivered'];
const EDITABLE = ['ratio', 'max_weight', 'file_format', 'creative_guidelines', 'cta', 'notes'];

const BUILD_COLS = [
  ['ad_unit_size', 'Ad unit size'],
  ['media_type', 'Media type'],
  ['length', 'Length'],
  ['dimensions', 'Dimensions'],
  ['ratio', 'Ratio'],
  ['max_weight', 'Max weight'],
  ['file_format', 'File format'],
  ['creative_guidelines', 'Creative guidelines'],
  ['cta', 'CTA'],
  ['hwh_review', 'HWH review'],
  ['brand_review', 'Brand review'],
  ['brand_approved', 'Brand approved'],
  ['delivered', 'Delivered'],
  ['status', 'Status'],
  ['publishers', 'Publishers'],
  ['platforms', 'Platforms'],
  ['unit_count', 'Placements'],
  ['flags', 'Check'],
  ['merge_notes', 'Merge notes'],
  ['notes', 'Team notes'],
  ['other_info', 'Other info'],
  ['hwh_review_by', 'HWH review by'],
  ['brand_review_by', 'Brand review by'],
  ['brand_approved_by', 'Brand approved by'],
  ['delivered_by', 'Delivered by'],
  ['edited_fields', 'Edited on dashboard'],
  ['first_seen', 'Added'],
  ['build_id', 'Build ID']
];

const SOURCE_COLS = [
  ['name', 'Name'],
  ['kind', 'Kind'],
  ['status', 'Status'],
  ['added_by', 'Added by'],
  ['added_at', 'Added'],
  ['link', 'Link'],
  ['ref', 'File or sheet ID'],
  ['id', 'Source ID']
];

const HISTORY_COLS = [['replaced_at', 'Replaced on']].concat(PLAN_COLS);

const CAMPAIGN_COLS = [
  ['name', 'Campaign'],
  ['status', 'Status'],
  ['builds', 'Builds'],
  ['hwh_review', 'HWH reviewed'],
  ['brand_approved', 'Brand approved'],
  ['delivered', 'Delivered'],
  ['created_by', 'Created by'],
  ['created_at', 'Created'],
  ['updated_at', 'Last change'],
  ['archived_by', 'Archived by'],
  ['archived_at', 'Archived'],
  ['sheet_url', 'Sheet'],
  ['folder_id', 'Folder ID'],
  ['id', 'Campaign ID']
];

/* ------------------------------------------------------------------ */
/* Web app                                                              */
/* ------------------------------------------------------------------ */

function doGet() {
  return HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('HWH Media Tracker')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Ships the merge logic in Shared.gs to the browser. */
function sharedSource() {
  return 'var HWH = (' + hwhShared_.toString() + ')();';
}

/** Run once from the editor to authorize Drive, Sheets and UrlFetch. */
function setup() {
  Logger.log('Campaign list: ' + registry_().getUrl());
  Logger.log('API key set: ' + !!props_().getProperty('ANTHROPIC_API_KEY'));
}

/* ------------------------------------------------------------------ */
/* Read                                                                 */
/* ------------------------------------------------------------------ */

function getState(campaignId) {
  return state_(open_(campaignId, false));
}

function state_(ss) {
  const p = props_();
  const rec = campaignRecord_(ss.getId());
  const builds = readTable_(sheet_(ss, 'builds'), BUILD_COLS).map(b => {
    TRACK.forEach(t => { b[t] = b[t] === true; });
    return b;
  });
  const folderId = rec.folder_id;
  return {
    campaign: {
      id: rec.id,
      status: rec.status,
      archived_by: rec.archived_by,
      archived_at: rec.archived_at,
      name: rec.name || 'Untitled campaign',
      sheetUrl: ss.getUrl(),
      xlsxUrl: 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/export?format=xlsx',
      folderUrl: folderId ? 'https://drive.google.com/drive/folders/' + folderId : ''
    },
    builds: builds,
    units: readTable_(sheet_(ss, 'plan'), PLAN_COLS),
    sources: readTable_(sheet_(ss, 'sources'), SOURCE_COLS).filter(s => s.status !== 'Pending'),
    user: me_(),
    hasKey: !!p.getProperty('ANTHROPIC_API_KEY'),
    model: MODEL
  };
}

/* ------------------------------------------------------------------ */
/* Upload → analyze → review → commit                                   */
/* ------------------------------------------------------------------ */

function uploadSourceFile(campaignId, name, mimeType, base64) {
  const kind = kindFor_(name, mimeType);
  if (kind === 'unsupported') {
    throw new Error(name + ': this file type isn\'t supported. Use PDF, Excel, CSV, Word, or an image.');
  }
  const ss = open_(campaignId, true);
  const blob = Utilities.newBlob(Utilities.base64Decode(base64), mimeType || 'application/octet-stream', name);
  const file = sourcesFolder_(ss).createFile(blob);
  const src = {
    id: shortId_(), name: name, kind: kind, status: 'Pending',
    added_by: me_(), added_at: now_(), link: file.getUrl(), ref: file.getId()
  };
  withLock_(() => appendRows_(sheet_(ss, 'sources'), SOURCE_COLS, [src]));
  return src;
}

function addSheetSource(campaignId, url) {
  let target;
  try {
    target = SpreadsheetApp.openByUrl(String(url).trim());
  } catch (e) {
    throw new Error('Couldn\'t open that Google Sheet. Share it with ' +
      Session.getEffectiveUser().getEmail() + ' (the account that runs this app), then try again.');
  }
  const ss = open_(campaignId, true);
  const src = {
    id: shortId_(), name: target.getName(), kind: 'gsheet', status: 'Pending',
    added_by: me_(), added_at: now_(), link: target.getUrl(), ref: target.getId()
  };
  withLock_(() => appendRows_(sheet_(ss, 'sources'), SOURCE_COLS, [src]));
  return src;
}

/** Remove documents that were uploaded but never saved to the tracker. */
function discardSources(campaignId, ids) {
  ids = ids || [];
  if (!ids.length) return;
  const ss = open_(campaignId, true);
  withLock_(() => {
    const sh = sheet_(ss, 'sources');
    const rows = readTable_(sh, SOURCE_COLS);
    rows.filter(s => ids.indexOf(s.id) >= 0 && s.status === 'Pending' && s.kind !== 'gsheet')
      .forEach(s => { try { DriveApp.getFileById(s.ref).setTrashed(true); } catch (e) { /* already gone */ } });
    writeTable_(sh, SOURCE_COLS, rows.filter(s => !(ids.indexOf(s.id) >= 0 && s.status === 'Pending')));
  });
}

/**
 * Reads every document on the campaign (current + newly uploaded, minus the ones
 * being replaced) with Claude and returns the extracted units for review.
 * Nothing is saved until commit().
 */
function analyze(campaignId, removeIds) {
  removeIds = removeIds || [];
  const ss = open_(campaignId, true);
  const docs = readTable_(sheet_(ss, 'sources'), SOURCE_COLS)
    .filter(s => (s.status === 'Active' || s.status === 'Pending') && removeIds.indexOf(s.id) < 0);
  if (!docs.length) throw new Error('There are no documents to read. Add at least one file or Google Sheet.');

  const content = [];
  docs.forEach(d => sourceBlocks_(d).forEach(b => content.push(b)));
  content.push({
    type: 'text',
    text: 'Documents provided: ' + docs.map(d => '"' + d.name + '"').join(', ') +
      '.\nExtract every ad unit, following your instructions.'
  });

  const result = callClaude_(content);
  const previous = readTable_(sheet_(ss, 'plan'), PLAN_COLS);
  const units = HWH.carryVariants((result.units || []).map(u => {
    const out = {};
    PLAN_COLS.forEach(c => { out[c[0]] = u[c[0]] == null ? '' : String(u[c[0]]); });
    out.source = u.source_files || '';
    out.id = shortId_();
    out.variant = '';
    return out;
  }), previous);

  return { units: units, notes: result.notes || '', docIds: docs.map(d => d.id), docNames: docs.map(d => d.name) };
}

function commit(campaignId, payload) {
  const units = (payload.units || []).map(cleanUnit_);
  const docIds = payload.docIds || [];
  const removeIds = payload.removeIds || [];
  const ss = open_(campaignId, true);
  return withLock_(() => {
    const planSh = sheet_(ss, 'plan');
    const old = readTable_(planSh, PLAN_COLS);
    if (old.length) {
      const stamp = now_();
      appendRows_(sheet_(ss, 'history'), HISTORY_COLS, old.map(u => Object.assign({ replaced_at: stamp }, u)));
    }
    writeTable_(planSh, PLAN_COLS, units);

    const srcSh = sheet_(ss, 'sources');
    writeTable_(srcSh, SOURCE_COLS, readTable_(srcSh, SOURCE_COLS).map(s => {
      if (removeIds.indexOf(s.id) >= 0) s.status = 'Removed';
      else if (docIds.indexOf(s.id) >= 0) s.status = 'Active';
      return s;
    }));

    recompute_(ss);
    return state_(ss);
  });
}

/* ------------------------------------------------------------------ */
/* Dashboard edits                                                      */
/* ------------------------------------------------------------------ */

function toggleCheck(campaignId, buildId, field, value) {
  if (TRACK.indexOf(field) < 0) throw new Error('Unknown checkbox: ' + field);
  const ss = open_(campaignId, true);
  return withLock_(() => {
    const sh = sheet_(ss, 'builds');
    const loc = locate_(sh, BUILD_COLS, 'build_id', buildId);
    const by = value ? me_() + ' · ' + now_() : '';
    setCell_(sh, loc, field, !!value);
    setCell_(sh, loc, field + '_by', by);
    updateSummary_(ss);
    return { buildId: buildId, field: field, value: !!value, by: by };
  });
}

function editBuild(campaignId, buildId, field, value) {
  if (EDITABLE.indexOf(field) < 0) throw new Error('That field can\'t be edited here.');
  const ss = open_(campaignId, true);
  return withLock_(() => {
    const sh = sheet_(ss, 'builds');
    const loc = locate_(sh, BUILD_COLS, 'build_id', buildId);
    setCell_(sh, loc, field, String(value == null ? '' : value));
    let edited = String(loc.row[loc.cols.edited_fields] || '').split(',').map(x => x.trim()).filter(Boolean);
    if (field !== 'notes' && edited.indexOf(field) < 0) edited.push(field);
    setCell_(sh, loc, 'edited_fields', edited.join(', '));
    return { buildId: buildId, field: field, value: String(value), edited_fields: edited.join(', ') };
  });
}

/** Drop dashboard edits and go back to the values from the plan. */
function resetBuildEdits(campaignId, buildId) {
  const ss = open_(campaignId, true);
  return withLock_(() => {
    const sh = sheet_(ss, 'builds');
    setCell_(sh, locate_(sh, BUILD_COLS, 'build_id', buildId), 'edited_fields', '');
    recompute_(ss);
    return state_(ss);
  });
}

function setBuildExcluded(campaignId, buildId, excluded) {
  const ss = open_(campaignId, true);
  return withLock_(() => {
    const sh = sheet_(ss, 'builds');
    setCell_(sh, locate_(sh, BUILD_COLS, 'build_id', buildId), 'status', excluded ? 'Excluded' : 'Active');
    recompute_(ss);
    return state_(ss);
  });
}

/** variant '' = share the build; '2', '3', … = build separately. */
function setVariant(campaignId, unitId, variant) {
  const ss = open_(campaignId, true);
  return withLock_(() => {
    const sh = sheet_(ss, 'plan');
    setCell_(sh, locate_(sh, PLAN_COLS, 'id', unitId), 'variant', String(variant || ''));
    recompute_(ss);
    return state_(ss);
  });
}

function deleteUnit(campaignId, unitId) {
  const ss = open_(campaignId, true);
  return withLock_(() => {
    const sh = sheet_(ss, 'plan');
    try {
      const loc = locate_(sh, PLAN_COLS, 'id', unitId);
      sh.deleteRow(loc.rowIndex);
      recompute_(ss);
    } catch (e) {
      // Ignore if not found
    }
    return state_(ss);
  });
}

/** After hand-editing the Full Media Plan tab, rebuild the dashboard from it. */
function rebuildFromSheet(campaignId) {
  const ss = open_(campaignId, true);
  return withLock_(() => { recompute_(ss); return state_(ss); });
}

/* ------------------------------------------------------------------ */
/* Campaigns                                                            */
/* ------------------------------------------------------------------ */

function listCampaigns() {
  const rows = readTable_(registrySheet_(), CAMPAIGN_COLS);
  return {
    campaigns: rows.sort((a, b) => String(b.updated_at || b.created_at).localeCompare(String(a.updated_at || a.created_at))),
    user: me_(),
    hasKey: !!props_().getProperty('ANTHROPIC_API_KEY'),
    appUrl: ScriptApp.getService().getUrl()
  };
}

/** Returns {duplicate: name} instead of creating when an active campaign has the same name, unless force. */
function createCampaign(name, force) {
  name = String(name || '').trim();
  if (!name) throw new Error('Give the campaign a name.');
  return withLock_(() => {
    const clash = readTable_(registrySheet_(), CAMPAIGN_COLS)
      .find(c => c.status !== 'Archived' && String(c.name).trim().toLowerCase() === name.toLowerCase());
    if (clash && !force) return { duplicate: clash.name, id: clash.id };
    const ss = createCampaign_(name);
    return { id: ss.getId() };
  });
}

function renameCampaign(campaignId, name) {
  name = String(name || '').trim();
  if (!name) throw new Error('Give the campaign a name.');
  const ss = open_(campaignId, true);
  return withLock_(() => {
    const rec = campaignRecord_(campaignId);
    ss.rename('HWH Media Tracker — ' + name);
    if (rec.folder_id) { try { DriveApp.getFolderById(rec.folder_id).setName(name); } catch (e) { /* ignore */ } }
    updateRegistry_(campaignId, { name: name, updated_at: now_() });
    return state_(ss);
  });
}

/** Hides a finished campaign from the home screen. Nothing is deleted; restore any time. */
function archiveCampaign(campaignId) {
  open_(campaignId, false);
  return withLock_(() => {
    updateRegistry_(campaignId, { status: 'Archived', archived_by: me_(), archived_at: now_() });
    return listCampaigns();
  });
}

function restoreCampaign(campaignId) {
  open_(campaignId, false);
  return withLock_(() => {
    updateRegistry_(campaignId, { status: 'Active', archived_by: '', archived_at: '', updated_at: now_() });
    return listCampaigns();
  });
}

/* ------------------------------------------------------------------ */
/* Build recompute                                                      */
/* ------------------------------------------------------------------ */

/**
 * Regroups the Full Media Plan into builds and writes the Builds tab.
 * Build IDs come from the merge key, so checkbox progress, notes and
 * dashboard edits carry over whenever the same build still exists.
 * Builds that dropped off the plan stay (marked "Not on plan") if anyone
 * ticked a box or left a note; otherwise they're removed.
 */
function recompute_(ss) {
  const planSh = sheet_(ss, 'plan');
  const units = readTable_(planSh, PLAN_COLS);
  const groups = HWH.groupUnits(units);

  const idOf = {};
  groups.forEach(g => g.unit_ids.forEach(id => { idOf[id] = g.build_id; }));
  units.forEach(u => { u.build_id = idOf[u.id] || ''; });
  writeTable_(planSh, PLAN_COLS, units);

  const buildSh = sheet_(ss, 'builds');
  const existing = {};
  readTable_(buildSh, BUILD_COLS).forEach(b => { existing[b.build_id] = b; });

  const out = [];
  const seen = {};
  groups.forEach(g => {
    const e = existing[g.build_id];
    const row = {};
    BUILD_COLS.forEach(c => { row[c[0]] = g[c[0]] == null ? '' : g[c[0]]; });
    row.status = e && e.status === 'Excluded' ? 'Excluded' : 'Active';
    row.first_seen = e && e.first_seen ? e.first_seen : now_();
    if (g.parser_notes) row.flags = [g.flags, 'Parser: ' + g.parser_notes].filter(Boolean).join('\n');
    if (e) {
      TRACK.forEach(t => { row[t] = e[t] === true; row[t + '_by'] = e[t + '_by'] || ''; });
      row.notes = e.notes || '';
      row.edited_fields = e.edited_fields || '';
      String(e.edited_fields || '').split(',').map(x => x.trim()).filter(Boolean)
        .forEach(f => { row[f] = e[f]; });
    } else {
      TRACK.forEach(t => { row[t] = false; });
    }
    seen[g.build_id] = true;
    out.push(row);
  });

  Object.keys(existing).forEach(id => {
    if (seen[id]) return;
    const e = existing[id];
    const hasProgress = TRACK.some(t => e[t] === true) || String(e.notes || '').trim();
    if (!hasProgress) return;
    e.status = e.status === 'Excluded' ? 'Excluded' : 'Not on plan';
    e.unit_count = 0;
    out.push(e);
  });

  writeTable_(buildSh, BUILD_COLS, out);
  const n = Math.max(out.length, 1);
  const rule = SpreadsheetApp.newDataValidation().requireCheckbox().build();
  TRACK.forEach(t => {
    const col = BUILD_COLS.findIndex(c => c[0] === t) + 1;
    buildSh.getRange(2, col, n, 1).setDataValidation(rule);
  });
  updateSummary_(ss, out);
}

/** Keeps the progress counts on the campaign list current. */
function updateSummary_(ss, builds) {
  builds = builds || readTable_(sheet_(ss, 'builds'), BUILD_COLS);
  const live = builds.filter(b => b.status !== 'Excluded' && b.status !== 'Not on plan');
  updateRegistry_(ss.getId(), {
    builds: live.length,
    hwh_review: live.filter(b => b.hwh_review === true).length,
    brand_approved: live.filter(b => b.brand_approved === true).length,
    delivered: live.filter(b => b.delivered === true).length,
    updated_at: now_()
  });
}

/* ------------------------------------------------------------------ */
/* Claude                                                               */
/* ------------------------------------------------------------------ */

const SYSTEM_PROMPT = [
  'You turn advertising media plans and publisher spec sheets into a clean list of ad units for High Wide & Handsome (HWH), a creative agency. The production team builds every unit from your list, so accuracy matters more than completeness of optional fields.',
  '',
  'You will receive one or more documents. Media plans say which placements are running on which publishers. Spec sheets give the technical requirements for each placement. Layouts vary widely. Join them: for each placement on the plan, find its specs in the spec documents by publisher and placement name or size.',
  '',
  'Return one unit per distinct deliverable on the plan: one per publisher × placement × size × video length.',
  '- If a placement accepts several sizes and the plan buys them all (or does not say), return one unit per size.',
  '- If the same placement repeats across flight lines or dates with identical specs, return it once.',
  '- If spec sheets describe placements that are not on the plan, leave them out. If no media plan was provided, return every unit the spec sheets describe.',
  '- Do not merge different placements that share a size. The app does its own merging.',
  '',
  'Field rules:',
  '- ad_unit_size: the size the plan names, in pixels as WIDTHxHEIGHT (e.g. 300x250).',
  '- dimensions: the pixel size of the file to deliver, as WIDTHxHEIGHT. Usually equals ad_unit_size; differs when the spec asks for e.g. 2x retina or a specific video resolution. If only a ratio is given, leave it empty.',
  '- media_type: Static (image or HTML5) or Video.',
  '- length: video duration written like :06, :15, :30 (1:00 for a minute). Empty for static.',
  '- platform: where it is seen, e.g. Desktop, Mobile, CTV, Desktop / Mobile.',
  '- ratio: as written, e.g. 1:1, 16:9, 9:16, 4:5. Only when the documents state it.',
  '- max_weight: the file size limit with its unit, e.g. 150KB, 10MB, 1GB.',
  '- file_format: accepted formats as listed, e.g. "JPG, PNG, GIF" or "MP4, MOV".',
  '- build_type: what the team will build. image for JPG/PNG/GIF, html5 for HTML5/rich media, video for video. If a placement accepts both image and HTML5 and the plan does not call for rich media or animation, choose image.',
  '- creative_guidelines: one guideline per line. Copy limits (e.g. "Headline: 40 characters max"), safe zones, logo and branding rules, audio and caption rules, end-card rules, animation length and loop limits.',
  '- cta: Yes if the creative itself must include a call to action. No if the spec says no CTA in the creative or the platform adds its own button. Unknown if not stated.',
  '- other_info: anything else the team needs, one item per line: frame rate, bitrate, audio specs, click-through or tracking requirements, flight dates, due dates.',
  '- placement: the placement or line-item name from the plan.',
  '- source_files: names of the documents this unit came from, comma-separated.',
  '- note: a short note on anything ambiguous or inferred; empty if none.',
  '',
  'Never invent a value. If a spec is not in the documents, leave the field empty (or Unknown for cta).',
  '',
  'notes: a short summary for the person who uploaded the documents: documents you could not read, placements on the plan with no matching specs, and conflicts between documents. Empty if none.'
].join('\n');

const UNIT_FIELDS = ['publisher', 'placement', 'ad_unit_size', 'media_type', 'length', 'platform', 'dimensions',
  'ratio', 'max_weight', 'file_format', 'build_type', 'creative_guidelines', 'cta', 'other_info', 'source_files', 'note'];

function extractSchema_() {
  const props = {};
  UNIT_FIELDS.forEach(f => { props[f] = { type: 'string' }; });
  props.media_type = { type: 'string', enum: ['Static', 'Video'] };
  props.build_type = { type: 'string', enum: ['image', 'html5', 'video', 'other'] };
  props.cta = { type: 'string', enum: ['Yes', 'No', 'Unknown'] };
  return {
    type: 'object',
    additionalProperties: false,
    required: ['notes', 'units'],
    properties: {
      notes: { type: 'string' },
      units: {
        type: 'array',
        items: { type: 'object', additionalProperties: false, required: UNIT_FIELDS, properties: props }
      }
    }
  };
}

function callClaude_(content) {
  const key = props_().getProperty('ANTHROPIC_API_KEY');
  if (!key) throw new Error('No Anthropic API key yet. Add ANTHROPIC_API_KEY under Project Settings → Script properties.');

  const body = {
    model: MODEL,
    max_tokens: MAX_OUTPUT_TOKENS,
    system: SYSTEM_PROMPT,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: extractSchema_() } },
    // If a safety classifier declines, the API retries on a fallback model in the same call.
    fallbacks: 'default',
    messages: [{ role: 'user', content: content }]
  };
  const options = {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-api-key': key,
      'anthropic-version': API_VERSION,
      'anthropic-beta': 'server-side-fallback-2026-07-01'
    },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  };

  let res, code, text;
  for (let attempt = 1; attempt <= 3; attempt++) {
    res = UrlFetchApp.fetch(API_URL, options);
    code = res.getResponseCode();
    text = res.getContentText();
    if (code === 200) break;
    const retryable = code === 429 || code === 529 || code >= 500;
    if (!retryable || attempt === 3) break;
    Utilities.sleep(5000 * attempt);
  }

  if (code !== 200) {
    let msg = text;
    try { msg = JSON.parse(text).error.message; } catch (e) { /* keep raw */ }
    if (code === 401) throw new Error('The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in Script properties.');
    if (code === 413) throw new Error('These documents are too large to send in one request (32 MB limit). Remove a large PDF or split it.');
    throw new Error('Claude API error ' + code + ': ' + msg);
  }

  const data = JSON.parse(text);
  if (data.stop_reason === 'refusal') {
    throw new Error('Claude declined to read these documents. Check that the uploads are the media plan and specs.');
  }
  if (data.stop_reason === 'max_tokens') {
    throw new Error('This plan has more units than fit in one read. Ask your developer to split extraction by document.');
  }
  const textBlock = (data.content || []).filter(b => b.type === 'text').pop();
  if (!textBlock) throw new Error('Claude returned no result. Try again.');
  return JSON.parse(textBlock.text);
}

/* ------------------------------------------------------------------ */
/* Document → Claude content blocks                                     */
/* ------------------------------------------------------------------ */

function kindFor_(name, mime) {
  const ext = String(name || '').toLowerCase().split('.').pop();
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (['xlsx', 'xls', 'xlsm', 'ods', 'csv', 'tsv'].indexOf(ext) >= 0) return 'sheet';
  if (['docx', 'doc', 'odt', 'txt', 'rtf'].indexOf(ext) >= 0) return 'doc';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].indexOf(ext) >= 0) return 'image';
  return 'unsupported';
}

function sourceBlocks_(src) {
  const header = '=== Document: ' + src.name + ' ===';
  if (src.kind === 'gsheet') {
    return [{ type: 'text', text: header + '\n' + spreadsheetText_(SpreadsheetApp.openById(src.ref)) }];
  }
  const file = DriveApp.getFileById(src.ref);
  const blob = file.getBlob();
  const ext = src.name.toLowerCase().split('.').pop();

  if (src.kind === 'pdf') {
    return [{
      type: 'document',
      title: src.name,
      source: { type: 'base64', media_type: 'application/pdf', data: Utilities.base64Encode(blob.getBytes()) }
    }];
  }
  if (src.kind === 'image') {
    const mt = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/' + ext;
    return [
      { type: 'text', text: header },
      { type: 'image', source: { type: 'base64', media_type: mt, data: Utilities.base64Encode(blob.getBytes()) } }
    ];
  }
  if (src.kind === 'sheet') {
    if (ext === 'csv' || ext === 'tsv') return [{ type: 'text', text: header + '\n' + blob.getDataAsString() }];
    return [{ type: 'text', text: header + '\n' + withConverted_(src.ref, MimeType.GOOGLE_SHEETS, id => spreadsheetText_(SpreadsheetApp.openById(id))) }];
  }
  if (src.kind === 'doc') {
    if (ext === 'txt') return [{ type: 'text', text: header + '\n' + blob.getDataAsString() }];
    return [{ type: 'text', text: header + '\n' + withConverted_(src.ref, MimeType.GOOGLE_DOCS, id => DocumentApp.openById(id).getBody().getText()) }];
  }
  throw new Error('Unsupported document: ' + src.name);
}

/** Converts an Office file to its Google equivalent, reads it, then trashes the copy. */
function withConverted_(fileId, targetMime, read) {
  const blob = DriveApp.getFileById(fileId).getBlob();
  const created = Drive.Files.create({ name: 'hwh-tmp-' + fileId, mimeType: targetMime }, blob, { supportsAllDrives: true });
  try {
    return read(created.id);
  } finally {
    try { DriveApp.getFileById(created.id).setTrashed(true); } catch (e) { /* ignore */ }
  }
}

/** Every visible tab as tab-separated text. */
function spreadsheetText_(ss) {
  return ss.getSheets().filter(sh => !sh.isSheetHidden()).map(sh => {
    const rows = sh.getDataRange().getDisplayValues().map(r => {
      let end = r.length;
      while (end > 0 && String(r[end - 1]).trim() === '') end--;
      return r.slice(0, end).map(c => String(c).replace(/\s*\n\s*/g, ' / ')).join('\t');
    }).filter(line => line.trim());
    return '--- Tab: ' + sh.getName() + ' ---\n' + rows.join('\n');
  }).join('\n\n');
}

/* ------------------------------------------------------------------ */
/* Campaign + Drive                                                     */
/* ------------------------------------------------------------------ */

/** Opens a campaign's sheet. write=true refuses archived campaigns. */
function open_(campaignId, write) {
  if (!campaignId) throw new Error('No campaign selected.');
  const rec = campaignRecord_(campaignId);
  if (write && rec.status === 'Archived') {
    throw new Error('“' + rec.name + '” is archived. Restore it from the campaign list to make changes.');
  }
  try {
    return SpreadsheetApp.openById(campaignId);
  } catch (e) {
    throw new Error('Couldn\'t open the Google Sheet for “' + rec.name + '”. It may have been deleted or moved out of reach.');
  }
}

function campaignRecord_(campaignId) {
  const rec = readTable_(registrySheet_(), CAMPAIGN_COLS).find(c => c.id === campaignId);
  if (!rec) throw new Error('That campaign doesn\'t exist. It may have been removed from the campaign list.');
  return rec;
}

function createCampaign_(name) {
  const folder = rootFolder_().createFolder(name);
  const ss = SpreadsheetApp.create('HWH Media Tracker — ' + name);
  const file = DriveApp.getFileById(ss.getId());
  file.moveTo(folder);

  ss.getSheets()[0].setName(SHEETS.builds);
  sheet_(ss, 'builds');
  sheet_(ss, 'plan');
  sheet_(ss, 'sources');
  sheet_(ss, 'history');

  try { file.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.EDIT); } catch (e) { /* admin policy */ }
  try { folder.setSharing(DriveApp.Access.DOMAIN_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { /* admin policy */ }

  appendRows_(registrySheet_(), CAMPAIGN_COLS, [{
    id: ss.getId(), name: name, status: 'Active', builds: 0, hwh_review: 0, brand_approved: 0, delivered: 0,
    created_by: me_(), created_at: now_(), updated_at: now_(), sheet_url: ss.getUrl(), folder_id: folder.getId()
  }]);
  return ss;
}

/** The campaign list spreadsheet, created on first use. */
function registry_() {
  const p = props_();
  const id = p.getProperty('REGISTRY_ID');
  if (id) {
    try { return SpreadsheetApp.openById(id); } catch (e) { /* recreate below */ }
  }
  const ss = SpreadsheetApp.create('HWH Media Tracker — Campaigns');
  DriveApp.getFileById(ss.getId()).moveTo(rootFolder_());
  const sh = ss.getSheets()[0];
  sh.setName('Campaigns');
  sh.getRange(1, 1, 1, CAMPAIGN_COLS.length).setValues([CAMPAIGN_COLS.map(c => c[1])])
    .setFontWeight('bold').setBackground('#eeece7').setFontColor('#1d201e');
  sh.setFrozenRows(1);
  p.setProperty('REGISTRY_ID', ss.getId());
  return ss;
}

function registrySheet_() { return registry_().getSheets()[0]; }

function updateRegistry_(campaignId, fields) {
  const sh = registrySheet_();
  const loc = locate_(sh, CAMPAIGN_COLS, 'id', campaignId);
  Object.keys(fields).forEach(f => setCell_(sh, loc, f, fields[f]));
}

function rootFolder_() {
  const p = props_();
  const id = p.getProperty('ROOT_FOLDER_ID');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* fall through */ }
  }
  const folder = DriveApp.createFolder('HWH Media Tracker');
  p.setProperty('ROOT_FOLDER_ID', folder.getId());
  return folder;
}

function sourcesFolder_(ss) {
  const rec = campaignRecord_(ss.getId());
  const campaign = DriveApp.getFolderById(rec.folder_id);
  const it = campaign.getFoldersByName('Source documents');
  return it.hasNext() ? it.next() : campaign.createFolder('Source documents');
}

/* ------------------------------------------------------------------ */
/* Sheet helpers                                                        */
/* ------------------------------------------------------------------ */

const COLS_FOR = { builds: BUILD_COLS, plan: PLAN_COLS, sources: SOURCE_COLS, history: HISTORY_COLS };

function sheet_(ss, key) {
  let sh = ss.getSheetByName(SHEETS[key]);
  const cols = COLS_FOR[key];
  if (!sh) sh = ss.insertSheet(SHEETS[key]);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, cols.length).setValues([cols.map(c => c[1])])
      .setFontWeight('bold').setBackground('#eeece7').setFontColor('#1d201e');
    sh.setFrozenRows(1);
    const wide = ['creative_guidelines', 'other_info', 'flags', 'merge_notes', 'notes'];
    cols.forEach((c, i) => sh.setColumnWidth(i + 1, wide.indexOf(c[0]) >= 0 ? 320 : 130));
  }
  return sh;
}

/** Reads a tab into objects by matching header labels, so columns can be reordered by hand. */
function readTable_(sh, cols) {
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  const byLabel = {};
  cols.forEach(c => { byLabel[c[1]] = c[0]; });
  const fields = values[0].map(h => byLabel[String(h).trim()] || null);
  const tz = Session.getScriptTimeZone();
  return values.slice(1)
    .filter(r => r.some(v => v !== '' && v !== null && v !== false))
    .map(r => {
      const o = {};
      cols.forEach(c => { o[c[0]] = ''; });
      fields.forEach((f, i) => {
        if (!f) return;
        let v = r[i];
        if (v instanceof Date) v = Utilities.formatDate(v, tz, 'yyyy-MM-dd HH:mm'); // Dates can't cross google.script.run
        o[f] = v;
      });
      return o;
    });
}

function writeTable_(sh, cols, rows) {
  const maxRows = sh.getMaxRows();
  if (maxRows > 1) sh.getRange(2, 1, maxRows - 1, sh.getMaxColumns()).clearContent().clearDataValidations();
  sh.getRange(1, 1, 1, cols.length).setValues([cols.map(c => c[1])]);
  if (!rows.length) return;
  const data = rows.map(o => cols.map(c => cellValue_(o[c[0]])));
  sh.getRange(2, 1, data.length, cols.length).setValues(data).setVerticalAlignment('top');
}

function appendRows_(sh, cols, rows) {
  if (!rows.length) return;
  const header = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
  const fieldOf = {};
  cols.forEach(c => { fieldOf[c[1]] = c[0]; });
  const data = rows.map(o => header.map(h => cellValue_(o[fieldOf[String(h).trim()]])));
  sh.getRange(sh.getLastRow() + 1, 1, data.length, header.length).setValues(data);
}

function cellValue_(v) {
  if (v === true || v === false || typeof v === 'number') return v;
  v = v == null ? '' : String(v);
  return v.length > 49000 ? v.slice(0, 49000) : v; // Sheets cell limit is 50,000 chars
}

function locate_(sh, cols, keyField, keyValue) {
  const values = sh.getDataRange().getValues();
  const labelToField = {};
  cols.forEach(c => { labelToField[c[1]] = c[0]; });
  const colOf = {};
  values[0].forEach((h, i) => { const f = labelToField[String(h).trim()]; if (f) colOf[f] = i; });
  const k = colOf[keyField];
  for (let r = 1; r < values.length; r++) {
    if (String(values[r][k]) === String(keyValue)) return { rowIndex: r + 1, row: values[r], cols: colOf };
  }
  throw new Error('Not found. Someone may have just changed the tracker. Reload and try again.');
}

function setCell_(sh, loc, field, value) {
  const c = loc.cols[field];
  if (c == null) throw new Error('Column missing from sheet: ' + field);
  sh.getRange(loc.rowIndex, c + 1).setValue(value);
  loc.row[c] = value;
}

function cleanUnit_(u) {
  const out = {};
  PLAN_COLS.forEach(c => { out[c[0]] = u[c[0]] == null ? '' : String(u[c[0]]); });
  if (!out.id) out.id = shortId_();
  return out;
}

/* ------------------------------------------------------------------ */
/* Misc                                                                 */
/* ------------------------------------------------------------------ */

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function props_() { return PropertiesService.getScriptProperties(); }
function me_() { return Session.getActiveUser().getEmail() || 'Unknown user'; }
function now_() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm'); }
function shortId_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 10); }
