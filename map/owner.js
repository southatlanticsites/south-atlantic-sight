// "Owner contact" on the parcel card: what the SAS Vault already has on this owner or address, the owner's other parcels, and a
// shortcut to the NC Secretary of State search. In test, so only the firm's admin sees it (Mike, 2026-12-31): map/hub.js loads this file for admins only.
// The vault copy is never in this repo: it sits in Supabase (team_files, key 'sas/owner-contacts') under the admin's private team.
// The state bars scripted searches, so that step only copies the name and opens their page.
(function () {
  'use strict';
  const KEY = 'sas/owner-contacts', SOS = 'https://www.sosnc.gov/online_services/search/by_title/_Business_Registration';
  const T = window.SIGHT_OWNER = {};

  // ---------------------------------------------------------------- matching (no network, so it can be tested on its own)
  const LEGAL = /^(LLC|LLLP|LLP|LP|INC|INCORPORATED|CORP|CORPORATION|CO|COMPANY|LTD|LIMITED|PLLC|PC|PA|THE|OF|AND|L|C)$/;
  const FIRM = /\b(LLC|L L C|LLLP|LLP|LP|L P|INC|INCORPORATED|CORP|CORPORATION|COMPANY|CO|LTD|PLLC|PARTNERSHIP|PARTNERS|PROPERTIES|HOLDINGS|INVESTMENTS?|ASSOCIATES|VENTURES|ENTERPRISES|REALTY|DEVELOPMENT|GROUP|CAPITAL|BANK|FOUNDATION|ASSOCIATION|MINISTRIES|CHURCH)\b/;
  const TRUST = /\b(TRUST|TRUSTEES?|TR|TTEE|ESTATE|HEIRS|EST)\b/, GOV = /^(STATE OF|NORTH CAROLINA STATE|N C STATE|NC STATE|UNITED STATES|U S A|USA|CITY OF|TOWN OF|VILLAGE OF|COUNTY OF)\b|\b(COUNTY|CITY|TOWN)$|BOARD OF EDUCATION|DEPT OF|DEPARTMENT OF|HOUSING AUTHORITY|\b(CITY|TOWN|VILLAGE|COUNTY|STATE) OF$/;
  const words = s => String(s || '').toUpperCase().replace(/&AMP;/g, '&').replace(/['’.]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const core = s => words(s).filter(w => !LEGAL.test(w));
  T.kind = o => { const w = words(o).join(' '); return !w ? '' : GOV.test(w) ? 'gov' : /\b(LLC|L L C|INC|LLP|LP|LLLP|CORP)\b/.test(w) ? 'firm' : TRUST.test(w) ? 'trust' : FIRM.test(w) ? 'firm' : 'person'; };
  const NICK = { MIKE: 'MICHAEL', ROB: 'ROBERT', BOB: 'ROBERT', BILL: 'WILLIAM', WILL: 'WILLIAM', JIM: 'JAMES', JIMMY: 'JAMES', STEVE: 'STEPHEN', TOM: 'THOMAS', TOMMY: 'THOMAS', JOE: 'JOSEPH', CHARLIE: 'CHARLES', DAVE: 'DAVID', DOUG: 'DOUGLAS', TIM: 'TIMOTHY', TONY: 'ANTHONY', DAN: 'DANIEL', RICK: 'RICHARD', ED: 'EDWARD', KEN: 'KENNETH', JEFF: 'JEFFREY', GREG: 'GREGORY', MATT: 'MATTHEW', CHRIS: 'CHRISTOPHER', BEN: 'BENJAMIN', SAM: 'SAMUEL', ANDY: 'ANDREW', LARRY: 'LAWRENCE' };
  const COMMON = new Set('SMITH JOHNSON JONES BROWN DAVIS MILLER WILSON MOORE TAYLOR WHITE HARRIS MARTIN CLARK LEWIS WALKER YOUNG KING HILL GREEN ADAMS BAKER CARTER WILLIAMS THOMAS ALLEN SCOTT NELSON MITCHELL ROBERTS PHILLIPS CAMPBELL PARKER EVANS EDWARDS COLLINS STEWART MORRIS ROGERS REED COOK MORGAN BELL MURPHY BAILEY COOPER HOWARD WARD PETERSON GRAY JAMES WATSON BROOKS KELLY SANDERS PRICE BENNETT WOOD BARNES ROSS HENDERSON COLEMAN JENKINS PERRY POWELL LONG PATTERSON HUGHES WASHINGTON BUTLER SIMMONS FOSTER BRYANT RUSSELL GRIFFIN HAYES PATEL LAND BEACH PARK CITY SOUTH NORTH EAST WEST CAROLINA PARKS CHURCH BANKS LANE FOREST FIELDS HUNTER HALE STONE MARSH PARKWAY INDEPENDENT SUMMIT'.split(' '));
  const SUF = { STREET: 'ST', ROAD: 'RD', AVENUE: 'AVE', AV: 'AVE', BOULEVARD: 'BLVD', BV: 'BLVD', DRIVE: 'DR', LANE: 'LN', COURT: 'CT', CIRCLE: 'CIR', PLACE: 'PL', PARKWAY: 'PKWY', PKY: 'PKWY', PW: 'PKWY', HIGHWAY: 'HWY', HY: 'HWY', TERRACE: 'TER', TRAIL: 'TRL', EXTENSION: 'EXT', NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', FIFTH: '5TH', FIRST: '1ST', SECOND: '2ND', THIRD: '3RD', FOURTH: '4TH' };
  const TYPE = /^(ST|RD|AVE|BLVD|DR|LN|CT|CIR|PL|PKWY|HWY|TER|TRL|WAY|EXT|LOOP|PIKE|ROW|SQ)$/, DIR = /^(N|S|E|W|NE|NW|SE|SW)$/, ROUTE = /^(US|NC|I|SR|HWY)$/;
  // "4004 W Wendover Ave" -> { n: ['4004'], dir: 'W', st: 'WENDOVER' }; "510/514 Dabney Dr" gives both numbers
  T.addresses = s => {
    const out = [], re = /(\d+(?:\s*(?:[-\/&,]|and)\s*\d+)*)\s+((?:[A-Za-z0-9.'’-]+\s*){1,6})/g; let m;
    const txt = String(s || '').replace(/[()]/g, ' ; ').replace(/\b\d+(\.\d+)?\s*-?\s*(AC|acres?|SF|k SF)\b/gi, ' ; ');
    while ((m = re.exec(txt))) {
      const raw = words(m[2].replace(/['’.]/g, '')).map(w => SUF[w] || w), dir = DIR.test(raw[0]) && raw.length > 1 ? raw.shift() : '';
      const st = [];
      const old = raw[0] === 'OLD' && ROUTE.test(raw[1] || '') ? raw.shift() : '';
      if (ROUTE.test(raw[0])) { if (old) st.push(old); for (const w of raw) { if (ROUTE.test(w)) continue; if (/^\d+[A-Z]?$/.test(w)) st.push(w); break; } }     // US 70, NC HWY 210: the route number is the name
      else { for (const w of raw) { if (TYPE.test(w)) { if (st.length) { st.end = 1; } break; } st.push(w); if (st.length > 3) break; } if (!st.end) st.length = 0; }        // without a St, Rd or Ave we can't tell where the name stops
      const nums = m[1].match(/\d+/g).filter(n => +n > 0);
      if (st.length && nums.length) out.push({ n: nums, dir: dir, st: st.join(' ') });
    }
    return out;
  };
  T.sameAddress = (list, site) => { const a = T.addresses(site)[0]; return !!a && list.some(b => b.st === a.st && b.n.includes(a.n[0]) && (!a.dir || !b.dir || a.dir === b.dir)); };
  const TOWNS = 'Raleigh,Durham,Cary,Apex,Garner,Clayton,Wake Forest,Morrisville,Holly Springs,Fuquay,Knightdale,Wendell,Zebulon,Rolesville,Chapel Hill,Carrboro,Hillsborough,Mebane,Burlington,Graham,Greensboro,High Point,Winston-Salem,Kernersville,Clemmons,Reidsville,Eden,Asheboro,Sanford,Pittsboro,Siler City,Benson,Smithfield,Selma,Dunn,Lillington,Angier,Spring Lake,Hope Mills,Fayetteville,Raeford,Lumberton,Laurinburg,Wilmington,Leland,Hampstead,Shallotte,Southport,Greenville,Wilson,Rocky Mount,Goldsboro,Kinston,New Bern,Jacksonville,Henderson,Oxford,Roxboro,Louisburg,Franklinton,Charlotte,Concord,Hickory,Asheville,Whiteville,Stokesdale,Oak Ridge,Denver,Mint Hill,Fort Mill,Indian Land'.split(',').map(t => t.toUpperCase());
  const townsIn = s => { const u = ' ' + String(s || '').toUpperCase().replace(/[^A-Z0-9-]+/g, ' ') + ' '; return TOWNS.filter(t => new RegExp(' ' + t + '(?! (?:RD|ROAD|ST|STREET|AVE|AVENUE|HWY|BLVD|DR|CHURCH|LN|PKWY)\\b) ').test(u)); };
  const person = n => { const w = words(String(n).split(/ - | \(|,|\//)[0]).filter(x => x.length > 1 && !/^(JR|SR|II|III|IV|DR|REV|MR|MRS|MS|PHD|DVM)$/.test(x)); return w.length >= 2 && w.length <= 4 && !/\b(OWNERS?|SELLERS?|LANDLORD|FAMILY|THE|GROUP|HOTEL|SITE)\b/.test(w.join(' ')) && !FIRM.test(w.join(' ')) && !/\d/.test(w.join('')) ? [w[0], w[w.length - 1]] : null; };
  const phrase = (a, b) => (' ' + b.join(' ') + ' ').includes(' ' + a.join(' ') + ' ');
  T.ready = r => {
    if (r._) return r; const main = String(r.n).split(' - ')[0];
    r._ = { ads: r.k === 'o' ? T.addresses([r.a, r.n].filter(Boolean).join('; ')) : [], towns: townsIn([r.a, r.n].join(' ; ')), who: person(r.n),
      firms: [r.e].concat(main.split(' / ')).filter(x => x && !/\b(owners?|sellers?|landlord|family)\b/i.test(x)).map(x => String(x).replace(/\(.*?\)/g, ' ')).filter(x => FIRM.test(words(x).join(' ')) || x === r.e).map(core).filter(w => w.length && w.join('').length > 3 && !w.some(x => /^\d+$/.test(x))) };
    return r;
  };
  // 3 = this address, 2 = this owner's name, 1 = could be the same owner
  T.score = (r, a) => {
    T.ready(r); const x = r._, own = words(a.ownname), oc = core(a.ownname), kind = T.kind(a.ownname), city = String(a.scity || '').toUpperCase(), why = [];
    if (x.ads.length && T.sameAddress(x.ads, a.siteadd)) {
      const known = TOWNS.find(t => city.startsWith(t));
      if (known && x.towns.length && !x.towns.includes(known)) why.push([1, 'Same street address, but the note names ' + x.towns[0].toLowerCase().replace(/\b\w/g, c => c.toUpperCase())]);
      else why.push([3, 'Note for this address']);
    }
    if (kind === 'firm') {
      if (x.firms.some(f => f.length > 1 ? phrase(f, oc) : f[0].length >= 5 && !COMMON.has(f[0]) && oc[0] === f[0] && oc.length <= 2)) why.push([2, 'Company name matches the owner']);
      else if (r.k === 'o' && x.who && x.who[1].length >= 5 && !COMMON.has(x.who[1]) && oc[0] === x.who[1]) why.push([1, 'Last name matches the owner company']);
    }
    if ((kind === 'person' || kind === 'trust') && x.who) {
      const f = x.who[0], l = x.who[1], has = n => own.includes(n);
      if (has(l) && l.length > 2 && (has(f) || (NICK[f] && has(NICK[f])))) why.push([2, 'Same name as the owner. Check it is the same person']);
    }
    return why.sort((p, q) => q[0] - p[0])[0] || null;
  };
  T.match = (rows, a) => {
    const hit = rows.map(r => [T.score(r, a), r]).filter(x => x[0]).sort((p, q) => q[0][0] - p[0][0] || String(q[1].d || '').localeCompare(String(p[1].d || ''))), out = [];
    hit.forEach(([s, r]) => { const same = out.find(o => r.em && o.r.em && o.r.em.toLowerCase() === r.em.toLowerCase()); if (same) { same.more.push(r); same.ph = same.ph || r.ph; } else out.push({ s: s[0], why: s[1], r: r, more: [], ph: r.ph }); });
    return out;
  };
  // what to look for in the state's parcel records: the same owner name, or the same tax mailing address
  T.where = (names, mail, zip) => {
    const q = s => "'" + s.replace(/'/g, "''") + "'", parts = [], list = [...new Set(names.map(n => String(n || '').trim()).filter(n => n.length > 4))];
    if (list.length) parts.push('ownname IN (' + list.map(q).join(', ') + ')');
    mail = String(mail || '').trim(); zip = (/^\d{5}/.exec(String(zip || '')) || [''])[0];
    if (mail.length > 4 && /\d/.test(mail) && zip) parts.push('(mailadd = ' + q(mail) + " AND mzip LIKE '" + zip + "%')");
    return parts.join(' OR ');
  };
  // likely homes ask for one extra click before the paid lookup is offered (Mike, 2026-12-31: a house on a corner can be a site)
  T.home = a => {
    const k = T.kind(a.ownname), use = String(a.parusedesc || '').toUpperCase();
    if (k === 'firm' || k === 'gov' || !(+a.improvval > 0) || +a.gisacres >= 5) return false;
    if (/COMMERC|RETAIL|OFFICE|INDUS|WAREHOUSE|STORE|RESTAURANT|BANK|SERVICE|HOTEL|APARTMENT|MULTI|FARM|AGRI|VACANT/.test(use)) return false;
    return !use || /RES|SINGLE|SFR|DWELL|HOME|HOUSE|CONDO|TOWN|DUPLEX|FAMILY/.test(use);
  };
  // does this person's name appear in the county's owner name?
  T.isOwner = (name, owner) => { const w = person(name), o = words(owner), has = n => o.includes(n); return !!w && has(w[1]) && (has(w[0]) || !!(NICK[w[0]] && has(NICK[w[0]]))); };
  // why this person is likely the owner's contact: [strength, reason], or null for a tenant or a stranger. hits = this parcel's vault matches (T.match)
  T.likely = (p, a, hits, rows) => {
    const w = person(p.name), mails = (p.emails || []).map(e => e.toLowerCase()), full = (x, y) => x[1] === y[1] && (x[0] === y[0] || (NICK[x[0]] || x[0]) === (NICK[y[0]] || y[0]));
    const mine = [].concat(...hits.map(h => [h.r].concat(h.more))).map(T.ready), short = r => String(r.n).split(/ - | \(/)[0];
    if (T.isOwner(p.name, a.ownname)) return [5, 'Name matches the county owner'];
    const by = rows.find(r => r.em && mails.includes(r.em.toLowerCase())); if (by) return [4, 'Email matches your vault: ' + short(by)];
    if (!w) return null;
    const same = mine.find(r => r._.who && full(w, r._.who)); if (same) return [4, 'In your vault for this parcel'];
    const kin = mine.find(r => r._.who && r._.who[1] === w[1]); if (kin) return [3, 'Same last name as your vault contact, ' + short(kin)];
    if (T.kind(a.ownname) !== 'person' && w[1].length >= 4 && !COMMON.has(w[1]) && core(a.ownname).includes(w[1])) return [2, 'Last name is in the owner\'s name'];
    return null;
  };
  // a business listed at the owner's mailing address: the reason it is probably the owner, or null for a neighbor. o: { no: street number, a: the parcel, hits, land: who owns the mailing address }
  const squash = t => String(t || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[^a-z0-9.]+/g, ''), begins = (x, y, n) => x.length >= n && y.length >= n && x.slice(0, n) === y.slice(0, n);
  const BLAND = /^(NC|USA|AMERICAN|NATIONAL|SOUTHERN|CAROLINA|TRIANGLE|TRIAD|RALEIGH|DURHAM|GREENSBORO|PROPERTIES|PROPERTY|HOLDINGS|DEVELOPMENT|INVESTMENTS?|GROUP|PARTNERS|REALTY|ASSOCIATES|MANAGEMENT|REAL|ESTATE|WEST|EAST|NORTH|SOUTH|NEW|OLD|FIRST)$/;
  T.box = m => /\bP\.?\s*O\.?\s*(BOX|DRAWER)\b|^\s*BOX \d/i.test(m || '');
  T.listing = (pl, o) => {
    if (!o.no || !String(pl.address || '').startsWith(o.no + ' ')) return null;                       // Google returns look-alikes elsewhere; only this street number counts
    const alike = (x, y) => { const p = core(x), q = core(y); return p.length && q.length && p[0] === q[0] && p[0].length > 2 && !BLAND.test(p[0]) && !COMMON.has(p[0]) || (p.length > 1 && q.length > 1 && p[0] === q[0] && p[1] === q[1]) || (p.length === 1 && q.length === 1 && p[0] === q[0]); };
    if (alike(pl.name, o.a.ownname)) return [3, 'Company name fits the owner'];
    const nm = squash(pl.name).replace(/\./g, ''), dom = squash(pl.site).split('.')[0];
    for (const h of o.hits) for (const r of [h.r].concat(h.more)) {
      const e = /@([^.]+)\./.exec((r.em || '').toLowerCase()), d = e && !/^(gmail|yahoo|hotmail|aol|outlook|icloud|bellsouth|att|earthlink|msn|live|comcast|me|sccoast)$/.test(e[1]) ? e[1].replace(/-/g, '') : '';
      if (d && (begins(d, dom.replace(/-/g, ''), Math.min(8, d.length)) || begins(d, nm, Math.min(8, d.length)))) return [3, 'Same company as your vault contact, ' + String(r.n).split(/ - | \(/)[0]];
    }
    if (o.land && T.kind(o.land) === 'firm' && alike(pl.name, o.land)) return [2, 'Owns the building where the tax bill goes'];
    return null;
  };
  T.google = (mail, owner) => {
    const m = String(mail || '').trim().replace(/\s+/g, ' '), bx = /P\.?\s*O\.?\s*(?:BOX|DRAWER)\s*\w+/i.exec(m), st = /\d+[A-Z]?(?: [A-Z0-9.'-]+){1,5}?(?= (?:UNIT|STE|SUITE|APT|FL|#)\b|,|$)/i.exec(m), town = m.replace(/[\d-]+\s*$/, '').replace(/[, ]+$/, '').replace(/[, ]+(NC|SC|VA|GA|FL|TN|CA|NY|TX)[, ]*$/i, '').split(',').pop().trim();
    return 'https://www.google.com/search?q=' + encodeURIComponent('"' + (bx ? bx[0] : st ? st[0] : m) + '" ' + town + (bx ? ' ' + owner : ''));
  };
  if (typeof document === 'undefined') return;

  // ---------------------------------------------------------------- the card
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const FIELDS = 'objectid,ownname,mailadd,mcity,mzip,siteadd,scity,cntyname,parno,gisacres';
  let sb = null, loading = null, cur = null;
  const load = () => loading || (loading = sb.from('team_files').select('body').eq('key', KEY).limit(1).then(r => { if (r.error || !r.data.length) throw new Error('owner contacts'); return r.data[0].body; }).catch(e => { loading = null; throw e; }));
  const stateUrl = () => window.SIGHT_LAYERS.find(l => l.id === 'parcels').url + '/1/query';
  const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);
  const tel = s => { const m = /(?:\+?1[-. ]*)?\(?(\d{3})\)?[-. ]*(\d{3})[-. ]*(\d{4})/.exec(s || ''); return m ? '<a href="tel:+1' + m[1] + m[2] + m[3] + '">' + esc(s) + '</a>' : esc(s); };
  function one(m) {
    const r = m.r, all = [r].concat(m.more), seen = r.d && /^\d{4}-\d\d/.test(r.d) ? new Date(r.d.slice(0, 7) + '-15T12:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '';
    return '<div class="own-hit"><p class="own-why' + (m.s === 1 ? ' maybe' : '') + '">' + esc(m.why) + '</p><p class="own-name">' + esc(r.n) + '</p>' +
      (r.e ? '<p class="sublead">' + esc([r.ti, r.e].filter(Boolean).join(', ')) + '</p>' : '') +
      (m.ph || r.em ? '<p>' + [m.ph ? tel(m.ph) : '', r.em ? '<a href="mailto:' + esc(r.em) + '">' + esc(r.em) + '</a>' : ''].filter(Boolean).join('<br>') + '</p>' : '<p>No phone or email on file.</p>') +
      all.slice(0, 3).map(x => (x.x || []).slice(0, 2).map(t => '<p class="own-note">' + esc(t) + '</p>').join('') + '<p class="fineprint"><a href="https://drive.google.com/file/d/' + esc(x.id) + '/view" target="_blank" rel="noopener">Open vault note</a>' + (x === r && seen ? ' &nbsp;Last contact ' + seen : x === r ? '' : ' &nbsp;' + esc(x.n)) + '</p>').join('') + '</div>';
  }
  async function card(ctx) {
    const S = window.SIGHT;
    if (!S || !S.on.has('parcels') || !S.H.parcels.geomAt) return;
    let rec; try { rec = await S.H.parcels.geomAt(ctx.lat, ctx.lng); } catch (e) { return; }
    const a = rec && rec.a; if (!a || !ctx.current()) return;
    const box = document.getElementById('spot-secs'); if (!box) return;
    const owner = String(a.ownname || '').trim(), kind = T.kind(owner), el = document.createElement('div');
    el.className = 'sec'; el.id = 'spot-owner'; el.innerHTML = '<h3>Owner contact (only you)</h3><div class="own-vault"><p class="loading">Checking the vault…</p></div><div class="own-mail" aria-live="polite"></div><div class="own-paid" aria-live="polite"></div><div class="own-do"></div>';
    await new Promise(r => setTimeout(r, 0));                             // the parcel card is added in this same moment; go right under it
    if (!ctx.current()) return;
    const after = [...box.children].find(d => { const h = d.querySelector('h3'); return h && h.textContent === 'Parcel' && d.querySelector('.lead'); });
    if (after) after.after(el); else box.prepend(el);
    cur = { ctx: ctx, a: a, owner: owner, el: el };
    const first = owner.split(';')[0].trim().replace(/[\s,]+(L\.?L\.?C\.?|INC\.?|CORP\.?|L\.?P\.?|LLLP|LLP|LTD\.?)$/i, '');      // the state's search is "starting with", and it writes "Name, LLC"
    el.querySelector('.own-do').innerHTML = (owner && kind !== 'gov' ? '<p><button type="button" class="ctr-btn" data-own="parcels">Find their other parcels</button></p><div class="own-list" aria-live="polite"></div>' : '') +
      (kind === 'firm' ? '<p><button type="button" class="ctr-btn" data-own="state" data-name="' + esc(first) + '">Copy name and open state search</button></p><p class="fineprint" data-tip>Paste the name there, then open the latest annual report for the managers or members. The registered agent can be just a lawyer or filing company.</p>' :
        kind === 'trust' ? '<p class="fineprint">Trusts and estates are usually not registered with the state. Try the deed or the tax mailing address.</p>' : kind === 'gov' ? '<p class="fineprint">Government owner. Start with its real estate or planning office.</p>' : '');
    if (owner && kind !== 'gov') mailing(cur).catch(e => console.error('owner mailing', e));
    if (owner && kind !== 'gov' && a.parno) paid(cur);
    try {
      const d = await load(), hits = T.match(d.rows, a), sure = hits.filter(h => h.s > 1), maybe = hits.filter(h => h.s === 1);
      if (!ctx.current()) return;
      el.querySelector('.own-vault').innerHTML = (sure.length ? sure.slice(0, 4).map(one).join('') : '<p>Nothing in the vault copy for this owner or address.</p>') +
        (sure.length > 4 ? '<p class="fineprint">' + (sure.length - 4) + ' more in the vault.</p>' : '') +
        (maybe.length ? '<details class="ctr"' + (sure.length ? '' : ' open') + '><summary>Possible matches (' + maybe.length + ')</summary>' + maybe.slice(0, 4).map(one).join('') + '</details>' : '') +
        '<p class="fineprint">Vault copy from ' + esc(d.asOf) + '. Confirm the owner in county records before you call.</p>';
    } catch (e) { console.error('owner', e); if (ctx.current()) el.querySelector('.own-vault').innerHTML = '<p class="fineprint">The vault copy did not load. Click the parcel again.</p>'; }
  }

  // ---------------------------------------------------------------- the owner's mailing address: who is there (Mike, 2026-12-31)
  // Google's terms: listings are shown live and never saved. Phone numbers are free for 1,000 lookups a month of each kind, then 3.5 cents each, so this browser stops at 800.
  const LIMIT = 800;
  function allowed() {
    const k = 'own-google-' + new Date().toISOString().slice(0, 7);
    try { const n = +localStorage.getItem(k) || 0; if (n >= LIMIT) return false; localStorage.setItem(k, n + 1); } catch (e) { /* private window: no count kept */ }
    return true;
  }
  const NOSITE = /(^|\.)(facebook|instagram|linkedin|yelp|google|x|twitter|linktr|loopnet|crexi)\.[a-z]+$/i;
  const place = (p, why) => '<div class="own-hit"><p class="own-why' + (why ? '' : ' maybe') + '">' + esc(why || 'Also at this address') + '</p><p class="own-name">' + esc(p.name) + '</p>' + (p.phone ? '<p>' + tel(p.phone) + ' <small>office line</small></p>' : '') +
    (p.site ? '<p><a href="' + esc(p.site) + '" target="_blank" rel="noopener">' + esc(p.site.replace(/^https?:\/\/(www\.)?/, '').split(/[\/?]/)[0]) + '</a></p>' : '') + (why ? '<div class="own-site"></div>' : '') + '</div>';
  async function mailing(c) {
    const el = c.el.querySelector('.own-mail'), a = c.a, mail = [a.mailadd, a.mcity, a.mstate, a.mzip].filter(Boolean).join(', ').replace(/\s+/g, ' ').trim(), kind = T.kind(c.owner);
    if (!mail) return;
    const top = '<p><b>Where the tax bill goes</b><br>' + esc(mail) + '</p>', go = '<p><a class="own-go" href="' + esc(T.google(mail, c.owner)) + '" target="_blank" rel="noopener">Search Google for this address</a></p>';
    const show = h => { if (c.ctx.current()) el.innerHTML = top + h + go; };
    if (T.box(mail)) return show('<p class="fineprint">A PO box, so there is no building to look up.</p>');
    show('<p class="loading">Checking who is there…</p>');
    let g; try { g = (await new google.maps.Geocoder().geocode({ address: mail })).results[0]; } catch (e) { g = null; }
    const no = g && (/^(\d+)/.exec(g.formatted_address) || [])[1];
    if (!no || !/ROOFTOP|RANGE/.test(g.geometry.location_type)) return show('<p class="fineprint">This address could not be placed on the map. It may be mistyped in the county record.</p>');
    const at = g.geometry.location, nc = g.address_components.some(x => x.types.includes('administrative_area_level_1') && x.short_name === 'NC');
    const landJob = nc ? within(window.SIGHT.H.parcels.quietAt(at.lat(), at.lng()), 20000).catch(() => null) : Promise.resolve(null);
    const rows = await load().then(x => x.rows, () => []), hits = T.match(rows, a), found = new Map();
    let capped = false, failed = false;
    const land = await landJob, there = land && land.ownname && (/^\s*(\d+)/.exec(land.siteadd || '') || [])[1] === no ? String(land.ownname).trim() : '';
    const add = list => list.forEach(p => { const x = { name: p.displayName || '', address: p.formattedAddress || '', phone: p.nationalPhoneNumber || '', site: p.websiteURI || '' }; if (x.name && !/^\d/.test(x.name) && x.address.startsWith(no + ' ')) found.set(x.name, x); });
    const judge = () => [...found.values()].map(p => [T.listing(p, { no: no, a: a, hits: hits, land: there }), p]).sort((x, y) => (y[0] ? y[0][0] : 0) - (x[0] ? x[0][0] : 0));
    if (kind !== 'person') {                                                      // a person's own mailing address is usually their house: no business search there
      if (!allowed()) capped = true;
      else try {
        const P = (await google.maps.importLibrary('places')).Place, F = ['displayName', 'formattedAddress', 'nationalPhoneNumber', 'websiteURI'];
        add((await P.searchByText({ textQuery: c.owner.split(';')[0] + ' ' + g.formatted_address, fields: F, maxResultCount: 5 })).places || []);
        if (!judge().some(x => x[0])) add((await P.searchNearby({ fields: F, locationRestriction: { center: at, radius: 60 }, maxResultCount: 20 })).places || []);
      } catch (e) { console.error('owner places', e); failed = true; }
    }
    if (!c.ctx.current()) return;
    const all = judge(), yes = [], no2 = all.filter(x => !x[0]).slice(0, 8), seen = new Set();
    all.filter(x => x[0]).forEach(x => { if (x[1].phone && seen.has(x[1].phone)) return; seen.add(x[1].phone); yes.push(x); });      // one company listed under two names
    const home = land && T.kind(there) === 'person' && /RES|SINGLE|DWELL|HOUSE|HOME|SFR/i.test(land.parusedesc || ''), mine = there && words(there).join(' ') === words(c.owner).join(' ');
    show((there && !mine ? '<p>' + (home ? 'That is a home owned by ' : 'That property is owned by ') + '<b>' + esc(there) + '</b>.' + (home && kind !== 'person' ? ' Often the person behind the company.' : '') + '</p>' : mine ? '<p class="fineprint">The owner also owns that property.</p>' : '') +
      yes.slice(0, 3).map(x => place(x[1], x[0][1])).join('') +
      (no2.length ? '<details class="ctr"><summary>' + no2.length + (no2.length === 1 ? ' other business' : ' other businesses') + ' at that address</summary>' + no2.map(x => place(x[1], '')).join('') + '</details>' : '') +
      (!yes.length && !no2.length && !there && !capped && !failed ? '<p class="fineprint">No business is listed there.</p>' : '') + (capped ? '<p class="fineprint">Business lookups are paused until next month to stay inside Google\'s free limit.</p>' : failed ? '<p class="fineprint">Google\'s business listings did not answer.</p>' : '') +
      (yes.length ? '<p class="fineprint">Business listings from Google. An office line, so ask for the owner.</p>' : ''));
    const w = yes.find(x => { try { return x[1].site && !NOSITE.test(new URL(x[1].site).hostname); } catch (e) { return false; } }), slot = w && el.querySelectorAll('.own-hit .own-site')[yes.indexOf(w)];
    if (!slot) return;
    try {
      const d = await api({ site: w[1].site }), dig = v => String(v || '').replace(/\D/g, '').slice(-10), more = (d.phones || []).filter(x => x !== dig(w[1].phone));
      if (!c.ctx.current()) return;
      slot.innerHTML = (d.emails || []).map(e => '<p><a href="mailto:' + esc(e) + '">' + esc(e) + '</a> <small>from their website</small></p>').join('') + more.map(x => '<p>' + tel(fmt(x)) + ' <small>from their website</small></p>').join('') || (d.read ? '<p class="fineprint">No email on their website\'s front or contact page.</p>' : '<p class="fineprint">Their website could not be read. Open it to check for an email.</p>');
    } catch (e) { console.error('owner site', e); }
  }

  // ---------------------------------------------------------------- paid lookup (cloudflare/_worker.js holds the key and saves the answers)
  const TROUBLE = { nokey: 'The Tracerfy key is not in place yet.', cap: 'That is 50 lookups in a day, the safety limit. It frees up tomorrow.', credits: 'Your Tracerfy account is out of credits. Nothing was charged.', badkey: 'Tracerfy did not accept the key. Check that it was copied whole.', signin: 'Your sign-in expired. Reload the map.' };
  const api = async o => { const r = await fetch('/__trace', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) }), d = await r.json().catch(() => ({ error: 'busy' })); if (!r.ok) throw Object.assign(new Error('trace'), { code: d.error }); return d; };
  const fmt = n => { const m = /^\+?1?\D*(\d{3})\D*(\d{3})\D*(\d{4})$/.exec(n); return m ? m[1] + '-' + m[2] + '-' + m[3] : n; };
  const again = '<button type="button" class="linkish" data-own="again">Look up again</button>';
  function someone(p, why) {
    return '<div class="own-hit"><p class="own-why' + (why ? '' : ' maybe') + '">' + (why ? 'Likely contact. ' + esc(why) : 'No sign this is the owner. Could be a tenant') + '</p><p class="own-name">' + esc(p.name || 'No name given') + (p.dead ? ' (listed as deceased)' : '') + '</p>' +
      (p.sues ? '<p class="own-stop">Flagged for suing over sales calls. Do not call or text.</p>' : '') +
      p.phones.map(x => '<p>' + (x.dnc || p.sues ? esc(fmt(x.n)) : tel(fmt(x.n))) + ' <small>' + esc(x.t) + '</small>' + (x.dnc ? ' <span class="own-stop">Do Not Call list</span>' : x.dnc === null ? ' <small>Do Not Call status unknown</small>' : '') + '</p>').join('') +
      p.emails.map(e => '<p><a href="mailto:' + esc(e) + '">' + esc(e) + '</a></p>').join('') + (p.phones.length || p.emails.length ? '' : '<p>No phone or email given.</p>') + '</div>';
  }
  async function people(d, c) {
    const when = new Date(d.on + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }), owner = c.owner;
    if (!d.hit) return '<p>Tracerfy found no one for this parcel (' + when + '). No charge.</p><p class="fineprint">' + again + '</p>';
    const rows = await load().then(x => x.rows, () => []), hits = T.match(rows, c.a);      // without the vault copy the county's name still counts
    const all = d.people.map(p => [T.likely(p, c.a, hits, rows), p]), yes = all.filter(x => x[0]).sort((x, y) => y[0][0] - x[0][0]), no = all.filter(x => !x[0]), n = no.length;
    return '<p><b>From Tracerfy</b></p>' + (yes.length ? yes.map(x => someone(x[1], x[0][1])).join('') : '<p>No clear owner match.</p>') +
      (n ? '<details class="ctr"><summary>' + n + (yes.length ? n === 1 ? ' other' : ' others' : n === 1 ? ' person' : ' people') + ' linked to this ' + (d.by === 'address' ? 'address' : 'parcel') + '</summary>' + no.map(x => someone(x[1], '')).join('') + '</details>' : '') +
      (d.same ? '<p class="fineprint">Nothing new this time, so this is the earlier answer. No charge.</p>' : '') + (d.owner && words(d.owner).join(' ') !== words(owner).join(' ') ? '<p class="own-stop">The county showed a different owner then: ' + esc(d.owner) + '</p>' : '') +
      '<p class="fineprint">Found by ' + esc(d.by) + ', ' + when + '. ' + (d.saved ? 'Saved, so opening it again is free. ' : 'It could not be saved, so opening it again would cost again. ') + 'Do Not Call flags are as of that day. ' + again + '</p>';
  }
  async function paid(c) {
    const el = c.el.querySelector('.own-paid'), id = { pin: c.a.parno, county: c.a.cntyname };
    try {
      const old = await api(Object.assign({ peek: true }, id));
      if (!c.ctx.current()) return;
      if (!old.none) { const h = await people(old, c); if (c.ctx.current()) el.innerHTML = h; return; }
      const st = await api({ status: true });
      if (!c.ctx.current()) return;
      if (st.ready && T.home(c.a) && !c.site) { el.innerHTML = '<p>This looks like a home. An owner\'s number here is likely a personal cell, so check the Do Not Call flags before calling.</p><p><button type="button" class="ctr-btn" data-own="site">I\'m looking at this as a site</button></p>'; return; }
      el.innerHTML = st.ready ? '<p><button type="button" class="ctr-btn" data-own="paid">Find phone and email (10¢ if found)</button></p>' : '<p class="fineprint">Paid phone and email lookup: waiting for your Tracerfy key.</p>';
    } catch (e) { console.error('owner paid', e); if (c.ctx.current()) el.innerHTML = '<p class="fineprint">The paid lookup is not answering right now.</p>'; }
  }
  async function buy(c, btn, redo) {
    const el = c.el.querySelector('.own-paid'); btn.disabled = true; btn.textContent = 'Looking…';
    // send the street address too, for when the parcel ID is not known, but only if Google's address for this spot has the county's house number
    const g = await c.ctx.address, m = /^(\d+)[^,]*, ([^,]+), NC (\d{5})/.exec(g || ''), no = (/^\s*(\d+)\s/.exec(c.a.siteadd || '') || [])[1], ok = m && no && +no > 0 && m[1] === no;
    try {
      const d = await api(Object.assign({ pin: c.a.parno, county: c.a.cntyname, owner: c.owner, again: !!redo }, ok ? { address: String(c.a.siteadd).trim(), city: m[2], zip: m[3] } : {}));
      const h = await people(d, c);
      if (c.ctx.current()) el.innerHTML = h;
    } catch (e) { console.error('owner paid', e); if (c.ctx.current()) el.innerHTML = '<p>' + esc(TROUBLE[e.code] || 'Tracerfy did not answer. Click the parcel and try again.') + '</p>'; }
  }

  // ---------------------------------------------------------------- their other parcels, from the state's copy of all 100 counties
  async function others(c, btn) {
    const list = c.el.querySelector('.own-list'), S = window.SIGHT; btn.disabled = true; list.innerHTML = '<p class="loading">Searching all 100 counties. This can take up to a minute…</p>';
    const pt = { geometry: c.ctx.lng + ',' + c.ctx.lat, geometryType: 'esriGeometryPoint', inSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: FIELDS, returnGeometry: false, resultRecordCount: 3 };
    try {
      const here = ((await within(S.arc(stateUrl(), pt), 45000)).features || []).map(f => f.attributes), s = here[0] || {};
      const same = s.ownname && core(s.ownname).slice(0, 1)[0] === core(c.owner).slice(0, 1)[0];      // the state's copy can still show the last owner: then use only the county's name
      const w = T.where([c.owner].concat(same ? [s.ownname] : []), same ? s.mailadd : '', same ? s.mzip : '');
      if (!w) throw new Error('nothing to search');
      const f = ((await within(S.arc(stateUrl(), { where: w, outFields: FIELDS, returnGeometry: false, resultRecordCount: 500 }), 75000)).features || []).map(x => x.attributes);
      if (!c.ctx.current()) return;
      const ids = new Set(here.map(x => x.objectid)), names = new Set([c.owner, s.ownname].map(n => words(n).join(' '))), rows = f.filter(x => !ids.has(x.objectid));
      rows.forEach(x => { x.same = names.has(words(x.ownname).join(' ')); });
      rows.sort((p, q) => q.same - p.same || (q.gisacres || 0) - (p.gisacres || 0));
      const kin = new Set(rows.filter(x => !x.same).map(x => words(x.ownname).join(' '))).size, n = rows.length;
      c.rows = rows;
      list.innerHTML = n ? '<p><b>' + n.toLocaleString('en-US') + (f.length >= 500 ? '+' : '') + ' other ' + (n === 1 ? 'parcel' : 'parcels') + '</b> under this name or tax mailing address</p>' +
        (kin > 5 ? '<p class="fineprint">' + kin + ' other owner names share this mailing address. It may be a manager or tax firm, not one owner.</p>' : '') +
        '<div class="own-rows">' + rows.slice(0, 150).map((x, i) => '<button type="button" data-own-row="' + i + '">' + esc(x.ownname || 'Owner not listed') + '<small>' + esc([x.siteadd, x.cntyname === 'Johnston' ? '' : x.scity, x.cntyname + ' County', x.gisacres ? Math.round(x.gisacres * 100) / 100 + ' ac' : '', x.same ? '' : 'same mailing address'].filter(Boolean).join(', ')) + '</small></button>').join('') + '</div>' +
        (n > 150 ? '<p class="fineprint">Showing 150, same name first, then largest.</p>' : '') + '<p class="fineprint">From the state\'s copy of county records, which can lag recent sales.</p>'
        : '<p>No other parcels in NC under this exact name' + (same && s.mailadd ? ' or mailing address' : '') + '.</p>' + (same ? '' : '<p class="fineprint">The state still shows a different owner here, so only the name was searched.</p>');
      btn.closest('p').remove();
    } catch (e) { console.error('owner parcels', e); if (c.ctx.current()) list.innerHTML = '<p class="fineprint">The state\'s parcel server did not answer. Try again in a moment.</p>'; btn.disabled = false; }
  }
  function insidePoint(rings) {
    const area = r => Math.abs(r.reduce((s, p, i) => { const n = r[(i + 1) % r.length]; return s + p[0] * n[1] - n[0] * p[1]; }, 0)), big = rings.slice().sort((a, b) => area(b) - area(a))[0], ys = big.map(p => p[1]), y0 = Math.min(...ys), y1 = Math.max(...ys);
    let best = null;
    [0.5, 0.35, 0.65, 0.2, 0.8].forEach(k => { const y = y0 + (y1 - y0) * k, xs = []; rings.forEach(r => { for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y)) xs.push((r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]); }); xs.sort((a, b) => a - b); for (let i = 0; i + 1 < xs.length; i += 2) if (!best || xs[i + 1] - xs[i] > best.w) best = { w: xs[i + 1] - xs[i], lng: (xs[i] + xs[i + 1]) / 2, lat: y }; });
    return best;
  }
  async function open(x, b) {
    const S = window.SIGHT; b.disabled = true;
    try {
      const f = ((await within(S.arc(stateUrl(), { objectIds: x.objectid, outFields: 'objectid', returnGeometry: true, outSR: 4326, geometryPrecision: 6 }), 30000)).features || [])[0], at = insidePoint(f.geometry.rings), bb = new google.maps.LatLngBounds();
      f.geometry.rings.forEach(r => r.forEach(p => bb.extend({ lat: p[1], lng: p[0] })));
      S.map.fitBounds(bb, 120);
      google.maps.event.addListenerOnce(S.map, 'idle', () => { if (S.map.getZoom() > 18) S.map.setZoom(18); S.handleClick(new google.maps.LatLng(at.lat, at.lng)); });
    } catch (e) { console.error('owner open', e); b.insertAdjacentHTML('beforeend', '<small>Could not open this one. Try again.</small>'); b.disabled = false; }
  }
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('[data-own],[data-own-row]'); if (!b || !cur || !cur.el.contains(b)) return;
    if (b.dataset.ownRow) return open(cur.rows[+b.dataset.ownRow], b);
    if (b.dataset.own === 'parcels') return others(cur, b);
    if (b.dataset.own === 'paid') return buy(cur, b);
    if (b.dataset.own === 'site') { cur.site = true; b.disabled = true; return paid(cur); }
    if (b.dataset.own === 'again') { if (b.dataset.sure) return buy(cur, b, true); b.dataset.sure = 1; b.textContent = 'Click once more to look up again (10¢ if found)'; return; }
    const tip = cur.el.querySelector('[data-tip]'), nm = b.dataset.name;
    window.open(SOS, '_blank', 'noopener');
    (navigator.clipboard ? navigator.clipboard.writeText(nm) : Promise.reject()).then(() => { b.textContent = 'Name copied. Paste it there'; }, () => { tip.textContent = 'Could not copy. Type this name there: ' + nm; });
  });
  window.SIGHT_OWNER_CARD = function (S) {
    sb = S.sb;
    const st = document.createElement('style');
    st.textContent = '.own-hit{border-left:3px solid var(--gold);padding:2px 0 4px 10px;margin:8px 0}.own-hit p{margin:2px 0}.own-why{font-size:12px;color:var(--gold2)}.own-why.maybe{color:var(--mist)}.own-name{font-weight:600}.own-note{font-size:12.5px;color:var(--mist)}.own-hit a{overflow-wrap:anywhere}.own-mail{margin:10px 0}.own-go{display:inline-block;font-size:13px}.own-stop{color:#FCA5A5;font-weight:600;font-size:12.5px}.own-hit small{color:var(--mist)}.own-rows{max-height:320px;overflow:auto;margin:6px 0}.own-rows button{display:block;width:100%;text-align:left;background:none;border:0;border-bottom:1px solid var(--line);color:var(--cream);padding:7px 4px;cursor:pointer}.own-rows button:hover{background:var(--navy2)}.own-rows small{display:block;color:var(--mist)}#spot-owner .ctr-btn[disabled]{opacity:.6;cursor:default}';
    document.head.appendChild(st);
    window.SIGHT_HOOKS = (window.SIGHT_HOOKS || []).concat(ctx => { card(ctx).catch(e => console.error('owner', e)); });
  };
})();
