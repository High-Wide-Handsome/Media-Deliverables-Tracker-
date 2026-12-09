/**
 * Reads uploaded documents in the browser and turns them into what Claude
 * can take from this page: plain text, plus images for screenshots and for
 * PDF pages that have no text layer (scans).
 *
 * The libraries live in lib/ and load only when someone uploads a file (or exports Excel).
 */
var Extract = (function () {
  var MAX_TEXT = 120000;      // characters kept per document
  var MAX_SCAN_PAGES = 12;    // scanned PDF pages sent as images, per document
  var IMG_EDGE = 1568;        // longest side of an image sent to Claude
  var loaded = {};
  var XLSX_SRC = 'lib/xlsx.full.min.js';

  function load(src) {
    if (!loaded[src]) {
      loaded[src] = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = src;
        s.onload = resolve;
        s.onerror = function () { delete loaded[src]; reject(new Error('Couldn\'t load the reader for this file type. Reload the page and try again.')); };
        document.head.appendChild(s);
      });
    }
    return loaded[src];
  }

  function ext(name) { return String(name || '').toLowerCase().split('.').pop(); }

  function kindFor(name) {
    var e = ext(name);
    if (e === 'pdf') return 'pdf';
    if (['xlsx', 'xls', 'xlsm', 'ods', 'csv', 'tsv'].indexOf(e) >= 0) return 'sheet';
    if (['docx', 'txt', 'md', 'rtf'].indexOf(e) >= 0) return 'doc';
    if (['png', 'jpg', 'jpeg', 'gif', 'webp'].indexOf(e) >= 0) return 'image';
    if (e === 'doc') return 'old-word';
    return 'unsupported';
  }

  function clip(text) {
    text = String(text || '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length <= MAX_TEXT) return { text: text, note: '' };
    return { text: text.slice(0, MAX_TEXT), note: 'Only the first ' + MAX_TEXT.toLocaleString() + ' characters were read.' };
  }

  /**
   * Any image source → JPEG data URL no larger than IMG_EDGE on its long side,
   * and small enough (under ~230 KB) to store in one database document.
   */
  function toJpeg(source, w, h) {
    var edge = IMG_EDGE, quality = 0.82, url = '';
    for (var tries = 0; tries < 6; tries++) {
      var scale = Math.min(1, edge / Math.max(w, h));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * scale));
      c.height = Math.max(1, Math.round(h * scale));
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(source, 0, 0, c.width, c.height);
      url = c.toDataURL('image/jpeg', quality);
      if (url.length < 230000) return url;
      if (quality > 0.6) quality -= 0.12; else edge = Math.round(edge * 0.8);
    }
    return url;
  }

  async function readImage(file) {
    var bmp = await createImageBitmap(file);
    var url = toJpeg(bmp, bmp.width, bmp.height);
    if (bmp.close) bmp.close();
    return { text: '', images: [url], note: '' };
  }

  /** Rebuilds lines from PDF text items so tables keep their rows. */
  function pageText(content) {
    var rows = [];
    content.items.forEach(function (it) {
      if (!it.str || !it.str.trim()) return;
      var x = it.transform[4], y = it.transform[5], hgt = Math.abs(it.transform[3]) || 10;
      var row = null;
      for (var i = 0; i < rows.length; i++) {
        if (Math.abs(rows[i].y - y) <= hgt * 0.45) { row = rows[i]; break; }
      }
      if (!row) { row = { y: y, h: hgt, items: [] }; rows.push(row); }
      row.items.push({ x: x, w: it.width || 0, s: it.str });
    });
    rows.sort(function (a, b) { return b.y - a.y; });
    return rows.map(function (r) {
      r.items.sort(function (a, b) { return a.x - b.x; });
      var out = '', end = null;
      r.items.forEach(function (it) {
        if (end !== null) {
          var gap = it.x - end;
          out += gap > r.h * 1.5 ? '\t' : (gap > r.h * 0.15 ? ' ' : '');
        }
        out += it.s;
        end = it.x + it.w;
      });
      return out;
    }).join('\n');
  }

  async function readPdf(file, step) {
    await load('lib/pdf.min.js');
    var lib = window.pdfjsLib;
    lib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
    var pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    var parts = [], images = [], skipped = 0;
    for (var p = 1; p <= pdf.numPages; p++) {
      step('Reading page ' + p + ' of ' + pdf.numPages);
      var page = await pdf.getPage(p);
      var t = pageText(await page.getTextContent());
      try {
        var urls = (await page.getAnnotations()).filter(function (a) { return a.subtype === 'Link' && /^https?:\/\//i.test(a.url || ''); })
          .map(function (a) { return a.url; }).filter(function (u, i, all) { return all.indexOf(u) === i; });
        if (urls.length) t += '\nLinks on this page: ' + urls.join('  ');
      } catch (e) { /* no annotations */ }
      if (t.replace(/\s/g, '').length >= 30) {
        parts.push('--- Page ' + p + ' ---\n' + t);
      } else if (images.length < MAX_SCAN_PAGES) {
        var vp = page.getViewport({ scale: 1 });
        var scale = IMG_EDGE / Math.max(vp.width, vp.height);
        var view = page.getViewport({ scale: scale });
        var c = document.createElement('canvas');
        c.width = Math.round(view.width); c.height = Math.round(view.height);
        await page.render({ canvasContext: c.getContext('2d'), viewport: view, background: '#ffffff' }).promise;
        images.push(toJpeg(c, c.width, c.height));
        parts.push('--- Page ' + p + ' --- (scanned page, sent as image ' + images.length + ')');
      } else {
        skipped++;
      }
      page.cleanup();
    }
    pdf.destroy();
    var r = clip(parts.join('\n\n'));
    if (skipped) r.note = [r.note, skipped + ' scanned page' + (skipped === 1 ? ' was' : 's were') + ' skipped (limit ' + MAX_SCAN_PAGES + ').'].filter(Boolean).join(' ');
    return { text: r.text, images: images, note: r.note, pages: pdf.numPages };
  }

  async function readSheet(file) {
    var e = ext(file.name);
    if (e === 'csv' || e === 'tsv') {
      var r0 = clip(await file.text());
      return { text: r0.text, images: [], note: r0.note };
    }
    await load(XLSX_SRC);
    var wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
    var hidden = {};
    ((wb.Workbook && wb.Workbook.Sheets) || []).forEach(function (s) { if (s.Hidden) hidden[s.name] = true; });
    var tabs = wb.SheetNames.filter(function (n) { return !hidden[n]; }).map(function (n) {
      var tsv = XLSX.utils.sheet_to_csv(wb.Sheets[n], { FS: '\t', blankrows: false, strip: true });
      tsv = tsv.split('\n').filter(function (l) { return l.replace(/\t/g, '').trim(); }).join('\n');
      // Links hidden behind cell text ("Specs here") are listed under the tab.
      var ws = wb.Sheets[n], links = [];
      Object.keys(ws).forEach(function (ref) {
        var c = ws[ref];
        if (ref.charAt(0) !== '!' && c && c.l && /^https?:\/\//i.test(c.l.Target || '')) links.push(String(c.w || c.v || '').trim() + ' → ' + c.l.Target);
      });
      if (links.length) tsv += '\n--- Links in this tab ---\n' + links.join('\n');
      return '--- Tab: ' + n + ' ---\n' + tsv;
    });
    var r = clip(tabs.join('\n\n'));
    return { text: r.text, images: [], note: r.note };
  }

  async function readDoc(file) {
    var e = ext(file.name);
    if (e !== 'docx') {
      var r0 = clip(await file.text());
      return { text: r0.text, images: [], note: r0.note };
    }
    await load('lib/mammoth.browser.min.js');
    var res = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
    var dom = new DOMParser().parseFromString(res.value, 'text/html');
    var lines = [];
    // Word links keep their address: "Spec sheet (https://…)".
    Array.prototype.forEach.call(dom.querySelectorAll('a[href]'), function (a) {
      var href = a.getAttribute('href') || '', label = a.textContent.trim();
      if (/^https?:\/\//i.test(href) && label !== href) a.textContent = label + ' (' + href + ')';
    });
    function walk(node) {
      Array.prototype.forEach.call(node.children, function (el) {
        var tag = el.tagName.toLowerCase();
        if (tag === 'table') {
          Array.prototype.forEach.call(el.querySelectorAll('tr'), function (tr) {
            lines.push(Array.prototype.map.call(tr.children, function (td) {
              return td.textContent.replace(/\s+/g, ' ').trim();
            }).join('\t'));
          });
          lines.push('');
        } else if (/^(p|h[1-6]|li)$/.test(tag)) {
          lines.push((tag === 'li' ? '- ' : '') + el.textContent.replace(/\s+/g, ' ').trim());
        } else {
          walk(el);
        }
      });
    }
    walk(dom.body);
    var r = clip(lines.join('\n'));
    return { text: r.text, images: [], note: r.note };
  }

  /**
   * Read one file. step(msg) reports progress.
   * Resolves {kind, text, images: [jpeg data URLs], note}.
   */
  async function read(file, step) {
    step = step || function () {};
    var kind = kindFor(file.name);
    if (kind === 'old-word') throw new Error(file.name + ': old Word (.doc) files can\'t be read here. Save it as .docx or PDF and upload that.');
    if (kind === 'unsupported') throw new Error(file.name + ': this file type isn\'t supported. Use PDF, Excel, CSV, Word (.docx) or an image.');
    var out;
    if (kind === 'pdf') out = await readPdf(file, step);
    else if (kind === 'sheet') out = await readSheet(file);
    else if (kind === 'doc') out = await readDoc(file);
    else out = await readImage(file);
    out.kind = kind;
    if (!out.text && !out.images.length) throw new Error(file.name + ': no text or images found in this file.');
    return out;
  }

  return { read: read, kindFor: kindFor, load: load, XLSX_SRC: XLSX_SRC };
})();
