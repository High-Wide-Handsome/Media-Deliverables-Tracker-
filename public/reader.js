/**
 * Sends the campaign's documents to the tracker's server function (functions/index.js),
 * which holds the Claude API key and the instructions, and gets back one row per ad unit.
 *
 * The browser turns every document into text (and scanned pages into images)
 * first, in extract.js, so only small payloads travel.
 */
var Reader = (function () {
  var MAX_TEXT = 600000;   // characters across all documents, matched on the server
  var MAX_IMAGES = 20;     // images per read, matched on the server

  var FIELDS = ['publisher', 'placement', 'ad_unit_size', 'media_type', 'length', 'platform', 'dimensions', 'ratio',
    'max_weight', 'file_format', 'build_type', 'creative_guidelines', 'cta', 'other_info', 'source_files', 'note', 'conflict_group', 'needs_confirmation'];

  function clean(u) {
    var out = {};
    FIELDS.forEach(function (f) { out[f] = u && u[f] != null ? String(u[f]) : ''; });
    out.media_type = /video/i.test(out.media_type) ? 'Video' : (/html|rich/i.test(out.media_type) || out.build_type === 'html5' ? 'HTML' : (/other|audio/i.test(out.media_type) ? 'Other' : 'Static'));
    if (['image', 'html5', 'video', 'other'].indexOf(out.build_type) < 0) out.build_type = '';
    if (['Yes', 'No', 'Unknown'].indexOf(out.cta) < 0) out.cta = 'Unknown';
    // Dimensions left blank but the plan gave a pixel size: use it.
    if (!/\d+\s*[x×X]\s*\d+/.test(out.dimensions)) {
      var m = /(\d{2,5})\s*(?:px)?\s*[x×X*]\s*(\d{2,5})/.exec(out.ad_unit_size);
      if (m) out.dimensions = m[1] + 'x' + m[2];
    }
    return out;
  }

  /**
   * docs: [{name, text, images: [jpeg data URL]}]
   * opts.signal: an AbortSignal for the Stop button. The server may still finish
   * the read it started; its answer is simply ignored.
   * Resolves {units, notes, warnings}. Rejects with an Error whose message is for the viewer.
   */
  async function read(docs, opts) {
    opts = opts || {};
    var warnings = [];
    var imageCount = 0;
    var payload = docs.map(function (d) {
      var imgs = (d.images || []).slice();
      var room = Math.max(0, MAX_IMAGES - imageCount);
      if (imgs.length > room) {
        warnings.push(d.name + ': ' + (imgs.length - room) + ' image' + (imgs.length - room === 1 ? '' : 's') + ' left out (Claude takes ' + MAX_IMAGES + ' per read).');
        imgs = imgs.slice(0, room);
      }
      imageCount += imgs.length;
      return { name: d.name, text: d.text || '', images: imgs.map(function (u) { return String(u).split(',')[1] || ''; }) };
    });
    var total = payload.reduce(function (a, d) { return a + d.text.length; }, 0);
    if (total > MAX_TEXT) {
      var sizes = docs.map(function (d) { return d.name + ' (' + Math.round((d.text || '').length / 1000) + 'k characters)'; }).join(', ');
      throw new Error('These documents are too long to read in one go: ' + sizes + '. The tracker reads up to ' +
        Math.round(MAX_TEXT / 1000) + 'k characters at a time. Remove a document or split a long spec PDF.');
    }

    // Spec pages linked from the documents: the server opens them and reads them too.
    var links = [], seenLinks = {};
    payload.forEach(function (d) {
      (d.text.match(/https?:\/\/[^\s<>"'`)\]]+/g) || []).forEach(function (u) {
        u = u.replace(/[.,;:!?]+$/, '');
        if (!seenLinks[u]) { seenLinks[u] = 1; links.push({ url: u, from: d.name }); }
      });
    });
    links = links.slice(0, 40);

    var call = firebase.app().functions(Store.region()).httpsCallable('readDocuments', { timeout: 540000 });
    var stopped = new Promise(function (_, reject) {
      if (opts.signal) opts.signal.addEventListener('abort', function () {
        reject(Object.assign(new Error('Stopped.'), { cancelled: true }));
      });
    });
    var res;
    try {
      res = await Promise.race([call({ docs: payload, links: links }), stopped]);
    } catch (e) {
      if (e && e.cancelled) throw e;
      var code = String((e && e.code) || '').replace('functions/', '');
      if (code === 'deadline-exceeded') throw new Error('Reading took too long. Try again, or read the plan and specs in smaller batches.');
      if (code === 'unavailable' || code === 'internal' && !e.message) throw new Error('Couldn\'t reach the tracker\'s reader. Check your connection and try again.');
      throw new Error((e && e.message) || 'Reading the documents failed. Try again.');
    }
    var data = res && res.data;
    if (!data || !Array.isArray(data.units)) throw new Error('The reader sent back something unexpected. Try again.');
    const issues = Array.isArray(data.issues) ? data.issues.map(x => String(x || '').trim()).filter(Boolean) : [];
    var linkReport = Array.isArray(data.links) ? data.links : [];
    return { units: data.units.map(clean), notes: String(data.notes || ''), issues: issues, links: linkReport, warnings: warnings };
  }

  return { read: read, FIELDS: FIELDS };
})();
