/** Checks the server function's rules with a stand-in for Claude. Run: npm test */
const assert = require('assert');
const { _test } = require('./index');
const { readDocumentsImpl, parseReply } = _test;

const hwh = { token: { email: 'stef@hwh.example', email_verified: true } };
const fake = (reply, stop) => ({
  calls: [],
  messages: {
    stream(req) { fake.last = req; return { finalMessage: async () => ({ stop_reason: stop || 'end_turn', content: [{ type: 'text', text: reply }] }) }; }
  }
});
const deps = (client) => ({ domain: 'hwh.example', client, model: 'claude-sonnet-5-5' });
const docs = [{ name: 'Plan.xlsx', text: '--- Tab: Plan ---\nESPN\tMREC\t300x250', images: [] },
  { name: 'Scan.pdf', text: '--- Page 1 --- (scanned page, sent as image 1)', images: ['QUJD'] }];

(async () => {
  // Signed-out, wrong domain and unverified callers are refused.
  for (const auth of [null, { token: { email: 'x@gmail.com', email_verified: true } }, { token: { email: 'x@hwh.example', email_verified: false } }]) {
    await assert.rejects(readDocumentsImpl({ docs }, auth, deps(fake('{}'))), e => ['unauthenticated', 'permission-denied'].includes(e.code));
  }
  // A good read: content is built in order, images labelled, units cleaned.
  const reply = 'Here you go:\n```json\n{"notes":"ok","issues":["ESPN · MREC: check weight", ""],"units":[{"publisher":"ESPN","ad_unit_size":"300x250","extra":"x"}]}\n```';
  const r = await readDocumentsImpl({ docs }, hwh, deps(fake(reply)));
  assert.strictEqual(r.notes, 'ok');
  assert.deepStrictEqual(r.issues, ['ESPN · MREC: check weight']);
  assert.strictEqual(r.units.length, 1);
  assert.strictEqual(r.units[0].publisher, 'ESPN');
  assert.strictEqual(r.units[0].placement, '');
  assert.ok(!('extra' in r.units[0]));
  const c = fake.last.messages[0].content;
  assert.deepStrictEqual(c.map(b => b.type), ['text', 'text', 'image', 'text']);
  assert.ok(c[1].text.includes('[Images 1 belong to this document.]'));
  assert.strictEqual(fake.last.model, 'claude-sonnet-5-5');
  assert.ok(fake.last.system.includes('High Wide & Handsome'));
  // Limits and bad input.
  await assert.rejects(readDocumentsImpl({ docs: [{ name: 'Big', text: 'x'.repeat(600001) }] }, hwh, deps(fake('{}'))), /too long/);
  await assert.rejects(readDocumentsImpl({ docs: [{ name: 'Bad', text: '', images: ['<script>'] }] }, hwh, deps(fake('{}'))), /images/);
  await assert.rejects(readDocumentsImpl({ docs: [] }, hwh, deps(fake('{}'))), /no documents/);
  // Claude outcomes.
  await assert.rejects(readDocumentsImpl({ docs }, hwh, deps(fake('', 'refusal'))), /declined/);
  await assert.rejects(readDocumentsImpl({ docs }, hwh, deps(fake('{"units":[', 'max_tokens'))), /smaller batches/);
  await assert.rejects(readDocumentsImpl({ docs }, hwh, deps(fake('no json here'))), /couldn't be read/);
  const failing = { messages: { stream() { return { finalMessage: async () => { throw Object.assign(new Error('bad key'), { status: 401 }); } }; } } };
  await assert.rejects(readDocumentsImpl({ docs }, hwh, deps(failing)), /API key was rejected/);
  // Parser edge: one sentence around the JSON.
  assert.deepStrictEqual(parseReply('Sure. {"units":[]} Done.'), { units: [] });
  console.log('All server tests passed.');
})().catch(e => { console.error(e); process.exit(1); });
