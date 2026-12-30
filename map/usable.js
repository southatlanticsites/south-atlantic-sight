// Usable acres: what is left of a parcel after floodplain, wetlands, streams, buffers and transmission easements.
// Brokers and admins only (Mike, 2026-12-30): map/hub.js loads this file only for them, and cloudflare/_worker.js refuses it to anyone else.
// How: everything is put on one grid in NC State Plane feet (cells of 1 ft or more) and each cell is counted once, so overlaps never subtract twice.
(function () {
  const FTM = 0.3048006096012192, RAD = Math.PI / 180, SQFT = 43560;
  // ---------------------------------------------------------------- lat/lng <-> NC State Plane feet (EPSG 2264)
  const lcc = (() => {
    const a = 6378137 / FTM, f = 1 / 298.257222101, e = Math.sqrt(2 * f - f * f), p1 = (34 + 1 / 3) * RAD, p2 = (36 + 1 / 6) * RAD, p0 = 33.75 * RAD, l0 = -79 * RAD;
    const m = p => Math.cos(p) / Math.sqrt(1 - (e * Math.sin(p)) ** 2), t = p => Math.tan(Math.PI / 4 - p / 2) / Math.pow((1 - e * Math.sin(p)) / (1 + e * Math.sin(p)), e / 2);
    const n = Math.log(m(p1) / m(p2)) / Math.log(t(p1) / t(p2)), F = m(p1) / (n * Math.pow(t(p1), n)), r0 = a * F * Math.pow(t(p0), n);
    return (lng, lat) => { const r = a * F * Math.pow(t(lat * RAD), n), th = n * (lng * RAD - l0); return [2000000 + r * Math.sin(th), r0 - r * Math.cos(th)]; };
  })();
  const project = rings => rings.map(r => r.map(p => lcc(p[0], p[1])));
  const areaOf = rings => Math.abs(rings.reduce((s, r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[0][0]) * (r[i][1] - r[0][1]) - (r[i][0] - r[0][0]) * (r[j][1] - r[0][1]); return s + a / 2; }, 0));
  const inside = (rings, x, y) => { let c = false; rings.forEach(r => { for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; }); return c; };

  // ---------------------------------------------------------------- the calculation (no network, so it can be tested on its own)
  const B = { floodway: 1, water: 2, wetland: 4, buffer: 8, easement: 16, fringe: 32 };
  const CUT = 64;
  const ORDER = ['floodway', 'water', 'wetland', 'buffer', 'easement', 'fringe'];      // an acre in two groups is counted in the first one
  // o: { rings, floodway, fringe, wetland, water, easement, strips: [polygons as rings], streams: [{ pts, half }], ponds: [rings], buffer: 0 | 50 | 'goose' }, all in State Plane feet
  function compute(o) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    o.rings.forEach(r => r.forEach(p => { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }));
    const cell = Math.max(1, Math.sqrt((x1 - x0) * (y1 - y0) / 1.2e6)), W = Math.max(1, Math.ceil((x1 - x0) / cell)), H = Math.max(1, Math.ceil((y1 - y0) / cell));
    const own = new Uint8Array(W * H), bits = new Uint8Array(W * H);
    const fill = (rings, arr, bit) => {
      const E = [];
      let lo = Infinity, hi = -Infinity;
      rings.forEach(r => { for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[j], b = r[i]; if (a[1] === b[1]) continue; E.push(a[1] < b[1] ? [a, b] : [b, a]); lo = Math.min(lo, a[1], b[1]); hi = Math.max(hi, a[1], b[1]); } });
      if (!E.length) return;
      E.sort((a, b) => a[0][1] - b[0][1]);
      let k = 0, act = [];
      for (let j = Math.max(0, Math.floor((lo - y0) / cell)); j < H && y0 + j * cell <= hi; j++) {
        const y = y0 + (j + 0.5) * cell, xs = [];
        while (k < E.length && E[k][0][1] <= y) act.push(E[k++]);
        act = act.filter(e => e[1][1] > y);
        act.forEach(e => xs.push(e[0][0] + (e[1][0] - e[0][0]) * (y - e[0][1]) / (e[1][1] - e[0][1])));
        xs.sort((a, b) => a - b);
        for (let q = 0; q + 1 < xs.length; q += 2) for (let i = Math.max(0, Math.ceil((xs[q] - x0) / cell - 0.5)), end = Math.min(W - 1, Math.ceil((xs[q + 1] - x0) / cell - 0.5) - 1); i <= end; i++) arr[j * W + i] |= bit;
      }
    };
    const near = (a, b, d, bit) => {              // every cell within d feet of the line a-b
      const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - d - x0) / cell)), i1 = Math.min(W - 1, Math.ceil((Math.max(a[0], b[0]) + d - x0) / cell));
      const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - d - y0) / cell)), j1 = Math.min(H - 1, Math.ceil((Math.max(a[1], b[1]) + d - y0) / cell));
      const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = x0 + (i + 0.5) * cell - a[0], py = y0 + (j + 0.5) * cell - a[1], t = L ? Math.max(0, Math.min(1, (px * dx + py * dy) / L)) : 0;
        if ((px - t * dx) ** 2 + (py - t * dy) ** 2 <= d * d) bits[j * W + i] |= bit;
      }
    };
    const flood = (o.floodway || []).concat(o.fringe || []), wet = m => flood.some(r => inside(r, m[0], m[1]));
    const steps = (a, b) => { const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 100)), out = []; for (let i = 0; i < n; i++) out.push([[a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n], [a[0] + (b[0] - a[0]) * (i + 1) / n, a[1] + (b[1] - a[1]) * (i + 1) / n]]); return out; };
    const width = s => o.buffer === 'goose' ? (wet([(s[0][0] + s[1][0]) / 2, (s[0][1] + s[1][1]) / 2]) ? 200 : 100) : o.buffer || 0;
    const far = 260, away = (a, b) => Math.max(a[0], b[0]) < x0 - far || Math.min(a[0], b[0]) > x1 + far || Math.max(a[1], b[1]) < y0 - far || Math.min(a[1], b[1]) > y1 + far;
    fill(o.rings, own, 1);
    ['floodway', 'fringe', 'wetland', 'water', 'easement'].forEach(k => (o[k] || []).forEach(r => fill(r, bits, B[k])));
    (o.strips || []).forEach(r => fill(r, bits, B.buffer));
    (o.ponds || []).forEach(r => {
      fill(r, bits, B.water);
      if (o.buffer) r.forEach(q => { for (let i = 1; i < q.length; i++) if (!away(q[i - 1], q[i])) steps(q[i - 1], q[i]).forEach(s => near(s[0], s[1], width(s), B.buffer)); });
    });
    (o.streams || []).forEach(s => { for (let i = 1; i < s.pts.length; i++) if (!away(s.pts[i - 1], s.pts[i])) steps(s.pts[i - 1], s.pts[i]).forEach(q => {
      near(q[0], q[1], s.half, B.water);
      near(q[0], q[1], Math.max(s.half, cell * 0.75), CUT);         // on big tracts a creek can be thinner than a cell; it still splits the land
      const w = width(q); if (w) near(q[0], q[1], s.half + w, B.buffer);
    }); });

    const cls = new Uint8Array(W * H), count = {};      // cls: 0 outside, 1 usable, 2.. = ORDER + 2
    ORDER.forEach(k => { count[k] = 0; });
    let total = 0, ok = 0;
    for (let i = 0; i < own.length; i++) if (own[i]) {
      total++;
      const k = ORDER.findIndex(n => bits[i] & B[n]);
      if (k < 0) { cls[i] = 1; ok++; } else { cls[i] = k + 2; count[ORDER[k]]++; }
    }
    // separate usable pieces
    const seen = new Uint8Array(W * H), stack = new Int32Array(ok + 1), pieces = [];
    const open = c => cls[c] === 1 && !(bits[c] & CUT) && !seen[c];
    for (let s = 0; s < cls.length; s++) if (open(s)) {
      let top = 0, n = 0; stack[top++] = s; seen[s] = 1;
      while (top) {
        const c = stack[--top], i = c % W; n++;
        if (i > 0 && open(c - 1)) { seen[c - 1] = 1; stack[top++] = c - 1; }
        if (i < W - 1 && open(c + 1)) { seen[c + 1] = 1; stack[top++] = c + 1; }
        if (c >= W && open(c - W)) { seen[c - W] = 1; stack[top++] = c - W; }
        if (c + W < cls.length && open(c + W)) { seen[c + W] = 1; stack[top++] = c + W; }
      }
      pieces.push(n);
    }
    pieces.sort((a, b) => b - a);
    const acres = areaOf(o.rings) / SQFT, per = total ? acres / total : 0, lost = {};
    ORDER.forEach(k => { lost[k] = count[k] * per; });
    return { acres: acres, usable: ok * per, best: (ok + count.fringe) * per, lost: lost, pieces: pieces.map(n => n * per), per: per, grid: { x0: x0, y0: y0, cell: cell, W: W, H: H, cls: cls } };
  }
  window.SIGHT_USABLE = { compute: compute, lcc: lcc, areaOf: areaOf };

  // ---------------------------------------------------------------- sources
  const DEQ = 'https://services2.arcgis.com/kCu40SDxsCGcuUWO/arcgis/rest/services/';
  const URLS = {
    flood: 'https://spartagis.ncem.org/arcgis/rest/services/Public/FRIS_FloodZones/MapServer/2',
    nwi: 'https://services.arcgis.com/NuWFvHYDMVmmxMeM/arcgis/rest/services/UWFWS_National_Wetland_Inventory/FeatureServer/0',     // NCDOT's copy of the federal map: the federal server often refuses requests
    duke: 'https://services3.arcgis.com/oX5r75R7mapdoI2F/arcgis/rest/services/DukeTransmission/FeatureServer/0',
    rules: DEQ + 'NC_Riparian_Buffer_Vector_Tile_Layer/FeatureServer/0', watershed: DEQ + 'dwq_wsws_20141126/FeatureServer/0',
    stip: 'https://gis11.services.ncdot.gov/arcgis/rest/services/NCDOT_STIP/MapServer', dem: 'https://services.nconemap.gov/secure/rest/services/Elevation/DEM03/ImageServer'
  };
  async function getJson(url, body) {
    for (let t = 0; ; t++) {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 20000);
      try {
        const r = await fetch(url, body ? { method: 'POST', body: new URLSearchParams(body), signal: ctl.signal } : { signal: ctl.signal });
        if (!r.ok) throw new Error(url + ' ' + r.status);
        const d = await r.json();
        if (d.error) throw new Error(d.error.message || 'service error');
        return d;
      } catch (e) { if (t) throw e; await new Promise(q => setTimeout(q, 700)); } finally { clearTimeout(timer); }
    }
  }
  async function shapes(url, box, extra) {
    const d = await getJson(url + '/query', Object.assign({ f: 'json', where: '1=1', geometry: box.join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, outSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: true, geometryPrecision: 7 }, extra));
    if (d.exceededTransferLimit) throw new Error('too many shapes');
    return d.features || [];
  }
  let hydroMeta = null;
  const hydroCells = {};
  function decode(s) {
    const out = []; let i = 0, lat = 0, lng = 0;
    while (i < s.length) {
      for (let k = 0; k < 2; k++) { let b, sh = 0, r = 0; do { b = s.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20); const d = (r & 1) ? ~(r >> 1) : (r >> 1); if (k === 0) lat += d; else lng += d; }
      out.push(lcc(lng / 1e6, lat / 1e6));
    }
    return out;
  }
  async function hydro(box) {
    hydroMeta = hydroMeta || getJson('data/hydro/meta.json').then(m => { m.has = new Set(m.cells); return m; }).catch(e => { hydroMeta = null; throw e; });
    const m = await hydroMeta, c = m.cell, keys = [];
    for (let i = Math.floor(box[0] / c); i <= Math.floor(box[2] / c); i++) for (let j = Math.floor(box[1] / c); j <= Math.floor(box[3] / c); j++) if (m.has.has(i + '_' + j)) keys.push(i + '_' + j);
    const sets = await Promise.all(keys.map(k => hydroCells[k] || (hydroCells[k] = getJson('data/hydro/' + k + '.json').catch(e => { delete hydroCells[k]; throw e; }))));
    const out = { streams: [], ponds: [], ditches: [] };
    sets.forEach(a => a.forEach(x => {
      const kind = x[0];
      if (kind === 0 || kind === 1 || kind === 3) out.streams.push({ pts: decode(x[1]), half: kind === 1 ? 2.5 : 5 });
      else if (kind === 4) out.ditches.push(decode(x[1]));
      else if (kind >= 10 && kind !== 12) out.ponds.push(x[1].map(decode));
    }));
    return out;
  }
  // percent slope from the state's elevation model, read back as a small gray picture in the same State Plane feet
  function slopes(g) {
    const step = Math.max(10, Math.max(g.W, g.H) * g.cell / 900), w = Math.ceil(g.W * g.cell / step), h = Math.ceil(g.H * g.cell / step);
    const rule = JSON.stringify({ rasterFunction: 'Slope', rasterFunctionArguments: { DEM: '$$', ZFactor: 1, SlopeType: 2 } });
    const url = URLS.dem + '/exportImage?' + new URLSearchParams({ f: 'image', format: 'png', pixelType: 'U8', bbox: [g.x0, g.y0, g.x0 + w * step, g.y0 + h * step].join(','), bboxSR: 2264, imageSR: 2264, size: w + ',' + h, interpolation: 'RSP_BilinearInterpolation', renderingRule: rule });
    return new Promise((ok, no) => {
      const im = new Image(), timer = setTimeout(() => no(new Error('slope timeout')), 25000);
      im.crossOrigin = 'anonymous';
      im.onerror = () => { clearTimeout(timer); no(new Error('slope')); };
      im.onload = () => {
        clearTimeout(timer);
        try {
          const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
          const ctx = cv.getContext('2d'); ctx.drawImage(im, 0, 0);
          const d = ctx.getImageData(0, 0, w, h).data;
          let s15 = 0, s25 = 0;
          for (let j = 0; j < g.H; j++) for (let i = 0; i < g.W; i++) if (g.cls[j * g.W + i] === 1) {
            const v = d[((h - 1 - Math.min(h - 1, Math.floor((j + 0.5) * g.cell / step))) * w + Math.min(w - 1, Math.floor((i + 0.5) * g.cell / step))) * 4];
            if (v >= 15) s15++; if (v >= 25) s25++;
          }
          ok({ s15: s15, s25: s25 });
        } catch (e) { no(e); }
      };
      im.src = url;
    });
  }
  async function tanksBy(rings, box) {
    const m = await getJson('data/tanks/meta.json'), c = m.cell, keys = [];
    for (let i = Math.floor(box[0] / c); i <= Math.floor(box[2] / c); i++) for (let j = Math.floor(box[1] / c); j <= Math.floor(box[3] / c); j++) if (m.cells.indexOf(i + '_' + j) >= 0) keys.push(i + '_' + j);
    const rows = [].concat.apply([], await Promise.all(keys.map(k => getJson('data/tanks/' + k + '.json'))));
    const near = rows.filter(r => r[1] / 1e5 >= box[0] && r[1] / 1e5 <= box[2] && r[0] / 1e5 >= box[1] && r[0] / 1e5 <= box[3]).filter(r => {
      const p = lcc(r[1] / 1e5, r[0] / 1e5);
      if (inside(rings, p[0], p[1])) return true;
      return rings.some(q => { for (let i = 1; i < q.length; i++) { const a = q[i - 1], dx = q[i][0] - a[0], dy = q[i][1] - a[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0; if (Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy) <= 200) return true; } return false; });
    });
    return { n: near.length, open: near.filter(r => r[2] === 'o' && !(r[12] & 1)).length };
  }

  // ---------------------------------------------------------------- one parcel, start to finish
  async function study(geom) {
    const raw = geom.rings, rings = project(raw);
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    raw.forEach(r => r.forEach(p => { w = Math.min(w, p[0]); e = Math.max(e, p[0]); s = Math.min(s, p[1]); n = Math.max(n, p[1]); }));
    const pad = ft => [w - ft / 295000, s - ft / 364000, e + ft / 295000, n + ft / 364000], tight = pad(0), wide = pad(260);
    const missing = [], need = (name, p, dflt) => p.catch(err => { console.error('usable acres', name, err); missing.push(name); return dflt; });
    const soft = p => p.catch(err => { console.error('usable acres', err); return null; });
    const [flood, nwi, duke, rules, water, ws, stipL, stipP, tk] = await Promise.all([
      need('flood map', shapes(URLS.flood, wide, { outFields: 'ZONE_LID_VALUE,ZONESUB_LID_VALUE,SFHA_TF' }), []),
      need('wetlands map', shapes(URLS.nwi, tight, { outFields: 'WETLAND_TYPE' }), []),
      need('Duke Energy easements', shapes(URLS.duke, tight, { outFields: 'Service' }), []),
      need('stream buffer rules', shapes(URLS.rules, tight, { outFields: 'BuffName', returnGeometry: false }).then(async f => {
        const names = f.map(x => x.attributes.BuffName);
        const strips = names.indexOf('Catawba') >= 0 ? await shapes(URLS.rules, tight, { where: "BuffName='Catawba'", outFields: 'BuffName' }) : [];
        return { names: names, strips: strips.map(x => project(x.geometry.rings)) };
      }), { names: [], strips: [] }),
      need('stream map', hydro(wide), { streams: [], ponds: [], ditches: [] }),
      soft(shapes(URLS.watershed, tight, { outFields: 'class,STREAM_NAM,PCA_TYPE', returnGeometry: false })),
      soft(shapes(URLS.stip + '/1', pad(60), { returnGeometry: false })), soft(shapes(URLS.stip + '/0', pad(60), { returnGeometry: false })),
      soft(tanksBy(rings, pad(210)))]);
    const has = (f, re) => re.test(f.attributes.ZONESUB_LID_VALUE || ''), sfha = flood.filter(f => +f.attributes.SFHA_TF === 1);
    const way = f => has(f, /^FLOODWAY|COMMUNITY ENCROACHMENT/), P = f => project(f.geometry.rings), wetType = f => /wetland/i.test(f.attributes.WETLAND_TYPE || '');
    const area = rules.names.filter(x => x !== 'Catawba');
    const r = compute({ rings: rings, floodway: sfha.filter(way).map(P), fringe: sfha.filter(f => !way(f)).map(P), wetland: nwi.filter(wetType).map(P), water: nwi.filter(f => !wetType(f)).map(P),
      easement: duke.map(P), strips: rules.strips, streams: water.streams, ponds: water.ponds, buffer: area.indexOf('Goose Creek') >= 0 ? 'goose' : area.length ? 50 : 0 });
    const touches = f => { const q = compute({ rings: rings, fringe: [P(f)] }); return q.lost.fringe > 0.005; };
    return { r: r, missing: missing, area: rules.names, ws: ws, stip: stipL && stipP ? stipL.concat(stipP) : null, tanks: tk,
      coastal: sfha.some(f => f.attributes.ZONE_LID_VALUE === 'VE' && touches(f)), noway: r.lost.fringe > 0.005 && sfha.some(f => f.attributes.ZONE_LID_VALUE === 'A' && touches(f)),
      future: flood.some(f => +f.attributes.SFHA_TF !== 1 && has(f, /FUTURE/) && touches(f)),
      ditch: water.ditches.some(l => l.some((p, i) => i && steps(l[i - 1], p).some(q => inside(rings, q[0], q[1])))) };
  }
  const steps = (a, b) => { const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 25)), out = []; for (let i = 0; i <= n; i++) out.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]); return out; };

  // ---------------------------------------------------------------- map layer
  const COLOR = { floodway: '#1E3A8A', water: '#0EA5E9', wetland: '#0F766E', buffer: '#84CC16', easement: '#DC2626', fringe: '#60A5FA' };
  const NAME = { floodway: 'Floodway', water: 'Streams, ponds and lakes', wetland: 'Mapped wetlands', buffer: 'State stream buffer', easement: 'Duke transmission easement', fringe: 'Rest of the 100-year floodplain' };
  window.SIGHT_USABLE_LAYER = function () {
    const S = () => window.SIGHT, esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    let shade = null, seq = 0;
    const clear = () => { if (shade) shade.setMap(null); shade = null; };
    function paint(g) {       // the grid is square to State Plane north, the map is not, so each picture point looks up its own grid cell
      const deg = 364000, back = (x, y) => { let lat = 35.5, lng = -79; for (let i = 0; i < 12; i++) { const p = lcc(lng, lat); lat += (y - p[1]) / deg; lng += (x - p[0]) / (deg * Math.cos(lat * RAD)); } return [lng, lat]; };
      const c = [[0, 0], [g.W, 0], [0, g.H], [g.W, g.H]].map(q => back(g.x0 + q[0] * g.cell, g.y0 + q[1] * g.cell));
      const w = Math.min(...c.map(q => q[0])), e = Math.max(...c.map(q => q[0])), s = Math.min(...c.map(q => q[1])), n = Math.max(...c.map(q => q[1]));
      const k = Math.min(1, 1400 / Math.max(g.W, g.H)), pw = Math.max(2, Math.round(g.W * k)), ph = Math.max(2, Math.round(g.H * k)), cv = document.createElement('canvas');
      cv.width = pw; cv.height = ph;
      const ctx = cv.getContext('2d'), im = ctx.createImageData(pw, ph), A = lcc(w, n), X = lcc(e, n), Y = lcc(w, s), Z = lcc(e, s);
      const rgb = [null, null].concat(ORDER.map(o => [1, 3, 5].map(i => parseInt(COLOR[o].substr(i, 2), 16))));
      for (let j = 0; j < ph; j++) for (let i = 0; i < pw; i++) {
        const u = (i + 0.5) / pw, v = (j + 0.5) / ph, a = (1 - u) * (1 - v), b = u * (1 - v), d = (1 - u) * v, f = u * v;
        const gx = Math.floor((A[0] * a + X[0] * b + Y[0] * d + Z[0] * f - g.x0) / g.cell), gy = Math.floor((A[1] * a + X[1] * b + Y[1] * d + Z[1] * f - g.y0) / g.cell);
        if (gx < 0 || gy < 0 || gx >= g.W || gy >= g.H) continue;
        const q = rgb[g.cls[gy * g.W + gx]];
        if (q) im.data.set([q[0], q[1], q[2], 165], (j * pw + i) * 4);
      }
      ctx.putImageData(im, 0, 0);
      return new google.maps.GroundOverlay(cv.toDataURL(), { north: n, south: s, east: e, west: w }, { clickable: false });
    }
    async function card(lat, lng) {
      const my = ++seq;
      clear();
      const p = await S().H.parcels.geomAt(lat, lng);
      if (!p || !p.geom || !p.geom.rings) return [{ title: 'Usable acres', html: '<p class="fineprint">No parcel found at this spot. Click inside a parcel.</p>' }];
      const d = await study(p.geom), r = d.r, dec = r.acres < 10 ? 100 : 10, R = v => Math.round(v * dec) / dec, show = v => R(v).toLocaleString('en-US', { minimumFractionDigits: dec === 100 ? 2 : 1, maximumFractionDigits: 2 });
      const sl = await slopes(r.grid).catch(e => { console.error('usable acres', e); return null; });
      if (my === seq && S().on.has('usable')) { clear(); shade = paint(r.grid); shade.setMap(S().map); }
      const rows = ORDER.filter(k => r.lost[k] * dec >= 0.5), safe = Math.max(0, rows.reduce((a, k) => a - R(r.lost[k]), R(r.acres))), best = safe + (rows.indexOf('fringe') >= 0 ? R(r.lost.fringe) : 0);
      const line = (k, v, dot) => '<dt>' + (dot ? '<i style="display:inline-block;width:10px;height:10px;margin-right:6px;border-radius:2px;background:' + dot + ';box-shadow:0 0 0 1px rgba(255,255,255,.4)"></i>' : '') + k + '</dt><dd>' + v + '</dd>';
      const bad = d.missing.length;
      let h = bad ? '<p class="lead">Not finished</p><p class="sublead">No answer from: ' + esc(d.missing.join(', ')) + '. The real number is likely lower than what is left below, so click again in a minute.</p>'
        : '<p class="lead">About ' + show(safe) + ' of ' + show(r.acres) + ' acres</p>' + (best > safe ? '<p class="sublead">Up to ' + show(best) + ' if the town allows building in the floodplain outside the floodway.</p>' : '');
      h += '<dl>' + line('Parcel, measured from its outline', show(r.acres) + ' ac') + rows.map(k => line(NAME[k], '&minus;' + show(r.lost[k]) + ' ac', COLOR[k])).join('') + (bad ? '' : line('<b>Usable</b>', '<b>' + show(safe) + ' ac</b>'));
      const big = r.pieces.filter(v => v >= 0.1);
      if (!bad && big.length > 1) h += line('Largest single piece', show(r.pieces[0]) + ' ac (of ' + big.length + ' pieces)');
      h += '</dl>';
      const co = +(p.a && p.a.gisacres);
      if (co > 0 && Math.abs(co - r.acres) / co > 0.05) h += '<p class="fineprint">The county lists ' + show(co) + ' acres, which does not match the mapped outline. Check the deed or survey.</p>';
      const f = [];
      if (sl && sl.s15 * r.per * dec >= 0.5) f.push('<b>Steep ground:</b> ' + show(sl.s15 * r.per) + ' of the usable acres slope 15% or more' + (sl.s25 * r.per * dec >= 0.5 ? ', including ' + show(sl.s25 * r.per) + ' at 25% or more' : '') + '. Not subtracted; it is a grading cost.');
      if (!sl) f.push('<b>Slope:</b> the elevation service did not answer.');
      if (d.ws === null) f.push('<b>Water supply watershed:</b> the state did not answer.');
      else if (d.ws.length) { const seen = {}; d.ws.forEach(x => { const a = x.attributes, k = a.class + (a.PCA_TYPE === 'C' ? ' critical area' : ''); if (!seen[k]) { seen[k] = 1; f.push('<b>Water supply watershed:</b> ' + esc(k) + ' (' + esc(a.STREAM_NAM) + '). Limits how much of the site can be paved or built on. Ask the town for the cap.'); } }); }
      if (d.coastal) f.push('<b>Coastal high hazard zone (VE)</b> on this parcel. Building rules are much stricter than in a normal floodplain, so do not count on the higher number.');
      if (d.noway) f.push('<b>No floodway mapped</b> for part of this floodplain. A flood study may be needed, and some of it could turn out to be floodway.');
      if (d.future) f.push('<b>Future-conditions floodplain</b> touches this parcel. Not subtracted; some cities regulate it.');
      if (d.ditch) f.push('<b>Mapped ditch or canal</b> crosses the parcel. Not subtracted; have it checked for wetland or buffer rules.');
      if (d.missing.indexOf('stream buffer rules') < 0) f.push(d.area.length ? '<b>Stream buffers:</b> ' + esc(d.area.join(' and ')) + ' state rules apply. The town may require more.' : '<b>Stream buffers:</b> outside the state buffer areas, so none subtracted. The town may still require one.');
      if (d.tanks === null) f.push('<b>Contamination records:</b> could not be loaded.');
      else if (d.tanks.n) f.push('<b>Contamination:</b> ' + d.tanks.n + ' state tank or cleanup ' + (d.tanks.n === 1 ? 'record' : 'records') + ' on or within 200 feet' + (d.tanks.open ? ', ' + d.tanks.open + ' open' : '') + '. Turn on Storage tanks and contamination for details.');
      if (d.stip === null) f.push('<b>NCDOT projects:</b> the service did not answer.');
      else if (d.stip.length) f.push('<b>NCDOT planned project</b> next to or across the parcel (' + esc([...new Set(d.stip.map(x => x.attributes.TIP || x.attributes.SPOTID || x.attributes.STIP).filter(Boolean))].slice(0, 3).join(', ') || 'see the STIP layer') + '). It could take frontage.');
      h += '<p style="margin:10px 0 4px"><b>Check these too</b></p><ul style="margin:0;padding-left:18px">' + f.map(x => '<li style="margin:5px 0">' + x + '</li>').join('') + '</ul>';
      h += '<p class="fineprint">Screening estimate, not a survey or wetland delineation. Each acre is counted once. It leaves out setbacks, parking, stormwater ponds, septic soils, tree-save, private or non-Duke easements, and existing buildings. Streams follow the federal map with an assumed 5 to 10 foot channel, and small ones can be missing.</p>';
      return [{ title: 'Usable acres', html: h }];
    }
    const sq = k => '<div class="row"><i style="background:' + COLOR[k] + '"></i>' + NAME[k] + '</div>';
    window.SIGHT_LAYERS.unshift({ id: 'usable', group: 'Brokers only', name: 'Usable acres', type: 'custom', swatch: '#84CC16', minZoom: 14,
      legend: '<h4>Not usable on the clicked parcel</h4>' + ORDER.map(sq).join('') + '<p>Click a parcel to see its usable acres.</p>',
      note: 'Click a parcel for its acres after floodplain, wetlands, streams, state stream buffers and Duke transmission easements, with the lost ground shaded. Takes a few seconds. A screening estimate, not a survey. Hidden from clients.' });
    window.SIGHT_HANDLERS = Object.assign(window.SIGHT_HANDLERS || {}, { usable: { show() {}, hide() { seq++; clear(); }, refresh() {}, identify(lat, lng) { return [{ local: () => card(lat, lng) }]; } } });
  };
})();
