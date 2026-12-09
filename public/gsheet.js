/**
 * Google Sheets: reading a linked media plan, and the shared helper for calling Google's APIs.
 *
 * A pasted Google Sheet becomes a document like an uploaded Excel file: every
 * visible tab as tab-separated text. The campaign keeps the link, so each new
 * read fetches the sheet's latest version. Reading uses the signed-in person's
 * own Google access (read-only), so they need at least view access to the sheet.
 */
var GSheet = (function () {
  var MAX_TEXT = 120000;
  var API = 'https://sheets.googleapis.com/v4/spreadsheets';

  /** Calls a Google API with an access token; throws {status, message} on failure. */
  async function api(token, method, url, body) {
    var res = await fetch(url, {
      method: method,
      headers: Object.assign({ Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw { status: res.status, message: (data.error && data.error.message) || res.statusText };
    return data;
  }

  /** The spreadsheet ID from a Google Sheets link (or a bare ID); '' if it isn't one. */
  function idFrom(link) {
    var s = String(link || '').trim();
    var m = /\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/.exec(s);
    if (m) return m[1];
    return /^[A-Za-z0-9_-]{30,}$/.test(s) ? s : '';
  }

  function quoteTab(t) { return "'" + String(t).replace(/'/g, "''") + "'"; }

  /** Friendly message for a failed Sheets call. */
  function problem(e) {
    var st = e && e.status;
    var msg = String((e && e.message) || '');
    if (st === 401) return Object.assign(new Error('Google\'s permission expired. Try again.'), { expired: true });
    if (st === 403 && /has not been used|disabled/i.test(msg)) return new Error('The Google Sheets API isn\'t turned on for this tracker\'s Google Cloud project. Ask whoever set it up (see the README).');
    if (st === 403) return new Error('You don\'t have access to that Google Sheet. Ask its owner to share it with you, then try again.');
    if (st === 404) return new Error('That Google Sheet wasn\'t found. Check the link.');
    if (st === 400 && /not supported for this document/i.test(msg)) return new Error('That link is an Excel file stored in Drive, not a Google Sheet. Open it and use File → Save as Google Sheets, or download it and upload the file.');
    return new Error('Couldn\'t read the Google Sheet' + (msg ? ': ' + msg : '.'));
  }

  /** Reads every visible tab. Resolves {name, text, note, link}. */
  async function read(token, id) {
    var meta, vals;
    try {
      meta = await api(token, 'GET', API + '/' + encodeURIComponent(id) + '?fields=properties.title,sheets.properties(title,hidden)');
      var tabs = (meta.sheets || []).map(function (s) { return s.properties; }).filter(function (p) { return !p.hidden; }).map(function (p) { return p.title; });
      if (!tabs.length) throw { status: 0, message: 'it has no visible tabs' };
      var qs = tabs.map(function (t) { return 'ranges=' + encodeURIComponent(quoteTab(t)); }).join('&');
      vals = await api(token, 'GET', API + '/' + encodeURIComponent(id) + '/values:batchGet?' + qs + '&valueRenderOption=FORMATTED_VALUE&majorDimension=ROWS');
    } catch (e) { throw problem(e); }
    var text = (vals.valueRanges || []).map(function (r, i) {
      var title = (meta.sheets.filter(function (s) { return !s.properties.hidden; })[i] || {}).properties.title;
      var rows = (r.values || []).map(function (row) {
        return row.map(function (c) { return String(c == null ? '' : c).replace(/\s*\n\s*/g, ' / '); }).join('\t').replace(/\t+$/, '');
      }).filter(function (l) { return l.replace(/\t/g, '').trim(); });
      return '--- Tab: ' + title + ' ---\n' + rows.join('\n');
    }).join('\n\n');
    // Links hidden behind cell text, listed per tab (best effort: skipped if Google refuses).
    try {
      var hl = await api(token, 'GET', API + '/' + encodeURIComponent(id) + '?fields=sheets(properties(title,hidden),data(rowData(values(hyperlink,formattedValue))))');
      var extra = (hl.sheets || []).filter(function (sh) { return !sh.properties.hidden; }).map(function (sh) {
        var found = [];
        (sh.data || []).forEach(function (d) { (d.rowData || []).forEach(function (row) { (row.values || []).forEach(function (v) {
          if (v && /^https?:\/\//i.test(v.hyperlink || '')) found.push(String(v.formattedValue || '').trim() + ' → ' + v.hyperlink);
        }); }); });
        return found.length ? '--- Links in tab ' + sh.properties.title + ' ---\n' + found.join('\n') : '';
      }).filter(Boolean).join('\n\n');
      if (extra) text += '\n\n' + extra;
    } catch (e) { /* links are a bonus */ }
    var note = '';
    if (text.length > MAX_TEXT) { text = text.slice(0, MAX_TEXT); note = 'Only the first ' + MAX_TEXT.toLocaleString() + ' characters were read.'; }
    if (!text.replace(/--- Tab: .* ---/g, '').trim()) throw new Error('That Google Sheet looks empty.');
    return { name: (meta.properties && meta.properties.title) || 'Google Sheet', text: text, note: note, link: 'https://docs.google.com/spreadsheets/d/' + id + '/edit' };
  }

  return { api: api, idFrom: idFrom, read: read };
})();
