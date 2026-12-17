// In-browser stand-in for the Firebase compat SDK (auth, firestore, functions) used by the local test.
(() => {
  const data = new Map(); const listeners = new Set();
  window.__db = data; window.__calls = [];
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const meta = { fromCache: false, hasPendingWrites: false };
  const parent = (p) => p.split('/').slice(0, -1).join('/');
  const snapDoc = (p) => { const v = data.get(p); return { id: p.split('/').pop(), exists: !!v, data: () => v ? clone(v) : undefined, metadata: meta }; };
  const snapCol = (p) => { const docs = [...data.keys()].filter(k => parent(k) === p).sort().map(snapDoc); return { docs, size: docs.length, empty: !docs.length, metadata: meta }; };
  const fire = (l) => l.next(l.type === 'doc' ? snapDoc(l.path) : snapCol(l.path));
  let pending = false;
  const notify = () => { if (pending) return; pending = true; setTimeout(() => { pending = false; listeners.forEach(fire); }, 5); };
  const merge = (a, b) => { for (const k in b) { if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) merge(a[k], b[k]); else a[k] = clone(b[k]); } return a; };
  const docRef = (p) => ({ id: p.split('/').pop(), path: p,
    get: async () => snapDoc(p),
    set: async (v, o) => { data.set(p, o && o.merge && data.has(p) ? merge(data.get(p), v) : clone(v)); notify(); },
    delete: async () => { data.delete(p); notify(); },
    onSnapshot: (next) => { const l = { type: 'doc', path: p, next }; listeners.add(l); setTimeout(() => fire(l), 5); return () => listeners.delete(l); } });
  const colRef = (p) => ({ doc: (id) => docRef(p + '/' + id), get: async () => snapCol(p),
    onSnapshot: (next) => { const l = { type: 'col', path: p, next }; listeners.add(l); setTimeout(() => fire(l), 5); return () => listeners.delete(l); } });
  const fs = { settings() {}, doc: docRef, collection: colRef };

  let user = null; const authCbs = [];
  const setUser = (u) => { user = u; authApi.currentUser = u; authCbs.forEach(cb => cb(u)); };
  const stef = { uid: 'u_stef', email: 'stef@hwh.example', emailVerified: true, displayName: 'Stefanie Example',
    reauthenticateWithPopup: async (prov) => { window.__calls.push({ reauth: prov.scopes }); return { credential: { accessToken: 'tok_123' } }; } };
  const authApi = { currentUser: null,
    onAuthStateChanged(cb) { authCbs.push(cb); setTimeout(() => cb(user), 10); },
    signInWithPopup: async (prov) => { window.__calls.push({ signIn: prov.params }); setTimeout(() => setUser(stef), 10); return { user: stef }; },
    signOut: async () => setUser(null) };
  function GoogleAuthProvider() { this.scopes = []; this.params = {}; }
  GoogleAuthProvider.prototype.addScope = function (s) { this.scopes.push(s); };
  GoogleAuthProvider.prototype.setCustomParameters = function (p) { this.params = p; };

  const u = (o) => Object.assign({ publisher: '', placement: '', ad_unit_size: '', media_type: 'Static', length: '', platform: '', dimensions: '', ratio: '', max_weight: '', file_format: '', build_type: 'image', creative_guidelines: '', cta: 'Unknown', other_info: '', source_files: '', note: '' }, o);
  const readDocuments = async (payload) => {
    window.__calls.push({ read: payload });
    await new Promise(r => setTimeout(r, 300));
    const all = payload.docs.map(d => d.text).join('\n');
    const units = [
      u({ publisher: 'ESPN', placement: 'MREC', ad_unit_size: '300x250', dimensions: '300x250', max_weight: '150KB', file_format: 'JPG, PNG, GIF', cta: 'Yes', creative_guidelines: 'Headline: 40 characters max\nBody copy: 90 characters max\nLogo required in top-left\nKeep text out of the bottom 20%\nNo more than 3 animation loops', source_files: 'Media Plan.xlsx, ESPN Specs.pdf' }),
      u({ publisher: 'NYT', placement: 'Box', ad_unit_size: '300x250', dimensions: '300x250', max_weight: '200KB', file_format: 'JPG, PNG', cta: 'No', source_files: 'Media Plan.xlsx', note: 'No NYT spec sheet; weight from plan notes.' }),
      u({ publisher: 'Hulu', placement: 'Preroll', dimensions: '1920x1080', media_type: 'Video', length: ':15', max_weight: '1GB', file_format: 'MOV, MP4', build_type: 'video', source_files: 'Hulu Specs.docx' })
    ];
    units.push(u({ publisher: 'Pinterest', placement: 'Rich pin', ad_unit_size: '300x600', dimensions: '300x600', media_type: 'HTML', file_format: 'HTML5', build_type: 'html5', max_weight: '200KB' }));
    units.push(u({ publisher: 'NYT', placement: 'Leaderboard', ad_unit_size: '728x90', dimensions: '728x90', file_format: 'JPG', max_weight: '150KB' }));
    if (window.__MULTI) {
      // A full-year plan: same Amazon units in two campaigns, plus a third with a due date only.
      const due = { 'Peppermint': '2026-11-16', 'Throat Coat Lozenge': '2026-11-16', 'Nighty Night Extra': '2027-03-01' };
      const out = [];
      ['Peppermint', 'Throat Coat Lozenge', 'Nighty Night Extra'].forEach(c => {
        out.push(u({ campaign: c, publisher: 'Amazon', placement: 'OLV', dimensions: '1920x1080', ratio: '16:9', media_type: 'Video', length: ':15', file_format: 'MP4', build_type: 'video', max_weight: '500MB', due_date: due[c] }));
        out.push(u({ campaign: c, publisher: 'Amazon', placement: 'DSP', ad_unit_size: '300x250', dimensions: '300x250', file_format: 'JPG', max_weight: '200KB', due_date: due[c] }));
      });
      out.push(u({ campaign: 'Throat Coat Lozenge', publisher: 'Instacart', placement: 'DSP', ad_unit_size: '300x250', dimensions: '300x250', file_format: 'JPG, PNG', max_weight: '150KB', due_date: '2026-11-20' }));
      return { data: { links: [], notes: 'A full-year plan with 3 campaigns.', issues: [], units: out } };
    }
    if (window.__CONFLICTS) {
      units.push(u({ publisher: 'Display / Programmatic (DV360, MIQ, YouTube)', placement: 'Interscrollers', ad_unit_size: '', dimensions: '', media_type: 'HTML', build_type: 'html5', needs_confirmation: 'Yes', note: 'Dimensions are TBD on the plan.',
        other_info: 'Existing media files: .psd or .ai\nFonts: .otf or .ttf\nLogos: .png, .jpg, .psd or .ai\nImages + background treatments: .png, .jpg, .psd or .tiff\nAnimation (optional): storyboard or written concept\nKey copy: approved copy only' }));
      units.push(u({ publisher: 'Spotify', placement: 'Companion banner', ad_unit_size: 'TBD', dimensions: '', media_type: 'Static', file_format: 'JPG' }));
      units.push(u({ publisher: 'Trade Desk', placement: 'HTML 728x90 (2x)', ad_unit_size: '728x90', dimensions: '1456x180', media_type: 'HTML', file_format: 'HTML5', build_type: 'html5', max_weight: '200MB', cta: 'Yes', note: 'Separate plan row for 728x90 with a 1456x180 creative dimension.' }));
      units.push(u({ publisher: 'Trade Desk', placement: 'HTML 728x90', ad_unit_size: '728x90', dimensions: '728x90', media_type: 'HTML', file_format: 'HTML5', build_type: 'html5', max_weight: '200MB', cta: 'Yes' }));
      units.push(u({ publisher: 'Meta', placement: 'Meta Video', ad_unit_size: '1080x1080', dimensions: '', ratio: '1:1', media_type: 'Video', length: ':15', max_weight: '4GB', file_format: 'MP4, MOV', build_type: 'video', note: 'Plan says :15 max.' }));
      units.push(u({ publisher: 'YouTube', placement: 'YouTube Video', dimensions: '1920x1080', ratio: '16:9', media_type: 'Video', length: ':15', max_weight: '300MB', file_format: 'MP4', build_type: 'video', conflict_group: 'yt-1920', note: 'Plan row 4 says 300MB MP4.' }));
      units.push(u({ publisher: 'YouTube', placement: 'YouTube Video', dimensions: '1920x1080', ratio: '16:9', media_type: 'Video', length: ':15', max_weight: '500MB', file_format: 'MP4, MOV', build_type: 'video', conflict_group: 'yt-1920', note: 'Plan row 9 says 500MB MP4 or MOV.' }));
      units.push(u({ publisher: 'Trade Desk', placement: 'Trade Desk HTML', ad_unit_size: '300x250', dimensions: '300x250', media_type: 'HTML', file_format: 'HTML5', build_type: 'html5', max_weight: '200MB', cta: 'Yes' }));
      units.push(u({ publisher: 'Trade Desk', placement: 'Trade Desk HTML', ad_unit_size: '300x250', dimensions: '300x250', media_type: 'HTML', file_format: 'HTML5', build_type: 'html5', max_weight: '100MB', cta: 'Yes' }));
    }
    if (payload.docs.some(d => d.name.includes('Meta'))) units.push(u({ publisher: 'Meta', placement: 'Reels', ad_unit_size: '1080x1920', dimensions: '1080x1920', ratio: '9:16', media_type: 'Video', length: ':30', max_weight: '4GB', file_format: 'MOV', build_type: 'video', cta: 'Yes' }));
    const linkReport = (payload.links || []).map(l => /portal/.test(l.url) ? { url: l.url, from: l.from, ok: false, reason: 'needs a login or blocks automated visits' } : { url: l.url, from: l.from, ok: true, title: 'Specs page', reason: '', cut: false });
    return { data: { links: linkReport, notes: all.includes('Tab: Plan') ? 'Read the plan and 4 spec documents: 6 placements across 5 publishers.' : '', issues: ['NYT · Box: no NYT spec sheet; weight taken from the plan notes.', 'Meta · Reels: the specs only accept MOV.'], units } };
  };
  window.firebase = {
    initializeApp() {}, auth: Object.assign(() => authApi, { GoogleAuthProvider }), firestore: () => fs,
    app: () => ({ functions: (region) => ({ httpsCallable: (name) => { window.__calls.push({ callable: name, region }); return readDocuments; } }) })
  };
})();
