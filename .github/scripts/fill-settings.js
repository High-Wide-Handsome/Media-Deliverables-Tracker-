/**
 * Runs in the deploy workflow before `firebase deploy`. Fills the placeholders in
 * public/config.js and firestore.rules, and writes functions/.env, from the
 * repository variables HWH_DOMAIN and FIREBASE_WEB_CONFIG.
 *
 * FIREBASE_WEB_CONFIG may be pasted as JSON or exactly as Firebase console shows it
 * (`const firebaseConfig = { apiKey: "...", ... };`).
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', '..');

function fail(msg) { console.error('::error::' + msg); process.exit(1); }

const domain = String(process.env.HWH_DOMAIN || '').trim().toLowerCase().replace(/^@/, '');
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) fail('HWH_DOMAIN should look like hwh.example (no @, no spaces). Got: "' + domain + '"');

const rawConfig = String(process.env.FIREBASE_WEB_CONFIG || '');
const a = rawConfig.indexOf('{'), b = rawConfig.lastIndexOf('}');
if (a < 0 || b < a) fail('FIREBASE_WEB_CONFIG should be the firebaseConfig object from Firebase console → Project settings → Your apps.');
const objText = rawConfig.slice(a, b + 1);
let web;
try { web = JSON.parse(objText); } catch (e) {
  // The console shows a JavaScript object (unquoted keys). Quote the keys, then parse.
  try { web = JSON.parse(objText.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":').replace(/,\s*}/g, '}')); }
  catch (e2) { fail('Couldn\'t read FIREBASE_WEB_CONFIG. Paste the firebaseConfig object from Firebase console.'); }
}
for (const k of ['apiKey', 'authDomain', 'projectId', 'appId']) {
  if (!web[k]) fail('FIREBASE_WEB_CONFIG is missing "' + k + '".');
}
if (process.env.FIREBASE_PROJECT_ID && web.projectId !== process.env.FIREBASE_PROJECT_ID) {
  fail('FIREBASE_PROJECT_ID (' + process.env.FIREBASE_PROJECT_ID + ') doesn\'t match the projectId in FIREBASE_WEB_CONFIG (' + web.projectId + ').');
}

function fill(file, pairs) {
  const p = path.join(root, file);
  let s = fs.readFileSync(p, 'utf8');
  for (const [from, to] of pairs) {
    if (!s.includes(from)) fail(file + ' no longer contains ' + from);
    s = s.split(from).join(to);
  }
  fs.writeFileSync(p, s);
  console.log('Filled ' + file);
}

fill('public/config.js', [["'__FIREBASE_WEB_CONFIG__'", JSON.stringify(web)], ['__HWH_DOMAIN__', domain]]);
fill('firestore.rules', [['__HWH_DOMAIN__', domain]]);
fs.writeFileSync(path.join(root, 'functions', '.env'), 'ALLOWED_DOMAIN=' + domain + '\n');
console.log('Wrote functions/.env');
