/**
 * HWH Media Tracker — server side (Firebase Cloud Functions).
 *
 * One function, readDocuments, called from the page (public/reader.js). It checks the
 * caller is signed in with an HWH Google account, sends the documents' text and
 * images to Claude with the instructions in instructions.js, and returns the ad units.
 * The Claude API key never reaches the browser.
 *
 * Settings (see the README):
 *   ANTHROPIC_API_KEY  secret, set with: firebase functions:secrets:set ANTHROPIC_API_KEY
 *   ALLOWED_DOMAIN     the HWH email domain (written to functions/.env by the deploy workflow)
 *   CLAUDE_MODEL       optional, defaults to claude-sonnet-5-5
 */
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret, defineString } = require('firebase-functions/params');
const AnthropicModule = require('@anthropic-ai/sdk');
const INSTRUCTIONS = require('./instructions');
const { fetchLinks } = require('./links');

const Anthropic = AnthropicModule.default || AnthropicModule;
const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');
const ALLOWED_DOMAIN = defineString('ALLOWED_DOMAIN');
const CLAUDE_MODEL = defineString('CLAUDE_MODEL', { default: 'claude-sonnet-5-5' });

const MAX_DOCS = 30;
const MAX_TEXT = 600000;          // characters across all documents (matches public/reader.js)
const MAX_IMAGES = 20;
const MAX_IMAGE_B64 = 400000;     // per image, base64 characters
const MAX_OUTPUT_TOKENS = 32000;

const FIELDS = ['publisher', 'placement', 'ad_unit_size', 'media_type', 'length', 'platform', 'dimensions', 'ratio',
  'max_weight', 'file_format', 'build_type', 'creative_guidelines', 'cta', 'other_info', 'source_files', 'note', 'conflict_group', 'needs_confirmation', 'campaign', 'due_date'];

/** Only verified HWH Google accounts may spend the API key. */
function checkAccess(auth, domain) {
  if (!auth || !auth.token) throw new HttpsError('unauthenticated', 'Sign in with your HWH Google account first.');
  const email = String(auth.token.email || '').toLowerCase();
  const want = String(domain || '').toLowerCase().trim();
  if (!want) throw new HttpsError('failed-precondition', 'The tracker\'s HWH email domain isn\'t set. See the README.');
  if (!auth.token.email_verified || email.split('@')[1] !== want) {
    throw new HttpsError('permission-denied', 'Only HWH accounts (@' + want + ') can read documents.');
  }
}

/** Validates the page's payload and turns it into Claude message content. */
function buildContent(docs) {
  if (!Array.isArray(docs) || !docs.length) throw new HttpsError('invalid-argument', 'There are no documents to read.');
  if (docs.length > MAX_DOCS) throw new HttpsError('invalid-argument', 'Too many documents at once (' + MAX_DOCS + ' max).');
  let chars = 0, images = 0, n = 0;
  const content = [];
  for (const d of docs) {
    const name = String((d && d.name) || 'Untitled').slice(0, 200);
    const text = String((d && d.text) || '');
    const imgs = Array.isArray(d && d.images) ? d.images : [];
    chars += text.length;
    images += imgs.length;
    if (chars > MAX_TEXT) throw new HttpsError('invalid-argument', 'These documents are too long to read in one go. Remove a document or split a long spec PDF.');
    if (images > MAX_IMAGES) throw new HttpsError('invalid-argument', 'Too many images in one read (' + MAX_IMAGES + ' max).');
    let note = '';
    if (imgs.length) note = '\n[Images ' + (n + 1) + (imgs.length > 1 ? '–' + (n + imgs.length) : '') + ' belong to this document.]';
    content.push({ type: 'text', text: '=== Document: ' + name + ' ===' + note + '\n' + (text || '(no text)') });
    for (const b64 of imgs) {
      const data = String(b64 || '');
      if (!data || data.length > MAX_IMAGE_B64 || !/^[A-Za-z0-9+/=]+$/.test(data)) throw new HttpsError('invalid-argument', 'One of the images couldn\'t be used. Remove it and try again.');
      n++;
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: data } });
    }
  }
  content.push({
    type: 'text',
    text: 'Documents provided: ' + docs.map(d => '"' + String((d && d.name) || 'Untitled').slice(0, 200) + '"').join(', ') +
      '.\nExtract every ad unit, following your instructions.'
  });
  return content;
}

/** Reads the one JSON object out of Claude's reply: whole, fenced, or first { to last }. */
function parseReply(text) {
  const tries = [text];
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  if (fence) tries.push(fence[1]);
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(text.slice(a, b + 1));
  for (const t of tries) {
    try { const v = JSON.parse(t); if (v && typeof v === 'object') return v; } catch (e) { /* next */ }
  }
  return null;
}

function cleanUnit(u) {
  const out = {};
  FIELDS.forEach(f => { out[f] = u && u[f] != null ? String(u[f]) : ''; });
  return out;
}

/** Turns API failures into messages the team can act on. */
function apiError(e) {
  const status = e && e.status;
  if (status === 401 || status === 403) return new HttpsError('failed-precondition', 'The Claude API key was rejected. Whoever set up the tracker needs to check ANTHROPIC_API_KEY.');
  if (status === 400 && /credit|billing|balance/i.test(String(e.message))) return new HttpsError('failed-precondition', 'The Claude API account is out of credit. Add credit in the Claude Console, then try again.');
  if (status === 413 || (status === 400 && /too long|too large|context/i.test(String(e.message)))) return new HttpsError('invalid-argument', 'These documents are too large to read in one go. Remove a document or split a long spec PDF.');
  if (status === 429 || status === 529 || status >= 500) return new HttpsError('resource-exhausted', 'Claude is busy right now. Wait a minute and try again.');
  return new HttpsError('internal', 'Reading the documents failed. Try again.');
}

/** The work, separated from the Firebase wrapper so it can be tested. */
async function readDocumentsImpl(data, auth, deps) {
  checkAccess(auth, deps.domain);
  const content = buildContent(data && data.docs);

  // Spec pages linked from the documents: open them and read them alongside.
  const linkResults = data && Array.isArray(data.links) && data.links.length ? await fetchLinks(data.links, deps.linkDeps) : [];
  const pages = linkResults.filter(l => l.ok).map(l => ({
    type: 'text',
    text: '=== Linked page: ' + (l.title ? l.title + ' (' + l.url + ')' : l.url) + (l.from ? ', linked from ' + l.from : '') + ' ===\n' + l.text
  }));
  if (pages.length) content.splice(content.length - 1, 0, ...pages);
  const linkReport = linkResults.map(l => ({ url: l.url, from: l.from, ok: l.ok, title: l.title || '', reason: l.reason || '', cut: !!l.cut }));
  const client = deps.client || new Anthropic({ apiKey: deps.apiKey });
  let msg;
  try {
    msg = await client.messages.stream({
      model: deps.model || 'claude-sonnet-5-5',
      max_tokens: MAX_OUTPUT_TOKENS,
      system: INSTRUCTIONS,
      messages: [{ role: 'user', content: content }]
    }).finalMessage();
  } catch (e) {
    console.error('Claude API error', e && e.status, e && e.message);
    throw apiError(e);
  }
  if (msg.stop_reason === 'refusal') throw new HttpsError('failed-precondition', 'Claude declined to read these documents. Check that the uploads are the media plan and specs.');
  if (msg.stop_reason === 'max_tokens') throw new HttpsError('resource-exhausted', 'This plan has more units than fit in one read. Read the plan and specs in smaller batches.');
  const text = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
  const parsed = parseReply(text);
  if (!parsed || !Array.isArray(parsed.units)) {
    console.error('Unparseable reply', text.slice(0, 500));
    throw new HttpsError('internal', 'Claude\'s answer couldn\'t be read. Try again.');
  }
  const issues = Array.isArray(parsed.issues) ? parsed.issues.map(x => String(x || '').trim()).filter(Boolean).slice(0, 100) : [];
  return { notes: String(parsed.notes || ''), issues: issues, units: parsed.units.map(cleanUnit), links: linkReport };
}

exports.readDocuments = onCall({
  secrets: [ANTHROPIC_API_KEY],
  timeoutSeconds: 540,
  memory: '512MiB',
  maxInstances: 10
}, (request) => readDocumentsImpl(request.data, request.auth, {
  domain: ALLOWED_DOMAIN.value(),
  apiKey: ANTHROPIC_API_KEY.value(),
  model: CLAUDE_MODEL.value()
}));

exports._test = { checkAccess, buildContent, parseReply, readDocumentsImpl };
