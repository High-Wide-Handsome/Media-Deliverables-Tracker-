/**
 * Shared data for the tracker, kept in the page's Claude database (`db`).
 * Everyone at HWH who opens the tracker sees the same campaigns, live.
 *
 *   campaigns/{cid}                 name, status, progress counts, current plan version
 *   campaigns/{cid}/plan/{v}-{i}    the extracted ad units, in chunks (a document holds 256 KB)
 *   campaigns/{cid}/builds/{key}    team progress per build: checkboxes, notes, edits, removed
 *   campaigns/{cid}/sources/{sid}   documents read: name, extracted text, who added it
 *   campaigns/{cid}/images/{iid}    screenshots and scanned pages, as JPEG data URLs
 *   campaigns/{cid}/history/{t}-{i} earlier plan versions, saved on each new upload
 *
 * Builds aren't stored as such: the page groups the plan's units with merge.js
 * every time, and keys each build's team progress by a hash of its merge key.
 * That's what keeps checkboxes attached when a revised plan is uploaded.
 */
var Store = (function () {
  var db = null, user = null, me = null, canWrite = false;
  var queues = {};
  var nameCache = {}, nameWaiters = null;
  var CHUNK_BYTES = 180000;

  async function init() {
    var res = await Promise.all([claude.use('db'), claude.use('user')]);
    db = res[0]; user = res[1];
    if (!db) return { ok: false };
    if (user) {
      me = await user.id().catch(function () { return null; });
      var w = await Promise.resolve(user.can('data.write')).catch(function () { return null; });
      canWrite = w !== false;
    } else {
      canWrite = true;
    }
    return { ok: true, me: me, canWrite: canWrite };
  }

  function now() { return Date.now(); }
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  /** Build keys must be path-safe; merge keys contain spaces, | and :. */
  function keyFor(buildId) {
    function fnv(str, seed) {
      var h = seed >>> 0;
      for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
      return h.toString(36);
    }
    return 'b' + fnv(buildId, 2166136261) + fnv(buildId, 3141592653);
  }

  /** One write at a time per document, as the database asks. */
  function queued(path, fn) {
    var prev = queues[path] || Promise.resolve();
    var next = prev.catch(function () {}).then(fn);
    queues[path] = next;
    return next;
  }

  function friendly(e) {
    var code = e && e.code;
    if (code === 'quota_exceeded') return new Error('The tracker\'s storage is full. Archive or clear out old campaigns, then try again.');
    if (code === 'invalid_argument') return new Error('That change couldn\'t be saved. You may only have view access to this tracker.');
    if (code === 'resource_exhausted') return new Error('Too many changes at once. Wait a moment and try again.');
    if (code === 'revoked') return new Error('Your access to this tracker changed. Reload the page.');
    return new Error('Couldn\'t reach the tracker\'s storage. Check your connection and try again.');
  }

  async function write(path, fn) {
    try {
      return await queued(path, fn);
    } catch (e) {
      if (e && e.code === 'unavailable') {
        await new Promise(function (r) { setTimeout(r, 400 + Math.random() * 600); });
        try { return await queued(path, fn); } catch (e2) { throw friendly(e2); }
      }
      throw friendly(e);
    }
  }

  function setDoc(path, data) { return write(path, function () { return db.doc(path).set(data); }); }
  function delDoc(path) { return write(path, function () { return db.doc(path).delete(); }); }

  /** Merge into a document, creating it with `full` when it doesn't exist yet. */
  function patchDoc(path, partial, full) {
    return write(path, async function () {
      var ref = db.doc(path);
      try {
        await ref.update(partial);
      } catch (e) {
        if (!e || e.code !== 'invalid_argument') throw e;
        var snap = await ref.get();
        if (snap.exists) throw e;
        await ref.set(full || partial);
      }
    });
  }

  /* ---------------- subscriptions ---------------- */

  /** Calls back with a sorted campaign list, then on every change. */
  function watchCampaigns(cb, onStale, onError) {
    var timer = setTimeout(function () { onStale && onStale(); }, 10000);
    return db.collection('campaigns').onSnapshot(function (snap) {
      if (!snap.metadata.fromCache) clearTimeout(timer);
      cb(snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }));
    }, function (e) { clearTimeout(timer); onError && onError(friendly(e)); });
  }

  /** Calls back with {campaign, chunks, builds, sources, loaded} for one campaign. */
  function watchCampaign(cid, cb, onStale, onError) {
    var raw = { campaign: null, chunks: {}, builds: {}, sources: [], loaded: {} };
    var timer = setTimeout(function () { onStale && onStale(); }, 10000);
    var base = 'campaigns/' + cid;
    function done(part, snap) {
      raw.loaded[part] = raw.loaded[part] || !snap.metadata.fromCache;
      if (raw.loaded.campaign && raw.loaded.plan && raw.loaded.builds && raw.loaded.sources) clearTimeout(timer);
      cb(raw);
    }
    function err(e) { clearTimeout(timer); onError && onError(friendly(e)); }
    var subs = [
      db.doc(base).onSnapshot(function (s) {
        raw.campaign = s.exists ? Object.assign({ id: s.id }, s.data()) : null;
        done('campaign', s);
      }, err),
      db.collection(base + '/plan').onSnapshot(function (s) {
        raw.chunks = {};
        s.docs.forEach(function (d) { raw.chunks[d.id] = d.data(); });
        done('plan', s);
      }, err),
      db.collection(base + '/builds').onSnapshot(function (s) {
        raw.builds = {};
        s.docs.forEach(function (d) { raw.builds[d.id] = d.data(); });
        done('builds', s);
      }, err),
      db.collection(base + '/sources').onSnapshot(function (s) {
        raw.sources = s.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); })
          .sort(function (a, b) { return (a.added_at || 0) - (b.added_at || 0); });
        done('sources', s);
      }, err)
    ];
    return function () { clearTimeout(timer); subs.forEach(function (u) { u(); }); };
  }

  /* ---------------- campaigns ---------------- */

  async function createCampaign(name) {
    var cid = newId();
    var t = now();
    await setDoc('campaigns/' + cid, {
      name: name, status: 'Active', created_by: me || '', created_at: t, updated_at: t,
      plan_version: 0, plan_chunks: 0,
      counts: { builds: 0, placements: 0, hwh_review: 0, brand_review: 0, brand_approved: 0, delivered: 0 }
    });
    return cid;
  }

  function updateCampaign(cid, fields) {
    return patchDoc('campaigns/' + cid, Object.assign({ updated_at: now() }, fields));
  }

  /* ---------------- plan ---------------- */

  function chunk(units) {
    var out = [], cur = [], size = 0;
    units.forEach(function (u) {
      var n = JSON.stringify(u).length + 1;
      if (cur.length && size + n > CHUNK_BYTES) { out.push(cur); cur = []; size = 0; }
      cur.push(u); size += n;
    });
    if (cur.length || !out.length) out.push(cur);
    return out;
  }

  /**
   * Replaces the campaign's plan with `units`. New chunks are written under a
   * new version first, then the campaign flips to it, then old chunks go, so
   * nobody ever sees half a plan. keepHistory saves the outgoing plan.
   */
  async function savePlan(cid, campaign, units, oldUnits, keepHistory) {
    var base = 'campaigns/' + cid;
    var oldV = Number(campaign.plan_version) || 0;
    var oldN = Number(campaign.plan_chunks) || 0;
    var v = oldV + 1;
    var t = now();
    if (keepHistory && oldUnits && oldUnits.length) {
      var hist = chunk(oldUnits);
      for (var h = 0; h < hist.length; h++) {
        await setDoc(base + '/history/' + t + '-' + h, { replaced_at: t, version: oldV, index: h, units: hist[h] });
      }
    }
    var parts = chunk(units);
    for (var i = 0; i < parts.length; i++) {
      await setDoc(base + '/plan/v' + v + '-' + i, { version: v, index: i, units: parts[i] });
    }
    await updateCampaign(cid, { plan_version: v, plan_chunks: parts.length });
    for (var j = 0; j < oldN; j++) {
      await delDoc(base + '/plan/v' + oldV + '-' + j).catch(function () {});
    }
    return v;
  }

  /* ---------------- builds (team progress) ---------------- */

  function patchBuild(cid, key, partial, snapshot) {
    var full = Object.assign({ status: 'Active', checks: {}, notes: '', edits: [], first_seen: now() }, partial);
    if (snapshot) { partial = Object.assign({}, partial, { snapshot: snapshot }); full.snapshot = snapshot; }
    return patchDoc('campaigns/' + cid + '/builds/' + key, partial, full);
  }

  function deleteBuild(cid, key) { return delDoc('campaigns/' + cid + '/builds/' + key); }

  /* ---------------- sources ---------------- */

  async function addSource(cid, src) {
    var sid = newId();
    var imageIds = [];
    for (var i = 0; i < (src.images || []).length; i++) {
      var iid = sid + '-' + i;
      await setDoc('campaigns/' + cid + '/images/' + iid, { source: sid, data: src.images[i] });
      imageIds.push(iid);
    }
    await setDoc('campaigns/' + cid + '/sources/' + sid, {
      name: src.name, kind: src.kind, status: src.status || 'Active', note: src.note || '',
      text: src.text || '', image_ids: imageIds, asset_id: src.asset_id || '',
      added_by: me || '', added_at: now()
    });
    return sid;
  }

  function setSourceStatus(cid, sid, status) {
    return patchDoc('campaigns/' + cid + '/sources/' + sid, { status: status });
  }

  async function loadImages(cid, ids) {
    var out = [];
    for (var i = 0; i < ids.length; i++) {
      var s = await db.doc('campaigns/' + cid + '/images/' + ids[i]).get().catch(function () { return null; });
      if (s && s.exists && s.data().data) out.push(String(s.data().data));
    }
    return out;
  }

  /** Keeps the original file, where this viewer may upload. Best effort. */
  async function uploadOriginal(file) {
    try {
      var assets = await claude.use('assets');
      if (!assets) return '';
      var r = await assets.upload(file);
      return r && r.id ? r.id : '';
    } catch (e) { return ''; }
  }

  /* ---------------- people ---------------- */

  /** Display name for a stored user id; fetches unknown names and calls onNew once they arrive. */
  function nameOf(id, onNew) {
    if (!id) return '';
    if (id in nameCache) return nameCache[id];
    if (!user) return 'Someone';
    if (!nameWaiters) {
      nameWaiters = { ids: {}, cbs: [] };
      setTimeout(function () {
        var batch = nameWaiters; nameWaiters = null;
        var ids = Object.keys(batch.ids);
        Promise.resolve(user.profiles(ids)).then(function (ps) {
          ids.forEach(function (i) { nameCache[i] = (ps && ps[i] && ps[i].name) || 'Someone'; });
        }).catch(function () {
          ids.forEach(function (i) { nameCache[i] = 'Someone'; });
        }).then(function () { batch.cbs.forEach(function (cb) { cb(); }); });
      }, 30);
    }
    nameWaiters.ids[id] = 1;
    if (onNew && nameWaiters.cbs.indexOf(onNew) < 0) nameWaiters.cbs.push(onNew);
    return '…';
  }

  async function myName() {
    if (!user) return '';
    try { var p = await user.me(); return (p && p.name) || ''; } catch (e) { return ''; }
  }

  return {
    init: init, keyFor: keyFor, me: function () { return me; }, canWrite: function () { return canWrite; },
    watchCampaigns: watchCampaigns, watchCampaign: watchCampaign,
    createCampaign: createCampaign, updateCampaign: updateCampaign,
    savePlan: savePlan, patchBuild: patchBuild, deleteBuild: deleteBuild,
    addSource: addSource, setSourceStatus: setSourceStatus, loadImages: loadImages, uploadOriginal: uploadOriginal,
    nameOf: nameOf, myName: myName
  };
})();
