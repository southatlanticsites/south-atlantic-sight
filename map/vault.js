// SAS Vault layers: sale comps, distress signals, development cases and property news copied from the firm's vault.
// For South Atlantic Sites brokers only.
// The data is never in this repo. It sits in Supabase (team_files, key 'sas/vault-pins') under a team only the right
// people belong to, and the database's row-level security decides who can read it. Anyone else gets no rows back,
// so the layers are not even listed for them. Called by map/hub.js after sign-in and before the map loads.
window.SIGHT_VAULT = async function (S) {
  const KEY = 'sas/vault-pins';
  const has = await S.sb.from('team_files').select('key').eq('key', KEY).limit(1);
  if (has.error || !has.data || !has.data.length) return;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usd = n => '$' + Math.round(n).toLocaleString('en-US');
  const KIND = {
    closed: { c: '#15803D', name: 'Closed sale' },
    asking: { c: '#D97706', name: 'Asking price, rent or reported' },
    tax: { c: '#B91C1C', name: 'Unpaid property tax' },
    foreclosure: { c: '#7E22CE', name: 'Tax foreclosure' },
    warn: { c: '#1F2937', name: 'WARN layoff notice' },
    review: { c: '#BE185D', name: 'Filed or in review' },
    approved: { c: '#0F766E', name: 'Approved' },
    building: { c: '#1D4ED8', name: 'Under construction' },
    denied: { c: '#6B7280', name: 'Denied or withdrawn' }
  };
  const DEFS = [
    { id: 'vault-comps', layer: 'comps', name: 'Sale comps', swatch: 'dot:' + KIND.closed.c, kinds: ['closed', 'asking'],
      note: 'From the SAS Vault. Green is a closed sale, orange is an asking price, rent or reported sale. No price here has been checked against a deed. Click a pin or its parcel for details and the vault note.' },
    { id: 'vault-distress', layer: 'distress', name: 'Distress signals', swatch: 'dot:' + KIND.tax.c, kinds: ['tax', 'foreclosure', 'warn'],
      note: 'From the SAS Vault: unpaid property tax, tax foreclosures and layoff notices. Faded pins are resolved. Each card gives the date it was checked; confirm with the county before you call.' },
    { id: 'vault-cases', layer: 'cases', name: 'Development cases', swatch: 'dot:' + KIND.review.c, kinds: ['review', 'approved', 'building', 'denied'],
      note: 'Site plans, subdivisions and rezonings tracked in the SAS Vault, mostly Wake, Durham and Johnston counties. Not every case filed. Click a pin or the site for details, the city record and the vault note. Each card gives the date it was last checked.' }
  ];

  let rows = null, loading = null, info = {};
  function load() {
    if (!loading) loading = S.sb.from('team_files').select('body').eq('key', KEY).limit(1).then(r => {
      if (r.error || !r.data.length) { loading = null; throw new Error('vault pins'); }
      rows = r.data[0].body.rows; info = r.data[0].body;
      rows.forEach(x => { x.shapes = (x.rings || []).map(decode); });
    });
    return loading;
  }
  // outlines are stored the way the map's own parcel files store them (encoded lat, lng at 1e-5 degrees)
  function decode(s) {
    const pts = []; let i = 0, la = 0, ln = 0;
    const next = () => { let sh = 0, v = 0, b; do { b = s.charCodeAt(i++) - 63; v |= (b & 31) << sh; sh += 5; } while (b >= 32); return v & 1 ? ~(v >> 1) : v >> 1; };
    while (i < s.length) { la += next(); ln += next(); pts.push([la / 1e5, ln / 1e5]); }
    return pts;
  }
  function inside(p, lat, lng) {
    let r = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      if ((p[i][0] > lat) !== (p[j][0] > lat) && lng < (p[j][1] - p[i][1]) * (lat - p[i][0]) / (p[j][0] - p[i][0]) + p[i][1]) r = !r;
    }
    return r;
  }
  const near = (x, lat, lng) => x.pins.some(p => Math.hypot((p[0] - lat) * 364000, (p[1] - lng) * 295000) < 40);

  const MARK = { comps: '$', distress: '!', cases: '' }, TITLE = { comps: 'Vault: sale comp', distress: 'Vault: distress signal', cases: 'Vault: development case' };
  const web = u => /^https?:\/\//.test(u || '') ? u : '';
  function table(list) {
    return '<table>' + list.filter(x => x[1]).map(x => '<tr><th>' + esc(x[0]) + '</th><td>' + esc(x[1]) + '</td></tr>').join('') + '</table>';
  }
  const NOTE = x => '<p class="fineprint"><a href="https://drive.google.com/file/d/' + encodeURIComponent(x.note) + '/view" target="_blank" rel="noopener">Open the vault note</a></p>';
  function card(x) {
    const tag = '<span class="tag" style="background:' + KIND[x.kind].c + '">' + esc(x.resolved ? 'Resolved' : KIND[x.kind].name) + '</span> ';
    const head = '<p>' + tag + esc(x.name + (x.city ? ', ' + x.city : '')) + '</p>';
    if (x.layer === 'distress') {
      return head + table([['Owner in the note', x.owner], ['Total due', x.due ? usd(x.due) : ''], ['Tax years', x.years], ['Acres', x.ac], ['Property', x.type], ['Checked on', x.asOf]]) + NOTE(x);
    }
    if (x.layer === 'cases') {
      return '<p>' + tag + '<b>' + esc(x.title || x.no) + '</b></p>' + table([['Case', x.no], ['Location', x.name || x.city], ['Type', x.type], ['Status', x.status || x.stage], ['Use', x.use], ['Acres', x.ac], ['Homes proposed', x.units], ['Square feet proposed', x.sf ? x.sf.toLocaleString('en-US') : ''],
        ['Zoning', x.zoning], ['Zoning requested', x.to], ['Applicant or engineer', x.applicant], ['Filed', x.filed], ['Hearing', x.hearing], ['Decided', x.decided], ['Checked on', x.asOf]]) +
        (x.by === 'record' ? '' : '<p class="fineprint">Placed by street address or parcel ID. The site can cover more land than the outline shows.</p>') +
        (web(x.src) ? '<p class="fineprint"><a href="' + esc(x.src) + '" target="_blank" rel="noopener">City or county source</a></p>' : '') + NOTE(x);
    }
    const per = x.kind === 'closed' && x.price ? (x.ac ? usd(x.price / x.ac) + ' an acre' : '') + (x.ac && x.sf ? ', ' : '') + (x.sf ? usd(x.price / x.sf) + ' a sq ft' : '') : '';
    const chk = x.check === 'b' ? 'Shows the buyer as owner' + (x.countySale ? ', last sale ' + x.countySale : '') : x.check === 's' && x.kind === 'closed' ? 'Still shows the seller as owner' : '';
    return head + table([[x.kind === 'closed' ? 'Price' : 'Asking or reported', x.price ? usd(x.price) : ''], ['Lease terms', x.lease], ['Works out to', per], ['Date', x.date], ['Listed as', x.trans], ['Type', x.type],
      ['Acres', x.ac], ['Square feet', x.sf ? x.sf.toLocaleString('en-US') : ''], ['Buyer', x.buyer], ['Seller', x.seller], ['County record', chk]]) +
      (x.warn ? '<p><b>' + esc(x.warn) + '</b></p>' : '') +
      (x.condo ? '<p class="fineprint">This was a condo unit. The pin marks the whole building or park.</p>' : '') +
      '<p class="fineprint">Price not verified against the deed.</p>' + NOTE(x);
  }

  // under the layer's name: when the vault was last copied, and which notes have no pin
  function status(d) {
    const box = document.querySelector('#tab-layers input[data-id="' + d.id + '"]'), el = box && box.closest('.layer').querySelector('.extra');
    if (!el) return;
    const t = new Date(/T/.test(info.asOf) ? info.asOf : info.asOf + 'T12:00:00'), old = Date.now() - t > 2 * 864e5;
    const wait = (info.waiting || []).filter(w => w.layer === d.layer && !w.skip);
    el.innerHTML = '<div class="meta">Copied from the vault ' + esc(t.toLocaleString('en-US', /T/.test(info.asOf) ? { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' })) +
      (old ? '. <b>The nightly copy has not run for ' + Math.floor((Date.now() - t) / 864e5) + ' days.</b>' : '') + '</div>' +
      (wait.length ? '<details class="meta"><summary>' + wait.length + (wait.length === 1 ? ' note has' : ' notes have') + ' no pin yet</summary><ul class="vault-wait">' + wait.map(w =>
        '<li><a href="https://drive.google.com/file/d/' + encodeURIComponent(w.note) + '/view" target="_blank" rel="noopener">' + esc(w.name) + '</a><br>' + esc(w.why) + '</li>').join('') + '</ul></details>' : '');
  }

  const handlers = {};
  DEFS.forEach(d => {
    let marks = [], want = false;
    const clear = () => { marks.forEach(m => m.setMap(null)); marks = []; };
    handlers[d.id] = {
      show() {
        want = true;
        load().then(() => {
          if (!want) return;
          clear();
          rows.filter(x => x.layer === d.layer).forEach(x => x.pins.forEach(p => {
            const m = new window.SIGHT.HtmlMarker({ lat: p[0], lng: p[1] }, 'mk-vault ' + d.layer + (x.resolved ? ' resolved' : '') + (x.kind === 'denied' ? ' denied' : ''), MARK[d.layer],
              () => window.SIGHT.handleClick(new google.maps.LatLng(p[0], p[1])), KIND[x.kind].name + ': ' + (x.title || x.name) + (x.price ? ' (' + usd(x.price) + ')' : ''));
            m.color = KIND[x.kind].c;
            marks.push(m);
          }));
          status(d);
        }).catch(e => console.error('vault', e));
      },
      hide() { want = false; clear(); },
      refresh() {},
      identify(lat, lng) {
        if (!rows) return null;
        const hit = rows.filter(x => x.layer === d.layer && (near(x, lat, lng) || x.shapes.some(p => inside(p, lat, lng))));
        if (!hit.length) return null;
        return [{ local: () => Promise.resolve(hit.map(x => ({ title: TITLE[d.layer], html: card(x) }))) }];
      }
    };
  });

  // ---- property news: headlines filed by town in the vault's submarket notes
  const CAT = { Transaction: '#15803D', Development: '#BE185D', Occupier: '#1D4ED8', 'Zoning & Policy': '#7A4EA3', Other: '#6B7280' };
  const news = { cats: new Set(), days: 90, town: null, marks: [], want: false };
  const cat = i => Object.keys(CAT).find(k => (i.c || '').startsWith(k)) || 'Other';
  const day = t => new Date(t + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  function headlines(anyTown) {
    const cut = new Date(Date.now() - news.days * 864e5).toISOString().slice(0, 10), out = [];
    (info.news || []).forEach(t => t.items.forEach(i => { if (i.d >= cut && (!news.cats.size || news.cats.has(cat(i))) && (anyTown || !news.town || news.town === t.note)) out.push(Object.assign({ town: t }, i)); }));
    return out.sort((a, b) => a.d < b.d ? 1 : a.d > b.d ? -1 : 0);
  }
  function newsMarks() {
    news.marks.forEach(m => m.setMap(null)); news.marks = [];
    if (!news.want) return;
    const by = {};
    headlines(true).forEach(i => { if (i.town.at) (by[i.town.note] = by[i.town.note] || []).push(i); });
    Object.values(by).forEach(g => {
      const t = g[0].town, n = {}; g.forEach(i => { n[cat(i)] = (n[cat(i)] || 0) + 1; });
      const m = new window.SIGHT.HtmlMarker({ lat: t.at[0], lng: t.at[1] }, 'mk-count', String(g.length), () => { news.town = t.note; newsPane(); window.SIGHT.showTab('news'); }, t.town + ': ' + g.length + (g.length === 1 ? ' headline' : ' headlines'));
      m.color = CAT[Object.keys(n).sort((a, b) => n[b] - n[a])[0]]; news.marks.push(m);
    });
  }
  function newsPane() {
    const pane = document.getElementById('tab-news'); if (!pane) return;
    const list = headlines(), one = news.town && info.news.find(t => t.note === news.town), many = new Map();
    list.forEach(i => { const k = i.u || i.t + i.d; many.has(k) ? many.get(k).towns.push(i.town) : many.set(k, Object.assign({ towns: [i.town] }, i)); });   // one story filed under several towns
    const show = [...many.values()];
    pane.innerHTML = '<div class="chips">' + Object.keys(CAT).map(c => '<button type="button" data-c="' + esc(c) + '" aria-pressed="' + news.cats.has(c) + '">' + esc(c) + '</button>').join('') + '</div>' +
      '<p class="filterline"><label>Published in the last <select>' + [30, 90, 180, 365].map(d => '<option' + (d === news.days ? ' selected' : '') + '>' + d + '</option>').join('') + '</select> days</label></p>' +
      '<p class="filterline">' + show.length + (show.length === 1 ? ' headline' : ' headlines') + (one ? ' in ' + esc(one.town) + ' <button class="more" type="button" data-all="1">Show all towns</button>' : '') + ', from the SAS Vault</p>' +
      (show.length ? show.map(i => '<div class="item">' + (web(i.u) ? '<a class="t" href="' + esc(i.u) + '" target="_blank" rel="noopener">' + esc(i.t) + '</a>' : '<span class="t">' + esc(i.t) + '</span>') +
        '<div class="m"><span class="tag" style="background:' + CAT[cat(i)] + '">' + esc(cat(i)) + '</span>' + esc(day(i.d)) + ' &nbsp;' + i.towns.map(t => t.at ? '<button type="button" data-t="' + esc(t.note) + '">' + esc(t.town) + '</button>' : esc(t.town)).join(', ') + '</div>' +
        (i.x ? '<details class="m"><summary>Our notes</summary>' + esc(i.x) + ' <a href="https://drive.google.com/file/d/' + encodeURIComponent(i.town.note) + '/view" target="_blank" rel="noopener">Open the vault note</a></details>' : '') + '</div>').join('')
        : '<p class="empty">No headlines match. Clear a filter or widen the date range.</p>');
    pane.querySelectorAll('.chips button').forEach(b => b.addEventListener('click', () => { const c = b.dataset.c; news.cats.has(c) ? news.cats.delete(c) : news.cats.add(c); newsPane(); newsMarks(); }));
    pane.querySelector('select').addEventListener('change', e => { news.days = +e.target.value; newsPane(); newsMarks(); });
    const all = pane.querySelector('[data-all]'); if (all) all.addEventListener('click', () => { news.town = null; newsPane(); });
    pane.querySelectorAll('[data-t]').forEach(b => b.addEventListener('click', () => { const t = info.news.find(t => t.note === b.dataset.t); window.SIGHT.map.moveCamera({ center: { lat: t.at[0], lng: t.at[1] }, zoom: Math.max(window.SIGHT.map.getZoom(), 11) }); }));
  }
  handlers['vault-news'] = {
    show() { news.want = true; load().then(() => { newsPane(); newsMarks(); status(NEWS); }).catch(e => console.error('vault', e)); },
    hide() { news.want = false; newsMarks(); }, refresh() {}
  };
  const NEWS = { id: 'vault-news', layer: 'news', name: 'Property news', swatch: CAT.Development, note: 'Triangle Business Journal headlines filed in the SAS Vault each week, mostly the Triangle. The number is how many headlines a town has; pins sit at the town, not the property. Click one to read them in the News tab.' };
  const tabs = document.getElementById('tabs'), here = tabs && tabs.querySelector('[data-tab="here"]');
  if (here && !document.getElementById('tab-news')) {
    here.insertAdjacentHTML('afterend', '<button role="tab" data-tab="news" aria-selected="false">News</button>');
    document.getElementById('tab-here').insertAdjacentHTML('afterend', '<section id="tab-news" role="tabpanel" hidden><p class="empty">Loading headlines…</p></section>');
    tabs.querySelector('[data-tab="news"]').addEventListener('click', () => load().then(newsPane).catch(() => { document.getElementById('tab-news').innerHTML = '<p class="empty">Headlines could not be loaded. Reload the page to try again.</p>'; }));
  }

  const G = 'SAS Vault (internal)';
  window.SIGHT_GROUPS.unshift(G);
  window.SIGHT_LAYERS.unshift(...DEFS.map(d => ({
    id: d.id, group: G, name: d.name, type: 'custom', swatch: d.swatch, note: d.note,
    legend: '<h4>' + d.name + '</h4>' + d.kinds.map(k => '<div class="row"><i class="dot" style="background:' + KIND[k].c + '"></i>' + KIND[k].name + '</div>').join('')
  })).concat([{ id: NEWS.id, group: G, name: NEWS.name, type: 'custom', swatch: NEWS.swatch, note: NEWS.note,
    legend: '<h4>Property news</h4>' + Object.keys(CAT).map(c => '<div class="row"><i class="dot" style="background:' + CAT[c] + '"></i>' + esc(c) + '</div>').join('') }]));
  window.SIGHT_HANDLERS = Object.assign(window.SIGHT_HANDLERS || {}, handlers);
};
