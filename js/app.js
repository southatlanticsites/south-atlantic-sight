/* South Atlantic Sight - client-facing map. No build step; plain browser JavaScript. */
(function () {
  'use strict';
  const CFG = window.SIGHT_CONFIG, LAYERS = window.SIGHT_LAYERS, GROUPS = window.SIGHT_GROUPS;
  const byId = Object.fromEntries(LAYERS.map(l => [l.id, l]));
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => Math.round(n).toLocaleString('en-US');
  const money = n => '$' + Math.round(n).toLocaleString('en-US');
  const MI = 1609.344, MERC = 20037508.342789244;
  let map, geocoder, HtmlMarker, pin = null, parcelShapes = [];
  const on = new Set(), H = {}, rowEls = {};
  const state = { demoVar: 'd', measure: null, clickSeq: 0 };

  // ------------------------------------------------------------------ helpers
  function toMerc(lat, lng) {
    const y = Math.log(Math.tan((90 + lat) * Math.PI / 360)) / (Math.PI / 180);
    return [lng * MERC / 180, y * MERC / 180];
  }
  function fromMerc(x, y) {
    return { lng: x / MERC * 180, lat: Math.atan(Math.exp(y / MERC * Math.PI)) * 360 / Math.PI - 90 };
  }
  function qs(params) {
    return Object.keys(params).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
  }
  function jsonp(url) {
    return new Promise((resolve, reject) => {
      const cb = '__sight_cb' + Math.random().toString(36).slice(2);
      const s = document.createElement('script');
      const done = () => { delete window[cb]; s.remove(); clearTimeout(t); };
      const t = setTimeout(() => { done(); reject(new Error('timeout')); }, 20000);
      window[cb] = d => { done(); resolve(d); };
      s.onerror = () => { done(); reject(new Error('network')); };
      s.src = url + '&callback=' + cb;
      document.head.appendChild(s);
    });
  }
  // ArcGIS REST call. Some servers (FEMA) send no cross-site header, so fall back to JSONP.
  async function arc(url, params) {
    const full = url + '?' + qs(Object.assign({ f: 'json' }, params));
    let d;
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 45000);
    try {
      const r = await fetch(full, { signal: ctl.signal });
      d = await r.json();
    } catch (e) {
      if (ctl.signal.aborted) throw new Error('timeout');
      d = await jsonp(full);
    } finally { clearTimeout(timer); }
    if (d && d.error) throw new Error(d.error.message || 'service error');
    return d;
  }
  function status(msg) { $('#status').textContent = msg || ''; }
  function showTab(name) {
    document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === name));
    document.querySelectorAll('#tabpanes section').forEach(s => { s.hidden = s.id !== 'tab-' + name; });
    if (document.body.classList.contains('panel-closed')) togglePanel();
  }
  function togglePanel() {
    const closed = document.body.classList.toggle('panel-closed');
    $('#panel-toggle').textContent = closed ? 'Show panel' : 'Hide panel';
    $('#panel-toggle').setAttribute('aria-expanded', String(!closed));
    if (map) google.maps.event.trigger(map, 'resize');
  }
  function swatch(s) {
    if (!s) return '';
    const m = /^(line|dot):(.+)$/.exec(s);
    if (m) return m[1] === 'line' ? '<span class="sw line" style="border-top-color:' + m[2] + '"></span>'
      : '<span class="sw dot" style="background:' + m[2] + '"></span>';
    return '<span class="sw" style="background:' + s + '"></span>';
  }

  // ------------------------------------------------------------------ URL state
  function readHash() {
    const o = {};
    location.hash.replace(/^#/, '').split('&').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i)] = decodeURIComponent(p.slice(i + 1)); });
    return o;
  }
  function writeHash() {
    if (!map || !map.getCenter()) return;
    const c = map.getCenter();
    const h = 'c=' + c.lat().toFixed(5) + ',' + c.lng().toFixed(5) + '&z=' + map.getZoom() + '&l=' + Array.from(on).join(',') +
      '&b=' + map.getMapTypeId() + '&v=' + state.demoVar;
    history.replaceState(null, '', location.pathname + location.search + '#' + h);  // full path: add-on pages use <base>
  }

  // ------------------------------------------------------------------ layer panel
  function buildLayerPanel() {
    const root = $('#tab-layers');
    root.innerHTML = '';
    GROUPS.forEach(g => {
      const defs = LAYERS.filter(l => l.group === g);
      if (!defs.length) return;
      const box = document.createElement('div');
      box.className = 'group';
      box.innerHTML = '<h2>' + esc(g) + '</h2>';
      defs.forEach(def => {
        const row = document.createElement('div');
        row.className = 'layer';
        row.innerHTML = '<label><input type="checkbox" data-id="' + def.id + '">' + swatch(def.swatch) +
          '<span class="nm">' + esc(def.name) + '</span></label>' +
          '<div class="meta state" hidden></div><div class="extra"></div>' +
          (def.note || def.type === 'arcgis' ? '<div class="meta"><button class="more" type="button">About this layer</button>' +
            '<span class="about" hidden> ' + esc(def.note || '') + '</span></div>' : '');
        row.querySelector('input').addEventListener('change', e => setLayer(def.id, e.target.checked));
        const more = row.querySelector('.more');
        if (more) more.addEventListener('click', () => {
          const a = row.querySelector('.about');
          a.hidden = !a.hidden;
          more.textContent = a.hidden ? 'About this layer' : 'Hide';
          if (!a.hidden && def.type === 'arcgis') loadKey(def, row);
        });
        rowEls[def.id] = row;
        box.appendChild(row);
      });
      root.appendChild(box);
    });
  }
  function rowState(id, text, cls) {
    const el = rowEls[id] && rowEls[id].querySelector('.state');
    if (!el) return;
    el.hidden = !text;
    el.className = 'meta state ' + (cls || '');
    el.textContent = text || '';
  }
  async function loadKey(def, row) {
    if (row.dataset.key) return;
    row.dataset.key = '1';
    try {
      const d = await arc(def.url + '/legend', {});
      const items = [];
      (d.layers || []).filter(l => def.layers.indexOf(l.layerId) >= 0).forEach(l => (l.legend || []).slice(0, 14).forEach(g => {
        items.push('<div><img alt="" width="18" height="18" src="data:' + g.contentType + ';base64,' + g.imageData + '">' +
          esc(g.label || l.layerName) + '</div>');
      }));
      if (items.length) {
        const k = document.createElement('div');
        k.className = 'key';
        k.innerHTML = items.slice(0, 40).join('');
        row.appendChild(k);
      }
    } catch (e) { /* key is optional */ }
  }
  function setLayer(id, want, silent) {
    const def = byId[id];
    if (!def || !H[id]) return;
    if (want) on.add(id); else on.delete(id);
    const cb = rowEls[id].querySelector('input');
    cb.checked = want;
    try { want ? H[id].show() : H[id].hide(); } catch (e) { console.error(id, e); }
    if (!want) rowState(id, '');
    refreshHints();
    updateLegend();
    if (!silent) writeHash();
  }
  function refreshHints() {
    const z = map.getZoom();
    const need = [];
    on.forEach(id => {
      const def = byId[id];
      if (def.minZoom && z < def.minZoom) { rowState(id, 'Zoom in to see this layer', 'hint'); need.push(def.name); }
      else if (rowEls[id].querySelector('.state').classList.contains('hint')) rowState(id, '');
    });
    status(need.length ? 'Zoom in to see: ' + need.join(', ') : '');
  }

  // ------------------------------------------------------------------ ArcGIS server-drawn layers
  // Ground overlays stack in the order they are added, so re-add them bottom to top:
  // aerial photos, then shaded areas (zoning, flood), then lines (parcels, roads).
  const imageStack = [];
  function zOf(def) { return def.z != null ? def.z : def.type === 'image' ? 0 : def.id === 'parcels' ? 9 : /^line:|^dot:/.test(def.swatch || '') ? 7 : 4; }
  function restack(changed) {
    const above = imageStack.filter(e => zOf(e.def) > zOf(changed) && e.overlays().length);
    above.sort((a, b) => zOf(a.def) - zOf(b.def)).forEach(e => e.overlays().forEach(o => { o.setMap(null); o.setMap(map); }));
  }
  function makeImageLayer(def) {
    const parts = [{ url: def.url, layers: def.layers }].concat(def.also || []).map(p => ({ p: p, ov: null, seq: 0 }));
    let visible = false;
    function clear() { parts.forEach(s => { if (s.ov) { s.ov.setMap(null); s.ov = null; } s.seq++; }); }
    function refresh() {
      if (!visible) return;
      if (def.minZoom && map.getZoom() < def.minZoom) { clear(); return; }
      const b = map.getBounds();
      if (!b) return;
      const div = map.getDiv(), pad = 0.12;
      const sw = toMerc(b.getSouthWest().lat(), b.getSouthWest().lng()), ne = toMerc(b.getNorthEast().lat(), b.getNorthEast().lng());
      const dx = (ne[0] - sw[0]) * pad, dy = (ne[1] - sw[1]) * pad;
      const box = [sw[0] - dx, sw[1] - dy, ne[0] + dx, ne[1] + dy];
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      let w = div.clientWidth * (1 + 2 * pad) * dpr, h = div.clientHeight * (1 + 2 * pad) * dpr, dpi = 96 * dpr;
      const k = Math.min(1, 2048 / Math.max(w, h));
      w = Math.round(w * k); h = Math.round(h * k); dpi = Math.round(dpi * k);
      // Some servers refuse to draw when zoomed out past a set scale; asking for a coarser dpi keeps the layer visible.
      const scaleNow = 591657550 / Math.pow(2, map.getZoom());
      if (def.maxScale && scaleNow > def.maxScale) dpi = Math.max(4, Math.floor(dpi * def.maxScale / scaleNow * 0.97));
      const bounds = new google.maps.LatLngBounds(fromMerc(box[0], box[1]), fromMerc(box[2], box[3]));
      const zoomUrl = def.byZoom ? (def.byZoom.find(b => map.getZoom() >= b[0]) || [0, def.url])[1] : null;
      parts.forEach(s => {
        const base = zoomUrl && s.p.url === def.url ? zoomUrl : s.p.url;
        const common = { bbox: box.join(','), bboxSR: 3857, imageSR: 3857, size: w + ',' + h, f: 'image' };
        const url = def.type === 'image'
          ? base + '/exportImage?' + qs(Object.assign(common, def.png ? { format: 'png32', transparent: true } : { format: 'jpgpng' }))
          : base + '/export?' + qs(Object.assign(common, { format: 'png32', transparent: true, dpi: dpi, layers: 'show:' + s.p.layers.join(',') },
            typeof def.layerDefs === 'function' && def.layerDefs() ? { layerDefs: def.layerDefs() } : {}));
        const seq = ++s.seq, img = new Image();
        img.onload = () => {
          if (seq !== s.seq || !visible) return;
          const ov = new google.maps.GroundOverlay(url, bounds, { clickable: false, opacity: def.opacity == null ? (def.type === 'image' ? 1 : 0.85) : def.opacity });
          ov.setMap(map);
          if (s.ov) s.ov.setMap(null);
          s.ov = ov;
          restack(def);
          if (rowEls[def.id].querySelector('.state').classList.contains('warn')) rowState(def.id, '');
        };
        img.onerror = () => { if (seq === s.seq) rowState(def.id, def.failMsg ? def.failMsg() : 'The source for this layer is not responding right now.', 'warn'); };
        img.src = url;
      });
    }
    imageStack.push({ def: def, overlays: () => parts.filter(s => s.ov).map(s => s.ov) });
    return { show() { visible = true; refresh(); }, hide() { visible = false; clear(); }, refresh: refresh };
  }


  // ------------------------------------------------------------------ parcels: our own copy where we have it, NC OneMap live elsewhere
  // data/parcels/index.json lists the counties built by scripts/build_parcels.py. A hosted county keeps working when the state server is down.
  function makeParcelLayer(def) {
    const BASE = 'https://southatlanticsites.github.io/south-atlantic-sight-parcels/', CELL = 0.01;   // data repo, rebuilt quarterly by scripts/build_parcels.py
    let idx = null, idxP = null, visible = false, mt = null;
    const cos = {};
    const getIndex = () => idxP || (idxP = fetch(BASE + 'index.json').then(r => r.json()).then(a => { idx = a; return a; }).catch(() => { idx = []; return idx; }));
    const hostedNames = () => (idx || []).map(c => c.county);
    const inBox = (b, lng, lat, pad) => lng >= b[0] - pad && lng <= b[2] + pad && lat >= b[1] - pad && lat <= b[3] + pad;
    const hitBox = (b, w, s, e, n) => !(e < b[0] || w > b[2] || n < b[1] || s > b[3]);
    const live = makeImageLayer(Object.assign({}, def, {
      layerDefs: () => idx && idx.length ? '1:cntyname NOT IN (' + idx.map(c => "'" + c.county.replace(/'/g, "''") + "'").join(',') + ')' : null,
      failMsg: () => hostedNames().length ? 'The state parcel service is not responding right now. Parcels still show in ' + hostedNames().join(', ') + '.' : 'The source for this layer is not responding right now.'
    }));
    function county(c) {
      const o = cos[c.dir] || (cos[c.dir] = { cells: {}, meta: null, metaP: null });
      o.metaP = o.metaP || fetch(BASE + c.dir + '/meta.json').then(r => r.json()).then(async m => {
        o.has = new Set(m.cells);
        o.big = m.big ? await fetch(BASE + c.dir + '/big.json').then(r => r.json()).catch(() => []) : [];
        o.meta = m; return m;
      }).catch(() => { o.metaP = null; return null; });
      return o;
    }
    const cellG = (c, o, k) => o.cells[k] || (o.cells[k] = fetch(BASE + c.dir + '/g/' + k + '.json').then(r => r.json()).catch(() => { delete o.cells[k]; return []; }));
    // outline strings are encoded at 1e-5 degrees
    function decodeLL(str) {
      const out = []; let i = 0, lat = 0, lng = 0;
      while (i < str.length) {
        for (let k = 0; k < 2; k++) {
          let b, sh = 0, r = 0;
          do { b = str.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20);
          const d = (r & 1) ? ~(r >> 1) : (r >> 1);
          if (k === 0) lat += d; else lng += d;
        }
        out.push([lng / 1e5, lat / 1e5]);
      }
      return out;
    }
    const lngOf = x => x / 256 * 360 - 180, latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 256))) * 180 / Math.PI;
    async function paint(cv, x, y, z) {
      if (z < (def.minZoom || 14)) return;
      await getIndex();
      const sc = Math.pow(2, z), pad = 2 / sc;
      const w = lngOf(x * 256 / sc - pad), e = lngOf((x + 1) * 256 / sc + pad), n = latOf(y * 256 / sc - pad), s = latOf((y + 1) * 256 / sc + pad);
      const jobs = [];
      idx.filter(c => hitBox(c.bounds, w, s, e, n)).forEach(c => {
        const o = county(c);
        jobs.push(o.metaP.then(m => {
          if (!m) return [];
          const keys = [];
          for (let i = Math.floor(w / CELL); i <= Math.floor(e / CELL); i++) for (let j = Math.floor(s / CELL); j <= Math.floor(n / CELL); j++) if (o.has.has(i + '_' + j)) keys.push(i + '_' + j);
          return Promise.all(keys.map(k => cellG(c, o, k))).then(sets => sets.concat([o.big.filter(b => hitBox(b[3], w, s, e, n))]));
        }));
      });
      const sets = (await Promise.all(jobs)).flat();
      if (!visible || !sets.length) return;
      const r = cv.width / 256, ctx = cv.getContext('2d'), seen = new Set();
      ctx.scale(r, r); ctx.lineJoin = 'round';
      ctx.strokeStyle = '#E6399B'; ctx.globalAlpha = 0.95; ctx.lineWidth = z >= 17 ? 1.4 : z >= 16 ? 1.1 : z >= 15 ? 0.9 : 0.7;
      ctx.beginPath();
      sets.forEach(list => list.forEach(en => {
        const key = en[1] + '/' + en[2];
        if (seen.has(key)) return;
        seen.add(key);
        en[0].forEach(str => {
          let i = 0, lat = 0, lng = 0, first = true;
          while (i < str.length) {
            for (let k = 0; k < 2; k++) {
              let b, sh = 0, rr = 0;
              do { b = str.charCodeAt(i++) - 63; rr |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20);
              const d = (rr & 1) ? ~(rr >> 1) : (rr >> 1);
              if (k === 0) lat += d; else lng += d;
            }
            const la = lat / 1e5, ln = lng / 1e5, sn = Math.sin(la * Math.PI / 180);
            const px = ((ln + 180) / 360 * 256) * sc - x * 256, py = ((0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * 256) * sc - y * 256;
            if (first) { ctx.moveTo(px, py); first = false; } else ctx.lineTo(px, py);
          }
          ctx.closePath();
        });
      }));
      ctx.stroke();
    }
    function Tiles() { this.tileSize = new google.maps.Size(256, 256); }
    Tiles.prototype.getTile = function (coord, z, doc) {
      const cv = doc.createElement('canvas'), r = Math.min(2, Math.ceil(window.devicePixelRatio || 1));
      cv.width = cv.height = 256 * r; cv.style.width = cv.style.height = '256px';
      const n = Math.pow(2, z), x = ((coord.x % n) + n) % n;
      paint(cv, x, coord.y, z).catch(() => {});
      return cv;
    };
    Tiles.prototype.releaseTile = function () {};
    const inRings = (lng, lat, rings) => {
      let inside = false;
      rings.forEach(q => { for (let i = 0, j = q.length - 1; i < q.length; j = i++) { if ((q[i][1] > lat) !== (q[j][1] > lat) && lng < (q[j][0] - q[i][0]) * (lat - q[i][1]) / (q[j][1] - q[i][1]) + q[i][0]) inside = !inside; } });
      return inside;
    };
    async function hostedAt(lat, lng) {
      for (const c of (idx || []).filter(c => inBox(c.bounds, lng, lat, 0))) {
        const o = county(c), m = await o.metaP;
        if (!m) continue;
        const k = Math.floor(lng / CELL) + '_' + Math.floor(lat / CELL);
        const here = (o.has.has(k) ? await cellG(c, o, k) : []).concat(o.big.filter(b => inBox(b[3], lng, lat, 0)));
        for (const en of here) {
          const rings = en[0].map(decodeLL);
          if (!inRings(lng, lat, rings)) continue;
          const rows = await fetch(BASE + c.dir + '/a/' + en[1] + '.json').then(r => r.json());
          const q = rows[en[2]];
          if (!q) continue;
          const sm = /^(\d{4})-(\d{2})$/.exec(q[9] || '');
          const a = { parno: q[0], ownname: q[1], siteadd: q[2], scity: q[3], mailadd: q[4], gisacres: q[5], parval: q[6], landval: q[7], improvval: q[8],
            saledate: sm ? Date.UTC(+sm[1], +sm[2] - 1, 1) : null, saledatetx: sm ? '' : q[9], parusedesc: m.uses[q[10]], structyear: q[11], cntyname: m.county, dateLabel: m.dateLabel, transfdate: null,
            price: q[12], pricedate: /^\d{4}-\d{2}$/.test(q[13] || '') ? Date.UTC(+q[13].slice(0, 4), +q[13].slice(5) - 1, 1) : null };
          return { a: a, rings: rings, built: m.built, source: m.source, note: m.note, c: c };
        }
      }
      return null;
    }
    // Most hosted counties come straight from the county (Mike, 2026-12-23; five more 2026-12-30). Those with a live service are asked first on every click; the hosted
    // copy is the fallback. Brunswick's service has no tax values, so those come from the hosted copy. Sampson's own file is from 2025, so it is not asked live. Johnston only posts a download, so its hosted copy (rebuilt weekly from that download) is the county data.
    // Field names must match scripts/county_sources.py.
    const jn = (...v) => v.map(x => String(x == null ? '' : x).trim().replace(/\s+/g, ' ')).filter(Boolean).join(', ');
    const sp = (...v) => jn(...v).replace(/, /g, ' ');
    const okDate = v => { const t = typeof v === 'string' ? Date.parse(v.slice(0, 10)) : v; return typeof t === 'number' && isFinite(t) && t > -2.1e12 && t <= Date.now() + 864e5 ? t : null; };
    const semi = v => String(v || '').replace(/;\s*/g, '; ');
    const usDate = v => { const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(v || '').trim()) || []; return m[3] ? okDate(Date.UTC(+m[3], +m[1] - 1, +m[2])) : null; };
    const priced = (v, d) => +v >= 1000 && d ? { price: +v, pricedate: d } : {};       // under $1,000 is a family or legal transfer, not a sale
    const NHC = 'https://gis.nhcgov.com/server/rest/services/Layers/';
    const COUNTY_LIVE = {
      cumberland: { u: 'https://gis.co.cumberland.nc.us/server/rest/services/Tax/Parcels/MapServer/0', m: p => { const k = okDate(p.PKG_SALE_DATE), l = okDate(p.LAND_SALE_DATE), land = +p.LAND_SALE_PRICE > 0 && l && !(+p.PKG_SALE_PRICE > 0 && k >= l);
        return Object.assign({ parno: p.PIN || p.NAD83_PIN, ownname: semi(p.OWNER), siteadd: p.LOCATION_ADDR, mailadd: jn(p.ADDRESS, p.CITY, p.STATE, p.ZIP), gisacres: p.ACREAGE, parval: p.TOTAL_PROP_VALUE, landval: p.TOTAL_LAND_VALUE_ASSESSED,
          improvval: p.TOTAL_BLDG_VALUE_ASSESSED, saledate: okDate(p.DEED_DATE), dateLabel: 'Last deed', parusedesc: p.LAND_CLASS, structyear: p.YEAR_BUILT }, land ? priced(p.LAND_SALE_PRICE, l) : priced(p.PKG_SALE_PRICE, k)); } },
      pender: { u: 'https://gis.pendercountync.gov/arcgis/rest/services/Energov/MapServer/1', m: p => Object.assign({ parno: p.PIN, ownname: p.NAME, siteadd: p.PROPERTY_ADDRESS, mailadd: jn(p.ADDR, p.CITY, p.STATE, p.ZIP), gisacres: p.CALCACRES,
        parval: p.TOTAL_VALUE, landval: p.LAND_VALUE, improvval: p.BUILDING_VALUE, saledate: okDate(p.DATE) }, priced(p.SALE_PRICE, okDate(p.DATE))) },
      hoke: { u: 'https://maps.hokecounty.org/server/rest/services/Parcels/MapServer/0', m: p => ({ parno: p.TWN_PIN, ownname: jn(p.OWNER_NAME, p.OWNER_NA_1), siteadd: p.PHY_ADDRES, mailadd: jn(p.MAILING_AD, p.MAILING__1, p.CITY, p.STATE_OR_C, p.ZIP_CODE),
        gisacres: p.CAL_ACRES, parval: p.COST_TOTAL, saledate: usDate(p.DEED_DATE2), dateLabel: 'Last deed' }) },
      brunswick: { u: 'https://bcgis.brunswickcountync.gov/arcgis/rest/services/Layers/TaxParcels/MapServer/0', m: p => ({ parno: p.ParcelNumber, ownname: jn(p.Name1, p.Name2), siteadd: sp(String(p.HouseNumber || '').replace(/^0+/, ''), p.StreetDirection, p.StreetName, p.StreetType),
        mailadd: jn(p.Address1, p.Address2, p.Address3, p.City, p.State, p.ZipCode), gisacres: p.CALCAC, saledate: usDate(p.DeedDate), dateLabel: 'Last deed', structyear: p.ActualYearBuilt }) },
      wake: { u: 'https://maps.wake.gov/arcgis/rest/services/Property/Parcels/MapServer/0', m: p => ({ parno: p.PIN_NUM, ownname: p.OWNER, siteadd: p.SITE_ADDRESS, scity: p.CITY_DECODE, mailadd: jn(p.ADDR1, p.ADDR2, p.ADDR3),
        gisacres: p.CALC_AREA, parval: p.TOTAL_VALUE_ASSD, landval: p.LAND_VAL, improvval: p.BLDG_VAL, saledate: okDate(p.SALE_DATE) || okDate(p.DEED_DATE), parusedesc: p.LAND_CLASS_DECODE, structyear: p.YEAR_BUILT }) },
      durham: { u: 'https://webgis2.durhamnc.gov/server/rest/services/PublicServices/Property/MapServer/4', m: p => ({ parno: p.PIN, ownname: semi(p.PROPERTY_OWNER), siteadd: p.LOCATION_ADDR, scity: p.PHYADDR_CITY,
        mailadd: jn(p.OWNER_MAIL_1, p.OWNER_MAIL_2, p.OWNER_MAIL_3, p.OWNER_MAIL_CITY, p.OWNER_MAIL_STATE, p.OWNER_MAIL_ZIP), gisacres: p.CALCULATED_ACRES, parval: p.TOTAL_PROP_VALUE, landval: p.TOTAL_LAND_VALUE_ASSESSED,
        improvval: p.TOTAL_BLDG_VALUE_ASSESSED, saledate: okDate(p.DEED_DATE), dateLabel: 'Last deed', parusedesc: p.LAND_CLASS }) },
      guilford: { u: 'https://gcgis.guilfordcountync.gov/arcgis/rest/services/GISDV/Parcels/MapServer/0', m: p => ({ parno: p.PIN, ownname: semi(p.Owner), siteadd: p.LOCATION_ADDR, mailadd: jn(p.Mail_Address, p.Mail_City, p.Mail_State, p.Mail_Zip),
        gisacres: p.Lot_Size, parval: p.Total_Assessed, landval: p.Total_Land_Value, improvval: p.Total_Building_Value, saledate: okDate(p.DEED_DATE), dateLabel: 'Last deed', parusedesc: p.Property_Type, structyear: p.YEAR_BUILT }) },
      forsyth: { u: 'https://maps.co.forsyth.nc.us/arcgis/rest/services/CAD/CAD_Parcels/MapServer/0', m: p => ({ parno: p.PIN || p.TAXPIN, ownname: jn(p.CURRENTOWNERNAME1, p.CURRENTOWNERNAME2), siteadd: sp(p.PROPERTYADDRESS),
        mailadd: jn(p.CURRENTOWNERADDRESS, p.CURRENTOWNERCITYSTZIP), gisacres: p.CALCULATEDACREAGE, parval: +p.TOTALVALUE || null, saledate: okDate(p.CURRENTDEEDDATE), dateLabel: 'Last deed', structyear: p.RESCOMYRBLT }) },
      new_hanover: { u: NHC + 'Parcels/MapServer/0', own: NHC + 'PropertyOwners/MapServer/0', m: p => ({ parno: p.PIN, ownname: p.OWN1, siteadd: sp(p.ADRNO, p.ADRDIR, p.ADRSTR, p.ADRSUF, p.UNITNO), scity: p.CITYNAME,
        mailadd: jn(p.OWNER_ADDR1 || sp(p.OWNER_NUM, p.OWNER_DIR, p.OWNER_STREET, p.OWNER_STREETTYPE, p.OWNER_UNITNO), p.OWNER_ADDR2, p.OWNER_ADDR3, p.OWNER_CITY, p.OWNER_STATE, p.OWNER_ZIP),
        gisacres: p.lotAcres, parval: p.APRTOT, landval: p.APRLAND, improvval: p.APRBLDG, saledate: okDate(p.SALE_DATE) }) }
    };
    async function ask(url, params) {          // a slow county server must not hold up the click: give up after 8 seconds
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 8000);
      try {
        const d = await fetch(url + '/query?' + qs(Object.assign({ f: 'json' }, params)), { signal: ctl.signal }).then(r => r.json());
        if (d.error) throw new Error(d.error.message);
        return d.features || [];
      } finally { clearTimeout(t); }
    }
    async function countyAt(c, lat, lng, h) {
      const src = COUNTY_LIVE[c.dir];
      const owner = (id, by) => ask(src.own, { where: (by || 'PARID') + "='" + String(id).replace(/'/g, "''") + "'", outFields: '*', returnGeometry: false });
      const guess = src.own && h && h.a.parno ? owner(h.a.parno, 'MAPID').catch(() => []) : null;      // New Hanover answers slowly: ask for outline and owner together
      const f = (await ask(src.u, { geometry: lng + ',' + lat, geometryType: 'esriGeometryPoint', inSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: true, outSR: 4326, geometryPrecision: 6 }))[0];      // no record limit: with one, Wake's server answers "none"
      if (!f) return null;
      let p = f.attributes;
      if (src.own) {
        let o = guess && (await guess)[0];
        if (!o || o.attributes.PARID !== p.PID) o = (await owner(p.PID))[0];
        if (!o) return null;
        p = Object.assign({}, o.attributes, { PIN: p.PIN, lotAcres: p.ACRES });
      }
      const a = Object.assign(src.m(p), { cntyname: c.county });
      const id = v => String(v || '').replace(/-000$/, '');
      if (h && id(h.a.parno) === id(a.parno)) {        // what the county leaves out (land use, Forsyth's land/building split) comes from the hosted copy
        a.parusedesc = a.parusedesc || h.a.parusedesc; a.scity = a.scity || h.a.scity;
        a.siteadd = a.siteadd || h.a.siteadd;
        if (c.dir === 'brunswick') { a.parval = h.a.parval; a.landval = h.a.landval; a.improvval = h.a.improvval; }
        if (a.landval == null && a.improvval == null && Math.round(a.parval) === h.a.parval) { a.landval = h.a.landval; a.improvval = h.a.improvval; }
      }
      return { a: a, geom: f.geometry };
    }
    // one lookup per spot, shared with add-ons that need the outline itself (map/usable.js)
    let last = null;
    function lookup(lat, lng) {
      const k = lat + ',' + lng;
      if (!last || last.k !== k) { const o = last = { k: k, rec: {} }; o.p = identifyAt(lat, lng, o.rec); o.p.catch(() => { if (last === o) last = null; }); setTimeout(() => { if (last === o) last = null; }, 60000); }
      return last;
    }
    async function identifyAt(lat, lng, rec) {
      const seq = state.clickSeq;
      await getIndex();
      const h = await hostedAt(lat, lng);
      const tryLive = h ? (COUNTY_LIVE[h.c.dir] ? [h.c] : []) : (idx || []).filter(c => COUNTY_LIVE[c.dir] && inBox(c.bounds, lng, lat, 0));
      if (h && seq === state.clickSeq) drawParcel({ rings: h.rings });
      if (h) { rec.geom = { rings: h.rings }; rec.a = h.a; }
      const got = (await Promise.all(tryLive.map(c => countyAt(c, lat, lng, h).catch(() => null)))).find(Boolean);
      if (got) {
        if (seq === state.clickSeq) drawParcel(got.geom);
        rec.geom = got.geom; rec.a = got.a;
        return [{ title: 'Parcel', html: parcelHtml(got.a) + '<p class="fineprint">Live from ' + esc(got.a.cntyname) + ' County\'s own parcel records.' + (h && h.note ? ' ' + esc(h.note) : '') + ' Not a survey.</p>' }];
      }
      if (h) {
        return [{ title: 'Parcel', html: parcelHtml(h.a) + '<p class="fineprint">' + (h.source === 'county' ? (h.a.cntyname === 'Sampson' ? 'Parcel lines and owners come from NC OneMap' : 'From ' + esc(h.a.cntyname) + ' County\'s own parcel records') + ', copied to this map on ' + esc(h.built) + '.' + (h.note ? ' ' + esc(h.note) : '') +
          (tryLive.length ? ' The county\'s live service did not answer just now.' : '') : 'Parcel lines and details come from NC OneMap, copied to this map on ' + esc(h.built) + '. Counties send updates to the state about quarterly, so recent sales and lot splits can lag.') + ' Not a survey.</p>' }];
      }
      try {
        const d = await arc(def.url + '/1/query', { geometry: lng + ',' + lat, geometryType: 'esriGeometryPoint', inSR: 4326, spatialRel: 'esriSpatialRelIntersects',
          outFields: '*', returnGeometry: true, outSR: 4326, geometryPrecision: 6, resultRecordCount: 3 });
        const f = (d.features || [])[0];
        if (!f) return [];
        drawParcel(f.geometry); rec.geom = f.geometry; rec.a = f.attributes;
        return [{ title: 'Parcel', html: parcelHtml(f.attributes) }];
      } catch (e) {
        if ((idx || []).some(c => inBox(c.bounds, lng, lat, 0))) return [];   // probably a street inside a hosted county, and the state server is down
        throw e;
      }
    }
    return {
      show() {
        visible = true;
        getIndex().then(() => {
          if (!visible) return;
          if (!mt) mt = new Tiles();
          if (map.overlayMapTypes.getArray().indexOf(mt) < 0) map.overlayMapTypes.push(mt);
          live.show();
        });
      },
      hide() { visible = false; live.hide(); const i = mt ? map.overlayMapTypes.getArray().indexOf(mt) : -1; if (i >= 0) map.overlayMapTypes.removeAt(i); },
      refresh() { if (idx) live.refresh(); },
      geomAt(lat, lng) { const o = lookup(lat, lng); return o.p.then(() => o.rec); },
      identify(lat, lng) { return [{ kind: 'parcel', local: () => lookup(lat, lng).p }]; }
    };
  }

  // ------------------------------------------------------------------ browser-drawn feature layers
  function makeFeatureLayer(def) {
    const data = new google.maps.Data();
    let visible = false, seq = 0;
    if (def.kind === 'polygon') data.setStyle({ fillColor: def.style.fill, fillOpacity: 0.22, strokeColor: def.style.stroke, strokeWeight: 1.5 });
    if (def.kind === 'line') data.setStyle({ strokeColor: def.style.stroke, strokeWeight: def.style.weight || 2, strokeOpacity: 0.9 });
    if (def.by) {   // color by one attribute, e.g. voltage
      const poly = def.kind === 'polygon';
      data.setStyle(f => {
        const c = Object.assign({}, def.style, def.by.styles[f.getProperty(def.by.field)]);
        return poly ? { fillColor: c.fill, fillOpacity: 0.28, strokeColor: c.stroke, strokeWeight: 1.5, zIndex: 1, clickable: !def.spot } : { strokeColor: c.stroke, strokeWeight: c.weight || 2, strokeOpacity: 0.9, zIndex: 5, clickable: !def.spot };
      });
    }
    data.addListener('click', e => {
      const props = {};
      e.feature.forEachProperty((v, k) => { props[k] = v; });
      handleClick(e.latLng, [{ title: def.title || def.name, html: attrTable(props, def.pick) }]);
    });
    async function refresh() {
      if (!visible) return;
      if (def.minZoom && map.getZoom() < def.minZoom) { data.forEach(f => data.remove(f)); return; }
      const b = map.getBounds();
      if (!b) return;
      const my = ++seq, sw = b.getSouthWest(), ne = b.getNorthEast();
      const p = { where: def.where || '1=1', geometry: [sw.lng(), sw.lat(), ne.lng(), ne.lat()].join(','), geometryType: 'esriGeometryEnvelope',
        inSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: def.fields || '*', outSR: 4326, f: 'geojson', resultRecordCount: def.max || 1000 };
      p.maxAllowableOffset = (ne.lng() - sw.lng()) / (def.detail || 1500);
      try {
        const ask = async g => { const d = await fetch(def.url + '/query?' + qs(Object.assign({}, p, g))).then(r => r.json()); if (d.error) throw new Error(d.error.message); return d; };
        let gj = await ask(), cut = (gj.features || []).length >= (def.max || 1000);
        if (my !== seq || !visible) return;
        if (cut && def.split) {      // too many for one answer: ask for each quarter of the view
          const x = [sw.lng(), (sw.lng() + ne.lng()) / 2, ne.lng()], y = [sw.lat(), (sw.lat() + ne.lat()) / 2, ne.lat()], seen = new Set();
          const q = await Promise.all([[0, 0], [1, 0], [0, 1], [1, 1]].map(k => ask({ geometry: [x[k[0]], y[k[1]], x[k[0] + 1], y[k[1] + 1]].join(',') })));
          if (my !== seq || !visible) return;
          cut = q.some(d => (d.features || []).length >= def.max);
          gj = { type: 'FeatureCollection', features: [].concat.apply([], q.map(d => d.features || [])).filter(f => { const id = f.properties.OBJECTID; if (seen.has(id)) return false; seen.add(id); return true; }) };
        }
        data.forEach(f => data.remove(f));
        data.addGeoJson(gj);
        rowState(def.id, cut ? 'Showing the first ' + num((gj.features || []).length) + ' here; zoom in for all.' : '', 'hint');
      } catch (e) {
        if (my === seq) rowState(def.id, 'The source for this layer is not responding right now.', 'warn');
      }
    }
    const layer = { show() { visible = true; data.setMap(map); refresh(); }, hide() { visible = false; seq++; data.setMap(null); }, refresh: refresh };
    if (def.spot === 'easement') layer.identify = (lat, lng) => [{ local: () => easementsAt(def, lat, lng) }];
    return layer;
  }
  // Transmission easements at a clicked spot: every recorded one there, or whether one is close by.
  async function easementsAt(def, lat, lng) {
    const box = ft => { const y = ft / 364567, x = y / Math.cos(lat * Math.PI / 180); return [lng - x, lat - y, lng + x, lat + y].join(','); };  // Duke's server refuses distance searches
    const ask = ft => arc(def.url + '/query', Object.assign({ geometry: lng + ',' + lat, geometryType: 'esriGeometryPoint', inSR: 4326, spatialRel: 'esriSpatialRelIntersects',
      outFields: 'County,DeedPlatBook,PageNumber,InstrumentNumber,Service', returnGeometry: false, resultRecordCount: 50 }, ft ? { geometry: box(ft), geometryType: 'esriGeometryEnvelope' } : {})).then(d => (d.features || []).map(f => f.attributes));
    const foot = '<p class="fineprint">From Duke Energy, for general information only. Confirm with a survey and title work.</p>';
    const kinds = l => Array.from(new Set(l.map(a => a.Service === 'Gas' ? 'natural gas' : 'electric'))).join(' and ');
    const here = await ask(0);
    if (!here.length) {
      const near = await ask(300);
      return [{ title: 'Transmission easement', html: '<p>' + (near.length ? 'None mapped at this exact spot, but there is ' + (/^electric/.test(kinds(near)) ? 'an ' : 'a ') + kinds(near) + ' transmission easement within about 300 feet.' : 'No Duke Energy transmission easement mapped within about 300 feet.') + '</p>' + foot }];
    }
    const deeds = Array.from(new Set(here.map(a => {
      const ref = [a.DeedPlatBook ? 'Book ' + a.DeedPlatBook + (a.PageNumber ? ', page ' + a.PageNumber : '') : '', a.InstrumentNumber ? 'Instrument ' + a.InstrumentNumber : ''].filter(Boolean).join(', ');
      return ref ? ref + (a.County ? ' (' + a.County.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()) + ' County)' : '') : '';
    }).filter(Boolean)));
    return [{ title: 'Transmission easement', html: '<dl><dt>Type</dt><dd>' + esc(label(kinds(here))) + '</dd><dt>Recorded at</dt><dd>' + (deeds.length ? deeds.slice(0, 8).map(esc).join('<br>') : 'Not listed by Duke') + '</dd></dl>' + foot }];
  }

  // ------------------------------------------------------------------ local line layers (county downloads cut into grid cells)
  // Each cell file holds [code, encoded polyline] pairs; tiles are drawn on canvas, so tens of thousands of lines stay fast.
  function decodeLine(s) {
    const out = [];
    let i = 0, lat = 0, lng = 0;
    while (i < s.length) {
      for (let k = 0; k < 2; k++) {
        let b, sh = 0, r = 0;
        do { b = s.charCodeAt(i++) - 63; r |= (b & 0x1f) << sh; sh += 5; } while (b >= 0x20);
        const d = (r & 1) ? ~(r >> 1) : (r >> 1);
        if (k === 0) lat += d; else lng += d;
      }
      const la = lat / 1e6, ln = lng / 1e6, sn = Math.sin(la * Math.PI / 180);
      out.push((ln + 180) / 360 * 256, (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * 256);
    }
    return Float64Array.from(out);
  }
  function worldPx(lat, lng) {
    const sn = Math.sin(lat * Math.PI / 180);
    return [(lng + 180) / 360 * 256, (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * 256];
  }
  function segDist(px, py, a, i) {
    const x1 = a[i], y1 = a[i + 1], x2 = a[i + 2], y2 = a[i + 3], dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
    let t = L ? ((px - x1) * dx + (py - y1) * dy) / L : 0;
    t = Math.max(0, Math.min(1, t));
    const ex = x1 + t * dx - px, ey = y1 + t * dy - py;
    return Math.sqrt(ex * ex + ey * ey);
  }
  function makeGridLayer(def) {
    let meta = null, metaP = null, mt = null, visible = false;
    const cache = {};
    const getMeta = () => metaP || (metaP = fetch(def.grid + '/meta.json').then(r => r.json()).then(m => { meta = m; meta.has = new Set(m.cells); return m; }));
    const cell = k => cache[k] || (cache[k] = fetch(def.grid + '/' + k + '.json').then(r => r.json()).then(a => a.map(x => Array.isArray(x[1]) ? { c: x[0], r: x[1].map(decodeLine), n: x[2] || '' } : { c: x[0], p: decodeLine(x[1]), n: x[2] || '' })).catch(() => []));
    function cellsIn(w, s, e, n) {
      const c = meta.cell, out = [];
      for (let i = Math.floor(w / c); i <= Math.floor(e / c); i++)
        for (let j = Math.floor(s / c); j <= Math.floor(n / c); j++) if (meta.has.has(i + '_' + j)) out.push(i + '_' + j);
      return out;
    }
    const lngOf = x => x / 256 * 360 - 180, latOf = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 256))) * 180 / Math.PI;
    async function paint(cv, x, y, z) {
      if ((def.minZoom && z < def.minZoom) || (def.maxZoom && z > def.maxZoom)) return;
      await getMeta();
      const sc = Math.pow(2, z), pad = 4 / sc;
      const wx0 = x * 256 / sc - pad, wy0 = y * 256 / sc - pad, wx1 = (x + 1) * 256 / sc + pad, wy1 = (y + 1) * 256 / sc + pad;
      const keys = cellsIn(lngOf(wx0), latOf(wy1), lngOf(wx1), latOf(wy0));
      if (!keys.length) return;
      const sets = await Promise.all(keys.map(cell));
      if (!visible) return;
      const r = cv.width / 256, ctx = cv.getContext('2d');
      ctx.scale(r, r); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const labels = [];
      sets.forEach(lines => lines.forEach(L => {
        const st = GRID_STYLE[def.render].call({ meta: meta }, L.c, z);
        if (!st) return;
        if (L.r) {
          ctx.beginPath();
          L.r.forEach(q => { for (let i = 0; i < q.length; i += 2) { const px = q[i] * sc - x * 256, py = q[i + 1] * sc - y * 256; i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); } ctx.closePath(); });
          ctx.globalAlpha = st.alpha == null ? 0.45 : st.alpha; ctx.fillStyle = st.fill; ctx.fill('evenodd');
          return;
        }
        const p = L.p;
        ctx.beginPath();
        for (let i = 0; i < p.length; i += 2) {
          const px = (p[i] * sc - x * 256), py = (p[i + 1] * sc - y * 256);
          i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
        }
        ctx.strokeStyle = st.color; ctx.lineWidth = st.width; ctx.globalAlpha = st.alpha == null ? 0.9 : st.alpha;
        ctx.setLineDash(st.dash || []);
        ctx.stroke();
        if (st.label && st.along) {        // label wherever the line crosses this tile, not only at its midpoint
          const spots = [];
          for (let i = 0; i + 3 < p.length; i += 2) {
            const ax = p[i] * sc - x * 256, ay = p[i + 1] * sc - y * 256, bx = p[i + 2] * sc - x * 256, by = p[i + 3] * sc - y * 256;
            if (Math.max(ax, bx) < 0 || Math.min(ax, bx) > 256 || Math.max(ay, by) < 0 || Math.min(ay, by) > 256) continue;
            const k = Math.min(200, Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 16)));
            for (let q = 0; q < k; q++) {
              const lx = ax + (bx - ax) * (q + 0.5) / k, ly = ay + (by - ay) * (q + 0.5) / k;
              if (lx > 24 && lx < 232 && ly > 10 && ly < 246) spots.push([lx, ly]);
            }
          }
          if (spots.length) { const m = spots[Math.floor(spots.length / 2)]; labels.push([st.label, m[0], m[1], st.labelColor || st.color, st.rank || 0]); }
        } else if (st.label && p.length >= 8) {
          const m = Math.floor(p.length / 4) * 2, lx = p[m] * sc - x * 256, ly = p[m + 1] * sc - y * 256;
          if (lx > 18 && lx < 238 && ly > 10 && ly < 246) labels.push([st.label, lx, ly, st.color]);
        }
      }));
      ctx.globalAlpha = 1; ctx.setLineDash([]);
      ctx.font = '600 10px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const placed = [];
      labels.sort((a, b) => (b[4] || 0) - (a[4] || 0));
      labels.forEach(l => {
        if (l[4] != null) { if (placed.some(q => Math.abs(q[1] - l[1]) < 46 && Math.abs(q[2] - l[2]) < 14)) return; placed.push(l); }
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText(l[0], l[1], l[2]); ctx.fillStyle = l[3]; ctx.fillText(l[0], l[1], l[2]);
      });
    }
    function Tiles() { this.tileSize = new google.maps.Size(256, 256); }
    Tiles.prototype.getTile = function (coord, z, doc) {
      const cv = doc.createElement('canvas'), r = Math.min(2, Math.ceil(window.devicePixelRatio || 1));
      cv.width = cv.height = 256 * r; cv.style.width = cv.style.height = '256px';
      const n = Math.pow(2, z), x = ((coord.x % n) + n) % n;
      paint(cv, x, coord.y, z).catch(() => {});
      return cv;
    };
    Tiles.prototype.releaseTile = function () {};
    // Nearest line to a spot, searching out to `reach` degrees; distance returned in feet.
    async function nearest(lat, lng, reach) {
      await getMeta();
      const sets = await Promise.all(cellsIn(lng - reach, lat - reach, lng + reach, lat + reach).map(cell));
      const [px, py] = worldPx(lat, lng);
      let best = null;
      const roads = {};
      sets.forEach(lines => lines.forEach(L => {
        if (def.hitFilter && !def.hitFilter(L.c)) return;
        const consider = d => {
          if (!best || d < best.d) best = { d: d, c: L.c, n: L.n, area: !!L.r };
          if (def.byName && L.n && (!roads[L.n] || d < roads[L.n].d)) roads[L.n] = { d: d, c: L.c, n: L.n };
        };
        if (L.r) {
          let inside = false;
          L.r.forEach(q => { for (let i = 0, j = q.length - 2; i < q.length; j = i, i += 2) { if ((q[i + 1] > py) !== (q[j + 1] > py) && px < (q[j] - q[i]) * (py - q[i + 1]) / (q[j + 1] - q[i + 1]) + q[i]) inside = !inside; } });
          if (inside) { consider(0); return; }
          L.r.forEach(q => { for (let i = 0; i + 3 < q.length; i += 2) consider(segDist(px, py, q, i)); });
          return;
        }
        for (let i = 0; i + 3 < L.p.length; i += 2) consider(segDist(px, py, L.p, i));
      }));
      if (!best) return null;
      const toFt = (40075016.686 / 256) * Math.cos(lat * Math.PI / 180) * 3.28084;
      best.ft = best.d * toFt;
      if (def.byName) best.others = Object.values(roads).filter(q => q.n !== best.n).map(q => Object.assign(q, { ft: q.d * toFt })).sort((a, b) => a.ft - b.ft);
      return best;
    }
    return {
      show() {
        visible = true;
        getMeta().catch(() => rowState(def.id, 'This layer could not be loaded.', 'warn'));
        if (!mt) mt = new Tiles();
        if (map.overlayMapTypes.getArray().indexOf(mt) < 0) map.overlayMapTypes.push(mt);
      },
      hide() { visible = false; const i = map.overlayMapTypes.getArray().indexOf(mt); if (i >= 0) map.overlayMapTypes.removeAt(i); },
      refresh() {},
      nearest: nearest,
      meta: () => meta,
      identify(lat, lng) {
        if (meta && meta.bounds && (lng < meta.bounds[0] - 0.05 || lng > meta.bounds[2] + 0.05 || lat < meta.bounds[1] - 0.05 || lat > meta.bounds[3] + 0.05)) return null;
        return [{ local: async () => {
          const mpp = 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, map.getZoom()) * 3.28084;
          const b = await nearest(lat, lng, def.reach || 0.005);
          return GRID_DESCRIBE[def.render](b, meta, mpp);
        } }];
      }
    };
  }
  // A statewide grid with a light copy for zoomed-out views and the full one from `split` up.
  function makeTwoScaleGrid(def) {
    const far = makeGridLayer(Object.assign({}, def, { grid: def.overview, maxZoom: def.split - 1 }));
    const near = makeGridLayer(Object.assign({}, def, { minZoom: def.split }));
    return {
      show() { far.show(); near.show(); },
      hide() { far.hide(); near.hide(); },
      refresh() {},
      identify(lat, lng) { return map.getZoom() < def.split ? null : near.identify(lat, lng); }
    };
  }
  // One color per 5,000 vehicles a day; the last one covers 50,000 and up.
  const VOLUME_STEP = 5000;
  const VOLUME = ['#9CA3AF', '#2DB5A0', '#4CAF3A', '#A9BF1C', '#F2C200', '#F79A0E', '#F0641E', '#DC2626', '#B5124F', '#86198F', '#4C1D95'];
  const plural = (n, w) => num(n) + ' ' + w + (Math.round(n) === 1 ? '' : 's');
  const GRID_STYLE = {
    volume(c, z) {
      const v = c[0], ramp = c[2] === 8;
      if ((ramp && z < 13) || (z <= 8 && v < 10000)) return null;
      const k = Math.min(VOLUME.length - 1, Math.floor(v / VOLUME_STEP));
      const w = (1.6 + 0.26 * k) * (z >= 15 ? 1.5 : z >= 13 ? 1.2 : z >= 11 ? 0.9 : 0.6) * (ramp ? 0.6 : 1);
      const named = !ramp || z >= 16;
      return { color: VOLUME[k], width: w, alpha: 0.85, along: true, labelColor: '#111827', rank: v,
        label: named && (z >= 14 || (z === 13 && v >= 5000) || (z === 12 && v >= 15000)) ? num(v) : '' };
    },
    water(c, z) {
      const p = this.meta.props[c] || [], d = p[1] || 6;
      return { color: '#2563EB', width: (d >= 16 ? 3.6 : d >= 8 ? 2.6 : 1.6) * (z >= 16 ? 1.3 : 1), alpha: 0.85 };
    },
    sewer(c, z) {
      const p = this.meta.props[c] || [], t = p[0] || '', d = p[1] || 8;
      const w = (d <= 8 ? 1.6 : d <= 15 ? 2.6 : 3.6) * (z >= 16 ? 1.3 : 1);
      if (/Force/.test(t)) return { color: '#C2410C', width: w, dash: [6, 4] };
      if (/Gravity/.test(t)) return { color: '#15803D', width: w };
      return { color: '#9CA3AF', width: 1.2, dash: [2, 4], alpha: 0.8 };
    },
    hydro(c, z) {
      if (c >= 10) return { fill: { 12: '#14B8A6', 14: '#60A5FA' }[c] || '#3B82F6', alpha: c === 12 ? 0.28 : c === 14 ? 0.2 : 0.45 };
      const w = z >= 15 ? 1.6 : z >= 13 ? 1.2 : 0.9;
      return [{ color: '#1D4ED8', width: w + 0.3 }, { color: '#2563EB', width: w, dash: [6, 3] }, { color: '#60A5FA', width: w * 0.8, dash: [2, 3] },
        { color: '#2563EB', width: w }, { color: '#0E7490', width: w }, { color: '#1D4ED8', width: w, alpha: 0.5 }][c];
    },
  };
  const GRID_DESCRIBE = {
    volume(b, meta, mpp) {
      if (!b) return null;
      const far = ft => ft <= Math.max(40, 10 * mpp) ? 'at this spot' : 'about ' + num(Math.max(10, Math.round(ft / 10) * 10)) + ' feet away';
      const trucks = b.c[1] ? '<dt>Trucks</dt><dd>' + num(b.c[1]) + ' a day (' + Math.round(b.c[1] / b.c[0] * 100) + '%)</dd>' : '';
      const also = (b.others || []).filter(o => o.ft <= Math.max(500, b.ft + 300)).slice(0, 3);
      return [{ title: 'Traffic volume (' + meta.year + ')', html: '<p class="lead">' + num(b.c[0]) + ' vehicles a day</p>' +
        '<p class="sublead">' + esc(b.n || 'Unnamed road') + ', ' + far(b.ft) + '</p>' +
        (trucks || also.length ? '<dl>' + trucks + also.map(o => '<dt>' + esc(o.n) + '</dt><dd>' + num(o.c[0]) + ' a day, ' + far(o.ft) + '</dd>').join('') + '</dl>' : '') +
        '<p class="fineprint">NCDOT annual average for the whole road segment, both directions combined. An estimate, not a count taken at this driveway. Roads without a line have no published volume.</p>' }];
    },
    sewer(b, meta, mpp) {
      if (!b) return [{ title: 'County sewer', html: '<p class="sublead">No Johnston County Public Utilities sewer line within about half a mile.</p><p class="fineprint">Towns such as Smithfield, Clayton, Selma and Benson run their own systems, which are not in this layer.</p>' }];
      const p = meta.props[b.c], on = b.ft <= Math.max(12, 10 * mpp);
      const rows = meta.fields.map((f, i) => p[i] != null && p[i] !== '' ? '<dt>' + esc(f) + '</dt><dd>' + esc(p[i]) + '</dd>' : '').join('');
      return [{ title: on ? 'County sewer line' : 'Nearest county sewer line', html: '<p class="lead">' + esc((p[1] ? p[1] + '-inch ' : '') + (p[0] || 'Sewer line').toLowerCase()) + '</p>' +
        '<p class="sublead">' + (on ? 'At this spot' : 'About ' + plural(Math.round(b.ft / 10) * 10, 'foot').replace('foots', 'feet') + ' away, straight line') + '</p><dl>' + rows + '</dl>' +
        '<p class="fineprint">Johnston County Public Utilities sewer map. Capacity, depth and permission to connect have to be confirmed with the county. Town-owned systems are not shown.</p>' }];
    },
    hydro(b, meta, mpp) {
      if (!b) return null;
      const on = b.d === 0 || b.ft <= Math.max(12, 10 * mpp);
      const kind = b.area ? meta.areaKinds[b.c] : meta.lineKinds[b.c];
      return [{ title: on ? 'Mapped water feature' : 'Nearest mapped stream or water body', html: '<p class="lead">' + esc(b.n || kind) + '</p>' +
        '<p class="sublead">' + (b.n ? esc(kind) + ', ' : '') + (on ? (b.area && b.d === 0 ? 'this spot is in it' : 'at this spot') : 'about ' + num(Math.round(b.ft / 10) * 10) + ' feet away') + '</p>' +
        '<p class="fineprint">USGS National Hydrography Dataset, high resolution (last release, 2023). Stream buffer rules apply in the Neuse, Tar-Pamlico, Jordan Lake, Catawba, Randleman and Goose Creek basins, and many towns add their own; perennial and intermittent streams usually count. NCDEQ or the local planning office makes the call on site.</p>' }];
    }
  };

  // ------------------------------------------------------------------ Johnston County school attendance zones
  const SZ_COLORS = ['#BFDBFE', '#FDE68A', '#BBF7D0', '#FBCFE8', '#DDD6FE', '#FED7AA', '#A5F3FC', '#FECACA', '#D9F99D', '#E9D5FF', '#FEF08A', '#C7D2FE'];
  const sz = { data: null, gj: null, level: 'Elementary', load: null };
  function inRing(x, y, ring) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  function inGeom(lng, lat, g) {
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    return polys.some(p => inRing(lng, lat, p[0]) && !p.slice(1).some(h => inRing(lng, lat, h)));
  }
  function szStyle() {
    const names = sz.gj.features.filter(f => f.properties.l === sz.level).map(f => f.properties.n).sort();
    sz.data.setStyle(f => {
      const mine = f.getProperty('l') === sz.level;
      return { visible: mine, clickable: false, fillColor: SZ_COLORS[names.indexOf(f.getProperty('n')) % SZ_COLORS.length], fillOpacity: 0.32, strokeColor: '#1E3A8A', strokeWeight: 1.6, strokeOpacity: 0.85 };
    });
  }
  H['jc-schoolzones'] = {
    show() {
      const row = rowEls['jc-schoolzones'].querySelector('.extra');
      if (!row.innerHTML) {
        row.innerHTML = '<div class="sub"><label class="sr" for="sz-level">Show zones for</label><select id="sz-level">' +
          ['Elementary', 'Middle', 'High'].map(k => '<option>' + k + '</option>').join('') + '</select></div>';
        row.querySelector('select').addEventListener('change', e => { sz.level = e.target.value; if (sz.data) szStyle(); });
      }
      row.hidden = false;
      if (!sz.data) {
        sz.data = new google.maps.Data();
        sz.load = fetch('data/joco/school_zones.geojson').then(r => r.json()).then(gj => { sz.gj = gj; sz.data.addGeoJson(gj); szStyle(); })
          .catch(() => rowState('jc-schoolzones', 'School zones could not be loaded.', 'warn'));
      }
      sz.data.setMap(map);
    },
    hide() { if (sz.data) sz.data.setMap(null); rowEls['jc-schoolzones'].querySelector('.extra').hidden = true; },
    refresh() {},
    identify(lat, lng) {
      return [{ local: async () => {
        await sz.load;
        const hit = {};
        (sz.gj ? sz.gj.features : []).forEach(f => { if (inGeom(lng, lat, f.geometry)) hit[f.properties.l] = f.properties.n; });
        if (!Object.keys(hit).length) return null;
        return [{ title: 'Assigned schools (Johnston County)', html: '<dl>' + ['Elementary', 'Middle', 'High'].map(l => hit[l] ? '<dt>' + l + '</dt><dd>' + esc(hit[l]) + '</dd>' : '').join('') + '</dl>' +
          '<p class="fineprint">Johnston County Public Schools attendance zones from the county GIS site. Zones are redrawn when new schools open; confirm with the district.</p>' }];
      } }];
    }
  };

  // Ground elevation from North Carolina's statewide LiDAR elevation model (3-foot grid, feet above sea level).
  async function elevationAt(lat, lng) {
    const svc = 'https://services.nconemap.gov/secure/rest/services/Elevation/DEM03/ImageServer';
    const g = JSON.stringify({ x: lng, y: lat, spatialReference: { wkid: 4326 } });
    const [px, cat] = await Promise.all([
      arc(svc + '/identify', { geometry: g, geometryType: 'esriGeometryPoint', returnCatalogItems: false, returnGeometry: false }),
      arc(svc + '/query', { geometry: lng + ',' + lat, geometryType: 'esriGeometryPoint', inSR: 4326, spatialRel: 'esriSpatialRelIntersects', where: 'maxps <= 500', outFields: 'name', returnGeometry: false }).catch(() => null)]);
    const v = parseFloat(px && px.value);
    if (!isFinite(v)) return null;
    const src = cat && cat.features && cat.features[0] ? cat.features[0].attributes.name : '';
    const yr = (/(20\d\d)/.exec(src) || [])[1];
    return [{ title: 'Ground elevation', html: '<p class="lead">' + num(v) + ' ft above sea level</p><p class="sublead">North Carolina LiDAR, bare ground' + (yr ? ', ' + yr + ' flight' : '') + '</p>' +
      '<p class="fineprint">From NC OneMap\'s statewide 3-foot elevation model. Grading after the flight is not reflected. Use for screening; a survey governs.</p>' }];
  }
  // ------------------------------------------------------------------ attribute display
  const SKIP = /^(objectid|objectid_1|fid|gfid|shape|globalid|shape[._].*|st_area.*|st_length.*|created_.*|last_edited.*|editor|.*\.objectid|.*\.shape)$/i;
  function label(k, aliases) {
    let s = (aliases && aliases[k] && aliases[k] !== k) ? aliases[k] : k;
    s = s.split('.').pop().replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim();
    return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  }
  function value(k, v, types) {
    if (v == null || v === '' || v === ' ') return null;
    const t = types && types[k];
    if (t === 'esriFieldTypeDate' && typeof v === 'number') return new Date(v).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
    if (k === 'SFHA_TF') return (v === 'T' || v === 1) ? 'Yes' : 'No';
    if (typeof v === 'number') {
      if (v <= -9999) return null;
      if (/cost|val$|value|price/i.test(k)) return money(v);
      if (/year/i.test(k)) return String(v);
      return Number.isInteger(v) ? num(v) : String(Math.round(v * 100) / 100);
    }
    const s = String(v).trim();
    if (/^https?:\/\//i.test(s)) return '<a href="' + esc(s) + '" target="_blank" rel="noopener">Open link</a>';
    return esc(s);
  }
  function attrTable(a, pick, aliases, types) {
    const keys = pick ? pick.map(k => Array.isArray(k) ? k : [k, null]).filter(k => k[0] in a) : Object.keys(a).filter(k => !SKIP.test(k)).map(k => [k, null]);
    const rows = [];
    keys.slice(0, 16).forEach(k => { const v = value(k[0], a[k[0]], types); if (v != null) rows.push('<dt>' + esc(k[1] || label(k[0], aliases)) + '</dt><dd>' + v + '</dd>'); });
    if (!rows.length && pick) return attrTable(a, null, aliases, types);
    return rows.length ? '<dl>' + rows.join('') + '</dl>' : '<p class="fineprint">No details published for this feature.</p>';
  }
  function parcelHtml(a) {
    const site = [a.siteadd, a.scity].filter(Boolean).join(', ');
    const mail = [a.mailadd, a.mcity, a.mstate, a.mzip].filter(Boolean).join(', ');
    const rows = [];
    const add = (k, v) => { if (v != null && v !== '' && v !== 0) rows.push('<dt>' + k + '</dt><dd>' + v + '</dd>'); };
    add('Parcel ID', esc(a.parno || a.nparno || ''));
    add('Acres', a.gisacres ? (Math.round(a.gisacres * 100) / 100).toLocaleString('en-US') + ' (mapped)' : null);
    add('Assessed value', a.parval ? money(a.parval) : null);
    add('Land value', a.landval ? money(a.landval) : null);
    add('Building value', a.improvval ? money(a.improvval) : null);
    add(a.dateLabel || 'Last sale', a.saledate ? new Date(a.saledate).toLocaleDateString('en-US', { year: 'numeric', month: 'short', timeZone: 'UTC' }) : esc(a.saledatetx || ''));
    if (window.SIGHT_STAFF) add('Last recorded price', a.price ? money(a.price) + (a.pricedate ? ' (' + new Date(a.pricedate).toLocaleDateString('en-US', { year: 'numeric', month: 'short', timeZone: 'UTC' }) + ')' : '') : null);
    add('Land use', esc(a.parusedesc || ''));
    add('Year built', a.structyear ? String(a.structyear) : null);
    add('Owner mailing', esc(mail));
    add('County', esc(a.cntyname || ''));
    add('State copy updated', a.transfdate ? new Date(a.transfdate).toLocaleDateString('en-US', { year: 'numeric', month: 'short', timeZone: 'UTC' }) : null);
    return '<p class="lead">' + esc(a.ownname || 'Owner not listed') + '</p><p class="sublead">' + esc(site || 'No site address on file') + '</p><dl>' + rows.join('') + '</dl>';
  }

  // ------------------------------------------------------------------ click: what is at this spot
  function envelope(latLng, px) {
    const lat = latLng.lat(), lng = latLng.lng();
    const mpp = 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, map.getZoom());
    const d = Math.max(px, 0.5) * mpp, dLat = d / 111320, dLng = d / (111320 * Math.cos(lat * Math.PI / 180));
    return [lng - dLng, lat - dLat, lng + dLng, lat + dLat].join(',');
  }
  function clearParcel() { parcelShapes.forEach(s => s.setMap(null)); parcelShapes = []; }
  function drawParcel(geom) {
    clearParcel();
    if (!geom || !geom.rings) return;
    parcelShapes.push(new google.maps.Polygon({ map: map, clickable: false, strokeColor: '#00E5FF', strokeWeight: 3, fillColor: '#00E5FF', fillOpacity: 0.12,
      paths: geom.rings.map(r => r.map(p => ({ lat: p[1], lng: p[0] }))) }));
  }
  function setPin(latLng) {
    if (pin) pin.setMap(null);
    pin = new HtmlMarker({ lat: latLng.lat(), lng: latLng.lng() }, 'mk-pin', '', null, 'Selected spot');
  }
  async function handleClick(latLng, extra) {
    if (state.measure) { measureAdd(latLng); return; }
    const seq = ++state.clickSeq, lat = latLng.lat(), lng = latLng.lng();
    setPin(latLng);
    showTab('here');
    const pane = $('#tab-here');
    const gm = 'https://www.google.com/maps/search/?api=1&query=' + lat.toFixed(6) + ',' + lng.toFixed(6);
    const sv = 'https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=' + lat.toFixed(6) + ',' + lng.toFixed(6);
    pane.innerHTML = '<div class="spot-head"><h2 id="spot-title">This spot</h2><p>' + lat.toFixed(5) + ', ' + lng.toFixed(5) +
      ' &nbsp;<a href="' + gm + '" target="_blank" rel="noopener">Google Maps</a> &nbsp;<a href="' + sv + '" target="_blank" rel="noopener">Street View</a></p></div>' +
      (window.SIGHT_HOOKS ? '<div id="spot-collab"></div>' : '') +
      '<div id="spot-secs"></div><div id="spot-rings" class="sec"><h3>People within 1, 3 and 5 miles</h3><p class="loading">Adding up the area…</p></div>';
    const secs = $('#spot-secs');
    const addSec = (title, html) => { if (seq !== state.clickSeq) return; const d = document.createElement('div'); d.className = 'sec'; d.innerHTML = '<h3>' + esc(title) + '</h3>' + html; secs.appendChild(d); };
    (extra || []).forEach(x => addSec(x.title, x.html));
    const address = geocoder.geocode({ location: latLng }).then(r => {
      const a = r.results && r.results[0] ? r.results[0].formatted_address.replace(/, USA$/, '') : '';
      if (seq === state.clickSeq && a) $('#spot-title').textContent = a;
      return a;
    }).catch(() => '');
    // Add-on pages (e.g. the Culver's team map) can put their own box at the top of "This spot".
    (window.SIGHT_HOOKS || []).forEach(fn => {
      try { fn({ lat: lat, lng: lng, el: $('#spot-collab'), address: address, current: () => seq === state.clickSeq }); } catch (e) { console.error(e); }
    });

    const tasks = [];
    let sawParcelLayer = false;
    const lost = '<p class="fineprint">This source did not answer. Click again in a moment.</p>';
    on.forEach(id => {
      const def = byId[id];
      if (def.minZoom && map.getZoom() < def.minZoom && id !== 'parcels') return;
      const idfs = def.identify || (H[id].identify ? H[id].identify(lat, lng) : null);
      if (!idfs || !idfs.length) return;
      // one placeholder per layer so slow sources show that they are still working
      const hold = document.createElement('div');
      hold.className = 'sec';
      hold.innerHTML = '<h3>' + esc(def.name) + '</h3><p class="loading">Looking this up…</p>';
      secs.appendChild(hold);
      let found = 0, failed = false;
      const put = (title, html) => { if (seq !== state.clickSeq) return; found++; const d = document.createElement('div'); d.className = 'sec'; d.innerHTML = '<h3>' + esc(title) + '</h3>' + html; secs.insertBefore(d, hold); };
      const jobs = idfs.map(idf => {
        if (idf.kind === 'parcel') sawParcelLayer = true;
        if (idf.local) return idf.local().then(rs => (rs || []).forEach(r => put(r.title, r.html)));
        if (idf.service) {             // one request for every sub-layer of the service
          const b = map.getBounds(), div = map.getDiv();
          const ask = tol => arc((idf.url || def.url) + '/identify', { geometry: lng + ',' + lat, geometryType: 'esriGeometryPoint', sr: 4326, layers: 'all:' + (idf.layers || def.layers).join(','), tolerance: tol,
            mapExtent: [b.getSouthWest().lng(), b.getSouthWest().lat(), b.getNorthEast().lng(), b.getNorthEast().lat()].join(','),
            imageDisplay: div.clientWidth + ',' + div.clientHeight + ',96', returnGeometry: false });
          const first = idf.src ? 0 : (idf.tol || 1);
          return ask(first).then(d => (d.results && d.results.length) || !idf.src ? d : ask(4)).then(d => {
            const seen = {};
            (d.results || []).forEach(r => {
              if (seen[r.layerName] || Object.keys(seen).length >= 3) return;   // one answer per sub-layer
              seen[r.layerName] = 1;
              const a = {};
              Object.keys(r.attributes).forEach(k => { if (r.attributes[k] !== 'Null' && r.attributes[k] !== '') a[k] = r.attributes[k]; });
              put(idf.src ? idf.title + ' (' + r.layerName + ')' : (r.layerName || idf.title), attrTable(a, idf.pick) + (idf.foot || ''));
            });
          });
        }
        const url = idf.url || (def.url + '/' + idf.layer);
        const tol = idf.tol || 1;
        const geom = tol <= 1 ? { geometry: lng + ',' + lat, geometryType: 'esriGeometryPoint' } : { geometry: envelope(latLng, tol), geometryType: 'esriGeometryEnvelope' };
        const base = { inSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: !!idf.geometry, outSR: 4326, geometryPrecision: 6, resultRecordCount: 5 };
        if (idf.src && idf.src.w) base.where = idf.src.w;
        if (idf.noLimit) delete base.resultRecordCount;     // NCDOT's wetlands service never answers a point query that has a record limit
        // Zoning polygons often leave out the street, so widen the search a little when the exact point misses.
        return arc(url + '/query', Object.assign({}, geom, base)).then(d => (d.features && d.features.length) || !idf.src ? d :
          arc(url + '/query', Object.assign({ geometry: envelope(latLng, 5), geometryType: 'esriGeometryEnvelope' }, base))).then(d => {
          if (seq !== state.clickSeq) return;
          const types = {};
          (d.fields || []).forEach(f => { types[f.name] = f.type; });
          const seenZ = {};
          (d.features || []).slice(0, 3).forEach(f => {
            if (idf.src) { const k = zKey(f.attributes, idf.src); if (!k || seenZ[k]) return; seenZ[k] = 1; }
            if (idf.kind === 'parcel') { drawParcel(f.geometry); put('Parcel', parcelHtml(f.attributes)); }
            else put(idf.title, attrTable(f.attributes, idf.pick, d.fieldAliases, types) + (idf.foot || ''));
          });
        });
      });
      tasks.push(Promise.allSettled(jobs).then(rs => {
        failed = rs.some(r => r.status === 'rejected');
        if (seq !== state.clickSeq) return;
        if (failed && !found) hold.innerHTML = '<h3>' + esc(def.name) + '</h3>' + lost; else hold.remove();
      }));
    });
    if (!sawParcelLayer) clearParcel();
    if (on.has('demographics')) demoAt(latLng).then(html => { if (html) addSec('Census block group here', html); });
    Promise.allSettled(tasks).then(() => {
      if (seq !== state.clickSeq) return;
      if (!secs.children.length) secs.innerHTML = '<p class="empty">Nothing from the layers you have on at this spot. Turn on Parcels, zoning or flood zones in the Layers tab, then click again.</p>';
    });
    ringsAt(lat, lng).then(html => { if (seq === state.clickSeq) $('#spot-rings').innerHTML = '<h3>People within 1, 3 and 5 miles</h3>' + html; });
  }

  // ------------------------------------------------------------------ demographics
  const DEMO = {
    d: { name: 'Population density', unit: 'people per sq mi', breaks: [250, 1000, 2000, 4000, 7000], f: num },
    i: { name: 'Median household income', unit: '2025 dollars', breaks: [40000, 55000, 75000, 100000, 140000], f: money },
    wd: { name: 'Daytime workers', unit: 'jobs per sq mi', breaks: [100, 500, 1500, 4000, 10000], f: num, src: '2024 Census LEHD jobs, counted where people work. Large employers can be recorded at one main address.' },
    a: { name: 'Median age', unit: 'years', breaks: [30, 35, 40, 45, 52], f: v => String(v) },
    o: { name: 'Owner-occupied homes', unit: '% of occupied homes', breaks: [30, 50, 65, 80, 90], f: v => v + '%' },
    gr: { name: 'County growth since the census survey', unit: '% population change', breaks: [0, 2, 4, 6, 8], f: v => v + '%' }
  };
  const RAMP = ['#F1EEF6', '#D0D1E6', '#A6BDDB', '#74A9CF', '#2B8CBE', '#045A8D'];
  const EDG = [0, 10e3, 15e3, 20e3, 25e3, 30e3, 35e3, 40e3, 45e3, 50e3, 60e3, 75e3, 100e3, 125e3, 150e3, 200e3, 250e3];
  let BG = null, BGP = null, BGMETA = null, demoData = null, demoLoad = null;
  function loadBG() {
    if (!BGP) BGP = fetch('data/bgpts.json').then(r => r.json()).then(j => { BG = j.rows; BGMETA = j.meta; });
    return BGP;
  }
  // Daytime workers: one point per census block (scripts/build_jobs.py), counted when the block's center is inside the ring.
  let JOBS = null, JOBP = null;
  function loadJobs() {
    if (!JOBP) JOBP = fetch('data/jobs.json').then(r => { if (!r.ok) throw new Error('jobs ' + r.status); return r.json(); }).then(j => {
      let a = 0, b = 0;
      const pts = j.n.map((n, i) => { a += j.la[i]; b += j.lo[i]; return [a / 1e4, b / 1e4, n]; });
      j.big.forEach(x => { pts[x[0]][3] = x[1]; });
      JOBS = { meta: j.meta, pts: pts };
    }).catch(() => { JOBP = null; });
    return JOBP;
  }
  const mi = (la, lo, a, b) => { const dy = (la - a) * 69.0, dx = (lo - b) * 69.172 * Math.cos((la + a) / 2 * Math.PI / 180); return Math.sqrt(dx * dx + dy * dy); };
  function jobRings(la, lo) {
    const R = [1, 3, 5], t = [0, 0, 0], top = [null, null, null];
    for (const p of JOBS.pts) {
      if (Math.abs(p[0] - la) > 0.075) continue;
      const d = mi(la, lo, p[0], p[1]);
      for (let i = 0; i < 3; i++) if (d <= R[i]) { t[i] += p[2]; if (p[3] && (!top[i] || p[2] > top[i][2])) top[i] = p; }
    }
    const k = [0, 1, 2].find(i => top[i] && top[i][2] >= 0.3 * t[i]);
    let note = k == null ? '' : ' About ' + num(Math.round(top[k][2] / 100) * 100) + ' of the workers within ' + R[k] + (k ? ' miles' : ' mile') + ' are recorded at one block, mostly ' + top[k][3] + '. Large employers sometimes list staff at a main address, so confirm it.';
    JOBS.meta.left.forEach(x => { if (mi(la, lo, x[0], x[1]) <= 5) note += ' Leaves out ' + num(x[2]) + ' jobs listed at a ' + x[3] + '.'; });
    return { t: t, note: note };
  }
  // Area-weighted ring totals: each block group is treated as a circle of its land area (same method as the Lidl map).
  function ringStats(la, lo, R, aged) {
    let P = 0, Hh = 0; const bins = new Array(16).fill(0);
    for (const r of BG) {
      const dy = (la - r[0]) * 69.0, dx = (lo - r[1]) * 69.172 * Math.cos((la + r[0]) / 2 * Math.PI / 180), d = Math.sqrt(dx * dx + dy * dy);
      const rr = Math.sqrt(Math.max(r[2], 1e-4) / Math.PI);
      if (d >= R + rr) continue;
      let w;
      if (d + rr <= R) w = 1;
      else if (d + R <= rr) w = R * R / (rr * rr);
      else {
        const a1 = Math.acos(Math.max(-1, Math.min(1, (d * d + rr * rr - R * R) / (2 * d * rr)))), a2 = Math.acos(Math.max(-1, Math.min(1, (d * d + R * R - rr * rr) / (2 * d * R))));
        const A = rr * rr * a1 + R * R * a2 - 0.5 * Math.sqrt(Math.max(0, (-d + rr + R) * (d + rr - R) * (d - rr + R) * (d + rr + R)));
        w = Math.min(1, A / (Math.PI * rr * rr));
      }
      const fa = aged ? (r[21] || 1) : 1;
      P += w * fa * r[3]; Hh += w * fa * r[4];
      for (let i = 0; i < 16; i++) bins[i] += w * fa * r[5 + i];
    }
    const t = bins.reduce((a, b) => a + b, 0);
    let cum = 0, med = null;
    for (let i = 0; i < 16 && t > 0; i++) { if (cum + bins[i] >= t / 2) { med = EDG[i] + (t / 2 - cum) / Math.max(bins[i], 1e-9) * (EDG[i + 1] - EDG[i]); break; } cum += bins[i]; }
    if (aged && med != null) med *= BGMETA.cpi;
    return { P: P, H: Hh, med: med };
  }
  async function ringsAt(la, lo) {
    try { await loadBG(); } catch (e) { return '<p class="fineprint">Demographic data could not be loaded.</p>'; }
    await loadJobs();
    const jobs = JOBS ? jobRings(la, lo) : null;
    const s = [1, 3, 5].map(R => ringStats(la, lo, R, true)), raw = ringStats(la, lo, 3, false);
    const inc = m => m == null ? 'n/a' : m >= 250e3 ? '$250K+' : '$' + (m / 1000).toFixed(1) + 'K';
    return '<table class="rings"><thead><tr><th></th><th>1 mile</th><th>3 miles</th><th>5 miles</th></tr></thead><tbody>' +
      '<tr><td>Population</td>' + s.map(x => '<td>' + num(x.P) + '</td>').join('') + '</tr>' +
      '<tr><td>Households</td>' + s.map(x => '<td>' + num(x.H) + '</td>').join('') + '</tr>' +
      '<tr><td>Median household income</td>' + s.map(x => '<td>' + inc(x.med) + '</td>').join('') + '</tr>' +
      (jobs ? '<tr><td>Daytime workers</td>' + jobs.t.map(x => '<td>' + num(x) + '</td>').join('') + '</tr>' : '') + '</tbody></table>' +
      '<p class="fineprint">' + BGMETA.est_year + ' estimates: Census ACS ' + BGMETA.acs + ' block groups, aged with Census county population estimates, income by CPI. ' +
      'Unadjusted 3-mile figures: ' + num(raw.P) + ' people, ' + inc(raw.med) + '.</p>' +
      (jobs ? '<p class="fineprint">Daytime workers: ' + JOBS.meta.year + ' Census LEHD jobs, counted where people work. Most self-employed people and uniformed military are not included.' + jobs.note + '</p>' : '');
  }
  function demoColor(v, breaks) {
    if (v == null) return null;
    let i = 0;
    while (i < breaks.length && v >= breaks[i]) i++;
    return RAMP[i];
  }
  function demoStyle() {
    const cfg = DEMO[state.demoVar];
    demoData.setStyle(f => {
      const c = demoColor(f.getProperty(state.demoVar), cfg.breaks);
      return { fillColor: c || '#999', fillOpacity: c ? 0.62 : 0.08, strokeColor: '#334155', strokeOpacity: 0.35, strokeWeight: map.getZoom() >= 11 ? 0.6 : 0.15 };
    });
  }
  async function demoAt(latLng) {
    if (!demoData) return null;
    let hit = null;
    demoData.forEach(f => {
      if (hit) return;
      const g = f.getGeometry();
      const polys = g.getType() === 'Polygon' ? [g] : g.getArray();
      for (const p of polys) {
        const poly = new google.maps.Polygon({ paths: p.getArray().map(r => r.getArray()) });
        if (google.maps.geometry.poly.containsLocation(latLng, poly)) { hit = f; break; }
      }
    });
    if (!hit) return null;
    const g = k => hit.getProperty(k);
    return '<dl><dt>Population (2025 est.)</dt><dd>' + num(g('p')) + '</dd><dt>Households</dt><dd>' + num(g('h')) + '</dd>' +
      '<dt>Daytime workers (2024)</dt><dd>' + (g('w') != null ? num(g('w')) : 'n/a') + '</dd><dt>Median household income</dt><dd>' + (g('i') ? money(g('i')) : 'n/a') + '</dd><dt>Median age</dt><dd>' + (g('a') || 'n/a') + '</dd>' +
      '<dt>People per sq mi</dt><dd>' + (g('d') != null ? num(g('d')) : 'n/a') + '</dd><dt>Owner-occupied</dt><dd>' + (g('o') != null ? g('o') + '%' : 'n/a') + '</dd>' +
      '<dt>' + esc(g('c')) + ' County growth</dt><dd>' + g('gr') + '% since the survey</dd></dl>';
  }
  H.demographics = {
    show() {
      const row = rowEls.demographics.querySelector('.extra');
      if (!row.innerHTML) {
        row.innerHTML = '<div class="sub"><label class="sr" for="demo-var">Shade by</label><select id="demo-var">' +
          Object.keys(DEMO).map(k => '<option value="' + k + '">' + DEMO[k].name + '</option>').join('') + '</select></div>';
        row.querySelector('select').value = state.demoVar;
        row.querySelector('select').addEventListener('change', e => { state.demoVar = e.target.value; if (demoData) demoStyle(); updateLegend(); writeHash(); });
      }
      row.hidden = false;
      if (!demoData) {
        demoData = new google.maps.Data();
        demoData.addListener('click', e => handleClick(e.latLng));
        rowState('demographics', 'Loading block groups…', 'hint');
        demoLoad = fetch('data/demographics_bg.geojson').then(r => r.json()).then(gj => { demoData.addGeoJson(gj); demoStyle(); rowState('demographics', ''); })
          .catch(() => rowState('demographics', 'Demographic data could not be loaded.', 'warn'));
      }
      demoData.setMap(map);
    },
    hide() { if (demoData) demoData.setMap(null); rowEls.demographics.querySelector('.extra').hidden = true; },
    refresh() { if (demoData && demoData.getMap()) demoStyle(); }
  };

  // ------------------------------------------------------------------ brands
  const BRAND_COLORS = { Coffee: '#6F4E37', QSR: '#D9480F', Grocery: '#2F855A', 'Big box': '#1D4ED8', Convenience: '#B7791F', Childcare: '#9D3C9D' };
  const brandState = { data: null, layer: null, cats: new Set(['Coffee', 'QSR', 'Grocery']), brand: '' };
  function brandStyle() {
    brandState.layer.setStyle(f => {
      const c = f.getProperty('c'), b = f.getProperty('b');
      const show = brandState.brand ? b === brandState.brand : brandState.cats.has(c);
      return { visible: show, title: b, icon: { path: google.maps.SymbolPath.CIRCLE, scale: map.getZoom() >= 11 ? 6 : 4, fillColor: BRAND_COLORS[c] || '#444', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 1.2 } };
    });
  }
  H.brands = {
    show() {
      const row = rowEls.brands.querySelector('.extra');
      row.hidden = false;
      if (brandState.layer) { brandState.layer.setMap(map); return; }
      brandState.layer = new google.maps.Data();
      brandState.layer.addListener('click', e => {
        const g = k => e.feature.getProperty(k);
        handleClick(e.latLng, [{ title: g('c'), html: '<p class="lead">' + esc(g('b')) + '</p><p class="sublead">' + esc([g('a'), g('t')].filter(Boolean).join(', ')) + '</p><p class="fineprint">' + (g('s') === 'osm' ? 'From OpenStreetMap (© OpenStreetMap contributors). Confirm the store is open.' : 'From the brand\'s store locator, via All The Places.') + '</p>' }]);
      });
      fetch('data/brands.json').then(r => r.json()).then(d => {
        brandState.data = d.locations;
        d.locations.forEach(x => brandState.layer.add(new google.maps.Data.Feature({ geometry: new google.maps.Data.Point({ lat: x.lat, lng: x.lng }), properties: x })));
        const names = Array.from(new Set(d.locations.map(x => x.b))).sort();
        row.innerHTML = '<div class="sub">' + Object.keys(BRAND_COLORS).map(c => '<label><input type="checkbox" value="' + c + '"' + (brandState.cats.has(c) ? ' checked' : '') + '>' +
          '<span class="sw dot" style="background:' + BRAND_COLORS[c] + ';margin:0"></span>' + c + '</label>').join('') +
          '<select aria-label="Show one brand"><option value="">All brands in the checked groups</option>' + names.map(n => '<option>' + esc(n) + '</option>').join('') + '</select></div>';
        row.querySelectorAll('input').forEach(i => i.addEventListener('change', () => { i.checked ? brandState.cats.add(i.value) : brandState.cats.delete(i.value); brandStyle(); }));
        row.querySelector('select').addEventListener('change', e => { brandState.brand = e.target.value; brandStyle(); });
        brandStyle();
      }).catch(() => rowState('brands', 'Brand locations could not be loaded.', 'warn'));
      brandState.layer.setMap(map);
    },
    hide() { if (brandState.layer) brandState.layer.setMap(null); rowEls.brands.querySelector('.extra').hidden = true; },
    refresh() {}
  };

  // ------------------------------------------------------------------ storage tanks and contamination (NC DEQ lists, our weekly copy: scripts/build_tanks.py)
  // Drawn bottom to top in this order, so open cases are never hidden by a former tank site.
  const TANK = {
    f: { n: 'Former tank site (tanks closed or removed)', c: '#93C5FD', s: 3.5 },
    a: { n: 'Tanks in use (gas stations and others)', c: '#2563EB', s: 4 },
    c: { n: 'Leak or spill, case closed', c: '#A8A29E', s: 4 },
    b: { n: 'Brownfields program', c: '#16A34A', s: 5 },
    l: { n: 'Old landfill or dump', c: '#78350F', s: 5.5 },
    d: { n: 'Dry cleaner contamination', c: '#7C3AED', s: 5 },
    h: { n: 'Hazardous site (state or federal list)', c: '#111827', s: 5.5 },
    r: { n: 'Leak or spill, closed with land use limits', c: '#F59E0B', s: 5 },
    o: { n: 'Leak or spill, case open', c: '#DC2626', s: 5.5 }
  };
  const TANK_ORDER = 'facbldhro', tankRank = r => TANK_ORDER.indexOf(r[2] === 's' ? 'h' : r[2]);
  const tanks = { meta: null, cache: {}, off: new Set(['home']), mt: null };
  const tankMeta = () => tanks.meta || (tanks.meta = fetch('data/tanks/meta.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(m => { m.has = new Set(m.cells); return m; }).catch(e => { tanks.meta = null; throw e; }));
  const tankCell = k => tanks.cache[k] || (tanks.cache[k] = fetch('data/tanks/' + k + '.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(a => a.sort((x, y) => tankRank(x) - tankRank(y))).catch(e => { delete tanks.cache[k]; throw e; }));
  async function tanksIn(w, s, e, n) {
    const m = await tankMeta(), c = m.cell, keys = [];
    for (let i = Math.floor(w / c); i <= Math.floor(e / c); i++) for (let j = Math.floor(s / c); j <= Math.floor(n / c); j++) if (m.has.has(i + '_' + j)) keys.push(i + '_' + j);
    const sets = await Promise.all(keys.map(tankCell));
    return [].concat.apply([], sets).filter(r => r[1] >= w * 1e5 && r[1] <= e * 1e5 && r[0] >= s * 1e5 && r[0] <= n * 1e5).sort((a, b) => tankRank(a) - tankRank(b));
  }
  function tankTiles() {
    function T() { this.tileSize = new google.maps.Size(256, 256); }
    T.prototype.getTile = function (coord, z, doc) {
      const cv = doc.createElement('canvas'), k = Math.min(2, Math.ceil(window.devicePixelRatio || 1)), n = Math.pow(2, z), x = ((coord.x % n) + n) % n, y = coord.y;
      cv.width = cv.height = 256 * k; cv.style.width = cv.style.height = '256px';
      if (z < byId.tanks.minZoom) return cv;
      const lngOf = v => v / n * 360 - 180, latOf = v => Math.atan(Math.sinh(Math.PI * (1 - 2 * v / n))) * 180 / Math.PI, pad = 8 / 256;
      tanksIn(lngOf(x - pad), latOf(y + 1 + pad), lngOf(x + 1 + pad), latOf(y - pad)).then(rows => {
        const ctx = cv.getContext('2d'), grow = z >= 16 ? 1.5 : z >= 14 ? 1.2 : 0.8;
        ctx.scale(k, k); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2;
        rows.forEach(r => {
          const kind = r[2] === 's' ? 'h' : r[2];
          if (tanks.off.has(kind) || ((r[12] & 1) && tanks.off.has('home'))) return;
          const p = worldPx(r[0] / 1e5, r[1] / 1e5);
          ctx.beginPath(); ctx.arc(p[0] * n - x * 256, p[1] * n - y * 256, TANK[kind].s * grow, 0, 7); ctx.fillStyle = TANK[kind].c; ctx.fill(); ctx.stroke();
        });
        if (on.has('tanks') && tanks.bad) { tanks.bad = false; rowState('tanks', ''); }
      }).catch(() => { tanks.bad = true; if (on.has('tanks')) rowState('tanks', 'Some records did not load. Turn the layer off and on to try again.', 'warn'); });
      return cv;
    };
    T.prototype.releaseTile = function () {};
    return new T();
  }
  function tankDraw(show) {
    const list = map.overlayMapTypes, i = tanks.mt ? list.getArray().indexOf(tanks.mt) : -1;
    if (i >= 0) list.removeAt(i);
    tanks.mt = null;
    if (show) { tanks.mt = tankTiles(); list.push(tanks.mt); }
  }
  const tankMonth = v => v ? new Date(+v.slice(0, 4), +v.slice(5) - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '';
  const tankDocs = id => 'https://edocs.deq.nc.gov/WasteManagement/Search.aspx?dbid=0&searchcommand=' + encodeURIComponent('{[WM]:[Program_ID]="*' + id + '*"}');
  function tankRow(r) {
    const k = r[2] === 's' ? 'h' : r[2], leak = 'orc'.indexOf(r[2]) >= 0, bits = [];
    const what = r[2] === 's' ? 'Federal Superfund program' + (r[7] ? ' (' + (r[7] === 'NPL' ? 'National Priorities List' : r[7]) + ')' : '') : r[2] === 'h' ? 'State inactive hazardous sites list' : TANK[k].n;
    if (leak) {
      if (r[9]) bits.push('reported ' + tankMonth(r[9]));
      if (r[10]) bits.push('closed ' + tankMonth(r[10]));
      if (r[8]) bits.push('state risk rating: ' + r[8].toLowerCase());
    } else if (r[7] && r[2] !== 's') bits.push('status: ' + r[7].toLowerCase());
    if (r[13]) bits.push(r[13] + (r[13] === 1 ? ' tank' : ' tanks') + ' on record');
    if (r[11]) bits.push('<b>land use limits' + (r[11] === 'On record' ? ' on record' : ' recorded for ' + esc(r[11].toLowerCase())) + '</b>');
    if (r[12] & 4) bits.push('placed from its street address');
    if (r[12] & 2) bits.push('from the state\'s March 2026 list');
    const where = [r[4], r[5]].filter(Boolean).join(', ');
    return '<div style="display:flex;gap:7px;margin:9px 0"><i style="flex:none;width:11px;height:11px;margin-top:4px;border-radius:50%;box-shadow:0 0 0 1px rgba(255,255,255,.55);background:' + TANK[k].c + '"></i><div><b>' +
      esc(r[3] || (r[12] & 1 ? 'Home or heating oil tank' : where || 'Unnamed site')) + '</b> <span class="fineprint">' + num(Math.round(r.ft / 10) * 10) + ' ft</span><br>' + esc(what) + (bits.length ? '; ' + bits.join('; ') : '') +
      '<div class="fineprint" style="margin:0">' + (r[3] || r[12] & 1 ? esc(where) : '') + (r[6] ? ((r[3] || r[12] & 1) && where ? ' &middot; ' : '') + ('afdb'.indexOf(r[2]) >= 0 ? (r[2] === 'a' || r[2] === 'f' ? 'Facility ' : 'State ID ') + esc(r[6]) : '<a href="' + esc(tankDocs(r[6])) + '" target="_blank" rel="noopener">State file ' + esc(r[6]) + '</a>') : '') + '</div></div></div>';
  }
  async function tanksNear(lat, lng) {
    const fp = 364567, fx = fp * Math.cos(lat * Math.PI / 180), wide = 1320;
    const px = 16 * 156543.034 * Math.cos(lat * Math.PI / 180) / Math.pow(2, map.getZoom()) * 3.28084, reach = Math.max(500, Math.min(wide, px));   // zoomed out, a dot is wider than 500 ft
    const all = (await tanksIn(lng - wide / fx, lat - wide / fp, lng + wide / fx, lat + wide / fp)).map(r => Object.assign(r.slice(), { ft: Math.hypot((r[1] / 1e5 - lng) * fx, (r[0] / 1e5 - lat) * fp) })).filter(r => r.ft <= wide);
    const near = all.filter(r => r.ft <= reach).sort((a, b) => a.ft - b.ft), open = all.filter(r => r[2] === 'o' && !(r[12] & 1)).length, MAX = 8, m = await tankMeta();
    // open cases and land use limits first in the list when there is more than fits
    const first = near.length > MAX ? near.filter(r => 'orhsdl'.indexOf(r[2]) >= 0).concat(near.filter(r => 'orhsdl'.indexOf(r[2]) < 0)) : near, rest = first.slice(MAX);
    const span = num(Math.round(reach / 10) * 10) + ' feet';
    return [{ title: 'Storage tanks and contamination', html:
      '<p class="sublead">' + (near.length ? near.length + (near.length === 1 ? ' state record' : ' state records') + ' within ' + span : 'No state records within ' + span) + '. ' +
        (open ? open + ' open non-residential ' + (open === 1 ? 'leak or spill case' : 'leak or spill cases') : 'No open non-residential leak or spill cases') + ' within a quarter mile.</p>' +
      first.slice(0, MAX).map(tankRow).join('') + (rest.length ? '<details><summary>' + rest.length + ' more</summary>' + rest.map(tankRow).join('') + '</details>' : '') +
      '<p class="fineprint">NC DEQ lists, copied ' + new Date(m.built + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + '. Locations are approximate, so match the address. A closed case can still leave contamination in the ground, and no record is not proof of a clean site. Get a Phase I environmental report before relying on this.</p>' }];
  }
  H.tanks = {
    show() {
      const box = rowEls.tanks.querySelector('.extra');
      box.hidden = false;
      if (!box.innerHTML) {
        box.innerHTML = '<div class="sub">' + TANK_ORDER.split('').reverse().concat('home').map(k => '<label><input type="checkbox" value="' + k + '"' + (tanks.off.has(k) ? '' : ' checked') + '>' +
          (k === 'home' ? '' : '<span class="sw dot" style="background:' + TANK[k].c + ';margin:0"></span>') + (k === 'home' ? 'Include home heating oil tanks' : TANK[k].n) + '</label>').join('') + '</div>';
        box.querySelectorAll('input').forEach(i => i.addEventListener('change', () => { i.checked ? tanks.off.delete(i.value) : tanks.off.add(i.value); tankDraw(on.has('tanks')); }));
      }
      tankMeta().catch(() => rowState('tanks', 'This layer could not be loaded.', 'warn'));
      tankDraw(true);
    },
    hide() { tankDraw(false); rowEls.tanks.querySelector('.extra').hidden = true; },
    refresh() {},
    identify: (lat, lng) => [{ local: () => tanksNear(lat, lng) }]
  };

  // ------------------------------------------------------------------ planned schools / fire stations
  const planned = { items: null, markers: [] };
  H.planned = {
    show() {
      (planned.items || []).forEach(p => planned.markers.push(new HtmlMarker({ lat: p.lat, lng: p.lng }, 'mk-planned', '', () =>
        handleClick(new google.maps.LatLng(p.lat, p.lng), [{ title: 'Planned ' + (p.kind || 'facility'), html: '<p class="lead">' + esc(p.name) + '</p><p class="sublead">' + esc(p.status || '') + '</p>' +
          (p.source ? '<p><a href="' + esc(p.source) + '" target="_blank" rel="noopener">Source</a></p>' : '') }]), p.name)));
    },
    hide() { planned.markers.forEach(m => m.setMap(null)); planned.markers = []; },
    refresh() {}
  };

  // ------------------------------------------------------------------ zoning (many sources, shown by area)
  const ZSRC = window.SIGHT_ZONING || [];
  const ZPAL = ['#F6E27A', '#F4A259', '#E76F51', '#C9ADA7', '#9D8DF1', '#74C0FC', '#63E6BE', '#B2F2BB', '#FFC9C9', '#D0BFFF', '#FFD8A8', '#A5D8FF', '#E599F7', '#C0EB75', '#FFA8A8', '#99E9F2'];
  const zoning = { subs: {}, visible: false };
  function zKey(p, src) {
    for (const f of src.f) if (p[f] != null && p[f] !== '') return String(p[f]);
    for (const k in p) if (/zon|class|district/i.test(k) && typeof p[k] === 'string' && p[k].trim()) return p[k];
    return '';
  }
  function zColor(code) { let h = 0; for (let i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) >>> 0; return ZPAL[h % ZPAL.length]; }
  function makeZoningFeatures(src) {
    const data = new google.maps.Data();
    let vis = false, seq = 0;
    data.setStyle(f => ({ clickable: false, fillColor: zColor(f.getProperty('__z') || ''), fillOpacity: 0.5, strokeColor: '#5B4A1E', strokeWeight: 0.7, strokeOpacity: 0.8 }));
    async function refresh() {
      if (!vis) return;
      const b = map.getBounds();
      if (!b) return;
      const my = ++seq, sw = b.getSouthWest(), ne = b.getNorthEast();
      const p = { where: '1=1', geometry: [sw.lng(), sw.lat(), ne.lng(), ne.lat()].join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, spatialRel: 'esriSpatialRelIntersects',
        outFields: '*', outSR: 4326, f: 'geojson', resultRecordCount: 2000, maxAllowableOffset: (ne.lng() - sw.lng()) / 1500, geometryPrecision: 6 };
      try {
        // Parcel-by-parcel zoning can exceed one response, so read up to four pages per layer.
        const pull = async id => {
          const all = [];
          for (let page = 0; page < 4; page++) {
            const gj = await fetch(src.u + '/' + id + '/query?' + qs(Object.assign({ resultOffset: page * 2000 }, p))).then(r => r.json());
            if (!gj || !gj.features) break;
            all.push(gj);
            const more = gj.exceededTransferLimit || (gj.properties && gj.properties.exceededTransferLimit);
            if (!more || gj.features.length < 2000) break;
          }
          return all;
        };
        const sets = [].concat.apply([], await Promise.all(src.l.map(pull)));
        if (my !== seq || !vis) return;
        data.forEach(f => data.remove(f));
        sets.forEach(gj => {
          cleanFeatures(gj);
          gj.features.forEach(f => { f.properties = { __z: zKey(f.properties || {}, src) }; delete f.id; });
          data.addGeoJson(gj);
        });
      } catch (e) { if (my === seq) rowState('zoning', 'A zoning source for this area is not responding right now.', 'warn'); }
    }
    return { show() { vis = true; data.setMap(map); refresh(); }, hide() { vis = false; seq++; data.setMap(null); data.forEach(f => data.remove(f)); }, refresh: refresh };
  }
  // Self-hosted zoning files (type g): loaded once, drawn in the browser, looked up locally on click.
  const zStatic = {};
  const zLoad = src => zStatic[src.u] || (zStatic[src.u] = fetch(src.u).then(r => r.json()));
  function makeStaticZoning(src) {
    const data = new google.maps.Data();
    let loaded = false;
    data.setStyle(f => f.getProperty('o') ? { clickable: false, fillOpacity: 0, strokeColor: '#7C3AED', strokeWeight: 2, strokeOpacity: 0.9, zIndex: 2 }
      : { clickable: false, fillColor: zColor(f.getProperty('z') || ''), fillOpacity: 0.5, strokeColor: '#5B4A1E', strokeWeight: 0.7, strokeOpacity: 0.8 });
    return {
      show() { data.setMap(map); if (!loaded) { loaded = true; zLoad(src).then(gj => data.addGeoJson(gj)).catch(() => { loaded = false; rowState('zoning', 'The ' + src.n + ' zoning file could not be loaded.', 'warn'); }); } },
      hide() { data.setMap(null); },
      refresh() {}
    };
  }
  async function zStaticIdentify(src, lat, lng) {
    const gj = await zLoad(src);
    const hits = (la, ln) => { const zs = [], os = []; gj.features.forEach(f => { if (inGeom(ln, la, f.geometry)) (f.properties.o ? os : zs).push(f.properties); }); return [zs, os]; };
    let [zones, overlays] = hits(lat, lng), near = false;
    // Parcel-based town zoning leaves streets blank: if the click lands in a street, use the district a few steps away.
    for (let r = 1; !zones.length && r <= 4; r++) {
      for (let k = 0; k < 8 && !zones.length; k++) {
        const a = k * Math.PI / 4, d = r * 0.0001;
        const z2 = hits(lat + d * Math.sin(a), lng + d * Math.cos(a) / Math.cos(lat * Math.PI / 180))[0];
        if (z2.length) { zones = z2; near = true; }
      }
    }
    const z = zones[0];
    // Transition districts are drawn around whole towns but only apply on county-zoned land.
    overlays = overlays.filter(o => !/^Municipal transition/.test(o.o) || (z && z.j === 'Johnston County'));
    if (!zones.length && !overlays.length) return null;
    return [{ title: 'Zoning: ' + (z ? z.j : src.n), html: (z ? '<p class="lead">' + esc(z.z) + '</p><p class="sublead">' + esc(z.d ? z.d + ', City of ' + z.j : z.j === 'Johnston County' ? 'Johnston County (unincorporated)' : 'Town of ' + z.j) + (near ? ' (nearest district; this spot is in a street)' : '') + '</p>' : '') +
      (overlays.length ? '<p class="sublead">Overlay: ' + overlays.map(o => esc(o.o)).join('; ') + '</p>' : '') +
      '<p class="fineprint">' + esc(src.foot || 'From Johnston County\'s official zoning files (county and town zoning), refreshed weekly on this map. Confirm with the county or town planning office.') + '</p>' }];
  }
  const zArea = s => (s.b[2] - s.b[0]) * (s.b[3] - s.b[1]);   // towns before counties
  H.zoning = {
    show() { zoning.visible = true; this.refresh(); },
    hide() { zoning.visible = false; Object.keys(zoning.subs).forEach(i => { const s = zoning.subs[i]; if (s.on) { s.h.hide(); s.on = false; } }); },
    refresh() {
      if (!zoning.visible) return;
      const z = map.getZoom(), b = map.getBounds();
      if (!b) return;
      const sw = b.getSouthWest(), ne = b.getNorthEast();
      const hits = z >= 11 ? ZSRC.map((s, i) => ({ s: s, i: i })).filter(o => o.s.b[0] < ne.lng() && o.s.b[2] > sw.lng() && o.s.b[1] < ne.lat() && o.s.b[3] > sw.lat()) : [];
      const show = hits.filter(o => z >= o.s.z).slice(0, 24);
      const want = new Set(show.map(o => o.i));
      Object.keys(zoning.subs).forEach(i => { const s = zoning.subs[i]; if (s.on && !want.has(+i)) { s.h.hide(); s.on = false; } });
      show.forEach(o => {
        let sub = zoning.subs[o.i];
        if (!sub) sub = zoning.subs[o.i] = { on: false, h: o.s.t === 'x' ? makeImageLayer({ id: 'zoning', type: 'arcgis', url: o.s.u, layers: o.s.l, opacity: 0.6, swatch: '#D9A441', maxScale: o.s.ms, layerDefs: () => o.s.w ? o.s.l.map(id => id + ':' + o.s.w).join(';') : null }) : o.s.t === 'g' ? makeStaticZoning(o.s) : makeZoningFeatures(o.s) };
        if (!sub.on) { sub.on = true; sub.h.show(); } else sub.h.refresh();
      });
      if (z < 11) return;
      const wait = hits.filter(o => z < o.s.z).map(o => o.s.n);
      rowState('zoning', !hits.length ? 'No zoning map is published online for this area. Many rural counties have no county zoning at all; check with the county planning office.' :
        (show.length ? 'Sources in this view: ' + show.map(o => o.s.n).join('; ') + '.' : '') + (wait.length ? ' Zoom in more for ' + wait.join('; ') + '.' : ''), 'info');
    },
    identify(lat, lng) {
      const out = [];
      ZSRC.filter(s => lng >= s.b[0] && lng <= s.b[2] && lat >= s.b[1] && lat <= s.b[3]).sort((p, q) => zArea(p) - zArea(q)).slice(0, 9).forEach(s => {
        if (s.t === 'g') { out.push({ local: () => zStaticIdentify(s, lat, lng) }); return; }
        const foot = '<p class="fineprint">From the public map service for ' + esc(s.n) + (s.d ? ', catalog entry dated ' + esc(s.d) : '') + '. Zoning changes often; confirm with the planning office.</p>';
        if (s.t === 'x' && s.l.length > 1) out.push({ service: true, url: s.u, layers: s.l, title: 'Zoning', tol: 1, src: s, foot: foot });
        else s.l.slice(0, 8).forEach(id => out.push({ url: s.u + '/' + id, title: 'Zoning: ' + s.n, tol: 1, pick: s.f, src: s, foot: foot }));
      });
      return out;
    }
  };

  // ------------------------------------------------------------------ sewer lines (many utilities, shown by area)
  const SSRC = window.SIGHT_SEWER || [];
  const SEWER_ZOOM = 14, SEWER_REACH = 0.007;
  const jcSewerDef = { id: 'sewer', render: 'sewer', grid: 'data/joco/sewer', minZoom: 11, reach: 0.008,
    hitFilter: c => { const m = jcSewer.meta(), p = m && m.props[c]; return !!p && /Gravity|Force/.test(p[0] || ''); } };
  const jcSewer = makeGridLayer(jcSewerDef);
  const gsoSewer = makeGridLayer({ id: 'sewer', render: 'sewer', grid: 'data/gso/sewer', minZoom: 12, reach: 0.008 });
  // self-hosted pipe maps: Johnston County posts downloads; Greensboro's server does not answer from many networks
  const JC_BOX = [-78.73, 35.25, -78.06, 35.83], GSO_BOX = [-80.05, 35.86, -79.55, 36.29];
  const SGRID = [{ g: jcSewer, n: 'Johnston County Public Utilities', b: JC_BOX }, { g: gsoSewer, n: 'City of Greensboro', b: GSO_BOX, own: 4 }];
  const inB = (b, lat, lng) => lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3];
  const gridUtil = (s, p) => s.own && p[s.own] ? p[s.own] + ' (via ' + s.n + ')' : s.n;
  const sewer = { vis: false, subs: {} };
  const sVal = (a, f) => f && a[f] != null && String(a[f]).trim() !== '' ? a[f] : null;
  const sDiam = v => { const n = parseFloat(v); return isFinite(n) && n > 0 && n < 97 ? n : null; };
  const sYear = v => { if (v == null || v === '') return null; const n = +v; if (!isFinite(n)) return null; const y = Math.abs(n) > 1e9 ? new Date(n).getUTCFullYear() : n; return y >= 1910 && y <= 2100 ? Math.round(y) : null; };
  const sKind = (src, a) => src.f.t && /force|press|vacuum|^\s*fm\s*$/i.test(String(a[src.f.t] || '')) ? 'f' : src.k;
  const sFields = src => ['d', 'm', 'y', 'o', 't'].map(k => src.f[k]).filter(Boolean).join(',') || '*';
  function sewerStyle(kind, d) { return { clickable: false, strokeColor: kind === 'f' ? '#C2410C' : '#15803D', strokeOpacity: 0.9, strokeWeight: d >= 16 ? 4 : d >= 10 ? 3 : 2 }; }
  // Some servers send extra height or measure values that can be empty; Google rejects a whole batch over one of those, so keep longitude and latitude only.
  function flatGeom(g) {
    if (!g || !g.coordinates) return null;
    const ok = p => typeof p[0] === 'number' && typeof p[1] === 'number';
    const walk = c => !Array.isArray(c[0]) ? c : (Array.isArray(c[0][0]) ? c.map(walk).filter(x => x.length) : c.filter(ok).map(p => [p[0], p[1]]));
    const c = Array.isArray(g.coordinates[0]) ? walk(g.coordinates) : ok(g.coordinates) ? [g.coordinates[0], g.coordinates[1]] : [];
    return c.length ? { type: g.type, coordinates: c } : null;
  }
  const cleanFeatures = gj => { gj.features = (gj.features || []).filter(f => (f.geometry = flatGeom(f.geometry))); return gj; };
  function makeSewerSource(src, styleFn, rowId, what) {
    styleFn = styleFn || sewerStyle; rowId = rowId || 'sewer'; what = what || 'sewer';
    const data = new google.maps.Data();
    let vis = false, seq = 0;
    data.setStyle(f => styleFn(f.getProperty('k'), f.getProperty('d') || 8));
    async function refresh() {
      if (!vis) return;
      const b = map.getBounds();
      if (!b) return;
      const my = ++seq, sw = b.getSouthWest(), ne = b.getNorthEast();
      const p = { where: src.w || '1=1', geometry: [sw.lng(), sw.lat(), ne.lng(), ne.lat()].join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, spatialRel: 'esriSpatialRelIntersects',
        outFields: sFields(src), outSR: 4326, f: 'geojson', resultRecordCount: 1000, maxAllowableOffset: (ne.lng() - sw.lng()) / 2500, geometryPrecision: 6 };
      try {
        const all = [];
        for (let page = 0; page < 8; page++) {
          const gj = await fetch(src.u + '/query?' + qs(Object.assign({ resultOffset: page * 1000 }, p))).then(r => r.json());
          if (!gj || !gj.features) break;
          all.push(gj);
          const more = gj.exceededTransferLimit || (gj.properties && gj.properties.exceededTransferLimit);
          if (!more || gj.features.length < 1000 || my !== seq) break;
        }
        if (my !== seq || !vis) return;
        data.forEach(f => data.remove(f));
        all.forEach(gj => {
          cleanFeatures(gj);
          gj.features.forEach(f => { const a = f.properties || {}; f.properties = { k: sKind(src, a), d: sDiam(sVal(a, src.f.d)) }; delete f.id; });
          data.addGeoJson(gj);
        });
      } catch (e) { if (my === seq) rowState(rowId, 'A ' + what + ' map for this area (' + src.n + ') is not responding right now.', 'warn'); }
    }
    return { show() { vis = true; data.setMap(map); refresh(); }, hide() { vis = false; seq++; data.setMap(null); data.forEach(f => data.remove(f)); }, refresh: refresh };
  }
  const SAREA = window.SIGHT_SEWER_AREAS || [];
  const sArea = { data: null, gj: {} };
  const sAreaLoad = a => sArea.gj[a.u] || (sArea.gj[a.u] = fetch(a.u + '/query?' + qs({ where: '1=1', outFields: '*', outSR: 4326, f: 'geojson', geometryPrecision: 5 })).then(r => r.json()));
  function sAreaShow(on) {
    if (!sArea.data) {
      sArea.data = new google.maps.Data();
      sArea.data.setStyle({ clickable: false, fillColor: '#22C55E', fillOpacity: 0.08, strokeColor: '#15803D', strokeWeight: 1.5, strokeOpacity: 0.7 });
      SAREA.forEach(a => sAreaLoad(a).then(gj => { (gj.features || []).forEach(f => delete f.id); sArea.data.addGeoJson(gj); }).catch(() => {}));
    }
    sArea.data.setMap(on ? map : null);
  }
  async function sAreaNote(lat, lng) {
    const a = SAREA.find(x => lng >= x.b[0] && lng <= x.b[2] && lat >= x.b[1] && lat <= x.b[3]);
    if (!a) return null;
    try {
      const gj = await sAreaLoad(a);
      const inside = (gj.features || []).some(f => f.geometry && inGeom(lng, lat, f.geometry));
      if (!inside) return null;
      return { inside: true, html: '<p class="sublead">Inside a ' + esc(a.n) + ' (' + esc(a.src) + '). ' + esc(a.note || '') + '</p>' };
    } catch (e) { return null; }
  }
  // Some servers draw their pipes but do not release coordinates (x: 1). Those are shown as the server's picture, and a click
  // counts lines within set distances instead of measuring to a line.
  const splitLayer = u => { const m = u.match(/^(.*)\/(\d+)$/); return { url: m[1], id: +m[2] }; };
  function makeServerDrawn(src, rowId) {
    const s = splitLayer(src.u);
    return makeImageLayer({ id: rowId, type: 'arcgis', url: s.url, layers: [s.id], opacity: 0.95, maxScale: src.ms, layerDefs: () => src.w ? s.id + ':' + src.w : null });
  }
  const RINGS = [50, 100, 250, 500, 1000, 2000];
  const quick = (pr, ms) => Promise.race([pr, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms || 12000))]);
  async function ringNearest(src, lat, lng) {
    const n = await Promise.all(RINGS.map(d => arc(src.u + '/query', { where: src.w || '1=1', geometry: lng + ',' + lat, geometryType: 'esriGeometryPoint', inSR: 4326, distance: d, units: 'esriSRUnit_Foot',
      spatialRel: 'esriSpatialRelIntersects', returnCountOnly: true }).then(j => j.count || 0)));
    const i = n.findIndex(c => c > 0);
    return i < 0 ? null : { ft: RINGS[i], within: true };
  }
  const utilFt = c => c.within ? 'Within ' + num(c.ft) + ' feet, straight line (this utility does not release exact pipe locations)' : 'About ' + num(Math.round(c.ft / 10) * 10) + ' feet away, straight line';
  const utilShort = o => (o.within ? 'within ' + num(o.ft) : 'about ' + num(Math.round(o.ft / 10) * 10)) + ' ft';
  // Who serves this spot: EPA's statewide water service areas, and the state's 2004 sewer areas (EPA's sewer map reuses them).
  const EPA_WATER = 'https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/Water_System_Boundaries/FeatureServer/0';
  const NC_2004 = 'https://services.nconemap.gov/secure/rest/services/NC1Map_Water_Sewer_2004/MapServer/2';
  const ptQ = (lat, lng, f) => ({ geometry: lng + ',' + lat, geometryType: 'esriGeometryPoint', inSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: f, returnGeometry: false });
  async function waterAreaNote(lat, lng) {
    try {
      const j = await quick(arc(EPA_WATER + '/query', Object.assign({ where: "Primacy_Agency = 'NC'" }, ptQ(lat, lng, 'PWS_Name,Symbology_Field,Population_Served_Count'))), 9000);
      const a = (j.features || []).map(f => f.attributes).sort((x, y) => (y.Population_Served_Count || 0) - (x.Population_Served_Count || 0));
      if (!a.length) return '<p class="sublead">Outside every water system\'s service area on the EPA map, so likely on a private well. Confirm with the county.</p>';
      return '<p class="sublead">Water service area: ' + a.slice(0, 2).map(x => esc(x.PWS_Name) + (x.Symbology_Field === 'Modeled' ? ' (area estimated by EPA)' : '')).join('; ') + '. From EPA\'s service-area map; being inside does not guarantee a main at the lot.</p>';
    } catch (e) { return ''; }
  }
  async function sewerAreaNote(lat, lng) {
    try {
      const j = await quick(arc(NC_2004 + '/query', ptQ(lat, lng, 'sssyname')), 9000);
      const a = (j.features || []).map(f => f.attributes.sssyname).filter(Boolean);
      return a.length ? '<p class="sublead">Inside the sewer area of ' + esc(a[0]) + ' on the state\'s 2004 map, the latest statewide one.</p>' : '';
    } catch (e) { return ''; }
  }
  const sHit = (s, w, so, e, n) => s.b[0] < e && s.b[2] > w && s.b[1] < n && s.b[3] > so;
  function nearestInGeoJson(gj, lat, lng) {
    const [px, py] = worldPx(lat, lng);
    let best = null;
    (gj.features || []).forEach(f => {
      const g = flatGeom(f.geometry); if (!g) return;
      const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      lines.forEach(line => {
        const a = [];
        line.forEach(c => { const w = worldPx(c[1], c[0]); a.push(w[0], w[1]); });
        for (let i = 0; i + 3 < a.length; i += 2) { const d = segDist(px, py, a, i); if (!best || d < best.d) best = { d: d, a: f.properties || {} }; }
      });
    });
    if (best) best.ft = best.d * (40075016.686 / 256) * Math.cos(lat * Math.PI / 180) * 3.28084;
    return best;
  }
  async function sewerNearest(lat, lng) {
    const R = SEWER_REACH, cands = [];
    const srcs = SSRC.filter(s => sHit(s, lng - R, lat - R, lng + R, lat + R));
    const jobs = srcs.map(src => src.x ? quick(ringNearest(src, lat, lng)).then(b => { if (b) cands.push({ ft: b.ft, within: true, util: src.n, kind: src.k }); }).catch(() => cands.push({ err: src.n })) :
      quick(arc(src.u + '/query', { where: src.w || '1=1', geometry: [lng - R, lat - R, lng + R, lat + R].join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326,
      spatialRel: 'esriSpatialRelIntersects', outFields: sFields(src), outSR: 4326, f: 'geojson', resultRecordCount: 2000, geometryPrecision: 6 }))
      .then(gj => { const b = nearestInGeoJson(gj, lat, lng); if (b) cands.push({ ft: b.ft, util: sVal(b.a, src.f.o) ? String(sVal(b.a, src.f.o)).trim() + ' (via ' + src.n + ')' : src.n,
        kind: sKind(src, b.a), d: sDiam(sVal(b.a, src.f.d)), m: sVal(b.a, src.f.m), y: sYear(sVal(b.a, src.f.y)) }); })
      .catch(() => cands.push({ err: src.n })));
    SGRID.filter(s => inB(s.b, lat, lng)).forEach(s => jobs.push(s.g.nearest(lat, lng, 0.008).then(b => {
      if (!b) return;
      const p = s.g.meta().props[b.c] || [];
      cands.push({ ft: b.ft, util: gridUtil(s, p), kind: /Force/.test(p[0] || '') ? 'f' : 'g', d: p[1], m: p[2], y: p[3] });
    }).catch(() => {})));
    const areaP = sAreaNote(lat, lng), area04P = sewerAreaNote(lat, lng);
    await Promise.all(jobs);
    const area = await areaP, area04 = await area04P;
    const ok = cands.filter(c => !c.err).sort((a, b) => a.ft - b.ft), errs = cands.filter(c => c.err).map(c => c.err);
    const foot = '<p class="fineprint">From each utility\'s public sewer map. Capacity, depth, allocation and permission to connect have to be confirmed with the utility. Private lines are not shown.' +
      (errs.length ? ' Not responding just now: ' + esc(Array.from(new Set(errs)).join('; ')) + '.' : '') + '</p>';
    if (!ok.length && area) return [{ title: 'Public sewer', html: '<p class="sublead">No mapped public sewer line within about 2,000 feet.</p>' + area.html + foot }];
    if (!ok.length) {
      const covered = srcs.length || SGRID.some(s => gridCovers(s.g, lat, lng));
      return [{ title: 'Public sewer', html: '<p class="sublead">' + (covered ? 'No mapped public sewer line within about 2,000 feet.' : 'No utility here publishes a sewer pipe map. That does not mean there is no sewer: ask the town or county utility.') + '</p>' + area04 + foot }];
    }
    const c = ok[0], mpp = 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, map.getZoom()) * 3.28084, at = c.ft <= Math.max(12, 10 * mpp);
    const rows = [['Utility', c.util], ['Type', c.kind === 'f' ? 'Force main (pressure)' : 'Gravity sewer'], ['Diameter (in)', c.d], ['Material', c.m], ['Year installed', c.y]]
      .map(r => r[1] != null && r[1] !== '' ? '<dt>' + r[0] + '</dt><dd>' + esc(r[1]) + '</dd>' : '').join('');
    const others = [];
    ok.slice(1).forEach(o => { if (o.util !== c.util && others.length < 2 && !others.some(x => x.util === o.util)) others.push(o); });
    return [{ title: at && !c.within ? 'Public sewer line' : 'Nearest public sewer line', html: '<p class="lead">' + esc((c.d ? c.d + '-inch ' : '') + (c.kind === 'f' ? 'force main' : 'gravity sewer')) + '</p>' +
      '<p class="sublead">' + (at && !c.within ? 'At this spot' : utilFt(c)) + '</p><dl>' + rows + '</dl>' +
      (area ? area.html : '') +
      (c.ft > 1000 ? area04 + '<p class="sublead">Some utilities (Charlotte, Durham, Winston-Salem, High Point, Wilmington and others) do not publish their sewer maps, so a closer line may exist. Check with the town.</p>' : '') +
      (others.length ? '<p class="sublead">Also nearby: ' + others.map(o => esc(o.util) + ', ' + utilShort(o)).join('; ') + '</p>' : '') + foot }];
  }
  H.sewer = {
    show() { sewer.vis = true; SGRID.forEach(s => s.g.show()); sAreaShow(true); this.refresh(); },
    hide() { sewer.vis = false; SGRID.forEach(s => s.g.hide()); sAreaShow(false); Object.keys(sewer.subs).forEach(i => { const s = sewer.subs[i]; if (s.on) { s.h.hide(); s.on = false; } }); },
    refresh() {
      if (!sewer.vis) return;
      const z = map.getZoom(), b = map.getBounds();
      if (!b) return;
      const sw = b.getSouthWest(), ne = b.getNorthEast();
      const hits = SSRC.map((s, i) => ({ s: s, i: i })).filter(o => sHit(o.s, sw.lng(), sw.lat(), ne.lng(), ne.lat()));
      const show = z >= SEWER_ZOOM ? hits : [];
      const want = new Set(show.map(o => o.i));
      Object.keys(sewer.subs).forEach(i => { const s = sewer.subs[i]; if (s.on && !want.has(+i)) { s.h.hide(); s.on = false; } });
      show.forEach(o => {
        let sub = sewer.subs[o.i];
        if (!sub) sub = sewer.subs[o.i] = { on: false, h: o.s.x ? makeServerDrawn(o.s, 'sewer') : makeSewerSource(o.s) };
        if (!sub.on) { sub.on = true; sub.h.show(); } else sub.h.refresh();
      });
      const names = Array.from(new Set(hits.map(o => o.s.n).concat(SGRID.filter(s => sHit(s, sw.lng(), sw.lat(), ne.lng(), ne.lat())).map(s => s.n))));
      rowState('sewer', !names.length ? 'No utility in this view publishes a sewer pipe map.' :
        (z >= SEWER_ZOOM ? 'In this view: ' : 'Zoom in to see pipes from: ') + names.join('; ') + '.', 'info');
    },
    identify(lat, lng) { return [{ local: () => sewerNearest(lat, lng) }]; }
  };

  // true when a self-hosted grid has any data cell at or next to this point (replaces a rough county box)
  function gridCovers(layer, lat, lng) {
    const m = layer.meta(); if (!m || !m.cells) return false;
    const set = m._set || (m._set = new Set(m.cells)), c = m.cell, x = Math.floor(lng / c), y = Math.floor(lat / c);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (set.has((x + i) + '_' + (y + j))) return true;
    return false;
  }

  // ------------------------------------------------------------------ water lines (same machinery as sewer)
  const WSRC = window.SIGHT_WATER || [];
  const jcWater = makeGridLayer({ id: 'water', render: 'water', grid: 'data/joco/water', minZoom: 11, reach: 0.008 });
  const gsoWater = makeGridLayer({ id: 'water', render: 'water', grid: 'data/gso/water', minZoom: 12, reach: 0.008 });
  const WGRID = [{ g: jcWater, n: 'Johnston County Public Utilities', b: JC_BOX }, { g: gsoWater, n: 'City of Greensboro', b: GSO_BOX, own: 4 }];
  const water = { vis: false, subs: {} };
  function waterStyle(kind, d) { return { clickable: false, strokeColor: '#2563EB', strokeOpacity: 0.85, strokeWeight: d >= 16 ? 4 : d >= 8 ? 3 : 2 }; }
  // fire hydrants stand in for mains where the utility publishes none (shown with the water lines)
  const HSRC = window.SIGHT_HYDRANTS || [], HYD_ZOOM = 15;
  function hydrantStyle() { return { clickable: false, icon: { path: google.maps.SymbolPath.CIRCLE, scale: 3.2, fillColor: '#2563EB', fillOpacity: 1, strokeColor: '#FFFFFF', strokeWeight: 1.2 } }; }
  function nearestPointFt(gj, lat, lng) {
    const [px, py] = worldPx(lat, lng);
    let best = null;
    (gj.features || []).forEach(f => {
      const g = f.geometry; if (!g || g.type !== 'Point') return;
      const w = worldPx(g.coordinates[1], g.coordinates[0]), d = Math.hypot(w[0] - px, w[1] - py);
      if (best == null || d < best) best = d;
    });
    return best == null ? null : best * (40075016.686 / 256) * Math.cos(lat * Math.PI / 180) * 3.28084;
  }
  async function hydrantNearest(lat, lng) {
    const R = SEWER_REACH, out = [];
    await Promise.all(HSRC.filter(s => sHit(s, lng - R, lat - R, lng + R, lat + R)).map(src =>
      arc(src.u + '/query', { where: src.w || '1=1', geometry: [lng - R, lat - R, lng + R, lat + R].join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326,
        spatialRel: 'esriSpatialRelIntersects', outSR: 4326, f: 'geojson', resultRecordCount: 2000, geometryPrecision: 6 })
        .then(gj => { const ft = nearestPointFt(gj, lat, lng); if (ft != null) out.push({ ft: ft, src: src.n }); }).catch(() => {})));
    return out.sort((a, b) => a.ft - b.ft)[0] || null;
  }
  async function waterNearest(lat, lng) {
    const R = SEWER_REACH, cands = [];
    const srcs = WSRC.filter(s => sHit(s, lng - R, lat - R, lng + R, lat + R));
    const jobs = srcs.map(src => src.x ? quick(ringNearest(src, lat, lng)).then(b => { if (b) cands.push({ ft: b.ft, within: true, util: src.n, kind: src.k }); }).catch(() => cands.push({ err: src.n })) :
      quick(arc(src.u + '/query', { where: src.w || '1=1', geometry: [lng - R, lat - R, lng + R, lat + R].join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326,
      spatialRel: 'esriSpatialRelIntersects', outFields: sFields(src), outSR: 4326, f: 'geojson', resultRecordCount: 2000, geometryPrecision: 6 }))
      .then(gj => { const b = nearestInGeoJson(gj, lat, lng); if (b) cands.push({ ft: b.ft, util: sVal(b.a, src.f.o) ? String(sVal(b.a, src.f.o)).trim() + ' (via ' + src.n + ')' : src.n,
        d: sDiam(sVal(b.a, src.f.d)), m: sVal(b.a, src.f.m), y: sYear(sVal(b.a, src.f.y)) }); })
      .catch(() => cands.push({ err: src.n })));
    WGRID.filter(s => inB(s.b, lat, lng)).forEach(s => jobs.push(s.g.nearest(lat, lng, 0.008).then(b => {
      if (!b) return;
      const p = s.g.meta().props[b.c] || [];
      cands.push({ ft: b.ft, util: gridUtil(s, p), d: p[1], m: p[2], y: p[3] });
    }).catch(() => {})));
    let hyd = null;
    jobs.push(quick(hydrantNearest(lat, lng)).then(h => { hyd = h; }).catch(() => {}));
    const areaP = waterAreaNote(lat, lng);
    await Promise.all(jobs);
    const ok = cands.filter(c => !c.err).sort((a, b) => a.ft - b.ft), errs = cands.filter(c => c.err).map(c => c.err);
    const area = await areaP;
    const hydLine = h => '<p class="sublead">Nearest public fire hydrant: about ' + num(Math.max(10, Math.round(h.ft / 10) * 10)) + ' feet away (' + esc(h.src) + '). A public hydrant sits on a public water main, so a main runs close to it; its size is not published.</p>';
    const foot = '<p class="fineprint">From each utility\'s public water map. Pressure, fire flow, capacity and permission to connect have to be confirmed with the utility. Private lines are not shown.' +
      (errs.length ? ' Not responding just now: ' + esc(Array.from(new Set(errs)).join('; ')) + '.' : '') + '</p>';
    if (!ok.length && hyd) return [{ title: 'Public water (from fire hydrants)', html: '<p class="lead">Water main near a hydrant about ' + num(Math.max(10, Math.round(hyd.ft / 10) * 10)) + ' feet away</p>' + hydLine(hyd) + area + foot }];
    if (!ok.length) {
      const covered = srcs.length || WGRID.some(s => gridCovers(s.g, lat, lng));
      return [{ title: 'Public water', html: '<p class="sublead">' + (covered ? 'No mapped public water main within about 2,000 feet.' : 'No utility here publishes a water main map.') + '</p>' + area + foot }];
    }
    const c = ok[0], mpp = 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, map.getZoom()) * 3.28084, at = c.ft <= Math.max(12, 10 * mpp);
    const rows = [['Utility', c.util], ['Diameter (in)', c.d], ['Material', c.m], ['Year installed', c.y]]
      .map(r => r[1] != null && r[1] !== '' ? '<dt>' + r[0] + '</dt><dd>' + esc(r[1]) + '</dd>' : '').join('');
    const others = [];
    ok.slice(1).forEach(o => { if (o.util !== c.util && others.length < 2 && !others.some(x => x.util === o.util)) others.push(o); });
    return [{ title: at && !c.within ? 'Public water main' : 'Nearest public water main', html: '<p class="lead">' + esc((c.d ? c.d + '-inch ' : '') + 'water main') + '</p>' +
      '<p class="sublead">' + (at && !c.within ? 'At this spot' : utilFt(c)) + '</p><dl>' + rows + '</dl>' +
      (hyd && hyd.ft < c.ft - 50 ? hydLine(hyd) : c.ft > 1000 ? '<p class="sublead">Some utilities (Raleigh Water, Charlotte, Durham, Winston-Salem, High Point, Wilmington and others) do not publish their water maps, so a closer main may exist.</p>' : '') + area +
      (others.length ? '<p class="sublead">Also nearby: ' + others.map(o => esc(o.util) + ', ' + utilShort(o)).join('; ') + '</p>' : '') + foot }];
  }
  H.water = {
    show() { water.vis = true; WGRID.forEach(s => s.g.show()); this.refresh(); },
    hide() { water.vis = false; WGRID.forEach(s => s.g.hide()); Object.keys(water.subs).forEach(i => { const s = water.subs[i]; if (s.on) { s.h.hide(); s.on = false; } }); },
    hydrants(z, sw, ne) {
      const hh = HSRC.map((s, i) => ({ s: s, i: 'h' + i })).filter(o => sHit(o.s, sw.lng(), sw.lat(), ne.lng(), ne.lat()));
      const show = z >= HYD_ZOOM ? hh : [], want = new Set(show.map(o => o.i));
      Object.keys(water.subs).filter(k => k[0] === 'h').forEach(k => { const s = water.subs[k]; if (s.on && !want.has(k)) { s.h.hide(); s.on = false; } });
      show.forEach(o => {
        let sub = water.subs[o.i];
        if (!sub) sub = water.subs[o.i] = { on: false, h: makeSewerSource(o.s, hydrantStyle, 'water', 'hydrant') };
        if (!sub.on) { sub.on = true; sub.h.show(); } else sub.h.refresh();
      });
      return hh.map(o => o.s.n);
    },
    refresh() {
      if (!water.vis) return;
      const z = map.getZoom(), b = map.getBounds();
      if (!b) return;
      const sw = b.getSouthWest(), ne = b.getNorthEast();
      const hits = WSRC.map((s, i) => ({ s: s, i: i })).filter(o => sHit(o.s, sw.lng(), sw.lat(), ne.lng(), ne.lat()));
      const show = z >= SEWER_ZOOM ? hits : [];
      const want = new Set(show.map(o => o.i));
      Object.keys(water.subs).filter(k => k[0] !== 'h').forEach(i => { const s = water.subs[i]; if (s.on && !want.has(+i)) { s.h.hide(); s.on = false; } });
      show.forEach(o => {
        let sub = water.subs[o.i];
        if (!sub) sub = water.subs[o.i] = { on: false, h: o.s.x ? makeServerDrawn(o.s, 'water') : makeSewerSource(o.s, waterStyle, 'water', 'water') };
        if (!sub.on) { sub.on = true; sub.h.show(); } else sub.h.refresh();
      });
      const hnames = this.hydrants(z, sw, ne);
      const names = Array.from(new Set(hits.map(o => o.s.n).concat(WGRID.filter(s => sHit(s, sw.lng(), sw.lat(), ne.lng(), ne.lat())).map(s => s.n))));
      rowState('water', !names.length && !hnames.length ? 'No utility in this view publishes a water main map. Turn on "Water service areas" to see who serves it.' :
        (names.length ? (z >= SEWER_ZOOM ? 'In this view: ' : 'Zoom in to see mains from: ') + names.join('; ') + '. ' : '') +
        (hnames.length ? (z >= HYD_ZOOM ? 'Fire hydrants (mains not published): ' : 'Zoom 15+ for fire hydrants from: ') + hnames.join('; ') + '.' : ''), 'info');
    },
    identify(lat, lng) { return [{ local: () => waterNearest(lat, lng) }]; }
  };

  // ------------------------------------------------------------------ legend
  function updateLegend() {
    const box = $('#legend'), parts = [];
    if (on.has('demographics')) {
      const cfg = DEMO[state.demoVar], b = cfg.breaks;
      const labels = ['Under ' + cfg.f(b[0])].concat(b.slice(0, -1).map((x, i) => cfg.f(x) + ' to ' + cfg.f(b[i + 1])), [cfg.f(b[b.length - 1]) + ' or more']);
      parts.push('<h4>' + cfg.name + ' <span style="font-weight:400">(' + cfg.unit + ')</span></h4>' + labels.map((l, i) => '<div class="row"><i style="background:' + RAMP[i] + '"></i>' + l + '</div>').join('') +
        '<p>' + (cfg.src || 'Census block groups, 2025 estimates.') + '</p>');
    }
    if (on.has('aadt-roads')) parts.push('<h4>Traffic volume <span style="font-weight:400">(vehicles a day)</span></h4>' + '<div style="display:flex;width:242px;max-width:100%">' + VOLUME.map((c, i) => '<div title="' + num(i * VOLUME_STEP) + (i < VOLUME.length - 1 ? ' to ' + num((i + 1) * VOLUME_STEP - 1) : ' or more') + '" style="flex:1;min-width:0;font-size:10px;white-space:nowrap"><div style="height:12px;background:' + c + '"></div>' + (i % 2 ? '' : i * VOLUME_STEP / 1000 + (i ? 'k' : '') + (i === VOLUME.length - 1 ? '+' : '')) + '</div>').join('') + '</div><p>Each color is a 5,000 step. NCDOT, 2025. Smaller roads appear as you zoom in.</p>');
    if (on.has('sewer')) parts.push('<h4>Sewer lines</h4><div class="row"><i style="background:#15803D;height:3px"></i>Gravity sewer</div><div class="row"><i style="background:#C2410C;height:3px"></i>Force main</div><div class="row"><i style="background:rgba(34,197,94,.25);border:1px solid #15803D"></i>Sewer service agreement area (Fayetteville and Cumberland County, 2020)</div><p>Thicker lines are larger pipes. Zoom 14+ to see them.</p>');
    if (on.has('water')) parts.push('<h4>Water lines</h4><div class="row"><i style="background:#2563EB;height:3px"></i>Public water main</div><div class="row"><i class="dot" style="background:#2563EB"></i>Fire hydrant (where mains are not published)</div><p>Thicker lines are larger mains. Zoom 14+ for mains, 15+ for hydrants.</p>');
    if (on.has('tanks')) parts.push('<h4>Storage tanks and contamination</h4>' + TANK_ORDER.split('').reverse().map(k => '<div class="row"><i class="dot" style="background:' + TANK[k].c + '"></i>' + TANK[k].n + '</div>').join('') + '<p>NC DEQ records. Zoom 12+ to see them; click for details.</p>');
    const own = LAYERS.filter(l => l.legend && on.has(l.id)).map(l => l.legend);  // layers an add-on brings with their own legend
    if (own.length) parts.unshift(own.join('<div style="height:8px"></div>'));
    box.hidden = !parts.length;
    box.innerHTML = parts.slice(0, 2).join('<div style="height:8px"></div>');
  }

  // ------------------------------------------------------------------ search
  // Places: Google Places API (New), same key as the map. Text search uses Pro fields and suggestions use Essentials, both with monthly free allowances.
  // Owner and Parcel ID: five counties are asked directly; NC OneMap covers the rest. Picking a result opens the spot like a click on the map.
  const box = $('#search-results');
  function searchResults(html) { box.hidden = !html; box.innerHTML = html || ''; box.classList.remove('picked'); }
  const PL = 'https://places.googleapis.com/v1/', AREA_T = /^(locality|sublocality.*|neighborhood|postal_code|administrative_area.*|colloquial_area|country|school_district)$/, ADDR_T = /^(street_address|premise|subpremise|route|intersection|plus_code)$/;
  const find = { seq: 0, token: null, timer: 0, places: [], marks: [], next: null, q: '', body: null, active: -1 };
  async function gPlaces(path, mask, body) {
    const r = await fetch(PL + path, { method: body ? 'POST' : 'GET', headers: Object.assign({ 'X-Goog-Api-Key': CFG.mapsKey, 'Content-Type': 'application/json' }, mask ? { 'X-Goog-FieldMask': mask } : {}), body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error('places ' + r.status);
    return r.json();
  }
  // what this person may look at: the whole map area, or a client's agreed area
  function searchLimit() { const x = map.get('restriction'); return x && x.latLngBounds ? new google.maps.LatLngBounds(x.latLngBounds.toJSON ? x.latLngBounds.toJSON() : x.latLngBounds) : null; }
  const rectOf = b => ({ rectangle: { low: { latitude: b.getSouthWest().lat(), longitude: b.getSouthWest().lng() }, high: { latitude: b.getNorthEast().lat(), longitude: b.getNorthEast().lng() } } });
  // zoomed out, look across the Carolinas; zoomed in, prefer what is in view
  const CAROLINAS = { rectangle: { low: { latitude: 32.0, longitude: -84.4 }, high: { latitude: 36.6, longitude: -75.4 } } };
  const whereTo = () => !map.getBounds() || map.getZoom() < 10 ? { locationRestriction: CAROLINAS } : { locationBias: rectOf(map.getBounds()) };
  const otherState = a => { const m = /, ([A-Z]{2})(?: \d{5}(?:-\d{4})?)?(?:, USA)?$/.exec(a || ''); return !!m && !/^(NC|SC)$/.test(m[1]); };
  function clearPlaces() { find.marks.forEach(m => m.setMap(null)); find.marks = []; find.places = []; find.next = null; find.active = -1; }
  function closeSearch() { find.seq++; clearTimeout(find.timer); clearPlaces(); searchResults(''); }
  const placeName = p => (p.displayName && p.displayName.text) || p.name0 || p.formattedAddress || 'Place';
  const shortAddr = a => String(a || '').replace(/, (USA|United States)$/, '');
  const isType = (p, rx) => (p.types || []).some(t => rx.test(t));
  function goPlace(p) {
    const loc = new google.maps.LatLng(p.location.latitude, p.location.longitude), area = isType(p, AREA_T) && !isType(p, ADDR_T);
    if (area && p.viewport) {
      map.fitBounds({ south: p.viewport.low.latitude, west: p.viewport.low.longitude, north: p.viewport.high.latitude, east: p.viewport.high.longitude });
      return;
    }
    const plain = isType(p, ADDR_T);
    const extra = plain ? [] : [{ title: 'Place', html: '<p class="lead">' + esc(placeName(p)) + '</p><p class="sublead">' + esc([p.primaryTypeDisplayName && p.primaryTypeDisplayName.text, shortAddr(p.formattedAddress)].filter(Boolean).join(', ')) + '</p>' +
      (p.businessStatus === 'CLOSED_PERMANENTLY' ? '<p class="sublead">Google lists this as permanently closed.</p>' : p.businessStatus === 'CLOSED_TEMPORARILY' ? '<p class="sublead">Google lists this as temporarily closed.</p>' : '') +
      '<p><a href="https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(placeName(p)) + '&query_place_id=' + encodeURIComponent(p.id || '') + '" target="_blank" rel="noopener">Hours, photos and reviews on Google Maps</a></p>' }];
    map.moveCamera({ center: loc, zoom: Math.max(17, Math.min(19, map.getZoom())) });
    google.maps.event.addListenerOnce(map, 'idle', () => handleClick(loc, extra));
  }
  function drawPlaces(more) {
    find.marks.forEach(m => m.setMap(null));
    find.marks = find.places.map((p, i) => new HtmlMarker({ lat: p.location.latitude, lng: p.location.longitude }, 'mk-place' + (i === find.active ? ' active' : ''), String(i + 1), () => pickPlace(i), placeName(p)));
    const top = box.scrollTop;
    searchResults('<div class="sr-bar"><span>' + plural(find.places.length, 'place') + (find.next ? '+' : '') + '</span><button type="button" data-do="area">Search this area</button><button type="button" data-do="clear">Clear</button></div>' +
      find.places.map((p, i) => '<button type="button" data-p="' + i + '"' + (i === find.active ? ' class="active"' : '') + '><b>' + (i + 1) + '</b> ' + esc(placeName(p)) + '<small>' + esc(shortAddr(p.formattedAddress)) +
        (p.businessStatus && p.businessStatus !== 'OPERATIONAL' ? ' (closed)' : '') + '</small></button>').join('') +
      (find.next ? '<button type="button" data-do="more" class="sr-more">Show more places</button>' : ''));
    if (more) box.scrollTop = top;
  }
  function pickPlace(i) { find.active = i; drawPlaces(true); shrink(); goPlace(find.places[i]); }
  // on a phone, make room for the details once something is picked
  function shrink() { box.classList.add('picked'); const a = box.querySelector('button.active'), bar = box.querySelector('.sr-bar'); if (a) { const y = a.offsetTop - (bar ? bar.offsetHeight : 0); if (y < box.scrollTop || a.offsetTop + a.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = y; } }
  async function placeSearch(q, how) {
    const my = ++find.seq, more = how === 'more', limit = searchLimit();
    clearTimeout(find.timer);
    const xy = /^\s*(-?\d{1,2}\.\d+)[,\s]+(-?\d{1,3}\.\d+)\s*$/.exec(q);
    if (xy) {
      const loc = new google.maps.LatLng(+xy[1], +xy[2]);
      closeSearch();
      if (limit && !limit.contains(loc)) { searchResults('<p>That point is outside this map.</p>'); return; }
      map.moveCamera({ center: loc, zoom: 17 });
      google.maps.event.addListenerOnce(map, 'idle', () => handleClick(loc));
      return;
    }
    if (!more) {
      clearPlaces(); searchResults('<p>Searching…</p>');
      find.q = q;
      find.body = { textQuery: q, pageSize: 20, regionCode: 'US', languageCode: 'en' };
      if (how === 'area') find.body.locationRestriction = rectOf(map.getBounds()); else Object.assign(find.body, whereTo());
    }
    let d;
    try {
      d = await gPlaces('places:searchText', 'nextPageToken,places.id,places.displayName,places.formattedAddress,places.location,places.viewport,places.types,places.primaryTypeDisplayName,places.businessStatus',
        more ? Object.assign({ pageToken: find.next }, find.body) : find.body);
    } catch (e) {
      if (my !== find.seq) return;
      if (more) { find.next = null; drawPlaces(true); return; }
      try {                                  // Google's address lookup still works if place search is down or over its limit
        const r = await geocoder.geocode({ address: q, componentRestrictions: { country: 'US' }, bounds: map.getBounds() }), g = r.results[0], v = g.geometry.viewport;
        if (limit && !limit.contains(g.geometry.location)) throw e;
        searchResults('');
        goPlace({ types: g.types.concat(g.types.some(t => AREA_T.test(t)) ? [] : ['street_address']), formattedAddress: g.formatted_address, location: { latitude: g.geometry.location.lat(), longitude: g.geometry.location.lng() },
          viewport: { low: { latitude: v.getSouthWest().lat(), longitude: v.getSouthWest().lng() }, high: { latitude: v.getNorthEast().lat(), longitude: v.getNorthEast().lng() } } });
      } catch (e2) { searchResults('<p>Google place search did not answer. Try again in a moment.</p>'); }
      return;
    }
    if (my !== find.seq) return;
    const got = (d.places || []).filter(p => p.location && (!limit || limit.contains({ lat: p.location.latitude, lng: p.location.longitude })));
    if (got.some(p => !otherState(p.formattedAddress))) for (let i = got.length - 1; i >= 0; i--) if (otherState(got[i].formattedAddress)) got.splice(i, 1);
    find.next = d.nextPageToken || null;
    find.places = find.places.concat(got.filter(p => !find.places.some(x => x.id === p.id)));
    if (!find.places.length) {
      searchResults('<p>' + (how === 'area' ? 'Nothing found in this view. Move the map or zoom out.' : 'No place found in this map\'s area. Add the town, or search owners instead.') + '</p><button type="button" data-do="owner">Search parcel owners for "' + esc(q) + '"</button>');
      return;
    }
    const first = find.places[0];
    if (!more && how !== 'area' && (find.places.length === 1 || isType(first, AREA_T) || isType(first, ADDR_T))) { clearPlaces(); searchResults(''); goPlace(first); return; }
    drawPlaces(more);
    if (!more && how !== 'area') {
      const bb = new google.maps.LatLngBounds();
      find.places.forEach(p => bb.extend({ lat: p.location.latitude, lng: p.location.longitude }));
      map.fitBounds(bb, 50);
      google.maps.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() > 16) map.setZoom(16); });
    }
  }
  // suggestions while typing
  const newToken = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'sas' + Date.now() + Math.random().toString(36).slice(2));
  async function suggest(q) {
    const my = ++find.seq;
    find.token = find.token || newToken();
    let d;
    try { d = await gPlaces('places:autocomplete', '', Object.assign({ input: q, sessionToken: find.token, includedRegionCodes: ['us'], languageCode: 'en', includeQueryPredictions: true }, whereTo())); } catch (e) { return; }
    if (my !== find.seq) return;
    const list = (d.suggestions || []).map(s => {
      const p = s.placePrediction, k = s.queryPrediction, f = (p || k).structuredFormat || {};
      return { id: p && p.placeId, types: (p && p.types) || [], text: (p || k).text.text, main: (f.mainText || {}).text || (p || k).text.text, sub: (f.secondaryText || {}).text || '' };
    }).filter(s => !otherState(s.text));
    clearPlaces();
    if (!list.length) { searchResults(''); return; }
    searchResults(list.map((s, i) => '<button type="button" data-s="' + i + '">' + esc(s.main) + (s.sub ? '<small>' + esc(shortAddr(s.sub)) + '</small>' : s.id ? '' : '<small>See all matches</small>') + '</button>').join('') + '<p class="sr-g">Suggestions by Google</p>');
    find.sugg = list;
  }
  async function pickSuggestion(s) {
    $('#search-q').value = s.text.replace(/, USA$/, '');
    if (!s.id) { find.token = null; placeSearch(s.text); return; }
    const my = ++find.seq, tk = find.token; find.token = null;
    searchResults('<p>Opening…</p>');
    try {
      const p = await gPlaces('places/' + encodeURIComponent(s.id) + '?languageCode=en&sessionToken=' + encodeURIComponent(tk || ''), 'id,formattedAddress,location,viewport,types');
      if (my !== find.seq) return;
      p.name0 = s.main;
      const limit = searchLimit();
      if (limit && !limit.contains({ lat: p.location.latitude, lng: p.location.longitude })) { searchResults('<p>That place is outside this map\'s area.</p>'); return; }
      searchResults(''); goPlace(p);
    } catch (e) { if (my === find.seq) placeSearch(s.text); }
  }

  // ---- parcels by owner or ID
  const SP = 'https://maps.wake.gov/arcgis/rest/services/Property/Parcels/MapServer/0';
  const cat = (...v) => v.map(x => String(x == null ? '' : x).trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
  const PSRC = [
    { c: 'Wake', u: SP, own: ['OWNER'], ids: ['PIN_NUM', 'REID'], out: 'SITE_ADDRESS,CITY_DECODE,CALC_AREA', m: a => ({ o: a.OWNER, s: a.SITE_ADDRESS, t: a.CITY_DECODE, ac: a.CALC_AREA, id: a.PIN_NUM }), key: a => "PIN_NUM = '" + a.PIN_NUM + "'" },
    { c: 'Durham', u: 'https://webgis2.durhamnc.gov/server/rest/services/PublicServices/Property/MapServer/4', own: ['PROPERTY_OWNER'], ids: ['PIN', 'REID'], out: 'LOCATION_ADDR,PHYADDR_CITY,CALCULATED_ACRES', m: a => ({ o: String(a.PROPERTY_OWNER || '').replace(/;\s*/g, '; '), s: a.LOCATION_ADDR, t: a.PHYADDR_CITY, ac: a.CALCULATED_ACRES, id: a.PIN }), key: a => "REID = '" + a.REID + "'" },
    { c: 'Guilford', u: 'https://gcgis.guilfordcountync.gov/arcgis/rest/services/GISDV/Parcels/MapServer/0', own: ['Owner'], ids: ['PIN', 'REID'], out: 'LOCATION_ADDR,Lot_Size', m: a => ({ o: String(a.Owner || '').replace(/;\s*/g, '; '), s: a.LOCATION_ADDR, ac: a.Lot_Size, id: a.PIN }), key: a => "REID = '" + a.REID + "'" },
    { c: 'Forsyth', u: 'https://maps.co.forsyth.nc.us/arcgis/rest/services/CAD/CAD_Parcels/MapServer/0', own: ['CURRENTOWNERNAME1', 'CURRENTOWNERNAME2'], ids: ['PIN', 'TAXPIN', 'REID'], out: 'PROPERTYADDRESS,CALCULATEDACREAGE', m: a => ({ o: [a.CURRENTOWNERNAME1, a.CURRENTOWNERNAME2].filter(x => x && String(x).trim()).join(', '), s: cat(a.PROPERTYADDRESS), ac: a.CALCULATEDACREAGE, id: a.PIN || a.TAXPIN }), key: a => "TAXPIN = '" + a.TAXPIN + "'" },
    { c: 'New Hanover', u: 'https://gis.nhcgov.com/server/rest/services/Layers/PropertyOwners/MapServer/0', geo: 'https://gis.nhcgov.com/server/rest/services/Layers/Parcels/MapServer/0', own: ['OWN1'], ids: ['MAPID', 'PARID'], out: 'ADRNO,ADRDIR,ADRSTR,ADRSUF,CITYNAME', m: a => ({ o: a.OWN1, s: cat(a.ADRNO, a.ADRDIR, a.ADRSTR, a.ADRSUF), t: a.CITYNAME, id: a.MAPID }), key: a => "PID = '" + a.PARID + "'" }
  ];
  const NCCO = 'Alamance,Alexander,Alleghany,Anson,Ashe,Avery,Beaufort,Bertie,Bladen,Brunswick,Buncombe,Burke,Cabarrus,Caldwell,Camden,Carteret,Caswell,Catawba,Chatham,Cherokee,Chowan,Clay,Cleveland,Columbus,Craven,Cumberland,Currituck,Dare,Davidson,Davie,Duplin,Durham,Edgecombe,Forsyth,Franklin,Gaston,Gates,Graham,Granville,Greene,Guilford,Halifax,Harnett,Haywood,Henderson,Hertford,Hoke,Hyde,Iredell,Jackson,Johnston,Jones,Lee,Lenoir,Lincoln,Macon,Madison,Martin,McDowell,Mecklenburg,Mitchell,Montgomery,Moore,Nash,New Hanover,Northampton,Onslow,Orange,Pamlico,Pasquotank,Pender,Perquimans,Person,Pitt,Polk,Randolph,Richmond,Robeson,Rockingham,Rowan,Rutherford,Sampson,Scotland,Stanly,Stokes,Surry,Swain,Transylvania,Tyrrell,Union,Vance,Wake,Warren,Washington,Watauga,Wayne,Wilkes,Wilson,Yadkin,Yancey'.split(',');
  const within = (pr, ms) => Promise.race([pr, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);
  const pf = { mode: '', q: '', county: '', rows: [] };
  // a point that is truly inside the lot, so opening a result looks up the right parcel
  function insidePoint(rings) {
    const area = r => Math.abs(r.reduce((s, p, i) => { const n = r[(i + 1) % r.length]; return s + p[0] * n[1] - n[0] * p[1]; }, 0));
    const big = rings.slice().sort((a, b) => area(b) - area(a))[0], ys = big.map(p => p[1]), y0 = Math.min(...ys), y1 = Math.max(...ys);
    let best = null;
    [0.5, 0.35, 0.65, 0.2, 0.8].forEach(f => {
      const y = y0 + (y1 - y0) * f, xs = [];
      rings.forEach(r => { for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y)) xs.push((r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]); });
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) if (!best || xs[i + 1] - xs[i] > best.w) best = { w: xs[i + 1] - xs[i], lng: (xs[i] + xs[i + 1]) / 2, lat: y };
    });
    return best || { lng: big[0][0], lat: big[0][1] };
  }
  async function parcelSearch(mode, q, county) {
    const my = ++find.seq;
    clearTimeout(find.timer); clearPlaces();
    Object.assign(pf, { mode: mode, q: q, county: county || '', rows: [] });
    const lit = s => s.replace(/'/g, "''"), up = q.toUpperCase().trim();
    const words = up.replace(/\./g, '').split(/[\s,;&%_]+/).filter(Boolean).slice(0, 6), bare = up.replace(/[^A-Z0-9]/g, '');
    if (mode === 'owner' ? !words.some(w => w.length > 1) : bare.length < 3) { searchResults('<p>Type a little more to search.</p>'); return; }
    const ids = Array.from(new Set([up, bare])).map(v => "'" + lit(v) + "'").join(', '), dash = /^\d{10,14}$/.test(bare) ? bare.slice(0, 4) + '-' + bare.slice(4, 6) + '-' + bare.slice(6, 10) : '';
    const byOwner = fs => words.map(w => '(' + fs.map(f => f + " LIKE '%" + lit(w) + "%'").join(' OR ') + ')').join(' AND ');
    const byId_ = fs => '(' + fs.map(f => f + ' IN (' + ids + ')' + (dash ? ' OR ' + f + " LIKE '" + dash + "%'" : '')).join(' OR ') + ')';
    const w = s => mode === 'owner' ? byOwner(s.own) : s.geo && dash ? s.ids[0] + " LIKE '" + dash + "%'" : byId_(s.ids);      // New Hanover's server refuses longer ID queries
    const line = words.map(x => x.replace(/[^A-Z0-9']+/g, '')).filter(Boolean), fwd = ' ' + line.join(' ') + ' ', back = ' ' + line.slice().reverse().join(' ') + ' ';
    const near = r => {          // best first: name starts with the words, then words side by side, then all whole words, then partial
      const s = ' ' + r.o.toUpperCase().replace(/\./g, '').replace(/[^A-Z0-9']+/g, ' ').trim() + ' ';
      return s.startsWith(fwd) || s.startsWith(back) ? 0 : s.includes(fwd) || s.includes(back) ? 1 : line.every(x => s.includes(' ' + x + ' ')) ? 2 : line.every(x => s.includes(' ' + x)) ? 3 : 4;
    };
    const add = (rows, full) => { if (my !== find.seq) return; rows.forEach(r => { r.o = cat(r.o); r.k = mode === 'owner' ? near(r) : 0; }); pf.rows = pf.rows.concat(rows); if (full) pf.cut = true; };
    pf.cut = false; pf.failed = []; pf.wait = 0;
    const purl = byId.parcels.url + '/1/query';
    const state = where => within(arc(purl, { where: '(' + where + ')', outFields: 'objectid,ownname,siteadd,scity,cntyname,parno,gisacres', returnGeometry: false, resultRecordCount: 200 }), 60000)   /* Johnston's city field in the state copy is wrong */.then(d => {
      const f = d.features || [];
      add(f.map(x => { const a = x.attributes; return { o: a.ownname, s: a.siteadd, t: a.cntyname === 'Johnston' ? '' : a.scity, ac: a.gisacres, id: a.parno, c: a.cntyname, u: purl, ask: { objectIds: a.objectid } }; }), f.length >= 200);
    });
    const stateW = mode === 'owner' ? byOwner(['ownname']) : byId_(['parno', 'altparno', 'nparno']);
    const jobs = PSRC.filter(s => !county || s.c === county).map(s => () => within(arc(s.u + '/query', { where: w(s), outFields: s.own.concat(s.ids, s.out).join(','), returnGeometry: false, resultRecordCount: 200 }), 15000).then(d => {
      const f = d.features || [];
      add(f.map(x => Object.assign(s.m(x.attributes), { c: s.c, u: (s.geo || s.u) + '/query', ask: { where: s.key(x.attributes) } })), f.length >= 200);
    }).catch(() => state('(' + stateW + ") AND cntyname = '" + s.c + "'")).catch(() => { pf.failed.push(s.c + ' County'); }));   // a county that is down: use the state's copy
    if (!county || !PSRC.some(s => s.c === county)) jobs.push(() => state('(' + stateW + ')' + (county ? " AND cntyname = '" + county + "'" : ' AND cntyname NOT IN (' + PSRC.map(s => "'" + s.c + "'").join(', ') + ')')).catch(() => { pf.failed.push(county ? county + ' County' : 'the state parcel map (the other 95 counties)'); }));
    pf.wait = jobs.length;
    drawParcels(my);
    await Promise.all(jobs.map(j => j().then(() => { if (my === find.seq) { pf.wait--; drawParcels(my); } })));
  }
  function drawParcels(my) {
    if (my !== find.seq) return;
    const seen = {}, rows = pf.rows.filter(r => { const k = r.c + '|' + r.id + '|' + r.o + '|' + r.s; return !seen[k] && (seen[k] = 1); }).sort((a, b) => a.k - b.k || a.o.localeCompare(b.o) || String(a.c).localeCompare(b.c));
    pf.shown = rows;
    const top = box.scrollTop, n = rows.length;
    searchResults('<div class="sr-bar"><span>' + (n ? num(n) + (pf.cut ? '+' : '') + ' found' + (pf.wait ? ', still searching…' : '') : pf.wait ? 'Searching…' : 'None found') + '</span><label class="sr" for="sr-county">County</label><select id="sr-county"><option value="">All counties</option>' +
      NCCO.map(c => '<option' + (c === pf.county ? ' selected' : '') + '>' + c + '</option>').join('') + '</select><button type="button" data-do="clear">Clear</button></div>' +
      rows.slice(0, 150).map((r, i) => '<button type="button" data-r="' + i + '">' + esc(r.o || 'Owner not listed') + '<small>' + esc([cat(r.s), cat(r.t), r.c + ' County', +r.ac ? Math.round(r.ac * 100) / 100 + ' ac' : '', pf.mode === 'pin' && r.id ? 'ID ' + r.id : ''].filter(Boolean).join(', ')) + '</small></button>').join('') +
      (!pf.wait && (n > 150 || pf.cut) ? '<p>There are more matches than this. Pick a county or add another word from the name.</p>' : '') +
      (!pf.wait && !n ? '<p>' + (pf.mode === 'owner' ? 'No parcel owner matches all of those words. Try fewer words, or the LLC name.' : 'No parcel has that ID. Check the number, or search by owner.') + '</p>' : '') +
      (pf.failed.length && !pf.wait ? '<p>Did not answer: ' + esc(pf.failed.join(', ')) + '. Try again in a moment.</p>' : ''));
    box.scrollTop = top;
  }
  async function openParcel(b, r) {
    const my = ++state.openSeq || (state.openSeq = 1);
    box.querySelectorAll('.active').forEach(x => x.classList.remove('active')); b.classList.add('active'); shrink();
    try {
      const d = await within(arc(r.u, Object.assign({ outFields: r.ask.where ? '*' : 'objectid', returnGeometry: true, outSR: 4326, geometryPrecision: 6 }, r.ask)), 25000);
      if (my !== state.openSeq) return;
      const rings = [].concat.apply([], (d.features || []).map(f => (f.geometry && f.geometry.rings) || []));
      if (!rings.length) throw new Error('no outline');
      const bb = new google.maps.LatLngBounds(), at = insidePoint(rings), limit = searchLimit();
      rings.forEach(q => q.forEach(p => bb.extend({ lat: p[1], lng: p[0] })));
      if (limit && !limit.contains({ lat: at.lat, lng: at.lng })) { b.insertAdjacentHTML('beforeend', '<small>Outside this map\'s area.</small>'); return; }
      if (!on.has('parcels')) setLayer('parcels', true);
      map.fitBounds(bb, 120);
      google.maps.event.addListenerOnce(map, 'idle', () => {
        if (my !== state.openSeq) return;
        if (map.getZoom() > 18) map.setZoom(18);
        handleClick(new google.maps.LatLng(at.lat, at.lng), [{ title: 'Found by ' + (pf.mode === 'owner' ? 'owner' : 'parcel ID') + ' search', html: '<p class="sublead">' + esc([r.o, cat(r.s), r.c + ' County', r.id ? 'ID ' + r.id : ''].filter(Boolean).join(', ')) + '</p>' }]);
      });
    } catch (e) { b.insertAdjacentHTML('beforeend', '<small>The parcel outline did not load. Try again.</small>'); }
  }
  function runSearch(mode, q) {
    q = q.trim();
    find.token = null;
    if (!q) { closeSearch(); return; }
    if (mode === 'address') placeSearch(q); else parcelSearch(mode, q, pf.mode === mode ? pf.county : '');
  }
  function wireSearch() {
    const sel = $('#search-mode'), inp = $('#search-q');
    sel.querySelector('option[value="address"]').textContent = 'Places';
    const hint = () => { inp.placeholder = { address: 'Business, address or town', owner: 'Owner name or LLC', pin: 'Parcel ID (PIN or REID)' }[sel.value]; };
    hint();
    $('#search').addEventListener('submit', e => { e.preventDefault(); runSearch(sel.value, inp.value); });
    sel.addEventListener('change', () => { hint(); closeSearch(); if (inp.value.trim()) runSearch(sel.value, inp.value); });
    inp.addEventListener('input', () => {
      clearTimeout(find.timer); const q = inp.value.trim();
      if (!q) { closeSearch(); return; }
      if (sel.value === 'address' && q.length >= 3) find.timer = setTimeout(() => suggest(q), 280);
    });
    inp.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' && !box.hidden) { const b = box.querySelector('button[data-s],button[data-p],button[data-r]'); if (b) { e.preventDefault(); b.focus(); } }
      if (e.key === 'Escape') closeSearch();
    });
    box.addEventListener('keydown', e => {
      if (e.key === 'Escape') { closeSearch(); inp.focus(); return; }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' || e.target.tagName !== 'BUTTON') return;
      const l = Array.from(box.querySelectorAll('button[data-s],button[data-p],button[data-r]')), i = l.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1);
      e.preventDefault(); if (i < 0) inp.focus(); else if (l[i]) l[i].focus();
    });
    box.addEventListener('change', e => { if (e.target.id === 'sr-county') parcelSearch(pf.mode, pf.q, e.target.value); });
    box.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const d = b.dataset;
      if (d.s != null) pickSuggestion(find.sugg[+d.s]);
      else if (d.p != null) pickPlace(+d.p);
      else if (d.r != null) openParcel(b, pf.shown[+d.r]);
      else if (d.do === 'clear') { closeSearch(); inp.value = ''; }
      else if (d.do === 'area') placeSearch(find.q, 'area');
      else if (d.do === 'more') { b.textContent = 'Loading…'; placeSearch(find.q, 'more'); }
      else if (d.do === 'owner') { sel.value = 'owner'; hint(); parcelSearch('owner', find.q, ''); }
    });
  }

  // ------------------------------------------------------------------ measure
  function measureStart() {
    state.measure = { pts: [], line: new google.maps.Polyline({ map: map, strokeColor: '#E11D48', strokeWeight: 3, clickable: false }),
      poly: new google.maps.Polygon({ map: map, strokeOpacity: 0, fillColor: '#E11D48', fillOpacity: 0.12, clickable: false }), dots: [] };
    $('#measure').hidden = false; $('#t-measure').setAttribute('aria-pressed', 'true');
    map.setOptions({ draggableCursor: 'crosshair' });
    measureRead();
  }
  function measureStop() {
    const m = state.measure;
    if (!m) return;
    m.line.setMap(null); m.poly.setMap(null); m.dots.forEach(d => d.setMap(null));
    state.measure = null;
    $('#measure').hidden = true; $('#t-measure').setAttribute('aria-pressed', 'false');
    map.setOptions({ draggableCursor: null });
  }
  function measureAdd(latLng) {
    const m = state.measure;
    m.pts.push(latLng);
    m.dots.push(new HtmlMarker({ lat: latLng.lat(), lng: latLng.lng() }, 'mk-vertex', '', null, ''));
    measureRead();
  }
  function measureRead() {
    const m = state.measure, S = google.maps.geometry.spherical;
    m.line.setPath(m.pts); m.poly.setPaths(m.pts.length >= 3 ? [m.pts] : []);
    if (m.pts.length < 2) { $('#m-read').textContent = m.pts.length ? 'Click the next point.' : 'Click the map to start measuring.'; return; }
    const ft = S.computeLength(m.pts) * 3.28084;
    let t = num(ft) + ' ft' + (ft >= 1320 ? ' (' + (ft / 5280).toFixed(2) + ' mi)' : '');
    if (m.pts.length >= 3) { const ac = S.computeArea(m.pts) / 4046.8564224; t += ', enclosing ' + (ac >= 100 ? num(ac) : ac.toFixed(2)) + ' acres'; }
    $('#m-read').textContent = t;
  }

  // ------------------------------------------------------------------ start-up
  function defineHtmlMarker() {
    HtmlMarker = class extends google.maps.OverlayView {
      constructor(pos, cls, text, onClick, title) {
        super();
        this.pos = new google.maps.LatLng(pos.lat, pos.lng); this.cls = cls; this.text = text; this.onClick = onClick; this.title = title; this.color = null;
        this.setMap(map);
      }
      onAdd() {
        const d = this.div = document.createElement('div');
        d.className = 'mk ' + this.cls; d.textContent = this.text;
        if (this.title) d.title = this.title;
        if (this.color) d.style.background = this.color;
        if (this.onClick) { d.addEventListener('click', e => { e.stopPropagation(); this.onClick(); }); google.maps.OverlayView.preventMapHitsFrom(d); }
        else d.style.pointerEvents = 'none';
        this.getPanes()[this.onClick ? 'overlayMouseTarget' : 'overlayLayer'].appendChild(d);
      }
      draw() {
        const p = this.getProjection().fromLatLngToDivPixel(this.pos);
        if (p && this.div) { this.div.style.left = p.x + 'px'; this.div.style.top = p.y + 'px'; }
      }
      onRemove() { if (this.div) { this.div.remove(); this.div = null; } }
    };
  }

  window.sightInit = async function () {
    await Promise.all(['maps', 'geometry', 'geocoding'].map(l => google.maps.importLibrary(l)));
    const h = readHash(), c = (h.c || '').split(',').map(Number);
    if (h.v && DEMO[h.v]) state.demoVar = h.v;
    map = new google.maps.Map($('#map'), {
      center: c.length === 2 && isFinite(c[0]) && isFinite(c[1]) ? { lat: c[0], lng: c[1] } : { lat: CFG.home.lat, lng: CFG.home.lng },
      zoom: +h.z || CFG.home.zoom, minZoom: 7, mapTypeId: h.b === 'hybrid' ? 'hybrid' : 'roadmap',
      restriction: { latLngBounds: CFG.bounds, strictBounds: false },
      mapTypeControl: false, streetViewControl: true, fullscreenControl: false, clickableIcons: false, gestureHandling: 'greedy', tilt: 0,
      zoomControlOptions: { position: google.maps.ControlPosition.RIGHT_TOP }, streetViewControlOptions: { position: google.maps.ControlPosition.RIGHT_TOP }
    });
    geocoder = new google.maps.Geocoder();
    defineHtmlMarker();
    $('#t-base').textContent = map.getMapTypeId() === 'hybrid' ? 'Street map' : 'Satellite';

    LAYERS.forEach(def => {
      if (def.id === 'parcels') H[def.id] = makeParcelLayer(def);
      else if (def.type === 'arcgis' || def.type === 'image') H[def.id] = makeImageLayer(def);
      else if (def.type === 'features') H[def.id] = makeFeatureLayer(def);
      if (def.elev) H[def.id].identify = (lat, lng) => [{ local: () => elevationAt(lat, lng) }];
      else if (def.type === 'grid') H[def.id] = def.overview ? makeTwoScaleGrid(def) : makeGridLayer(def);
    });
    Object.assign(H, window.SIGHT_HANDLERS || {});  // layers an add-on page brings (e.g. a team's private territory)
    buildLayerPanel();

    fetch('data/planned_facilities.json').then(r => r.json()).then(d => { planned.items = d; if (!d.length) rowEls.planned.hidden = true; else if (on.has('planned')) H.planned.show(); })
      .catch(() => { rowEls.planned.hidden = true; });
    fetch('data/nc_outline.geojson').then(r => r.json()).then(gj => {
      const o = new google.maps.Data({ map: map });
      o.addGeoJson(gj);
      o.setStyle({ fillOpacity: 0, strokeColor: '#0B1A33', strokeWeight: 1.5, strokeOpacity: 0.7, clickable: false });
    }).catch(() => {});

    const start = Array.from(new Set((h.l != null ? h.l.split(',').filter(Boolean) : CFG.defaultLayers).map(id => /^zoning-/.test(id) ? 'zoning' : id === 'jc-contours' ? 'contours' : id === 'jc-hydro' ? 'hydro' : id === 'jc-sewer' ? 'sewer' : id === 'aadt' ? 'aadt-roads' : id)));
    const zAbout = rowEls.zoning && rowEls.zoning.querySelector('.about');
    if (zAbout) zAbout.textContent = ' Zoning from ' + ZSRC.length + ' city and county map services. It appears once you zoom in to a covered area, and each source uses its own colors, so click a spot for the district. Covered: ' + ZSRC.map(s => s.n).join('; ') + '.';
    google.maps.event.addListenerOnce(map, 'idle', () => {
      start.forEach(id => setLayer(id, true, true));
      refreshHints(); updateLegend();
      let t = null;
      map.addListener('idle', () => {
        clearTimeout(t);
        t = setTimeout(() => { on.forEach(id => H[id].refresh()); refreshHints(); writeHash(); }, 250);
      });
    });
    map.addListener('click', e => handleClick(e.latLng));

    document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
    wireSearch();
    $('#panel-toggle').addEventListener('click', togglePanel);
    $('#t-base').addEventListener('click', () => {
      const sat = map.getMapTypeId() !== 'hybrid';
      map.setMapTypeId(sat ? 'hybrid' : 'roadmap');
      $('#t-base').textContent = sat ? 'Street map' : 'Satellite';
      writeHash();
    });
    $('#t-measure').addEventListener('click', () => state.measure ? measureStop() : measureStart());
    $('#m-undo').addEventListener('click', () => { const m = state.measure; if (m && m.pts.length) { m.pts.pop(); m.dots.pop().setMap(null); measureRead(); } });
    $('#m-clear').addEventListener('click', () => { measureStop(); measureStart(); });
    $('#m-done').addEventListener('click', measureStop);
    $('#t-share').addEventListener('click', () => {
      writeHash();
      const done = ok => { $('#t-share').textContent = ok ? 'Link copied' : 'Copy the address bar'; setTimeout(() => { $('#t-share').textContent = 'Copy link'; }, 2200); };
      if (navigator.clipboard) navigator.clipboard.writeText(location.href).then(() => done(true), () => done(false)); else done(false);
    });
    $('#t-print').addEventListener('click', () => window.print());
    $('#t-home').addEventListener('click', () => { map.moveCamera({ center: { lat: CFG.home.lat, lng: CFG.home.lng }, zoom: CFG.home.zoom }); });
    if (window.matchMedia('(max-width:760px)').matches) { /* phone: start with the map tall */ }
    window.SIGHT = { map: map, on: on, setLayer: setLayer, handleClick: handleClick, H: H, HtmlMarker: HtmlMarker, showTab: showTab, arc: arc, esc: esc };
    document.dispatchEvent(new Event('sight:ready'));
  };

  window.gm_authFailure = function () {
    $('#map').innerHTML = '<p style="padding:40px;color:#0B1A33;font-size:16px">The map could not start because the Google Maps key was rejected for this web address. Add this site to the key\'s allowed referrers in Google Cloud.</p>';
  };
  const s = document.createElement('script');
  s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(CFG.mapsKey) + '&v=weekly&loading=async&callback=sightInit';
  s.async = true;
  s.onerror = () => { $('#map').innerHTML = '<p style="padding:40px;color:#0B1A33">Google Maps did not load. Check the connection and reload.</p>'; };
  document.head.appendChild(s);
})();
