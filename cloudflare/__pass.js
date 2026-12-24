// Runs first on every map page: keeps the file pass in step with the person's sign-in.
(function () {
  var K = 'sb-xrkxznkkwybcosjpqrjv-auth-token', sent = '', real = window.fetch.bind(window), renewing = null;
  function session() { try { return JSON.parse(localStorage.getItem(K)); } catch (e) { return null; } }
  function good() { var s = session(); return s && s.access_token && s.expires_at * 1000 > Date.now() ? s.access_token : ''; }
  function send(t) {
    return real('/__pass', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: t }) }).then(function (r) {
      if (r.ok) sent = t;
      if (r.status === 403) location.reload();   // access ended: the sign-in page explains
      return r.ok;
    }, function () { return false; });
  }
  if (!session()) { real('/__pass', { method: 'DELETE' }).then(function () { location.reload(); }); return; } // signed out
  function sync() { var t = good(); if (t && t !== sent) send(t); }
  // the pass ran out (laptop asleep): wait for the sign-in to refresh itself, then carry on
  function renew() {
    return renewing || (renewing = new Promise(function (done) {
      var n = 0;
      (function tick() {
        var t = good();
        if (t) return send(t).then(done);
        if (++n > 40) return done(false);
        setTimeout(tick, 250);
      })();
    }).then(function (ok) { renewing = null; return ok; }));
  }
  window.fetch = function (input, init) {
    return real(input, init).then(function (r) {
      if (r.status !== 401 || !r.headers.get('x-sas-pass') || new URL(r.url).origin !== location.origin) return r;
      return renew().then(function (ok) {
        if (ok) return real(input, init);
        throw new Error('sign-in expired');   // callers treat this as a failed load, not as data
      });
    });
  };
  sync(); setInterval(sync, 15000);
  document.addEventListener('visibilitychange', sync);
})();
