// Recorded sales from the counties' own public records, plus the matching and wording shared with the Sold tab (parcel-finder/sold.js).
// Admins and brokers only (Mike, 2026-12-30): map/hub.js loads this file only for them, and cloudflare/_worker.js refuses this file and /data/sales/ to anyone else.
// The sales files are built by scripts/build_sales.py and live only in private storage, never in this repo.
(function () {
  'use strict';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => Math.round(n).toLocaleString('en-US'), usd = n => '$' + num(n);
  const T = window.SALES = { COUNTY: '#1D4ED8', VAULT: '#15803D', ASKING: '#D97706' };
  const B = T.B = { MULTI: 1, FAMILY: 2, GOV: 4, FORCED: 8, COUNTY: 16, DEED: 32, PRICE: 64, STAMPS: 128, BUILT: 256, GUESS: 512, QUAL: 1024, MEASURED: 2048, UNSURE: 4096, PART: 8192 };   // same bits as build_sales.py
  T.ODD = B.FAMILY | B.GOV | B.FORCED | B.COUNTY | B.DEED | B.PRICE;            // likely not a market sale; several parcels on one deed is flagged but still a real sale
  T.toDay = iso => Math.round(Date.parse(iso + 'T00:00:00Z') / 864e5) + 25567;   // days since 1900
  T.iso = d => new Date((d - 25567) * 864e5).toISOString().slice(0, 10);
  T.when = (d, monthOnly) => new Date((d - 25567) * 864e5).toLocaleDateString('en-US', Object.assign({ year: 'numeric', month: 'short', timeZone: 'UTC' }, monthOnly ? {} : { day: 'numeric' }));
  T.MONTHS = new Set(['davidson', 'harnett']);                                   // these two publish month and year only
  T.acres = a => a >= 100 ? num(a) : (Math.round(a * 100) / 100).toLocaleString('en-US');

  // ---------------------------------------------------------------- files
  const get = u => fetch(u).then(r => { if (!r.ok) throw new Error(u + ' ' + r.status); return r; });
  let idx = null; const co = {};
  T.index = () => idx || (idx = get('data/sales/index.json').then(r => r.json()).catch(e => { idx = null; throw e; }));
  T.parse = buf => {
    const h = new DataView(buf).getUint32(0, true), H = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, h))), A = { u1: Uint8Array, u2: Uint16Array, u4: Uint32Array, i4: Int32Array, f4: Float32Array }, C = {}; let o = 4 + h;
    H.cols.forEach(([k, t]) => { C[k] = new A[t](buf, o, H.n); o += H.n * +t[1]; });
    if (!C.tot) C.tot = new Uint32Array(H.n);
    return { H: H, C: C };
  };
  T.county = dir => co[dir] || (co[dir] = get('data/sales/' + dir + '.bin').then(async r => T.parse(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())).catch(e => { delete co[dir]; throw e; }));

  // q: { ac1, ac2, d1, d2, p1, p2, st, uses: Set | null, odd: 'out' | 'show', box }. Rows are newest first. Also run by the checks in Node.
  T.match = (D, q) => {
    const C = D.C, rows = []; let odd = 0, blank = 0, home = 0;
    for (let i = 0; i < D.H.n; i++) {
      if (C.day[i] < q.d1) break;
      if (C.day[i] > q.d2 || C.ac[i] < q.ac1 || C.ac[i] > q.ac2 || C.pr[i] < q.p1 || C.pr[i] > q.p2) continue;
      if (q.box && (C.lng[i] < q.box[0] || C.lng[i] > q.box[2] || C.lat[i] < q.box[1] || C.lat[i] > q.box[3])) continue;
      if (q.uses && !q.uses.has(C.use[i])) { if (C.fl[i] & B.GUESS && (!q.st || C.st[i] === q.st)) home++; continue; }
      if (q.st && C.st[i] !== q.st) { if (!C.st[i]) blank++; continue; }
      if (q.odd === 'out' && C.fl[i] & T.ODD) { odd++; continue; }
      rows.push(i);
    }
    return { rows: rows, odd: odd, blank: blank, home: home };
  };
  T.flags = (fl, n) => [[B.MULTI, n > 1 ? num(n) + ' parcels sold together' : 'Sold with other parcels'], [B.UNSURE, 'Not clear if the price covers all of these parcels or each one'], [B.PART, 'The deed covered more property than this'], [B.FAMILY, 'Family or related parties'], [B.GOV, 'Government, church, HOA or lender involved'], [B.FORCED, 'Forced sale or foreclosure'],
    [B.COUNTY, 'County marked it as not a market sale'], [B.DEED, 'Deed type is not a usual sale'], [B.PRICE, 'Price is far from the tax value']].filter(x => fl & x[0]).map(x => x[1]);
  T.notes = fl => [[B.QUAL, 'County reviewed it as a market sale'], [B.STAMPS, 'Price worked out from the deed tax stamps'], [B.BUILT, 'Built on since it sold'], [B.MEASURED, 'Acres measured from the map'], [B.GUESS, 'Likely a home (our guess; the county does not say)']].filter(x => fl & x[0]).map(x => x[1]);
  T.ST = ['Not known', 'Land', 'With a building'];

  // ---------------------------------------------------------------- vault comps, read from the database with the person's own sign-in
  const inside = (p, lat, lng) => { let r = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][0] > lat) !== (p[j][0] > lat) && lng < (p[j][1] - p[i][1]) * (lat - p[i][0]) / (p[j][0] - p[i][0]) + p[i][1]) r = !r; return r; };
  T.inside = inside;
  const ring = s => { const pts = []; let i = 0, a = 0, b = 0; const next = () => { let h = 0, v = 0, c; do { c = s.charCodeAt(i++) - 63; v |= (c & 31) << h; h += 5; } while (c >= 32); return v & 1 ? ~(v >> 1) : v >> 1; }; while (i < s.length) { a += next(); b += next(); pts.push([a / 1e5, b / 1e5]); } return pts; };
  const area = p => { const k = Math.cos((p[0] || [35.5])[0] * Math.PI / 180) * 111320 * 110950 / 4046.8564; let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += (p[j][1] - p[0][1]) * (p[i][0] - p[0][0]) - (p[i][1] - p[0][1]) * (p[j][0] - p[0][0]); return Math.abs(a / 2) * k; };
  T.vaultUse = t => { t = String(t || '').toLowerCase(); return /multifam|apart/.test(t) ? 5 : /residential/.test(t) && !/land/.test(t) ? 2 : /^land|\bland\b/.test(t) ? 1 : /indus|flex|storage|warehouse/.test(t) ? 4 : t ? 3 : 0; };
  let vault = null, sb = null;
  T.vault = () => vault || (vault = sb.from('team_files').select('body').eq('key', 'sas/vault-pins').limit(1).then(r => {
    if (r.error) throw new Error('vault');
    return ((r.data[0] || { body: { rows: [] } }).body.rows).filter(x => x.layer === 'comps' && x.pins && x.pins.length).map(x => {
      const sh = (x.rings || []).map(ring), m = String(x.date || '').match(/^(\d{4})(?:-(\d\d))?(?:-(\d\d))?/), ac = +x.ac || 0;
      return { x: x, shapes: sh, lat: x.pins[0][0], lng: x.pins[0][1], ac: ac || sh.reduce((s, p) => s + area(p), 0), acMeasured: !ac, day: m ? T.toDay(m[1] + '-' + (m[2] || '01') + '-' + (m[3] || '01')) : 0, datePart: m ? m[3] ? 3 : m[2] ? 2 : 1 : 0,
        price: +x.price || 0, use: T.vaultUse(x.type), st: x.sf ? 2 : /\bland\b/i.test(x.type || '') ? 1 : /retail|indus|flex|office|medical|hospital|multifam|storage/i.test(x.type || '') && !/lease/i.test(x.type || '') ? 2 : 0, closed: x.kind === 'closed' };
    });
  }).catch(e => { vault = null; throw e; }));

  // ---------------------------------------------------------------- one recorded sale as a card
  T.card = (c, D, i) => {
    const C = D.C, f = C.fl[i], ac = C.ac[i], bad = T.flags(f, C.n[i]), row = (k, v) => v ? '<dt>' + k + '</dt><dd>' + v + '</dd>' : '';
    return '<p><span class="tag" style="background:' + T.COUNTY + '">County record</span></p><p class="lead">' + usd(C.pr[i]) + '</p><p class="sublead">' + T.when(C.day[i], T.MONTHS.has(c.dir)) + '</p><dl>' + row('Acres', T.acres(ac) + (C.n[i] > 1 ? ' across ' + num(C.n[i]) + ' parcels' : '')) +
      row('Works out to', ac >= 0.05 ? usd(C.pr[i] / ac) + ' an acre' : '') + row('Whole deed', C.tot[i] ? usd(C.tot[i]) + ', from its tax stamps' : '') + row('When it sold', T.ST[C.st[i]]) + row('Use today', C.use[i] ? esc(T.uses[C.use[i]]) : '') + row('Deed book, page', C.bk[i] ? C.bk[i] + ', ' + C.pg[i] : '') + row('Notes', T.notes(f).join('<br>')) + '</dl>' +
      (bad.length ? '<p><b>Check before using:</b> ' + esc(bad.join('; ')) + '.</p>' : '') + '<p class="fineprint">' + esc(c.county) + ' County public records, read ' + T.when(T.toDay(c.read)) + '. ' + esc(c.note) + ' Acres and use are today\'s, not the sale date\'s. Check the deed before relying on the price.</p>';
  };

  // ---------------------------------------------------------------- the map layer
  const MINZ = 13, MAX = 1500, SHOW = { ac1: 0, ac2: Infinity, d1: T.toDay('2016-01-01'), d2: 65535, p1: 0, p2: Infinity, st: 0, uses: null, odd: 'out', box: null };
  function layer() {
    let want = false, seq = 0, data = null;
    const near = async b => { const x = await T.index(); T.uses = x.uses; return x.counties.filter(c => c.bounds[0] < b[2] && c.bounds[2] > b[0] && c.bounds[1] < b[3] && c.bounds[3] > b[1]); };
    async function draw() {
      const my = ++seq, map = window.SIGHT.map, bb = map.getBounds();
      if (!data) { data = new google.maps.Data(); data.setStyle(f => ({ clickable: false, title: f.getProperty('t'), zIndex: 40, icon: { path: google.maps.SymbolPath.CIRCLE, scale: 5, fillColor: T.COUNTY, fillOpacity: 0.95, strokeColor: '#fff', strokeWeight: 1.4 } })); }
      if (!bb || map.getZoom() < MINZ) { data.forEach(f => data.remove(f)); return; }
      const s = bb.getSouthWest(), e = bb.getNorthEast(), b = [s.lng(), s.lat(), e.lng(), e.lat()], got = [];
      for (const c of await near(b)) {
        let D; try { D = await T.county(c.dir); } catch (x) { console.error('sales', x); continue; }
        if (!want || my !== seq) return;
        T.match(D, Object.assign({}, SHOW, { uses: new Set([0, 1, 3, 4, 5, 6, 7, 8]), box: b.map(v => Math.round(v * 1e5)) })).rows.forEach(i => got.push([D.C.day[i], D, i, c]));
      }
      if (!want || my !== seq) return;
      got.sort((x, y) => y[0] - x[0]); data.forEach(f => data.remove(f));
      got.slice(0, MAX).forEach(([d, D, i, c]) => data.add({ geometry: { lat: D.C.lat[i] / 1e5, lng: D.C.lng[i] / 1e5 }, properties: { t: 'County record: ' + usd(D.C.pr[i]) + ', ' + T.when(d, T.MONTHS.has(c.dir)) + ', ' + T.acres(D.C.ac[i]) + ' ac' } }));
      data.setMap(map);
    }
    async function at(lat, lng) {
      const rec = await window.SIGHT.H.parcels.geomAt(lat, lng), rs = (rec && rec.geom && rec.geom.rings || []).map(r => r.map(p => [p[1], p[0]])); if (!rs.length) return [];
      const la = rs[0].map(p => p[0]), ln = rs[0].map(p => p[1]), lo = a => a.reduce((m, v) => Math.min(m, v)), hi = a => a.reduce((m, v) => Math.max(m, v)), b = [lo(ln), lo(la), hi(ln), hi(la)], out = [];
      for (const c of await near(b)) {
        const D = await T.county(c.dir);
        T.match(D, Object.assign({}, SHOW, { d1: 0, odd: 'show', box: [Math.floor(b[0] * 1e5), Math.floor(b[1] * 1e5), Math.ceil(b[2] * 1e5), Math.ceil(b[3] * 1e5)] })).rows.forEach(i => { if (rs.filter(r => inside(r, D.C.lat[i] / 1e5, D.C.lng[i] / 1e5)).length % 2) out.push([c, D, i]); });
      }
      return out.slice(0, 6).map(x => ({ title: 'Recorded sale', html: T.card(x[0], x[1], x[2]) }));
    }
    return { show() { want = true; draw().catch(e => console.error('sales', e)); }, hide() { want = false; seq++; if (data) data.setMap(null); }, refresh() { if (want) draw().catch(e => console.error('sales', e)); }, identify(lat, lng) { return [{ local: () => at(lat, lng) }]; } };
  }
  // called by map/hub.js after the vault layers, so it can sit right under "Sale comps"
  window.SIGHT_SALES_LAYER = function (S) {
    sb = S.sb; if (document.documentElement.classList.contains('phone')) return;      // computers and tablets only
    const L = window.SIGHT_LAYERS, i = L.findIndex(l => l.id === 'vault-comps'), G = i >= 0 ? L[i].group : 'Brokers only', dot = '<div class="row"><i class="dot" style="background:' + T.COUNTY + '"></i>Recorded sale, 2016 on</div>';
    if (!window.SIGHT_GROUPS.includes(G)) window.SIGHT_GROUPS.unshift(G);
    L.splice(i + 1, 0, { id: 'county-sales', group: G, name: 'Recorded sales (county records, not the vault)', type: 'custom', swatch: 'dot:' + T.COUNTY, minZoom: MINZ,
      legend: '<h4>Recorded sales (county)</h4>' + dot + '<p>Homes and likely non-market sales left out. Zoom 13+. <a href="parcel-finder/#sold">Search and download</a></p>',
      note: 'Prices from 19 counties\' own public records, refreshed weekly. Blue dots are sales since 2016, without homes and without likely non-market sales. Click a parcel to see every recorded sale we have for it, flagged ones included. Hidden from clients.' });
    window.SIGHT_HANDLERS = Object.assign(window.SIGHT_HANDLERS || {}, { 'county-sales': layer() });
  };
})();
