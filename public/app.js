/**
 * HWH Media Tracker — the page.
 *
 * Screens: Campaigns (home), and per campaign: Tracker, Full media plan, Documents.
 * Flow: upload documents → Claude reads them (reader.js) → review the proposed
 * builds → save → the team ticks HWH review / Brand review / Brand approved / Delivered.
 *
 * Everything shared lives in store.js; this file only renders and reacts.
 */
{
  /** This site's address, used for "Copy link to this campaign". */
  const appUrl = () => location.origin + location.pathname;

  const TRACK = [['hwh_review', 'HWH review'], ['brand_review', 'Brand review'], ['brand_approved', 'Brand approved'], ['delivered', 'Delivered']];
  const PLAN_FIELDS = ['publisher', 'ad_unit_size', 'media_type', 'length', 'platform', 'dimensions', 'ratio', 'max_weight', 'file_format',
    'creative_guidelines', 'cta', 'other_info', 'placement', 'build_type', 'note', 'source', 'variant', 'deliver_format', 'id', 'campaign', 'due_date'];
  const SNAPSHOT_FIELDS = ['label', 'build_id', 'ad_unit_size', 'media_type', 'length', 'dimensions', 'ratio', 'max_weight', 'file_format', 'deliver_format',
    'creative_guidelines', 'cta', 'due_date', 'publishers', 'platforms', 'other_info'];

  const S = {
    started: false, dbMissing: false, setupMissing: false, signedIn: false, wrongAccount: '', canWrite: true, myName: '',
    campaigns: null, campaignsErr: '', stale: false,
    cid: null, raw: null, data: null, campaignErr: '', campaignStale: false, unsubOne: null,
    tab: 'home', filter: 'all', q: '', open: new Set(), showExcluded: false, showArchived: false,
    pending: [], removeIds: new Set(), review: null, ctl: null, lastReview: {}
  };

  /* ---------------- plumbing ---------------- */
  const $ = (sel) => document.querySelector(sel);
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  let toastTimer;
  function toast(msg, err) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast open' + (err ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, err ? 9000 : 3500);
  }
  function fail(e) { busy(false); toast((e && e.message) || String(e), true); }
  function busy(on, html) {
    $('#busy').classList.toggle('open', !!on);
    if (html) $('#busyMsg').innerHTML = html;
  }
  function fmt(ms) {
    if (!ms) return '';
    const d = new Date(Number(ms));
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }
  const name = (id) => Store.nameOf(id, scheduleRender);
  function ro() { return !S.canWrite || !!(S.data && S.data.campaign.status === 'Archived'); }
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  /* ---------------- dialogs (the page can't use prompt/confirm) ---------------- */
  let dlgDone = null;
  function ask(o) {
    $('#dlgTitle').textContent = o.title || '';
    $('#dlgText').textContent = o.text || '';
    $('#dlgText').style.display = o.text ? '' : 'none';
    $('#dlgOk').textContent = o.ok || 'OK';
    $('#dlgCancel').textContent = o.cancel || 'Cancel';
    $('#dlgCancel').style.display = o.cancel === false ? 'none' : '';
    const field = $('#dlgField');
    field.innerHTML = '';
    let input = null;
    if (o.input !== undefined) {
      input = document.createElement('input');
      input.value = o.input || '';
      input.placeholder = o.placeholder || '';
      if (o.readonly) input.readOnly = true;
      field.appendChild(input);
    }
    $('#dlgScrim').classList.add('open');
    setTimeout(() => (input || $('#dlgOk')).focus(), 30);
    if (input && o.readonly) setTimeout(() => input.select(), 40);
    return new Promise((resolve) => {
      dlgDone = (ok) => {
        $('#dlgScrim').classList.remove('open');
        dlgDone = null;
        resolve(ok ? (input ? input.value : true) : (o.cancelValue !== undefined ? o.cancelValue : null));
      };
    });
  }
  $('#dlg').addEventListener('submit', (e) => { e.preventDefault(); if (dlgDone) dlgDone(true); });
  $('#dlgCancel').addEventListener('click', () => { if (dlgDone) dlgDone(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dlgDone) dlgDone(false); });

  /* ---------------- derive the tracker from stored data ---------------- */
  function hasProgress(st) {
    if (!st) return false;
    const ch = st.checks || {};
    return TRACK.some(t => ch[t[0]] && ch[t[0]].v === true) || !!String(st.notes || '').trim();
  }

  function derive(raw) {
    const c = raw.campaign;
    if (!c) return null;
    const v = Number(c.plan_version) || 0;
    const units = Object.values(raw.chunks)
      .filter(ch => ch.version === v)
      .sort((a, b) => a.index - b.index)
      .flatMap(ch => (ch.units || []).map(u => Object.assign({}, u)));
    const groups = HWH.groupUnits(units);
    const idOf = {};
    groups.forEach(g => g.unit_ids.forEach(id => { idOf[id] = g.build_id; }));
    units.forEach(u => { u.build_id = idOf[u.id] || ''; });

    const seen = {};
    const teamFields = (row, st) => {
      const ch = st.checks || {};
      TRACK.forEach(t => {
        const x = ch[t[0]] || {};
        row[t[0]] = x.v === true;
        row[t[0] + '_by'] = x.v === true ? x.by || '' : '';
        row[t[0] + '_at'] = x.v === true ? x.at || '' : '';
      });
      row.notes = st.notes || '';
      const edits = Array.isArray(st.edits) ? st.edits : [];
      edits.forEach(e => { if (e && e.f) row[e.f] = String(e.v == null ? '' : e.v); });
      row.edited_fields = edits.map(e => e.f).join(', ');
    };
    const builds = groups.map(g => {
      const key = Store.keyFor(g.build_id);
      seen[key] = true;
      const st = raw.builds[key] || {};
      const row = Object.assign({}, g, { key: key });
      row.status = st.status === 'Excluded' ? 'Excluded' : 'Active';
      if (g.parser_notes) row.flags = [g.flags, 'Parser: ' + g.parser_notes].filter(Boolean).join('\n');
      teamFields(row, st);
      return row;
    });
    Object.keys(raw.builds).forEach(key => {
      if (seen[key]) return;
      const st = raw.builds[key];
      if (!hasProgress(st) || !st.snapshot) return;
      const row = Object.assign({}, st.snapshot, { key: key, unit_count: 0, flags: '', merge_notes: '' });
      row.status = st.status === 'Excluded' ? 'Excluded' : 'Not on plan';
      teamFields(row, st);
      builds.push(row);
    });
    return { campaign: c, units: units, planView: planView(units, groups, raw), builds: sortBuilds(builds), sources: raw.sources };
  }

  /**
   * The Full media plan as the team sees it: each placement with its build's Tracker edits
   * applied (publisher, ratio, weight, formats, guidelines, CTA). The stored units stay as
   * read from the documents, so "Reset to plan values" can always go back.
   */
  function planView(units, groups, raw) {
    const FIELD = { publishers: 'publisher', ratio: 'ratio', max_weight: 'max_weight', file_format: 'file_format', creative_guidelines: 'creative_guidelines', cta: 'cta', length: 'length', due_date: 'due_date' };
    const editsFor = {};
    groups.forEach(g => {
      const st = raw.builds[Store.keyFor(g.build_id)];
      if (st && Array.isArray(st.edits) && st.edits.length) editsFor[g.build_id] = st.edits;
    });
    // Same order as every other list: Video, HTML, Static; widest first; shortest video first.
    const rank = (u) => (/video/i.test(u.media_type) || u.build_type === 'video') ? 0 : ((/^html/i.test(u.media_type) || u.build_type === 'html5') ? 1 : ((/^other/i.test(u.media_type) || u.build_type === 'other') ? 3 : 2));
    const wh = (u) => { const d = HWH.parseDims(u.ad_unit_size) || HWH.parseDims(u.dimensions); return d ? d.split('x').map(Number) : [0, 0]; };
    const ordered = units.slice().sort((a, b) => rank(a) - rank(b) || wh(b)[0] - wh(a)[0] || wh(b)[1] - wh(a)[1] ||
      HWH.parseSeconds(a.length) - HWH.parseSeconds(b.length) || String(a.publisher).localeCompare(String(b.publisher)));
    return ordered.map(u => {
      const edits = editsFor[u.build_id];
      if (!edits) return u;
      const v = Object.assign({}, u, { _edited: [] });
      edits.forEach(e => {
        const f = FIELD[e && e.f];
        if (!f) return;
        let val = String(e.v == null ? '' : e.v);
        if (f === 'publisher') {
          // A merged build's publisher line ("ESPN, NYT") maps back name by name when the counts match.
          const orig = [...new Set(units.filter(x => x.build_id === u.build_id).map(x => String(x.publisher || '').trim()).filter(Boolean))];
          const next = (/\s·\s/.test(val) ? val.split(/\s+·\s+/) : val.split(/\s*,\s*/)).map(x => x.trim()).filter(Boolean);
          if (orig.length > 1 && next.length === orig.length) val = next[orig.indexOf(String(u.publisher || '').trim())] || val;
        }
        if (val !== String(v[f] || '')) { v[f] = val; v._edited.push(f); }
      });
      return v;
    });
  }

  /**
   * Tracker order: Video, then HTML, then Static; within each, widest first (the first number
   * of the ad unit size, e.g. 728 in 728x90), then tallest; shortest video first.
   */
  function sortBuilds(list) {
    const rank = (b) => b.media_type === 'Video' ? 0 : (b.media_type === 'HTML' ? 1 : (b.media_type === 'Other' ? 3 : 2));
    const wh = (b) => {
      const m = /(\d+)\s*[x×]\s*(\d+)/.exec(String(b.ad_unit_size || '') + ' ' + String(b.dimensions || ''));
      return m ? [Number(m[1]), Number(m[2])] : [0, 0];
    };
    const secs = (b) => HWH.parseSeconds(b.length);
    return list.slice().sort((a, b) =>
      pubKey(a).localeCompare(pubKey(b)) ||
      rank(a) - rank(b) || wh(b)[0] - wh(a)[0] || wh(b)[1] - wh(a)[1] || secs(a) - secs(b) || String(a.build_id).localeCompare(String(b.build_id)));
  }
  /** The publisher group a build is listed under: its publisher, or all of them for a shared build. */
  function pubLabel(b) { return String(b.publishers || '').split(/\s+·\s+|\s*,\s*(?![^()]*\))/).map(x => x.trim()).filter(Boolean).join(' · ') || 'No publisher'; }
  function pubKey(b) { return pubLabel(b).toLowerCase(); }

  function isLive(b) { return b.status !== 'Excluded' && b.status !== 'Not on plan'; }
  function editedSet(b) { return new Set(String(b.edited_fields || '').split(',').map(x => x.trim()).filter(Boolean)); }

  function countsOf(builds) {
    const live = builds.filter(isLive);
    const c = { builds: live.length, placements: live.reduce((a, b) => a + Number(b.unit_count || 0), 0) };
    TRACK.forEach(t => { c[t[0]] = live.filter(b => b[t[0]]).length; });
    return c;
  }

  /** After one of our own changes, keep the campaign list's progress counts current. */
  function syncCounts() {
    setTimeout(() => {
      const d = S.data;
      if (!d || ro()) return;
      const next = countsOf(d.builds);
      const cur = d.campaign.counts || {};
      if (Object.keys(next).some(k => Number(cur[k]) !== next[k])) {
        Store.updateCampaign(d.campaign.id, { counts: next }).catch(() => {});
      }
    }, 500);
  }

  function snapshotOf(b) {
    const s = {};
    SNAPSHOT_FIELDS.forEach(f => { s[f] = b[f] == null ? '' : String(b[f]); });
    return s;
  }
  function buildByKey(key) { return S.data && S.data.builds.find(x => x.key === key); }

  /* ---------------- header ---------------- */
  function renderHeader() {
    const home = S.tab === 'home';
    document.body.classList.toggle('is-home', home);
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
    $('#who').textContent = (S.myName || '').split(' ')[0] || 'Account';
    $('#whoBtn').style.visibility = S.signedIn ? '' : 'hidden';
    document.querySelectorAll('#menu .cmenu').forEach(el => { el.style.display = home || !S.data ? 'none' : ''; });
    if (home || !S.data) return;
    $('#mArchive').textContent = S.data.campaign.status === 'Archived' ? 'Restore this campaign' : 'Archive this campaign';
    $('#mArchive').style.display = S.canWrite ? '' : 'none';
    $('#mRename').style.display = ro() ? 'none' : '';
  }

  /* ---------------- tracker ---------------- */
  function filtered(list) {
    const q = S.q.trim().toLowerCase();
    return list.filter(b => {
      if (S.filter === 'static' && String(b.media_type).indexOf('Static') !== 0) return false;
      if (S.filter === 'html' && b.media_type !== 'HTML') return false;
      if (S.filter === 'video' && b.media_type !== 'Video') return false;
      if (S.filter === 'check' && !b.flags) return false;
      if (S.filter === 'open' && b.delivered) return false;
      if (q && ![b.ad_unit_size, b.dimensions, b.publishers, b.file_format, b.creative_guidelines, b.notes].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function banners() {
    let h = '';
    const c = S.data && S.data.campaign;
    if (c && Array.isArray(c.split_into) && c.split_into.length) {
      const live = c.split_into.map(x => (S.campaigns || []).find(k => k.id === x.id && k.status !== 'Archived')).filter(Boolean);
      if (live.length) h += `<div class="banner split">This plan covers several campaigns, each with its own tracker: ${live.map(k => `<a href="#c-${esc(k.id)}">${esc(k.name)}</a>`).join(' · ')}. Upload an updated plan here to update them all.</div>`;
    }
    if (c && c.plan_campaign && c.parent_id) {
      const par = (S.campaigns || []).find(k => k.id === c.parent_id);
      h += `<div class="banner split">“${esc(c.plan_campaign)}” from ${par ? `<a href="#c-${esc(par.id)}">${esc(par.name)}</a>` : 'a plan with several campaigns'}. Re-reading here keeps only this campaign's placements.</div>`;
    }
    if (S.campaignStale || S.stale) h += `<div class="banner">Can't reach the tracker's storage right now. What you see may be out of date.</div>`;
    return h;
  }

  function renderTracker() {
    const d = S.data;
    const live = d.builds.filter(isLive);
    const off = d.builds.filter(b => b.status === 'Not on plan');
    const excluded = d.builds.filter(b => b.status === 'Excluded');
    let h = banners();

    if (d.campaign.status === 'Archived') {
      h += `<div class="banner" style="display:flex;align-items:center;gap:12px;justify-content:space-between;flex-wrap:wrap">
        <span>Archived by ${esc(name(d.campaign.archived_by))} on ${esc(fmt(d.campaign.archived_at))}. It's read-only until restored.</span>
        ${S.canWrite ? `<button class="btn sm" data-restore-campaign="${esc(d.campaign.id)}">Restore campaign</button>` : ''}</div>`;
    }
    h += `<div class="titlebar"><div><div class="eyebrow"><a href="#" style="text-decoration:none">← All campaigns</a></div><h1 id="campName" title="${ro() ? '' : 'Click to rename'}">${esc(d.campaign.name)}</h1></div>
      <div class="actions">${ro() || !d.units.length ? '' : '<button class="btn" id="backToReview" title="Reopen the review screen to fix something and save again">↩ Back to review</button>'}${ro() ? '' : '<button class="btn" id="uploadBtn">⬆ Upload plan &amp; specs</button>'}</div></div>`;

    if (!d.builds.length) {
      h += `<div class="tablewrap"><div class="empty"><h2>No media plan yet</h2>
        <p>Upload the media plan and spec sheets. You'll see the list of builds to check before anything is saved.</p>
        ${ro() ? '' : '<button class="btn pink" id="uploadBtn2">Upload plan &amp; specs</button>'}</div></div>`;
      $('#main').innerHTML = h;
      return;
    }

    const n = live.length;
    const stat = (k, label) => {
      const c = live.filter(b => b[k]).length;
      return `<div class="stat"><div class="k">${label}</div><div class="v">${c} <small>/ ${n}</small></div><div class="bar"><i style="width:${n ? Math.round(c / n * 100) : 0}%"></i></div></div>`;
    };
    const placements = live.reduce((a, b) => a + Number(b.unit_count || 0), 0);
    h += `<div class="summary">
      <div class="stat"><div class="k">Builds</div><div class="v">${n} <small>from ${placements} placements</small></div></div>
      ${TRACK.map(t => stat(t[0], t[1])).join('')}
    </div>`;

    const counts = {
      all: live.length,
      static: live.filter(b => String(b.media_type).indexOf('Static') === 0).length,
      html: live.filter(b => b.media_type === 'HTML').length,
      video: live.filter(b => b.media_type === 'Video').length,
      check: live.filter(b => b.flags).length,
      open: live.filter(b => !b.delivered).length
    };
    const chip = (k, label) => `<button class="chip ${S.filter === k ? 'on' : ''}" data-filter="${k}">${label}<span class="n">${counts[k]}</span></button>`;
    h += `<div class="toolbar">${chip('all', 'All Units')}${chip('video', 'Video')}${counts.html ? chip('html', 'HTML') : ''}${chip('static', 'Static')}
      <input class="search" id="search" placeholder="Search size, publisher, format…" value="${esc(S.q)}" aria-label="Search builds"></div>`;

    h += buildTable(filtered(live), 'live');

    if (off.length) {
      h += `<div class="section-h">No longer on the plan · ${off.length}</div>
        <p class="muted" style="margin:-4px 0 10px;font-size:13px">These builds dropped off the latest plan. They're kept because someone ticked a box or left a note. Remove them once you've confirmed they aren't needed.</p>`;
      h += buildTable(off, 'off');
    }
    if (excluded.length) {
      h += `<div class="section-h">Removed by the team · ${excluded.length} <button class="btn sm ghost" id="toggleExcluded">${S.showExcluded ? 'Hide' : 'Show'}</button></div>`;
      if (S.showExcluded) h += buildTable(excluded, 'excluded');
    }
    $('#main').innerHTML = h;
  }

  function buildTable(list, mode) {
    if (!list.length) return `<div class="tablewrap"><div class="empty" style="padding:36px">Nothing matches this filter.</div></div>`;
    let h = `<div class="tablewrap"><table><thead><tr>
      <th>Ad unit size</th><th>Media type</th><th>Length</th><th>Ratio</th><th>Dimensions</th><th>Max weight</th><th>Deliver as</th><th>Creative guidelines</th><th class="c">CTA</th><th>Due</th>
      ${TRACK.map(t => `<th class="c">${t[1].replace(' ', '<br>')}</th>`).join('')}<th></th></tr></thead><tbody>`;
    const counts = {};
    list.forEach(b => { counts[pubKey(b)] = (counts[pubKey(b)] || 0) + 1; });
    let lastPub = null;
    list.slice().sort((a, b) => pubKey(a).localeCompare(pubKey(b))).forEach(b => {
      if (pubKey(b) !== lastPub) {
        lastPub = pubKey(b);
        h += `<tr class="pubgroup"><td colspan="15">${esc(pubLabel(b))}<span class="n">${counts[lastPub]} build${counts[lastPub] === 1 ? '' : 's'}</span></td></tr>`;
      }
      const ed = editedSet(b);
      const dash = '<span class="muted">—</span>';
      const cell = (k, cls, text) => {
        const inner = text != null ? text : (esc(b[k]) || dash);
        return ro() ? `<span class="${cls || ''}">${inner}</span>`
          : `<span class="editable ${ed.has(k) ? 'edited' : ''} ${cls || ''}" data-edit="${k}" data-id="${esc(b.key)}" title="Click to edit">${inner}</span>`;
      };
      const isOpen = S.open.has(b.key);
      const pubs = String(b.publishers || '').split(/\s+·\s+/).map(x => x.trim()).filter(Boolean);
      const pubLine = pubs.length > 3 ? pubs.slice(0, 3).join(' · ') + ` +${pubs.length - 3}` : pubs.join(' · ');
      h += `<tr class="row ${b.delivered ? 'done' : ''}">
        <td><div style="display:flex;gap:4px"><button class="exp" data-open="${esc(b.key)}" aria-label="Show details" title="Show details">${isOpen ? '▾' : '▸'}</button><div>
          <div class="u-size">${esc(b.ad_unit_size || b.dimensions || (b.ratio ? b.ratio + ' ratio' : 'Unsized'))}</div>
          <div class="u-sub">${ro() ? esc(pubLine || '—') : `<span class="editable ${ed.has('publishers') ? 'edited' : ''}" data-edit="publishers" data-id="${esc(b.key)}" title="Click to edit the publisher">${esc(pubLine || '—')}</span>`}</div>
        </div></div></td>
        <td class="val">${esc(b.media_type)}</td>
        <td class="val">${cell('length')}</td>
        <td class="val">${cell('ratio')}</td>
        <td class="val">${esc(b.dimensions) || dash}</td>
        <td class="val">${cell('max_weight')}</td>
        <td>${deliverCell(b, cell)}</td>
        <td>${cell('creative_guidelines', '', b.creative_guidelines ? `<div class="gl full">${esc(b.creative_guidelines)}</div>` : dash)}</td>
        <td class="c">${cell('cta', b.cta === 'Yes' ? 'cta-yes' : '', esc(b.cta) || '<span class="muted">?</span>')}</td>
        <td class="val due">${cell('due_date', isOverdue(b) ? 'overdue' : '', b.due_date ? esc(HWH.dueLabel(b.due_date)) : dash)}</td>
        ${TRACK.map(t => {
          const by = b[t[0] + '_by'];
          const tip = by ? 'Ticked by ' + name(by) + ' · ' + fmt(b[t[0] + '_at']) : t[1];
          return `<td class="chk"><input type="checkbox" class="box" data-check="${t[0]}" data-id="${esc(b.key)}" ${b[t[0]] ? 'checked' : ''} ${ro() ? 'disabled' : ''} title="${esc(tip)}" aria-label="${t[1]}"></td>`;
        }).join('')}
        <td>${ro() ? '' : mode === 'excluded'
          ? `<button class="btn sm" data-restore="${esc(b.key)}">Restore</button>`
          : `<button class="x" data-exclude="${esc(b.key)}" title="Remove from tracker" aria-label="Remove from tracker">✕</button>`}</td>
      </tr>`;
      if (isOpen) h += detailRow(b);
    });
    return h + '</tbody></table></div>';
  }

  /** Past its due date and not delivered yet. */
  function isOverdue(b) {
    const ms = HWH.parseDate(b.due_date);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return !b.delivered && ms != null && ms < today.getTime();
  }

  /** Tracker "Deliver as": a dropdown when the build accepts several formats, plus what the specs accept. */
  function deliverCell(b, cell) {
    const opts = Array.isArray(b.format_options) ? b.format_options : [];
    const flag = b.not_mp4 ? '<span class="flag inline" title="Video that won\'t be delivered as MP4">Not MP4</span>' : '';
    // Only one accepted format: show just that (click it to correct the accepted formats).
    if (opts.length <= 1) return cell('file_format', '', b.deliver_format ? `<b>${esc(b.deliver_format)}</b>` : null) + flag;
    let h;
    if (!ro() && Number(b.unit_count)) {
      h = `<select class="dsel" data-deliver="${esc(b.key)}" aria-label="Deliver as">${b.deliver_key ? '' : '<option value="" selected>Mixed</option>'}${opts.map(o => `<option value="${esc(o)}" ${o === b.deliver_key ? 'selected' : ''}>${esc(HWH.fmtLabel(o))}</option>`).join('')}</select>`;
    } else {
      h = `<b>${esc(b.deliver_format) || '<span class="muted">—</span>'}</b>`;
    }
    return h + flag + `<div class="u-meta">Accepts ${cell('file_format')}</div>`;
  }

  function detailRow(b) {
    const units = Number(b.unit_count) ? S.data.units.filter(u => u.build_id === b.build_id) : [];
    const ed = editedSet(b);
    const merged = units.length > 1;
    let h = `<tr class="detail"><td colspan="15">`;
    if (b.flags) h += `<div class="note" style="border-color:var(--amber)">${esc(b.flags)}</div>`;
    if (b.merge_notes) h += `<div class="note">${esc(b.merge_notes)}</div>`;
    h += `<div class="detail-grid">
      <div><h4>Creative guidelines (all placements)</h4><pre>${esc(b.creative_guidelines) || '<span class="muted">None listed</span>'}</pre></div>
      <div><h4>Other info</h4><pre>${esc(b.other_info) || '<span class="muted">None</span>'}</pre>
        <h4 style="margin-top:14px">Team notes</h4><textarea data-notes="${esc(b.key)}" ${ro() ? 'readonly' : ''} placeholder="Anything the team should know about this build" aria-label="Team notes">${esc(b.notes)}</textarea></div>
    </div>`;
    if (ed.size) {
      const LABEL = { publishers: 'Publisher', length: 'Length', ratio: 'Ratio', max_weight: 'Max Weight', file_format: 'Accepted Formats', creative_guidelines: 'Creative Guidelines', cta: 'CTA', due_date: 'Due Date' };
      h += `<p class="muted" style="font-size:13px">Edited on the tracker: ${esc([...ed].map(f => LABEL[f] || f).join(', '))} ${ro() ? '' : `<button class="btn sm" data-reset="${esc(b.key)}" style="margin-left:8px">Reset to plan values</button>`}</p>`;
    }
    if (!Number(b.unit_count)) h += `<p class="muted" style="font-size:13px">Not on the current plan.</p>`;
    if (units.length) {
      h += `<h4>${units.length} placement${units.length === 1 ? '' : 's'} on plan in this build ${merged ? '<span class="muted" style="text-transform:none;letter-spacing:0">— choose “Separate build” to make a placement its own version</span>' : ''}</h4>
        <div style="overflow-x:auto"><table class="sub"><thead><tr><th>Publisher</th><th>Placement</th><th>Platform</th><th>Weight</th><th>Format</th><th>CTA</th><th>Source</th><th>Build</th></tr></thead><tbody>`;
      units.forEach(u => {
        h += `<tr><td>${esc(u.publisher)}</td><td>${esc(u.placement)}</td><td>${esc(u.platform)}</td><td class="val">${esc(u.max_weight)}</td>
          <td>${esc(u.file_format)}</td><td>${esc(u.cta)}</td><td class="muted">${esc(u.source)}</td>
          <td>${variantSelect(u.variant, `data-variant="${esc(u.id)}" ${ro() ? 'disabled' : ''} aria-label="Build for this placement"`, units.length === 1)}</td></tr>`;
      });
      h += `</tbody></table></div>`;
    }
    return h + '</td></tr>';
  }

  function variantSelect(v, attr, solo) {
    v = String(v || '');
    const opts = [['', solo ? 'Single build' : 'Shared build'], ['2', 'Separate build 2'], ['3', 'Separate build 3'], ['4', 'Separate build 4']];
    return `<select ${attr}>${opts.map(o => `<option value="${o[0]}" ${o[0] === v ? 'selected' : ''}>${o[1]}</option>`).join('')}<option disabled>──────────</option><option value="delete">Remove this deliverable</option></select>`;
  }

  /* ---------------- full plan + documents ---------------- */
  const PLAN_VIEW = [['publisher', 'Publisher'], ['ad_unit_size', 'Size'], ['media_type', 'Media type'], ['length', 'Length'], ['platform', 'Platform'],
    ['ratio', 'Ratio'], ['dimensions', 'Dimensions'], ['max_weight', 'Max weight'], ['file_format', 'Format'], ['creative_guidelines', 'Creative guidelines'],
    ['cta', 'CTA'], ['due_date', 'Due'], ['other_info', 'Other info'], ['placement', 'Placement'], ['source', 'Source']];

  function renderPlan() {
    const d = S.data;
    let h = banners() + `<div class="titlebar"><div><div class="eyebrow">${esc(d.campaign.name)}</div><h1 style="cursor:default">Full media plan</h1></div>
      <div class="actions"><button class="btn" data-export>Download Excel</button><button class="btn pink" data-gsheet>Google Sheet</button></div></div>
      <p class="muted" style="margin:0 0 14px">All ${d.units.length} placements, with every spec Claude found. Edits made on the Tracker show here too, marked with a pink dot, and are kept when a new plan is uploaded.</p>`;
    if (!d.units.length) { $('#main').innerHTML = h + `<div class="tablewrap"><div class="empty">No plan uploaded yet.</div></div>`; return; }
    h += `<div class="tablewrap"><table><thead><tr>${PLAN_VIEW.map(c => `<th>${c[1]}</th>`).join('')}</tr></thead><tbody>`;
    d.planView.forEach(u => {
      const ed = u._edited || [];
      const mark = (f, html) => ed.includes(f) ? `<span class="edited" title="Edited on the Tracker">${html}</span>` : html;
      h += `<tr class="row">${PLAN_VIEW.map(c => c[0] === 'creative_guidelines' || c[0] === 'other_info'
        ? `<td>${mark(c[0], `<div class="gl full" style="max-width:280px">${esc(u[c[0]])}</div>`)}</td>`
        : `<td class="${['ad_unit_size', 'dimensions', 'max_weight', 'length'].includes(c[0]) ? 'val' : ''}">${mark(c[0], esc(u[c[0]]))}</td>`).join('')}</tr>`;
    });
    $('#main').innerHTML = h + '</tbody></table></div>';
  }

  function renderSources() {
    const d = S.data;
    let h = banners() + `<div class="titlebar"><div><div class="eyebrow">${esc(d.campaign.name)}</div><h1 style="cursor:default">Documents</h1></div>
      <div class="actions">${ro() ? '' : '<button class="btn" id="uploadBtn">⬆ Upload plan &amp; specs</button>'}</div></div>`;
    if (!d.sources.length) { $('#main').innerHTML = h + `<div class="tablewrap"><div class="empty">No documents yet.</div></div>`; return; }
    h += `<div class="tablewrap"><table><thead><tr><th>Document</th><th>Kind</th><th>Status</th><th>Added by</th><th>Added</th><th>Note</th></tr></thead><tbody>`;
    d.sources.slice().reverse().forEach(s => {
      const nm = /^https:\/\/docs\.google\.com\//.test(s.link || '')
        ? `<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.name)}</a>` : esc(s.name);
      h += `<tr class="row"><td>${nm}</td><td><span class="kind">${esc(s.kind)}</span></td>
        <td>${s.status === 'Active' ? 'In use' : '<span class="muted">Replaced</span>'}</td><td>${esc(name(s.added_by))}</td><td class="val">${esc(fmt(s.added_at))}</td>
        <td class="muted" style="font-size:12.5px">${esc(s.note)}</td></tr>`;
    });
    $('#main').innerHTML = h + '</tbody></table></div>';
  }

  /* ---------------- campaigns home ---------------- */
  function progress(c, k) {
    const counts = c.counts || {};
    const n = Number(counts.builds) || 0, v = Number(counts[k]) || 0;
    if (!n) return '<span class="muted">—</span>';
    return `<div class="prog"><span class="val">${v} / ${n}</span><div class="bar"><i style="width:${Math.round(v / n * 100)}%"></i></div></div>`;
  }

  function renderHome() {
    if (S.setupMissing) {
      $('#main').innerHTML = `<div class="empty"><h2>The tracker isn't set up yet</h2><p>Whoever deploys it needs to add the Firebase settings and the HWH email domain. See “Setup” in the README on GitHub.</p></div>`;
      return;
    }
    if (S.dbMissing) {
      $('#main').innerHTML = `<div class="empty"><h2>Couldn't start the tracker</h2><p>Part of the page didn't load. Check your connection and reload.</p></div>`;
      return;
    }
    if (!S.signedIn) {
      $('#main').innerHTML = `<div class="empty"><h2>HWH Media Tracker</h2>
        ${S.wrongAccount
          ? `<p>You're signed in as ${esc(S.wrongAccount)}. The tracker is for HWH accounts (@${esc(Store.domain())}) only.</p><button class="btn pink" id="switchAccount">Use my HWH account</button>`
          : `<p>Sign in with your HWH Google account (@${esc(Store.domain())}) to see and track campaigns.</p><button class="btn pink" id="signIn">Sign in with Google</button>`}</div>`;
      return;
    }
    if (S.campaignsErr) {
      $('#main').innerHTML = `<div class="empty"><h2>Couldn't load campaigns</h2><p>${esc(S.campaignsErr)}</p></div>`;
      return;
    }
    if (!S.campaigns) {
      $('#main').innerHTML = `<div class="empty"><div class="spin" style="margin:0 auto"></div><p>${S.stale ? 'Still trying to reach the tracker\'s storage…' : 'Loading campaigns…'}</p></div>`;
      return;
    }
    const all = S.campaigns.slice().sort((a, b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
    const live = all.filter(c => c.status !== 'Archived');
    const archived = all.filter(c => c.status === 'Archived');
    let h = banners();
    h += `<div class="titlebar"><div><div class="eyebrow">High Wide &amp; Handsome</div><h1 style="cursor:default">Campaigns</h1></div>
      <div class="actions">${S.canWrite ? '<button class="btn pink" id="newCampaign">+ New campaign</button>' : ''}</div></div>`;
    const table = (list, isArchived) => `<div class="tablewrap"><table><thead><tr><th>Campaign</th><th>HWH reviewed</th><th>Brand approved</th><th>Delivered</th>
      <th>${isArchived ? 'Archived' : 'Last change'}</th><th></th></tr></thead><tbody>${list.map(c => {
        const nb = Number((c.counts || {}).builds) || 0;
        return `<tr class="row">
        <td><div class="camp-name"><a href="#c-${esc(c.id)}">${esc(c.name)}</a></div>
          <div class="u-sub">${nb ? nb + ' builds' : 'No plan yet'} · ${esc(name(c.created_by))}</div></td>
        <td>${progress(c, 'hwh_review')}</td><td>${progress(c, 'brand_approved')}</td><td>${progress(c, 'delivered')}</td>
        <td class="val muted">${esc(fmt(isArchived ? c.archived_at : (c.updated_at || c.created_at)))}</td>
        <td style="text-align:right">${!S.canWrite ? '' : isArchived
          ? `<button class="btn sm" data-restore-campaign="${esc(c.id)}">Restore</button>`
          : `<button class="btn sm ghost" data-archive-campaign="${esc(c.id)}">Archive</button>`}</td></tr>`;
      }).join('')}</tbody></table></div>`;
    if (live.length) h += table(live, false);
    else h += `<div class="tablewrap"><div class="empty"><h2>No live campaigns</h2><p>Start one, then upload its media plan and specs.</p>
      ${S.canWrite ? '<button class="btn pink" id="newCampaign2">+ New campaign</button>' : ''}</div></div>`;
    if (archived.length) {
      h += `<div class="section-h">Archived · ${archived.length} <button class="btn sm ghost" id="toggleArchived">${S.showArchived ? 'Hide' : 'Show'}</button></div>`;
      if (S.showArchived) h += table(archived, true);
    }
    $('#main').innerHTML = h;
  }

  function render() {
    renderHeader();
    if (S.tab === 'home' || !S.signedIn) { renderHome(); return; }
    if (S.campaignErr) {
      $('#main').innerHTML = `<div class="empty"><h2>Couldn't open this campaign</h2><p>${esc(S.campaignErr)}</p><a href="#" class="btn">← All campaigns</a></div>`;
      return;
    }
    if (!S.data) {
      const gone = S.raw && S.raw.loaded.campaign && !S.raw.campaign;
      $('#main').innerHTML = gone
        ? `<div class="empty"><h2>This campaign doesn't exist</h2><p>The link may be wrong, or the campaign was removed.</p><a href="#" class="btn">← All campaigns</a></div>`
        : `<div class="empty"><div class="spin" style="margin:0 auto"></div><p>${S.campaignStale ? 'Still trying to reach the tracker\'s storage…' : 'Loading campaign…'}</p></div>`;
      return;
    }
    if (S.tab === 'plan') renderPlan();
    else if (S.tab === 'sources') renderSources();
    else renderTracker();
  }

  /* ---------------- routing (#c-<id> opens a campaign) ---------------- */
  function go(cid) {
    const want = cid ? '#c-' + cid : '';
    if (location.hash === want || (!cid && (location.hash === '' || location.hash === '#'))) route(cid);
    else location.hash = want;
  }
  function fromHash() {
    const m = /^#c-([A-Za-z0-9]+)$/.exec(location.hash);
    route(m ? m[1] : null);
  }
  function route(cid) {
    if (S.unsubOne && S.cid !== cid) { S.unsubOne(); S.unsubOne = null; }
    if (cid && S.cid === cid && S.unsubOne) { if (S.tab === 'home') S.tab = 'tracker'; render(); return; }
    S.open.clear(); S.filter = 'all'; S.q = ''; S.showExcluded = false;
    S.cid = cid; S.raw = null; S.data = null; S.campaignErr = ''; S.campaignStale = false;
    S.tab = cid ? 'tracker' : 'home';
    $('#menu').classList.remove('open');
    render();
    window.scrollTo(0, 0);
    if (!cid || S.dbMissing || !S.started || !S.signedIn) return;
    S.unsubOne = Store.watchCampaign(cid,
      (raw) => { if (S.cid !== cid) return; S.raw = raw; S.data = derive(raw); S.campaignStale = false; scheduleRender(); },
      () => { if (S.cid === cid) { S.campaignStale = true; scheduleRender(); } },
      (e) => { if (S.cid === cid) { S.campaignErr = e.message; scheduleRender(); } });
  }

  /* ---------------- campaign actions ---------------- */
  async function newCampaign() {
    const nm = await ask({ title: 'New campaign', text: 'Name the campaign, e.g. “Tree Top Apple Crisps K-12 2027”.', input: '', ok: 'Create' });
    if (!nm || !nm.trim()) return;
    const clean = nm.trim();
    const clash = (S.campaigns || []).find(c => c.status !== 'Archived' && String(c.name).trim().toLowerCase() === clean.toLowerCase());
    if (clash) {
      const again = await ask({ title: 'That name is taken', text: `A live campaign called “${clash.name}” already exists.`, ok: 'Create another anyway', cancel: 'Open the existing one', cancelValue: 'open' });
      if (again === 'open') { go(clash.id); return; }
      if (!again) return;
    }
    busy(true, 'Creating the campaign…');
    try {
      const cid = await Store.createCampaign(clean);
      busy(false);
      go(cid);
      toast('Campaign created. Upload its media plan and specs to get started.');
    } catch (e) { fail(e); }
  }

  async function archiveCampaign(id) {
    const c = (S.campaigns || []).find(x => x.id === id) || (S.data && S.data.campaign);
    if (!c) return;
    const ok = await ask({ title: `Archive “${c.name}”?`, text: 'It moves to the Archived list and becomes read-only. Nothing is deleted, and anyone can restore it.', ok: 'Archive' });
    if (!ok) return;
    try {
      await Store.updateCampaign(id, { status: 'Archived', archived_by: Store.me() || '', archived_at: Date.now() });
      toast('Archived.');
      if (S.cid === id) go(null);
    } catch (e) { fail(e); }
  }

  async function restoreCampaign(id) {
    try {
      await Store.updateCampaign(id, { status: 'Active', archived_by: '', archived_at: 0 });
      toast('Restored.');
    } catch (e) { fail(e); }
  }

  async function rename() {
    if (!S.data || ro()) return;
    const nm = await ask({ title: 'Rename campaign', input: S.data.campaign.name, ok: 'Save' });
    if (!nm || !nm.trim() || nm.trim() === S.data.campaign.name) return;
    try { await Store.updateCampaign(S.cid, { name: nm.trim() }); } catch (e) { fail(e); }
  }

  async function copyLink() {
    $('#menu').classList.remove('open');
    const link = appUrl() + '#c-' + S.cid;
    const ok = await ask({ title: 'Link to this campaign', text: 'Anyone at HWH can open it after signing in.', input: link, readonly: true, ok: 'Copy', cancel: 'Close' });
    if (ok) {
      try { await navigator.clipboard.writeText(link); toast('Link copied.'); } catch (e) { toast('Select the link and copy it.', true); }
    }
  }

  /* ---------------- build actions ---------------- */
  async function patch(key, partial) {
    const b = buildByKey(key);
    try {
      await Store.patchBuild(S.cid, key, partial, b && Number(b.unit_count) ? snapshotOf(b) : null);
      syncCounts();
    } catch (e) { fail(e); }
  }
  function currentEdits(key) {
    const st = (S.raw && S.raw.builds[key]) || {};
    return Array.isArray(st.edits) ? st.edits.slice() : [];
  }

  async function savePlanUnits(units, keepHistory) {
    const clean = units.map(u => {
      const o = {};
      PLAN_FIELDS.forEach(f => { o[f] = u[f] == null ? '' : String(u[f]); });
      if (!o.id) o.id = newId();
      return o;
    });
    await Store.savePlan(S.cid, S.data.campaign, clean, S.data.units.map(u => {
      const o = {}; PLAN_FIELDS.forEach(f => { o[f] = u[f] == null ? '' : String(u[f]); }); return o;
    }), keepHistory);
    return clean;
  }

  async function setVariant(unitId, value) {
    const units = S.data.units.map(u => u.id === unitId ? Object.assign({}, u, { variant: value }) : u);
    busy(true, 'Updating builds…');
    try { await savePlanUnits(units, false); busy(false); syncCounts(); toast('Builds updated.'); } catch (e) { fail(e); }
  }

  async function deleteUnit(unitId) {
    const units = S.data.units.filter(u => u.id !== unitId);
    busy(true, 'Removing the deliverable…');
    try { await savePlanUnits(units, false); busy(false); syncCounts(); toast('Deliverable removed.'); } catch (e) { fail(e); }
  }

  /* ---------------- exports: Excel file and Google Sheet ---------------- */

  /** The three tabs both exports share: [{title, head, rows, widths}]. */
  function exportTabs(d) {
    const yes = (v) => v ? 'Yes' : '';
    return [
      { title: 'Builds',
        head: ['Ad unit size', 'Media type', 'Length', 'Ratio', 'Dimensions', 'Max weight', 'Deliver as', 'File format', 'Creative guidelines', 'CTA', 'Due',
          'HWH review', 'Brand review', 'Brand approved', 'Delivered', 'Status', 'Publishers', 'Platforms', 'Placements', 'Check',
          'Merge notes', 'Team notes', 'Other info', 'HWH review by', 'Brand review by', 'Brand approved by', 'Delivered by', 'Edited on tracker'],
        rows: d.builds.map(b => [b.ad_unit_size, b.media_type, b.length, b.ratio, b.dimensions, b.max_weight, b.deliver_format, b.file_format, b.creative_guidelines, b.cta, b.due_date,
          yes(b.hwh_review), yes(b.brand_review), yes(b.brand_approved), yes(b.delivered), b.status, b.publishers, b.platforms, Number(b.unit_count) || 0,
          b.flags, b.merge_notes, b.notes, b.other_info,
          ...TRACK.map(t => b[t[0] + '_by'] ? name(b[t[0] + '_by']) + ' · ' + fmt(b[t[0] + '_at']) : ''), b.edited_fields]),
        widths: [14, 14, 8, 12, 10, 11, 11, 16, 50, 8, 11, 10, 10, 10, 10, 11, 30, 20, 10, 40, 40, 40, 40, 24, 24, 24, 24, 20] },
      { title: 'Full Media Plan',
        head: ['Publisher', 'Ad unit size', 'Media type', 'Length', 'Platform', 'Ratio', 'Dimensions', 'Max weight', 'Deliver as', 'File format', 'Creative guidelines',
          'CTA', 'Due', 'Other info', 'Placement / line item', 'Build type', 'Parser note', 'Source documents', 'Build separately', 'Build'],
        rows: d.planView.map(u => [u.publisher, u.ad_unit_size, u.media_type, u.length, u.platform, u.ratio, u.dimensions, u.max_weight, HWH.fmtLabel(HWH.deliverFormat(u)), u.file_format,
          u.creative_guidelines, u.cta, u.due_date, u.other_info, u.placement, u.build_type, u.note, u.source, u.variant, u.build_id]),
        widths: [18, 12, 10, 8, 14, 12, 8, 10, 11, 16, 50, 8, 11, 40, 28, 10, 30, 24, 10, 36] },
      { title: 'Sources',
        head: ['Name', 'Kind', 'Status', 'Added by', 'Added', 'Note'],
        rows: d.sources.map(s => [s.name, s.kind, s.status === 'Active' ? 'In use' : 'Replaced', name(s.added_by), fmt(s.added_at), s.note]),
        widths: [40, 8, 10, 20, 16, 40] }
    ];
  }
  const fileTitle = (d) => 'HWH Media Tracker - ' + String(d.campaign.name).replace(/[\\/:*?"<>|]+/g, ' ').trim();

  async function exportXlsx() {
    $('#menu').classList.remove('open');
    const d = S.data;
    if (!d) return;
    busy(true, 'Building the Excel file…');
    try {
      await Extract.load(Extract.XLSX_SRC);
      const wb = XLSX.utils.book_new();
      exportTabs(d).forEach(t => {
        const ws = XLSX.utils.aoa_to_sheet([t.head].concat(t.rows));
        ws['!cols'] = t.head.map((h, i) => ({ wch: t.widths[i] || 16 }));
        XLSX.utils.book_append_sheet(wb, ws, t.title);
      });
      const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
      const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const a = document.createElement('a');
      a.href = url; a.download = fileTitle(d) + '.xlsx';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      busy(false);
    } catch (e) { fail(e); }
  }

  /**
   * Creates the campaign's Google Sheet in the exporter's Drive (shared with HWH),
   * or rewrites it when this person made it before. Same tabs as the Excel file.
   */
  async function exportGoogleSheet() {
    $('#menu').classList.remove('open');
    const d = S.data;
    if (!d) return;
    let token;
    try { token = await Store.googleToken('export'); } catch (e) { if (!e.cancelled) fail(e); return; }
    busy(true, 'Updating the Google Sheet…');
    const tabs = exportTabs(d);
    const cellText = (v) => (typeof v === 'number' ? v : String(v == null ? '' : v).slice(0, 49000));
    const API = 'https://sheets.googleapis.com/v4/spreadsheets';
    try {
      let id = d.campaign.sheet_id || '';
      let meta = null;
      if (id) {
        try { meta = await GSheet.api(token, 'GET', API + '/' + encodeURIComponent(id) + '?fields=sheets.properties'); } catch (e) { meta = null; }
        const titles = meta ? meta.sheets.map(s => s.properties.title) : [];
        if (!meta || tabs.some(t => titles.indexOf(t.title) < 0)) { id = ''; meta = null; }
      }
      let created = false;
      if (!id) {
        const made = await GSheet.api(token, 'POST', API, {
          properties: { title: fileTitle(d) },
          sheets: tabs.map(t => ({ properties: { title: t.title, gridProperties: { frozenRowCount: 1 } } }))
        });
        id = made.spreadsheetId;
        meta = { sheets: made.sheets };
        created = true;
      } else {
        await GSheet.api(token, 'POST', API + '/' + id + '/values:batchClear', { ranges: tabs.map(t => "'" + t.title + "'") });
      }
      await GSheet.api(token, 'POST', API + '/' + id + '/values:batchUpdate', {
        valueInputOption: 'RAW',
        data: tabs.map(t => ({ range: "'" + t.title + "'!A1", values: [t.head].concat(t.rows.map(r => r.map(cellText))) }))
      });
      if (created) {
        const sheetIdOf = (title) => meta.sheets.find(s => s.properties.title === title).properties.sheetId;
        await GSheet.api(token, 'POST', API + '/' + id + ':batchUpdate', {
          requests: tabs.flatMap(t => [
            { repeatCell: { range: { sheetId: sheetIdOf(t.title), startRowIndex: 0, endRowIndex: 1 },
              cell: { userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 0.933, green: 0.925, blue: 0.906 } } },
              fields: 'userEnteredFormat(textFormat,backgroundColor)' } },
            ...t.widths.map((w, i) => ({ updateDimensionProperties: { range: { sheetId: sheetIdOf(t.title), dimension: 'COLUMNS', startIndex: i, endIndex: i + 1 },
              properties: { pixelSize: Math.round(w * 7.5) }, fields: 'pixelSize' } }))
          ])
        }).catch(() => {});
        // Let anyone at HWH with the link edit it, as the Apps Script version did. Workspace policy may refuse; that's fine.
        await GSheet.api(token, 'POST', 'https://www.googleapis.com/drive/v3/files/' + id + '/permissions?sendNotificationEmail=false&supportsAllDrives=true',
          { type: 'domain', domain: Store.domain(), role: 'writer', allowFileDiscovery: false }).catch(() => {});
      }
      const url = 'https://docs.google.com/spreadsheets/d/' + id + '/edit';
      await Store.updateCampaign(S.cid, { sheet_id: id, sheet_url: url, sheet_by: Store.me() || '', sheet_at: Date.now() });
      busy(false);
      const open = await ask({ title: created ? 'Google Sheet created' : 'Google Sheet updated',
        text: created ? 'It\'s in your Google Drive, and anyone at HWH with the link can edit it. Click Google Sheet again any time to refresh it.' : 'It now matches the tracker.',
        ok: 'Open the sheet', cancel: 'Close' });
      if (open) window.open(url, '_blank', 'noopener');
    } catch (e) {
      busy(false);
      if (e && e.status === 401) { Store.dropGoogleToken('export'); toast('Google\'s permission expired. Click Google Sheet again.', true); return; }
      if (e && e.status === 403 && /has not been used|disabled/i.test(e.message || '')) {
        toast('The Google Sheets API isn\'t turned on for this tracker\'s Google Cloud project. Ask whoever set it up (see the README).', true); return;
      }
      fail(e && e.message ? new Error('Couldn\'t create the Google Sheet: ' + e.message) : e);
    }
  }

  /* ---------------- clicks ---------------- */
  document.addEventListener('click', async (e) => {
    const t = e.target;
    if (!t.closest('.who')) $('#menu').classList.remove('open');
    if (t.closest('#dlgScrim')) return;

    const tab = t.closest('#nav button');
    if (tab) {
      if (tab.dataset.tab === 'home') go(null);
      else if (S.cid) { S.tab = tab.dataset.tab; render(); }
      return;
    }
    if (t.closest('#newCampaign') || t.closest('#newCampaign2')) { newCampaign(); return; }
    if (t.closest('#toggleArchived')) { S.showArchived = !S.showArchived; render(); return; }
    const ac = t.closest('[data-archive-campaign]');
    if (ac) { archiveCampaign(ac.dataset.archiveCampaign); return; }
    const rc = t.closest('[data-restore-campaign]');
    if (rc) { restoreCampaign(rc.dataset.restoreCampaign); return; }
    if (t.closest('[data-export]')) { exportXlsx(); return; }
    if (t.closest('[data-gsheet]') || t.closest('#sheetBtn')) { exportGoogleSheet(); return; }
    if (t.closest('#signIn') || t.closest('#switchAccount')) {
      const go2 = S.wrongAccount ? Store.signOut().then(() => Store.signIn()) : Store.signIn();
      go2.catch(fail);
      return;
    }

    const f = t.closest('[data-filter]');
    if (f) { S.filter = f.dataset.filter; render(); return; }
    const o = t.closest('[data-open]');
    if (o) { const id = o.dataset.open; S.open.has(id) ? S.open.delete(id) : S.open.add(id); render(); return; }

    if (t.closest('#uploadBtn') || t.closest('#uploadBtn2')) { openUpload(); return; }
    if (t.closest('#backToReview')) { reopenReview(); return; }
    if (t.closest('#toggleExcluded')) { S.showExcluded = !S.showExcluded; render(); return; }
    if (t.id === 'campName') { rename(); return; }

    const ex = t.closest('[data-exclude]');
    if (ex) {
      const ok = await ask({ title: 'Remove this build?', text: 'It moves to “Removed by the team” at the bottom of the tracker, where anyone can restore it.', ok: 'Remove' });
      if (ok) patch(ex.dataset.exclude, { status: 'Excluded' });
      return;
    }
    const rs = t.closest('[data-restore]');
    if (rs) { patch(rs.dataset.restore, { status: 'Active' }); return; }
    const rr = t.closest('[data-reset]');
    if (rr) { patch(rr.dataset.reset, { edits: [] }); return; }

    const ed = t.closest('[data-edit]');
    if (ed && !ro() && !ed.querySelector('input,textarea,select')) startEdit(ed);
  });

  document.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.dataset.check) {
      if (ro()) return;
      const val = t.checked;
      patch(t.dataset.id, { checks: { [t.dataset.check]: { v: val, by: Store.me() || '', at: Date.now() } } });
      return;
    }
    if (t.dataset.deliver && !ro()) {
      const b = buildByKey(t.dataset.deliver);
      if (!b || !t.value) return;
      const units = S.data.units.map(u => u.build_id === b.build_id ? Object.assign({}, u, { deliver_format: t.value }) : u);
      busy(true, 'Updating the format…');
      try { await savePlanUnits(units, false); busy(false); syncCounts(); toast('Deliver as ' + HWH.fmtLabel(t.value) + '.'); } catch (e2) { fail(e2); }
      return;
    }
    if (t.dataset.variant !== undefined && !t.closest('#reviewScrim')) {
      const u = S.data.units.find(x => x.id === t.dataset.variant);
      if (t.value === 'delete') {
        const ok = await ask({ title: 'Remove this deliverable?', text: 'It comes off the tracker. A new upload brings it back if it\'s still in the documents.', ok: 'Remove' });
        if (ok) deleteUnit(t.dataset.variant);
        else t.value = u ? u.variant || '' : '';
      } else {
        setVariant(t.dataset.variant, t.value);
      }
    }
  });

  document.addEventListener('input', (e) => {
    if (e.target.classList && e.target.classList.contains('pubin')) e.target.style.width = (Math.max(4, e.target.value.length) + 1) + 'ch';
    if (e.target.id === 'search') {
      S.q = e.target.value;
      const pos = e.target.selectionStart;
      render();
      const s = $('#search');
      if (s) { s.focus(); s.setSelectionRange(pos, pos); }
    }
  });

  document.addEventListener('focusout', (e) => {
    const t = e.target;
    if (t.dataset && t.dataset.notes !== undefined && !ro()) {
      const b = buildByKey(t.dataset.notes);
      if (b && b.notes !== t.value) {
        patch(b.key, { notes: t.value }).then(() => toast('Note saved.'));
      }
    }
  });

  function startEdit(span) {
    const key = span.dataset.id, field = span.dataset.edit;
    const b = buildByKey(key);
    if (!b) return;
    const cur = b[field] || '';
    let input;
    if (field === 'cta') {
      input = document.createElement('select');
      ['', 'Yes', 'No'].forEach(v => { const op = document.createElement('option'); op.value = v; op.textContent = v || '?'; if (v === cur) op.selected = true; input.appendChild(op); });
    } else if (field === 'creative_guidelines') {
      input = document.createElement('textarea'); input.rows = 5; input.style.width = '320px'; input.value = cur;
    } else {
      input = document.createElement('input'); input.value = cur; input.style.width = field === 'publishers' ? '190px' : '120px';
    }
    input.setAttribute('aria-label', field.replace('_', ' '));
    Object.assign(input.style, { background: 'var(--field)', border: '1px solid var(--pink)', borderRadius: '5px', padding: '4px 6px' });
    span.innerHTML = ''; span.appendChild(input); input.focus();
    let done = false;
    const save = () => {
      if (done) return; done = true;
      const v = input.value.trim();
      if (v === String(cur).trim()) { render(); return; }
      const edits = currentEdits(key).filter(x => x.f !== field);
      edits.push({ f: field, v: v });
      patch(key, { edits: edits }).then(() => toast('Saved. This value stays when a new plan is uploaded.'));
    };
    input.addEventListener('blur', save);
    input.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' && field !== 'creative_guidelines') { ev.preventDefault(); input.blur(); }
      if (ev.key === 'Escape') { done = true; render(); }
    });
    if (field === 'cta') input.addEventListener('change', () => input.blur());
  }

  /* ---------------- menu ---------------- */
  $('#whoBtn').addEventListener('click', () => { if (S.signedIn) $('#menu').classList.toggle('open'); });
  $('#mRename').addEventListener('click', () => { $('#menu').classList.remove('open'); rename(); });
  $('#mXlsx').addEventListener('click', exportXlsx);
  $('#mGsheet').addEventListener('click', exportGoogleSheet);
  $('#mSignOut').addEventListener('click', () => { $('#menu').classList.remove('open'); Store.signOut(); });
  $('#mLink').addEventListener('click', copyLink);
  $('#mArchive').addEventListener('click', () => {
    $('#menu').classList.remove('open');
    if (S.data.campaign.status === 'Archived') restoreCampaign(S.cid); else archiveCampaign(S.cid);
  });

  /* ---------------- upload ---------------- */
  function openUpload() {
    S.pending = []; S.removeIds = new Set();
    renderUpload();
    $('#uploadScrim').classList.add('open');
  }
  function renderUpload() {
    const kindLabel = (k) => k === 'gsheet' ? 'Google Sheet' : (k || '…');
    $('#pendingList').innerHTML = S.pending.map((p, i) => `<li><span class="kind">${esc(kindLabel(p.kind))}</span>
      <span class="nm" title="${esc(p.name)}">${esc(p.name)}${p.note ? `<br><span class="warn" style="font-size:12px">${esc(p.note)}</span>` : ''}</span>
      <span class="muted" style="font-size:12px">${p.state === 'reading' ? esc(p.step || 'Reading…') : p.state === 'error' ? '<span class="warn">Couldn\'t read</span>' : 'Ready'}</span>
      <button class="x" data-unpend="${i}" title="Remove" aria-label="Remove ${esc(p.name)}">✕</button></li>`).join('');
    const existing = S.data.sources.filter(s => s.status === 'Active');
    $('#existingWrap').style.display = existing.length ? '' : 'none';
    $('#existingList').innerHTML = existing.map(s => {
      const rm = S.removeIds.has(s.id);
      return `<li class="${rm ? 'removed' : ''}"><span class="kind">${esc(kindLabel(s.kind))}</span><span class="nm">${esc(s.name)}${s.kind === 'gsheet' ? ' <span class="muted" style="font-size:12px">· read fresh</span>' : ''}</span>
        <button class="btn sm" data-toggle-src="${esc(s.id)}">${rm ? 'Keep' : 'Remove'}</button></li>`;
    }).join('');
    const reading = S.pending.some(p => p.state === 'reading');
    const ready = S.pending.filter(p => p.state === 'ready').length;
    const kept = existing.filter(s => !S.removeIds.has(s.id)).length;
    $('#upRead').disabled = reading || (ready + kept) === 0;
    $('#upRead').textContent = reading ? 'Reading files…' : 'Read documents';
  }

  function addFiles(files) {
    [...files].forEach(file => {
      const item = { name: file.name, file: file, state: 'reading', kind: Extract.kindFor(file.name), step: 'Reading…' };
      S.pending.push(item);
      renderUpload();
      Extract.read(file, (msg) => { item.step = msg; renderUpload(); })
        .then(r => { Object.assign(item, r, { state: 'ready' }); })
        .catch(err => { item.state = 'error'; toast(err.message || String(err), true); })
        .finally(renderUpload);
    });
  }

  $('#fileIn').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => addFiles(e.dataTransfer.files));

  async function addSheet() {
    const box = $('#gsUrl');
    const id = GSheet.idFrom(box.value);
    if (!id) { toast('That doesn\'t look like a Google Sheets link. Copy it from the browser\'s address bar while the sheet is open.', true); return; }
    if (S.data.sources.some(s => s.status === 'Active' && s.ref === id && !S.removeIds.has(s.id)) || S.pending.some(p => p.ref === id)) {
      toast('That sheet is already on this campaign.', true); return;
    }
    let token;
    try { token = await Store.googleToken('import'); } catch (e) { if (!e.cancelled) fail(e); return; }
    const item = { name: 'Google Sheet', kind: 'gsheet', ref: id, state: 'reading', step: 'Reading the sheet…', images: [] };
    S.pending.push(item);
    box.value = '';
    renderUpload();
    try {
      Object.assign(item, await GSheet.read(token, id), { state: 'ready' });
    } catch (e) {
      if (e.expired) Store.dropGoogleToken('import');
      S.pending.splice(S.pending.indexOf(item), 1);
      toast(e.message || String(e), true);
    }
    renderUpload();
  }
  $('#gsAdd').addEventListener('click', addSheet);
  $('#gsUrl').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addSheet(); } });

  $('#uploadScrim').addEventListener('click', e => {
    const un = e.target.closest('[data-unpend]');
    if (un) { S.pending.splice(Number(un.dataset.unpend), 1); renderUpload(); }
    const tg = e.target.closest('[data-toggle-src]');
    if (tg) { const id = tg.dataset.toggleSrc; S.removeIds.has(id) ? S.removeIds.delete(id) : S.removeIds.add(id); renderUpload(); }
  });

  $('#upCancel').addEventListener('click', () => {
    S.pending = [];
    $('#uploadScrim').classList.remove('open');
  });

  $('#upRead').addEventListener('click', async () => {
    const kept = S.data.sources.filter(s => s.status === 'Active' && !S.removeIds.has(s.id));
    const fresh = S.pending.filter(p => p.state === 'ready');
    const n = kept.length + fresh.length;
    // Linked Google Sheets are re-read for their latest version. Ask Google first, while this is still the click.
    const linked = kept.filter(s => s.kind === 'gsheet' && s.ref);
    let sheetToken = null;
    const sheetWarnings = [];
    if (linked.length) {
      try { sheetToken = await Store.googleToken('import'); }
      catch (e) { if (e.cancelled) return; sheetWarnings.push('Couldn\'t reach Google, so linked sheets were read as last saved. ' + e.message); }
    }
    S.ctl = new AbortController();
    busy(true, `Claude is reading ${n} document${n === 1 ? '' : 's'}…<br><span class="muted" style="font-size:13px">This usually takes one to three minutes. Keep this tab open.</span><br><button class="btn sm" id="busyStop" style="margin-top:10px">Stop</button>`);
    try {
      const docs = [];
      const refreshed = [];
      for (const s of kept) {
        if (s.kind === 'gsheet' && s.ref && sheetToken) {
          try {
            const g = await GSheet.read(sheetToken, s.ref);
            docs.push({ name: g.name, text: g.text, images: [] });
            refreshed.push({ id: s.id, name: g.name, text: g.text, note: g.note });
            continue;
          } catch (e) {
            sheetWarnings.push(s.name + ': couldn\'t refresh (' + e.message + ') Used the version read ' + fmt(s.refreshed_at || s.added_at) + '.');
          }
        }
        docs.push({ name: s.name, text: s.text || '', images: s.image_ids && s.image_ids.length ? await Store.loadImages(S.cid, s.image_ids) : [] });
      }
      fresh.forEach(p => docs.push({ name: p.name, text: p.text || '', images: p.images || [] }));
      const r = await Reader.read(docs, { signal: S.ctl.signal });
      const units = HWH.carryVariants(r.units.map(u => {
        const o = {};
        PLAN_FIELDS.forEach(f => { o[f] = u[f] == null ? '' : String(u[f]); });
        o.source = u.source_files || '';
        o.conflict_group = u.conflict_group || '';
        o.needs_confirmation = u.needs_confirmation || '';
        o.id = newId() + Math.random().toString(36).slice(2, 5);
        o.variant = '';
        return o;
      }), S.data.units);
      busy(false);
      const split = splitCampaigns(units);
      S.review = { split: split.list, units: split.units, notes: r.notes, issues: r.issues || [], links: r.links || [], warnings: sheetWarnings.concat(r.warnings, split.warnings), docNames: docs.map(x => x.name), removeIds: [...S.removeIds], fresh: fresh, refreshed: refreshed };
      $('#uploadScrim').classList.remove('open');
      $('#rvBack').textContent = 'Back';
      renderReview();
      $('#reviewScrim').classList.add('open');
    } catch (err) {
      busy(false);
      if (!err.cancelled) toast(err.message || String(err), true);
    }
  });
  document.addEventListener('click', e => { if (e.target.id === 'busyStop' && S.ctl) S.ctl.abort(); });

  /* ---------------- plans with several campaigns ---------------- */
  const campKey = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const liveCampaignNamed = (nm) => (S.campaigns || []).find(c => c.status !== 'Archived' && campKey(c.name) === campKey(nm));

  /**
   * Claude tags each unit with its campaign when a plan covers several.
   * - In a campaign made by an earlier split, keep only that campaign's units.
   * - Otherwise, with two or more campaigns, list them so the uploader can name, untick or merge them;
   *   each becomes its own tracker on Save.
   */
  function splitCampaigns(units) {
    const own = S.data.campaign.plan_campaign;
    const names = [...new Map(units.filter(u => campKey(u.campaign)).map(u => [campKey(u.campaign), String(u.campaign).trim()])).values()];
    if (own) {
      const mine = units.filter(u => !campKey(u.campaign) || campKey(u.campaign) === campKey(own));
      const others = names.filter(n => campKey(n) !== campKey(own));
      return { list: null, units: mine, warnings: others.length ? [`This plan covers ${names.length} campaigns. Only “${own}” placements were kept for this tracker; ${others.length} other campaign${others.length === 1 ? ' was' : 's were'} left out.`] : [] };
    }
    if (names.length < 2) return { list: null, units: units, warnings: [] };
    const base = String(S.data.campaign.name || '').trim();
    const list = names.map(n => ({ key: campKey(n), found: n, name: base ? base + ' – ' + n : n, include: true }));
    if (units.some(u => !campKey(u.campaign))) list.push({ key: '', found: 'No campaign listed', name: base, include: true, here: true });
    return { list: list, units: units, warnings: [] };
  }

  /* ---------------- review ---------------- */
  /**
   * Reopens the review screen for the open campaign: exactly as last saved in this
   * session (removed versions and choices included), or else built from the saved plan.
   * Saving again replaces the plan; checkboxes, notes and Tracker edits stay with their builds.
   */
  function reopenReview() {
    const d = S.data;
    if (!d || ro()) return;
    let review = null;
    if (S.lastReview[S.cid]) {
      review = JSON.parse(S.lastReview[S.cid]);
      // Bring in anything changed on the Tracker since (e.g. a Separate build choice or deliver-as format).
      const now = Object.fromEntries(d.units.map(u => [u.id, u]));
      review.units = review.units.map(u => now[u.id] ? Object.assign({}, u, { variant: now[u.id].variant, deliver_format: now[u.id].deliver_format }) : u);
    } else {
      const units = d.units.map(u => { const o = {}; PLAN_FIELDS.forEach(f => { o[f] = u[f] == null ? '' : String(u[f]); }); return o; });
      // Versions kept together on purpose last time shouldn't reopen as conflicts.
      conflictGroups(units).forEach(c => c.units.forEach(u => { u.decision = 'keep'; }));
      units.forEach(u => { if (HWH.mergeKey(u).indexOf('unsized ') === 0) u.include = 'add'; });
      review = { units: units, notes: '', issues: [], warnings: [], docNames: d.sources.filter(s => s.status === 'Active').map(s => s.name),
        removeIds: [], fresh: [], refreshed: [] };
    }
    review.reopened = true;
    S.review = review;
    $('#rvBack').textContent = 'Cancel';
    renderReview();
    $('#reviewScrim').scrollTop = 0;
    $('#reviewScrim').classList.add('open');
  }

  // Review-screen fields, shared by the row layout and the side-by-side comparison.
  const rvInp = (u, k, cls) => `<input class="${cls || ''}" data-ru="${esc(u.id)}" data-rf="${k}" value="${esc(u[k])}" aria-label="${k.replace('_', ' ')}">`;
  const rvSel = (u, k, opts) => `<select data-ru="${esc(u.id)}" data-rf="${k}" aria-label="${k.replace('_', ' ')}">${opts.map(o => `<option ${o === u[k] ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
  const rvPub = (u) => `<input class="pubin" data-ru="${esc(u.id)}" data-rf="publisher" value="${esc(u.publisher)}" style="width:${Math.max(4, String(u.publisher || '').length) + 1}ch" placeholder="Publisher" aria-label="Publisher" title="Click to edit the publisher">`;
  /** Placement name without the publisher repeated at its start: "Trade Desk HTML" → "HTML". */
  const shortPlacement = (u) => {
    const pl = String(u.placement || '').trim(), pub = String(u.publisher || '').trim();
    const rest = pub && pl.toLowerCase().startsWith(pub.toLowerCase()) ? pl.slice(pub.length).replace(/^[\s\-–—·:|/]+/, '') : pl;
    return rest;
  };
  /** One bold line: editable publisher / placement. */
  const rvPubCell = (u) => { const pl = shortPlacement(u); return `<div class="pubcell">${rvPub(u)}${pl ? `<span class="sep">/</span><span title="${esc(u.placement)}">${esc(pl)}</span>` : ''}</div>`; };
  const rvCheck = (u) => `<input type="checkbox" class="box" data-ru="${esc(u.id)}" data-rf="reviewed" ${u.reviewed ? 'checked' : ''} aria-label="Reviewed ${esc(u.publisher + ' ' + u.placement)}">`;

  /**
   * Merged placements side by side: one field per row, one placement per column,
   * and rows where the placements disagree tinted so they're quick to check.
   */
  function compareTable(us, opts) {
    opts = opts || {};
    const same = (vals) => new Set(vals.map(v => String(v == null ? '' : v).trim().toLowerCase())).size <= 1;
    const rows = [
      ['Publisher / placement', rvPubCell, null, 'head'],
      ['Media type', u => rvSel(u, 'media_type', ['Static', 'HTML', 'Video', 'Other']), u => u.media_type],
      ['Length', u => rvInp(u, 'length', 's'), u => HWH.parseSeconds(u.length)],
      ['Ratio', u => rvInp(u, 'ratio', 's'), u => u.ratio],
      ['Dimensions', u => rvInp(u, 'dimensions', 'w'), u => HWH.parseDims(u.dimensions) || u.dimensions],
      ['Max weight', u => rvInp(u, 'max_weight', 's'), u => HWH.parseKB(u.max_weight)],
      ['Deliver as', reviewDeliver, u => HWH.deliverFormat(u)],
      ['Due', u => rvInp(u, 'due_date', 's'), u => HWH.parseDate(u.due_date)],
      ['Build type', u => rvSel(u, 'build_type', ['image', 'html5', 'video', 'other']), u => u.build_type],
      ['CTA', u => esc(u.cta) || '—', u => u.cta],
      opts.confirm ? ['Instructions', u => `<div class="instr">${esc([u.creative_guidelines, u.other_info].filter(x => String(x || '').trim()).join('\n')) || '<span class="muted">None given</span>'}</div>`, null] : null,
      opts.confirm
        ? ['Decision', u => `<div class="decide-btns"><button class="btn sm choice ${u.include === 'add' ? 'add-on' : ''}" data-add="${esc(u.id)}" aria-pressed="${u.include === 'add'}">${u.include === 'add' ? '✓ Adding to tracker' : 'Add to tracker'}</button><button class="btn sm choice ${u.include === 'skip' ? 'rm-on' : ''}" data-skip="${esc(u.id)}" aria-pressed="${u.include === 'skip'}">${u.include === 'skip' ? 'Leaving out · undo' : 'Leave out'}</button></div>`, null, 'decide']
        : opts.conflict
        ? ['Decision', u => `<div class="decide-btns"><button class="btn sm choice ${u.decision === 'keep' ? 'keep-on' : ''}" data-keep="${esc(u.id)}" aria-pressed="${u.decision === 'keep'}">${u.decision === 'keep' ? '✓ Keeping' : 'Keep'}</button><button class="btn sm choice ${u.decision === 'remove' ? 'rm-on' : ''}" data-drop="${esc(u.id)}" aria-pressed="${u.decision === 'remove'}">${u.decision === 'remove' ? 'Removed · undo' : 'Remove'}</button></div>`, null, 'decide']
        : ['Build', u => u.decision === 'remove' ? `<button class="btn sm choice rm-on" data-undo="${esc(u.id)}" title="Removed when you click Save">Removed · undo</button>` : variantSelect(u.variant, `data-ru="${esc(u.id)}" data-rf="variant" aria-label="Build"`), u => u.variant],
      ['Parser note', u => `<div class="note-cell">${esc(u.note) || '—'}</div>`, null],
      opts.conflict || opts.confirm ? null : ['Reviewed', rvCheck, null]
    ];
    return `<table class="cmp"><tbody>${rows.filter(Boolean).map((r, i) => {
      const diff = r[2] && !same(us.map(r[2]));
      return `<tr class="${diff ? 'diff' : ''} ${r[3] || ''}"><th scope="row">${r[0]}</th>${us.map(u =>
        `<td class="${u.reviewed ? 'rvcol' + (i === 0 ? ' first' : '') : ''}${u.decision === 'remove' || u.include === 'skip' ? ' rmcol' : ''}">${r[1](u)}</td>`).join('')}</tr>`;
    }).join('')}</tbody></table>`;
  }

  function unitRow(u) {
    const inp = (k, cls) => rvInp(u, k, cls);
    const sel = (k, opts) => rvSel(u, k, opts);
    return `<tr class="${u.decision === 'remove' ? 'removed' : (u.reviewed ? 'reviewed' : '')}"><td>${rvPubCell(u)}</td>
      <td>${sel('media_type', ['Static', 'HTML', 'Video', 'Other'])}</td><td>${inp('length', 's')}</td><td>${inp('ratio', 's')}</td>
      <td>${inp('dimensions', 'w')}</td><td>${inp('max_weight', 's')}</td>
      <td>${reviewDeliver(u)}</td><td>${inp('due_date', 's')}</td>
      <td>${sel('build_type', ['image', 'html5', 'video', 'other'])}</td>
      <td class="buildcell">${u.decision === 'remove' ? `<button class="btn sm choice rm-on" data-undo="${esc(u.id)}" title="Removed when you click Save">Removed · undo</button>` : variantSelect(u.variant, `data-ru="${esc(u.id)}" data-rf="variant" aria-label="Build"`, true)}</td>
      <td class="muted" style="font-size:12px;max-width:220px">${esc(u.note)}</td>
      <td class="rv"><input type="checkbox" class="box" data-ru="${esc(u.id)}" data-rf="reviewed" ${u.reviewed ? 'checked' : ''} aria-label="Reviewed ${esc(u.publisher + ' ' + u.placement)}"></td></tr>`;
  }
  /** Review "Deliver as": pick among the formats this placement accepts (MP4 first for video). */
  function reviewDeliver(u) {
    const opts = HWH.formatOptions(u);
    const cur = HWH.deliverFormat(u);
    let h = opts.length > 1
      ? `<select class="dsel" data-ru="${esc(u.id)}" data-rf="deliver_format" aria-label="Deliver as">${opts.map(o => `<option value="${esc(o)}" ${o === cur ? 'selected' : ''}>${esc(HWH.fmtLabel(o))}</option>`).join('')}</select>`
      : `<b style="font-size:13px">${cur ? esc(HWH.fmtLabel(cur)) : '<span class="muted">—</span>'}</b>`;
    if (HWH.notMp4(u)) h += '<span class="flag inline">Not MP4</span>';
    return h + `<div class="muted" style="font-size:11.5px;margin-top:3px">Accepts ${esc(u.file_format) || '—'}</div>`;
  }
  const UNIT_HEAD = `<thead><tr><th>Publisher / placement</th><th>Media type</th><th>Length</th><th>Ratio</th><th>Dimensions</th><th>Max weight</th><th>Deliver as</th><th>Due</th><th>Build type</th><th>Build</th><th>Parser note</th><th class="c">Reviewed</th></tr></thead>`;

  /**
   * Versions of the same deliverable whose specs conflict:
   *  - units Claude tagged with the same conflict_group;
   *  - untagged units from the same publisher with the same ad unit size, media type and
   *    length, when their delivered size, weight or format differ (e.g. 728x90 and its 2x),
   *    or when the same placement simply repeats.
   * Groups stay together while the reviewer decides; resolved = every version marked, one kept.
   */
  function conflictGroups(units) {
    const norm = (x) => String(x == null ? '' : x).trim().toLowerCase();
    const nominal = (u) => HWH.parseDims(u.ad_unit_size) || HWH.parseDims(u.dimensions) || norm(u.ad_unit_size);
    const spec = (u) => [HWH.parseDims(u.dimensions) || norm(u.dimensions), HWH.parseKB(u.max_weight), HWH.deliverFormat(u)].join('|');
    const out = [], rest = [], tagged = new Map();
    units.forEach(u => {
      if (!u.conflict_group) { rest.push(u); return; }
      const k = norm(u.campaign) + '|' + norm(u.conflict_group);   // never across campaigns
      if (!tagged.has(k)) tagged.set(k, []);
      tagged.get(k).push(u);
    });
    tagged.forEach((us, k) => { if (us.length > 1) out.push({ key: 'g:' + k, units: us }); else rest.push(us[0]); });
    const same = new Map();
    rest.forEach(u => {
      const k = [u.campaign, u.publisher, nominal(u), HWH.parseSeconds(u.length), u.media_type].map(norm).join('|');
      if (!same.has(k)) same.set(k, []);
      same.get(k).push(u);
    });
    same.forEach((us, k) => {
      if (us.length < 2) return;
      const specsDiffer = new Set(us.map(spec)).size > 1;
      const repeats = new Set(us.map(u => norm(u.placement) + '|' + norm(u.platform))).size < us.length;
      if (specsDiffer || repeats) out.push({ key: 'a:' + k, units: us });
    });
    return out.map(c => Object.assign(c, { resolved: c.units.every(u => u.decision) && c.units.some(u => u.decision === 'keep') }));
  }

  /**
   * Units the uploader should confirm: Claude marked them (no usable size, but instructions
   * on the plan), or they arrived with no size or ratio at all. Conflict versions are handled there.
   */
  function confirmUnits(units, inConflict) {
    return units.filter(u => !inConflict.has(u.id) && u.decision !== 'remove' &&
      (String(u.needs_confirmation || '').toLowerCase() === 'yes' || HWH.mergeKey(u).indexOf('unsized ') === 0));
  }

  function renderReview() {
    const r = S.review;
    // Same order as the lists: type, then ratio (widest to tallest), then size (largest first).
    const orderKey = (u) => {
      const t = /video/i.test(u.media_type) ? 0 : (/^html/i.test(u.media_type) ? 1 : (/^other/i.test(u.media_type) ? 3 : 2));
      const d = HWH.parseDims(u.ad_unit_size) || HWH.parseDims(u.dimensions);
      const [w, h] = d ? d.split('x').map(Number) : [0, 0];
      return [d || u.ratio ? 0 : 1, t, -HWH.aspectOf(u.ratio, d), -w, -h, HWH.parseSeconds(u.length)];
    };
    const byOrder = (a, b) => { const x = orderKey(a), y = orderKey(b); for (let i = 0; i < x.length; i++) { if (x[i] !== y[i]) return x[i] - y[i]; } return 0; };
    const byId = Object.fromEntries(r.units.map(u => [u.id, u]));
    // Everything a list of units needs on the review screen. A plan with several campaigns
    // gets one of these per campaign, so placements never merge or conflict across campaigns.
    const partsOf = (units) => {
      const conflicts = conflictGroups(units).sort((a, b) => byOrder(a.units[0], b.units[0]));
      const inConflict = new Set(conflicts.flatMap(c => c.units.map(u => u.id)));
      const toConfirm = confirmUnits(units, inConflict).sort(byOrder);
      const inConfirm = new Set(toConfirm.map(u => u.id));
      const live = units.filter(u => u.decision !== 'remove' && u.include !== 'skip');
      // Deliverables marked Remove stay where they are (faded, with Undo) until Save.
      const listGroups = HWH.groupUnits(units.filter(u => u.include !== 'skip' && !inConflict.has(u.id) && !inConfirm.has(u.id)));
      const single = listGroups.filter(g => g.unit_count === 1);
      return { conflicts, toConfirm, live, groups: HWH.groupUnits(live),
        merged: listGroups.filter(g => g.unit_count > 1),
        attention: single.filter(g => g.flags || g.parser_notes),
        plain: single.filter(g => !(g.flags || g.parser_notes)),
        openConflicts: conflicts.filter(c => !c.resolved).length,
        openConfirm: toConfirm.filter(u => !u.include).length,
        reviewable: live.filter(u => !inConflict.has(u.id) && !inConfirm.has(u.id)) };   // decided, not ticked
    };
    const camps = r.split ? r.split.map(c => Object.assign({}, c, { p: partsOf(r.units.filter(u => campKey(u.campaign) === c.key)) })) : null;
    const counted = camps ? camps.filter(c => c.include).map(c => c.p) : [partsOf(r.units)];
    const sum = (f) => counted.reduce((n, p) => n + f(p), 0);
    const live = [].concat(...counted.map(p => p.live));
    const groupsN = sum(p => p.groups.length);
    const openConflicts = sum(p => p.openConflicts), openConfirm = sum(p => p.openConfirm);
    const reviewableN = sum(p => p.reviewable.length), done = sum(p => p.reviewable.filter(u => u.reviewed).length);
    const one = camps ? null : counted[0];
    const diff = one ? HWH.diffBuilds(S.data.builds.map(b => Object.assign({}, b)), one.groups) : null;
    const nCamps = camps ? camps.filter(c => c.include).length : 0;
    $('#reviewLede').innerHTML = esc(`Read ${r.docNames.length} document${r.docNames.length === 1 ? '' : 's'}: found ${live.length} placements, which come to ${groupsN} builds${camps ? ` across ${nCamps} campaign${nCamps === 1 ? '' : 's'}` : ''}. Nothing is saved until you click Save.`) +
      ` <span class="rv-count">${done} of ${reviewableN} reviewed.</span>` +
      (openConflicts ? ` <span class="rv-conflicts">${openConflicts} conflict${openConflicts === 1 ? '' : 's'} to resolve.</span>` : '') +
      (openConfirm ? ` <span class="rv-conflicts" style="color:var(--pink)">${openConfirm} unit${openConfirm === 1 ? '' : 's'} to confirm.</span>` : '');

    let h = '';
    const issues = r.issues || [];
    if (r.notes || issues.length) {
      h += `<div class="note claude-sum"><b>Summary</b>${r.notes ? `<p>${esc(r.notes)}</p>` : ''}${issues.length
        ? `<div class="sum-h">${issues.length} thing${issues.length === 1 ? '' : 's'} to check</div><ol>${issues.map(x => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}</div>`;
    }
    const links = r.links || [];
    if (links.length) {
      const okN = links.filter(l => l.ok).length;
      const safe = (u) => /^https?:\/\//i.test(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\//, '').slice(0, 70))}</a>` : esc(u);
      h += `<details class="note linked" ${links.some(l => !l.ok) ? 'open' : ''}><summary><b>Linked spec pages</b> · ${okN} read${okN === links.length ? '' : `, ${links.length - okN} couldn't be opened`}</summary><ul>${links.map(l =>
        `<li class="${l.ok ? 'ok' : 'no'}">${l.ok ? '✓' : '✕'} ${l.ok && l.title ? `<b>${esc(l.title)}</b> · ` : ''}${safe(l.url)}${l.from ? ` <span class="muted">from ${esc(l.from)}</span>` : ''}${l.ok ? (l.cut ? ' <span class="muted">(long page: first part read)</span>' : '') : ` — <span class="warn">${esc(l.reason)}</span>`}</li>`).join('')}</ul>
        ${links.some(l => !l.ok) ? '<p class="muted" style="margin:6px 0 0">For pages that couldn\'t be opened, download the specs and upload them as files.</p>' : ''}</details>`;
    }
    if (r.warnings && r.warnings.length) h += `<div class="note" style="border-color:var(--amber)">${esc(r.warnings.join('\n'))}</div>`;
    if (camps) h += campaignsBox(camps);
    if (diff && S.data.builds.length) {
      h += `<div class="pills"><span><b>${diff.added.length}</b> new builds</span><span><b>${diff.kept.length}</b> already on the tracker (progress kept)</span>
        <span><b>${diff.gone.length}</b> no longer on the plan</span></div>`;
      if (diff.gone.length) {
        h += `<p class="muted" style="font-size:13px;margin-top:-8px">Builds that dropped off: ${diff.gone.map(b => esc(b.ad_unit_size + ' ' + b.media_type + (b.length ? ' ' + b.length : ''))).join(', ')}. Builds with ticked boxes or notes are kept and marked “No longer on the plan”. The rest are removed.</p>`;
      }
    }

    const groupCard = (g0) => {
      // Summarize only the deliverables that will be saved; removed ones still show below.
      const keptUnits = g0.unit_ids.map(id => byId[id]).filter(u => u.decision !== 'remove');
      const gone = g0.unit_count - keptUnits.length;
      const g = keptUnits.length ? Object.assign({}, HWH.groupUnits(keptUnits)[0], { unit_ids: g0.unit_ids, label: g0.label }) : Object.assign({}, g0, { flags: '', merge_notes: '' });
      return `<div class="group"><div class="group-h"><span class="t">${esc(g.label)}</span>
        <span class="d">${keptUnits.length} placement${keptUnits.length === 1 ? '' : 's'} → ${keptUnits.length ? '1 build' : 'nothing to build'}${gone ? ` · ${gone} removed` : ''}${keptUnits.length && g.max_weight ? ' · ' + esc(g.max_weight) + ' max' : ''}${keptUnits.length && g.file_format ? ' · ' + esc(g.file_format) : ''}${keptUnits.length && g.cta === 'Yes' ? ' · CTA' : ''}</span></div>
        ${g.flags ? `<div class="flags">${esc(g.flags)}</div>` : ''}
        ${g.merge_notes ? `<div class="flags" style="color:var(--muted)">${esc(g.merge_notes)}</div>` : ''}
        <div style="overflow-x:auto">${g0.unit_count > 1
          ? compareTable(g.unit_ids.map(id => byId[id]))
          : `<table class="sub">${UNIT_HEAD}<tbody>${g.unit_ids.map(id => unitRow(byId[id])).join('')}</tbody></table>`}</div></div>`;
    };

    const sections = (P) => {
    const { conflicts, toConfirm, merged, attention, plain } = P;
    const openConflicts = P.openConflicts, openConfirm = P.openConfirm;
    let h = '';
    if (conflicts.length) {
      h += `<div class="section-h" style="color:var(--amber)">Conflicts to resolve · ${openConflicts} of ${conflicts.length} open</div>
        <p class="muted" style="font-size:13px;margin:-4px 0 10px">The documents list these more than once with different specs. Mark each version Keep or Remove; versions marked Remove are dropped when you click Save. Choose “Keep both” only if they really are separate deliverables.</p>`;
      h += conflicts.map(c => {
        const u0 = c.units[0];
        const sp = shortPlacement(u0);
        const title = [u0.publisher + (sp ? ' / ' + sp : ''), HWH.parseDims(u0.ad_unit_size) || HWH.parseDims(u0.dimensions) || u0.ad_unit_size, u0.length].filter(x => String(x || '').trim()).join(' · ');
        const state = c.resolved
          ? `<span class="cstate done">Resolved · keeping ${c.units.filter(u => u.decision === 'keep').length} of ${c.units.length}</span>`
          : `<span class="cstate open">Choose which to keep</span>`;
        return `<div class="group conflict ${c.resolved ? 'resolved' : ''}"><div class="group-h"><span class="t">${esc(title)}</span>
          <span class="d">${state}Listed ${c.units.length} times <button class="btn sm" data-keepall="${esc(c.units.map(u => u.id).join(','))}" style="margin-left:8px">Keep ${c.units.length === 2 ? 'both' : 'all'}</button></span></div>
          <div style="overflow-x:auto">${compareTable(c.units, { conflict: true })}</div></div>`;
      }).join('');
    }
    if (toConfirm.length) {
      h += `<div class="section-h" style="color:var(--pink)">Units to confirm · ${openConfirm} of ${toConfirm.length} open</div>
        <p class="muted" style="font-size:13px;margin:-4px 0 10px">These are on the plan without a usable size (for example “TBD”), but the plan gives instructions for them. Add a unit to put it on the tracker with its size left blank and the instructions kept; fill in the size here or later on the Tracker.</p>`;
      h += toConfirm.map(u => {
        const sp = shortPlacement(u);
        const state = u.include === 'add' ? '<span class="cstate done">Adding to tracker</span>'
          : u.include === 'skip' ? '<span class="cstate skip">Leaving out</span>' : '<span class="cstate open">Add to tracker?</span>';
        return `<div class="group confirm ${u.include ? 'resolved' : ''}"><div class="group-h"><span class="t">${esc(u.publisher + (sp ? ' / ' + sp : ''))}</span>
          <span class="d">${state}</span></div>
          <div style="overflow-x:auto">${compareTable([u], { confirm: true })}</div></div>`;
      }).join('');
    }
    if (merged.length) {
      h += `<div class="section-h">Merged builds · ${merged.length}</div>
        <p class="muted" style="font-size:13px;margin:-4px 0 10px">These placements share dimensions, media type, length and file type, so each group is built once to the strictest spec. They sit side by side so you can compare them; rows where they differ are tinted. If a placement needs its own version, set its Build to “Separate build”.</p>`;
      h += merged.map(groupCard).join('');
    }
    if (attention.length) {
      h += `<div class="section-h">Needs a look · ${attention.length}</div>
        <p class="muted" style="font-size:13px;margin:-4px 0 10px">Claude was unsure about these, or key specs are missing. Fix them here if you can; the build list updates as you go.</p>`;
      h += attention.map(groupCard).join('');
    }
    if (plain.length) {
      h += `<div class="section-h">Single-placement builds · ${plain.length}</div>`;
      h += `<div style="overflow-x:auto"><table class="sub">${UNIT_HEAD}<tbody>${plain.map(g => unitRow(byId[g.unit_ids[0]])).join('')}</tbody></table></div>`;
    }
    return h;
    };
    if (camps) {
      camps.forEach(c => {
        h += `<div class="camp-h ${c.include ? '' : 'off'}" id="camp-${esc(c.key || 'none')}"><span class="t">${esc(c.found)}</span><span class="d">→ ${c.include ? esc(c.here ? 'this campaign' : c.name) : 'left out'} · ${c.p.live.length} placement${c.p.live.length === 1 ? '' : 's'} · ${c.p.groups.length} build${c.p.groups.length === 1 ? '' : 's'}</span></div>`;
        if (c.include) h += sections(c.p);
      });
    } else {
      h += sections(one);
    }
    if (!groupsN) h += `<div class="empty"><h2>No ad units found</h2><p>Claude didn't find any placements in these documents${camps ? ', or every campaign is unticked' : ''}. Go back and check the uploads.</p></div>`;

    const scroller = $('#reviewScrim');
    const top = scroller.scrollTop;
    $('#reviewBody').innerHTML = h;
    scroller.scrollTop = top;
    $('#rvSave').disabled = !groupsN;
  }

  /** The campaigns a multi-campaign plan was split into: tick, name, see where each goes. */
  function campaignsBox(camps) {
    const rows = camps.map((c, i) => {
      const ex = !c.here && liveCampaignNamed(c.name);
      const where = c.here ? 'Saved to this campaign' : (ex ? (ex.id === S.cid ? 'Saved to this campaign' : 'Updates the existing campaign') : 'New campaign');
      return `<tr class="${c.include ? '' : 'off'}"><td class="c"><input type="checkbox" class="box" data-camp-inc="${i}" ${c.include ? 'checked' : ''} aria-label="Include ${esc(c.found)}"></td>
        <td><b>${esc(c.found)}</b></td>
        <td>${c.here ? `<span class="muted">${esc(c.name)}</span>` : `<input class="campname" data-camp-name="${i}" value="${esc(c.name)}" aria-label="Campaign name for ${esc(c.found)}">`}</td>
        <td class="muted">${c.p.live.length} placement${c.p.live.length === 1 ? '' : 's'} → ${c.p.groups.length} build${c.p.groups.length === 1 ? '' : 's'}</td>
        <td><span class="cstate ${ex || c.here ? 'done' : 'open'}">${where}</span></td></tr>`;
    }).join('');
    return `<div class="note campbox"><b>This plan covers ${camps.filter(c => !c.here).length} campaigns</b>
      <p class="muted" style="margin:4px 0 8px">Each ticked campaign gets its own tracker when you click Save. Rename them here; give two the same name to combine them. Spec sheets apply to every campaign.</p>
      <table class="sub"><thead><tr><th class="c">Save</th><th>Campaign on the plan</th><th>Tracker name</th><th>Size</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  $('#reviewBody').addEventListener('change', async e => {
    const t = e.target;
    if (t.dataset.campInc !== undefined) { S.review.split[Number(t.dataset.campInc)].include = t.checked; renderReview(); return; }
    if (t.dataset.campName !== undefined) {
      const c = S.review.split[Number(t.dataset.campName)];
      c.name = t.value.trim() || c.name;
      renderReview();
      return;
    }
    if (!t.dataset.ru) return;
    const u = S.review.units.find(x => x.id === t.dataset.ru);
    if (!u) return;
    if (t.dataset.rf === 'variant' && t.value === 'delete') {
      u.decision = 'remove';   // only this deliverable; applied on Save, undo any time before
      toast('Removed ' + [u.publisher, shortPlacement(u)].filter(Boolean).join(' / ') + '. Undo is in its Build column.');
    } else {
      u[t.dataset.rf] = t.type === 'checkbox' ? t.checked : t.value;
      if (t.dataset.rf === 'media_type') {
        if (t.value === 'Video') u.build_type = 'video';
        else if (t.value === 'HTML') u.build_type = 'html5';
        else if (t.value === 'Other') u.build_type = 'other';
        else if (u.build_type === 'video' || u.build_type === 'html5' || u.build_type === 'other') u.build_type = 'image';
      }
    }
    renderReview();
  });

  $('#reviewBody').addEventListener('click', e => {
    const r = S.review;
    if (!r) return;
    const keep = e.target.closest('[data-keep]');
    const drop = e.target.closest('[data-drop]');
    const all = e.target.closest('[data-keepall]');
    const undoBtn = e.target.closest('[data-undo]');
    if (undoBtn) {
      const u = r.units.find(x => x.id === undoBtn.dataset.undo);
      if (u) u.decision = '';
      renderReview();
      return;
    }
    const add = e.target.closest('[data-add]');
    const skip = e.target.closest('[data-skip]');
    if (add || skip) {
      const u = r.units.find(x => x.id === (add ? add.dataset.add : skip.dataset.skip));
      const want = add ? 'add' : 'skip';
      if (u) u.include = u.include === want ? '' : want;
      renderReview();
      return;
    }
    if (!keep && !drop && !all) return;
    // Choices are only marked here; versions marked Remove are dropped on Save. The card stays put.
    if (keep) {
      const u = r.units.find(x => x.id === keep.dataset.keep);
      if (u) u.decision = u.decision === 'keep' ? '' : 'keep';
    } else if (drop) {
      const u = r.units.find(x => x.id === drop.dataset.drop);
      if (u) u.decision = u.decision === 'remove' ? '' : 'remove';
    } else {
      const ids = new Set(all.dataset.keepall.split(','));
      r.units.forEach(u => { if (ids.has(u.id)) u.decision = 'keep'; });
    }
    renderReview();
  });

  $('#rvBack').addEventListener('click', () => {
    if (S.review && S.review.reopened) {   // reopened from the Tracker: just close, nothing changes
      $('#reviewScrim').classList.remove('open');
      S.review = null;
      return;
    }
    $('#reviewScrim').classList.remove('open');
    $('#uploadScrim').classList.add('open');
    renderUpload();
  });

  $('#rvSave').addEventListener('click', async () => {
    const r = S.review;
    const openConflicts = conflictGroups(r.units).filter(c => !c.resolved).length;
    const conflictIds = new Set(conflictGroups(r.units).flatMap(c => c.units.map(u => u.id)));
    const undecided = confirmUnits(r.units, conflictIds).filter(u => !u.include);
    if (undecided.length) {
      const go = await ask({ title: undecided.length + ' unit' + (undecided.length === 1 ? '' : 's') + ' not confirmed',
        text: undecided.map(u => '• ' + u.publisher + ' / ' + (shortPlacement(u) || u.placement)).join('\n') + '\n\nAdd them to the tracker with the size left blank?',
        ok: 'Add them', cancel: 'Go back' });
      if (!go) return;
      undecided.forEach(u => { u.include = 'add'; });
    }
    if (openConflicts) {
      const go = await ask({ title: openConflicts + ' conflict' + (openConflicts === 1 ? '' : 's') + ' not resolved', text: 'Versions you haven\'t marked will all be saved to the tracker. You can still remove extras there later.', ok: 'Save anyway', cancel: 'Go back' });
      if (!go) return;
    }
    if (r.split) { saveSplit(r); return; }
    busy(true, 'Saving to the tracker…');
    const before = new Set(S.data.builds.map(b => b.key));
    try {
      for (const p of r.fresh) {
        busy(true, 'Saving ' + esc(p.name) + '…');
        await Store.addSource(S.cid, { name: p.name, kind: p.kind, text: p.text, images: p.images, note: p.note, ref: p.ref, link: p.link, status: 'Active' });
      }
      for (const g of (r.refreshed || [])) await Store.setSourceText(S.cid, g.id, g);
      for (const id of r.removeIds) await Store.setSourceStatus(S.cid, id, 'Removed');
      busy(true, 'Saving the plan…');
      const saved = await savePlanUnits(r.units.filter(u => u.decision !== 'remove' && u.include !== 'skip'), true);

      // Tidy: progress records for builds that left the plan and that nobody touched.
      const keys = new Set(HWH.groupUnits(saved).map(g => Store.keyFor(g.build_id)));
      for (const [key, st] of Object.entries(S.raw.builds)) {
        if (!keys.has(key) && !hasProgress(st) && st.status !== 'Excluded') await Store.deleteBuild(S.cid, key).catch(() => {});
      }
      busy(false);
      $('#reviewScrim').classList.remove('open');
      // Keep this review (with removed versions and choices) so "Back to review" can reopen it.
      S.lastReview[S.cid] = JSON.stringify(Object.assign({}, r, { fresh: [], removeIds: [], refreshed: [] }));
      S.pending = []; S.review = null; S.tab = 'tracker';
      syncCounts();
      setTimeout(() => {
        const live = S.data ? S.data.builds.filter(isLive) : [];
        const added = live.filter(b => !before.has(b.key)).length;
        toast(`Saved: ${live.length} builds (${added} new).`);
      }, 300);
      render();
    } catch (e) { fail(e); }
  });

  /**
   * Saves a plan that covers several campaigns: the documents stay here, and each ticked
   * campaign's placements become their own tracker (a new campaign, or the live one with
   * that name). Campaigns that share a name are combined.
   */
  async function saveSplit(r) {
    const keep = (u) => u.decision !== 'remove' && u.include !== 'skip';
    const conflictIds = new Set(conflictGroups(r.units).flatMap(c => c.units.map(u => u.id)));
    const undecided = confirmUnits(r.units, conflictIds).filter(u => !u.include);
    undecided.forEach(u => { u.include = 'add'; });   // already asked on Save
    const targets = new Map();
    r.split.filter(c => c.include).forEach(c => {
      const k = c.here ? '\u0000here' : campKey(c.name);
      if (!targets.has(k)) targets.set(k, { name: c.here ? S.data.campaign.name : c.name, here: !!c.here, found: [], units: [] });
      const t = targets.get(k);
      t.found.push(c.found);
      t.units.push(...r.units.filter(u => campKey(u.campaign) === c.key && keep(u)));
    });
    busy(true, 'Saving the documents…');
    try {
      // The documents stay with this campaign; each campaign's tracker gets a copy so it can be re-read on its own.
      const copies = [];
      for (const p of r.fresh) {
        busy(true, 'Saving ' + esc(p.name) + '…');
        const src = { name: p.name, kind: p.kind, text: p.text, images: p.images, note: p.note, ref: p.ref, link: p.link, status: 'Active' };
        await Store.addSource(S.cid, src);
        copies.push(src);
      }
      for (const g of (r.refreshed || [])) if (Store.setSourceText) await Store.setSourceText(S.cid, g.id, g);
      for (const id of r.removeIds) await Store.setSourceStatus(S.cid, id, 'Removed');
      for (const s0 of S.data.sources.filter(x => x.status === 'Active' && !r.removeIds.includes(x.id))) {
        const g = (r.refreshed || []).find(x => x.id === s0.id);
        copies.push({ name: s0.name, kind: s0.kind, text: g ? g.text : s0.text, note: s0.note, ref: s0.ref, link: s0.link, asset_id: s0.asset_id, status: 'Active',
          images: s0.image_ids && s0.image_ids.length ? await Store.loadImages(S.cid, s0.image_ids) : [] });
      }
      const made = [];
      for (const t of targets.values()) {
        busy(true, 'Saving ' + esc(t.name) + '…');
        const units = t.units.map(u => { const o = {}; PLAN_FIELDS.forEach(f => { o[f] = u[f] == null ? '' : String(u[f]); }); if (!o.id) o.id = newId(); return o; });
        if (t.here) { await savePlanUnits(units, true); continue; }
        const ex = liveCampaignNamed(t.name);
        if (ex && ex.id === S.cid) { await savePlanUnits(units, true); continue; }
        const groups = HWH.groupUnits(units);
        let cid;
        if (ex) {
          cid = ex.id;
          await Store.savePlan(cid, ex, units, null, false);
          made.push({ id: cid, name: t.name, updated: true });
        } else {
          cid = await Store.createCampaign(t.name);
          await Store.updateCampaign(cid, { plan_campaign: t.found[0], parent_id: S.cid,
            counts: { builds: groups.length, placements: units.length, hwh_review: 0, brand_review: 0, brand_approved: 0, delivered: 0 } });
          await Store.savePlan(cid, { plan_version: 0, plan_chunks: 0 }, units, null, false);
          for (const src of copies) await Store.addSource(cid, src);
          made.push({ id: cid, name: t.name });
        }
      }
      const prev = (S.data.campaign.split_into || []).filter(x => !made.some(m => m.id === x.id));
      await Store.updateCampaign(S.cid, { split_into: prev.concat(made.map(m => ({ id: m.id, name: m.name }))) });
      busy(false);
      $('#reviewScrim').classList.remove('open');
      S.lastReview[S.cid] = JSON.stringify(Object.assign({}, r, { fresh: [], removeIds: [], refreshed: [] }));
      S.pending = []; S.review = null; S.tab = 'tracker';
      syncCounts();
      const nNew = made.filter(m => !m.updated).length, nUp = made.length - nNew;
      toast(`Saved: ${nNew} new campaign${nNew === 1 ? '' : 's'}${nUp ? `, ${nUp} updated` : ''}. They're listed at the top of this campaign.`);
      render();
    } catch (e) { fail(e); }
  }

  /* ---------------- start ---------------- */
  window.addEventListener('hashchange', fromHash);
  const boot = Store.init(window.HWH_CONFIG);
  S.started = true;
  if (!boot.ok) {
    S.setupMissing = boot.reason === 'setup';
    S.dbMissing = boot.reason !== 'setup';
    render();
  } else {
    render();
    let unsubList = null;
    Store.onAuth((a) => {
      if (unsubList) { unsubList(); unsubList = null; }
      if (S.unsubOne) { S.unsubOne(); S.unsubOne = null; }
      S.signedIn = a.state === 'in';
      S.wrongAccount = a.state === 'wrong' ? a.email : '';
      S.myName = a.name || '';
      S.campaigns = null; S.cid = null; S.data = null;
      if (S.signedIn) {
        unsubList = Store.watchCampaigns(
          (list) => { S.campaigns = list; S.stale = false; S.campaignsErr = ''; scheduleRender(); },
          () => { S.stale = true; scheduleRender(); },
          (e) => { S.campaignsErr = e.message; scheduleRender(); });
      }
      fromHash();
    });
  }
}
