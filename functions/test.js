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
  // Linked spec pages.
  const fs = require('fs');
  const { fetchLinks, isPrivateIp } = require('./links');
  const pdfBytes = fs.readFileSync(__dirname + '/../tests/docs/ESPN Specs.pdf');
  const pages = {
    'https://specs.example.com/mrec': () => new Response('<html><head><title>MREC specs</title></head><body><h1>MREC</h1><table><tr><th>Size</th><th>Weight</th></tr><tr><td>300x250</td><td>150KB</td></tr></table><p>Formats: JPG, PNG, GIF. Headline 40 characters max.</p></body></html>', { headers: { 'content-type': 'text/html' } }),
    'https://specs.example.com/espn.pdf': () => new Response(pdfBytes, { headers: { 'content-type': 'application/pdf' } }),
    'https://specs.example.com/old': () => new Response('', { status: 301, headers: { location: 'https://specs.example.com/mrec' } }),
    'https://specs.example.com/sneaky': () => new Response('', { status: 302, headers: { location: 'http://internal.example.com/' } }),
    'https://portal.example.com/specs': () => new Response('login', { status: 403 })
  };
  const linkDeps = {
    lookup: async (host) => [{ address: host === 'internal.example.com' ? '10.0.0.5' : '93.184.216.34' }],
    fetch: async (url) => { if (!pages[url]) throw new Error('no route ' + url); return pages[url](); }
  };
  assert.ok(isPrivateIp('169.254.169.254') && isPrivateIp('10.1.2.3') && isPrivateIp('::1') && !isPrivateIp('93.184.216.34'));
  const lr = await fetchLinks([
    { url: 'https://specs.example.com/mrec', from: 'Plan.xlsx' }, { url: 'https://specs.example.com/espn.pdf' },
    { url: 'https://specs.example.com/old' }, { url: 'https://specs.example.com/sneaky' }, { url: 'https://portal.example.com/specs' },
    { url: 'http://169.254.169.254/computeMetadata' }, { url: 'ftp://x.example.com/a' }, { url: 'https://specs.example.com/mrec' }
  ], linkDeps);
  const byUrl = Object.fromEntries(lr.map(r => [r.url, r]));
  assert.strictEqual(lr.length, 7, 'duplicates are opened once');
  assert.ok(byUrl['https://specs.example.com/mrec'].ok && /300x250\s+150KB/.test(byUrl['https://specs.example.com/mrec'].text) && byUrl['https://specs.example.com/mrec'].title === 'MREC specs');
  assert.ok(byUrl['https://specs.example.com/espn.pdf'].ok && /Headline: 40 characters max/.test(byUrl['https://specs.example.com/espn.pdf'].text), 'PDF text read');
  assert.ok(byUrl['https://specs.example.com/old'].ok, 'redirect followed');
  assert.strictEqual(byUrl['https://specs.example.com/sneaky'].reason, 'private address');
  assert.match(byUrl['https://portal.example.com/specs'].reason, /login/);
  assert.strictEqual(byUrl['http://169.254.169.254/computeMetadata'].reason, 'private address');
  assert.strictEqual(byUrl['ftp://x.example.com/a'].reason, 'not a web address');
  // Wired into a read: pages go to Claude, a report comes back without page text.
  const r2 = await readDocumentsImpl({ docs, links: [{ url: 'https://specs.example.com/mrec', from: 'Plan.xlsx' }, { url: 'https://portal.example.com/specs', from: 'Plan.xlsx' }] }, hwh,
    Object.assign(deps(fake('{"notes":"","units":[]}')), { linkDeps }));
  const sent = fake.last.messages[0].content.map(b => b.text || '').join('\n');
  assert.ok(sent.includes('=== Linked page: MREC specs (https://specs.example.com/mrec), linked from Plan.xlsx ==='));
  assert.ok(sent.indexOf('Linked page') < sent.indexOf('Documents provided'));
  assert.deepStrictEqual(r2.links.map(l => [l.ok, l.reason]), [[true, ''], [false, 'needs a login or blocks automated visits']]);
  assert.ok(!('text' in r2.links[0]));

  // Parser edge: one sentence around the JSON.
  assert.deepStrictEqual(parseReply('Sure. {"units":[]} Done.'), { units: [] });
  console.log('All server tests passed.');
})().catch(e => { console.error(e); process.exit(1); });
