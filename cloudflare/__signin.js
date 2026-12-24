(function () {
  'use strict';
  var CC = window.CULVERS_CONFIG, $ = function (s) { return document.querySelector(s); };
  var PAGE = location.origin + location.pathname.replace(/index\.html$/, '');
  var hp = new URLSearchParams(location.hash.replace(/^#/, '')), type = hp.get('type'), linkErr = hp.get('error_description'), th = hp.get('token_hash');
  var otp = th ? { token_hash: th, type: type === 'recovery' ? 'recovery' : 'invite' } : null, used = false, uid = null;
  function msg(t, bad) { var m = $('#gate-msg'); m.textContent = t || ''; m.className = bad ? 'bad' : ''; }
  function show(id) { ['#f-login', '#f-setpw', '#f-none'].forEach(function (f) { $(f).hidden = f !== id; }); }
  if (!window.supabase) { show('#f-login'); msg('The sign-in service did not load. Refresh the page to try again.', true); return; }
  var sb = window.supabase.createClient(CC.supabaseUrl, CC.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'implicit' } });

  async function open(session) {
    msg('Opening the map…');
    var r = await fetch('/__pass', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: session.access_token }) }).catch(function () { return { status: 0 }; });
    if (r.status === 403) { show('#f-none'); msg(''); return; }
    if (r.status !== 200) { show('#f-login'); msg('The map could not open just now. Try again in a minute.', true); return; }
    var last = 0; try { last = +sessionStorage.getItem('sas-open') || 0; sessionStorage.setItem('sas-open', Date.now()); } catch (e) { /* private mode */ }
    if (Date.now() - last < 8000) { show('#f-login'); msg('Your browser is blocking cookies for this site, which the map needs to stay signed in.', true); return; }
    if (used) history.replaceState(null, '', PAGE);
    location.reload();
  }
  function setpw(kind) { show('#f-setpw'); msg(''); $('#setpw-intro').textContent = kind === 'recovery' ? 'Choose a new password.' : 'Welcome! Set your name and a password to finish setting up your account.'; }

  $('#f-login').addEventListener('submit', async function (e) {
    e.preventDefault(); msg('Signing in…');
    var r = await sb.auth.signInWithPassword({ email: $('#li-email').value.trim(), password: $('#li-pass').value });
    if (r.error) return msg(r.error.message === 'Invalid login credentials' ? 'That email and password don\'t match. Try again or reset your password.' : r.error.message, true);
    try { sessionStorage.removeItem('sas-open'); } catch (x) { /* private mode */ }
    open(r.data.session);
  });
  $('#li-forgot').addEventListener('click', async function () {
    var email = $('#li-email').value.trim();
    if (!email) { msg('Type your email above first, then click "Forgot your password?".', true); $('#li-email').focus(); return; }
    var r = await sb.auth.resetPasswordForEmail(email, { redirectTo: PAGE });
    msg(r.error ? r.error.message : 'If that email has an account, a link to set a new password is on its way.', !!r.error);
  });
  $('#f-setpw').addEventListener('submit', async function (e) {
    e.preventDefault();
    var name = $('#sp-name').value.trim(), p = $('#sp-pass').value;
    if (p !== $('#sp-pass2').value) return msg('The two passwords don\'t match.', true);
    msg('Saving…');
    if (otp) {
      var v = await sb.auth.verifyOtp(otp);
      if (v.error) return msg('This link has expired or was already used. Go back to the sign-in page, type your email and click "Forgot your password?" for a new one, or ask South Atlantic Sites to resend it.', true);
      otp = null; uid = v.data.user.id;
    }
    var u = await sb.auth.updateUser({ password: p, data: { full_name: name } });
    if (u.error) return msg(u.error.message, true);
    await sb.from('profiles').update({ full_name: name }).eq('id', uid || u.data.user.id);
    used = true;
    open((await sb.auth.getSession()).data.session);
  });
  $('#none-out').addEventListener('click', function () { sb.auth.signOut().then(function () { show('#f-login'); }); });

  if (linkErr) { show('#f-login'); msg(linkErr.replace(/\+/g, ' ') + '. Ask South Atlantic Sites for a new link, or use "Forgot your password?".', true); return; }
  if (otp) return setpw(otp.type);
  sb.auth.getSession().then(function (r) {
    var s = r.data.session;
    if (s && (type === 'invite' || type === 'recovery')) setpw(type);
    else if (s) open(s);
    else { show('#f-login'); msg(''); }
  });
})();
