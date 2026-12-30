// SAS Vault layers: sale comps and distress signals copied from the firm's vault.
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
    warn: { c: '#1F2937', name: 'WARN layoff notice' }
  };
  const DEFS = [
    { id: 'vault-comps', layer: 'comps', name: 'Sale comps', swatch: 'dot:' + KIND.closed.c, kinds: ['closed', 'asking'],
      note: 'From the SAS Vault. Green is a closed sale, orange is an asking price, rent or reported sale. No price here has been checked against a deed. Click a pin or its parcel for details and the vault note.' },
    { id: 'vault-distress', layer: 'distress', name: 'Distress signals', swatch: 'dot:' + KIND.tax.c, kinds: ['tax', 'foreclosure', 'warn'],
      note: 'From the SAS Vault: unpaid property tax, tax foreclosures and layoff notices. Faded pins are resolved. Each card gives the date it was checked; confirm with the county before you call.' }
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
            const m = new window.SIGHT.HtmlMarker({ lat: p[0], lng: p[1] }, 'mk-vault ' + d.layer + (x.resolved ? ' resolved' : ''), d.layer === 'comps' ? '$' : '!',
              () => window.SIGHT.handleClick(new google.maps.LatLng(p[0], p[1])), KIND[x.kind].name + ': ' + x.name + (x.price ? ' (' + usd(x.price) + ')' : ''));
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
        return [{ local: () => Promise.resolve(hit.map(x => ({ title: d.layer === 'comps' ? 'Vault: sale comp' : 'Vault: distress signal', html: card(x) }))) }];
      }
    };
  });

  const G = 'SAS Vault (internal)';
  window.SIGHT_GROUPS.unshift(G);
  window.SIGHT_LAYERS.unshift(...DEFS.map(d => ({
    id: d.id, group: G, name: d.name, type: 'custom', swatch: d.swatch, note: d.note,
    legend: '<h4>' + d.name + '</h4>' + d.kinds.map(k => '<div class="row"><i class="dot" style="background:' + KIND[k].c + '"></i>' + KIND[k].name + '</div>').join('')
  })));
  window.SIGHT_HANDLERS = Object.assign(window.SIGHT_HANDLERS || {}, handlers);
};
