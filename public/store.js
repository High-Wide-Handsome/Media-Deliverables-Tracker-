/**
 * Shared data for the tracker, kept in Firebase (Cloud Firestore), plus Google sign-in.
 * Everyone at HWH who signs in sees the same campaigns, live.
 *
 *   people/{uid}                    display name + email of everyone who has signed in
 *   campaigns/{cid}                 name, status, progress counts, current plan version
 *   campaigns/{cid}/plan/{v}-{i}    the extracted ad units, in chunks (a document holds 1 MB)
 *   campaigns/{cid}/builds/{key}    team progress per build: checkboxes, notes, edits, removed
 *   campaigns/{cid}/sources/{sid}   documents read: name, extracted text, who added it (+ link for Google Sheets)
 *   campaigns/{cid}/images/{iid}    screenshots and scanned pages, as JPEG data URLs
 *   campaigns/{cid}/history/{t}-{i} earlier plan versions, saved on each new upload
 *
 * Builds aren't stored as such: the page groups the plan's units with merge.js
 * every time, and keys each build's team progress by a hash of its merge key.
 * That's what keeps checkboxes attached when a revised plan is uploaded.
 *
 * Who may read and write is enforced by firestore.rules (HWH Google accounts only).
 */
var Store = (function () {
  var cfg = null, db = null, auth = null, me = null, meName = '';
  var queues = {};
  var nameCache = {}, nameCbs = [], peopleUnsub = null;
  var CHUNK_BYTES = 700000;

  /** Reads public/config.js. Resolves {ok} or {ok:false, reason}. */
  function init(config) {
    cfg = config || {};
    var fb = cfg.firebase;
    if (typeof fb === 'string') { try { fb = JSON.parse(fb); } catch (e) { fb = null; } }
    if (!fb || !fb.apiKey || !cfg.domain || cfg.domain.indexOf('__') === 0) {
      return { ok: false, reason: 'setup' };
    }
    if (!window.firebase) return { ok: false, reason: 'load' };
    firebase.initializeApp(fb);
    auth = firebase.auth();
    db = firebase.firestore();
    db.settings({ ignoreUndefinedProperties: true, merge: true });
    return { ok: true };
  }

  function domain() { return String(cfg && cfg.domain || '').toLowerCase(); }
  function allowed(u) {
    return !!(u && u.email && u.emailVerified && u.email.toLowerCase().split('@')[1] === domain());
  }

  /** cb({state: 'out' | 'wrong' | 'in', email, name}) on every sign-in change. */
  function onAuth(cb) {
    auth.onAuthStateChanged(function (u) {
      if (peopleUnsub) { peopleUnsub(); peopleUnsub = null; }
      if (!u) { me = null; cb({ state: 'out' }); return; }
      if (!allowed(u)) { me = null; cb({ state: 'wrong', email: u.email || '' }); return; }
      me = u.uid;
      meName = u.displayName || u.email.split('@')[0];
      nameCache[me] = meName;
      db.doc('people/' + me).set({ name: meName, email: u.email, last_seen: Date.now() }, { merge: true }).catch(function () {});
      peopleUnsub = db.collection('people').onSnapshot(function (s) {
        s.docs.forEach(function (d) { nameCache[d.id] = d.data().name || 'Someone'; });
        var cbs = nameCbs; nameCbs = [];
        cbs.forEach(function (f) { f(); });
      }, function () {});
      cb({ state: 'in', email: u.email, name: meName });
    });
  }

  function signIn() {
    var provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ hd: domain(), prompt: 'select_account' });
    return auth.signInWithPopup(provider).catch(function (e) {
      if (e && (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment')) {
        return auth.signInWithRedirect(provider);
      }
      if (e && (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request')) return null;
      throw new Error('Sign-in didn\'t work: ' + ((e && e.message) || 'unknown error'));
    });
  }
  function signOut() { tokens = {}; return auth.signOut(); }

  /**
   * A Google access token for one purpose, asked for the first time it's needed (not at sign-in).
   * Call from a click, before any other await, so the browser allows Google's window.
   *   'export': create and update Sheets the tracker makes (drive.file: only files this app
   *             created, never the rest of Drive)
   *   'import': read Google Sheets the person can already open (read-only)
   */
  var SCOPES = {
    export: 'https://www.googleapis.com/auth/drive.file',
    import: 'https://www.googleapis.com/auth/spreadsheets.readonly'
  };
  var tokens = {};
  function googleToken(purpose) {
    purpose = purpose || 'export';
    var t = tokens[purpose];
    if (t && Date.now() < t.exp) return Promise.resolve(t.token);
    var provider = new firebase.auth.GoogleAuthProvider();
    provider.addScope(SCOPES[purpose]);
    provider.setCustomParameters({ hd: domain(), login_hint: auth.currentUser.email });
    var what = purpose === 'import' ? 'read the Google Sheet' : 'create the sheet';
    return auth.currentUser.reauthenticateWithPopup(provider).then(function (r) {
      var tok = r && r.credential && r.credential.accessToken;
      if (!tok) throw new Error('Google didn\'t grant access to ' + what + '. Try again.');
      tokens[purpose] = { token: tok, exp: Date.now() + 50 * 60 * 1000 };
      return tok;
    }, function (e) {
      if (e && (e.code === 'auth/popup-closed-by-user' || e.code === 'auth/cancelled-popup-request')) throw Object.assign(new Error('cancelled'), { cancelled: true });
      if (e && e.code === 'auth/popup-blocked') throw new Error('Your browser blocked the Google window. Allow pop-ups for this site and try again.');
      throw new Error('Couldn\'t get Google\'s permission to ' + what + ': ' + ((e && e.message) || 'unknown error'));
    });
  }
  function hasGoogleToken(purpose) { var t = tokens[purpose]; return !!(t && Date.now() < t.exp); }
  function dropGoogleToken(purpose) { if (purpose) delete tokens[purpose]; else tokens = {}; }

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

  /** One write at a time per document. */
  function queued(path, fn) {
    var prev = queues[path] || Promise.resolve();
    var next = prev.catch(function () {}).then(fn);
    queues[path] = next;
    return next;
  }

  function friendly(e) {
    var code = e && e.code;
    if (code === 'permission-denied') return new Error('Your account isn\'t allowed to change the tracker. Sign in with your HWH Google account.');
    if (code === 'resource-exhausted') return new Error('The tracker\'s storage is over its limit for now. Try again later, or ask whoever set up Firebase to check the plan.');
    if (code === 'unauthenticated') return new Error('You\'ve been signed out. Sign in again.');
    return new Error('Couldn\'t reach the tracker\'s storage. Check your connection and try again.');
  }

  async function write(path, fn) {
    try { return await queued(path, fn); } catch (e) { throw friendly(e); }
  }

  function setDoc(path, data) { return write(path, function () { return db.doc(path).set(data); }); }
  function delDoc(path) { return write(path, function () { return db.doc(path).delete(); }); }
  /** Merge into a document (nested maps merge, arrays replace), creating it if needed. */
  function patchDoc(path, partial) { return write(path, function () { return db.doc(path).set(partial, { merge: true }); }); }

  /* ---------------- subscriptions ---------------- */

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
    if (snapshot) partial = Object.assign({}, partial, { snapshot: snapshot });
    return patchDoc('campaigns/' + cid + '/builds/' + key, partial);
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
      text: src.text || '', image_ids: imageIds, ref: src.ref || '', link: src.link || '',
      added_by: me || '', added_at: now()
    });
    return sid;
  }

  function setSourceStatus(cid, sid, status) {
    return patchDoc('campaigns/' + cid + '/sources/' + sid, { status: status });
  }

  /** After re-reading a linked Google Sheet, keep its latest text. */
  function setSourceText(cid, sid, fields) {
    return patchDoc('campaigns/' + cid + '/sources/' + sid, { text: fields.text || '', note: fields.note || '', name: fields.name, refreshed_at: now() });
  }

  async function loadImages(cid, ids) {
    var out = [];
    for (var i = 0; i < ids.length; i++) {
      var s = await db.doc('campaigns/' + cid + '/images/' + ids[i]).get().catch(function () { return null; });
      if (s && s.exists && s.data().data) out.push(String(s.data().data));
    }
    return out;
  }

  /* ---------------- people ---------------- */

  /** Display name for a stored user id. Unknown ids show '…' and onNew fires when names arrive. */
  function nameOf(id, onNew) {
    if (!id) return '';
    if (id in nameCache) return nameCache[id];
    if (onNew && nameCbs.indexOf(onNew) < 0) nameCbs.push(onNew);
    return 'Someone';
  }

  return {
    init: init, onAuth: onAuth, signIn: signIn, signOut: signOut, domain: domain,
    googleToken: googleToken, hasGoogleToken: hasGoogleToken, dropGoogleToken: dropGoogleToken,
    keyFor: keyFor, me: function () { return me; }, myName: function () { return meName; },
    watchCampaigns: watchCampaigns, watchCampaign: watchCampaign,
    createCampaign: createCampaign, updateCampaign: updateCampaign,
    savePlan: savePlan, patchBuild: patchBuild, deleteBuild: deleteBuild,
    addSource: addSource, setSourceStatus: setSourceStatus, setSourceText: setSourceText, loadImages: loadImages,
    nameOf: nameOf, region: function () { return (cfg && cfg.region) || 'us-central1'; }
  };
})();
