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

  // development territory outlines: one layer holding every outline this person is allowed to read
  let files = [];
  try {
    const r = await sb.from('team_files').select('key, body').like('key', '%/territory');
    if (!r.error) files = r.data || [];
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
