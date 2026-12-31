// One-link map (map.southatlanticsites.com): the sign-in decides which team's map you get.
// Runs after sign-in and before the map loads. Everything private is read through the signed-in
// Supabase client, so the database's row-level security decides who sees what.
window.SIGHT_BEFORE_APP = async function (S) {
  const sb = S.sb;
  const mine = S.me.is_admin || S.me.is_broker ? [] : S.teams.filter(t => S.members.some(m => m.team_id === t.id && m.user_id === S.me.id));

  // Teams whose map is its own page (not this shared map). A client on such a team goes straight there;
  // the sign-in carries over because every page is on map.southatlanticsites.com.
  const OWN_PAGE = { 'Parkway Corporation': 'parkway-raleigh/', 'Primrose - Raleigh': 'primrose/raleigh/' };
  const pages = [...new Set(mine.map(t => OWN_PAGE[t.name]).filter(Boolean))];
  if (mine.length && pages.length === 1 && mine.every(t => OWN_PAGE[t.name] === pages[0])) {
    location.replace(new URL(pages[0], location.origin + '/').href);
    await new Promise(() => {});  // stop here while the browser moves to that page
  }

  // title: a client sees their team's name, South Atlantic Sites sees the firm name
  const name = mine.length === 1 ? mine[0].name : 'South Atlantic Sight';
  const h = document.querySelector('#brand h1'); if (h) h.textContent = name;
  document.title = (name === 'South Atlantic Sight' ? name : name + ' | South Atlantic Sight');

  // development territory outlines: only for teams this person is on, admins and brokers included (Mike, 2026-12-31)
  let files = [];
  try {
    const onTeam = id => S.members.some(m => m.team_id === id && m.user_id === S.me.id && (!m.expires_at || new Date(m.expires_at) > new Date())) ||
      S.teams.some(t => t.id === id && t.broker_team && t.owner_id === S.me.id);
    const r = await sb.from('team_files').select('team_id, key, body').like('key', '%/territory').order('key');
    if (!r.error) files = (r.data || []).filter(f => onTeam(f.team_id));
  } catch (e) { console.error('territory', e); }
  // usable acres and recorded sales: the files themselves are only sent to brokers and admins, so they are asked for here and not from the page
  if (S.me.is_admin || (S.me.is_broker && !S.me.broker_suspended)) {
    window.SIGHT_STAFF = true;                       // js/app.js shows sale prices on parcel cards only when this is set
    await Promise.all((window.SIGHT_BROKER_LAYERS ? ['map/usable.js?v=1'] : []).concat('map/sales.js?v=3').map(u => new Promise(done => { const s = document.createElement('script'); s.src = u; s.onload = s.onerror = done; document.head.appendChild(s); })));
  }
  if (window.SIGHT_BROKER_LAYERS) { try { window.SIGHT_BROKER_LAYERS(S); } catch (e) { console.error('broker layers', e); } }
  if (window.SIGHT_USABLE_LAYER) window.SIGHT_USABLE_LAYER();
  if (window.SIGHT_VAULT) { try { await window.SIGHT_VAULT(S); } catch (e) { console.error('vault', e); } }
  if (window.SIGHT_SALES_LAYER) window.SIGHT_SALES_LAYER(S);
  // other brokerages' listings: brokers and admins, only on this map (Mike, 2026-12-31)
  if (window.SIGHT_STAFF && window.SIGHT_BROKER_LAYERS) {
    await new Promise(done => { const s = document.createElement('script'); s.src = 'map/listings.js?v=1'; s.onload = s.onerror = done; document.head.appendChild(s); });
    if (window.SIGHT_LISTINGS) { try { await window.SIGHT_LISTINGS(S); } catch (e) { console.error('listings', e); } }
  }
  // shopping centers, in review: admins only for now (Mike, 2026-12-30), and only on this map
  if (S.me.is_admin && window.SIGHT_BROKER_LAYERS) {
    await new Promise(done => { const s = document.createElement('script'); s.src = 'map/centers.js?v=2'; s.onload = s.onerror = done; document.head.appendChild(s); });
    if (window.SIGHT_CENTERS) { try { await window.SIGHT_CENTERS(S); } catch (e) { console.error('centers', e); } }
  }
  // owner contact on the parcel card, in test: admins only for now (Mike, 2026-12-31), and only on this map
  if (S.me.is_admin && window.SIGHT_BROKER_LAYERS) {
    await new Promise(done => { const s = document.createElement('script'); s.src = 'map/owner.js?v=5'; s.onload = s.onerror = done; document.head.appendChild(s); });
    if (window.SIGHT_OWNER_CARD) { try { window.SIGHT_OWNER_CARD(S); } catch (e) { console.error('owner', e); } }
  }
  // Find and Sold tabs on the main map, for brokers and admins, not on phones (Mike, 2026-12-30). Same code as the parcel-finder page.
  if (window.SIGHT_STAFF && window.SIGHT_BROKER_LAYERS && !document.documentElement.classList.contains('phone')) {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'parcel-finder/finder.css?v=2'; document.head.appendChild(css);
    const load = u => new Promise((ok, no) => { const s = document.createElement('script'); s.src = u; s.onload = ok; s.onerror = () => no(new Error(u)); document.head.appendChild(s); });
    window.SIGHT_FINDER_TABS = true;
    try {
      await load('parcel-finder/finder.js?v=4'); await load('parcel-finder/sold.js?v=3');
      [['find', 'Find'], ['sold', 'Sold']].forEach(t => {
        document.getElementById('tab-admin-btn').insertAdjacentHTML('beforebegin', '<button role="tab" data-tab="' + t[0] + '" aria-selected="false">' + t[1] + '</button>');
        document.getElementById('tab-here').insertAdjacentHTML('afterend', '<section id="tab-' + t[0] + '" role="tabpanel" hidden><p class="loading">Loading…</p></section>');
      });
      document.addEventListener('click', e => { const a = e.target.closest && e.target.closest('a[href="parcel-finder/#sold"]'); if (a) { e.preventDefault(); document.querySelector('#tabs [data-tab=sold]').click(); } });
    } catch (e) { console.error('finder tabs', e); }
  }
  // one layer per team, named for the team. The first keeps the id 'territory' so saved links still open it.
  const layers = [], handlers = {};
  files.forEach((f, i) => {
    const id = i ? 'territory-' + f.key.replace(/\/territory$/, '').replace(/[^a-z0-9-]/gi, '-') : 'territory';
    const team = ((S.teams.find(t => t.id === f.team_id) || {}).name || '').replace(/^Scooter'?s - /i, '');
    layers.push({
      id: id, group: 'Property', name: 'Development territory' + (team ? ': ' + team : ''), type: 'custom', swatch: 'line:#2F6FB5',
      note: 'Territory outline traced from the map the franchisee sent. It follows that drawing, not parcel or road lines, so treat it as close but not survey-exact. Only this team sees it.'
    });
    let data = null;
    handlers[id] = {
      show() {
        if (!data) {
          data = new google.maps.Data();
          data.setStyle(x => {
            const c = x.getProperty('color') || '#2F6FB5';
            return { fillColor: c, fillOpacity: 0.12, strokeColor: c, strokeWeight: 2.5, strokeOpacity: 0.9, clickable: false, zIndex: 1 };
          });
          try { data.addGeoJson(f.body); } catch (e) { console.error('territory', f.key, e); }
        }
        data.setMap(window.SIGHT.map);
      },
      hide() { if (data) data.setMap(null); },
      refresh() {}
    };
  });
  window.SIGHT_LAYERS.unshift(...layers);
  window.SIGHT_CONFIG.defaultLayers = layers.map(l => l.id).concat(window.SIGHT_CONFIG.defaultLayers);
  window.SIGHT_HANDLERS = Object.assign(window.SIGHT_HANDLERS || {}, handlers);
};
