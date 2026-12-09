/**
 * Opens spec pages linked from a campaign's documents and turns them into text for Claude.
 *
 * Safety: only public http(s) addresses are opened. Anything that resolves to a private,
 * loopback or cloud-internal address is refused, redirects are followed by hand (up to 3)
 * and re-checked, and each page is capped in time and size.
 */
const dns = require('dns').promises;
const net = require('net');
const { convert } = require('html-to-text');

const MAX_LINKS = 15;
const TIMEOUT_MS = 15000;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_CHARS_PER_PAGE = 60000;
const MAX_CHARS_TOTAL = 200000;

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') ||
    v.startsWith('fea') || v.startsWith('feb') || v.startsWith('ff');
}

/** Throws a short reason when the address isn't safe to open. */
async function checkUrl(raw, lookup) {
  let u;
  try { u = new URL(raw); } catch (e) { throw new Error('not a web address'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('not a web address');
  if (u.username || u.password) throw new Error('address includes a login');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host === 'metadata') throw new Error('private address');
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => { throw new Error('site not found'); });
  if (!addrs.length || addrs.some(a => isPrivateIp(a.address))) throw new Error('private address');
  return u;
}

async function readBody(res, limit) {
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (!reader) return Buffer.from(await res.arrayBuffer());
  const chunks = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) { try { await reader.cancel(); } catch (e) { /* ignore */ } throw new Error('page is too large'); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function htmlToText(html) {
  return convert(html, {
    wordwrap: false,
    selectors: [
      { selector: 'table', format: 'dataTable', options: { colSpacing: 2, maxColumnWidth: 300, uppercaseHeaderCells: false } },
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'skip' },
      { selector: 'nav', format: 'skip' },
      { selector: 'footer', format: 'skip' },
      { selector: 'h1', options: { uppercase: false } },
      { selector: 'h2', options: { uppercase: false } },
      { selector: 'h3', options: { uppercase: false } }
    ]
  }).replace(/\n{3,}/g, '\n\n').trim();
}

async function pdfToText(buf) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  return (Array.isArray(text) ? text : [text]).map((t, i) => '--- Page ' + (i + 1) + ' ---\n' + t).join('\n\n');
}

/** Opens one link. Resolves {url, ok, title, text, reason}. */
async function fetchOne(link, deps) {
  const fetchImpl = deps.fetch || fetch;
  const lookup = deps.lookup || dns.lookup;
  let url = String(link.url || '').trim();
  try {
    let res;
    for (let hop = 0; ; hop++) {
      await checkUrl(url, lookup);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
      try {
        res = await fetchImpl(url, {
          redirect: 'manual', signal: ctl.signal,
          headers: { 'User-Agent': 'HWH-Media-Tracker/1.0 (reads ad spec pages linked from media plans)', Accept: 'text/html,application/pdf,text/plain;q=0.9,*/*;q=0.5' }
        });
      } catch (e) {
        throw new Error(e && e.name === 'AbortError' ? 'took too long to load' : 'couldn\'t connect');
      } finally { clearTimeout(timer); }
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        if (hop >= 3) throw new Error('too many redirects');
        url = new URL(res.headers.get('location'), url).toString();
        continue;
      }
      break;
    }
    if (res.status === 401 || res.status === 403) throw new Error('needs a login or blocks automated visits');
    if (res.status === 404) throw new Error('page not found');
    if (!res.ok) throw new Error('site answered ' + res.status);
    const type = String(res.headers.get('content-type') || '').toLowerCase();
    const buf = await readBody(res, MAX_BYTES);
    let text = '', title = '';
    if (type.includes('pdf') || buf.slice(0, 5).toString() === '%PDF-') {
      text = await pdfToText(buf);
    } else if (type.includes('html') || type === '') {
      const html = buf.toString('utf8');
      const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
      title = m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 200) : '';
      text = htmlToText(html);
    } else if (type.startsWith('text/') || type.includes('csv') || type.includes('json')) {
      text = buf.toString('utf8');
    } else {
      throw new Error('not a page or PDF the reader understands');
    }
    text = text.trim();
    if (text.replace(/\s/g, '').length < 40) throw new Error('page came back empty (it may need a login or build its content in the browser)');
    return { url: link.url, from: link.from || '', ok: true, title: title, text: text.slice(0, MAX_CHARS_PER_PAGE), cut: text.length > MAX_CHARS_PER_PAGE };
  } catch (e) {
    return { url: link.url, from: link.from || '', ok: false, reason: (e && e.message) || 'couldn\'t be read' };
  }
}

/** Opens up to MAX_LINKS links in parallel; keeps total text under MAX_CHARS_TOTAL. */
async function fetchLinks(links, deps) {
  deps = deps || {};
  const seen = new Set();
  const list = (Array.isArray(links) ? links : []).filter(l => {
    const k = String((l && l.url) || '').trim();
    if (!k || seen.has(k)) return false;
    seen.add(k); return true;
  });
  const take = list.slice(0, MAX_LINKS);
  const results = await Promise.all(take.map(l => fetchOne(l, deps)));
  let budget = MAX_CHARS_TOTAL;
  results.forEach(r => {
    if (!r.ok) return;
    if (budget <= 0) { r.ok = false; r.reason = 'skipped: the linked pages together were too long'; delete r.text; return; }
    if (r.text.length > budget) { r.text = r.text.slice(0, budget); r.cut = true; }
    budget -= r.text.length;
  });
  list.slice(MAX_LINKS).forEach(l => results.push({ url: l.url, from: l.from || '', ok: false, reason: 'skipped: only ' + MAX_LINKS + ' links are opened per read' }));
  return results;
}

module.exports = { fetchLinks, checkUrl, isPrivateIp, htmlToText, MAX_LINKS };
