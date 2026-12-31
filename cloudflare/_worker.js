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

// Paid owner lookup (Tracerfy, about 10 cents when it finds someone, nothing for a miss). The firm's admin only (Mike, 2026-12-31).
// The key is the Pages secret TRACERFY_KEY and never reaches the browser. Every answer is saved, so the same parcel is not paid for twice.
// Reads and writes go through the person's own sign-in, so the database's rules still decide. Birth dates and ages are dropped, not saved.
const TRACE_A_DAY = 50;
async function trace(req, env, url, token, who) {
  if (req.headers.get('origin') !== url.origin) return json({ error: 'origin' }, 403);
  const db = (env.SB_URL || SB_URL) + '/rest/v1/', H = { apikey: SB_KEY, authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const get = async q => { const r = await fetch(db + q, { headers: H }); if (!r.ok) throw new Error('database ' + r.status); return r.json(); };
  try {
    const me = (await get('profiles?select=is_admin&id=eq.' + who.sub))[0];
    if (!me || !me.is_admin) return json({ error: 'noaccess' }, 403);
    const b = await req.json().catch(() => ({})), clean = (v, n) => String(v == null ? '' : v).replace(/[\x00-\x1f]/g, ' ').trim().slice(0, n);
    const day = new Date(Date.now() - 864e5).toISOString();
    const used = (await get('team_files?select=key&key=like.sas/trace/*&updated_at=gte.' + day)).length, ready = !!env.TRACERFY_KEY;
    if (b.status) return json({ ready, left: Math.max(0, TRACE_A_DAY - used) }, 200);
    // emails and phones a company prints on its own website: the front page and its contact page, read once when asked, nothing saved
    if (b.site) {
      let u; try { u = new URL(String(b.site).slice(0, 300)); } catch (e) { return json({ emails: [], phones: [] }, 200); }
      if (!/^https?:$/.test(u.protocol) || u.port || u.username || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(u.hostname) || /(^|\.)(local|internal|localhost)$/i.test(u.hostname)) return json({ emails: [], phones: [] }, 200);
      const page = async x => {
        const r = await fetch(x, { headers: { 'user-agent': 'SouthAtlanticSight/1.0 (+https://www.southatlanticsites.com)', accept: 'text/html' }, signal: AbortSignal.timeout(8000) });
        if (!r.ok || !/text\/html/.test(r.headers.get('content-type') || '')) return null;
        const rd = r.body.getReader(), dec = new TextDecoder(); let t = '';
        while (t.length < 600000) { const q = await rd.read(); if (q.done) break; t += dec.decode(q.value, { stream: true }); }
        rd.cancel().catch(() => {}); return { t, url: r.url || String(x) };
      };
      const one = await page(u.href).catch(() => null), pages = one ? [one] : [];
      if (one) {
        const base = new URL(one.url), link = [...one.t.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)].map(m => { try { return [new URL(m[1].replace(/&amp;/g, '&'), base), m[1] + ' ' + m[2]]; } catch (e) { return null; } })
          .find(x => x && x[0].hostname === base.hostname && /^https?:$/.test(x[0].protocol) && /contact/i.test(x[1]) && x[0].pathname !== base.pathname);
        if (link) { const two = await page(link[0].href).catch(() => null); if (two) pages.push(two); }
      }
      const txt = pages.map(x => x.t.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/&#64;|&commat;/gi, '@').replace(/%40/g, '@')).join(' '), uniq = l => [...new Set(l)];
      const emails = uniq((txt.match(/[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi) || []).map(x => x.toLowerCase())).filter(x => !/\.(png|jpe?g|gif|svg|webp|css|js)$|@(example|domain|email|sentry|wixpress|yourdomain|mysite)\b|sentry|noreply|no-reply/.test(x)).slice(0, 5);
      const phones = uniq([...txt.matchAll(/href=["']tel:([^"']+)["']/gi)].map(m => m[1].replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '')).filter(x => x.length === 10)).slice(0, 3);
      return json({ emails, phones, read: pages.length }, 200);
    }
    // Advanced trace (address only, 4 cents a hit, queued): a comparison test, at most 10 addresses a call. Nothing here is saved.
    if (b.adv || b.advq) {
      if (!ready) return json({ error: 'nokey' }, 503);
      const A = { authorization: 'Bearer ' + env.TRACERFY_KEY }, T = 'https://tracerfy.com/v1/api/', call = async (path, o) => { const r = await fetch(T + path, Object.assign({ headers: A, signal: AbortSignal.timeout(25000) }, o)); return { status: r.status, d: await r.json().catch(() => null) }; };
      if (b.advq) {
        const id = String(b.advq).replace(/\D/g, ''), q = await call('queues/'), list = Array.isArray(q.d) ? q.d : (q.d && q.d.results) || [], me2 = list.find(x => String(x.id) === id) || null, r = await call('queue/' + id);
        const rows = (Array.isArray(r.d) ? r.d : (r.d && r.d.results) || []).map(x => { const o = {}; Object.keys(x).forEach(k => { if (x[k] && !/age|dob|birth|relative/i.test(k)) o[k] = clean(x[k], 160); }); return o; });
        return json({ queue: me2 && { pending: me2.pending, credits: me2.credits_deducted, rows: me2.rows_uploaded }, status: r.status, rows }, 200);
      }
      const list = (Array.isArray(b.adv) ? b.adv : []).slice(0, 10).map(x => ({ address: clean(x.address, 120), city: clean(x.city, 60), state: 'NC', zip: clean(x.zip, 5) })).filter(x => x.address && x.city);
      if (!list.length) return json({ error: 'parcel' }, 400);
      const f = new FormData(); f.set('json_data', JSON.stringify(list)); f.set('trace_type', 'advanced'); ['address', 'city', 'state', 'zip'].forEach(k => f.set(k + '_column', k));
      const r = await call('trace/', { method: 'POST', body: f });
      return json({ status: r.status, id: r.d && r.d.queue_id, wait: r.d && r.d.estimated_wait_seconds, rows: r.d && r.d.rows_uploaded, per: r.d && r.d.credits_per_lead, msg: clean(r.d && (r.d.error || r.d.detail || r.d.message) || (r.status >= 400 ? JSON.stringify(r.d) : ''), 300) }, 200);
    }
    const pin = clean(b.pin, 40), county = clean(b.county, 30), slug = (county + '/' + pin).toLowerCase().replace(/[^a-z0-9/]+/g, '-');
    if (!pin || !/^[A-Za-z ]{3,}$/.test(county)) return json({ error: 'parcel' }, 400);
    const key = 'sas/trace/' + slug;
    if (!b.again) { const old = (await get('team_files?select=body&key=eq.' + encodeURIComponent(key)))[0]; if (old) return json(Object.assign({ saved: true }, old.body), 200); }
    if (b.peek) return json({ none: true }, 200);
    if (!ready) return json({ error: 'nokey' }, 503);
    if (used >= TRACE_A_DAY) return json({ error: 'cap' }, 429);
    const team = (await get('team_files?select=team_id&key=eq.sas/owner-contacts&limit=1'))[0];
    if (!team) return json({ error: 'setup' }, 500);
    const ask = async (path, body) => {
      const r = await fetch('https://tracerfy.com/v1/api/' + path, { method: 'POST', headers: { authorization: 'Bearer ' + env.TRACERFY_KEY, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
      const d = await r.json().catch(() => ({})), msg = String(d.error || d.detail || '');
      if (r.status === 401 || r.status === 403) throw new Error('trace:badkey');
      if (r.status === 402 || /insufficient/i.test(msg)) throw new Error('trace:credits');
      if (!r.ok || msg || typeof d.hit !== 'boolean') throw new Error('trace:down');
      return d;
    };
    const first = await ask('trace/parcel/lookup/', { parcel_id: pin, county, state: 'NC' });
    let d = first, by = 'parcel ID';
    const addr = clean(b.address, 120), city = clean(b.city, 60), zip = clean(b.zip, 5);
    if (!d.hit && addr && city && /^\d{5}$/.test(zip)) { d = await ask('trace/lookup/', { address: addr, city, state: 'NC', zip, find_owner: true }); by = 'address'; }
    const people = (d.hit && Array.isArray(d.persons) ? d.persons : []).slice(0, 6).map(p => ({
      name: clean(p.full_name || [p.first_name, p.last_name].filter(Boolean).join(' '), 80), owner: !!p.property_owner, dead: !!p.deceased, sues: !!p.litigator,
      phones: (p.phones || []).slice(0, 8).map(x => ({ n: clean(x.number, 20), t: clean(x.type, 20), dnc: x.dnc === true ? 1 : x.dnc === false ? 0 : null })).filter(x => x.n),
      emails: (p.emails || []).slice(0, 5).map(x => clean(x.email, 120)).filter(Boolean)
    }));
    const body = { v: 1, on: new Date().toISOString().slice(0, 10), by, owner: clean(b.owner, 160), hit: people.length > 0, credits: (+first.credits_deducted || 0) + (d === first ? 0 : +d.credits_deducted || 0), people };
    if (b.again && !body.hit) {       // a repeat that finds no one must not wipe out an earlier answer
      const old = (await get('team_files?select=body&key=eq.' + encodeURIComponent(key)))[0];
      if (old && old.body.hit) return json(Object.assign({ saved: true, same: true }, old.body), 200);
    }
    const w = await fetch(db + 'team_files?on_conflict=team_id,key', { method: 'POST', headers: Object.assign({ prefer: 'resolution=merge-duplicates,return=minimal' }, H), body: JSON.stringify({ team_id: team.team_id, key, body, updated_at: new Date().toISOString() }) });
    return json(Object.assign({ saved: w.ok }, body), 200);
  } catch (e) {
    const m = /^trace:(\w+)/.exec(e.message || '');
    return json({ error: m ? m[1] : 'busy' }, 502);
  }
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), p = url.pathname;
    if (p === '/__pass') return pass(req, env, ctx, url);
    if (p === '/__trace') {
      const t = cookieOf(req), w = req.method === 'POST' ? await verify(t, env) : null;
      return w ? trace(req, env, url, t, w) : json({ error: 'signin' }, 401);
    }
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
