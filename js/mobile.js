// Phone layout for the map. Does nothing at all unless this is a small touch screen, so PCs, laptops
// and tablets never reach any of it. Every style in css/mobile.css is under html.phone, set only here.
// Load after map/hub.js and before culvers/collab.js. Uses window.SIGHT (js/app.js) and changes nothing in it.
(function () {
  'use strict';
  const small = Math.min(screen.width, screen.height) <= 600;
  if (!(small && window.matchMedia('(pointer:coarse)').matches)) return;
  const root = document.documentElement;
  root.classList.add('phone');

  const $ = s => document.querySelector(s);
  const el = (tag, id, html) => { const d = document.createElement(tag); if (id) d.id = id; if (html) d.innerHTML = html; return d; };
  const app = $('#app'), panel = $('#panel'), stage = $('#stage'), tabs = $('#tabs'), panes = $('#tabpanes');
  const wide = window.matchMedia('(min-width:561px)');          // phone held sideways

  // ---- search bar on top, everything else from the old header in a menu
  const top = el('div', 'm-top'), menu = el('div', 'm-menu');
  const menuBtn = el('button', 'm-menu-btn', '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>');
  menuBtn.type = 'button'; menuBtn.setAttribute('aria-label', 'Menu'); menuBtn.setAttribute('aria-expanded', 'false'); menuBtn.setAttribute('aria-controls', 'm-menu');
  menu.hidden = true;
  const bar = el('div', 'm-bar');
  bar.append($('#search'), menuBtn);
  top.append(bar, $('#search-results'), menu);
  menu.append($('#brand'), $('#me'), $('#t-share'), $('#t-home'), $('#fine'));
  app.append(top);
  $('#search-q').setAttribute('enterkeyhint', 'search');
  const openMenu = on => { menu.hidden = !on; menuBtn.setAttribute('aria-expanded', String(on)); };
  menuBtn.addEventListener('click', () => openMenu(menu.hidden));
  $('#t-home').addEventListener('click', () => { openMenu(false); snap('peek'); });
  document.addEventListener('pointerdown', e => { if (!menu.hidden && !top.contains(e.target)) openMenu(false); }, true);

  // ---- the sheet: handle, short summary, tabs, details
  const handle = el('button', 'm-handle', '<i></i><span>Hide panel</span>');
  handle.type = 'button';
  const sum = el('div', 'm-sum'); sum.hidden = true;
  panel.prepend(handle, sum);
  const openBtn = el('button', 'm-open', 'Show panel'); openBtn.type = 'button';
  app.append(openBtn);

  let state = 'peek';
  const vh = () => app.clientHeight;
  const base = () => handle.offsetHeight + tabs.offsetHeight;
  const size = s => s === 'full' ? vh() - bar.offsetHeight - 16 : s === 'half' ? Math.round(vh() * 0.5) : base() + (sum.hidden ? 0 : sum.offsetHeight);
  const active = () => { const b = tabs.querySelector('[aria-selected=true]'); return b ? b.dataset.tab : ''; };
  function snap(s) {
    state = s;
    if (wide.matches) { panel.style.height = ''; root.style.setProperty('--lift', '0px'); sum.hidden = true; return; }
    sum.hidden = !(s === 'peek' && active() === 'here' && sum.childElementCount);
    const h = size(s);
    panel.style.height = h + 'px';
    root.style.setProperty('--base', base() + 'px');
    root.style.setProperty('--lift', Math.max(0, Math.min(h, size('half')) - base()) + 'px');
    panel.dataset.state = s;
    handle.setAttribute('aria-label', s === 'full' ? 'Shrink details' : 'Expand details');
    if (s !== 'full') setTimeout(keepPin, 30);
  }
  // if the sheet covers the spot that was tapped, slide the map up a little
  function keepPin() {
    const p = document.querySelector('#map .mk-pin'), m = window.SIGHT && window.SIGHT.map;
    if (!p || !m || wide.matches || active() !== 'here' || state === 'full') return;
    const y = p.getBoundingClientRect().top + 8, floor = vh() - size(state), x = p.getBoundingClientRect().left;
    if (x < 0 || x > innerWidth || y < 0 || y > vh()) return;     // the person moved away from it
    if (y > floor - 30) m.panBy(0, Math.round(y - (120 + floor) / 2));
  }
  const side = closed => { root.classList.toggle('m-closed', closed); };
  openBtn.addEventListener('click', () => side(false));
  const relayout = () => { panel.classList.add('drag'); snap(state); requestAnimationFrame(() => panel.classList.remove('drag')); };
  wide.addEventListener('change', () => { if (!wide.matches) side(false); relayout(); });
  window.addEventListener('resize', relayout);

  // drag from the handle, the summary or the tab row; or pull the details down once they are at the top
  let g = null, moved = false;
  function start(y, from) { g = { y: y, h: panel.offsetHeight, from: from, t: Date.now(), last: y }; moved = false; }
  function move(y) {
    const d = g.y - y;
    if (!moved && Math.abs(d) < 7) return false;
    moved = true; panel.classList.add('drag'); g.last = y;
    panel.style.height = Math.max(base(), Math.min(size('full'), g.h + d)) + 'px';
    return true;
  }
  function end() {
    if (!g) return;
    const d = g.y - g.last, fast = Math.abs(d) / Math.max(1, Date.now() - g.t) > 0.45, was = state;
    g = null; panel.classList.remove('drag');
    if (!moved) return;
    const order = ['peek', 'half', 'full'], h = panel.offsetHeight;
    if (fast) snap(order[Math.max(0, Math.min(2, order.indexOf(was) + (d > 0 ? 1 : -1)))]);
    else snap(order.map(s => [Math.abs(size(s) - h), s]).sort((a, b) => a[0] - b[0])[0][1]);
    setTimeout(() => { moved = false; }, 60);
  }
  [handle, sum, tabs].forEach(n => {
    n.addEventListener('touchstart', e => { if (!wide.matches && e.touches.length === 1) start(e.touches[0].clientY, 'bar'); }, { passive: true });
    n.addEventListener('touchmove', e => { if (g && move(e.touches[0].clientY) && e.cancelable) e.preventDefault(); }, { passive: false });
    n.addEventListener('touchend', end); n.addEventListener('touchcancel', end);
    n.addEventListener('click', e => { if (moved) { e.stopPropagation(); e.preventDefault(); } }, true);   // a drag is not a tap
  });
  panes.addEventListener('touchstart', e => { if (!wide.matches && e.touches.length === 1 && panes.scrollTop <= 0 && !e.target.closest('select,textarea,input')) start(e.touches[0].clientY, 'panes'); }, { passive: true });
  panes.addEventListener('touchmove', e => {
    if (!g || g.from !== 'panes') return;
    const y = e.touches[0].clientY;
    if (!moved && y < g.y) { g = null; return; }                  // scrolling the details, not the sheet
    if (move(y) && e.cancelable) e.preventDefault();
  }, { passive: false });
  panes.addEventListener('touchend', end); panes.addEventListener('touchcancel', end);
  handle.addEventListener('click', () => { if (wide.matches) side(true); else snap(state === 'peek' ? 'half' : state === 'half' ? 'full' : 'peek'); });
  sum.addEventListener('click', () => snap('half'));

  // ---- follow the map: a tapped spot shows its summary; other tabs open the sheet halfway
  let byHand = false;
  tabs.addEventListener('click', e => { if (e.target.closest('button')) { byHand = true; setTimeout(() => { byHand = false; }, 0); } }, true);
  new MutationObserver(() => {
    side(false);
    const t = active();
    if (t === 'here' && !byHand) { if (fresh) fresh = false; else near = ''; sum.innerHTML = '<b>This spot</b><small>Looking this up…</small>'; snap(state === 'full' ? 'half' : state); }
    else if (state === 'peek') snap('half');
    else snap(state);
  }).observe(tabs, { subtree: true, attributeFilter: ['aria-selected'] });

  const text = n => n ? n.textContent.trim() : '';
  const esc = s => { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; };
  let fresh = false, near = '';                                                   // how sure the phone is of its location
  function summarize() {
    const title = $('#spot-title');
    if (!title) return;
    const lines = [], secs = Array.from(document.querySelectorAll('#spot-secs .sec')).map(s => ({
      t: text(s.querySelector('h3')), lead: text(s.querySelector('.lead')), sub: text(s.querySelector('.sublead')), busy: !!s.querySelector('.loading'),
      dl: Array.from(s.querySelectorAll('dt')).reduce((o, dt) => { o[text(dt)] = text(dt.nextElementSibling); return o; }, {}) }));
    const got = rx => secs.find(s => rx.test(s.t) && !s.busy && (s.lead || Object.keys(s.dl).length));
    const p = got(/^Parcel$/), z = got(/^Zoning/), se = got(/sewer/i), w = got(/water main|public water/i);
    if (p) lines.push(esc([p.lead, (p.dl.Acres || '').replace(' (mapped)', '') && (p.dl.Acres || '').replace(' (mapped)', '') + ' ac'].filter(Boolean).join(' · ')));
    if (z) lines.push('Zoning: ' + esc(z.lead || Object.values(z.dl)[0]));
    [['Sewer', se], ['Water', w]].forEach(x => { if (x[1] && x[1].lead) lines.push(x[0] + ': ' + esc([x[1].lead, x[1].sub.split(',')[0].replace(/^(About|Within|At)/, m => m.toLowerCase()).replace(/ feet/, ' ft')].filter(Boolean).join(', '))); });
    if (secs.some(s => s.busy)) lines.push('Looking up more…');
    else if (!lines.length) lines.push('Swipe up for details');
    if (near) lines.push(near);
    const html = '<b>' + esc(text(title)) + '</b>' + lines.map(l => '<small>' + l + '</small>').join('');
    if (sum.innerHTML !== html) { sum.innerHTML = html; if (state === 'peek' && !g) snap('peek'); }
  }
  let tick = 0;
  new MutationObserver(() => { clearTimeout(tick); tick = setTimeout(summarize, 80); }).observe($('#tab-here'), { childList: true, subtree: true, characterData: true });

  // typing needs room above the keyboard
  panes.addEventListener('focusin', e => { if (!wide.matches && e.target.matches('textarea,input:not([type=checkbox]):not([type=radio])')) snap('full'); });
  $('#search-q').addEventListener('focus', () => { openMenu(false); if (state !== 'peek') snap('peek'); });
  $('#search').addEventListener('submit', () => $('#search-q').blur());
  $('#t-measure').addEventListener('click', () => snap('peek'));

  // ---- my location
  const loc = el('button', 'm-loc', '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>');
  loc.type = 'button'; loc.setAttribute('aria-label', 'Show my location');
  const msg = el('div', 'm-msg'); msg.setAttribute('role', 'status'); msg.hidden = true;
  stage.append(loc); app.append(msg);
  let msgT = 0, dot = null, ring = null, asking = false;
  function say(t, ms) { msg.textContent = t; msg.hidden = !t; clearTimeout(msgT); if (t && ms) msgT = setTimeout(() => { msg.hidden = true; }, ms); }
  loc.addEventListener('click', () => {
    const S = window.SIGHT;
    if (!S || asking) return;
    if (!navigator.geolocation) { say('This browser can\'t share your location.', 6000); return; }
    asking = true; loc.classList.add('busy'); say('Finding you…');
    const done = () => { asking = false; loc.classList.remove('busy'); };
    navigator.geolocation.getCurrentPosition(pos => {
      done(); say('');
      const at = new google.maps.LatLng(pos.coords.latitude, pos.coords.longitude), ft = Math.round(pos.coords.accuracy * 3.28084);
      const lim = S.map.get('restriction'), box = lim && lim.latLngBounds;
      if (box && !new google.maps.LatLngBounds(box.toJSON ? box.toJSON() : box).contains(at)) { say('You are outside the area this map covers.', 6000); return; }
      if (dot) dot.setMap(null);
      if (ring) ring.setMap(null);
      dot = new S.HtmlMarker({ lat: at.lat(), lng: at.lng() }, 'mk-me', '', null, 'You are here');
      ring = new google.maps.Circle({ map: S.map, center: at, radius: pos.coords.accuracy, clickable: false, strokeColor: '#1A73E8', strokeOpacity: 0.5, strokeWeight: 1, fillColor: '#1A73E8', fillOpacity: 0.12 });
      let went = false;
      const look = () => {
        if (went) return; went = true;
        // look up zoning and utilities here too, without drawing those layers on the map
        const extra = ['parcels', 'zoning', 'sewer', 'water'].filter(id => S.H[id] && !S.on.has(id));
        extra.forEach(id => S.on.add(id));
        try { if (state !== 'peek') snap('peek'); fresh = true; S.handleClick(at); } finally { extra.forEach(id => S.on.delete(id)); }
        near = 'Your location, within about ' + ft.toLocaleString('en-US') + ' ft.' + (ft > 60 ? ' Tap the lot you mean if this is the wrong one.' : '');
      };
      google.maps.event.addListenerOnce(S.map, 'idle', look);
      setTimeout(look, 1500);
      S.map.moveCamera({ center: at, zoom: Math.max(18, S.map.getZoom()) });
    }, err => {
      done();
      say(err.code === 1 ? 'Location is turned off for this site. Allow it in your phone\'s browser settings, then try again.' : 'Your phone could not find its location. Try again, outside if you can.', 8000);
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  });

  document.addEventListener('sight:ready', () => {
    const m = window.SIGHT.map;
    m.setOptions({ zoomControl: false, streetViewControl: false });  // pinch to zoom; Street View is a link on each spot
    snap('peek');
  });
  new MutationObserver(() => { if (!document.body.classList.contains('gated')) relayout(); }).observe(document.body, { attributeFilter: ['class'] });
  relayout();
})();
