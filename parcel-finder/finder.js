/* Parcel finder (test page). Filters the small per-county index in data/finder/ in the browser, shows matches on the map,
   and saves them as an Excel file. Nothing here changes the live map: it only calls what js/app.js already exposes in window.SIGHT. */
(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => Math.round(n).toLocaleString('en-US'), money = n => '$' + num(n);
  const PARCELS = /github\.io$/.test(location.hostname) ? 'https://southatlanticsites.github.io/south-atlantic-sight-parcels/' : '/parcels/';
  const DOTS = 2000, PAGE = 25, EXPORT_MAX = 2000, CHECK_MAX = 50;
  const REGIONS = { Triangle: ['Wake', 'Durham', 'Orange', 'Chatham', 'Johnston', 'Franklin', 'Granville', 'Harnett', 'Lee', 'Person'], Triad: ['Guilford', 'Forsyth', 'Randolph', 'Alamance', 'Davidson', 'Rockingham'],
    Wilmington: ['New Hanover', 'Brunswick', 'Pender'], Fayetteville: ['Cumberland', 'Hoke', 'Sampson', 'Robeson'] };
  const F = window.FINDER = { idx: null, co: {}, hits: [], shown: 0, det: new Map(), chk: new Map(), run: 0 };

  // ---------------------------------------------------------------- index files
  F.parse = function (buf) {
    const dv = new DataView(buf), h = dv.getUint32(0, true), H = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, h)));
    const T = { u1: Uint8Array, u2: Uint16Array, u4: Uint32Array, i4: Int32Array, f4: Float32Array }; let o = 4 + h; const C = {};
    H.cols.forEach(([k, t]) => { C[k] = new T[t](buf, o, H.n); o += H.n * +t[1]; });
    return { H: H, C: C };
  };
  function county(dir) {
    return F.co[dir] || (F.co[dir] = fetch('data/finder/' + dir + '.bin').then(async r => {
      if (!r.ok) throw new Error(r.status);
      return F.parse(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    }).catch(e => { delete F.co[dir]; throw e; }));
  }

  // the test itself: plain numbers in, matching row numbers out (also run by the checks in Node)
  F.match = function (D, q) {
    const C = D.C, out = []; let fwy = 0, blank = 0;
    for (let i = 0; i < D.H.n; i++) {
      const ac = C.ac[i];
      if (ac < q.acMin || ac > q.acMax) continue;
      if (q.box && (C.lng[i] < q.box[0] || C.lng[i] > q.box[2] || C.lat[i] < q.box[1] || C.lat[i] > q.box[3])) continue;
      if (q.skipPublic && (C.own[i] === 2 || C.use[i] === 7)) continue;
      if (q.ownType >= 0 && C.own[i] !== q.ownType) continue;
      let lack = false;                                   // the county gives nothing for a filter in use
      if (q.uses && !q.uses.has(C.use[i])) { if (C.use[i]) continue; lack = true; }
      if (q.bld >= 0) { if (C.bld[i] === 255) lack = true; else if (C.bld[i] > q.bld) continue; }
      if (q.valMax < Infinity) { if (!C.val[i]) lack = true; else if (C.val[i] > q.valMax) continue; }
      if (q.years > 0) { if (!C.yr[i]) lack = true; else if (q.now - C.yr[i] < q.years) continue; }
      if (q.where === 'out') { if (!C.st[i]) lack = true; else if (C.st[i] === q.nc) continue; }
      if (q.where === 'away') { if (!C.abs[i]) lack = true; else if (C.abs[i] !== 1) continue; }
      if (q.v2 > 0 && C.v2[i] < q.v2) continue;
      if (q.v1 > 0 && C.v1[i] < q.v1) {
        if (C.vf[i] < q.v1) continue;
        if (!q.fwy) { if (!lack) fwy++; continue; }
      }
      if (lack) { blank++; continue; }
      out.push(i);
    }
    return { rows: out, fwy: fwy, blank: blank };
  };

  // ---------------------------------------------------------------- form
  const fld = (id, label, attrs) => '<label class="pf-f">' + label + '<input id="' + id + '" inputmode="decimal" ' + (attrs || '') + '></label>';
  function form() {
    const c = F.idx.counties, U = F.idx.uses;
    $('#tab-find').innerHTML = '<form id="pf" autocomplete="off">' +
      '<div class="pf-h">Where</div><div class="chips" id="pf-reg">' + Object.keys(REGIONS).map(r => '<button type="button" data-r="' + r + '" aria-pressed="false">' + r + '</button>').join('') + '</div>' +
      '<details class="pf-d"><summary id="pf-cosum">Choose counties</summary><div class="pf-co">' + c.map(x => '<label><input type="checkbox" name="co" value="' + x.dir + '"' + (x.county === 'Johnston' ? ' checked' : '') + '>' + esc(x.county) + '</label>').join('') + '</div></details>' +
      '<label class="pf-c"><input type="checkbox" id="pf-view">Only the area on screen</label>' +
      '<div class="pf-h">Land</div><div class="pf-2">' + fld('pf-a1', 'Acres from', 'value="1"') + fld('pf-a2', 'to', 'value="3"') + '</div>' +
      '<label class="pf-f">Building<select id="pf-bld"><option value="0" selected>No building</option><option value="25">None, or worth 25% or less of the total</option><option value="-1">Any</option></select></label>' +
      '<details class="pf-d"><summary id="pf-usesum">County land use: any</summary><div class="pf-co">' + U.map((u, i) => i ? '<label><input type="checkbox" name="use" value="' + i + '">' + esc(u) + '</label>' : '').join('') + '</div></details>' +
      fld('pf-val', 'Total tax value up to ($)', 'placeholder="Any"') +
      '<div class="pf-h">Road</div><div class="pf-2">' + fld('pf-v1', 'Vehicles a day, at least', 'value="20,000"') + fld('pf-v2', 'Second road, at least', 'placeholder="Any"') + '</div>' +
      '<label class="pf-c"><input type="checkbox" id="pf-fwy">Include roads that look like freeways</label>' +
      '<div class="pf-h">Owner</div><label class="pf-f">Owner lives<select id="pf-own"><option value="">Anywhere</option><option value="away">Not at the property</option><option value="out">Outside North Carolina</option></select></label>' +
      '<div class="pf-2"><label class="pf-f">Owner is<select id="pf-type"><option value="-1">Anyone</option><option value="0">A person or other</option><option value="1">A company</option></select></label>' + fld('pf-yr', 'Owned at least (years)', 'placeholder="Any"') + '</div>' +
      '<label class="pf-c"><input type="checkbox" id="pf-pub" checked>Leave out government, HOA, church and utility land</label>' +
      '<div class="pf-go"><button type="submit" class="gold">Find parcels</button><button type="button" class="linkish" id="pf-clear">Clear results</button></div></form><div id="pf-out" aria-live="polite"></div>';
    const boxes = n => Array.from(document.querySelectorAll('#pf input[name=' + n + ']'));
    const sums = () => {
      const on = boxes('co').filter(b => b.checked).map(b => c.find(x => x.dir === b.value).county), us = boxes('use').filter(b => b.checked).map(b => U[+b.value]);
      $('#pf-cosum').textContent = on.length ? on.length > 3 ? on.length + ' counties' : on.join(', ') : 'Choose counties';
      $('#pf-usesum').textContent = 'County land use: ' + (us.length ? us.length > 2 ? us.length + ' picked' : us.join(', ') : 'any');
      document.querySelectorAll('#pf-reg button').forEach(b => b.setAttribute('aria-pressed', REGIONS[b.dataset.r].every(n => on.includes(n))));
    };
    $('#pf-reg').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const want = b.getAttribute('aria-pressed') !== 'true', set = REGIONS[b.dataset.r];
      boxes('co').forEach(x => { if (set.includes(c.find(y => y.dir === x.value).county)) x.checked = want; });
      sums();
    });
    $('#pf').addEventListener('change', sums);
    $('#pf').addEventListener('submit', e => { e.preventDefault(); search(); });
    $('#pf-clear').addEventListener('click', clear);
    $('#pf-out').addEventListener('click', onOut);
    $('#pf-out').addEventListener('change', e => { if (e.target.id === 'pf-sort') { sort(e.target.value); paint(); } });
    sums();
  }
  function read() {
    const n = (id, d) => { const s = $(id).value.replace(/[$,\s]/g, ''); if (!s) return d; const v = +s; if (!isFinite(v) || v < 0) throw new Error('"' + $(id).value + '" is not a number.'); return v; };
    const pick = k => Array.from(document.querySelectorAll('#pf input[name=' + k + ']:checked')).map(b => b.value), us = pick('use').map(Number);
    const q = { acMin: n('#pf-a1', 0), acMax: n('#pf-a2', Infinity), bld: +$('#pf-bld').value, valMax: n('#pf-val', Infinity), v1: n('#pf-v1', 0), v2: n('#pf-v2', 0), fwy: $('#pf-fwy').checked, where: $('#pf-own').value,
      ownType: +$('#pf-type').value, years: n('#pf-yr', 0), skipPublic: $('#pf-pub').checked, uses: us.length ? new Set(us) : null, now: new Date().getFullYear(), nc: F.idx.states.indexOf('NC') + 1, box: null };
    if (q.acMin > q.acMax) throw new Error('The smallest acreage is larger than the largest.');
    let list = F.idx.counties;
    if ($('#pf-view').checked) {
      const b = window.SIGHT.map.getBounds(), s = b.getSouthWest(), e = b.getNorthEast(), w = [s.lng(), s.lat(), e.lng(), e.lat()];
      q.box = w.map(v => Math.round(v * 1e5)); list = list.filter(c => c.bounds[0] < w[2] && c.bounds[2] > w[0] && c.bounds[1] < w[3] && c.bounds[3] > w[1]);
      if (!list.length) throw new Error('None of the 23 counties loaded here are on screen.');
    } else { const p = pick('co'); list = list.filter(c => p.includes(c.dir)); if (!list.length) throw new Error('Choose at least one county.'); }
    return { q: q, list: list };
  }

  // ---------------------------------------------------------------- search
  async function search() {
    let r; const out = $('#pf-out'), run = ++F.run;
    try { r = read(); } catch (e) { out.innerHTML = '<p class="pf-warn">' + esc(e.message) + '</p>'; return; }
    out.innerHTML = '<p class="loading">Searching ' + num(r.list.reduce((s, c) => s + c.n, 0)) + ' parcels…</p>';
    const hits = [], failed = []; let fwy = 0, blank = 0;
    for (const c of r.list) {
      let D; try { D = await county(c.dir); } catch (e) { failed.push(c.county); continue; }
      if (run !== F.run) return;
      const m = F.match(D, r.q); fwy += m.fwy; blank += m.blank;
      m.rows.forEach(i => hits.push({ c: c, D: D, i: i, key: c.dir + '/' + i }));
    }
    F.q = r.q; F.list = r.list; F.hits = hits; F.fwy = fwy; F.blank = blank; F.failed = failed; F.shown = PAGE; F.sortBy = 'v';
    sort('v'); paint(); dots(true); out.scrollIntoView({ block: 'start' });
  }
  function road(h) {                                      // the busiest road that counts for this search
    const C = h.D.C, i = h.i, f = C.vf[i] > C.v1[i] && F.q.fwy;
    return { v: f ? C.vf[i] : C.v1[i], n: h.D.H.roads[f ? C.rf[i] : C.r1[i]], f: f };
  }
  function sort(by) {
    F.sortBy = by; const C = h => h.D.C;
    const k = { v: h => -road(h).v, a: h => -C(h).ac[h.i], s: h => C(h).ac[h.i], p: h => C(h).val[h.i] ? C(h).val[h.i] / C(h).ac[h.i] : Infinity, y: h => C(h).yr[h.i] || 9999 }[by];
    F.hits.forEach(h => { h.k = k(h); }); F.hits.sort((a, b) => a.k - b.k || (a.key < b.key ? -1 : 1));
  }
  function gaps() {                                       // counties that publish nothing for a filter in use
    const q = F.q, need = [[q.bld >= 0, 'bld', 'building values'], [!!q.uses, 'use', 'land use'], [q.years > 0, 'sale', 'sale dates'], [q.valMax < Infinity, 'value', 'tax values'], [!!q.where, 'state', 'owner addresses']], out = [];
    need.forEach(([on, k, t]) => { const l = on ? F.list.filter(c => c.has[k] < 10).map(c => c.county) : []; if (l.length) out.push('No ' + t + ' in our copy for ' + l.join(', ') + ', so nothing there can match.'); });
    return out;
  }
  function paint() {
    const n = F.hits.length, notes = gaps();
    if (F.failed.length) notes.unshift('Did not load: ' + F.failed.join(', ') + '. Search again.');
    if (F.fwy) notes.push(num(F.fwy) + ' more left out because the busy road looks like a freeway.');
    if (F.blank) notes.push(num(F.blank) + ' more could fit, but the county record is missing something you filtered on.');
    if (n > DOTS) notes.push('The map shows the first ' + num(DOTS) + '.');
    $('#pf-out').innerHTML = '<div class="pf-bar"><strong>' + num(n) + (n === 1 ? ' parcel' : ' parcels') + '</strong>' + (n ? '<label>Sort <select id="pf-sort">' +
      [['v', 'Busiest road'], ['a', 'Largest'], ['s', 'Smallest'], ['p', 'Lowest value per acre'], ['y', 'Owned longest']].map(o => '<option value="' + o[0] + '"' + (o[0] === F.sortBy ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></label>' : '') + '</div>' +
      notes.map(t => '<p class="fineprint">' + esc(t) + '</p>').join('') + (n ? '<div class="pf-act"><button type="button" class="gold" data-do="xlsx">Download spreadsheet</button><button type="button" class="pf-b" data-do="check">Check zoning, sewer and water</button></div><p class="fineprint" id="pf-msg"></p>' +
      '<ol id="pf-list">' + F.hits.slice(0, F.shown).map(item).join('') + '</ol>' + (n > F.shown ? '<button type="button" class="linkish" data-do="more">Show ' + Math.min(PAGE, n - F.shown) + ' more</button>' : '') : '<p class="empty">No parcels match. Try a wider acreage range or a lower traffic count.</p>') +
      '<p class="fineprint">Road frontage is worked out from parcel lines and NCDOT 2025 counts, so it does not prove access or a driveway. Parcel lines are not a survey.</p>';
    F.hits.slice(0, F.shown).forEach(h => fill(h));
  }
  const bldTxt = b => b === 255 ? 'building not known' : b === 0 ? 'no building value' : 'building ' + b + '% of value';
  function item(h) {
    const C = h.D.C, i = h.i, r = road(h), k = F.chk.get(h.key), rows = [];
    rows.push((Math.round(C.ac[i] * 100) / 100) + ' ac' + (C.fl[i] & 1 ? ' (measured)' : ''), bldTxt(C.bld[i]), C.val[i] ? money(C.val[i]) + ' tax value' : 'no tax value listed');
    if (C.pr[i]) rows.push('last price ' + money(C.pr[i]) + ' (' + C.py[i] + ')');
    return '<li><button type="button" class="pf-i" data-k="' + h.key + '"><b data-o="' + h.key + '">' + esc((F.det.get(h.key) || {}).title || 'Loading…') + '</b><span data-a="' + h.key + '">' + esc((F.det.get(h.key) || {}).sub || h.c.county + ' County') + '</span>' +
      '<span class="pf-r">' + (r.v ? num(r.v) + ' a day, ' + esc(r.n || 'local road') + (r.f ? ' (likely freeway)' : '') : 'No counted road') + (C.v2[i] ? ' + ' + num(C.v2[i]) + ' on a second road' : '') + '</span><span>' + esc(rows.join(' · ')) + '</span>' +
      (k ? '<span class="pf-k">Zoning: ' + esc(k.z) + '<br>Sewer: ' + esc(k.s) + '<br>Water: ' + esc(k.w) + '</span>' : '') + '</button></li>';
  }

  // ---------------------------------------------------------------- owner, address and ID come from the parcel copy, only for rows in use
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc = u => { let c = 0xFFFFFFFF; for (let i = 0; i < u.length; i++) c = CRC[(c ^ u[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  F.hash = s => crc(new TextEncoder().encode(s || '')) & 0xffff;
  const cells = new Map();
  const cell = (dir, k) => { const id = dir + '/' + k; if (!cells.has(id)) cells.set(id, fetch(PARCELS + dir + '/a/' + k + '.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).catch(e => { cells.delete(id); throw e; })); return cells.get(id); };
  F.cell = cell; F.regions = REGIONS;                     // shared with the Sold tab (sold.js)
  // the parcel copy is refreshed on its own schedule and can reorder rows: trust the row number only when the parcel ID still agrees
  F.row = (rows, i, hash, ac) => {
    const ok = r => r && F.hash(r[0]) === hash && (ac == null || Math.abs((r[5] || 0) - ac) < 0.01);
    if (ok(rows[i])) return rows[i];
    const same = rows.filter(ok); return same.length === 1 ? same[0] : null;   // unsure means no owner shown, never the wrong one
  };
  async function detail(h) {
    if (F.det.has(h.key)) return F.det.get(h.key);
    const C = h.D.C, rows = await cell(h.c.dir, h.D.H.cells[C.cell[h.i]]), r = F.row(rows, C.row[h.i], C.hash[h.i], C.fl[h.i] & 1 ? null : C.ac[h.i]);
    const d = r ? { r: r, title: r[1] || 'Owner not listed', sub: [r[2], r[3], h.c.county + ' County'].filter(Boolean).join(', ') } : { r: null, title: 'County record has changed', sub: h.c.county + ' County. Click to see the current parcel.' };
    F.det.set(h.key, d); return d;
  }
  async function fill(h) {
    let d; try { d = await detail(h); } catch (e) { d = { title: 'Owner did not load', sub: h.c.county + ' County' }; }
    const a = document.querySelector('[data-o="' + h.key + '"]'), b = document.querySelector('[data-a="' + h.key + '"]'); if (a) a.textContent = d.title; if (b) b.textContent = d.sub;
  }

  // ---------------------------------------------------------------- map
  let layer = null;
  function dots(fit) {
    const g = window.google.maps, map = window.SIGHT.map;
    if (!layer) {
      layer = new g.Data({ map: map });
      layer.setStyle({ icon: { path: g.SymbolPath.CIRCLE, scale: 5.5, fillColor: '#C9A249', fillOpacity: 1, strokeColor: '#0B1A33', strokeWeight: 1.6 }, zIndex: 50 });
      layer.addListener('click', e => open(e.feature.getProperty('k')));
    }
    layer.forEach(f => layer.remove(f)); const b = new g.LatLngBounds();
    F.hits.slice(0, DOTS).forEach(h => { const p = at(h); b.extend(p); layer.add({ geometry: new g.Data.Point(p), properties: { k: h.key } }); });
    if (fit && F.hits.length && !F.q.box) map.fitBounds(b, 60);
  }
  const at = h => ({ lat: h.D.C.lat[h.i] / 1e5, lng: h.D.C.lng[h.i] / 1e5 });
  function open(key) {
    const h = F.hits.find(x => x.key === key); if (!h) return;
    const p = at(h), S = window.SIGHT, ac = h.D.C.ac[h.i];
    if (!S.on.has('parcels')) S.setLayer('parcels', true);
    S.map.moveCamera({ center: p, zoom: ac > 60 ? 15 : ac > 12 ? 16 : ac > 3 ? 17 : 18 });
    S.handleClick(new google.maps.LatLng(p.lat, p.lng));
  }
  function clear() { F.run++; F.hits = []; if (layer) layer.forEach(f => layer.remove(f)); $('#pf-out').innerHTML = ''; }

  // ---------------------------------------------------------------- zoning, sewer and water for listed parcels, asked live like a map click
  async function pool(list, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const x = list[i++]; await fn(x); } })); }
  const read1 = html => { const d = document.createElement('div'); d.innerHTML = html; const t = s => { const e = d.querySelector(s); return e ? e.textContent.trim() : ''; }; return [t('.lead'), t('.sublead')].filter(Boolean).join(', '); };
  async function zoneAt(p) {
    const got = [], S = window.SIGHT; let bad = 0, asked = 0;
    for (const z of S.H.zoning.identify(p.lat, p.lng)) {
      if (got.length) break;                              // town sources come before county ones
      asked++;
      try {
        if (z.local) { const r = await z.local(); (r || []).forEach(x => got.push(read1(x.html))); continue; }
        const pt = { geometry: p.lng + ',' + p.lat, geometryType: 'esriGeometryPoint', inSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: false, resultRecordCount: 3 };
        if (z.src.w) pt.where = z.src.w;
        const urls = z.service ? z.layers.map(l => z.url + '/' + l) : [z.url];
        for (const u of urls) {
          const d = await S.arc(u + '/query', pt), a = d.features && d.features[0] && d.features[0].attributes;
          const v = a && (z.src.f || []).map(f => a[f]).find(x => x != null && String(x).trim());
          if (v) { got.push(v + ' (' + z.src.n + ')'); break; }
        }
      } catch (e) { bad++; }
    }
    return got[0] || (!asked ? 'no online map here' : bad ? 'source did not answer' : 'not found on the online maps');
  }
  async function pipe(id, p) { try { const r = await window.SIGHT.H[id].identify(p.lat, p.lng)[0].local(); return r && r[0] ? read1(r[0].html) || r[0].title : 'nothing found'; } catch (e) { return 'source did not answer'; } }
  // The sewer and water lookups say "at this spot" within a few screen pixels, which is most of a mile when zoomed out. Answer their zoom
  // question as if zoomed right in. (If this page goes live, pass a zoom into sewerNearest and waterNearest in js/app.js instead.)
  function exact() {
    const map = window.SIGHT.map; if (map.finderZoom) return; map.finderZoom = true; const z = map.getZoom;
    map.getZoom = function () { return /sewerNearest|waterNearest/.test(new Error().stack || '') && $('.pf-act button[data-do=check]:disabled') ? 21 : z.apply(map, arguments); };
  }
  const msg = t => { const m = $('#pf-msg'); if (m) m.textContent = t; };
  async function check(btn) {
    const run = F.run, list = F.hits.slice(0, Math.min(F.shown, CHECK_MAX)).filter(h => !F.chk.has(h.key)); let done = 0;
    if (!list.length) { msg('The parcels listed below are already checked. Show more to check the next ones (up to ' + CHECK_MAX + ').'); return; }
    btn.disabled = true; exact();
    await pool(list, 3, async h => {
      if (run !== F.run) return;
      const p = at(h), [z, s, w] = await Promise.all([zoneAt(p), pipe('sewer', p), pipe('water', p)]);
      F.chk.set(h.key, { z: z, s: s, w: w }); done++; if (run === F.run) msg('Checked ' + done + ' of ' + list.length + '…');
    });
    if (run !== F.run) return;
    paint(); msg('Checked. Distances are from the middle of the parcel, so a line can be closer to its edge.');
  }

  // ---------------------------------------------------------------- Excel file
  F.xlsx = function (sheets) {
    const x = s => esc(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ''), L = n => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
    const files = {}, head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', M = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
    files['[Content_Types].xml'] = head + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map((s, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') + '</Types>';
    files['_rels/.rels'] = head + '<Relationships xmlns="' + PR + '"><Relationship Id="rId1" Type="' + R + '/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    files['xl/workbook.xml'] = head + '<workbook xmlns="' + M + '" xmlns:r="' + R + '"><sheets>' + sheets.map((s, i) => '<sheet name="' + x(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets>' +
      '<definedNames>' + sheets.map((s, i) => s.filter ? '<definedName name="_xlnm._FilterDatabase" localSheetId="' + i + '" hidden="1">\'' + x(s.name) + '\'!$A$1:$' + L(s.rows[0].length - 1) + '$' + s.rows.length + '</definedName>' : '').join('') + '</definedNames></workbook>';
    files['xl/_rels/workbook.xml.rels'] = head + '<Relationships xmlns="' + PR + '">' + sheets.map((s, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + R + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') + '<Relationship Id="rId99" Type="' + R + '/styles" Target="styles.xml"/></Relationships>';
    // styles: 0 plain, 1 header, 2 whole number, 3 dollars, 4 two decimals, 5 link, 6 wrapped text
    files['xl/styles.xml'] = head + '<styleSheet xmlns="' + M + '"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0B1A33"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="7"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="3" applyNumberFormat="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="2" applyNumberFormat="1"/><xf fontId="2" applyFont="1"/><xf applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs></styleSheet>';
    sheets.forEach((s, si) => {
      const links = [], body = s.rows.map((r, ri) => '<row r="' + (ri + 1) + '">' + r.map((v, ci) => {
        if (v == null || v === '') return '';
        const ref = L(ci) + (ri + 1), st = ri === 0 && s.filter ? 1 : (s.styles || [])[ci] || 0;
        if (v && v.href) { links.push([ref, v.href]); return '<c r="' + ref + '" s="5" t="inlineStr"><is><t>' + x(v.text) + '</t></is></c>'; }
        return typeof v === 'number' ? '<c r="' + ref + '" s="' + st + '"><v>' + v + '</v></c>' : '<c r="' + ref + '" s="' + (ri === 0 && s.filter ? 1 : st === 6 ? 6 : 0) + '" t="inlineStr"><is><t xml:space="preserve">' + x(v) + '</t></is></c>';
      }).join('') + '</row>').join('');
      files['xl/worksheets/sheet' + (si + 1) + '.xml'] = head + '<worksheet xmlns="' + M + '" xmlns:r="' + R + '"><sheetViews><sheetView workbookViewId="0">' + (s.filter ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : '') + '</sheetView></sheetViews><cols>' + s.widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join('') + '</cols><sheetData>' + body + '</sheetData>' +
        (s.filter ? '<autoFilter ref="A1:' + L(s.rows[0].length - 1) + s.rows.length + '"/>' : '') + (links.length ? '<hyperlinks>' + links.map((l, i) => '<hyperlink ref="' + l[0] + '" r:id="rId' + (i + 1) + '"/>').join('') + '</hyperlinks>' : '') + '</worksheet>';
      if (links.length) files['xl/worksheets/_rels/sheet' + (si + 1) + '.xml.rels'] = head + '<Relationships xmlns="' + PR + '">' + links.map((l, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + R + '/hyperlink" Target="' + x(l[1]) + '" TargetMode="External"/>').join('') + '</Relationships>';
    });
    // plain (uncompressed) zip
    const E = new TextEncoder(), parts = [], dir = []; let off = 0;
    const rec = (sig, name, u, extra) => { const b = new Uint8Array((sig === 1 ? 30 : 46) + name.length), d = new DataView(b.buffer); let p = 0; const w = (v, n) => { n === 2 ? d.setUint16(p, v, true) : d.setUint32(p, v, true); p += n; };
      if (sig === 1) w(0x04034b50, 4); else { w(0x02014b50, 4); w(20, 2); } w(20, 2); w(0x0800, 2); w(0, 2); w(0, 2); w(0x21, 2); w(crc(u), 4); w(u.length, 4); w(u.length, 4); w(name.length, 2); w(0, 2); if (sig === 2) { w(0, 2); w(0, 2); w(0, 2); w(0, 4); w(extra, 4); } b.set(name, p); return b; };
    Object.keys(files).forEach(k => { const n = E.encode(k), u = E.encode(files[k]), h = rec(1, n, u); parts.push(h, u); dir.push(rec(2, n, u, off)); off += h.length + u.length; });
    const size = dir.reduce((s, b) => s + b.length, 0), end = new Uint8Array(22), d = new DataView(end.buffer); d.setUint32(0, 0x06054b50, true); d.setUint16(8, dir.length, true); d.setUint16(10, dir.length, true); d.setUint32(12, size, true); d.setUint32(16, off, true);
    return new Blob(parts.concat(dir, [end]), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  };
  F.sheet = function (hits) {
    const cols = [['County', 13], ['Parcel ID', 16], ['Owner', 34], ['Owner type', 14], ['Owner mailing address', 42], ['Property address', 28], ['City', 14], ['Acres', 9, 4], ['Acres from', 14], ['Vehicles a day', 11, 2], ['Road', 28], ['Second road vehicles a day', 13, 2], ['Road looks like a freeway', 12], ['Building share of value', 12], ['Total tax value', 14, 3], ['Tax value per acre', 14, 3], ['Land value', 13, 3], ['Building value', 13, 3], ['County land use', 20], ['Year built', 9], ['Last sale or deed', 12], ['Last recorded price', 14, 3], ['Price year', 9], ['Zoning', 26], ['Nearest sewer', 34], ['Nearest water', 34], ['Latitude', 10], ['Longitude', 10], ['Map', 12]];
    const rows = hits.map(h => {
      const C = h.D.C, i = h.i, d = F.det.get(h.key), r = (d && d.r) || [], k = F.chk.get(h.key) || {}, p = at(h), v = road(h), b = C.bld[i], many = C.fl[i] & 2;
      return [h.c.county, r[0], r[1] || (d ? d.title : 'Did not load'), r[1] ? ['Person or other', 'Company', 'Public, HOA, church, utility'][C.own[i]] : '', r[4], r[2], r[3], Math.round(C.ac[i] * 100) / 100, C.fl[i] & 1 ? 'Measured from map' : 'County record', v.v || null, v.v ? v.n : '', C.v2[i] || null, v.f ? 'Likely' : '',
        b === 255 ? 'Not known' : b === 0 ? 'No building value' : b + '%', C.val[i] || null, C.val[i] ? Math.round(C.val[i] / C.ac[i]) : null, many ? null : r[7] || null, many ? null : r[8] || null, F.idx.uses[C.use[i]], r[11] || null, C.yr[i] || null, C.pr[i] || null, C.pr[i] ? C.py[i] : null, k.z, k.s, k.w, p.lat, p.lng, { text: 'Open', href: location.origin + '/#c=' + p.lat.toFixed(5) + ',' + p.lng.toFixed(5) + '&z=18&b=hybrid&l=parcels' }];
    });
    return { name: 'Parcels', filter: true, rows: [cols.map(c => c[0])].concat(rows), widths: cols.map(c => c[1]), styles: cols.map(c => c[2] || 0) };
  };
  function about(n) {
    const q = F.q, any = 'Any', r = [['South Atlantic Sight parcel finder', ''], ['Made', new Date().toLocaleString('en-US')], ['Parcels in this file', n + (F.hits.length > n ? ' of ' + F.hits.length + ' found' : '')], ['', ''],
      ['Counties', F.list.map(c => c.county).join(', ') + (q.box ? ' (only the area on screen)' : '')], ['Acres', q.acMin + ' to ' + (q.acMax === Infinity ? 'any' : q.acMax)], ['Building', q.bld < 0 ? any : q.bld ? 'None, or 25% or less of total value' : 'No building value'], ['County land use', q.uses ? Array.from(q.uses).map(u => F.idx.uses[u]).join(', ') : any],
      ['Total tax value', q.valMax === Infinity ? any : 'Up to ' + money(q.valMax)], ['Vehicles a day', q.v1 ? num(q.v1) + ' or more' : any], ['Second road', q.v2 ? num(q.v2) + ' or more' : any], ['Likely freeways', q.fwy ? 'Included' : 'Left out (' + num(F.fwy) + ' parcels)'], ['Owner lives', { '': any, away: 'Not at the property', out: 'Outside North Carolina' }[q.where]],
      ['Owner is', ['Anyone', 'A person or other', 'A company'][q.ownType + 1]], ['Owned at least', q.years ? q.years + ' years' : any], ['Government, HOA, church, utility', q.skipPublic ? 'Left out' : 'Included'], ['', ''],
      ['Parcel records', F.list.map(c => c.county + ': ' + (c.source === 'county' ? 'county records' : 'NC OneMap') + ', copied ' + c.built).join('; ')], ['Traffic', 'NCDOT 2025 average daily traffic. Interstates and ramps are never counted as frontage.'],
      ['Frontage', 'Worked out from parcel lines and road centerlines. It does not prove legal access, a driveway or a median break.'], ['Last recorded price', 'Published only for Cumberland, Pender and Sampson so far. Blank means none is listed. Prices can cover several parcels or be partial interests: check the deed.'], ['Zoning, sewer, water', 'Filled in only for parcels checked on the page. Distances are from the middle of the parcel. Confirm with the planning office and the utility.'], ['Accuracy', 'For screening only. Not a survey. Verify ownership, acreage and value with the county.']];
    gaps().forEach(t => r.push(['Missing data', t]));
    return { name: 'Search and sources', rows: r, widths: [32, 110], styles: [6, 6] };
  }
  async function save(btn) {
    const run = F.run, list = F.hits.slice(0, EXPORT_MAX); let done = 0, lost = 0; btn.disabled = true;
    await pool(list, 8, async h => { if (run !== F.run) return; try { await detail(h); } catch (e) { lost++; } if (++done % 25 === 0) msg('Getting owners: ' + num(done) + ' of ' + num(list.length) + '…'); });
    if (run !== F.run) return;
    const a = document.createElement('a'); a.href = URL.createObjectURL(F.xlsx([F.sheet(list), about(list.length)])); a.download = 'Parcels ' + new Date().toLocaleDateString('en-CA') + '.xlsx'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    btn.disabled = false; msg('Saved ' + num(list.length) + ' parcels.' + (F.hits.length > EXPORT_MAX ? ' That is the most in one file; narrow the search for the rest.' : '') + (lost ? ' ' + lost + ' owners did not load; download again to retry.' : ''));
  }
  function onOut(e) {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.k) { open(b.dataset.k); return; }
    if (b.dataset.do === 'more') { F.shown += PAGE; paint(); } else if (b.dataset.do === 'xlsx') save(b); else if (b.dataset.do === 'check') check(b);
  }

  // ---------------------------------------------------------------- start: South Atlantic Sites sign-ins only
  if (!window.document || !window.SIGHT_LAYERS) return;
  // On the main map (map/hub.js sets SIGHT_FINDER_TABS) these are two more tabs: nothing opens or downloads until one is clicked.
  const inMap = !!window.SIGHT_FINDER_TABS;
  F.first = !inMap && location.hash === '#sold' ? 'sold' : '';      // parcel-finder/#sold opens on the Sold tab
  const hub = window.SIGHT_BEFORE_APP;
  if (!inMap) window.SIGHT_BEFORE_APP = async function (S) {
    if (!S.me.is_admin && !(S.me.is_broker && !S.me.broker_suspended)) { location.replace(new URL('/', location.origin).href); await new Promise(() => {}); }
    if (hub) await hub(S);
  };
  document.addEventListener('sight:ready', async () => {
    // no parcel finder on phones (Mike, 2026-12-30): js/mobile.js marks them with html.phone
    if (document.documentElement.classList.contains('phone')) { ['#tabs [data-tab=find]', '#tab-find', '#tabs [data-tab=sold]', '#tab-sold'].forEach(q => $(q).remove()); window.SIGHT.showTab('pings'); return; }
    let begun = false;
    const begin = async () => {
    if (begun) return; begun = true;
    try { F.idx = await fetch('data/finder/index.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }); form(); }
    catch (e) { begun = false; console.error('finder', e); $('#tab-find').innerHTML = '<p class="empty">The parcel finder did not load. Open this tab again in a moment.</p>'; }
    };
    if (inMap) { const t = $('#tabs [data-tab=find]'); if (t) t.addEventListener('click', begin); return; }
    window.SIGHT.showTab(F.first || 'find'); begin();
  });
})();
