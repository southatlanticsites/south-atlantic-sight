// Login check for the map on Cloudflare Pages. Every request runs through here first.
// The pass is the person's own Supabase sign-in token, kept in a cookie page scripts can't read.
// There is no secret in this file: tokens are checked against Supabase's public signing key.
const SB_URL = 'https://xrkxznkkwybcosjpqrjv.supabase.co';
const SB_KEY = 'sb_publishable_gD1kc_amhzvYtL2CwRBi_Q_xS4LtdXA'; // publishable key, safe to be public
const COOKIE = '__Host-sas_pass';
const RECHECK = 600; // seconds before asking the database again whether this person still has access

// what the sign-in page itself needs; everything else requires a pass
const PUBLIC = new Set(['/__signin.js', '/assets/sas-lantern.png', '/css/app.css', '/culvers/collab.css', '/culvers/config.js']);
// Census county, town and metro outlines: the invite-client function reads these without a sign-in when a broker's client is approved
const OPEN = /^\/data\/areas-(county|place|msa|csa)\.geojson$/;

// the parcel finder and the recorded sales are for South Atlantic Sites admins and active brokers only, not clients (Mike, 2026-12-30)
const STAFF = /^\/(parcel-finder|data\/finder|data\/power|data\/sales|map\/(usable|sales|centers|listings|owner)\.js)(\/|$)/i;

const PRICED = /^(cumberland|pender|sampson)\/a\//;

const tokens = new Map(), access = new Map();
let keys = null, keysAt = 0;

const now = () => Math.floor(Date.now() / 1000);
const b64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const json = (o, status, h) => new Response(JSON.stringify(o), { status, headers: Object.assign({ 'content-type': 'application/json', 'cache-control': 'no-store', 'x-sas-pass': 'required' }, h) });
const remember = (map, k, v) => { if (map.size > 2000) map.clear(); map.set(k, v); };

async function keyFor(kid, sb) {
  const fresh = keys && now() - keysAt < 3600;
  if (!fresh || (!keys[kid] && now() - keysAt > 60)) {
    const r = await fetch(sb + '/auth/v1/.well-known/jwks.json');
    if (r.ok) {
      const next = {};
      for (const k of (await r.json()).keys) {
        if (k.alg === 'ES256') next[k.kid] = await crypto.subtle.importKey('jwk', { kty: k.kty, crv: k.crv, x: k.x, y: k.y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      }
      keys = next; keysAt = now();
    }
  }
  return keys && keys[kid];
}

// returns { sub, exp } for a genuine, unexpired sign-in; null otherwise
async function verify(token, env) {
  const sb = env.SB_URL || SB_URL;
  if (!token || token.length > 6000) return null;
  const hit = tokens.get(token);
  if (hit) return hit.exp > now() ? hit : null;
  try {
    const [h, p, s] = token.split('.');
    const head = JSON.parse(new TextDecoder().decode(b64(h))), body = JSON.parse(new TextDecoder().decode(b64(p)));
    if (!body.sub || !(body.exp > now()) || body.role !== 'authenticated' || body.iss !== sb + '/auth/v1') return null;
    if (head.alg === 'ES256') {
      const key = await keyFor(head.kid, sb);
      if (!key || !(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, b64(s), new TextEncoder().encode(h + '.' + p)))) return null;
    } else {
      // older signing method: only Supabase can check it
      const r = await fetch(sb + '/auth/v1/user', { headers: { apikey: SB_KEY, authorization: 'Bearer ' + token } });
      if (!r.ok || (await r.json()).id !== body.sub) return null;
    }
    const v = { sub: body.sub, exp: body.exp };
    remember(tokens, token, v);
    return v;
  } catch (e) { return null; }
}

// admin, active broker, or on at least one team whose agreement hasn't expired.
// Asked with the person's own token, so the database's row-level security gives the answer.
async function allowed(who, token, env, ctx, force, staff) {
  const sb = env.SB_URL || SB_URL, mem = access.get(who.sub);
  const say = v => staff ? !!(v.ok && v.staff) : v.ok;
  if (!force && mem && mem.until > now() && !(staff && mem.staff === undefined)) return say(mem);
  const ck = new Request('https://sas-pass.internal/access/' + who.sub), cache = caches.default;
  if (!force) {
    const c = await cache.match(ck);
    if (c) { const v = await c.json(); if (v.until > now() && !(staff && v.staff === undefined)) { remember(access, who.sub, v); return say(v); } }
  }
  const H = { headers: { apikey: SB_KEY, authorization: 'Bearer ' + token } };
  let ok, isStaff;
  try {
    const [pr, tr] = await Promise.all([
      fetch(sb + '/rest/v1/profiles?select=is_admin,is_broker,broker_suspended&id=eq.' + who.sub, H),
      fetch(sb + '/rest/v1/teams?select=id&limit=1', H)
    ]);
    if (!pr.ok || !tr.ok) throw new Error('database ' + pr.status + ' ' + tr.status);
    const me = (await pr.json())[0] || {}, teams = await tr.json();
    isStaff = !!(me.is_admin || (me.is_broker && !me.broker_suspended));
    ok = !!(isStaff || (!me.broker_suspended && teams.length));
  } catch (e) {
    // database unreachable: keep someone who was already let in, turn away anyone unknown
    if (mem && mem.ok) { mem.until = now() + 60; return say(mem); }
    return null;
  }
  const v = { ok, staff: isStaff, until: now() + RECHECK };
  remember(access, who.sub, v);
  ctx.waitUntil(cache.put(ck, new Response(JSON.stringify(v), { headers: { 'cache-control': 'max-age=' + RECHECK } })));
  return say(v);
}

const cookieOf = req => { const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)__Host-sas_pass=([^;]+)/); return m ? m[1] : ''; };
const setCookie = (v, age) => COOKIE + '=' + v + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + age;

async function pass(req, env, ctx, url) {
  const o = req.headers.get('origin');
  if (o && o !== url.origin) return json({ error: 'origin' }, 403);
  if (req.method === 'DELETE') return json({ ok: true }, 200, { 'set-cookie': setCookie('', 0) });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const token = (await req.json().catch(() => ({}))).token;
  const who = typeof token === 'string' ? await verify(token, env) : null;
  if (!who) return json({ error: 'signin' }, 401);
  const ok = await allowed(who, token, env, ctx, true);
  if (ok === null) return json({ error: 'busy' }, 503);
  if (!ok) return json({ error: 'noaccess' }, 403, { 'set-cookie': setCookie('', 0) });
  return json({ ok: true }, 200, { 'set-cookie': setCookie(token, who.exp - now()) });
}

function finish(r, cc) {
  const out = new Response(r.body, r);
  out.headers.set('cache-control', cc);
  out.headers.set('x-robots-tag', 'noindex');
  out.headers.delete('access-control-allow-origin'); // other sites may not read these files
  return out;
}

async function parcel(req, env, ctx, url, staff) {
  const key = decodeURIComponent(url.pathname.slice('/parcels/'.length));
  if (!/^[a-z][\w./-]*\.json$/.test(key) || key.includes('..')) return json({ error: 'missing' }, 404);   // the same storage holds _staff/, which only sales() below may hand out
  const ck = new Request('https://sas-pass.internal' + url.pathname), cache = caches.default;
  let r = await cache.match(ck);
  if (!r) {
    const o = await env.PARCELS.get(key);
    if (!o) return json({ error: 'missing' }, 404);
    r = new Response(o.body, { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=86400', etag: o.httpEtag } });
    ctx.waitUntil(cache.put(ck, r.clone()));
  }
  // clients do not get sale prices (Mike, 2026-12-30): Cumberland, Pender and Sampson rows carry them as columns 13 and 14
  if (PRICED.test(key) && !(await staff())) r = new Response(JSON.stringify((await r.json()).map(x => x.slice(0, 12))), { headers: { 'content-type': 'application/json' } });
  return finish(r, 'private, max-age=86400');
}

// recorded sales: private storage, admins and active brokers only. The caller has already checked the person.
async function sales(env, path) {
  const m = /^\/data\/sales\/([a-z_]+\.(?:bin|json))$/.exec(path), o = m && await env.PARCELS.get('_staff/sales/' + m[1].replace('.json', '.txt'));
  if (!o) return json({ error: 'missing' }, 404);
  return finish(new Response(o.body, { headers: { 'content-type': m[1].endsWith('.json') ? 'application/json' : 'application/octet-stream', etag: o.httpEtag } }), 'private, max-age=3600');
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), p = url.pathname;
    if (p === '/__pass') return pass(req, env, ctx, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return json({ error: 'method' }, 405);
    if (PUBLIC.has(p) || OPEN.test(p)) return finish(await env.ASSETS.fetch(req), 'public, max-age=600');

    const token = cookieOf(req), who = await verify(token, env);
    const ok = who ? await allowed(who, token, env, ctx, false) : false;
    if (!ok) {
      const last = p.slice(p.lastIndexOf('/') + 1), page = !last.includes('.') || /\.html$/.test(last);
      if (!page) return json({ error: who ? 'noaccess' : 'signin' }, who ? 403 : 401);
      return finish(await env.ASSETS.fetch(new Request(new URL('/__signin', url))), 'no-store');
    }
    let path = p; try { path = decodeURIComponent(p).replace(/\/+/g, '/'); } catch (e) { return json({ error: 'path' }, 400); }
    if (STAFF.test(path) && !(await allowed(who, token, env, ctx, false, true))) {
      return /^\/parcel-finder\/?(index(\.html)?)?$/i.test(path) ? Response.redirect(url.origin + '/', 302) : json({ error: 'noaccess' }, 403);
    }
    if (path.startsWith('/data/sales/')) return sales(env, path);
    if (p.startsWith('/parcels/')) return parcel(req, env, ctx, url, () => allowed(who, token, env, ctx, false, true));
    const r = await env.ASSETS.fetch(req);
    if (/text\/html/.test(r.headers.get('content-type') || '')) {
      return new HTMLRewriter().on('head', { element(e) { e.prepend('<script src="/__pass.js"></script>', { html: true }); } }).transform(finish(r, 'no-store'));
    }
    return finish(r, 'private, max-age=600');
  }
};
