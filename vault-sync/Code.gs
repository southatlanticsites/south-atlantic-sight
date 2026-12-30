/**
 * South Atlantic Sight: nightly copy of the SAS Vault to the map.
 * Runs in Mike's Google account (script.google.com). Reads the vault, never writes to it.
 *
 * Copies, all from "05 - Market Intel": Sales Comps, Distress Signals, Development Plans + Zoning Cases (development
 * cases), and the "TBJ Intel" section of each Submarkets note (property news).
 * A note keeps its place on the map until its address changes. New or moved notes are matched to a parcel, and only
 * clean matches become pins; the rest are listed in `waiting` with the reason.
 *
 * First time: run setup() and give the fingerprint it logs to vault_sync_register(). Then run startNightly().
 */
var DB = 'https://xrkxznkkwybcosjpqrjv.supabase.co', DB_KEY = 'sb_publishable_gD1kc_amhzvYtL2CwRBi_Q_xS4LtdXA'; // public by design
var PARCELS = 'https://southatlanticsites.github.io/south-atlantic-sight-parcels/';
var STATE = 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query';
var FOLDERS = [['comps', 'Sales Comps'], ['distress', 'Distress Signals'], ['cases', 'Development Plans'], ['cases', 'Zoning Cases']], NEWS = 'Submarkets';
var MINUTES = 4.5;   // Google stops a run at 6 minutes; anything left waits for the next night

// ------------------------------------------------------------------ set-up
function setup() {
  var p = PropertiesService.getScriptProperties();
  var root = findRoot();
  p.setProperty('ROOT', root.getId());
  if (!p.getProperty('TOKEN')) p.setProperty('TOKEN', Utilities.getUuid() + Utilities.getUuid());
  var h = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, p.getProperty('TOKEN'), Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
  console.log('Vault found. Fingerprint: ' + h);
}
function startNightly() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'nightly') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('nightly').timeBased().everyDays(1).atHour(2).inTimezone('America/New_York').create();
  console.log('Set for about 2 am every night.');
}
function findRoot() {
  var it = DriveApp.getFoldersByName('SAS Vault REAL'), ok = [];
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed() && f.getFoldersByName('05 - Market Intel').hasNext()) ok.push(f); }
  if (ok.length !== 1) throw new Error('Expected one vault folder, found ' + ok.length);
  return ok[0];
}

// ------------------------------------------------------------------ the nightly run
function nightly() { run(false); }
function dryRun() { run(true); }     // does everything except save
function run(dry) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  var stop = Date.now() + MINUTES * 60000;
  var cur = db({});
  var news = readNews(cur.news || []);
  var out = build(listNotes(), cur, function () { return Date.now() < stop; });
  out.body.news = news;
  console.log('News: ' + news.map(function (t) { return t.town + (t.at ? '' : ' (no place)') + ' ' + t.items.length; }).join(', '));
  console.log(JSON.stringify(out.counts));
  console.log(JSON.stringify(changes(cur.rows || [], out.body.rows)));
  if (dry) return;
  console.log(JSON.stringify(db({ p_body: out.body })));
}
// what differs from the last copy: pins added, moved or dropped
function changes(before, after) {
  var old = {}, now = {}, o = { added: [], moved: [], dropped: [] };
  before.forEach(function (r) { old[r.note] = r; });
  after.forEach(function (r) {
    now[r.note] = 1;
    if (!old[r.note]) o.added.push([r.name, r.city, r.pins, r.check]);
    else if (JSON.stringify(old[r.note].pins) !== JSON.stringify(r.pins)) o.moved.push([old[r.note].name, r.name, old[r.note].pins, r.pins]);
  });
  before.forEach(function (r) { if (!now[r.note]) o.dropped.push([r.name, r.city]); });
  return o;
}
function db(args) {
  args.p_token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  var r = UrlFetchApp.fetch(DB + '/rest/v1/rpc/vault_sync', { method: 'post', contentType: 'application/json', headers: { apikey: DB_KEY }, payload: JSON.stringify(args), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('Map database: ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}
function listNotes() {
  var notes = [];
  FOLDERS.forEach(function (f) { walk(folder(f[1]), f[0], notes); });
  return notes;
}
function folder(name) {
  var f = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('ROOT'));
  ['05 - Market Intel', name].forEach(function (n) { var it = f.getFoldersByName(n); if (!it.hasNext()) throw new Error('Vault folder missing: ' + n); f = it.next(); });
  return f;
}

// ------------------------------------------------------------------ property news: one note per town, newest first
function readNews(old) {
  var was = {}, notes = [], out = [];
  old.forEach(function (t) { was[t.note] = t; });
  walk(folder(NEWS), 'news', notes);
  notes.forEach(function (n) {
    var w = was[n.id];
    var town = n.title.replace(/\.md$/i, ''), q = AREA[town] || town;
    if (w && w.mod === n.mod && w.q === q) { out.push(w); return; }
    var text = n.text(), items = newsItems(text);
    if (items.length) out.push({ note: n.id, mod: n.mod, town: town, q: q, at: (w && w.q === q && w.at) || townAt(town, text), items: items });
  });
  return out;
}
function newsItems(text) {
  var on = false, items = [], cur = null;
  text.replace(/\r/g, '').split('\n').forEach(function (l) {
    if (/^##? /.test(l)) { on = /^## TBJ Intel/i.test(l); cur = null; return; }
    if (!on) return;
    var h = /^### (.*)$/.exec(l);
    if (h) {
      var m = /^(\d{4}-\d\d-\d\d)\s*[\u2014\u2013-]+\s*(.+)$/.exec(plain(h[1])); cur = null;
      if (m) items.push(cur = { d: m[1], t: m[2].slice(0, 200), x: '' });
      return;
    }
    if (!cur) return;
    var u = /\]\((https?:\/\/[^)\s]+)\)/.exec(l), c = /^\*\*([^*:]{3,30})\*\*\s*(?:\u00b7|$)/.exec(l);
    if (c && !cur.c) { cur.c = c[1]; if (u) cur.u = u[1]; return; }
    if (u && !cur.u) cur.u = u[1];
    cur.x += ' ' + plain(l);
  });
  items.forEach(function (i) { i.x = i.x.replace(/\s+/g, ' ').trim(); if (i.x.length > 700) i.x = i.x.slice(0, 698).replace(/\s\S*$/, '') + '\u2026'; });
  return items;
}
function plain(s) { return s.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`]/g, '').replace(/^\s*[-#>]+\s*/, '').trim(); }
// parts of Raleigh and other areas Google has no single point for: a well-known spot in each
var AREA = { 'North Hills - Midtown Raleigh': 'North Hills, Raleigh', 'Smithfield - Selma': 'Selma', 'Northeast Raleigh': 'Triangle Town Blvd, Raleigh', 'Rocky Mount - I-95': 'Rocky Mount', 'West Raleigh': 'Crabtree Valley Mall, Raleigh', 'RTP': 'Research Triangle Park' };
function townAt(town, text) {
  if (/unspecified/i.test(town)) return null;
  var q = AREA[town] || town, co = /^county:\s*"?([A-Za-z ]+)"?\s*$/m.exec(text);
  var g = geocode(q + ', NC') || (co && geocode(co[1].trim() + ' County, NC'));
  return g ? [Math.round(g.lat * 1e5) / 1e5, Math.round(g.lng * 1e5) / 1e5] : null;
}
function walk(folder, layer, notes) {
  var it = folder.getFiles();
  while (it.hasNext()) (function (f) {
    var t = f.getName();
    if (!/\.md$/i.test(t) || t.charAt(0) === '_') return;
    notes.push({ id: f.getId(), title: t, layer: layer, mod: f.getLastUpdated().getTime(), text: function () { return f.getBlob().getDataAsString('UTF-8'); } });
  })(it.next());
  var sub = folder.getFolders();
  while (sub.hasNext()) walk(sub.next(), layer, notes);
}

// ------------------------------------------------------------------ old copy + vault notes -> new copy
function build(notes, cur, hasTime) {
  var oldRow = {}, oldWait = {}, rows = [], waiting = [], c = { notes: notes.length, kept: 0, updated: 0, added: 0, waiting: 0, notSales: 0, later: 0 };
  (cur.rows || []).forEach(function (r) { oldRow[r.note] = r; });
  (cur.waiting || []).forEach(function (w) { oldWait[w.note] = w; });
  var weekly = new Date().getDay() === 1;    // Mondays: see whether the county now shows the buyer
  notes.forEach(function (n) {
    var was = oldRow[n.id], w = oldWait[n.id];
    if (was && was.mod === n.mod) {
      if (weekly && was.check === 's' && hasTime()) recheck(was);
      rows.push(was); c.kept++; return;
    }
    if (w && w.mod === n.mod && !w.retry) { waiting.push(w); c[w.skip ? 'notSales' : 'waiting']++; return; }
    if (!hasTime()) {                         // out of time: leave this note as it was and take it next night
      c.later++;
      if (was) rows.push(was); else waiting.push({ note: n.id, name: n.title.replace(/\.md$/, ''), layer: n.layer, mod: n.mod, retry: true, why: 'Not looked at yet' });
      return;
    }
    var x = parseNote(n.text(), n.layer);
    var hold = function (why, extra) {
      var o = { note: n.id, name: (n.layer === 'cases' ? '' : x.name) || n.title.replace(/\.md$/, ''), city: x.city, layer: n.layer, mod: n.mod, sig: x.sig, why: why };
      Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
      waiting.push(o); c[o.skip ? 'notSales' : 'waiting']++;
    };
    if (x.layer === 'cases' && !x.title) x.title = n.title.replace(/\.md$/i, '').replace(/^[A-Z0-9][A-Z0-9-]* - /, '');
    if (x.skip) return hold(x.skip, { skip: true });
    // same address: keep the place, refresh the details
    if (was && (was.sig ? was.sig === x.sig : was.name === x.name)) { rows.push(rowFor(n, x, was, null)); c.updated++; return; }
    var m;
    try { m = locate(x); } catch (e) { m = { why: 'Lookup failed, will try again', retry: true }; }
    if (m.why) {
      if (was && m.retry) { rows.push(was); c.later++; return; }
      return hold(m.why, m.retry ? { retry: true } : {});
    }
    rows.push(rowFor(n, x, null, m)); c[was ? 'updated' : 'added']++;
  });
  c.pins = rows.length;
  return { counts: c, body: { v: 2, asOf: new Date().toISOString(), rows: rows, waiting: waiting } };
}
function rowFor(n, x, was, m) {
  var o = { note: n.id, layer: n.layer, kind: x.kind, name: x.name, city: x.city, mod: n.mod, sig: x.sig,
    pins: was ? was.pins : m.pins, rings: was ? was.rings : m.rings };
  ['resolved', 'date', 'price', 'trans', 'type', 'ac', 'sf', 'buyer', 'seller', 'lease', 'warn', 'owner', 'due', 'years', 'asOf', 'no', 'title', 'stage', 'status', 'use', 'zoning', 'to', 'units', 'applicant', 'filed', 'hearing', 'decided', 'src'].forEach(function (k) { if (x[k]) o[k] = x[k]; });
  var src = was || m;
  if (src.by) o.by = src.by;
  if (src.condo) o.condo = true;
  if (was) { if (was.countySale) o.countySale = was.countySale; if (was.check) o.check = was.check; }
  else { if (m.sale) o.countySale = m.sale; if (m.party) o.check = m.party; }
  return o;
}
function recheck(r) {
  try {
    var ps = r.pins.map(function (p) { return hostedAt(p[0], p[1]); }).filter(Boolean);
    if (ps.length && same(r.buyer, owners(ps))) { r.check = 'b'; var s = lastSale(ps); if (s) r.countySale = s; }
  } catch (e) { /* next week */ }
}

// ------------------------------------------------------------------ reading a note
function parseNote(text, layer) {
  text = text.replace(/\r/g, '');
  var m = /^\s*---\n([\s\S]*?)\n---/.exec(text), d = {}, body = m ? text.slice(m[0].length) : text;
  (m ? m[1] : '').split('\n').forEach(function (l) {
    var k = /^([a-z_0-9]+):\s*(.*?)\s*$/.exec(l); if (!k) return;
    var v = k[2], q = /^"((?:[^"\\]|\\.)*)"/.exec(v) || /^'((?:[^']|'')*)'/.exec(v);
    d[k[1]] = (q ? q[1].replace(/\\"/g, '"') : v.replace(/(^|\s+)#.*$/, '')).trim();
    if (d[k[1]] === 'null') d[k[1]] = '';
  });
  var num = function (s) { var t = /^[\d.]+/.exec(String(s || '').replace(/[$,~±]/g, '')); return t ? +t[0] : 0; };
  var vague = function (s) { return !s || /^\[?(VERIFY|TBD)/i.test(s); };
  var x = { name: vague(d.address) ? '' : d.address, city: vague(d.city) ? '' : d.city.replace(/,? ?NC\b.*/, '').trim(), county: d.county || '', pin: d.parcel_id || '', layer: layer };
  if (/,\s*(SC|VA|TN|GA)\b/.test(d.city || '')) x.skip = 'Outside North Carolina';
  if (/^(index|reference|run-note|source-registry)$/.test(d.type || '')) x.skip = 'Not a property note';
  if (d.status === 'superseded' || d.superseded_by) x.skip = 'Superseded by another note';
  if (/^(true|yes)$/i.test(d.confidential || '')) x.skip = 'Marked confidential';
  // parcel IDs written in the text, as the TBJ comps do: 1744.01-28-7020
  x.pins = [];
  if (layer === 'cases') return caseFields(x, d, num);
  if (/^\d{7}$/.test(x.pin) && /chatham/i.test(x.county)) x.pins.push(x.pin);
  ((d.parcel_id || '') + ' ' + (layer === 'comps' ? body : '')).replace(/\b(\d{4})(?:\.\d\d)?-(\d\d)-(\d{4})\b(?!\.\d)/g, function (z, a, b, c) { if (x.pins.indexOf(a + b + c) < 0) x.pins.push(a + b + c); });
  (x.name.match(/\b\d{6}-\d\d-\d{4}\b/g) || []).forEach(function (p) { x.pins = [p]; });
  if (layer === 'distress') {
    x.kind = { 'tax-delinquent': 'tax', 'tax-foreclosure': 'foreclosure', 'warn-notice': 'warn' }[d.signal];
    if (!x.kind) x.skip = x.skip || 'Unknown signal: ' + (d.signal || 'none');
    x.resolved = d.status === 'resolved'; x.owner = d.owner; x.due = num(d.total_due); x.years = d.tax_years; x.ac = num(d.acres); x.type = d.property_class; x.asOf = d.as_of;
    if (!x.name && x.pin) x.name = 'Parcel ' + x.pin;
  } else {
    x.price = num(d.price); x.buyer = vague(d.buyer) ? '' : d.buyer.slice(0, 90); x.seller = vague(d.seller) ? '' : d.seller.slice(0, 90);
    x.kind = x.buyer && x.price ? 'closed' : 'asking';
    x.date = d.date; x.trans = d.transaction; if (x.trans && x.trans.length > 40) x.trans = x.trans.slice(0, 38) + '…';
    x.type = (d.property_type || '').replace(/[\[\]"]/g, ''); x.ac = num(d.ac); x.sf = num(d.sf); x.lease = (d.lease_rate || '').slice(0, 60);
    if (/allowance|budget|construction cost/i.test(d.transaction || '')) x.skip = x.skip || 'Not a sale or an asking price';
    var warn = /DO NOT use[^.\n]*\.?/.exec(body.replace(/\*/g, ''));
    if (warn) x.warn = 'The note says: ' + warn[0].slice(0, 140);
  }
  x.sig = [x.name, x.city, x.pin].join('|').toUpperCase();
  return x;
}
function caseFields(x, d, num) {
  var where = String(d.major_street || d.location || '').split(';')[0].trim(), j = d.jurisdiction || '';
  x.no = d.plan_number || d.case || '';
  if (/\bPINs?\b/.test(d.location || d.major_street || '')) x.pins = (d.location || d.major_street).match(/\b\d{10}\b/g) || [];
  x.name = where; x.place = where;
  x.title = d.plan_name || '';
  if (/county/i.test(j)) x.county = x.county || j.replace(/\s*\(.*$/, '').replace(/ county/i, ''); else x.city = j.replace(/^(City|Town) of /i, '');
  x.county = x.county.split('/')[0];
  x.stage = d.stage || ''; x.status = d.status || d.decision || '';
  x.kind = /denied|withdrawn|expired/.test(x.stage) || /denied|withdrawn|void|expired/i.test(x.status) ? 'denied' : x.stage === 'under-construction' ? 'building' : /approved|permitted|complete/.test(x.stage) ? 'approved' : 'review';
  x.type = d.plan_type || (d.type === 'zoning-case' || d.requested_zoning ? 'Zoning case' : ''); x.use = d.use_class; x.ac = num(d.acreage) || num(d.acres); x.zoning = d.zoning || d.prev_zoning; x.to = d.requested_zoning;
  x.units = num(d.proposed_units); x.sf = num(d.proposed_sf); x.applicant = (d.applicant || d.developer || '').slice(0, 90); x.filed = d.submitted; x.hearing = d.hearing_date; x.decided = d.decided_date;
  x.asOf = d.as_of; x.src = /^https?:\/\//.test(d.source_url || '') ? d.source_url : '';
  x.sig = [x.no, x.name, x.city, x.county].join('|').toUpperCase();
  return x;
}
// The city or county's own record of the case, when the note links to one record in a map service. The answer has to
// name this case or its street number, because some links use a row number that the city can reassign.
function caseRecord(x) {
  var m = /^(https:\/\/[^?]+\/(?:FeatureServer|MapServer)\/\d+)\/query\?(?:.*&)?where=([^&]+)/i.exec(x.src || '');
  if (!m || /^1(%3D|=)1$/i.test(m[2])) return null;
  var w = m[2]; try { w = decodeURIComponent(w); } catch (e) { /* use it as written */ }
  var r = UrlFetchApp.fetch(m[1] + '/query?where=' + encodeURIComponent(w) + '&outFields=*&returnGeometry=true&outSR=4326&geometryPrecision=6&f=json', { muteHttpExceptions: true });
  var d = null; try { d = r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : null; } catch (e) { d = null; }
  if (!d || d.error) throw new Error('case record');
  var sq = function (s) { return String(s).toUpperCase().replace(/[^A-Z0-9]/g, ''); }, no = sq(x.no), num = (addresses(x.name)[0] || [])[0];
  var fs = (d.features || []).filter(function (f) {
    if (!f.geometry) return false;
    var vals = Object.keys(f.attributes).map(function (k) { return f.attributes[k]; });
    return vals.some(function (v) { return no.length > 5 && sq(v).indexOf(no) >= 0; }) || (num && vals.some(function (v) { return new RegExp('\\b' + num + '\\b').test(String(v)) && fits([num, addresses(x.name)[0][1]], String(v).split(',')[0]); }));
  });
  if (!fs.length || fs.length > 6) return null;
  var rings = [], pins = [];
  fs.forEach(function (f) {
    var g = f.geometry;
    if (g.rings) { var rs = g.rings.map(function (p) { return p.map(function (q) { return [q[1], q[0]]; }); }); rings = rings.concat(rs); if (!pins.length) pins.push(within(biggest(rs))); }
    else if (g.x && !pins.length) { pins.push([Math.round(g.y * 1e6) / 1e6, Math.round(g.x * 1e6) / 1e6]); var h = hostedAt(g.y, g.x); if (h) rings.push(h.ring); }
  });
  if (!pins.length || pins[0][0] < 33.7 || pins[0][0] > 36.7 || pins[0][1] < -84.5 || pins[0][1] > -75.3) return null;
  return { pins: pins, rings: rings.map(enc), by: 'record' };
}

// ------------------------------------------------------------------ note -> parcel
function locate(x) {
  if (x.layer === 'cases') { var rec = caseRecord(x); if (rec) return rec; }
  var got = [], missing = [], how = 'address';
  var add = function (p) { if (p && !got.some(function (g) { return g.id === p.id && g.county === p.county; })) got.push(p); return !!p; };
  var parts = addresses(x.name);
  if (!parts.length && !x.pins.length && !(x.owner && x.ac)) return { why: x.layer === 'cases' ? 'No street number, and no location in the city record' : x.name ? 'No street number or parcel ID' : 'No address' };
  var geo = parts.map(function (a) { return geocode(a[0] + ' ' + a[1] + ', ' + (x.city || x.county) + ', NC'); });
  var county = x.county.replace(/ county/i, '') || (geo.filter(Boolean)[0] || {}).county || '';
  if (!county && x.pins.length && x.city) county = (geocode(x.city + ', NC') || {}).county || '';

  if (x.pins.length && county) {
    x.pins.forEach(function (id) { add(stateBy("nparno='" + fips(county) + '_' + id + "'")); });
    if (got.length) how = 'id';
  }
  if (!got.length || (parts.length > got.length && how !== 'id')) parts.forEach(function (a, i) {
    var g = geo[i], p = g && hostedAt(g.lat, g.lng);
    if (!p && g) p = stateBy(null, g);
    // the map point must land on a parcel with that street number; if not, ask for the address by name
    if (p && !fits(a, p.addr)) { var q = byAddress(a, county, g); if (q) p = q; else p.loose = !!p.addr || !/^(Orange|Franklin|Hoke)$/.test(p.county); }   // those three publish no street addresses
    if (!p) p = byAddress(a, county, g);
    if (!add(p)) missing.push(a[0] + ' ' + a[1]);
  });
  if (x.owner && x.ac && county && (!got.length || got.some(function (g) { return g.loose; }))) {
    var o = byOwner(x.owner, x.ac, county);
    if (o) { got = [o]; how = 'owner'; missing = []; }
  }
  if (!got.length) return { why: parts.length ? 'Address not found in the parcel records' : 'Parcel ID not found' };

  var own = owners(got), ac = got.reduce(function (t, g) { return t + (g.ac || 0); }, 0);
  var party = same(x.buyer, own) ? 'b' : same(x.seller, own) ? 's' : '', mine = x.owner && same(x.owner, own);
  var acOk = x.ac && ac && Math.abs(x.ac - ac) <= Math.max(0.06, x.ac * 0.035), condo = /CONDO/i.test(own);
  if (got.some(function (g) { return g.loose; }) && !party && !mine && !acOk) return { why: 'The map point lands on a parcel with a different address' };
  // a case can cover many lots: its own street number is enough, and the ones found are shown
  if (x.layer === 'cases') got = got.filter(function (g) { return !g.loose || acOk; });
  else if (missing.length && !party && !mine && how !== 'id') return { why: 'Not found: ' + missing.join(', ') };
  if (x.layer === 'cases') { /* no party or acreage test */ } else if (x.layer === 'comps') {
    if (x.ac && ac && !acOk) return { why: 'The note says ' + x.ac + ' acres; the parcel is ' + Math.round(ac * 100) / 100 };
    if (x.buyer && x.price && !party && !condo) return { why: 'County owner is neither the buyer nor the seller' };
  } else if (x.owner && !mine && how !== 'id') return { why: 'County owner does not match the note' };
  got.sort(function (a, b) { return size(b.ring) - size(a.ring); });
  var pins = [];
  got.forEach(function (g) { var q = within(g.ring); if (!pins.some(function (z) { return Math.sqrt(Math.pow((z[0] - q[0]) * 69, 2) + Math.pow((z[1] - q[1]) * 56, 2)) < 0.15; })) pins.push(q); });
  return { pins: pins, rings: got.map(function (g) { return enc(g.ring); }), party: x.layer === 'comps' ? party : '', sale: x.layer === 'comps' ? lastSale(got) : '', condo: x.layer === 'comps' && condo };
}
function owners(ps) { return ps.map(function (p) { return p.owner || ''; }).join(' / '); }
function lastSale(ps) { return ps.map(function (p) { return p.sale || ''; }).sort().pop() || ''; }

// "1701/1801 N Salem St" -> [[1701, N Salem St], [1801, N Salem St]]
function addresses(s) {
  if (!s) return [];
  var out = [];
  s = s.replace(/\bet al\.?.*$/i, '').replace(/\s*#\s*[\w-]+/g, '');
  var paren = /\(([^)]*)\)/.exec(s);
  if (!/^\s*[1-9]/.test(s) && paren && /\b[1-9]\d* [A-Z]/.test(paren[1])) s = paren[1]; else s = s.replace(/\([^)]*\)/g, ' ');
  if (!/^\s*\d/.test(s)) { var t = /(?:^|, )([1-9]\d{1,5} [A-Z].*)$/.exec(s); if (!t) return []; s = t[1]; }
  s.split(/\s+(?:\/|&|and)\s+(?=\d+(?:\/\d+)*\s+[A-Z])|,\s*(?=\d+ [A-Z])/).forEach(function (part) {
    var m = /^\s*((?:\d+\s*(?:\/|&|,|and)\s*)*\d+)(?:-\d+)?\s+([A-Z0-9].*)$/i.exec(part);
    if (!m) return;
    var street = m[2].split(',')[0].replace(/\s+(Suite|Ste|Unit|Bldg)\b.*$/i, '').trim();
    m[1].match(/\d+/g).forEach(function (n) { if (+n) out.push([n, street]); });
  });
  // a number left without a street takes the next one's: "708 & 709 Freedom Dr"
  for (var i = out.length - 2; i >= 0; i--) if (/^\W*$/.test(out[i][1])) out[i][1] = out[i + 1][1];
  return out;
}
var SUF = { STREET: 'ST', ROAD: 'RD', DRIVE: 'DR', AVENUE: 'AVE', AV: 'AVE', BOULEVARD: 'BLVD', BV: 'BLVD', LANE: 'LN', PARKWAY: 'PKWY', PKY: 'PKWY', PY: 'PKWY', COURT: 'CT', CIRCLE: 'CIR', PLACE: 'PL', TERRACE: 'TER', TRAIL: 'TRL', TL: 'TRL', TR: 'TRL', HIGHWAY: 'HWY', HW: 'HWY', WY: 'WAY', CR: 'CIR', NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', FIFTH: '5TH', FOURTH: '4TH', THIRD: '3RD', SECOND: '2ND', FIRST: '1ST' };
var DROP = /^(N|S|E|W|NE|NW|SE|SW|ST|RD|DR|AVE|BLVD|LN|PKWY|CT|CIR|PL|TER|TRL|WAY|LOOP|RUN|PIKE|HWY|BUS|BUSINESS|NC|US|INDUSTRIAL)$/;
function words(s) { return String(s || '').replace(/&amp;/g, '&').toUpperCase().replace(/[.,']/g, '').replace(/[^A-Z0-9]+/g, ' ').trim().split(' ').map(function (t) { return SUF[t] || t; }); }
function core(s) { return words(s).filter(function (t) { return t && !DROP.test(t); }).join(' '); }
function fits(a, addr) {
  var w = words(addr); if (!w.length || w[0] !== a[0]) return false;
  var c = core(a[1]), d = core(w.slice(1).join(' ')); return !!c && (d === c || (' ' + d + ' ').indexOf(' ' + c + ' ') >= 0);
}
var STOP = {}; 'LLC INC THE AND PROPERTIES PROPERTY PARTNERS HOLDINGS REAL ESTATE OWNER CAPITAL PER TBJ GROUP LLLP COMPANY INVESTMENTS DEVELOPMENT DEVELOPERS CORPORATION RECORDED LIFE TRUST TRUSTEE ROAD FAMILY FOR HEIRS NORTH SOUTH EAST WEST CAROLINA RALEIGH DURHAM KNIGHTDALE WENDELL GARNER CARY APEX WAKE ZEBULON MORRISVILLE CLAYTON GREENSBORO FAYETTEVILLE WILMINGTON'.split(' ').forEach(function (w) { STOP[w] = 1; });
function names(s) { return (String(s || '').toUpperCase().match(/[A-Z0-9]{3,}/g) || []).filter(function (w) { return !STOP[w]; }); }
function same(a, b) {
  if (!a || !b) return false;
  var B = names(b), sq = function (s) { return String(s).toUpperCase().replace(/[^A-Z0-9]/g, ''); };
  return names(a).some(function (w) { return B.indexOf(w) >= 0; }) || (sq(a).length > 5 && sq(b).indexOf(sq(a).slice(0, 9)) >= 0);
}

// ------------------------------------------------------------------ parcel sources
var INDEX = null, FILES = {};
function getJson(u) {
  if (!(u in FILES)) { var r = UrlFetchApp.fetch(u, { muteHttpExceptions: true }); FILES[u] = r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : null; }
  return FILES[u];
}
function hostedAt(lat, lng) {           // the map's own parcel files (23 counties, refreshed weekly or quarterly)
  INDEX = INDEX || getJson(PARCELS + 'index.json') || [];
  var cell = Math.floor(lng * 100) + '_' + Math.floor(lat * 100);
  for (var i = 0; i < INDEX.length; i++) {
    var c = INDEX[i], b = c.bounds;
    if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) continue;
    var g = getJson(PARCELS + c.dir + '/g/' + cell + '.json') || [];
    for (var j = 0; j < g.length; j++) {
      var rs = [].concat(g[j][0]).map(dec), hit = rs.filter(function (p) { return inside(p, lat, lng); }).length;
      if (hit % 2) return hostedRow(c, g[j][1], g[j][2], rs);
    }
  }
  return null;
}
function hostedRow(c, cell, i, rs) {
  var r = (getJson(PARCELS + c.dir + '/a/' + cell + '.json') || [])[i] || [];
  var s = String(r[9] || ''), m = /^(\d\d?)\/(\d{4})$/.exec(s); if (m) s = m[2] + '-' + ('0' + m[1]).slice(-2);
  return { county: c.county, id: String(r[0]), owner: String(r[1] || '').replace(/&amp;/g, '&'), addr: r[2], ac: r[5], sale: s, ring: biggest(rs) };
}
function stateBy(where, pt) {            // NC OneMap, all 100 counties; slow, and counties send it updates a few times a year
  var q = { f: 'json', outSR: 4326, geometryPrecision: 5, returnGeometry: true, outFields: 'parno,ownname,siteadd,gisacres,recareano,saledate,cntyname', resultRecordCount: 5 };
  if (pt) { q.geometry = pt.lng + ',' + pt.lat; q.geometryType = 'esriGeometryPoint'; q.inSR = 4326; q.spatialRel = 'esriSpatialRelIntersects'; } else q.where = where;
  var r = UrlFetchApp.fetch(STATE + '?' + Object.keys(q).map(function (k) { return k + '=' + encodeURIComponent(q[k]); }).join('&'), { muteHttpExceptions: true });
  var d = r.getResponseCode() === 200 ? JSON.parse(r.getContentText()) : { error: 1 };
  if (d.error) throw new Error('state parcel service');
  var list = (d.features || []).filter(function (f) { return f.geometry && f.geometry.rings; }).map(function (f) {
    var a = f.attributes, rs = f.geometry.rings.map(function (p) { return p.map(function (q) { return [q[1], q[0]]; }); });
    var o = { county: a.cntyname, id: String(a.parno), owner: a.ownname || '', addr: (a.siteadd || '').trim(), ac: a.gisacres || a.recareano, sale: a.saledate ? new Date(a.saledate).toISOString().slice(0, 7) : '', ring: biggest(rs) };
    var c = within(o.ring), h = hostedAt(c[0], c[1]);     // our copy is fresher where we have one
    return h && h.id.replace(/\W/g, '') === o.id.replace(/\W/g, '') ? h : o;
  });
  LAST = list;                           // several answers: the caller chooses
  return pt || list.length === 1 ? list[0] || null : null;
}
var LAST = [];
function byAddress(a, county, g) {
  var c = core(a[1]).split(' ')[0]; if (!c || !county) return null;
  LAST = [];
  var one = stateBy("cntyname='" + esc(county) + "' and siteadd like '" + a[0] + ' %' + esc(c) + "%'"), list = (one ? [one] : LAST).filter(function (p) { return fits(a, p.addr); });
  if (list.length > 1 && g) list = list.filter(function (p) { var q = within(p.ring); return Math.abs(q[0] - g.lat) + Math.abs(q[1] - g.lng) < 0.03; });
  return list.length === 1 ? list[0] : null;
}
function byOwner(owner, ac, county) {
  var o = owner.split(/[;&(]| and /)[0].trim(), w = o.replace(/[.,]/g, '').split(/\s+/);
  var biz = /\b(LLC|INC|CO|CORP|LP|LTD|TRUST|COMPANY)\b/i.test(o);
  var like = biz ? w.slice(0, 2).join(' ') : w[w.length - 1] + ', ' + w[0];
  LAST = [];
  var one = stateBy("cntyname='" + esc(county) + "' and ownname like '" + esc(like.toUpperCase()) + "%' and gisacres>" + ac * 0.98 + ' and gisacres<' + ac * 1.02);
  var list = one ? [one] : LAST;
  return list.length === 1 ? list[0] : null;
}
function esc(s) { return String(s).replace(/'/g, "''"); }
var NC = 'Alamance Alexander Alleghany Anson Ashe Avery Beaufort Bertie Bladen Brunswick Buncombe Burke Cabarrus Caldwell Camden Carteret Caswell Catawba Chatham Cherokee Chowan Clay Cleveland Columbus Craven Cumberland Currituck Dare Davidson Davie Duplin Durham Edgecombe Forsyth Franklin Gaston Gates Graham Granville Greene Guilford Halifax Harnett Haywood Henderson Hertford Hoke Hyde Iredell Jackson Johnston Jones Lee Lenoir Lincoln McDowell Macon Madison Martin Mecklenburg Mitchell Montgomery Moore Nash NewHanover Northampton Onslow Orange Pamlico Pasquotank Pender Perquimans Person Pitt Polk Randolph Richmond Robeson Rockingham Rowan Rutherford Sampson Scotland Stanly Stokes Surry Swain Transylvania Tyrrell Union Vance Wake Warren Washington Watauga Wayne Wilkes Wilson Yadkin Yancey'.split(' ');
function fips(county) { var i = NC.map(function (n) { return n.toUpperCase(); }).indexOf(county.replace(/\s/g, '').toUpperCase()); return '37' + ('00' + (i * 2 + 1)).slice(-3); }
function geocode(q) {
  var r = Maps.newGeocoder().setRegion('us').setBounds(33.8, -84.4, 36.6, -75.4).geocode(q);
  if (r.status === 'OVER_QUERY_LIMIT') throw new Error('geocoder limit');
  var g = (r.results || [])[0]; if (!g || g.partial_match) return null;
  var comp = function (t) { var c = g.address_components.filter(function (c) { return c.types.indexOf(t) >= 0; })[0]; return c ? c.long_name : ''; };
  if (comp('administrative_area_level_1') !== 'North Carolina') return null;
  return { lat: g.geometry.location.lat, lng: g.geometry.location.lng, county: comp('administrative_area_level_2').replace(/ County$/, '') };
}

// ------------------------------------------------------------------ shapes
function dec(s) {
  var pts = [], i = 0, la = 0, ln = 0;
  function next() { var sh = 0, v = 0, b; do { b = s.charCodeAt(i++) - 63; v |= (b & 31) << sh; sh += 5; } while (b >= 32); return v & 1 ? ~(v >> 1) : v >> 1; }
  while (i < s.length) { la += next(); ln += next(); pts.push([la / 1e5, ln / 1e5]); }
  return pts;
}
function enc(p) {
  var out = '', a = 0, b = 0;
  p.forEach(function (q) {
    var la = Math.round(q[0] * 1e5), ln = Math.round(q[1] * 1e5);
    [la - a, ln - b].forEach(function (v) { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); });
    a = la; b = ln;
  });
  return out;
}
function inside(p, lat, lng) {
  var r = false;
  for (var i = 0, j = p.length - 1; i < p.length; j = i++)
    if ((p[i][0] > lat) !== (p[j][0] > lat) && lng < (p[j][1] - p[i][1]) * (lat - p[i][0]) / (p[j][0] - p[i][0]) + p[i][1]) r = !r;
  return r;
}
function size(p) { return Math.abs(p.reduce(function (t, q, i) { var r = p[(i + 1) % p.length]; return t + (q[1] - p[0][1]) * (r[0] - p[0][0]) - (r[1] - p[0][1]) * (q[0] - p[0][0]); }, 0)); }
function biggest(rs) { return rs.slice().sort(function (a, b) { return size(b) - size(a); })[0]; }
function within(p) {                      // a point well inside the outline
  var ys = p.map(function (q) { return q[0]; }), a = Math.min.apply(null, ys), b = Math.max.apply(null, ys), best = null;
  [0.5, 0.4, 0.6, 0.3, 0.7].forEach(function (f) {
    var y = a + (b - a) * f + 1e-9, xs = [];
    p.forEach(function (q, i) { var r = p[(i + 1) % p.length]; if ((q[0] > y) !== (r[0] > y)) xs.push(q[1] + (y - q[0]) / (r[0] - q[0]) * (r[1] - q[1])); });
    xs.sort(function (m, n) { return m - n; });
    for (var i = 0; i + 1 < xs.length; i += 2) { var w = xs[i + 1] - xs[i]; if (!best || w > best.w * 1.15) best = { w: w, y: y, x: (xs[i] + xs[i + 1]) / 2 }; }
  });
  return [Math.round(best.y * 1e6) / 1e6, Math.round(best.x * 1e6) / 1e6];
}
