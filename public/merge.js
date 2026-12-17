/**
 * Merge logic: turns the extracted ad units into the fewest builds.
 *
 * Both the review screen and the saved tracker group units with this one
 * function, so they can never disagree about which units merge into which build.
 *
 * Merge rule (agreed with HWH): units become ONE build when all four match —
 *   dimensions · media type · video length · file type (image / html5 / video).
 * When merged: smallest weight limit wins, guidelines are combined,
 * CTA is Yes if any placement needs one. Copy limits never split builds.
 * A unit's `variant` (2, 3, …) forces it into a separate build on purpose.
 *
 * Deliver-as format: when a spec accepts several formats, one is picked to deliver.
 * Video prefers MP4, images JPG then PNG then GIF, HTML5 builds HTML5. Someone can
 * change it per placement (`deliver_format`). Video that can't go out as MP4 is flagged.
 */
function hwhShared_() {
  var IMAGE = ['jpg', 'png', 'gif', 'webp', 'bmp', 'svg'];
  var HTML = ['html', 'zip'];
  var VIDEO = ['mp4', 'mov', 'mp2', 'mpg', 'm4v', 'webm', 'avi', 'wmv', 'flv'];
  var KNOWN = IMAGE.concat(HTML, VIDEO);

  function s(v) { return v == null ? '' : String(v).trim(); }

  function uniq(list) {
    var seen = {}, out = [];
    list.forEach(function (x) {
      x = s(x);
      var k = x.toLowerCase();
      if (x && !seen[k]) { seen[k] = 1; out.push(x); }
    });
    return out;
  }

  function parseDims(v) {
    var m = s(v).replace(/\s+/g, '').match(/(\d{2,5})(?:px)?[x×X*](\d{2,5})/);
    return m ? m[1] + 'x' + m[2] : '';
  }

  function parseRatio(v) {
    var m = s(v).match(/(\d{1,2}(?:\.\d+)?)\s*:\s*(\d{1,2}(?:\.\d+)?)/);
    return m ? m[1] + ':' + m[2] : '';
  }

  function parseSeconds(v) {
    v = s(v);
    if (!v) return 0;
    var m = v.match(/(\d*):(\d{2})/);
    if (m) return (Number(m[1]) || 0) * 60 + Number(m[2]);
    m = v.match(/(\d+(?:\.\d+)?)/);
    return m ? Math.round(Number(m[1])) : 0;
  }

  function lengthLabel(sec) {
    if (!sec) return '';
    if (sec < 60) return ':' + (sec < 10 ? '0' : '') + sec;
    var r = sec % 60;
    return Math.floor(sec / 60) + ':' + (r < 10 ? '0' : '') + r;
  }

  /** "150KB" -> 150, "2.5 MB" -> 2560. Returns null when no number. */
  function parseKB(v) {
    var t = s(v).toLowerCase().replace(/,/g, '');
    var m = t.match(/(\d+(?:\.\d+)?)\s*(gb|mb|kb|k|m|g|bytes|b)?/);
    if (!m) return null;
    var n = Number(m[1]), u = m[2] || (t.indexOf('mb') >= 0 ? 'mb' : 'kb');
    if (u === 'gb' || u === 'g') return n * 1024 * 1024;
    if (u === 'mb' || u === 'm') return n * 1024;
    if (u === 'b' || u === 'bytes') return n / 1024;
    return n;
  }

  function kbLabel(kb) {
    if (kb == null) return '';
    if (kb >= 1024 * 1024) return (Math.round(kb / 1048576 * 100) / 100) + 'GB';
    if (kb >= 1024) return (Math.round(kb / 1024 * 100) / 100) + 'MB';
    return Math.round(kb) + 'KB';
  }

  function formats(v) {
    return uniq(s(v).toLowerCase().split(/[^a-z0-9]+/).map(function (f) {
      if (f === 'jpeg') return 'jpg';
      if (f === 'html5' || f === 'htm') return 'html';
      if (f === 'mpeg2' || f === 'mpeg') return f === 'mpeg2' ? 'mp2' : 'mpg';
      return f;
    }).filter(function (f) { return KNOWN.indexOf(f) >= 0; }));
  }

  function fmtLabel(f) { return f === 'html' ? 'HTML5' : f.toUpperCase(); }

  var PREFER = {
    video: ['mp4', 'mov', 'webm', 'm4v', 'mpg', 'mp2', 'avi', 'wmv', 'flv'],
    image: ['jpg', 'png', 'gif', 'webp', 'bmp', 'svg'],
    html5: ['html', 'zip']
  };

  /** Formats this placement accepts, normalized (e.g. ['mp4', 'mov']). */
  function formatOptions(u) { return formats(u.file_format); }

  /** The most common accepted format for this kind of build: MP4 for video when allowed. */
  function pickFormat(list, fam) {
    if (!list.length && fam === 'html5') return 'html';   // HTML units are always delivered as HTML5
    var pref = PREFER[fam] || [];
    for (var i = 0; i < pref.length; i++) if (list.indexOf(pref[i]) >= 0) return pref[i];
    for (var k in PREFER) {
      for (var j = 0; j < PREFER[k].length; j++) if (list.indexOf(PREFER[k][j]) >= 0) return PREFER[k][j];
    }
    return list[0] || '';
  }

  /** The format this placement will be delivered in: the person's choice if still accepted, else the pick. */
  function deliverFormat(u) {
    var list = formatOptions(u);
    var chosen = s(u.deliver_format).toLowerCase();
    if (chosen && (list.indexOf(chosen) >= 0 || !list.length)) return chosen;
    return pickFormat(list, family(u));
  }

  /** True for video that won't be delivered as MP4 (only when its formats are known). */
  function notMp4(u) {
    if (family(u) !== 'video') return false;
    var d = deliverFormat(u);
    return !!d && d !== 'mp4';
  }

  function mediaType(u) {
    if (family(u) === 'video') return 'Video';
    return /video/i.test(s(u.media_type)) ? 'Video' : 'Static';
  }

  function family(u) {
    if (/^html/i.test(s(u.media_type))) return 'html5';
    if (/^other/i.test(s(u.media_type))) return 'other';
    var bt = s(u.build_type).toLowerCase();
    if (bt === 'image' || bt === 'html5' || bt === 'video' || bt === 'other') return bt;
    var f = formats(u.file_format);
    if (f.some(function (x) { return VIDEO.indexOf(x) >= 0; })) return 'video';
    if (/video/i.test(s(u.media_type))) return 'video';
    if (f.length && f.every(function (x) { return HTML.indexOf(x) >= 0; })) return 'html5';
    return 'image';
  }

  function dimsOf(u) { return parseDims(u.dimensions) || parseDims(u.ad_unit_size); }

  /** The merge key: dimensions | media type | length (seconds) | file family. */
  function mergeKey(u) {
    var dims = dimsOf(u);
    var ratio = parseRatio(u.ratio);
    var shape = dims || (ratio ? 'ratio ' + ratio : '');
    if (!shape) return 'unsized ' + s(u.id);
    var mt = mediaType(u);
    var secs = mt === 'Video' ? parseSeconds(u.length) : 0;
    return [shape, mt, secs ? lengthLabel(secs) : '-', family(u)].join(' | ');
  }

  /**
   * Width ÷ height, from the stated ratio (16:9) or else the pixel size (300x250 → 1.2).
   * Used to list placements by ratio first (widest to tallest), size second. 0 when unknown.
   */
  function aspectOf(ratio, dims) {
    var r = parseRatio(ratio), d = parseDims(dims);
    var a = r ? Number(r.split(':')[0]) / Number(r.split(':')[1]) : (d ? Number(d.split('x')[0]) / Number(d.split('x')[1]) : 0);
    return isFinite(a) ? Math.round(a * 1000) / 1000 : 0;
  }

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /** A due date as written (2026-11-16, 11/16/26, Nov 16 2026) → ms at local midnight, or null. */
  function parseDate(v) {
    var t = s(v), m;
    if (!t) return null;
    if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
    if ((m = t.match(/^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?$/))) {
      var y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : new Date().getFullYear();
      return new Date(y, +m[1] - 1, +m[2]).getTime();
    }
    var d = Date.parse(t);
    return isNaN(d) ? null : d;
  }
  /** "Nov 16" this year, "Nov 16, 2027" otherwise; the text as written if it isn't a date. */
  function dueLabel(v) {
    var ms = parseDate(v);
    if (ms == null) return s(v);
    var d = new Date(ms);
    return MONTHS[d.getMonth()] + ' ' + d.getDate() + (d.getFullYear() === new Date().getFullYear() ? '' : ', ' + d.getFullYear());
  }
  function isoDate(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  function buildIdFor(u) {
    var v = s(u.variant);
    return mergeKey(u) + (v && v !== '1' ? ' | v' + v : '');
  }

  function lines(v) {
    return s(v).split(/\r?\n/).map(function (l) { return l.replace(/^[\s•\-–*]+/, '').trim(); });
  }

  function summarize(id, us) {
    var first = us[0];
    var dims = dimsOf(first);
    var mt = mediaType(first);
    var fam = family(first);
    var secs = mt === 'Video' ? parseSeconds(first.length) : 0;
    var flags = [];   // problems someone should check
    var info = [];    // how the merge was resolved (expected, not a problem)

    var sizes = uniq(us.map(function (u) { return parseDims(u.ad_unit_size) || s(u.ad_unit_size); }));
    var ratios = uniq(us.map(function (u) { return parseRatio(u.ratio) || s(u.ratio); }));

    // Weight: smallest limit wins.
    var weights = us.map(function (u) {
      return { kb: parseKB(u.max_weight), raw: s(u.max_weight), pub: s(u.publisher) };
    }).filter(function (w) { return w.kb != null; });
    var minW = null;
    weights.forEach(function (w) { if (!minW || w.kb < minW.kb) minW = w; });
    var distinctW = uniq(weights.map(function (w) { return kbLabel(w.kb); }));
    if (distinctW.length > 1) {
      info.push('Weight limits differ (' + distinctW.join(', ') + '). Build to the smallest: ' +
        kbLabel(minW.kb) + (minW.pub ? ' (' + minW.pub + ')' : '') + '.');
    }
    if (us.length > 1 && weights.length && weights.length < us.length) {
      info.push('Some placements list no weight limit.');
    }

    // File format: formats every placement accepts.
    var lists = us.map(function (u) { return formats(u.file_format); }).filter(function (l) { return l.length; });
    var fmt = '';
    if (lists.length) {
      var common = lists[0].filter(function (f) {
        return lists.every(function (l) { return l.indexOf(f) >= 0; });
      });
      if (common.length) {
        fmt = common.map(fmtLabel).join(', ');
      } else {
        var all = uniq([].concat.apply([], lists));
        fmt = all.map(fmtLabel).join(' / ');
        flags.push('No single file format works for every placement (' + fmt + '). Deliver more than one format.');
      }
    } else {
      fmt = uniq(us.map(function (u) { return u.file_format; })).join(' / ');
    }

    // Deliver-as: the format each placement will go out in.
    var chosen = uniq(us.map(deliverFormat).filter(Boolean));
    var options = uniq([].concat.apply([], us.map(formatOptions)));
    if (chosen.length > 1) {
      flags.push('Placements are set to deliver different formats (' + chosen.map(fmtLabel).join(', ') + '). Pick one format, or make one a separate build.');
    }
    if (fam === 'video' && chosen.some(function (f) { return f !== 'mp4'; })) {
      var why = chosen.filter(function (f) { return f !== 'mp4'; }).map(fmtLabel).join(' / ');
      var canMp4 = options.indexOf('mp4') >= 0;
      flags.push('Not MP4: delivering as ' + why + (canMp4 ? ' by choice; MP4 is also accepted.' : '. The specs don\'t accept MP4.'));
    }

    if (ratios.length > 1) flags.push('Placements list different ratios: ' + ratios.join(', ') + '.');
    if (id.indexOf('unsized ') === 0) flags.push('No dimensions or ratio found. Check the source document.');

    var guidelines = uniq([].concat.apply([], us.map(function (u) { return lines(u.creative_guidelines); })));
    var ctas = us.map(function (u) { return s(u.cta).toLowerCase(); });
    var cta = ctas.indexOf('yes') >= 0 ? 'Yes' : (ctas.length && ctas.every(function (c) { return c === 'no'; }) ? 'No' : '');
    var parserNotes = uniq(us.map(function (u) { return u.note; }));
    // Due: the earliest date any placement in the build is needed.
    var dues = us.map(function (u) { return parseDate(u.due_date); }).filter(function (x) { return x != null; });
    var due = dues.length ? isoDate(Math.min.apply(null, dues)) : (uniq(us.map(function (u) { return u.due_date; }))[0] || '');
    var dueDates = uniq(us.map(function (u) { return s(u.due_date); }));
    if (dueDates.length > 1 && dues.length > 1) info.push('Due dates differ (' + dueDates.map(dueLabel).join(', ') + '). Due by the earliest: ' + dueLabel(due) + '.');

    return {
      build_id: id,
      label: (dims || (ratios[0] ? ratios[0] : 'Unsized')) + ' ' + (mt === 'Video' ? 'Video' : (fam === 'html5' ? 'HTML' : (fam === 'other' ? 'Other' : 'Static'))) + (secs ? ' ' + lengthLabel(secs) : ''),
      ad_unit_size: sizes.join(' / ') || dims,
      media_type: mt === 'Video' ? 'Video' : (fam === 'html5' ? 'HTML' : (fam === 'other' ? 'Other' : 'Static')),
      length: secs ? lengthLabel(secs) : '',
      dimensions: dims,
      ratio: ratios.join(' / '),
      max_weight: minW ? kbLabel(minW.kb) : '',
      file_format: fmt,
      deliver_format: chosen.map(fmtLabel).join(' / '),
      deliver_key: chosen.length === 1 ? chosen[0] : '',
      format_options: options,
      not_mp4: fam === 'video' && chosen.some(function (f) { return f !== 'mp4'; }),
      creative_guidelines: guidelines.join('\n'),
      cta: cta,
      due_date: due,
      publishers: uniq(us.map(function (u) { return u.publisher; })).join(' · '),
      platforms: uniq([].concat.apply([], us.map(function (u) { return s(u.platform).split(/\s*[,/]\s*/); }))).join(', '),
      other_info: uniq([].concat.apply([], us.map(function (u) { return lines(u.other_info); }))).join('\n'),
      unit_count: us.length,
      unit_ids: us.map(function (u) { return u.id; }),
      flags: flags.join('\n'),
      merge_notes: info.join('\n'),
      parser_notes: parserNotes.join('\n'),
      // Review order: Video, then HTML, Static, Other; within each, by ratio (widest to tallest),
      // then by size (largest first); shortest video first.
      _sort: (function () {
        var nd = parseDims(sizes[0]) || dims;
        var w = nd ? Number(nd.split('x')[0]) : 0, h = nd ? Number(nd.split('x')[1]) : 0;
        return [id.indexOf('unsized ') === 0 ? 1 : 0, mt === 'Video' ? 0 : (fam === 'html5' ? 1 : (fam === 'other' ? 3 : 2)), -aspectOf(ratios[0], nd), -w, -h, secs];
      })()
    };
  }

  function groupUnits(units) {
    var map = {}, order = [];
    (units || []).forEach(function (u) {
      var id = buildIdFor(u);
      if (!map[id]) { map[id] = []; order.push(id); }
      map[id].push(u);
    });
    return order.map(function (id) { return summarize(id, map[id]); }).sort(function (a, b) {
      for (var i = 0; i < a._sort.length; i++) {
        if (a._sort[i] < b._sort[i]) return -1;
        if (a._sort[i] > b._sort[i]) return 1;
      }
      return a.build_id < b.build_id ? -1 : 1;
    });
  }

  /** Compare the builds on the tracker today with a proposed new set. */
  function diffBuilds(current, proposed) {
    var cur = {}, next = {};
    (current || []).forEach(function (b) { if (b.status !== 'Excluded') cur[b.build_id] = b; });
    proposed.forEach(function (b) { next[b.build_id] = b; });
    return {
      added: proposed.filter(function (b) { return !cur[b.build_id]; }),
      kept: proposed.filter(function (b) { return cur[b.build_id]; }),
      gone: Object.keys(cur).filter(function (id) { return !next[id] && cur[id].status !== 'Not on plan'; })
        .map(function (id) { return cur[id]; })
    };
  }

  /** Re-apply "build separately" and deliver-as choices from the previous plan version. */
  function carryVariants(newUnits, oldUnits) {
    var key = function (u) {
      return [s(u.publisher), s(u.placement), dimsOf(u), String(parseSeconds(u.length))].join('|').toLowerCase();
    };
    var m = {}, f = {};
    (oldUnits || []).forEach(function (u) {
      if (s(u.variant)) m[key(u)] = s(u.variant);
      if (s(u.deliver_format)) f[key(u)] = s(u.deliver_format).toLowerCase();
    });
    return newUnits.map(function (u) {
      var k = key(u);
      if (m[k] && !s(u.variant)) u.variant = m[k];
      if (f[k] && !s(u.deliver_format) && formatOptions(u).indexOf(f[k]) >= 0) u.deliver_format = f[k];
      return u;
    });
  }

  return {
    groupUnits: groupUnits,
    diffBuilds: diffBuilds,
    carryVariants: carryVariants,
    formatOptions: formatOptions,
    pickFormat: pickFormat,
    deliverFormat: deliverFormat,
    notMp4: notMp4,
    fmtLabel: fmtLabel,
    mergeKey: mergeKey,
    buildIdFor: buildIdFor,
    parseKB: parseKB,
    parseDims: parseDims,
    parseSeconds: parseSeconds,
    lengthLabel: lengthLabel,
    parseDate: parseDate,
    dueLabel: dueLabel,
    aspectOf: aspectOf
  };
}

var HWH = hwhShared_();
