// Shopping centers: one shaded shape per center, drawn from its exact county parcel outlines. Wake County to start.
// In review, so only the firm's admin sees it (Mike, 2026-12-30). The data is never in this repo: it sits in Supabase
// (team_files, key 'sas/shopping-centers') under the admin's private team, and the database decides who can read it.
// Brokers' read rule covers other rows by name, not this one. map/hub.js loads this file for admins only.
window.SIGHT_CENTERS = async function (S) {
  const KEY = 'sas/shopping-centers', ID = 'centers';
  const has = await S.sb.from('team_files').select('key').eq('key', KEY).limit(1);
  if (has.error || !has.data || !has.data.length) return;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => Math.round(n).toLocaleString('en-US');
  const GRAY = '#4B5563', AMBER = '#D97706', GOLD = '#FACC15', SHAPES = 13, NAMES = 14, DASHES = 15;
  const color = r => r.big.length ? AMBER : GRAY;
  const title = r => r.n || r.a;
  const plain = s => String(s || '').toLowerCase().replace(/[’']/g, '');   // so "lowes" finds "Lowe's"
  const M = () => window.SIGHT.map;

  let rows = null, info = null, loading = null;
  const load = () => loading || (loading = S.sb.from('team_files').select('body').eq('key', KEY).limit(1).then(r => {
    if (r.error || !r.data.length) throw new Error('centers');
    info = r.data[0].body; rows = info.rows;
    rows.forEach(x => {
      x.shapes = x.p.map(q => ({ rings: q[0].map(decode), main: !!q[1], owner: q[2], pin: q[3] }));
      x.find = [x.n, x.a, x.c, x.o, x.co].concat(x.an.split(', '), x.x, x.t).map(plain);
    });
    return rows;
  }).catch(e => { loading = null; throw e; }));
  // outlines are stored the way the map's own parcel files store them (encoded lat, lng at 1e-5 degrees)
  function decode(s) {
    const pts = []; let i = 0, la = 0, ln = 0;
    const next = () => { let sh = 0, v = 0, b; do { b = s.charCodeAt(i++) - 63; v |= (b & 31) << sh; sh += 5; } while (b >= 32); return v & 1 ? ~(v >> 1) : v >> 1; };
    while (i < s.length) { la += next(); ln += next(); pts.push({ lat: la / 1e5, lng: ln / 1e5 }); }
    return pts;
  }
  const crosses = (p, lat, lng) => { let r = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i].lat > lat) !== (p[j].lat > lat) && lng < (p[j].lng - p[i].lng) * (lat - p[i].lat) / (p[j].lat - p[i].lat) + p[i].lng) r = !r; return r; };
  const inside = (x, lat, lng) => x.shapes.some(q => q.rings.filter(p => crosses(p, lat, lng)).length % 2);

  // ---- filters
  const q = { text: '', min: 0, max: 0, town: '', closed: false, landlord: null };
  const passes = r => (!q.text || (w => r.find.some(f => w.every(x => f.includes(x))))(plain(q.text).split(/\s+/))) &&
    (!q.min || r.sf >= q.min) && (!q.max || r.sf <= q.max) && (!q.town || r.c === q.town) && (!q.closed || r.big.length) && (!q.landlord || r.lk === q.landlord);

  // ---- drawing
  let want = false, areas = null, dots = null, lines = [], names = [];
  const radius = r => 4 + Math.sqrt((r.sf || 0) / 1e6) * 11;             // 25,000 SF is a small dot, a million SF a large one
  function clear() {
    [areas, dots].forEach(d => d && d.forEach(f => d.remove(f)));
    lines.forEach(l => l.setMap(null)); names.forEach(m => m.setMap(null)); lines = []; names = [];
  }
  function draw() {
    if (!want || !rows) return;
    const map = M(), z = map.getZoom(), bb = map.getBounds();
    if (!areas) {
      areas = new google.maps.Data({ map: map }); areas.setStyle(f => f.getProperty('s'));
      dots = new google.maps.Data({ map: map }); dots.setStyle(f => f.getProperty('s'));
    }
    areas.setMap(map); dots.setMap(map); clear();
    if (!bb) return;
    const s = bb.getSouthWest(), n = bb.getNorthEast();
    rows.forEach(r => {
      const hit = passes(r);
      if (!hit && !q.landlord) return;                                    // looking at one landlord: the other centers stay, faded, for context
      if (r.b[0] > n.lat() || r.b[2] < s.lat() || r.b[1] > n.lng() || r.b[3] < s.lng()) return;
      const c = color(r), lit = hit && q.landlord, dim = hit ? 1 : 0.25;
      if (z < SHAPES) {
        dots.add({ geometry: { lat: r.at[0], lng: r.at[1] }, properties: { s: { clickable: false, zIndex: lit ? 30 : hit ? 20 : 10, title: title(r), icon: { path: google.maps.SymbolPath.CIRCLE, scale: radius(r), fillColor: c, fillOpacity: 0.8 * dim, strokeColor: lit ? GOLD : '#fff', strokeWeight: lit ? 3 : 1.3, strokeOpacity: dim } } } });
        return;
      }
      r.shapes.forEach(x => {
        const dashed = !x.main && z >= DASHES;
        areas.add({ geometry: new google.maps.Data.Polygon(x.rings), properties: { s: { clickable: false, zIndex: lit ? 6 : 5, fillColor: c, fillOpacity: (x.main ? 0.38 : 0.16) * dim, strokeColor: lit ? GOLD : c, strokeWeight: dashed ? 0 : lit ? 3.5 : 2, strokeOpacity: dashed ? 0 : (x.main ? 0.95 : 0.6) * dim } } });
        if (dashed) x.rings.forEach(p => lines.push(new google.maps.Polyline({ map: map, path: p.concat([p[0]]), clickable: false, strokeOpacity: 0, zIndex: 7, icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: dim, strokeColor: lit ? GOLD : c, scale: 2 }, offset: '0', repeat: '9px' }] })));
      });
      if (z >= NAMES && hit) names.push(new window.SIGHT.HtmlMarker({ lat: r.at[0], lng: r.at[1] }, 'mk-center', title(r), null, ''));
    });
  }

  // ---- the card
  const dl = list => '<dl>' + list.filter(x => x[1]).map(x => '<dt>' + esc(x[0]) + '</dt><dd>' + (x[2] ? x[1] : esc(x[1])) + '</dd>').join('') + '</dl>';
  const cleanMail = r => (r.co ? r.co + ', ' : '') + r.m;
  function card(r, at) {
    const here = at && r.shapes.find(x => x.rings.filter(p => crosses(p, at[0], at[1])).length % 2), kin = rows.filter(x => x.lk === r.lk).length;
    const sold = r.sold ? new Date(r.sold + '-15T12:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '';
    return '<p class="lead">' + esc(title(r)) + '</p><p class="sublead">' + esc((r.n ? r.a + (r.c ? ', ' : '') : '') + (r.c || '')) + '</p>' +
      '<p><span class="tag" style="background:' + color(r) + '">' + (r.big.length ? 'Possible vacancy' : 'Not reviewed') + '</span></p>' +
      (r.big.length ? '<p>Shows as closed: <b>' + esc(r.big.join(', ')) + '</b>. The space may have been re-leased since. Not confirmed.</p>' : '') +
      (r.note ? '<p><b>' + esc(r.note) + '</b></p>' : '') +
      dl([['Building', r.sf ? num(r.sf) + ' SF (county)' : ''], ['Land', r.ac ? r.ac + ' acres, ' + r.p.length + (r.p.length === 1 ? ' parcel' : ' parcels') : ''], ['Year built', r.yr], ['Likely anchors', r.an], ['Next door', r.aan],
        ['Main owner', r.o], ['Tax bills go to', cleanMail(r)], ['Last sale', sold + (r.pr ? (sold ? ', ' : '') + '$' + num(r.pr) : '')]]) +
      (here && !here.main ? '<p>You clicked an outparcel with a different owner: <b>' + esc(here.owner) + '</b></p>' : '') +
      (kin > 1 ? '<p><button type="button" class="ctr-btn" data-ctr-landlord="' + esc(r.lk) + '">Show all ' + kin + ' centers with this owner address</button></p><p class="fineprint">Matched on the tax mailing address, which can be a tax firm rather than the landlord.</p>' : '') +
      (r.t.length ? '<details class="ctr"><summary>Likely tenants (' + r.t.length + ')</summary>' + esc(r.t.join(', ')) + '</details>' : '<p>No businesses found here.</p>') +
      (r.clo.length ? '<details class="ctr"><summary>Old or closed names (' + r.clo.length + ')</summary>' + esc(r.clo.join(', ')) + '</details>' : '') +
      (r.x.length ? '<details class="ctr"><summary>Other owners in the center (' + r.x.length + ')</summary>' + esc(r.x.join('; ')) + '</details>' : '') +
      '<p class="fineprint">Tenants are from Overture Maps (December 2026) and have not been checked. SF can include decks, offices or apartments.' + (r.pr ? ' A sale price may cover several parcels.' : '') + '</p>';
  }

  // ---- filter box and list, under the layer's name
  const slot = () => { const i = document.querySelector('#tab-layers input[data-id="' + ID + '"]'); return i && i.closest('.layer').querySelector('.extra'); };
  function panel() {
    const el = slot(); if (!el || !rows) return;
    if (!el.firstChild) {
      const towns = [...new Set(rows.map(r => r.c).filter(Boolean))].sort();
      el.innerHTML = '<div class="ctr-box"><input type="search" id="ctr-q" aria-label="Tenant, center, street or owner" placeholder="Tenant, center, street or owner">' +
        '<div class="ctr-two"><input type="number" id="ctr-min" min="0" step="5000" aria-label="Smallest building SF" placeholder="Min SF"><input type="number" id="ctr-max" min="0" step="5000" aria-label="Largest building SF" placeholder="Max SF">' +
        '<select id="ctr-town" aria-label="Town"><option value="">All towns</option>' + towns.map(t => '<option>' + esc(t) + '</option>').join('') + '</select></div>' +
        '<label><input type="checkbox" id="ctr-closed"><span>Possible vacancies only</span></label><div id="ctr-owner"></div><div id="ctr-n" aria-live="polite"></div><div id="ctr-list"></div></div>';
      let t = null; const later = () => { clearTimeout(t); t = setTimeout(changed, 200); };
      const on = (id, ev, f) => el.querySelector('#' + id).addEventListener(ev, e => { f(e.target); later(); });
      on('ctr-q', 'input', x => { q.text = x.value.trim(); }); on('ctr-min', 'input', x => { q.min = +x.value || 0; }); on('ctr-max', 'input', x => { q.max = +x.value || 0; });
      on('ctr-town', 'change', x => { q.town = x.value; }); on('ctr-closed', 'change', x => { q.closed = x.checked; });
      el.querySelector('#ctr-list').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) go(rows[+b.dataset.i]); });
    }
    el.hidden = false; changed();
  }
  function changed() {
    const el = slot(); if (!el || !el.firstChild) return;
    const list = rows.map((r, i) => [r, i]).filter(x => passes(x[0])).sort((a, b) => (b[0].sf || 0) - (a[0].sf || 0));
    const first = q.landlord && rows.find(r => r.lk === q.landlord);
    el.querySelector('#ctr-owner').innerHTML = first ? '<p>Owner address: <b>' + esc(cleanMail(first)) + '</b> <button type="button" class="more" data-ctr-landlord="">Show all owners</button></p>' : '';
    el.querySelector('#ctr-n').textContent = list.length ? num(list.length) + (list.length === 1 ? ' center' : ' centers') + ', ' + num(list.reduce((s, x) => s + (x[0].sf || 0), 0)) + ' SF' : 'No centers match. Clear a filter to see more.';
    el.querySelector('#ctr-list').innerHTML = list.map(([r, i]) => '<button type="button" data-i="' + i + '"><i style="background:' + color(r) + '"></i><span>' + esc(title(r)) + '<small>' + esc([r.c, r.sf ? num(r.sf) + ' SF' : ''].filter(Boolean).join(', ')) + (r.big.length ? '. Closed: ' + esc(r.big.join(', ')) : '') + '</small></span></button>').join('');
    draw();
  }
  function fit(list) { const b = new google.maps.LatLngBounds(); list.forEach(r => { b.extend({ lat: r.b[0], lng: r.b[1] }); b.extend({ lat: r.b[2], lng: r.b[3] }); }); M().fitBounds(b, 60); }
  function go(r) { fit([r]); window.SIGHT.handleClick(new google.maps.LatLng(r.at[0], r.at[1])); }
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-ctr-landlord]'); if (!b || !rows) return;
    q.landlord = b.dataset.ctrLandlord || null;
    if (q.landlord) {                                                     // show every one of them, so drop the other filters
      Object.assign(q, { text: '', min: 0, max: 0, town: '', closed: false });
      ['ctr-q', 'ctr-min', 'ctr-max', 'ctr-town'].forEach(i => { const x = document.getElementById(i); if (x) x.value = ''; });
      const c = document.getElementById('ctr-closed'); if (c) c.checked = false;
      if (!want) window.SIGHT.setLayer(ID, true);
      window.SIGHT.showTab('layers'); fit(rows.filter(r => r.lk === q.landlord));
      const el = slot(); if (el) el.closest('.layer').scrollIntoView({ block: 'start' });
    }
    panel();
  });

  const dotRow = (c, t) => '<div class="row"><i style="background:' + c + '66;border:2px solid ' + c + '"></i>' + t + '</div>';
  const G = 'Shopping centers (only you)';
  window.SIGHT_GROUPS.unshift(G);
  window.SIGHT_LAYERS.unshift({
    id: ID, group: G, name: 'Shopping centers, Wake County', type: 'custom', swatch: AMBER,
    legend: '<h4>Shopping centers</h4>' + dotRow(AMBER, 'Possible vacancy: a big store shows as closed') + dotRow(GRAY, 'Not reviewed') +
      '<div class="row"><i style="background:' + GRAY + '29;border:2px dashed ' + GRAY + '"></i>Outparcel with a different owner</div><p>Dots are sized by building SF. Zoom 13+ for parcel shapes.</p>',
    note: '184 Wake County centers, drawn on their exact county parcel lines. Owners, SF and sales are county records; tenants are from Overture Maps and have not been checked. Orange means a big store that once leased there shows as closed, not that the space is empty today. Only your login can see this layer.'
  });
  window.SIGHT_HANDLERS = Object.assign(window.SIGHT_HANDLERS || {}, {
    [ID]: {
      show() { want = true; load().then(() => { if (want) panel(); }).catch(e => { console.error('centers', e); const el = slot(); if (el && want) el.innerHTML = '<div class="meta">The centers could not be loaded. Turn the layer off and on to try again.</div>'; setTimeout(() => { if (el && !rows) el.innerHTML = ''; }, 8000); }); },
      hide() { want = false; clear(); const el = slot(); if (el) el.hidden = true; },
      refresh: draw,
      identify(lat, lng) {
        if (!rows) return null;
        const vis = rows.filter(r => q.landlord || passes(r));
        let hit = vis.filter(r => inside(r, lat, lng));
        if (!hit.length && M().getZoom() < SHAPES) {                      // zoomed out: a click on a dot counts
          const px = 156543 * Math.cos(lat * Math.PI / 180) / Math.pow(2, M().getZoom());
          hit = vis.map(r => [Math.hypot((r.at[0] - lat) * 111000, (r.at[1] - lng) * 90200) / px - radius(r), r]).filter(x => x[0] < 3).sort((a, b) => a[0] - b[0]).slice(0, 1).map(x => x[1]);
        }
        return hit.length ? [{ local: () => Promise.resolve(hit.map(r => ({ title: 'Shopping center', html: card(r, [lat, lng]) }))) }] : null;
      }
    }
  });
};
