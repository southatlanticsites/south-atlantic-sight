// Search area for this team map: a 5-mile ring around the NC State Capitol (center of downtown Raleigh).
// The map opens on it, and the "Search area" button returns to it.
(function () {
  const CAPITOL = { lat: 35.7803584, lng: -78.6391291 }; // 1 E Edenton St, geocoded with Google
  const MILES = 5;
  window.SIGHT_CONFIG.home = { lat: CAPITOL.lat, lng: CAPITOL.lng, zoom: 12 };
  window.SIGHT_LAYERS.unshift({
    id: 'radius', group: 'Property', name: '5-mile search area', type: 'custom', swatch: 'line:#2F6FB5',
    note: 'A straight-line 5-mile circle around the NC State Capitol, the radius used for the Dec 14, 2026 site search.'
  });
  window.SIGHT_CONFIG.defaultLayers = ['radius'].concat(window.SIGHT_CONFIG.defaultLayers);

  let ring = null;
  window.SIGHT_HANDLERS = Object.assign(window.SIGHT_HANDLERS || {}, {
    radius: {
      show() {
        if (!ring) ring = new google.maps.Circle({
          center: CAPITOL, radius: MILES * 1609.344, clickable: false, zIndex: 1,
          strokeColor: '#2F6FB5', strokeWeight: 2.5, strokeOpacity: 0.9, fillColor: '#2F6FB5', fillOpacity: 0.05
        });
        ring.setMap(window.SIGHT.map);
      },
      hide() { if (ring) ring.setMap(null); },
      refresh() {}
    }
  });
})();
