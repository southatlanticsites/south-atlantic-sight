// Broker-only layers built from public data. Listed for South Atlantic Sites admins and active brokers, not clients (Mike, 2026-12-30).
// Called by map/hub.js after sign-in and before the map loads.
window.SIGHT_BROKER_LAYERS = function (S) {
  if (!(S.me.is_admin || (S.me.is_broker && !S.me.broker_suspended))) return;
  const V = { 100: ['#06B6D4', 2], 115: ['#16A34A', 2], 138: ['#F59E0B', 2.5], 161: ['#F59E0B', 2.5], 230: ['#2563EB', 3.5], 232: ['#2563EB', 3.5], 500: ['#9333EA', 5] };
  const styles = {};
  Object.keys(V).forEach(k => { styles[k] = { stroke: V[k][0], weight: V[k][1] }; });
  const row = (k, name) => '<div class="row"><i style="background:' + V[k][0] + ';height:' + Math.round(V[k][1] + 1) + 'px"></i>' + name + '</div>';
  const LINES = 'https://services1.arcgis.com/Hp6G80Pky0om7QvQ/arcgis/rest/services/Electric_Power_Transmission_Lines/FeatureServer/0';
  const G = 'Brokers only';
  const wrap = h => '<div style="display:flex;flex-wrap:wrap;gap:0 12px;max-width:250px">' + h + '</div>';  // short legends: three of these layers are often on together
  window.SIGHT_GROUPS.unshift(G);
  window.SIGHT_LAYERS.unshift({
    id: 'transmission', group: G, name: 'Electric transmission lines by voltage', type: 'features', swatch: 'line:#2563EB', minZoom: 10, max: 2000,
    url: LINES,
    kind: 'line', style: { stroke: '#6B7280', weight: 2 }, by: { field: 'VOLTAGE', styles: styles }, title: 'Transmission line',
    spot: 'line', identify: [{ url: LINES, title: 'Transmission line', tol: 8, pick: [['VOLTAGE', 'Voltage (kV)'], ['OWNER', 'Owner'], ['TYPE', 'Type'], ['STATUS', 'Status'], ['SUB_1', 'From substation'], ['SUB_2', 'To substation']] }],  // a click within 8 pixels of a line counts
    legend: '<h4>Transmission lines</h4>' + wrap(row(100, '100 kV') + row(115, '115 kV') + row(138, '138/161 kV') + row(230, '230 kV') + row(500, '500 kV')) + '<p>Zoom 10+ to see them.</p>',
    note: 'Federal HIFLD transmission lines, every utility, 100 kV and up. This copy was last edited in September 2023, so newer lines are missing and some owner names are old. Positions are approximate. Click on or near a line for voltage, owner and the substations it connects. Hidden from clients.'
  });

  // ---- Power grid: substations and power plants (data/power, brokers only). Not Duke's heatmap: that needs Duke's written permission.
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const M = () => window.SIGHT.map;
  const miles = (a, b, c, d) => { const r = Math.PI / 180, h = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 7917.5 * Math.asin(Math.sqrt(h)); };
  const mi = x => x < 0.1 ? 'under 0.1 mi' : x.toFixed(1) + ' mi';
  const num = n => Number(n).toLocaleString('en-US');
  const files = {};
  const load = f => files[f] || (files[f] = fetch('data/power/' + f + '.json').then(r => { if (!r.ok) throw new Error(f + ' ' + r.status); return r.json(); }).catch(e => { delete files[f]; throw e; }));
  // [lowest kV, color, size]
  const KV = [[400, '#9333EA', 8], [220, '#2563EB', 6.5], [130, '#F59E0B', 5.5], [110, '#16A34A', 5], [99, '#06B6D4', 5], [0, '#6B7280', 3.5]];
  const kvStyle = v => KV.find(k => v >= k[0]);
  const SQUARE = 'M -1 -1 L 1 -1 1 1 -1 1 Z';
  // draws only what is in view, and only what matters at this zoom
  function dots(file, pick) {
    let data = null, want = false, seq = 0;
    const draw = () => {
      const my = ++seq;
      load(file).then(d => {
        if (!want || my !== seq) return;
        if (!data) { data = new google.maps.Data(); data.setStyle(f => f.getProperty('s')); }
        data.forEach(f => data.remove(f));
        const b = M().getBounds(), z = M().getZoom();
        if (b) d.rows.forEach(r => { const s = pick(r, z); if (s && b.contains({ lat: s.lat, lng: s.lng })) data.add({ geometry: { lat: s.lat, lng: s.lng }, properties: { s: { icon: s.icon, title: s.title, clickable: false, zIndex: s.z } } }); });
        data.setMap(M());
      }).catch(e => console.error('power', e));
    };
    return { show() { want = true; draw(); }, hide() { want = false; seq++; if (data) data.setMap(null); }, refresh() { if (want) draw(); } };
  }
  const subName = r => r[3] || (r[5] === 'industrial' ? 'Industrial customer substation' : r[5] === 'generation' ? 'Power plant substation' : 'Unnamed substation');

  // nearest line of a voltage class, measured to the line itself
  async function nearLine(lat, lng, where, reach) {
    const ky = 69, kx = 69.17 * Math.cos(lat * Math.PI / 180), dy = reach / ky, dx = reach / kx;
    const d = await window.SIGHT.arc(LINES + '/query', { where: where, geometry: [lng - dx, lat - dy, lng + dx, lat + dy].join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, outSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: 'VOLTAGE', resultRecordCount: 1000 });
    let best = null;
    (d.features || []).forEach(f => (f.geometry && f.geometry.paths || []).forEach(p => {
      for (let i = 1; i < p.length; i++) {
        const ax = (p[i - 1][0] - lng) * kx, ay = (p[i - 1][1] - lat) * ky, ux = (p[i][0] - p[i - 1][0]) * kx, uy = (p[i][1] - p[i - 1][1]) * ky, L = ux * ux + uy * uy;
        const t = L ? Math.max(0, Math.min(1, -(ax * ux + ay * uy) / L)) : 0, m = Math.hypot(ax + t * ux, ay + t * uy);
        if (m <= reach && (!best || m < best.m)) best = { m: m, kv: f.attributes.VOLTAGE };
      }
    }));
    return best;
  }
  async function gridCard(lat, lng) {
    const [subs, hi, lo] = await Promise.all([load('subs'), nearLine(lat, lng, 'VOLTAGE>=220', 10).catch(() => 'x'), nearLine(lat, lng, 'VOLTAGE<220', 5).catch(() => 'x')]);
    const near = (a, b, n) => subs.rows.filter(r => r[2] >= a && r[2] < b).map(r => ({ r: r, m: miles(lat, lng, r[0], r[1]) })).sort((x, y) => x.m - y.m).slice(0, n);
    const line = (x, reach) => x === 'x' ? 'Source did not answer' : x ? esc(x.kv) + ' kV, ' + mi(x.m) : 'None within ' + reach + ' miles';
    const list = l => '<dl>' + l.map(x => '<dt>' + mi(x.m) + '</dt><dd>' + esc(subName(x.r)) + '<br>' + esc(x.r[6]) + ' kV' + (x.r[4] ? ', ' + esc(x.r[4]) : '') + '</dd>').join('') + '</dl>';
    return [{ title: 'Power grid near this spot', html: '<dl><dt>Nearest 230 or 500 kV line</dt><dd>' + line(hi, 10) + '</dd><dt>Nearest 100 to 161 kV line</dt><dd>' + line(lo, 5) + '</dd></dl>' +
      '<p><b>Closest 230 and 500 kV substations</b></p>' + list(near(220, 9999, 3)) + '<p><b>Closest 100 to 161 kV substations</b></p>' + list(near(99, 220, 3)) +
      '<p class="fineprint">Straight-line miles. Being close does not mean there is power to spare; only the utility can say. Substations © OpenStreetMap contributors. Lines from HIFLD, 2023.</p>' }];
  }

  const FUEL = [[/nuclear/i, '#7C3AED', 'Nuclear'], [/solar/i, '#EAB308', 'Solar'], [/batter/i, '#DB2777', 'Battery'], [/hydro/i, '#0EA5E9', 'Hydro'], [/wind/i, '#14B8A6', 'Wind'], [/gas/i, '#EA580C', 'Natural gas'], [/coal/i, '#1F2937', 'Coal'], [/./, '#6B7280', 'Oil, wood or other']];
  const fuel = p => FUEL.find(f => f[0].test(p.t[0][0]));
  const plantR = p => Math.max(4.5, Math.min(13, 3 + Math.sqrt(p.mw) / 4.5));
  function plantCard(p) {
    const when = p.y ? new Date(p.y + '-15T12:00:00').toLocaleString('en-US', { month: 'long', year: 'numeric' }) : '';
    return { title: p.p ? 'Planned power plant' : 'Power plant', html: '<p class="lead">' + esc(p.n) + '</p><dl><dt>Size</dt><dd>' + num(p.mw) + ' MW</dd><dt>Type</dt><dd>' + p.t.map(t => esc(t[0]) + (p.t.length > 1 ? ' (' + num(t[1]) + ' MW)' : '')).join('<br>') + '</dd><dt>Owner</dt><dd>' + esc(p.o) + '</dd><dt>County</dt><dd>' + esc(p.c) + '</dd>' +
      (p.p ? '<dt>Planned start</dt><dd>' + when + '</dd><dt>Status</dt><dd>' + esc(p.s) + '</dd>' : '') + '</dl><p class="fineprint">US Energy Information Administration, November 2026.</p>' };
  }
  const sq = (c, name) => '<div class="row"><i style="background:' + c + '"></i>' + name + '</div>', dot = (c, name) => '<div class="row"><i class="dot" style="background:' + c + '"></i>' + name + '</div>';
  window.SIGHT_LAYERS.splice(1, 0,
    { id: 'substations', group: G, name: 'Substations by voltage', type: 'custom', swatch: '#2563EB',
      legend: '<h4>Substations (highest voltage)</h4>' + wrap(sq(KV[4][1], '100 kV') + sq(KV[3][1], '115 kV') + sq(KV[2][1], '138/161 kV') + sq(KV[1][1], '230 kV') + sq(KV[0][1], '500 kV') + sq(KV[5][1], 'Lower or not listed')) + '<p>Smaller ones appear at zoom 10 and 12.</p>',
      note: 'About 2,550 North Carolina substations from OpenStreetMap (© OpenStreetMap contributors), refreshed weekly. Click any spot for the closest high-voltage substations and lines, with distances. Mapped by volunteers, so some are missing, unnamed or have no voltage. It does not show how much power is available. Hidden from clients.' },
    { id: 'plants', group: G, name: 'Power plants, existing and planned', type: 'custom', swatch: 'dot:#EA580C',
      legend: '<h4>Power plants</h4>' + wrap(FUEL.map(f => dot(f[1], f[2])).join('')) + '<p>Hollow = planned. Bigger = more MW.</p>',
      note: 'North Carolina power plants of 100 MW and up, plus every planned one reported to the US Energy Information Administration as of November 2026. Not a full list of projects waiting to connect to the grid, only those far enough along to report. Hidden from clients.' });
  window.SIGHT_HANDLERS = Object.assign(window.SIGHT_HANDLERS || {}, {
    substations: Object.assign(dots('subs', (r, z) => {
      if (z < 10 ? r[2] < 220 : z < 12 ? r[2] < 99 : false) return null;
      const k = kvStyle(r[2]);
      return { lat: r[0], lng: r[1], z: 10 + Math.round(r[2]), title: subName(r) + (r[6] ? ', ' + r[6] + ' kV' : ''), icon: { path: SQUARE, scale: z < 10 ? k[2] - 2 : k[2], fillColor: k[1], fillOpacity: 1, strokeColor: '#fff', strokeWeight: 1.2 } };
    }), { identify(lat, lng) { return [{ local: () => gridCard(lat, lng) }]; } }),
    plants: Object.assign(dots('plants', p => {
      const c = fuel(p)[1];
      return { lat: p.la, lng: p.lo, z: 5, title: p.n + ', ' + num(p.mw) + ' MW' + (p.p ? ' (planned)' : ''), icon: { path: google.maps.SymbolPath.CIRCLE, scale: plantR(p), fillColor: p.p ? '#fff' : c, fillOpacity: p.p ? 0.85 : 0.9, strokeColor: p.p ? c : '#fff', strokeWeight: p.p ? 3 : 1.2 } };
    }), { identify(lat, lng) {
      const px = 69.17 * 360 / 256 / Math.pow(2, M().getZoom()) * Math.cos(lat * Math.PI / 180);   // miles per pixel
      return [{ local: () => load('plants').then(d => d.rows.map(p => ({ p: p, m: miles(lat, lng, p.la, p.lo) })).filter(x => x.m < px * (plantR(x.p) + 6)).sort((a, b) => a.m - b.m).slice(0, 3).map(x => plantCard(x.p))) }];
    } })
  });
};
