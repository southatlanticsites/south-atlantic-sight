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

  // clients don't get the South Atlantic Sites listings layer; admins and brokers do
  if (!S.me.is_admin && !S.me.is_broker) {
    window.SIGHT_LAYERS = window.SIGHT_LAYERS.filter(l => l.id !== 'listings');
    window.SIGHT_CONFIG.defaultLayers = window.SIGHT_CONFIG.defaultLayers.filter(id => id !== 'listings');
  }

  // title: a client sees their team's name, South Atlantic Sites sees the firm name
  const name = mine.length === 1 ? mine[0].name : 'South Atlantic Sight';
  const h = document.querySelector('#brand h1'); if (h) h.textContent = name;
  document.title = (name === 'South Atlantic Sight' ? name : name + ' | South Atlantic Sight');

  // development territory outlines: one layer holding every outline this person is allowed to read
  let files = [];
  try {
    const r = await sb.from('team_files').select('key, body').like('key', '%/territory');
    if (!r.error) files = r.data || [];
  } catch (e) { console.error('territory', e); }
  if (!files.length) return;

  window.SIGHT_LAYERS.unshift({
    id: 'territory', group: 'Property', name: 'Development territory', type: 'custom', swatch: 'line:#2F6FB5',
    note: 'Territory outlines traced from the maps the franchisee sent. They follow that drawing, not parcel or road lines, so treat them as close but not survey-exact.'
  });
  window.SIGHT_CONFIG.defaultLayers = ['territory'].concat(window.SIGHT_CONFIG.defaultLayers);
  let data = null;
  window.SIGHT_HANDLERS = Object.assign(window.SIGHT_HANDLERS || {}, {
    territory: {
      show() {
        if (!data) {
          data = new google.maps.Data();
          data.setStyle(f => {
            const c = f.getProperty('color') || '#2F6FB5';
            return { fillColor: c, fillOpacity: 0.12, strokeColor: c, strokeWeight: 2.5, strokeOpacity: 0.9, clickable: false, zIndex: 1 };
          });
          files.forEach(f => { try { data.addGeoJson(f.body); } catch (e) { console.error('territory', f.key, e); } });
        }
        data.setMap(window.SIGHT.map);
      },
      hide() { if (data) data.setMap(null); },
      refresh() {}
    }
  });
};
