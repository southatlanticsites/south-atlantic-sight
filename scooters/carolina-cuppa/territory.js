// Development territory outlines for this team map.
// The outlines come from Scooter's territory drawings, so they are NOT in this public repo: they live in
// Supabase (team_files, key 'scooters-carolina-cuppa/territory') and only signed-in team members see them.
// Each feature carries its own color in properties.color.
(function () {
  const KEY = 'scooters-carolina-cuppa/territory';
  window.SIGHT_LAYERS.unshift({
    id: 'territory', group: 'Property', name: 'Development territory: Carolina Cuppa', type: 'custom', swatch: 'line:#2F6FB5',
    note: 'Traced from the territory maps Scooter\'s sent (Sept 2026): blue is Hillsborough and Durham, orange is Pittsboro. The edges follow those drawings, not parcel or road lines, so treat them as close but not survey-exact.'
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
          window.SIGHT_SB.from('team_files').select('body').eq('key', KEY).limit(1)
            .then(r => { if (r.error) throw r.error; if (r.data[0]) data.addGeoJson(r.data[0].body); })
            .catch(e => console.error('territory', e));
        }
        data.setMap(window.SIGHT.map);
      },
      hide() { if (data) data.setMap(null); },
      refresh() {}
    }
  });
})();
