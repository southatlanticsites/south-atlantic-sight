/**
 * South Atlantic Sight: morning copy of the "Market Listings - All Brokerages" Sheet to the map.
 * Lives in the same Apps Script project as Code.gs and uses its helpers (geocode set-up, parcel files, outlines).
 * Reads the Sheet, never writes to it. Saves through listings_sync() (listings-sync.sql), which can only touch one row.
 *
 * A listing keeps its place until its address changes. New ones are placed by street address, or at a named street
 * corner; anything vaguer is listed in `waiting` with the reason instead of getting a guessed pin.
 * First time: run listingsDryRun(), then listings() until nothing is left, then startListings().
 */
var LIST_SHEET = '1E7dCC_lhupraQdiDIm9jLYxzUQNxgv24MArxterGTZs', LIST_GID = 0;
var LIST_HEAD = ['Listing ID', 'Status', 'First seen', 'Last seen', 'Sale or lease', 'Listing name', 'Address', 'City', 'ZIP', 'Asking price', 'Lease rate', 'Acres', 'Building / space SF', 'Property type', 'Listing firm', 'Listing broker', 'Listing link', 'Source', 'Notes'];

function listings() { runListings(false); }
function listingsDryRun() { runListings(true); }        // does everything except save
function startListings() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'listings') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('listings').timeBased().everyDays(1).atHour(7).inTimezone('America/New_York').create();
  console.log('Set for between 7 and 8 am every day.');
}
function runListings(dry) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  var stop = Date.now() + MINUTES * 60000;
  var out = buildListings(readListings(), listDb({}) || {}, function () { return Date.now() < stop; });
  console.log(JSON.stringify(out.counts));
  if (dry) { console.log(JSON.stringify(out.body.waiting.slice(0, 40).map(function (w) { return [w.n, w.c, w.why]; }))); return; }
  console.log(JSON.stringify(listDb({ p_body: out.body })));
}
function listDb(args) {
  args.p_token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  var r = UrlFetchApp.fetch(DB + '/rest/v1/rpc/listings_sync', { method: 'post', contentType: 'application/json', headers: { apikey: DB_KEY }, payload: JSON.stringify(args), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('Map database: ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}
function readListings() {
  var r = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + LIST_SHEET + '/export?format=csv&gid=' + LIST_GID, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  if (r.getResponseCode() !== 200 || !/csv/.test(r.getHeaders()['Content-Type'] || '')) throw new Error('Listings sheet: ' + r.getResponseCode());
  return parseListings(Utilities.parseCsv(r.getContentText('UTF-8')));
}
function parseListings(t) {
  LIST_HEAD.forEach(function (h, i) { if (String(t[0][i]).trim() !== h) throw new Error('Column ' + (i + 1) + ' of the sheet is "' + t[0][i] + '", expected "' + h + '"'); });
  var num = function (s) { var v = parseFloat(String(s).replace(/[$,\s]/g, '')); return isFinite(v) && v > 0 ? v : 0; }, seen = {};
  return t.slice(1).map(function (v) {
    v = v.map(function (s) { return String(s).trim(); });
    return { id: v[0], st: v[1], seen: v[2], last: v[3], sl: v[4], n: v[5], a: v[6], c: v[7], z: v[8], p: num(v[9]), r: v[10], ac: num(v[11]), sf: num(v[12]), ty: v[13], f: v[14], b: v[15], u: /^https?:\/\//.test(v[16]) ? v[16] : '', src: v[17], nt: v[18] };
  }).filter(function (x) {
    if (!x.id || seen[x.id] || /^(sold|leased|closed|withdrawn|off market|expired|removed)/i.test(x.st)) return false;
    return seen[x.id] = true;
  });
}

function buildListings(list, cur, hasTime) {
  var oldRow = {}, oldWait = {}, rows = [], waiting = [], c = { listings: list.length, kept: 0, placed: 0, noPin: 0, later: 0 };
  (cur.rows || []).forEach(function (r) { oldRow[r.id] = r; });
  (cur.waiting || []).forEach(function (w) { oldWait[w.id] = w; });
  var PLACE = ['at', 'ring', 'how'];
  list.forEach(function (x) {
    var sig = [x.a, x.c, x.z].join('|').toUpperCase(), was = oldRow[x.id], w = oldWait[x.id], o = {};
    Object.keys(x).forEach(function (k) { if (x[k]) o[k] = x[k]; });
    o.sig = sig;
    if (was && was.sig === sig) { PLACE.forEach(function (k) { if (was[k]) o[k] = was[k]; }); rows.push(o); c.kept++; return; }
    if (w && w.sig === sig && !w.retry) { o.why = w.why; waiting.push(o); c.noPin++; return; }
    var m;
    if (!hasTime()) m = { why: 'Not placed yet', retry: 1 };
    else try { m = placeListing(x); } catch (e) { m = { why: 'Lookup failed, will try again', retry: 1 }; }
    if (m.why) { o.why = m.why; if (m.retry) { o.retry = 1; c.later++; } else c.noPin++; waiting.push(o); return; }
    PLACE.forEach(function (k) { if (m[k]) o[k] = m[k]; });
    rows.push(o); c.placed++;
  });
  c.pins = rows.length;
  return { counts: c, body: { v: 1, asOf: new Date().toISOString(), rows: rows, waiting: waiting } };
}

// how: 'parcel' = the address is on a parcel with that number; 'address' = Google's point for the address; 'corner' = a street corner
function placeListing(x) {
  if (!x.a) return { why: 'No address given' };
  if (!x.c) return { why: 'No city given' };
  var part = listAddress(x.a), q = part ? part.join(' ') : '', corner = '';
  if (!part) {
    corner = x.a.replace(/\s+(?:at|@)\s+/i, ' & ').replace(/\s+and\s+/i, ' & ').replace(/([a-z.])\s*\/\s*(?=[A-Z])/, '$1 & ');
    if (!/ & /.test(corner)) return { why: 'No street number or cross street' };
    q = corner;
  }
  var r = Maps.newGeocoder().setRegion('us').setBounds(33.8, -84.4, 36.6, -75.4).geocode(q + ', ' + x.c + ', NC' + (x.z ? ' ' + x.z : ''));
  if (r.status === 'OVER_QUERY_LIMIT') throw new Error('geocoder limit');
  var g = (r.results || [])[0], miss = { why: part ? 'Address not found' : 'Street corner not found' };
  if (!g) return miss;
  var comp = function (t) { var k = g.address_components.filter(function (k) { return k.types.indexOf(t) >= 0; })[0]; return k ? k.long_name : ''; };
  if (comp('administrative_area_level_1') !== 'North Carolina') return { why: 'Outside North Carolina' };
  // Google swapped in something close: only take it in the same ZIP or town
  if (g.partial_match && comp('postal_code') !== x.z && comp('locality').toUpperCase() !== x.c.toUpperCase()) return miss;
  var at = [Math.round(g.geometry.location.lat * 1e6) / 1e6, Math.round(g.geometry.location.lng * 1e6) / 1e6];
  if (corner) return g.types.indexOf('intersection') >= 0 ? { at: at, how: 'corner' } : miss;
  if (comp('street_number').replace(/\D.*$/, '') !== part[0]) return miss;           // it only found the street or the town
  var type = g.geometry.location_type;
  if (type !== 'ROOFTOP' && type !== 'RANGE_INTERPOLATED') return miss;
  var h = hostedAt(at[0], at[1]);
  if (h && fits(part, h.addr)) return { at: at, how: 'parcel', ring: enc(h.ring) };
  return { at: at, how: 'address' };
}
// "8320 Litchford Rd, 130" -> [8320, Litchford Rd]; ranges and lists of numbers use the first one
function listAddress(s) {
  s = s.replace(/[–—]/g, '-').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  var m = /^([1-9]\d*)(?:-?[A-Za-z]\b)?(?:\s*(?:-|\/|&|,|and)\s*\d+[A-Za-z]?)*\s+(.*[A-Za-z].*)$/.exec(s);
  if (!m) return null;
  var street = m[2].split(',')[0].replace(/\s*#.*$/, '').replace(/\s+(Suites?|Ste|Units?|Bldg|Building)\b.*$/i, '').split(/\s+&\s+/)[0].replace(/[\s-]+$/, '').trim();
  return street ? [m[1], street] : null;
}
