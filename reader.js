/**
 * Sends the campaign's documents to Claude and gets back one row per ad unit.
 *
 * Runs on the signed-in viewer's own Claude account through the page's
 * `sample` capability, so there is no API key to manage. Claude only
 * receives text and images from a page, which is why extract.js turns
 * every document into text (and scanned pages into images) first.
 */
var Reader = (function () {
  var INSTRUCTIONS = [
    'You turn advertising media plans and publisher spec sheets into a clean list of ad units for High Wide & Handsome (HWH), a creative agency. The production team builds every unit from your list, so accuracy matters more than completeness of optional fields.',
    '',
    'You will receive one or more documents. Media plans say which placements are running on which publishers. Spec sheets give the technical requirements for each placement. Layouts vary widely. Spreadsheets arrive as tab-separated text, one "--- Tab: name ---" section per tab. PDFs arrive as text, one "--- Page n ---" section per page; scanned pages arrive as images, in the order they are mentioned. Join the documents: for each placement on the plan, find its specs in the spec documents by publisher and placement name or size.',
    '',
    'Return one unit per distinct deliverable on the plan: one per publisher × placement × size × video length.',
    '- If a placement accepts several sizes and the plan buys them all (or does not say), return one unit per size.',
    '- If the same placement repeats across flight lines or dates with identical specs, return it once.',
    '- If spec sheets describe placements that are not on the plan, leave them out. If no media plan was provided, return every unit the spec sheets describe.',
    '- Do not merge different placements that share a size. The app does its own merging.',
    '',
    'Field rules:',
    '- publisher: the publisher or platform selling the placement.',
    '- placement: the placement or line-item name from the plan.',
    '- ad_unit_size: the size the plan names, in pixels as WIDTHxHEIGHT (e.g. 300x250).',
    '- dimensions: the pixel size of the file to deliver, as WIDTHxHEIGHT. Usually equals ad_unit_size; differs when the spec asks for e.g. 2x retina or a specific video resolution. If only a ratio is given, leave it empty.',
    '- media_type: "Static" (image or HTML5) or "Video".',
    '- length: video duration written like :06, :15, :30 (1:00 for a minute). Empty for static.',
    '- platform: where it is seen, e.g. Desktop, Mobile, CTV, Desktop / Mobile.',
    '- ratio: as written, e.g. 1:1, 16:9, 9:16, 4:5. Only when the documents state it.',
    '- max_weight: the file size limit with its unit, e.g. 150KB, 10MB, 1GB.',
    '- file_format: accepted formats as listed, e.g. "JPG, PNG, GIF" or "MP4, MOV".',
    '- build_type: what the team will build: "image" for JPG/PNG/GIF, "html5" for HTML5/rich media, "video" for video, "other" if none fit. If a placement accepts both image and HTML5 and the plan does not call for rich media or animation, choose "image".',
    '- creative_guidelines: one guideline per line. Copy limits (e.g. "Headline: 40 characters max"), safe zones, logo and branding rules, audio and caption rules, end-card rules, animation length and loop limits.',
    '- cta: "Yes" if the creative itself must include a call to action. "No" if the spec says no CTA in the creative or the platform adds its own button. "Unknown" if not stated.',
    '- other_info: anything else the team needs, one item per line: frame rate, bitrate, audio specs, click-through or tracking requirements, flight dates, due dates.',
    '- source_files: names of the documents this unit came from, comma-separated.',
    '- note: a short note on anything ambiguous or inferred; empty if none.',
    '',
    'Never invent a value. If a spec is not in the documents, use "" (or "Unknown" for cta).',
    '',
    'notes: a short summary for the person who uploaded the documents: documents you could not read, placements on the plan with no matching specs, and conflicts between documents. Empty if none.',
    '',
    'Reply with only one JSON object, no other text:',
    '{"notes": "...", "units": [{"publisher": "", "placement": "", "ad_unit_size": "", "media_type": "Static", "length": "", "platform": "", "dimensions": "", "ratio": "", "max_weight": "", "file_format": "", "build_type": "image", "creative_guidelines": "", "cta": "Unknown", "other_info": "", "source_files": "", "note": ""}]}',
    'Every unit has all 16 keys, every value a string. Write line breaks inside a value as \\n.'
  ].join('\n');

  var FIELDS = ['publisher', 'placement', 'ad_unit_size', 'media_type', 'length', 'platform', 'dimensions', 'ratio',
    'max_weight', 'file_format', 'build_type', 'creative_guidelines', 'cta', 'other_info', 'source_files', 'note'];

  var ERRORS = {
    not_granted: 'Claude wasn\'t allowed to read for this page. Reload, choose Read documents again, and allow it when asked.',
    sampling_disabled: 'Claude isn\'t available for your account here, so documents can\'t be read. Ask an admin to check your Claude access.',
    not_declared: 'This copy of the tracker can\'t use Claude. Ask whoever maintains it to republish it.',
    capability_disabled: 'Claude isn\'t available in this view. Open the tracker in claude.ai.',
    capability_removed: 'Claude isn\'t available in this view. Update or reload the Claude app.',
    images_unavailable: 'This view can\'t send images to Claude. Remove screenshots and scanned PDFs, or open the tracker in claude.ai.',
    image_rejected: 'Claude couldn\'t take one of the images. Try a different screenshot or a text-based PDF.',
    rate_limited: 'You\'ve hit a Claude usage limit for now. Wait a few minutes, then try again.',
    session_expired: 'Your Claude session expired. Sign in again, then retry.',
    refused: 'Claude declined to read these documents. Check that the uploads are the media plan and specs.',
    empty_completion: 'Claude returned nothing. Try again, or upload fewer documents at once.',
    invalid_json: 'Claude\'s answer couldn\'t be read, usually because the plan has more units than fit in one answer. Try again; if it keeps happening, read the plan and specs in smaller batches.',
    prompt_too_large: 'These documents are too long to read in one go. Remove a document or split a long spec PDF.',
    upstream_error: 'The connection to Claude dropped. Try again.'
  };

  function dataUrlToBlob(url) {
    var parts = url.split(',');
    var bin = atob(parts[1]);
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: 'image/jpeg' });
  }

  function clean(u) {
    var out = {};
    FIELDS.forEach(function (f) { out[f] = u && u[f] != null ? String(u[f]) : ''; });
    if (out.media_type !== 'Video') out.media_type = /video/i.test(out.media_type) ? 'Video' : 'Static';
    if (['image', 'html5', 'video', 'other'].indexOf(out.build_type) < 0) out.build_type = '';
    if (['Yes', 'No', 'Unknown'].indexOf(out.cta) < 0) out.cta = 'Unknown';
    return out;
  }

  /**
   * docs: [{name, text, images: [jpeg data URL]}]
   * Resolves {units, notes, warnings}. Rejects with an Error whose message is for the viewer.
   */
  async function read(docs, opts) {
    opts = opts || {};
    var sample = await claude.use('sample');
    if (!sample) throw new Error('Reading documents needs Claude, which isn\'t available here. Open the tracker in claude.ai while signed in.');
    var limits = await sample.limits().catch(function () { return null; });
    var maxImages = (limits && limits.images && limits.images.maxCount) || 0;
    var maxBytes = (limits && limits.maxPromptBytes) || 262144;
    var warnings = [];

    var images = [];
    var body = docs.map(function (d) {
      var head = '=== Document: ' + d.name + ' ===';
      var imgs = (d.images || []).slice();
      var room = Math.max(0, maxImages - images.length);
      if (imgs.length > room) {
        warnings.push(d.name + ': ' + (imgs.length - room) + ' image' + (imgs.length - room === 1 ? '' : 's') + ' left out (Claude takes ' + maxImages + ' per read).');
        imgs = imgs.slice(0, room);
      }
      var note = '';
      if (imgs.length) {
        note = '\n[Images ' + (images.length + 1) + (imgs.length > 1 ? '–' + (images.length + imgs.length) : '') + ' belong to this document.]';
        images = images.concat(imgs);
      }
      return head + note + '\n' + (d.text || '(no text)');
    }).join('\n\n');

    var prompt = INSTRUCTIONS + '\n\n' + body + '\n\nDocuments provided: ' +
      docs.map(function (d) { return '"' + d.name + '"'; }).join(', ') + '.\nExtract every ad unit, following the instructions above.';

    var bytes = new TextEncoder().encode(prompt).length;
    if (bytes > maxBytes - 1024) {
      var sizes = docs.map(function (d) { return d.name + ' (' + Math.round((d.text || '').length / 1000) + 'k characters)'; }).join(', ');
      throw new Error('These documents are too long to read in one go: ' + sizes + '. Claude takes about ' +
        Math.round(maxBytes / 1000) + 'k characters per read. Remove a document or split a long spec PDF.');
    }

    var result;
    try {
      result = await sample.json(prompt, {
        modelTier: 'complex',
        images: images.length ? images.map(dataUrlToBlob) : undefined,
        signal: opts.signal,
        cache: false
      });
    } catch (e) {
      if (e && e.code === 'cancelled') throw Object.assign(new Error('Stopped.'), { cancelled: true });
      throw new Error((e && ERRORS[e.code]) || ERRORS.upstream_error);
    }
    if (!result || !Array.isArray(result.units)) throw new Error(ERRORS.invalid_json);
    return { units: result.units.map(clean), notes: String(result.notes || ''), warnings: warnings };
  }

  return { read: read, FIELDS: FIELDS };
})();
