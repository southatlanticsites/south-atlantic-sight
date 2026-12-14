// Downtown Raleigh parking map for Parkway Corporation. Static page on GitHub Pages.
// Sign-in, the site list and the notes live in Supabase (same project and logins as the
// Culver's map). Row-level security lets only the Parkway team and SAS admins read them.
// Only public city zoning (zoning.json) is stored in this repo.
(function () {
  'use strict';
  var CFG = window.SIGHT_CONFIG || {}, CC = window.CULVERS_CONFIG || {};
  var MAP_KEY = 'parkway-raleigh', MAP_URL = location.origin + location.pathname.replace(/index\.html$/, '');
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var money = function (v) { return v ? '$' + (v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : Math.round(v).toLocaleString()) : '—'; };
  var num = function (v) { return v == null ? '—' : Math.round(v).toLocaleString(); };
  var HEX = { 'Surface lot': '#e4572e', 'Parking deck': '#1f5c8b', 'Noted site': '#7a3db8' };
  var ZC = [['DX', '#b85fa3', 'Downtown mixed use'], ['CX', '#d96b6b', 'Commercial mixed use'], ['OX', '#5f86cf', 'Office mixed use'], ['IX', '#a8875a', 'Industrial mixed use'], ['NX', '#e3a13f', 'Neighborhood mixed use'], ['RX', '#d8c14a', 'Residential mixed use'], ['PD', '#4fa77c', 'Planned development'], ['OP', '#3fa9ad', 'Office park'], ['R-', '#e0d56f', 'Residential'], ['IH', '#8a7250', 'Heavy industrial']];
  var zcol = function (z) { z = z || ''; for (var i = 0; i < ZC.length; i++) if (z.indexOf(ZC[i][0]) === 0) return ZC[i][1]; return '#999999'; };

  var S = [], byId = {}, NOTES = {}, MK = {}, MKOFF = [], MKASOF = '', mktMarkers = [], SB = null, ME = null, TEAM = null, map, siteData, zoneData, ovlData, dtData, sel = null, tip, info;
  var state = { q: '', kinds: { 'Surface lot': 1, 'Parking deck': 1, 'Noted site': 1 }, f: {}, sort: 'ac' };

  var isPrivate = function (s) { return !s.tags.some(function (t) { return /City of Raleigh|Public|Religious|Condo/.test(t); }); };
  var devFlag = function (s) { return s.tags.some(function (t) { return /Development|construction/.test(t); }); };
  var notesFor = function (s) { return NOTES[s.id] || []; };
  var nn = function (s) { return notesFor(s).length; };
  var mk = function (s) { return MK[s.id] || []; };
  var mkOps = function (items) { var o = []; items.forEach(function (x) { var n = x.op || 'Operator not listed'; if (o.indexOf(n) < 0) o.push(n); }); return o; };
  var lastNote = function (s) { var n = notesFor(s); return n.length ? n[n.length - 1].created_at : ''; };

  function kpis() {
    var lots = S.filter(function (s) { return s.kind === 'Surface lot'; });
    var ac = lots.reduce(function (a, s) { return a + s.ac; }, 0);
    var priv = lots.filter(isPrivate).reduce(function (a, s) { return a + s.ac; }, 0);
    var decks = S.filter(function (s) { return s.kind === 'Parking deck'; }).length;
    var k = [[lots.length, 'surface lots'], [ac.toFixed(0) + ' ac', 'in surface lots'], [Math.round(100 * priv / ac) + '%', 'of that acreage privately held'], [decks, 'deck parcels'], [S.filter(nn).length, 'sites with our notes'], [S.filter(function (s) { return mk(s).length; }).length, 'marketed for parking']];
    $('#kpis').innerHTML = k.map(function (x) { return '<div class="kpi"><b>' + esc(x[0]) + '</b><span>' + esc(x[1]) + '</span></div>'; }).join('');
  }

  function match(s) {
    if (!state.kinds[s.kind]) return false;
    if (state.f.notes && !nn(s)) return false;
    if (state.f.news && !s.news.length) return false;
    if (state.f.mkt && !mk(s).length) return false;
    if (state.f['private'] && !isPrivate(s)) return false;
    if (state.f.dev && !devFlag(s)) return false;
    if (state.q) {
      var hay = [s.name, s.owner, s.mail].concat(s.addr, s.pins, s.tags, s.zoning.map(function (z) { return z.code; })).join(' ').toLowerCase();
      var words = state.q.toLowerCase().split(/\s+/);
      for (var i = 0; i < words.length; i++) if (hay.indexOf(words[i]) < 0) return false;
    }
    return true;
  }

  function sorted(a) {
    var k = state.sort;
    return a.slice().sort(function (x, y) {
      if (k === 'ac') return y.ac - x.ac;
      if (k === 'val') return y.land - x.land;
      if (k === 'owner') return x.owner.localeCompare(y.owner);
      if (k === 'sale') return String(y.sale || '').localeCompare(String(x.sale || ''));
      if (k === 'mkt') return (mk(y).length ? 1 : 0) - (mk(x).length ? 1 : 0) || y.ac - x.ac;
      if (k === 'recent') return String(lastNote(y)).localeCompare(String(lastNote(x))) || y.ac - x.ac;
      return ((nn(y) * 2 + y.news.length) - (nn(x) * 2 + x.news.length)) || y.ac - x.ac;
    });
  }

  function render() {
    var vis = S.filter(match);
    $('#count').textContent = vis.length + ' of ' + S.length + ' sites';
    $('#list').innerHTML = sorted(vis).map(function (s) {
      var c = nn(s), flags = (c ? '<span class="flag n1">' + c + ' note' + (c > 1 ? 's' : '') + '</span>' : '') +
        (s.news.length ? '<span class="flag n2">' + s.news.length + ' news</span>' : '') +
        (mk(s).length ? '<span class="flag n3">' + esc(mkOps(mk(s)).join(', ')) + '</span>' : '') +
        (s.zoning[0] ? '<span class="flag">' + esc(s.zoning[0].code) + '</span>' : '') +
        s.tags.filter(function (t) { return !/City|Public/.test(t); }).slice(0, 2).map(function (t) { return '<span class="flag">' + esc(t.replace(' (by mailing address)', '')) + '</span>'; }).join('');
      return '<button class="item' + (sel === s.id ? ' on' : '') + '" role="listitem" data-id="' + esc(s.id) + '"><span class="dot" style="background:' + HEX[s.kind] + '"></span><span class="n">' + esc(s.name) + '</span><span class="a">' + s.ac.toFixed(2) + ' ac</span><span class="o">' + esc(s.owner) + '</span><span class="flags">' + flags + '</span></button>';
    }).join('') || '<p class="empty" style="padding:14px">No sites match these filters.</p>';
    if (siteData) siteData.setStyle(styleFor);
  }

  function styleFor(f) {
    var s = byId[f.getProperty('id')], c = HEX[s.kind], on = match(s), me = s.id === sel;
    if (!on) return { strokeColor: c, strokeOpacity: 0.2, strokeWeight: 0.6, fillColor: c, fillOpacity: 0.05, zIndex: 1 };
    return { strokeColor: c, strokeOpacity: 1, strokeWeight: me ? 4 : 1.5, fillColor: c, fillOpacity: me ? 0.75 : 0.5, zIndex: me ? 10 : 5 };
  }

  function bounds(geom) {
    var b = new google.maps.LatLngBounds();
    geom.forEachLatLng(function (ll) { b.extend(ll); });
    return b;
  }

  function sheet(s) {
    sel = s.id;
    var z = s.zoning || [];
    var fac = s.fac.map(function (f) {
      return [f.Name || f.asset_name, f.operator_info || f.Owner, (f.Num_Spaces || f.parking_space_count) ? (f.Num_Spaces || f.parking_space_count) + ' spaces' : '', f.Levels ? f.Levels + ' levels' : '', f.pricing_structure || '', f.public_availability || '', f.MonthlyAct ? 'monthly accounts: ' + f.MonthlyAct : ''].filter(Boolean).map(esc).join(' · ');
    }).join('<br>');
    var nts = notesFor(s);
    var notesHtml = (nts.length ? nts.map(function (n) {
      var mine = ME && (n.author_id === ME.id || ME.is_admin);
      var when = n.note_date || (n.created_at || '').slice(0, 10);
      return '<div class="note" data-nid="' + esc(n.id) + '"><div class="m">' + esc(when) + (n.source ? ' · ' + esc(n.source) : '') + (n.title ? ' · ' + esc(n.title) : '') + ' · ' + esc(n.author_name || 'South Atlantic Sites') + (n.edited_at ? ' (edited)' : '') + '</div><div class="nb">' + esc(n.body).replace(/\n/g, '<br>') + '</div>' +
        (mine ? '<div class="acts"><button type="button" class="linkish n-edit">Edit</button><button type="button" class="linkish n-del">Delete</button></div>' : '') + '</div>';
    }).join('') : '<p class="empty">No notes on this lot yet.</p>') +
      '<form class="addnote" id="addnote"><label class="sr" for="nt">Add a note</label><textarea id="nt" rows="3" maxlength="5000" placeholder="Add a note (Parkway and South Atlantic Sites will see it)"></textarea><button type="submit">Add note</button><span class="m" id="ntmsg"></span></form>';
    var titleCase = s.addr.join(', ').toLowerCase().replace(/\b\w/g, function (c) { return c.toUpperCase(); });
    $('#sheet').innerHTML = '<button class="back" id="back">← All sites</button>' +
      '<div style="display:flex;gap:8px;align-items:center;font-size:13px;color:var(--mute)"><span class="dot" style="margin:0;background:' + HEX[s.kind] + '"></span>' + esc(s.kind) + (s.outside ? ' · just outside downtown boundary' : '') + '</div>' +
      '<h2>' + esc(s.name) + '</h2><div style="color:var(--mute);font-size:14px">' + esc(titleCase) + '</div>' +
      '<dl class="kv"><dt>Owner</dt><dd><b>' + esc(s.owner) + '</b></dd><dt>Mailing address</dt><dd>' + esc(s.mail) + '</dd>' +
      '<dt>Size</dt><dd>' + s.ac.toFixed(2) + ' ac' + (s.parksf ? ' · ' + num(s.parksf) + ' SF paved parking' : '') + '</dd>' +
      '<dt>Spaces</dt><dd>' + (s.spaces ? num(s.spaces) : s.est ? '≈ ' + num(s.est) + ' (estimate)' : '—') + '</dd>' +
      '<dt>Zoning</dt><dd>' + (z.map(function (x) { return esc(x.code) + (z.length > 1 ? ' (' + x.pct + '%)' : '') + (x.link ? ' · <a href="' + esc(x.link) + '" target="_blank" rel="noopener">conditions</a>' : ''); }).join('<br>') || '—') + (s.ovl.length ? '<br>' + s.ovl.map(esc).join('<br>') : '') + '</dd>' +
      '<dt>Tax value</dt><dd>' + money(s.tot) + ' <span style="color:var(--mute)">(land ' + money(s.land) + ', bldg ' + money(s.bldg) + ')</span></dd>' +
      '<dt>Last sale</dt><dd>' + (s.sale ? esc(s.sale) + (s.price ? ' · ' + money(s.price) : '') : '—') + '</dd>' +
      '<dt>PIN' + (s.pins.length > 1 ? 's' : '') + '</dt><dd>' + s.pins.map(esc).join(', ') + '</dd>' +
      '<dt>Tags</dt><dd>' + (s.tags.map(esc).join(', ') || 'Private') + '</dd></dl>' +
      (s.grp.n > 1 ? '<p style="font-size:14px">Same owner mailing address controls <b>' + s.grp.n + ' lots</b> on this map (' + s.grp.ac + ' ac). <a href="#" id="grp">Show them</a></p>' : '') +
      (fac ? '<h3>Operator and rates (City parking data)</h3><p style="font-size:14px">' + fac + '</p>' : '') +
      mktHtml(mk(s)) +
      '<h3>Notes</h3>' + notesHtml +
      '<h3>News and public record</h3>' + (s.news.length ? s.news.map(function (n) { return '<div class="news"><div class="m">' + esc(n.date) + ' · ' + esc(n.source) + '</div>' + esc(n.text) + (n.url ? ' <a href="' + esc(n.url) + '" target="_blank" rel="noopener">Read</a>' : '') + '</div>'; }).join('') : '<p class="empty">No coverage found for this lot.</p>') +
      (s.permits.length ? '<h3>City permits</h3>' + s.permits.map(function (p) { return '<div class="news" style="border-color:var(--line)"><div class="m">' + esc(p.status) + ' · ' + esc(p.issued || p.applied || '') + (p.cost > 1 ? ' · ' + money(p.cost) : '') + '</div>' + esc(((p.work || '') + ' ' + (p.desc || '')).slice(0, 220)) + '</div>'; }).join('') : '') +
      '<h3>Look it up</h3><div class="links">' + (s.reid ? '<a target="_blank" rel="noopener" href="https://services.wake.gov/realestate/Account.asp?id=' + esc(s.reid) + '">Wake County tax record</a>' : '') +
      '<a target="_blank" rel="noopener" href="https://maps.wakegov.com/imaps/?pin=' + esc(s.pins[0]) + '">Wake iMaps</a>' +
      '<a target="_blank" rel="noopener" href="https://news.google.com/search?q=' + encodeURIComponent('"' + (s.addr[0] || '').toLowerCase() + '" Raleigh') + '">Search news</a>' +
      '<a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=' + s.lat + ',' + s.lon + '">Google Maps</a></div>';
    $('#sheet').classList.add('open');
    $('#sheet').scrollTop = 0;
    $('#back').onclick = function () { sel = null; try { history.replaceState(null, '', MAP_URL); } catch (e) { /* ignore */ } $('#sheet').classList.remove('open'); render(); };
    var g = $('#grp');
    if (g) g.onclick = function (e) { e.preventDefault(); state.q = s.mail.split(',')[0]; $('#q').value = state.q; sel = null; $('#sheet').classList.remove('open'); render(); fitVisible(); };
    $('#addnote').addEventListener('submit', function (e) {
      e.preventDefault();
      var body = $('#nt').value.trim();
      if (!body) return;
      $('#ntmsg').textContent = 'Saving…';
      SB.from('site_notes').insert({ team_id: TEAM, map_key: MAP_KEY, site_id: s.id, body: body }).select().single().then(function (r) {
        if (r.error) { $('#ntmsg').textContent = r.error.message; return; }
        addNote(r.data); sheet(s);
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('#sheet .note'), function (el) {
      var id = el.dataset.nid, n = notesFor(s).filter(function (x) { return x.id === id; })[0];
      var ed = el.querySelector('.n-edit'), del = el.querySelector('.n-del');
      if (ed) ed.onclick = function () {
        el.querySelector('.nb').innerHTML = '<textarea rows="4" maxlength="5000" style="width:100%;font:inherit;font-size:15px;padding:8px;border:1px solid var(--line);border-radius:8px"></textarea>';
        var ta = el.querySelector('textarea'); ta.value = n.body; ta.focus();
        ed.textContent = 'Save';
        ed.onclick = function () {
          SB.from('site_notes').update({ body: ta.value }).eq('id', id).select().single().then(function (r) {
            if (r.error) { ed.textContent = r.error.message; return; }
            addNote(r.data); sheet(s);
          });
        };
      };
      if (del) del.onclick = function () {
        if (del.textContent !== 'Click again to delete') { del.textContent = 'Click again to delete'; return; }
        SB.from('site_notes').delete().eq('id', id).then(function (r) { if (!r.error) { dropNote(id); sheet(s); } });
      };
    });
    render();
  }

  function mktItem(x) {
    var bits = [x.src, x.rate, x.note === 'monthly' ? 'monthly offered' : x.note === 'bookable' ? 'bookable online' : ''].filter(Boolean).map(esc).join(' · ');
    return '<div class="mkt"><b>' + esc(x.op || 'Operator not listed') + '</b> · ' + esc(x.name) + '<div class="m">' + bits + (x.url ? ' · <a href="' + esc(x.url) + '" target="_blank" rel="noopener">View listing</a>' : '') + '</div></div>';
  }
  function mktHtml(items) {
    if (!items.length) return '';
    return '<h3>Marketed for parking</h3>' + items.map(mktItem).join('') +
      '<div class="mkt-src">Listings found ' + esc(MKASOF) + ' on SpotHero, ParkWhiz, ParkMobile, The Car Park and Premium Parking. Rates are the lowest advertised and change often.</div>';
  }
  function drawMktOff() {
    mktMarkers.forEach(function (m) { m.setMap(null); });
    mktMarkers = MKOFF.map(function (o) {
      var m = new google.maps.Marker({ position: { lat: o.lat, lng: o.lng }, map: $('#L_mkt').checked ? map : null, zIndex: 20,
        title: mkOps(o.items).join(', ') + ' · ' + o.addr,
        icon: { path: google.maps.SymbolPath.CIRCLE, scale: 6, fillColor: '#0a7a55', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 } });
      m.addListener('click', function () {
        info.setContent('<div style="max-width:300px;font-size:13.5px"><b>Marketed parking not in the lot list</b><div style="color:#5b6770">' + esc(o.addr) + '</div>' + o.items.map(mktItem).join('') + '<div style="color:#5b6770;font-size:12px">This parking sits on a parcel that is mostly building, so it is not one of the lots on this map. Found ' + esc(MKASOF) + '.</div></div>');
        info.open(map, m);
      });
      return m;
    });
  }

  function fitVisible() {
    var b = new google.maps.LatLngBounds(), any = false;
    siteData.forEach(function (f) { if (match(byId[f.getProperty('id')])) { b.union(bounds(f.getGeometry())); any = true; } });
    if (any) map.fitBounds(b, 40);
  }

  function open(id) {
    var s = byId[id];
    if (!s) return;
    $('#admin').hidden = true;
    sheet(s);
    try { history.replaceState(null, '', '#s=' + s.id); } catch (e) { /* ignore */ }
    var f = siteData.getFeatureById(String(id));
    if (f) { map.fitBounds(bounds(f.getGeometry()), 120); if (map.getZoom() > 19) map.setZoom(19); }
  }

  function legend() {
    var on = $('#L_zone').checked;
    $('#legend').classList.toggle('show', on);
    $('#legend').innerHTML = '<b>Zoning (base district)</b><br>' + ZC.map(function (c) { return '<div><i style="background:' + c[1] + '"></i>' + c[0].replace('-', '') + ' · ' + c[2] + '</div>'; }).join('') + '<div style="margin-top:4px;color:var(--mute)">Click a zone for its full code and conditions.</div>';
  }

  // ---- map ----
  window.pkwyInit = function () {
    map = new google.maps.Map($('#map'), {
      center: { lat: 35.7795, lng: -78.6415 }, zoom: 15, mapTypeId: 'roadmap',
      mapTypeControl: false, streetViewControl: true, fullscreenControl: true, clickableIcons: false,
      styles: [{ featureType: 'poi', stylers: [{ visibility: 'off' }] }, { featureType: 'transit.station', stylers: [{ visibility: 'simplified' }] }]
    });
    info = new google.maps.InfoWindow();
    tip = document.createElement('div');
    tip.style.cssText = 'position:absolute;z-index:6;pointer-events:none;background:#fff;border:1px solid #d9dee2;border-radius:6px;padding:4px 8px;font-size:12.5px;box-shadow:0 2px 8px #0002;display:none;max-width:260px';
    $('.mapwrap').appendChild(tip);
    var moveTip = function (e, html) {
      if (!e.domEvent || e.domEvent.clientX == null) return;
      var r = $('.mapwrap').getBoundingClientRect();
      tip.innerHTML = html; tip.style.display = 'block';
      tip.style.left = (e.domEvent.clientX - r.left + 14) + 'px'; tip.style.top = (e.domEvent.clientY - r.top + 14) + 'px';
    };

    Promise.all([loadPrivate(), fetch('zoning.json').then(function (r) { return r.json(); })]).then(function (res) {
      var Z = res[1];
      S.forEach(function (s) { byId[s.id] = s; });

      zoneData = new google.maps.Data();
      zoneData.addGeoJson({ type: 'FeatureCollection', features: Z.zoning.map(function (p) { return { type: 'Feature', geometry: p.g, properties: { z: p.z, c: p.c, l: p.l } }; }) });
      zoneData.setStyle(function (f) { var c = zcol(f.getProperty('z')); return { strokeColor: c, strokeWeight: 1, fillColor: c, fillOpacity: 0.28, zIndex: 0 }; });
      zoneData.addListener('mouseover', function (e) { moveTip(e, esc(e.feature.getProperty('z'))); });
      zoneData.addListener('mouseout', function () { tip.style.display = 'none'; });
      zoneData.addListener('click', function (e) {
        var f = e.feature;
        info.setContent('<b>' + esc(f.getProperty('z')) + '</b>' + (f.getProperty('c') ? '<br>Case ' + esc(f.getProperty('c')) : '') + (f.getProperty('l') ? '<br><a target="_blank" rel="noopener" href="' + esc(f.getProperty('l')) + '">Conditions</a>' : ''));
        info.setPosition(e.latLng); info.open(map);
      });

      ovlData = new google.maps.Data();
      ovlData.addGeoJson({ type: 'FeatureCollection', features: Z.ovl.map(function (p) { return { type: 'Feature', geometry: p.g, properties: { n: p.n } }; }) });
      ovlData.setStyle(function (f) { return { strokeColor: /Transit/.test(f.getProperty('n')) ? '#0a8a6a' : '#8a5a00', strokeWeight: 2.5, fillOpacity: 0, zIndex: 2 }; });
      ovlData.addListener('mouseover', function (e) { moveTip(e, esc(e.feature.getProperty('n'))); });
      ovlData.addListener('mouseout', function () { tip.style.display = 'none'; });

      dtData = new google.maps.Data();
      dtData.addGeoJson({ type: 'Feature', geometry: Z.downtown, properties: {} });
      dtData.setStyle({ strokeColor: '#14202a', strokeWeight: 2, strokeOpacity: 0.7, fillOpacity: 0, clickable: false, zIndex: 1 });
      dtData.setMap(map);

      siteData = new google.maps.Data();
      siteData.addGeoJson({ type: 'FeatureCollection', features: S.map(function (s) { return { type: 'Feature', id: String(s.id), geometry: s.g, properties: { id: s.id } }; }) });
      siteData.setStyle(styleFor);
      siteData.addListener('mouseover', function (e) { var s = byId[e.feature.getProperty('id')]; moveTip(e, '<b>' + esc(s.name) + '</b><br>' + esc(s.owner) + '<br>' + s.ac.toFixed(2) + ' ac · ' + esc((s.zoning[0] || {}).code || '')); });
      siteData.addListener('mousemove', function (e) { if (tip.style.display === 'block') { var r = $('.mapwrap').getBoundingClientRect(); if (e.domEvent) { tip.style.left = (e.domEvent.clientX - r.left + 14) + 'px'; tip.style.top = (e.domEvent.clientY - r.top + 14) + 'px'; } } });
      siteData.addListener('mouseout', function () { tip.style.display = 'none'; });
      siteData.addListener('click', function (e) { open(e.feature.getProperty('id')); });
      siteData.setMap(map);

      var b = new google.maps.LatLngBounds();
      dtData.forEach(function (f) { b.union(bounds(f.getGeometry())); });
      map.fitBounds(b, 10);

      var tog = function (id, layer) { $(id).addEventListener('change', function (e) { layer.setMap(e.target.checked ? map : null); legend(); }); };
      tog('#L_zone', zoneData); tog('#L_ovl', ovlData); tog('#L_dt', dtData);
      drawMktOff();
      $('#L_mkt').addEventListener('change', function (e) { mktMarkers.forEach(function (m) { m.setMap(e.target.checked ? map : null); }); });
      $('#L_sat').addEventListener('change', function (e) { map.setMapTypeId(e.target.checked ? 'hybrid' : 'roadmap'); });
      kpis(); render();
      var m = /^#s=(.+)$/.exec(location.hash);
      if (m && byId[decodeURIComponent(m[1])]) open(decodeURIComponent(m[1]));
      live();
    }).catch(function (err) {
      $('#list').innerHTML = '<p class="empty" style="padding:14px">' + esc(err && err.userMsg ? err.userMsg : 'The map data did not load. Refresh the page to try again.') + '</p>';
      console.log(err);
    });
  };

  $('#list').addEventListener('click', function (e) { var b = e.target.closest('.item'); if (b) open(b.dataset.id); });
  $('#q').addEventListener('input', function (e) { state.q = e.target.value.trim(); render(); });
  $('#sort').addEventListener('change', function (e) { state.sort = e.target.value; render(); });
  $('#kinds').addEventListener('click', function (e) { var b = e.target.closest('.chip'); if (!b) return; var on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); if (on) state.kinds[b.dataset.k] = 1; else delete state.kinds[b.dataset.k]; render(); });
  $('#flags').addEventListener('click', function (e) { var b = e.target.closest('.chip'); if (!b) return; var on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); if (on) state.f[b.dataset.f] = 1; else delete state.f[b.dataset.f]; render(); });
  if (innerWidth < 700) $('#layers').open = false;

  // ---- private data (Supabase) ----
  function addNote(n) {
    var arr = NOTES[n.site_id] = (NOTES[n.site_id] || []).filter(function (x) { return x.id !== n.id; });
    arr.push(n);
    arr.sort(function (a, b) { return String(a.note_date || a.created_at).localeCompare(String(b.note_date || b.created_at)) || String(a.created_at).localeCompare(String(b.created_at)); });
  }
  function dropNote(id) { Object.keys(NOTES).forEach(function (k) { NOTES[k] = NOTES[k].filter(function (x) { return x.id !== id; }); }); }
  function loadPrivate() {
    return Promise.all([
      SB.from('team_files').select('team_id, body').eq('key', MAP_KEY + '/sites').limit(1),
      SB.from('site_notes').select('*').eq('map_key', MAP_KEY).order('created_at'),
      SB.from('team_files').select('body').eq('key', MAP_KEY + '/parking-market').limit(1)
    ]).then(function (r) {
      if (r[0].error) throw r[0].error;
      var row = (r[0].data || [])[0];
      if (!row) { var e = new Error('no access'); e.userMsg = 'Your account does not have access to this map yet. Contact Mike Wilen at South Atlantic Sites (919-438-0934).'; throw e; }
      TEAM = row.team_id; S = row.body;
      S.forEach(function (s) { byId[s.id] = s; });
      (r[1].data || []).forEach(addNote);
      var pm = ((r[2] && r[2].data) || [])[0];
      if (pm && pm.body) { MK = pm.body.sites || {}; MKOFF = pm.body.off || []; MKASOF = pm.body.asof_label || pm.body.asof || ''; }
    });
  }
  function live() {
    SB.channel('site_notes_' + MAP_KEY).on('postgres_changes', { event: '*', schema: 'public', table: 'site_notes', filter: 'map_key=eq.' + MAP_KEY }, function (p) {
      if (p.eventType === 'DELETE') dropNote(p.old.id); else addNote(p.new);
      if (sel != null && !document.querySelector('#sheet textarea:focus')) sheet(byId[sel]); else render();
    }).subscribe();
  }

  // ---- admin: invite people to the Parkway team ----
  function renderAdmin() {
    var p = $('#admin');
    p.innerHTML = '<button class="back" id="adm-close">← Close</button><h3 style="margin-top:4px">Invite someone to this map</h3>' +
      '<form class="admform" id="adm-inv"><input name="full_name" placeholder="Full name" required maxlength="80"><input name="email" type="email" placeholder="Email" required><input name="company" placeholder="Company" value="Parkway Corporation"><button type="submit">Send invitation</button><span class="m" id="adm-msg"></span></form>' +
      '<p class="m">They get an email with a link to set their password, which opens this map. If they already have an account, they are just added. Remove people from the Admin tab on the Culver\'s map.</p>';
    $('#adm-close').onclick = function () { p.hidden = true; };
    $('#adm-inv').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = new FormData(e.target);
      $('#adm-msg').textContent = 'Sending…';
      SB.functions.invoke('invite-client', { body: { action: 'invite', map: MAP_KEY, team_id: TEAM, full_name: f.get('full_name'), email: f.get('email'), company: f.get('company') } }).then(function (r) {
        if (!r.error) { $('#adm-msg').textContent = r.data && r.data.sent === 'invite' ? 'Invitation sent.' : r.data && r.data.sent === 'reset' ? 'They already had an account, so a new set-password link was emailed.' : 'Added to ' + (r.data && r.data.team) + '.'; e.target.reset(); return; }
        // show the function's own message (e.g. "Only South Atlantic Sites admins can invite people.")
        var ctx = r.error.context;
        Promise.resolve(ctx && ctx.json ? ctx.json().catch(function () { return null; }) : null).then(function (b) {
          $('#adm-msg').textContent = 'Could not send: ' + ((b && b.error) || r.error.message || r.error);
        });
      });
    });
  }
  $('#admin-btn').addEventListener('click', function () { renderAdmin(); $('#admin').hidden = false; });

  // ---- sign-in ----
  var startHash = location.hash, hp = new URLSearchParams(startHash.replace(/^#/, ''));
  var linkType = hp.get('type'), linkError = hp.get('error_description');
  // Emailed links carry a one-time token_hash that is used only when the person clicks "Set password",
  // so company email scanners that open links can't use it up first (see Supabase email templates).
  var tokenHash = hp.get('token_hash'), pendingOtp = null;
  function gateMsg(t, bad) { var m = $('#gate-msg'); m.textContent = t || ''; m.className = bad ? 'bad' : ''; }
  function showForm(id) { ['#f-login', '#f-setpw'].forEach(function (f) { $(f).hidden = f !== id; }); }
  function setPwForm(kind, user) {
    showForm('#f-setpw');
    $('#setpw-intro').textContent = kind === 'recovery' ? 'Choose a new password.' : 'Welcome! Set your name and a password to finish setting up your account.';
    $('#sp-name').value = (user && user.user_metadata && user.user_metadata.full_name) || '';
  }
  var started = false;
  function start(user) {
    if (started) return;
    started = true;
    SB.from('profiles').select('*').eq('id', user.id).single().then(function (r) {
      ME = r.data || { id: user.id, is_admin: false, full_name: '' };
      $('#me-name').textContent = ME.full_name || user.email;
      $('#admin-btn').hidden = !ME.is_admin;
      document.body.classList.remove('gated');
      var s = document.createElement('script');
      s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(CFG.mapsKey) + '&v=weekly&loading=async&callback=pkwyInit';
      s.async = true;
      document.head.appendChild(s);
    });
  }
  $('#f-login').addEventListener('submit', function (e) {
    e.preventDefault();
    gateMsg('Signing in…');
    SB.auth.signInWithPassword({ email: $('#li-email').value.trim(), password: $('#li-pass').value }).then(function (r) {
      if (r.error) { gateMsg(r.error.message === 'Invalid login credentials' ? 'That email and password don\'t match. Try again or reset your password.' : r.error.message, true); return; }
      gateMsg(''); start(r.data.user);
    });
  });
  $('#li-forgot').addEventListener('click', function () {
    var email = $('#li-email').value.trim();
    if (!email) { gateMsg('Type your email above first, then click "Forgot your password?".', true); $('#li-email').focus(); return; }
    SB.auth.resetPasswordForEmail(email, { redirectTo: MAP_URL }).then(function (r) {
      gateMsg(r.error ? r.error.message : 'If that email has an account, a link to set a new password is on its way.', !!r.error);
    });
  });
  $('#f-setpw').addEventListener('submit', function (e) {
    e.preventDefault();
    var name = $('#sp-name').value.trim(), p1 = $('#sp-pass').value, p2 = $('#sp-pass2').value;
    if (p1 !== p2) { gateMsg('The two passwords don\'t match.', true); return; }
    gateMsg('Saving…');
    var verify = pendingOtp ? SB.auth.verifyOtp(pendingOtp) : Promise.resolve({});
    verify.then(function (v) {
      if (v.error) { gateMsg('This link has expired or was already used. Go back to the sign-in page, type your email and click "Forgot your password?" for a new one, or ask South Atlantic Sites to resend it.', true); return null; }
      pendingOtp = null;
      return SB.auth.updateUser({ password: p1, data: { full_name: name } });
    }).then(function (r) {
      if (!r) return;
      if (r.error) { gateMsg(r.error.message, true); return; }
      SB.auth.getUser().then(function (u) {
        SB.from('profiles').update({ full_name: name }).eq('id', u.data.user.id).then(function () {
          try { history.replaceState(null, '', MAP_URL); } catch (err) { /* ignore */ }
          gateMsg(''); start(u.data.user);
        });
      });
    });
  });
  $('#signout').addEventListener('click', function () { SB.auth.signOut().then(function () { location.replace(MAP_URL); }); });

  if (!window.supabase) { gateMsg('The sign-in service did not load. Refresh the page to try again.', true); return; }
  SB = window.supabase.createClient(CC.supabaseUrl, CC.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' } });
  if (linkError) gateMsg(linkError.replace(/\+/g, ' ') + '. Ask South Atlantic Sites for a new link, or use "Forgot your password?".', true);
  if (tokenHash) {
    pendingOtp = { token_hash: tokenHash, type: linkType === 'recovery' ? 'recovery' : 'invite' };
    setPwForm(pendingOtp.type, null);
  } else SB.auth.getSession().then(function (r) {
    var user = r.data.session && r.data.session.user;
    if (!linkError) gateMsg('');
    if (user && (linkType === 'invite' || linkType === 'recovery')) setPwForm(linkType, user);
    else if (user) start(user);
    else showForm('#f-login');
  });
  SB.auth.onAuthStateChange(function (ev, session) {
    if (ev === 'PASSWORD_RECOVERY' && session) setPwForm('recovery', session.user);
  });
})();
