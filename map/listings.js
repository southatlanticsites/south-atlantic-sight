// Market listings: every brokerage's listings from the firm's Sheet "Market Listings - All Brokerages".
// For South Atlantic Sites admins and active brokers only (Mike, 2026-12-31). The data is never in this repo: it sits in Supabase
// (team_files, key 'sas/market-listings') and the database decides who can read it. map/hub.js loads this file for staff only.
// Copied each morning by vault-sync/Listings.gs.
window.SIGHT_LISTINGS = async function (S) {
  const KEY = 'sas/market-listings', ID = 'market-listings';
  const has = await S.sb.from('team_files').select('key').eq('key', KEY).limit(1);
  if (has.error || !has.data || !has.data.length) return;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => Math.round(n).toLocaleString('en-US'), acres = n => (Math.round(n * 100) / 100).toLocaleString('en-US');
  const web = u => /^https?:\/\//.test(u || '') ? u : '';
  const day = d => /^\d{4}-\d\d-\d\d$/.test(d || '') ? new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : d || '';
  const KIND = { Sale: ['#C2410C', 'For sale'], Lease: ['#0369A1', 'For lease'], Both: ['#7E22CE', 'For sale or lease'], '': ['#4B5563', 'Not stated'] };
  const kind = r => KIND[r.sl] ? r.sl : '';
  const TYPES = [['Land', /land|outparcel|\bpad\b|redevelop|\bacre/i], ['Retail', /retail|restaurant|\bbar\b|showroom|store|shop|commercial building|auto repair|wellness|\bgym\b|mixed/i], ['Office', /office/i], ['Medical', /medical|dental|health/i],
    ['Industrial and flex', /indust|flex|warehouse/i], ['Homes and multi-family', /resident|multi-?family|apartment/i]];
  const buckets = r => { const t = TYPES.filter(x => x[1].test(r.ty || '')).map(x => x[0]); return t.length ? t : ['Other or not stated']; };
  const plain = s => String(s || '').toLowerCase().replace(/[’']/g, '');
  const M = () => window.SIGHT.map;

  let rows = null, all = null, info = null, loading = null;
  const load = () => loading || (loading = S.sb.from('team_files').select('body').eq('key', KEY).limit(1).then(r => {
    if (r.error || !r.data.length) throw new Error('listings');
    info = r.data[0].body; rows = info.rows; all = rows.concat(info.waiting || []);
    all.forEach(x => { x.is = buckets(x); x.shape = x.ring ? decode(x.ring) : null; x.find = plain([x.n, x.a, x.c, x.z, x.f, x.b, x.ty, x.nt].join(' ')); });
  }).catch(e => { loading = null; throw e; }));
  // outlines are stored the way the map's own parcel files store them (encoded lat, lng at 1e-5 degrees)
  function decode(s) {
    const pts = []; let i = 0, la = 0, ln = 0;
    const next = () => { let sh = 0, v = 0, b; do { b = s.charCodeAt(i++) - 63; v |= (b & 31) << sh; sh += 5; } while (b >= 32); return v & 1 ? ~(v >> 1) : v >> 1; };
    while (i < s.length) { la += next(); ln += next(); pts.push([la / 1e5, ln / 1e5]); }
    return pts;
  }
  const inside = (p, lat, lng) => { let r = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][0] > lat) !== (p[j][0] > lat) && lng < (p[j][1] - p[i][1]) * (lat - p[i][0]) / (p[j][0] - p[i][0]) + p[i][1]) r = !r; return r; };

  // ---- filters. A size or price filter leaves out listings that don't state one; the count line says how many.
  const q = { text: '', sl: '', type: '', ac1: 0, ac2: 0, sf1: 0, sf2: 0, p2: 0, days: 0, firm: '' };
  const cutoff = () => { const d = new Date(Date.now() - q.days * 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const base = r => (!q.text || plain(q.text).split(/\s+/).every(w => r.find.includes(w))) && (!q.sl || r.sl === q.sl || r.sl === 'Both') && (!q.type || r.is.includes(q.type)) && (!q.firm || r.f === q.firm) && (!q.days || (r.seen || '') >= cutoff());
  const unknown = r => ((q.ac1 || q.ac2) && !r.ac) || ((q.sf1 || q.sf2) && !r.sf) || (q.p2 && !r.p);
  const passes = r => base(r) && !unknown(r) && (!q.ac1 || r.ac >= q.ac1) && (!q.ac2 || r.ac <= q.ac2) && (!q.sf1 || r.sf >= q.sf1) && (!q.sf2 || r.sf <= q.sf2) && (!q.p2 || r.p <= q.p2);

  // ---- pins: listings at the same spot share one, with a count
  let want = false, dots = null, spots = [];
  const spotKey = r => r.at[0].toFixed(4) + ',' + r.at[1].toFixed(4);
  function draw() {
    if (!want || !rows) return;
    if (!dots) { dots = new google.maps.Data(); dots.setStyle(f => f.getProperty('s')); }
    dots.forEach(f => dots.remove(f));
    const by = new Map();
    rows.filter(passes).forEach(r => { const k = spotKey(r); by.has(k) ? by.get(k).push(r) : by.set(k, [r]); });
    spots = [...by.values()].map(g => ({ at: g[0].at, g: g, size: g.length > 1 ? 9 : 6 }));
    spots.forEach(x => {
      const k = new Set(x.g.map(kind)), c = k.size === 1 ? KIND[[...k][0]][0] : KIND.Both[0], faded = x.g.every(r => /contract/i.test(r.st || ''));
      dots.add({ geometry: { lat: x.at[0], lng: x.at[1] }, properties: { s: { clickable: false, zIndex: 35, title: x.g.length > 1 ? x.g.length + ' listings' : head(x.g[0]),
        label: x.g.length > 1 ? { text: String(x.g.length), color: '#fff', fontSize: '11px', fontWeight: '700' } : undefined,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: x.size, fillColor: c, fillOpacity: faded ? 0.5 : 0.95, strokeColor: '#fff', strokeWeight: 1.5 } } } });
    });
    dots.setMap(M());
  }

  // ---- the card
  const head = r => r.n || r.a || r.c || 'Listing';
  const HOW = { address: 'Placed by street address, not matched to a parcel.', corner: 'The pin marks the street corner in the listing, not the property.' };
  function card(r) {
    const k = kind(r), row = (a, b) => b ? '<dt>' + a + '</dt><dd>' + b + '</dd>' : '';
    const place = [r.a && r.a !== r.n ? r.a : '', r.c, r.z].filter(Boolean).join(', ');
    const per = r.p && k !== 'Lease' ? [r.ac && r.is.includes('Land') ? '$' + num(r.p / r.ac) + ' an acre' : '', r.sf && !r.is.includes('Land') ? '$' + num(r.p / r.sf) + ' a sq ft' : ''].filter(Boolean).join(', ') : '';
    return '<p class="lead">' + esc(head(r)) + '</p>' + (place ? '<p class="sublead">' + esc(place) + '</p>' : '') +
      '<p><span class="tag" style="background:' + KIND[k][0] + '">' + KIND[k][1] + '</span>' + (r.st && r.st !== 'Active' ? ' <b>' + esc(r.st) + '</b>' : '') + '</p>' +
      '<dl>' + row('Asking price', r.p ? '$' + num(r.p) : '') + row('Works out to', per) + row('Lease rate', esc(r.r)) + row('Acres', r.ac ? acres(r.ac) : '') + row('Square feet', r.sf ? num(r.sf) : '') + row('Type', esc(r.ty)) +
      row('Firm', esc(r.f)) + row('Broker', esc(r.b)) + row('Notes', esc(r.nt)) + row('Came from', esc(r.src) + (r.last ? ', ' + esc(day(r.last)) : '')) + '</dl>' +
      (web(r.u) ? '<p><a href="' + esc(r.u) + '" target="_blank" rel="noopener">Open the listing</a></p>' : '') +
      '<p class="fineprint">' + (HOW[r.how] ? HOW[r.how] + ' ' : '') + 'Not checked with the listing broker. Confirm it is still available.</p>';
  }
  const cards = list => { const n = list.length, out = list.slice(0, 12).map(r => ({ title: 'Market listing', html: card(r) })); if (n > 12) out.push({ title: 'Market listing', html: '<p>' + (n - 12) + ' more here. Use the filters under the layer to narrow them down.</p>' }); return out; };

  // ---- filter box and list, under the layer's name
  const slot = () => { const i = document.querySelector('#tab-layers input[data-id="' + ID + '"]'); return i && i.closest('.layer').querySelector('.extra'); };
  function panel() {
    const el = slot(); if (!el || !rows) return;
    if (!el.firstChild) {
      const count = {}; all.forEach(r => { if (r.f) count[r.f] = (count[r.f] || 0) + 1; });
      const opt = (v, t) => '<option value="' + esc(v) + '">' + esc(t) + '</option>', nbr = (id, ph, step) => '<input type="number" id="' + id + '" min="0" step="' + step + '" aria-label="' + ph + '" placeholder="' + ph + '">';
      const t = new Date(info.asOf), old = Date.now() - t > 2 * 864e5;
      el.innerHTML = '<div class="ctr-box lst"><input type="search" id="lst-q" aria-label="Street, town, broker or word" placeholder="Street, town, broker or word">' +
        '<div class="lst-two"><select id="lst-sl" aria-label="Sale or lease">' + opt('', 'Sale and lease') + opt('Sale', 'For sale') + opt('Lease', 'For lease') + '</select>' +
        '<select id="lst-type" aria-label="Property type">' + opt('', 'All types') + TYPES.map(x => opt(x[0], x[0])).join('') + opt('Other or not stated', 'Other or not stated') + '</select>' +
        nbr('lst-ac1', 'Min acres', 0.5) + nbr('lst-ac2', 'Max acres', 0.5) + nbr('lst-sf1', 'Min SF', 500) + nbr('lst-sf2', 'Max SF', 500) + nbr('lst-p2', 'Max sale price', 50000) +
        '<select id="lst-days" aria-label="When it was added">' + opt('', 'Added any time') + opt(1, 'Added since yesterday') + opt(7, 'Added in 7 days') + opt(30, 'Added in 30 days') + '</select></div>' +
        '<select id="lst-firm" aria-label="Listing firm">' + opt('', 'All firms') + Object.keys(count).sort((a, b) => a.localeCompare(b)).map(f => opt(f, f + ' (' + count[f] + ')')).join('') + '</select>' +
        '<div id="lst-n" aria-live="polite"></div><div id="lst-list"></div>' +
        '<p class="meta">Copied ' + esc(t.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) + (old ? '. <b>The morning copy has not run for ' + Math.floor((Date.now() - t) / 864e5) + ' days.</b>' : '') + '</p></div>';
      let w = null; const on = (id, ev, k, n) => el.querySelector('#' + id).addEventListener(ev, e => { q[k] = n ? +e.target.value || 0 : e.target.value.trim(); clearTimeout(w); w = setTimeout(changed, 200); });
      on('lst-q', 'input', 'text'); on('lst-sl', 'change', 'sl'); on('lst-type', 'change', 'type'); on('lst-firm', 'change', 'firm'); on('lst-days', 'change', 'days', 1);
      [['lst-ac1', 'ac1'], ['lst-ac2', 'ac2'], ['lst-sf1', 'sf1'], ['lst-sf2', 'sf2'], ['lst-p2', 'p2']].forEach(x => on(x[0], 'input', x[1], 1));
      el.querySelector('#lst-list').addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (b) go(all[+b.dataset.i]); });
    }
    el.hidden = false; changed();
  }
  const MAX = 200;
  function changed() {
    const el = slot(); if (!el || !el.firstChild) return;
    const hit = all.map((r, i) => [r, i]).filter(x => passes(x[0])).sort((a, b) => (b[0].seen || '').localeCompare(a[0].seen || '') || !!b[0].at - !!a[0].at || !a[0].c - !b[0].c || (a[0].c || '').localeCompare(b[0].c || '') || head(a[0]).localeCompare(head(b[0])));
    const off = hit.filter(x => !x[0].at).length, blank = all.filter(r => base(r) && unknown(r)).length;
    el.querySelector('#lst-n').innerHTML = (hit.length ? num(hit.length) + (hit.length === 1 ? ' listing' : ' listings') + (off ? ', ' + num(off) + ' without a pin' : '') : 'No listings match. Clear a filter to see more.') +
      (blank ? '<br>' + num(blank) + ' more left out because they don\'t state that size or price.' : '');
    const facts = r => [r.p ? '$' + num(r.p) : '', r.r, r.ac ? acres(r.ac) + ' ac' : '', r.sf ? num(r.sf) + ' SF' : ''].filter(Boolean).slice(0, 3).join(', ');
    el.querySelector('#lst-list').innerHTML = hit.slice(0, MAX).map(([r, i]) => { const t = '<i style="background:' + KIND[kind(r)][0] + '"></i><span>' + esc(head(r)) + '<small>' + [esc([r.c, facts(r)].filter(Boolean).join('. ')), r.at ? '' : 'No pin: ' + esc((r.why || '').toLowerCase())].filter(Boolean).join('<br>') + '</small></span>';
      return r.at ? '<button type="button" data-i="' + i + '">' + t + '</button>' : web(r.u) ? '<a href="' + esc(r.u) + '" target="_blank" rel="noopener">' + t + '</a>' : '<div>' + t + '</div>'; }).join('') + (hit.length > MAX ? '<p>First ' + MAX + ' shown. Filter to see the rest.</p>' : '');
    draw();
  }
  function go(r) { M().moveCamera({ center: { lat: r.at[0], lng: r.at[1] }, zoom: Math.max(M().getZoom(), 17) }); window.SIGHT.handleClick(new google.maps.LatLng(r.at[0], r.at[1])); }

  const G = 'SAS Vault (internal)', L = window.SIGHT_LAYERS, first = L.findIndex(l => l.group === G);
  if (!window.SIGHT_GROUPS.includes(G)) window.SIGHT_GROUPS.unshift(G);
  L.splice(first < 0 ? 0 : first, 0, {
    id: ID, group: G, name: 'Market listings (all firms)', type: 'custom', swatch: 'dot:' + KIND.Sale[0],
    legend: '<h4>Market listings</h4>' + ['Sale', 'Lease', 'Both', ''].map(k => '<div class="row"><i class="dot" style="background:' + KIND[k][0] + '"></i>' + KIND[k][1] + '</div>').join('') + '<p>A number means several listings at one spot. Pale dots are under contract.</p>',
    note: 'Other brokerages\' listings from the vault table, copied each morning. They come from firm websites and listing emails, so this is not everything on the market and some may be gone. For brokers only: do not send to clients without checking with the listing broker.'
  });
  window.SIGHT_HANDLERS = Object.assign(window.SIGHT_HANDLERS || {}, {
    [ID]: {
      show() { want = true; load().then(() => { if (want) panel(); }).catch(e => { console.error('listings', e); const el = slot(); if (el && want) el.innerHTML = '<div class="meta">The listings could not be loaded. Turn the layer off and on to try again.</div>'; setTimeout(() => { if (el && !rows) el.innerHTML = ''; }, 8000); }); },
      hide() { want = false; if (dots) dots.setMap(null); const el = slot(); if (el) el.hidden = true; },
      refresh() {},
      identify(lat, lng) {
        if (!rows) return null;
        const px = 156543 * Math.cos(lat * Math.PI / 180) / Math.pow(2, M().getZoom());
        const dot = spots.map(x => [Math.hypot((x.at[0] - lat) * 111000, (x.at[1] - lng) * 90200) / px - x.size, x]).filter(x => x[0] < 4).sort((a, b) => a[0] - b[0])[0];
        const hit = dot ? dot[1].g : rows.filter(r => passes(r) && r.shape && inside(r.shape, lat, lng));
        return hit.length ? [{ local: () => Promise.resolve(cards(hit)) }] : null;
      }
    }
  });
};
