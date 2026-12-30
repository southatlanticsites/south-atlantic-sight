/* Sold tab: past sales from the counties' records and the SAS Vault, on the map, in a list and as an Excel file. Admins and brokers only, not on phones.
   Matching and wording live in map/sales.js, the Excel writer and the parcel lookup in finder.js. Vault comps are read from the database with the person's own sign-in. */
(function () {
  'use strict';
  const F = window.FINDER; if (!F || !window.SIGHT_LAYERS) return;
  const $ = s => document.querySelector(s), esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => Math.round(n).toLocaleString('en-US'), usd = n => '$' + num(n), DOTS = 2000, PAGE = 25, EXPORT_MAX = 2000, NC_VAULT = 'other';
  const S = window.SOLD = { hits: [], shown: 0, run: 0, det: new Map() }; let T, X;

  // ---------------------------------------------------------------- form
  const fld = (id, label, attrs) => '<label class="pf-f">' + label + '<input id="' + id + '" ' + (attrs || '') + '></label>', nm = 'inputmode="decimal" placeholder="Any"';
  function form() {
    const all = F.idx.counties.map(c => ({ dir: c.dir, county: c.county, s: X.counties.find(x => x.dir === c.dir) })), R = F.regions;
    S.all = all;
    $('#tab-sold').innerHTML = '<form id="sf" autocomplete="off"><div class="pf-h">Where</div><div class="chips" id="sf-reg">' + Object.keys(R).map(r => '<button type="button" data-r="' + r + '" aria-pressed="false">' + r + '</button>').join('') + '</div>' +
      '<details class="pf-d"><summary id="sf-cosum"></summary><div class="pf-co">' + all.map(c => '<label title="' + esc(c.s ? 'Prices mostly from ' + c.s.since + ' on' : 'The county publishes no prices we can load') + '"><input type="checkbox" name="co" value="' + c.dir + '"' + (c.county === 'Wake' ? ' checked' : '') + '><span>' + esc(c.county) + (c.s ? '' : '<br><small>vault only</small>') + '</span></label>').join('') +
      '<label><input type="checkbox" name="co" value="' + NC_VAULT + '"><span>Anywhere else<br><small>vault only</small></span></label></div></details>' +
      '<label class="pf-c"><input type="checkbox" id="sf-view">Only the area on screen</label>' +
      '<div class="pf-h">Sale</div><div class="pf-2">' + fld('sf-d1', 'Sold from', 'type="date" value="2016-01-01"') + fld('sf-d2', 'to', 'type="date"') + '</div><div class="pf-2">' + fld('sf-p1', 'Price from ($)', nm) + fld('sf-p2', 'to', nm) + '</div>' +
      '<div class="pf-h">Property</div><div class="pf-2">' + fld('sf-a1', 'Acres from', nm) + fld('sf-a2', 'to', nm) + '</div>' +
      '<label class="pf-f">When it sold<select id="sf-st"><option value="0">Land or with a building</option><option value="1">Land only</option><option value="2">With a building</option></select></label>' +
      '<details class="pf-d"><summary id="sf-usesum"></summary><div class="pf-co">' + X.uses.map((u, i) => '<label><input type="checkbox" name="use" value="' + i + '"' + (i === 2 ? '' : ' checked') + '>' + esc(u) + '</label>').join('') + '</div></details>' +
      '<div class="pf-h">Sources</div><label class="pf-c"><input type="checkbox" id="sf-vault" checked><span><i class="sf-dot" style="background:' + T.VAULT + '"></i>SAS Vault closed sales</span></label><label class="pf-c"><input type="checkbox" id="sf-ask"><span><i class="sf-dot" style="background:' + T.ASKING + '"></i>SAS Vault asking or reported prices</span></label>' +
      '<label class="pf-c"><input type="checkbox" id="sf-co" checked><span><i class="sf-dot" style="background:' + T.COUNTY + '"></i>County records</span></label>' +
      '<label class="pf-f">Likely non-market sales<select id="sf-odd"><option value="out">Leave out</option><option value="show">Show, flagged</option></select></label>' +
      '<div class="pf-go"><button type="submit" class="gold">Find sales</button><button type="button" class="linkish" id="sf-clear">Clear results</button></div></form><div id="sf-out" aria-live="polite"></div>';
    const boxes = n => Array.from(document.querySelectorAll('#sf input[name=' + n + ']'));
    const sums = () => {
      const on = boxes('co').filter(b => b.checked).map(b => b.value === NC_VAULT ? 'Anywhere else' : all.find(c => c.dir === b.value).county), us = boxes('use').filter(b => b.checked).map(b => X.uses[+b.value]);
      $('#sf-cosum').textContent = on.length ? on.length > 3 ? on.length + ' counties' : on.join(', ') : 'Choose counties';
      $('#sf-usesum').textContent = 'Use today: ' + (us.length === X.uses.length ? 'any' : us.length === X.uses.length - 1 && !us.includes('Homes') ? 'all but homes' : us.length > 2 ? us.length + ' picked' : us.join(', ') || 'none picked');
      document.querySelectorAll('#sf-reg button').forEach(b => b.setAttribute('aria-pressed', R[b.dataset.r].every(n => on.includes(n))));
    };
    $('#sf-reg').addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return; const want = b.getAttribute('aria-pressed') !== 'true';
      boxes('co').forEach(x => { const c = all.find(y => y.dir === x.value); if (c && R[b.dataset.r].includes(c.county)) x.checked = want; }); sums();
    });
    $('#sf').addEventListener('change', sums); $('#sf').addEventListener('submit', e => { e.preventDefault(); search(); }); $('#sf-clear').addEventListener('click', clear); $('#sf-out').addEventListener('click', onOut);
    $('#sf-out').addEventListener('change', e => { if (e.target.id === 'sf-sort') { sort(e.target.value); paint(); dots(); } });
    sums();
  }
  function read() {
    const n = (id, d) => { const s = $(id).value.replace(/[$,\s]/g, ''); if (!s) return d; const v = +s; if (!isFinite(v) || v < 0) throw new Error('"' + $(id).value + '" is not a number.'); return v; };
    const pick = k => Array.from(document.querySelectorAll('#sf input[name=' + k + ']:checked')).map(b => b.value), us = pick('use').map(Number);
    const q = { ac1: n('#sf-a1', 0), ac2: n('#sf-a2', Infinity), p1: n('#sf-p1', 0), p2: n('#sf-p2', Infinity), d1: $('#sf-d1').value ? T.toDay($('#sf-d1').value) : 0, d2: $('#sf-d2').value ? T.toDay($('#sf-d2').value) : 65535, st: +$('#sf-st').value,
      uses: us.length === X.uses.length ? null : new Set(us), odd: $('#sf-odd').value, box: null, vault: $('#sf-vault').checked, ask: $('#sf-ask').checked, county: $('#sf-co').checked, view: $('#sf-view').checked };
    if (q.ac1 > q.ac2) throw new Error('The smallest acreage is larger than the largest.');
    if (q.p1 > q.p2) throw new Error('The lowest price is higher than the highest.');
    if (q.d1 > q.d2) throw new Error('The first sale date is after the last one.');
    if (!us.length) throw new Error('Pick at least one use.');
    if (!q.vault && !q.ask && !q.county) throw new Error('Pick at least one source.');
    let list = S.all.filter(c => pick('co').includes(c.dir)); q.other = pick('co').includes(NC_VAULT);
    if (q.view) {
      const b = window.SIGHT.map.getBounds(), s = b.getSouthWest(), e = b.getNorthEast(), w = [s.lng(), s.lat(), e.lng(), e.lat()]; q.box = w.map(v => Math.round(v * 1e5));
      list = S.all.filter(c => { const x = F.idx.counties.find(y => y.dir === c.dir).bounds; return x[0] < w[2] && x[2] > w[0] && x[1] < w[3] && x[3] > w[1]; });
    } else if (!list.length && !q.other) throw new Error('Choose at least one county.');
    return { q: q, list: list };
  }

  // which county a vault pin is in: Census outlines, loaded once
  let outline = null;
  const countyOf = async v => {
    if (v.co) return v.co;
    const g = await (outline || (outline = fetch('data/areas-county.geojson').then(r => r.json()).catch(e => { outline = null; throw e; })));
    const f = g.features.find(f => (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).some(p => T.inside(p[0].map(c => [c[1], c[0]]), v.lat, v.lng)));
    return (v.co = f ? String(Object.values(f.properties).find(x => typeof x === 'string' && /[A-Za-z]{3}/.test(x)) || '').replace(/ County.*$/, '') : 'Not known');
  };

  // ---------------------------------------------------------------- search
  async function search() {
    let r; const out = $('#sf-out'), run = ++S.run;
    try { r = read(); } catch (e) { out.innerHTML = '<p class="pf-warn">' + esc(e.message) + '</p>'; return; }
    const q = r.q, withPrices = r.list.filter(c => c.s); out.innerHTML = '<p class="loading">Searching…</p>';
    const hits = [], failed = []; let odd = 0, blank = 0, noAc = 0, home = 0;
    if (q.county) for (const c of withPrices) {
      let D; try { D = await T.county(c.dir); } catch (e) { failed.push(c.county + ' county records'); continue; }
      if (run !== S.run) return;
      const m = T.match(D, q); odd += m.odd; blank += m.blank; home += m.home;
      m.rows.forEach(i => hits.push({ src: 'c', c: c.s, D: D, i: i, key: c.dir + '/' + i, lat: D.C.lat[i] / 1e5, lng: D.C.lng[i] / 1e5, ac: D.C.ac[i], price: D.C.pr[i], day: D.C.day[i], n: D.C.n[i] }));
    }
    if (q.vault || q.ask) try {
      const names = new Set(r.list.map(c => c.county)), hosted = new Set(S.all.map(c => c.county));
      for (const v of await T.vault()) {
        if (v.closed ? !q.vault : !q.ask) continue;
        if (q.box ? v.lng * 1e5 < q.box[0] || v.lng * 1e5 > q.box[2] || v.lat * 1e5 < q.box[1] || v.lat * 1e5 > q.box[3] : false) continue;
        const co = await countyOf(v); if (!q.box && !names.has(co) && !(q.other && !hosted.has(co))) continue;
        if (v.day < q.d1 || v.day > q.d2 || (q.uses && !q.uses.has(v.use)) ) continue;
        if (q.st && v.st !== q.st) { if (!v.st) blank++; continue; }
        if ((q.p1 > 0 || q.p2 < Infinity) && (v.price < q.p1 || v.price > q.p2 || !v.price)) continue;
        if (q.ac1 > 0 || q.ac2 < Infinity) { if (!v.ac) { noAc++; continue; } if (v.ac < q.ac1 || v.ac > q.ac2) continue; }
        hits.push({ src: v.closed ? 'v' : 'a', v: v, co: co, key: 'v/' + v.x.note, lat: v.lat, lng: v.lng, ac: v.ac, price: v.price, day: v.day, n: 1 });
      }
    } catch (e) { console.error('vault', e); failed.push('SAS Vault comps'); }
    if (run !== S.run) return;
    S.q = q; S.list = r.list; S.odd = odd; S.blank = blank; S.home = home; S.noAc = noAc; S.failed = failed; S.shown = PAGE; S.hits = await pair(hits, q, r.list); if (run !== S.run) return;
    S.used = withPrices; S.bare = r.list.filter(c => !c.s); sort('d'); paint(); dots(true); out.scrollIntoView({ block: 'start' });
  }
  // The same sale can be in the vault and in the county's records: keep the vault one and say what the county shows. Looks at every county sale, not only those that matched.
  async function pair(hits) {
    const drop = new Set();
    for (const h of hits.filter(h => h.src === 'v')) {
      const c = X.counties.find(c => c.county === h.co); h.cr = null; if (!c || !h.v.day) continue;
      let D; try { D = await T.county(c.dir); } catch (e) { continue; }
      const C = D.C, x = h.lng * 1e5, y = h.lat * 1e5, near = h.v.datePart === 3 ? 100 : 380; let best = null;
      for (let i = 0; i < D.H.n && C.day[i] >= h.day - near; i++) {
        if (C.day[i] > h.day + near || Math.abs(C.lng[i] - x) > 3000 || Math.abs(C.lat[i] - y) > 3000) continue;
        if (!h.v.shapes.some(p => T.inside(p, C.lat[i] / 1e5, C.lng[i] / 1e5)) && Math.hypot(C.lng[i] - x, C.lat[i] - y) > 12 &&
          !(C.n[i] > 1 && h.price && Math.abs(C.day[i] - h.day) <= 5 && Math.abs(C.pr[i] - h.price) <= h.price * 0.02 && Math.hypot(C.lng[i] - x, C.lat[i] - y) < 1000)) continue;     // the dot of a joined sale is on its largest parcel
        const gap = Math.abs(C.day[i] - h.day); if (!best || gap < best.gap) best = { i: i, gap: gap };
      }
      if (best) { h.cr = { c: c, D: D, i: best.i, price: C.pr[best.i], day: C.day[best.i], n: C.n[best.i], tot: C.tot[best.i] }; if (!h.ac) { h.ac = C.ac[best.i]; h.acCo = true; } drop.add(c.dir + '/' + best.i); }
    }
    return hits.filter(h => h.src !== 'c' || !drop.has(h.key));
  }
  const perAc = h => h.price && h.ac >= 0.05 ? h.price / h.ac : 0;
  function sort(by) {
    S.sortBy = by; const k = { d: h => -h.day, p: h => -h.price, l: h => h.price || Infinity, x: h => -perAc(h), y: h => perAc(h) || Infinity, a: h => -h.ac, s: h => h.ac || Infinity }[by];
    S.hits.forEach(h => { h.k = k(h); }); S.hits.sort((a, b) => a.k - b.k || (a.key < b.key ? -1 : 1));
  }
  const SRC = { c: ['County record', () => T.COUNTY], v: ['SAS Vault', () => T.VAULT], a: ['SAS Vault, asking or reported', () => T.ASKING] };
  const agree = h => { const r = h.cr; if (!r) return ''; const eq = p => h.price && Math.abs(p - h.price) <= Math.max(1000, h.price * 0.02), same = eq(r.price), whole = !same && r.tot && eq(r.tot); return (same ? 'County record agrees' : whole ? 'County record agrees: ' + usd(r.tot) + ' for the whole deed, ' + usd(r.price) + ' of it here' : 'County record shows ' + usd(r.price) + (r.n > 1 ? ' for ' + r.n + ' parcels' : '')) + ', ' + T.when(r.day, T.MONTHS.has(r.c.dir)); };
  const whenOf = h => !h.day ? 'date not given' : h.v ? h.v.datePart === 3 ? T.when(h.day) : h.v.datePart === 2 ? T.when(h.day, true) : T.iso(h.day).slice(0, 4) : T.when(h.day, T.MONTHS.has(h.c.dir));
  const bad = h => h.v ? h.v.x.warn ? [h.v.x.warn] : [] : T.flags(h.D.C.fl[h.i], h.n);
  function paint() {
    const n = S.hits.length, cnt = k => S.hits.filter(h => h.src === k).length, notes = [];
    if (S.failed.length) notes.push('Did not load: ' + S.failed.join(', ') + '. Search again.');
    if (n) notes.push([[cnt('v'), 'SAS Vault closed'], [cnt('a'), 'SAS Vault asking or reported'], [cnt('c'), 'county records']].filter(x => x[0]).map(x => num(x[0]) + ' ' + x[1]).join(', ') + '.');
    if (S.odd) notes.push(num(S.odd) + ' more left out as likely non-market sales. Choose "Show, flagged" to see them.');
    if (S.blank) notes.push(num(S.blank) + ' more could fit, but the record does not say whether there was a building.');
    if (S.home) notes.push(num(S.home) + ' more look like homes, though the county does not say so. Tick Homes under "Use today" to see them.');
    if (S.noAc) notes.push(num(S.noAc) + (S.noAc === 1 ? ' vault comp has' : ' vault comps have') + ' no acreage, so the acres filter left them out.');
    if (S.bare.length) notes.push(S.bare.map(c => c.county).join(', ') + ': no county prices to load, vault only.');
    if (S.q.county) S.used.filter(c => c.s.note || T.iso(S.q.d1).slice(0, 4) < c.s.since).forEach(c => notes.push(c.county + ': ' + (T.iso(S.q.d1).slice(0, 4) < c.s.since ? 'few sales before ' + c.s.since + '. ' : '') + c.s.note));
    if (n > DOTS) notes.push('The map shows the first ' + num(DOTS) + ' in this order.');
    $('#sf-out').innerHTML = '<div class="pf-bar"><strong>' + num(n) + (n === 1 ? ' sale' : ' sales') + '</strong>' + (n ? '<label>Sort <select id="sf-sort">' + [['d', 'Newest'], ['p', 'Highest price'], ['l', 'Lowest price'], ['x', 'Highest per acre'], ['y', 'Lowest per acre'], ['a', 'Largest'], ['s', 'Smallest']].map(o => '<option value="' + o[0] + '"' + (o[0] === S.sortBy ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></label>' : '') + '</div>' +
      (n > 3 ? median() : '') + notes.map(t => '<p class="fineprint">' + esc(t) + '</p>').join('') + (n ? '<div class="pf-act"><button type="button" class="gold" data-do="xlsx">Download spreadsheet</button></div><p class="fineprint" id="sf-msg"></p><ol id="sf-list">' + S.hits.slice(0, S.shown).map(item).join('') + '</ol>' +
        (n > S.shown ? '<button type="button" class="linkish" data-do="more">Show ' + Math.min(PAGE, n - S.shown) + ' more</button>' : '') : '<p class="empty">No sales match. Try more counties, a wider acreage range or an earlier date.</p>') +
      '<p class="fineprint">Acres and use are today\'s, not the sale date\'s. Most counties publish only a parcel\'s latest sale. Check the deed before relying on a price.</p>';
    S.hits.slice(0, S.shown).filter(h => !h.v).forEach(fill);
  }
  function median() {
    const v = S.hits.filter(h => h.src !== 'a').map(perAc).filter(Boolean).sort((a, b) => a - b), m = v.length >> 1; if (v.length < 4) return '';
    return '<p class="sf-med">Middle price per acre: <b>' + usd(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2) + '</b>, closed sales listed here</p>';
  }
  function item(h) {
    const s = SRC[h.src], d = S.det.get(h.key), pa = perAc(h), title = h.v ? h.v.x.name || h.v.x.title || 'Vault comp' : d ? d.title : 'Loading…', sub = h.v ? [h.v.x.city, h.co === 'Not known' ? '' : h.co + ' County'].filter(Boolean).join(', ') : d ? d.sub : h.c.county + ' County';
    const f = h.v ? [h.v.x.type, h.v.x.buyer ? 'buyer ' + h.v.x.buyer : ''].filter(Boolean) : [h.D.C.st[h.i] ? T.ST[h.D.C.st[h.i]] + ' when it sold' : '', h.D.C.use[h.i] ? X.uses[h.D.C.use[h.i]].toLowerCase() + ' today' : '', h.D.C.fl[h.i] & T.B.STAMPS ? 'price from deed tax stamps' : ''].filter(Boolean), w = bad(h);
    return '<li><button type="button" class="pf-i" data-k="' + esc(h.key) + '"><span class="sf-src"><i class="sf-dot" style="background:' + s[1]() + '"></i>' + s[0] + '</span><b>' + (h.price ? usd(h.price) : 'No price in the note') + ', ' + esc(whenOf(h)) + '</b><span class="pf-r">' + (h.ac ? T.acres(h.ac) + ' ac' + (h.acCo ? ' (county)' : h.v && h.v.acMeasured ? ' (measured)' : '') : 'acres not known') + (pa ? ', ' + usd(pa) + ' an acre' : '') + '</span>' +
      '<span data-so="' + esc(h.key) + '">' + esc(title) + '</span><span data-sa="' + esc(h.key) + '">' + esc(sub) + '</span>' + (f.length ? '<span>' + esc(f.join(' · ')) + '</span>' : '') + (h.cr ? '<span class="pf-k">' + esc(agree(h)) + '</span>' : '') + (w.length ? '<span class="sf-flag">' + esc(w.join('; ')) + '</span>' : '') + '</button></li>';
  }
  // address, owner and parcel ID come from the hosted parcel copy
  async function detail(h) {
    if (S.det.has(h.key)) return S.det.get(h.key);
    const C = h.D.C, rows = await F.cell(h.c.dir, h.D.H.cells[C.cell[h.i]]), r = F.row(rows, C.row[h.i], C.hash[h.i], null);
    const d = r ? { r: r, title: r[2] || 'No street address', sub: 'Owner now: ' + (r[1] || 'not listed') + ', ' + [r[3], h.c.county + ' County'].filter(Boolean).join(', ') } : { r: null, title: 'Address not found in the parcel copy', sub: h.c.county + ' County. Click to see the parcel.' };
    S.det.set(h.key, d); return d;
  }
  async function fill(h) {
    let d; try { d = await detail(h); } catch (e) { d = { title: 'Address did not load', sub: h.c.county + ' County' }; }
    const a = document.querySelector('[data-so="' + h.key + '"]'), b = document.querySelector('[data-sa="' + h.key + '"]'); if (a) a.textContent = d.title; if (b) b.textContent = d.sub;
  }

  // ---------------------------------------------------------------- map
  let layer = null;
  function dots(fit) {
    const g = google.maps, map = window.SIGHT.map;
    if (!layer) {
      layer = new g.Data({ map: map });
      layer.setStyle(f => { const s = f.getProperty('s'); return { title: f.getProperty('t'), zIndex: s === 'c' ? 50 : 60, icon: { path: s === 'c' ? g.SymbolPath.CIRCLE : 'M -1 -1 L 1 -1 1 1 -1 1 Z', scale: s === 'c' ? 5.5 : 6.5, fillColor: SRC[s][1](), fillOpacity: 1, strokeColor: '#fff', strokeWeight: 1.6 } }; });
      layer.addListener('click', e => open(e.feature.getProperty('k')));
    }
    layer.forEach(f => layer.remove(f)); const b = new g.LatLngBounds();
    S.hits.slice(0, DOTS).forEach(h => { const p = { lat: h.lat, lng: h.lng }; b.extend(p); layer.add({ geometry: new g.Data.Point(p), properties: { k: h.key, s: h.src, t: SRC[h.src][0] + ': ' + (h.price ? usd(h.price) : 'no price') + ', ' + whenOf(h) } }); });
    if (fit && S.hits.length && !S.q.box) map.fitBounds(b, 60);
  }
  function vaultCard(h) {
    const x = h.v.x, row = (k, v) => v ? '<dt>' + k + '</dt><dd>' + esc(v) + '</dd>' : '', pa = perAc(h);
    return { title: 'Vault: sale comp', html: '<p><span class="tag" style="background:' + SRC[h.src][1]() + '">' + SRC[h.src][0] + '</span></p><p class="lead">' + (h.price ? usd(h.price) : 'No price in the note') + '</p><p class="sublead">' + esc(whenOf(h)) + '</p><dl>' + row('Property', x.name) + row('Acres', h.ac ? T.acres(h.ac) + (h.acCo ? ' (county record)' : h.v.acMeasured ? ' (measured from the parcel)' : '') : '') + row('Works out to', pa ? usd(pa) + ' an acre' : '') +
      row('Type', x.type) + row('Square feet', x.sf ? num(x.sf) : '') + row('Buyer', x.buyer) + row('Seller', x.seller) + row('County record', agree(h)) + '</dl>' + (x.warn ? '<p><b>' + esc(x.warn) + '</b></p>' : '') + '<p class="fineprint"><a href="https://drive.google.com/file/d/' + encodeURIComponent(x.note) + '/view" target="_blank" rel="noopener">Open the vault note</a></p>' };
  }
  function open(key) {
    const h = S.hits.find(x => x.key === key); if (!h) return; const G = window.SIGHT, cards = [];
    if (h.v) cards.push(vaultCard(h)); const c = h.v ? h.cr : h; if (c) cards.push({ title: 'Recorded sale', html: T.card(c.c, c.D, c.i) });
    if (!G.on.has('parcels')) G.setLayer('parcels', true);
    G.map.moveCamera({ center: { lat: h.lat, lng: h.lng }, zoom: h.ac > 60 ? 15 : h.ac > 12 ? 16 : h.ac > 3 ? 17 : 18 });
    G.handleClick(new google.maps.LatLng(h.lat, h.lng), G.on.has('county-sales') ? cards.slice(0, h.v ? 1 : 0) : cards);
  }
  function clear() { S.run++; S.hits = []; if (layer) layer.forEach(f => layer.remove(f)); $('#sf-out').innerHTML = ''; }

  // ---------------------------------------------------------------- Excel file
  S.sheet = hits => {
    const cols = [['Source', 24], ['Price', 14, 3], ['Sale date', 12], ['Acres', 10, 4], ['Price per acre', 14, 3], ['Acres from', 18], ['Parcels in the sale', 10, 2], ['Property', 32], ['City', 16], ['County', 13], ['Parcel ID', 18], ['When it sold', 15], ['Use or type', 22], ['Square feet', 11, 2], ['Price per sq ft', 11, 3], ['Buyer (vault)', 28], ['Seller (vault)', 28], ['Owner now', 34], ['Check before using', 44], ['Notes', 40], ['County record check', 40], ['Whole deed price', 14, 3], ['Total tax value now', 14, 3], ['Deed book', 10], ['Deed page', 10], ['Latitude', 10], ['Longitude', 10], ['Map', 9], ['Vault note', 10]];
    const rows = hits.map(h => {
      const c = h.v ? h.cr : h, C = c && c.D.C, i = c && c.i, d = h.v ? null : S.det.get(h.key), r = (d && d.r) || [], x = h.v ? h.v.x : {}, pa = perAc(h), date = !h.day ? '' : h.v ? T.iso(h.day).slice(0, [0, 4, 7, 10][h.v.datePart]) : T.iso(h.day).slice(0, T.MONTHS.has(h.c.dir) ? 7 : 10);
      return [SRC[h.src][0] + (h.cr ? ' (also in county records)' : ''), h.price || null, date, h.ac ? Math.round(h.ac * 100) / 100 : null, pa ? Math.round(pa) : null, h.v ? h.acCo ? 'County record' : h.v.acMeasured && h.ac ? 'Measured from map' : h.ac ? 'Vault note' : '' : C.fl[i] & T.B.MEASURED ? 'Measured from map' : 'County record', c ? C.n[i] : null, h.v ? x.name : r[2] || (d ? '' : 'Did not load'), h.v ? x.city : r[3], h.v ? h.co : h.c.county, r[0],
        h.v ? h.v.st ? T.ST[h.v.st] : '' : T.ST[C.st[i]], h.v ? x.type : X.uses[C.use[i]], x.sf || null, x.sf && h.price && h.src === 'v' ? Math.round(h.price / x.sf) : null, x.buyer, x.seller, r[1], bad(h).join('; '), h.v ? '' : T.notes(C.fl[i]).join('; '), h.v ? h.cr ? agree(h) : h.src === 'v' ? 'No county sale found near that date' : '' : '', c && C.tot[i] ? C.tot[i] : null, h.v ? null : C.val[i] || null, c && C.bk[i] ? String(C.bk[i]) : '', c && C.bk[i] ? String(C.pg[i]) : '',
        h.lat, h.lng, { text: 'Open', href: location.origin + '/#c=' + h.lat.toFixed(5) + ',' + h.lng.toFixed(5) + '&z=18&b=hybrid&l=parcels' }, h.v ? { text: 'Open', href: 'https://drive.google.com/file/d/' + encodeURIComponent(x.note) + '/view' } : ''];
    });
    return { name: 'Sales', filter: true, rows: [cols.map(c => c[0])].concat(rows), widths: cols.map(c => c[1]), styles: cols.map(c => c[2] || 0) };
  };
  S.about = shown => {
    const q = S.q, any = 'Any', span = (a, b, f) => a <= 0 && b === Infinity ? any : b === Infinity ? 'At least ' + f(a) : a <= 0 ? 'Up to ' + f(b) : f(a) + ' to ' + f(b);
    const r = [['South Atlantic Sight sold comps', 'Internal to South Atlantic Sites. Do not send vault comps outside the firm without checking them.'], ['Made on', new Date().toLocaleDateString('en-US', { dateStyle: 'long' })], ['Sales found', num(S.hits.length) + (shown < S.hits.length ? ' (the first ' + num(shown) + ' are in this file)' : '')], ['', ''],
      ['Where', q.box ? 'The area on screen' : S.list.map(c => c.county).concat(q.other ? ['anywhere else in the vault'] : []).join(', ')], ['Sold', (q.d1 ? 'From ' + T.when(q.d1) : 'Any date') + (q.d2 < 65535 ? ' to ' + T.when(q.d2) : '')], ['Price', span(q.p1, q.p2, usd)], ['Acres', span(q.ac1, q.ac2, String)], ['When it sold', q.st ? T.ST[q.st] : any],
      ['Use today', q.uses ? [...q.uses].map(u => X.uses[u]).join(', ') : any], ['Sources', [q.vault && 'SAS Vault closed sales', q.ask && 'SAS Vault asking or reported prices', q.county && 'County records'].filter(Boolean).join(', ')], ['Likely non-market sales', q.odd === 'out' ? 'Left out: ' + num(S.odd) + ' county records' : 'Included and flagged'], ['', ''],
      ['County records', 'Sale prices the counties publish in their own tax and GIS records. ' + S.used.map(c => c.county + ' (read ' + c.s.read + ', mostly ' + c.s.since + ' on' + (c.s.note ? '; ' + c.s.note.replace(/\.$/, '') : '') + ')').join('; ')], ['SAS Vault', 'Comps entered by the firm. Not checked against the deed unless the county record check says it agrees.'],
      ['Several parcels', 'When one deed covers several parcels, they are joined into one row with the total acres and price. Parcels sold again since then may be missing. "Whole deed price" shows the full amount when the deed covered more than the row does. Some counties do not make clear whether a price is for all the parcels or each one; those rows say so.'], ['Acres and use', 'Today\'s, not the sale date\'s. A tract that was split after it sold can show a price that is too high per acre.'], ['Check before using', 'Reasons a sale may not be a market sale: the county\'s own review code where it has one, a government, church or HOA owner, the deed type, or a price far from the tax value. Family sales can only be spotted where the county codes them or names the seller.'],
      ['Accuracy', 'For screening only. Verify the price, date and acreage with the deed.']];
    return { name: 'Search and sources', rows: r, widths: [32, 110], styles: [6, 6] };
  };
  const msg = t => { const m = $('#sf-msg'); if (m) m.textContent = t; };
  async function save(btn) {
    const run = S.run, list = S.hits.slice(0, EXPORT_MAX), todo = list.filter(h => !h.v); let done = 0, lost = 0, i = 0; btn.disabled = true;
    await Promise.all(Array.from({ length: 8 }, async () => { while (i < todo.length && run === S.run) { const h = todo[i++]; try { await detail(h); } catch (e) { lost++; } if (++done % 25 === 0) msg('Getting addresses: ' + num(done) + ' of ' + num(todo.length) + '…'); } }));
    if (run !== S.run) return;
    const a = document.createElement('a'); a.href = URL.createObjectURL(F.xlsx([S.sheet(list), S.about(list.length)])); a.download = 'Sold comps ' + new Date().toLocaleDateString('en-CA') + '.xlsx'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    btn.disabled = false; msg('Saved ' + num(list.length) + ' sales.' + (S.hits.length > EXPORT_MAX ? ' That is the most in one file; narrow the search for the rest.' : '') + (lost ? ' ' + lost + ' addresses did not load; download again to retry.' : ''));
  }
  function onOut(e) {
    const b = e.target.closest('button'); if (!b) return; if (b.dataset.k) { open(b.dataset.k); return; }
    if (b.dataset.do === 'more') { S.shown += PAGE; paint(); } else if (b.dataset.do === 'xlsx') save(b);
  }

  // ---------------------------------------------------------------- start when the tab is first opened
  document.addEventListener('sight:ready', () => {
    const tab = $('#tabs [data-tab=sold]'); if (!tab || document.documentElement.classList.contains('phone')) return; let begun = false;
    const begin = async () => {
      if (begun) return; begun = true;
      try {
        T = window.SALES; if (!T) throw new Error('sales code not loaded');
        const [x, f] = await Promise.all([T.index(), F.idx || fetch('data/finder/index.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })]); X = x; T.uses = x.uses; F.idx = F.idx || f; form();
      } catch (e) { begun = false; console.error('sold', e); $('#tab-sold').innerHTML = '<p class="empty">The sales did not load. Open this tab again in a moment.</p>'; }
    };
    tab.addEventListener('click', begin); if (F.first === 'sold') begin();
  });
})();
