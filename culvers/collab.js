/* Culver's team map: sign-in, pings, shared notes, live updates and the admin tab.
   Data lives in Supabase; the database's row-level security decides who sees what. */
(function () {
  'use strict';
  const CC = window.CULVERS_CONFIG;
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAP_KEY = window.COLLAB_MAP || 'culvers'; // tells invite-client which map the emailed link opens
  const MAP_URL = location.origin + location.pathname.replace(/index\.html$/, '');
  const STATUS = { new: 'New', reviewing: 'Under review', pursuing: 'Pursuing', passed: 'Passed' };
  const fmtDate = d => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const fmtWhen = d => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

  // remember what the link asked for before anything rewrites the address bar
  const startHash = location.hash;
  const hashParams = new URLSearchParams(startHash.replace(/^#/, ''));
  const linkType = hashParams.get('type');                       // invite | recovery | magiclink | signup
  const linkError = hashParams.get('error_description');
  // Emailed links carry a one-time token_hash that is only used when the person clicks "Set password",
  // so company email scanners that open links can't use it up first (see Supabase email templates).
  const tokenHash = hashParams.get('token_hash');
  const openPingId = hashParams.get('p');

  const S = { sb: null, user: null, me: null, teams: [], members: [], profiles: [], pings: new Map(), notes: new Map(),
    markers: new Map(), spot: null, filterTeam: '', filterStatus: '', started: false };

  function gateMsg(t, bad) { const m = $('#gate-msg'); m.textContent = t || ''; m.className = bad ? 'bad' : ''; }
  function showForm(id) { ['#f-login', '#f-setpw'].forEach(f => { $(f).hidden = f !== id; }); }

  // ------------------------------------------------------------------ sign-in
  async function boot() {
    if (!window.supabase || /YOUR-PROJECT/.test(CC.supabaseUrl)) {
      showForm('#f-login');
      gateMsg('The sign-in service is not connected yet. South Atlantic Sites is finishing setup.', true);
      $('#f-login button[type=submit]').disabled = true;
      return;
    }
    S.sb = window.supabase.createClient(CC.supabaseUrl, CC.supabaseAnonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' }
    });
    window.SIGHT_SB = S.sb;  // add-on layers read team-only data through the signed-in client
    if (linkError) gateMsg(linkError.replace(/\+/g, ' ') + '. Ask South Atlantic Sites for a new link, or use "Forgot your password?".', true);

    if (tokenHash) {
      S.pendingOtp = { token_hash: tokenHash, type: linkType === 'recovery' ? 'recovery' : 'invite' };
      setPwForm(S.pendingOtp.type);
      return;
    }
    const { data } = await S.sb.auth.getSession();
    S.user = data.session && data.session.user;
    if (S.user && (linkType === 'invite' || linkType === 'recovery')) {
      setPwForm(linkType);
    } else if (S.user) {
      start();
    } else {
      showForm('#f-login');
    }
    S.sb.auth.onAuthStateChange((ev, session) => {
      if (ev === 'PASSWORD_RECOVERY') { S.user = session.user; setPwForm('recovery'); }
      if (ev === 'SIGNED_OUT') location.replace(MAP_URL);
    });
  }

  function setPwForm(kind) {
    showForm('#f-setpw');
    $('#setpw-intro').textContent = kind === 'recovery' ? 'Choose a new password.' : 'Welcome! Set your name and a password to finish setting up your account.';
    $('#sp-name').value = (S.user && S.user.user_metadata && S.user.user_metadata.full_name) || '';
  }

  $('#f-login').addEventListener('submit', async e => {
    e.preventDefault();
    gateMsg('Signing in…');
    const { data, error } = await S.sb.auth.signInWithPassword({ email: $('#li-email').value.trim(), password: $('#li-pass').value });
    if (error) { gateMsg(error.message === 'Invalid login credentials' ? 'That email and password don\'t match. Try again or reset your password.' : error.message, true); return; }
    S.user = data.user; gateMsg(''); start();
  });

  $('#li-forgot').addEventListener('click', async () => {
    const email = $('#li-email').value.trim();
    if (!email) { gateMsg('Type your email above first, then click "Forgot your password?".', true); $('#li-email').focus(); return; }
    const { error } = await S.sb.auth.resetPasswordForEmail(email, { redirectTo: MAP_URL });
    gateMsg(error ? error.message : 'If that email has an account, a link to set a new password is on its way.', !!error);
  });

  $('#f-setpw').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#sp-name').value.trim(), p1 = $('#sp-pass').value, p2 = $('#sp-pass2').value;
    if (p1 !== p2) { gateMsg('The two passwords don\'t match.', true); return; }
    gateMsg('Saving…');
    if (S.pendingOtp) {
      const v = await S.sb.auth.verifyOtp(S.pendingOtp);
      if (v.error) { gateMsg('This link has expired or was already used. Go back to the sign-in page, type your email and click "Forgot your password?" for a new one, or ask South Atlantic Sites to resend it.', true); return; }
      S.pendingOtp = null; S.user = v.data.user;
    }
    const { error } = await S.sb.auth.updateUser({ password: p1, data: { full_name: name } });
    if (error) { gateMsg(error.message, true); return; }
    await S.sb.from('profiles').update({ full_name: name }).eq('id', S.user.id);
    history.replaceState(null, '', MAP_URL);
    gateMsg(''); start();
  });

  // ------------------------------------------------------------------ after sign-in
  async function start() {
    if (S.started) return;
    S.started = true;
    const [prof, teams, members] = await Promise.all([
      S.sb.from('profiles').select('*').eq('id', S.user.id).single(),
      S.sb.from('teams').select('*').order('name'),
      S.sb.from('team_members').select('*')
    ]);
    S.me = prof.data || { id: S.user.id, email: S.user.email, full_name: '', is_admin: false };
    S.teams = teams.data || [];
    S.members = members.data || [];
    if (S.me.is_admin) {
      const p = await S.sb.from('profiles').select('*').order('full_name');
      S.profiles = p.data || [];
    } else {
      const p = await S.sb.from('profiles').select('id, email, full_name, company');
      S.profiles = p.data || [];
    }

    document.body.classList.remove('gated');
    $('#gate').remove();
    $('#me-name').textContent = S.me.full_name || S.me.email;
    $('#me-team').textContent = S.me.is_admin ? 'South Atlantic Sites (admin)' : myTeams().map(t => t.name).join(', ');
    $('#me-out').addEventListener('click', () => S.sb.auth.signOut());
    if (S.me.is_admin) $('#tab-admin-btn').hidden = false;
    else if (runsTeams()) { $('#tab-admin-btn').hidden = false; $('#tab-admin-btn').textContent = 'My teams'; }

    // let the main map call us when someone clicks a spot, then load it
    window.SIGHT_HOOKS = [onSpot];
    document.addEventListener('sight:ready', mapReady);
    if (openPingId) history.replaceState(null, '', MAP_URL + startHash.replace(/&?p=[^&]*/, ''));
    // the one-link page (map/hub.js) sets up layers for this person before the map loads
    if (window.SIGHT_BEFORE_APP) { try { await window.SIGHT_BEFORE_APP(S); } catch (e) { console.error('hub', e); } }
    const s = document.createElement('script');
    s.src = 'js/app.js?v=30';
    document.body.appendChild(s);
  }

  const myTeams = () => S.me.is_admin ? S.teams : S.teams.filter(t => t.owner_id === S.me.id || S.members.some(m => m.team_id === t.id && m.user_id === S.me.id));
  const runsTeams = () => !!(S.me.is_broker && S.me.broker_teams_enabled && !S.me.broker_suspended);
  const teamName = id => (S.teams.find(t => t.id === id) || {}).name || '';
  const notesFor = id => Array.from(S.notes.values()).filter(n => n.ping_id === id).sort((a, b) => a.created_at < b.created_at ? -1 : 1);

  async function mapReady() {
    const [p, n] = await Promise.all([
      S.sb.from('pings').select('*').order('updated_at', { ascending: false }),
      S.sb.from('notes').select('*')
    ]);
    (p.data || []).forEach(x => S.pings.set(x.id, x));
    (n.data || []).forEach(x => S.notes.set(x.id, x));
    // on a team's own page (window.CC_TEAM names it), admins start filtered to that team
    if (window.CC_TEAM && S.me.is_admin) {
      const t = S.teams.find(x => x.name.toLowerCase().includes(String(window.CC_TEAM).toLowerCase()));
      if (t) S.filterTeam = t.id;
    }
    await loadRequests();
    S.pings.forEach(drawMarker);
    renderList();
    if (S.me.is_admin) renderAdmin();
    else if (runsTeams()) renderBroker();
    applyScope();
    if (S.me.is_broker && S.me.broker_suspended) {
      $('#tab-pings').innerHTML = '<p class="empty">Your team access is paused. Contact South Atlantic Sites.</p>';
    } else if (S.me.is_broker && !S.me.is_admin && !runsTeams()) {
      $('#tab-pings').innerHTML = '<p class="empty">Client pings and notes are private to each team, so they are not shown here. The map, listings and development territories are.</p>';
    } else if (!myTeams().length && !S.me.is_admin) {
      $('#tab-pings').innerHTML = '<p class="empty">Your account isn\'t on a team yet, so pinging is off. South Atlantic Sites will add you shortly; the map works in the meantime.</p>';
    }
    subscribe();
    if (openPingId && S.pings.has(openPingId)) openPing(openPingId, false);
  }

  // ------------------------------------------------------------------ live updates
  function subscribe() {
    S.sb.channel('culvers-map')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pings' }, ev => {
        if (ev.eventType === 'DELETE') { S.pings.delete(ev.old.id); dropMarker(ev.old.id); }
        else { S.pings.set(ev.new.id, ev.new); drawMarker(ev.new); }
        renderList(); refreshSpot();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'notes' }, ev => {
        if (ev.eventType === 'DELETE') S.notes.delete(ev.old.id); else S.notes.set(ev.new.id, ev.new);
        renderList(); refreshSpot();
      })
      .subscribe();
  }

  // ------------------------------------------------------------------ markers
  // a ping shows on the map only when it passes the Pings tab's team and status filters
  const shown = p => (!S.filterTeam || p.team_id === S.filterTeam) && (!S.filterStatus || p.status === S.filterStatus);
  function drawMarker(p) {
    dropMarker(p.id);
    if (!shown(p)) return;
    const M = window.SIGHT.HtmlMarker;
    const m = new M({ lat: p.lat, lng: p.lng }, 'mk-ping st-' + p.status, '', () => openPing(p.id, false),
      (p.label || 'Pinged site') + ' (' + STATUS[p.status] + ')');
    S.markers.set(p.id, m);
  }
  function dropMarker(id) { const m = S.markers.get(id); if (m) { m.setMap(null); S.markers.delete(id); } }

  function openPing(id, keepZoom) {
    const p = S.pings.get(id);
    if (!p) return;
    const map = window.SIGHT.map, ll = new google.maps.LatLng(p.lat, p.lng);
    if (!keepZoom) map.moveCamera({ center: ll, zoom: Math.max(map.getZoom(), 17) });
    window.SIGHT.handleClick(ll);
  }

  // ------------------------------------------------------------------ "This spot" box
  function nearestPing(lat, lng) {
    let best = null, bestD = CC.pingRadius;
    S.pings.forEach(p => {
      const d = google.maps.geometry.spherical.computeDistanceBetween(new google.maps.LatLng(lat, lng), new google.maps.LatLng(p.lat, p.lng));
      if (d <= bestD) { best = p; bestD = d; }
    });
    return best;
  }

  function onSpot(ctx) {
    S.spot = ctx;
    renderSpot();
  }
  function refreshSpot() {
    if (!S.spot || !S.spot.current() || !document.body.contains(S.spot.el)) return;
    // don't wipe a note someone is typing
    const typing = S.spot.el.querySelector('textarea');
    if (typing && typing.value.trim() && document.activeElement === typing) return;
    renderSpot();
  }

  function renderSpot() {
    const { el, lat, lng, address } = S.spot;
    if (!el) return;
    const p = nearestPing(lat, lng);
    if (p) { renderPingCard(el, p); return; }
    const teams = myTeams();
    if (!teams.length) { el.innerHTML = ''; return; }
    el.innerHTML = '<div class="ping-box new">' +
      '<h3>Interested in this site?</h3>' +
      '<p class="fineprint">Pinging puts it on your team\'s map and lets South Atlantic Sites know right away.</p>' +
      (teams.length > 1 ? '<label class="fld">Team<select id="pg-team">' + teams.map(t => '<option value="' + t.id + '">' + esc(t.name) + '</option>').join('') + '</select></label>' : '') +
      '<label class="fld">First note (optional)<textarea id="pg-note" rows="3" maxlength="5000" placeholder="What do you like about it? Anything to check?"></textarea></label>' +
      '<button type="button" class="gold" id="pg-go">Ping this site</button><span class="pg-msg" role="status"></span></div>';
    el.querySelector('#pg-go').addEventListener('click', () => createPing(el, lat, lng, teams, address));
  }

  async function parcelAt(lat, lng) {
    const def = (window.SIGHT_LAYERS || []).find(l => l.id === 'parcels');
    if (!def) return {};
    const q = window.SIGHT.arc(def.url + '/1/query', { geometry: lng + ',' + lat, geometryType: 'esriGeometryPoint', inSR: 4326,
      spatialRel: 'esriSpatialRelIntersects', outFields: 'parno,nparno,ownname,gisacres,cntyname,siteadd,scity', returnGeometry: false, resultRecordCount: 1 })
      .then(d => (d.features && d.features[0] && d.features[0].attributes) || {}).catch(() => ({}));
    return Promise.race([q, new Promise(r => setTimeout(() => r({}), 8000))]);   // the state server sometimes stalls
  }

  async function createPing(el, lat, lng, teams, address) {
    const btn = el.querySelector('#pg-go'), msg = el.querySelector('.pg-msg');
    btn.disabled = true; msg.textContent = 'Pinging…';
    const team_id = teams.length > 1 ? el.querySelector('#pg-team').value : teams[0].id;
    const note = el.querySelector('#pg-note').value.trim();
    const [addr, a] = await Promise.all([address, parcelAt(lat, lng)]);
    const site = [a.siteadd, a.scity].filter(Boolean).join(', ');
    const row = { team_id: team_id, lat: lat, lng: lng, label: addr || site || '', parcel_pin: a.parno || a.nparno || '',
      parcel_owner: a.ownname || '', parcel_acres: a.gisacres ? Math.round(a.gisacres * 100) / 100 : null, county: a.cntyname || '' };
    const { data, error } = await S.sb.from('pings').insert(row).select().single();
    if (error) { btn.disabled = false; msg.textContent = 'Could not ping: ' + error.message; return; }
    S.pings.set(data.id, data); drawMarker(data);
    if (note) {
      const r = await S.sb.from('notes').insert({ ping_id: data.id, body: note }).select().single();
      if (r.data) S.notes.set(r.data.id, r.data);
    }
    renderList();
    if (S.spot && S.spot.el === el) renderPingCard(el, data, S.me.is_admin ? 'Pinged.' : 'Pinged. South Atlantic Sites has been notified.');
  }

  function renderPingCard(el, p, flash) {
    const notes = notesFor(p.id);
    const canDelete = S.me.is_admin || p.created_by === S.me.id;
    const facts = [p.parcel_pin && 'Parcel ' + esc(p.parcel_pin), p.parcel_acres && esc(p.parcel_acres) + ' ac', p.parcel_owner && esc(p.parcel_owner)].filter(Boolean).join(' · ');
    el.innerHTML = '<div class="ping-box">' +
      '<div class="ping-head"><span class="dot st-' + p.status + '"></span><h3>Pinged site</h3>' +
      '<select class="pg-status" aria-label="Status">' + Object.keys(STATUS).map(k => '<option value="' + k + '"' + (k === p.status ? ' selected' : '') + '>' + STATUS[k] + '</option>').join('') + '</select></div>' +
      '<p class="ping-by">Pinged by <b>' + esc(p.created_by_name || 'someone') + '</b> on ' + fmtDate(p.created_at) +
      (S.me.is_admin || myTeams().length > 1 ? ' · ' + esc(teamName(p.team_id)) : '') + '</p>' +
      (facts ? '<p class="fineprint">' + facts + '</p>' : '') +
      (flash ? '<p class="flash">' + esc(flash) + '</p>' : '') +
      '<h4>Notes (' + notes.length + ')</h4><ol class="notes">' +
      (notes.length ? notes.map(noteHtml).join('') : '<li class="none">No notes yet.</li>') + '</ol>' +
      '<label class="fld"><span class="sr">Add a note</span><textarea class="pg-new" rows="3" maxlength="5000" placeholder="Add a note for your team…"></textarea></label>' +
      '<button type="button" class="gold pg-add">Save note</button>' +
      (canDelete ? '<button type="button" class="linkish pg-del">Remove ping</button>' : '') +
      '<span class="pg-msg" role="status"></span></div>';

    el.querySelector('.pg-status').addEventListener('change', async e => {
      const { data, error } = await S.sb.from('pings').update({ status: e.target.value }).eq('id', p.id).select().single();
      if (error) { el.querySelector('.pg-msg').textContent = error.message; return; }
      S.pings.set(data.id, data); drawMarker(data); renderList();
      const dot = el.querySelector('.ping-head .dot'); if (dot) dot.className = 'dot st-' + data.status;
    });
    el.querySelector('.pg-add').addEventListener('click', async () => {
      const ta = el.querySelector('.pg-new'), body = ta.value.trim();
      if (!body) { ta.focus(); return; }
      const { data, error } = await S.sb.from('notes').insert({ ping_id: p.id, body: body }).select().single();
      if (error) { el.querySelector('.pg-msg').textContent = 'Not saved: ' + error.message; return; }
      S.notes.set(data.id, data); renderList(); renderPingCard(el, S.pings.get(p.id) || p);
    });
    const del = el.querySelector('.pg-del');
    if (del) del.addEventListener('click', async () => {
      if (!confirm('Remove this ping and all of its notes for everyone on the team?')) return;
      const { error } = await S.sb.from('pings').delete().eq('id', p.id);
      if (error) { el.querySelector('.pg-msg').textContent = error.message; return; }
      S.pings.delete(p.id); dropMarker(p.id); renderList(); renderSpot();
    });
    el.querySelectorAll('.n-edit').forEach(b => b.addEventListener('click', () => editNote(el, p, b.dataset.id)));
    el.querySelectorAll('.n-del').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('Delete this note?')) return;
      const { error } = await S.sb.from('notes').delete().eq('id', b.dataset.id);
      if (!error) { S.notes.delete(b.dataset.id); renderList(); renderPingCard(el, p); }
    }));
  }

  function noteHtml(n) {
    const mine = n.author_id === S.me.id || S.me.is_admin;
    return '<li data-id="' + n.id + '"><div class="n-meta"><b>' + esc(n.author_name || 'Unknown') + '</b><time datetime="' + n.created_at + '">' + fmtWhen(n.created_at) + '</time>' +
      (n.edited_at ? '<em>edited</em>' : '') + '</div><div class="n-body">' + esc(n.body) + '</div>' +
      (mine ? '<div class="n-act"><button type="button" class="linkish n-edit" data-id="' + n.id + '">Edit</button><button type="button" class="linkish n-del" data-id="' + n.id + '">Delete</button></div>' : '') + '</li>';
  }

  function editNote(el, p, id) {
    const n = S.notes.get(id), li = el.querySelector('li[data-id="' + id + '"]');
    li.querySelector('.n-body').innerHTML = '<textarea rows="3" maxlength="5000">' + esc(n.body) + '</textarea>';
    li.querySelector('.n-act').innerHTML = '<button type="button" class="linkish n-save">Save</button><button type="button" class="linkish n-cancel">Cancel</button>';
    li.querySelector('textarea').focus();
    li.querySelector('.n-cancel').addEventListener('click', () => renderPingCard(el, p));
    li.querySelector('.n-save').addEventListener('click', async () => {
      const body = li.querySelector('textarea').value.trim();
      if (!body) return;
      const { data, error } = await S.sb.from('notes').update({ body: body }).eq('id', id).select().single();
      if (!error) S.notes.set(id, data);
      renderPingCard(el, p);
    });
  }

  // ------------------------------------------------------------------ Pings tab
  function renderList() {
    const pane = $('#tab-pings');
    if (!myTeams().length && !S.me.is_admin) return;
    const teams = myTeams();
    const rows = Array.from(S.pings.values())
      .filter(p => (!S.filterTeam || p.team_id === S.filterTeam) && (!S.filterStatus || p.status === S.filterStatus))
      .map(p => { const ns = notesFor(p.id); return { p: p, ns: ns, last: ns.length ? ns[ns.length - 1].created_at : p.created_at }; })
      .sort((a, b) => (a.last > b.last ? -1 : 1));
    pane.innerHTML = '<div class="pl-head"><p class="fineprint">Click any spot on the map to ping it. Everyone on your team sees the pings and notes, and South Atlantic Sites is emailed when a site is pinged.</p>' +
      '<div class="pl-filters">' +
      (teams.length > 1 ? '<select id="pl-team" aria-label="Team"><option value="">All teams</option>' + teams.map(t => '<option value="' + t.id + '"' + (t.id === S.filterTeam ? ' selected' : '') + '>' + esc(t.name) + '</option>').join('') + '</select>' : '') +
      '<select id="pl-status" aria-label="Status"><option value="">Any status</option>' + Object.keys(STATUS).map(k => '<option value="' + k + '"' + (k === S.filterStatus ? ' selected' : '') + '>' + STATUS[k] + '</option>').join('') + '</select>' +
      '</div></div>' +
      (rows.length ? '<ul class="plist">' + rows.map(r => '<li><button type="button" data-id="' + r.p.id + '"><span class="dot st-' + r.p.status + '"></span>' +
        '<span class="pl-main"><b>' + esc(r.p.label || 'Unnamed spot') + '</b><small>' + STATUS[r.p.status] + ' · pinged by ' + esc(r.p.created_by_name || 'someone') + ', ' + fmtDate(r.p.created_at) +
        (teams.length > 1 ? ' · ' + esc(teamName(r.p.team_id)) : '') + '</small>' +
        (r.ns.length ? '<small class="pl-last">' + r.ns.length + (r.ns.length === 1 ? ' note' : ' notes') + '. Latest: ' + esc(r.ns[r.ns.length - 1].author_name) + ', ' + fmtDate(r.last) + '</small>' : '<small class="pl-last">No notes yet</small>') +
        '</span></button></li>').join('') + '</ul>'
        : '<p class="empty">' + (S.pings.size ? 'No pings match these filters.' : 'No pings yet. Click a site on the map and press "Ping this site".') + '</p>');
    pane.querySelectorAll('.plist button').forEach(b => b.addEventListener('click', () => openPing(b.dataset.id, false)));
    const ft = pane.querySelector('#pl-team'), fs = pane.querySelector('#pl-status');
    if (ft) ft.addEventListener('change', e => { S.filterTeam = e.target.value; S.pings.forEach(drawMarker); renderList(); });
    fs.addEventListener('change', e => { S.filterStatus = e.target.value; S.pings.forEach(drawMarker); renderList(); });
  }

  // ------------------------------------------------------------------ Admin tab (South Atlantic Sites only)
  async function reloadPeople() {
    const [t, m, p] = await Promise.all([S.sb.from('teams').select('*').order('name'), S.sb.from('team_members').select('*'), S.sb.from('profiles').select('*').order('full_name')]);
    S.teams = t.data || []; S.members = m.data || []; S.profiles = p.data || [];
    await loadRequests();
    if (S.me.is_admin) renderAdmin(); else renderBroker();
    renderList();
  }

  function renderAdmin() {
    const pane = $('#tab-admin');
    const person = id => S.profiles.find(p => p.id === id) || { full_name: '?', email: '' };
    const sasTeams = S.teams.filter(t => !t.broker_team), shared = S.teams.filter(t => t.broker_team);
    const teamOpts = sasTeams.map(t => '<option value="' + t.id + '">' + esc(t.name) + '</option>').join('');
    pane.innerHTML = adminExtras() +
      '<div class="sec"><h3>Invite a client</h3>' +
      '<form id="ad-invite" class="adform">' +
      '<input name="full_name" placeholder="Full name" required maxlength="80">' +
      '<input name="email" type="email" placeholder="Email" required>' +
      '<input name="company" placeholder="Company (optional)" maxlength="80">' +
      '<select name="team_id" required><option value="">Team…</option><option value="__broker">SAS broker (no team; sees map, listings, territories)</option>' + teamOpts + '</select>' +
      '<button class="gold" type="submit">Send invitation</button><span class="pg-msg" role="status"></span></form>' +
      '<p class="fineprint">They get an email from South Atlantic Sites with a link to set their password. If they already have an account, they are just added to the team.</p></div>' +
      '<div class="sec"><h3>New team (one per franchise group)</h3><form id="ad-team" class="adform row">' +
      '<input name="name" placeholder="e.g. Apex Ops (Eric Roeske)" required maxlength="80"><button class="gold" type="submit">Add team</button></form></div>' +
      (shared.length ? '<div class="sec"><h3>Broker teams shared with you</h3><p class="fineprint">A broker added you as a co-broker. You see these teams\' pings and notes only while they keep you on.</p></div>' + shared.map(teamCard).join('') : '') +
      sasTeams.map(t => {
        const ms = S.members.filter(m => m.team_id === t.id);
        const n = Array.from(S.pings.values()).filter(p => p.team_id === t.id).length;
        return '<div class="sec team"><h3>' + esc(t.name) + ' <small>' + n + (n === 1 ? ' ping' : ' pings') + '</small></h3>' +
          (ms.length ? '<ul class="people">' + ms.map(m => { const p = person(m.user_id); return '<li><span><b>' + esc(p.full_name || '(name not set)') + '</b><small>' + esc(p.email) + (p.company ? ' · ' + esc(p.company) : '') + '</small></span>' +
            '<span><button type="button" class="linkish ad-resend" data-email="' + esc(p.email) + '">Send login link</button>' +
            '<button type="button" class="linkish ad-remove" data-team="' + t.id + '" data-user="' + m.user_id + '">Remove</button></span></li>'; }).join('') + '</ul>' : '<p class="fineprint">No one on this team yet.</p>') +
          '<button type="button" class="linkish ad-delteam" data-team="' + t.id + '">Delete team</button></div>';
      }).join('');

    adminExtrasWire(pane);
    wireTeamCards(pane);
    const inv = pane.querySelector('#ad-invite');
    inv.addEventListener('submit', async e => {
      e.preventDefault();
      const msg = inv.querySelector('.pg-msg'), f = new FormData(inv);
      msg.textContent = 'Sending…';
      const { data, error } = await S.sb.functions.invoke('invite-client', { body: { action: 'invite', map: MAP_KEY, full_name: f.get('full_name'), email: f.get('email'), company: f.get('company'), team_id: f.get('team_id') === '__broker' ? '' : f.get('team_id'), role: f.get('team_id') === '__broker' ? 'broker' : undefined } });
      if (error || !data || data.error) { msg.textContent = (data && data.error) || await fnError(error); return; }
      msg.textContent = data.sent === 'invite' ? 'Invitation sent.' : data.sent === 'reset' ? 'They already had an account; added to ' + data.team + ' and emailed a new set-password link.' : 'Added to ' + data.team + '.';
      inv.reset(); reloadPeople();
    });
    pane.querySelector('#ad-team').addEventListener('submit', async e => {
      e.preventDefault();
      const name = new FormData(e.target).get('name').trim();
      const { error } = await S.sb.from('teams').insert({ name: name });
      if (error) alert(error.message); else reloadPeople();
    });
    pane.querySelectorAll('.ad-remove').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('Remove this person from the team? They will no longer see its pings and notes.')) return;
      await S.sb.from('team_members').delete().eq('team_id', b.dataset.team).eq('user_id', b.dataset.user);
      reloadPeople();
    }));
    pane.querySelectorAll('.ad-resend').forEach(b => b.addEventListener('click', async () => {
      b.textContent = 'Sending…';
      const { data, error } = await S.sb.functions.invoke('invite-client', { body: { action: 'resend', map: MAP_KEY, email: b.dataset.email } });
      b.textContent = error || (data && data.error) ? 'Failed' : 'Link sent';
    }));
    pane.querySelectorAll('.ad-delteam').forEach(b => b.addEventListener('click', async () => {
      const n = Array.from(S.pings.values()).filter(p => p.team_id === b.dataset.team).length;
      if (!confirm('Delete this team' + (n ? ' and its ' + n + ' pings with all their notes' : '') + '? This cannot be undone.')) return;
      const { error } = await S.sb.from('teams').delete().eq('id', b.dataset.team);
      if (error) alert(error.message); else { Array.from(S.pings.values()).filter(p => p.team_id === b.dataset.team).forEach(p => { S.pings.delete(p.id); dropMarker(p.id); }); reloadPeople(); }
    }));
  }

  // ------------------------------------------------------------------ broker-run teams
  S.requests = [];
  async function loadRequests() {
    const r = await S.sb.from('invite_requests').select('*').order('created_at', { ascending: false });
    S.requests = r.data || [];
    await Promise.all([...new Set(S.requests.flatMap(q => (q.scope_areas || []).map(k => k.split(':')[0])))].map(loadArea));
  }
  // scope areas: counties, cities/towns, metro areas (MSA) and combined areas (CSA), from data/areas-<type>.geojson
  const AREA_TYPES = [['county', 'County'], ['place', 'City / town'], ['msa', 'Metro / micro area (MSA)'], ['csa', 'Combined area (CSA)']];
  const AREAS = {};
  async function loadArea(t) {
    if (!AREAS[t]) { try { AREAS[t] = (await (await fetch('data/areas-' + t + '.geojson')).json()).features; } catch (e) { AREAS[t] = []; } }
    return AREAS[t];
  }
  const areaName = key => { const [t, id] = key.split(':'); const f = (AREAS[t] || []).find(c => c.properties.id === id); return f ? f.properties.n : key; };
  const fmtDay = d => d ? new Date(d + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';

  // a client whose agreement names an area can only move around inside it
  function applyScope() {
    if (S.me.is_admin || S.me.is_broker) return;
    const mine = S.members.filter(m => m.user_id === S.me.id && m.scope_bounds);
    if (!mine.length || !window.SIGHT) return;
    let b = mine[0].scope_bounds;
    mine.slice(1).forEach(m => { b = [Math.min(b[0], m.scope_bounds[0]), Math.min(b[1], m.scope_bounds[1]), Math.max(b[2], m.scope_bounds[2]), Math.max(b[3], m.scope_bounds[3])]; });
    const box = { west: b[0], south: b[1], east: b[2], north: b[3] };
    const gm = window.SIGHT.map;
    // grey out everything outside the agreed counties
    const world = [{ lat: 85, lng: -179 }, { lat: 85, lng: 179 }, { lat: -85, lng: 179 }, { lat: -85, lng: -179 }];
    const holes = [];
    mine.forEach(m => { const g = m.scope_geojson; if (!g) return;
      (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).forEach(poly => holes.push(poly[0].map(c => ({ lat: c[1], lng: c[0] })).reverse())); });
    if (holes.length) new google.maps.Polygon({ map: gm, paths: [world].concat(holes), strokeWeight: 0, fillColor: '#0B1A33', fillOpacity: 0.55, clickable: false, zIndex: 5 });
    window.SIGHT.map.setOptions({ restriction: { latLngBounds: box, strictBounds: true } });
    window.SIGHT.map.fitBounds(box);
    const note = document.createElement('div');
    note.className = 'scope-note';
    note.textContent = 'Your map covers: ' + mine.map(m => m.scope_label).filter(Boolean).join('; ') + (mine[0].agreement_expires_on ? ' · access through ' + fmtDay(mine[0].agreement_expires_on) : '');
    const tabs = $('#tab-pings'); if (tabs) tabs.prepend(note);
  }

  // one broker team: who runs it, its clients, and what this person may do
  function teamCard(t) {
    const person = id => S.profiles.find(p => p.id === id) || { full_name: '', email: '' };
    const today = new Date().toISOString().slice(0, 10);
    const own = t.owner_id === S.me.id;
    const ms = S.members.filter(m => m.team_id === t.id);
    const cos = ms.filter(m => m.role === 'broker'), clients = ms.filter(m => m.role !== 'broker');
    const n = Array.from(S.pings.values()).filter(p => p.team_id === t.id).length;
    const op = person(t.owner_id);
    return '<div class="sec team"><h3>' + esc(t.name) + ' <small>' + n + (n === 1 ? ' ping' : ' pings') + '</small></h3>' +
      '<p class="fineprint"><b>Brokers:</b> ' + esc(own ? 'You' : (op.full_name || op.email || 'Owner')) + ' (created it)' +
      cos.map(m => { const p = person(m.user_id); return ', ' + esc(m.user_id === S.me.id ? 'You' : (p.full_name || p.email)) +
        (own ? ' <a href="#" class="bk-remove" data-team="' + t.id + '" data-user="' + m.user_id + '" data-kind="broker">remove</a>' : ''); }).join('') + '</p>' +
      (own ? '<form class="adform row bk-co" data-team="' + t.id + '"><input name="email" type="email" placeholder="Add a co-broker by SAS email" required><button class="gold" type="submit">Add</button><span class="pg-msg"></span></form>' : '') +
      (clients.length ? '<ul class="people">' + clients.map(m => { const p = person(m.user_id); const exp = m.agreement_expires_on && m.agreement_expires_on < today;
        return '<li><span><b>' + esc(p.full_name || '(name not set)') + '</b><small>' + esc(p.email) + ' · ' + esc(m.scope_label || 'no area') + ' · ' + (exp ? 'EXPIRED ' : 'through ') + fmtDay(m.agreement_expires_on) + '</small></span>' +
          '<span><button type="button" class="linkish bk-remove" data-team="' + t.id + '" data-user="' + m.user_id + '" data-kind="client">Remove</button></span></li>'; }).join('') + '</ul>' : '<p class="fineprint">No clients yet.</p>') +
      (own ? '<button type="button" class="linkish bk-delteam" data-team="' + t.id + '">Delete team</button>'
           : '<button type="button" class="linkish bk-leave" data-team="' + t.id + '">Leave this team</button>') + '</div>';
  }
  function wireTeamCards(pane) {
    pane.querySelectorAll('.bk-co').forEach(f => f.addEventListener('submit', async e => {
      e.preventDefault();
      const msg = f.querySelector('.pg-msg');
      const { data, error } = await S.sb.rpc('add_co_broker', { t: f.dataset.team, e: new FormData(f).get('email') });
      if (error) { msg.textContent = error.message; return; }
      msg.textContent = 'Added ' + data + '.'; reloadPeople();
    }));
    pane.querySelectorAll('.bk-remove').forEach(b => b.addEventListener('click', async e => {
      e.preventDefault();
      if (!confirm(b.dataset.kind === 'broker' ? 'Remove this co-broker from the team?' : 'Remove this client from the team? They will no longer see its pings and notes.')) return;
      await S.sb.from('team_members').delete().eq('team_id', b.dataset.team).eq('user_id', b.dataset.user);
      reloadPeople();
    }));
    pane.querySelectorAll('.bk-leave').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('Leave this team? You will no longer see its pings and notes unless the broker adds you back.')) return;
      await S.sb.from('team_members').delete().eq('team_id', b.dataset.team).eq('user_id', S.me.id);
      location.reload();
    }));
  }

  function renderBroker() {
    const pane = $('#tab-admin');
    const person = id => S.profiles.find(p => p.id === id) || { full_name: '?', email: '' };
    const mineTeams = S.teams.filter(t => t.broker_team && (t.owner_id === S.me.id || S.members.some(m => m.team_id === t.id && m.user_id === S.me.id && m.role === 'broker')));
    const today = new Date().toISOString().slice(0, 10);
    const opts = mineTeams.map(t => '<option value="' + t.id + '">' + esc(t.name) + '</option>').join('');
    pane.innerHTML =
      '<div class="sec"><h3>New team</h3><form id="bk-team" class="adform row"><input name="name" placeholder="e.g. Smith Franchise Group" required maxlength="80"><button class="gold" type="submit">Add team</button></form>' +
      '<p class="fineprint">Only you, the co-brokers you add and approved clients can see a team\'s pings and notes. Mike cannot, unless you add him as a co-broker.</p></div>' +
      (mineTeams.length ? '<div class="sec"><h3>Request client access</h3><form id="bk-req" class="adform">' +
        '<select name="team_id" required><option value="">Team…</option>' + opts + '</select>' +
        '<input name="client_name" placeholder="Client full name" required maxlength="120">' +
        '<input name="client_email" type="email" placeholder="Client email" required>' +
        '<input name="client_company" placeholder="Client company" maxlength="120">' +
        '<label class="fineprint">Agreement signed<input name="signed" type="date" required></label>' +
        '<label class="fineprint">Agreement expires<input name="expires" type="date" required></label>' +
        '<input name="agreement_url" type="url" placeholder="Link to the signed agreement (Google Drive)" required>' +
        '<select id="bk-type">' + AREA_TYPES.map(t => '<option value="' + t[0] + '">' + t[1] + '</option>').join('') + '</select>' +
        '<input id="bk-cty" list="bk-cty-list" placeholder="Type to find it, then pick it from the list" autocomplete="off"><datalist id="bk-cty-list"></datalist>' +
        '<div id="bk-chips" class="fineprint">No counties added yet.</div>' +
        '<button class="gold" type="submit">Send to South Atlantic Sites for approval</button><span class="pg-msg" role="status"></span></form>' +
        '<p class="fineprint">Add each county, city, metro or combined area named in the agreement. The client\'s map is limited to exactly those areas. Every client needs a signed agreement with an expiration date, and Mike approves each one. Access ends on the expiration date.</p></div>' : '') +
      (S.requests.length ? '<div class="sec"><h3>Your requests</h3><ul class="people">' + S.requests.map(r => '<li><span><b>' + esc(r.client_name) + '</b><small>' + esc(r.team_name) + ' · ' + esc(r.status) + (r.decision_note ? ' · ' + esc(r.decision_note) : '') + '</small></span>' +
        (r.status === 'pending' ? '<span><button type="button" class="linkish bk-cancel" data-id="' + r.id + '">Withdraw</button></span>' : '') + '</li>').join('') + '</ul></div>' : '') +
      mineTeams.map(t => teamCard(t)).join('');

    pane.querySelector('#bk-team').addEventListener('submit', async e => {
      e.preventDefault();
      const { error } = await S.sb.from('teams').insert({ name: new FormData(e.target).get('name').trim() });
      if (error) alert(error.message); else reloadPeople();
    });
    const picked = [];
    const chips = pane.querySelector('#bk-chips');
    const drawChips = () => { if (chips) chips.innerHTML = picked.length ? picked.map(id => '<span class="chip">' + esc(areaName(id)) + ' <a href="#" data-id="' + id + '">×</a></span>').join(' ') : 'No areas added yet.'; };
    const cin = pane.querySelector('#bk-cty');
    const ctype = pane.querySelector('#bk-type');
    const fillList = async () => {
      const fs = await loadArea(ctype.value);
      pane.querySelector('#bk-cty-list').innerHTML = fs.map(f => '<option value="' + esc(f.properties.n) + '">').join('');
      return fs;
    };
    if (cin) {
      fillList();
      ctype.addEventListener('change', () => { cin.value = ''; fillList(); });
      cin.addEventListener('change', async () => {
        const fs = await loadArea(ctype.value);
        const f = fs.find(c => c.properties.n.toLowerCase() === cin.value.trim().toLowerCase());
        const key = f && ctype.value + ':' + f.properties.id;
        if (f && !picked.includes(key)) { picked.push(key); drawChips(); }
        cin.value = '';
      });
      chips.addEventListener('click', e => { const a = e.target.closest('a[data-id]'); if (!a) return; e.preventDefault(); picked.splice(picked.indexOf(a.dataset.id), 1); drawChips(); });
    }
    const rf = pane.querySelector('#bk-req');
    if (rf) rf.addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(rf), msg = rf.querySelector('.pg-msg');
      if (!picked.length) { msg.textContent = 'Add at least one area.'; return; }
      const { error } = await S.sb.from('invite_requests').insert({
        team_id: f.get('team_id'), client_name: f.get('client_name'), client_email: f.get('client_email'), client_company: f.get('client_company'),
        agreement_url: f.get('agreement_url'), agreement_signed_on: f.get('signed'), agreement_expires_on: f.get('expires'),
        scope_areas: picked, scope_label: picked.map(areaName).join('; ')
      });
      if (error) { msg.textContent = error.message; return; }
      reloadPeople();
    });
    pane.querySelectorAll('.bk-cancel').forEach(b => b.addEventListener('click', async () => { await S.sb.from('invite_requests').delete().eq('id', b.dataset.id); reloadPeople(); }));
    wireTeamCards(pane);
    pane.querySelectorAll('.bk-delteam').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('Delete this team and all its pings and notes? This cannot be undone.')) return;
      const { error } = await S.sb.from('teams').delete().eq('id', b.dataset.team);
      if (error) alert(error.message); else reloadPeople();
    }));
  }

  // Admin tab extras: approval queue and broker switches
  function adminExtras() {
    const pend = S.requests.filter(r => r.status === 'pending');
    const brokers = S.profiles.filter(p => p.is_broker && !p.is_admin);
    return '<div class="sec"><h3>Broker access requests' + (pend.length ? ' <small>' + pend.length + ' waiting</small>' : '') + '</h3>' +
      (pend.length ? pend.map(r => '<div class="req" data-id="' + r.id + '"><p><b>' + esc(r.client_name) + '</b> &lt;' + esc(r.client_email) + '&gt;' + (r.client_company ? ' · ' + esc(r.client_company) : '') + '</p>' +
        '<p class="fineprint">From ' + esc(r.requester_name) + ' for team ' + esc(r.team_name) + '<br>Signed ' + fmtDay(r.agreement_signed_on) + ' · expires ' + fmtDay(r.agreement_expires_on) + '<br>Area: ' + esc((r.scope_areas || []).map(areaName).join('; ')) + '<br><a href="' + esc(r.agreement_url) + '" target="_blank" rel="noopener">Open the signed agreement</a></p>' +
        '<input class="rq-note" placeholder="Note (optional)" maxlength="300"><button type="button" class="gold rq-yes">Approve and send invite</button> <button type="button" class="linkish rq-no">Deny</button><span class="pg-msg"></span></div>').join('') : '<p class="fineprint">Nothing waiting.</p>') + '</div>' +
      '<div class="sec"><h3>Brokers</h3>' + (brokers.length ? '<ul class="people">' + brokers.map(b => '<li><span><b>' + esc(b.full_name || b.email) + '</b><small>' + esc(b.email) + '</small></span>' +
        '<span><label class="fineprint"><input type="checkbox" class="bk-en" data-u="' + b.id + '"' + (b.broker_teams_enabled ? ' checked' : '') + '> run teams</label> ' +
        '<label class="fineprint"><input type="checkbox" class="bk-sus" data-u="' + b.id + '"' + (b.broker_suspended ? ' checked' : '') + '> suspended</label></span></li>').join('') + '</ul>' : '<p class="fineprint">No brokers yet.</p>') +
      '<p class="fineprint">"Run teams" lets a broker create teams and request client access. Suspending cuts a broker off from their teams.</p></div>';
  }
  function adminExtrasWire(pane) {
    pane.querySelectorAll('.req').forEach(el => {
      const go = async approve => {
        const msg = el.querySelector('.pg-msg'); msg.textContent = 'Working…';
        const { data, error } = await S.sb.functions.invoke('invite-client', { body: { action: 'decide', request_id: el.dataset.id, approve: String(approve), note: el.querySelector('.rq-note').value, map: 'hub', email: 'x@x.xx' } });
        if (error || !data || data.error) { msg.textContent = (data && data.error) || await fnError(error); return; }
        reloadPeople();
      };
      el.querySelector('.rq-yes').addEventListener('click', () => { if (confirm('Approve this client? An invite email goes out now and access ends on the agreement expiration date.')) go(true); });
      el.querySelector('.rq-no').addEventListener('click', () => go(false));
    });
    const flags = async u => {
      const en = pane.querySelector('.bk-en[data-u="' + u + '"]').checked, su = pane.querySelector('.bk-sus[data-u="' + u + '"]').checked;
      const { error } = await S.sb.rpc('set_broker_flags', { u: u, suspended: su, teams: en });
      if (error) alert(error.message); else reloadPeople();
    };
    pane.querySelectorAll('.bk-en,.bk-sus').forEach(c => c.addEventListener('change', () => flags(c.dataset.u)));
  }

  async function fnError(error) {
    try { const j = await error.context.json(); return j.error || error.message; } catch (e) { return error ? error.message : 'Something went wrong.'; }
  }

  boot();
})();
