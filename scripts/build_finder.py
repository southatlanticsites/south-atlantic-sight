"""Parcel finder index: one small binary file per hosted county in data/finder/, read by parcel-finder/finder.js.

Usage:  python3 scripts/build_finder.py <folder of the south-atlantic-sight-parcels repo> [county dir ...]

The Cloudflare publish job reruns this whenever the parcel copy has changed (.github/workflows/cloudflare.yml).
The files committed in data/finder/ are the fallback if that build fails.

Uses only what the two repos already hold: the hosted parcels and NCDOT 2025 volumes (data/traffic/detail). Needs shapely 2 and numpy.
Each file: 4-byte little-endian header length, JSON header, then the columns in header order, all gzipped (name ends .bin so
servers leave it alone). A row points at a cell file and carries a hash of the parcel ID, because the weekly parcel refresh can reorder rows.
"""
import collections, datetime, glob, gzip, json, math, os, re, struct, sys, zlib
import numpy as np, shapely
from shapely import LineString, Point, Polygon, STRtree

HERE = os.path.dirname(os.path.abspath(__file__)); REPO = os.path.join(HERE, '..'); OUT = os.environ.get('FINDER_OUT') or os.path.join(REPO, 'data', 'finder')
LAT0 = 35.5
KX = 111412.84 * math.cos(math.radians(LAT0)) - 93.5 * math.cos(math.radians(3 * LAT0)); KY = 110941.0
MIN_ACRES = 0.15


def decode(s, p):
    out = []; i = lat = lng = 0
    while i < len(s):
        v = []
        for _ in (0, 1):
            sh = r = 0
            while True:
                b = ord(s[i]) - 63; i += 1; r |= (b & 31) << sh; sh += 5
                if b < 32: break
            v.append(~(r >> 1) if r & 1 else r >> 1)
        lat += v[0]; lng += v[1]; out.append((lng / p * KX, lat / p * KY))
    return out


route = lambda n: re.sub(r' \(.*', '', n)


def load_roads():
    R = []
    for f in glob.glob(os.path.join(REPO, 'data/traffic/detail/-*.json')):
        for a, l, n in json.load(open(f)):
            c = decode(l, 1e6)
            if len(c) > 1: R.append((a[0], a[2], n or '', LineString(c)))
    return R


def likely_freeway(R):
    """The volume file has no access-control field. A road is called a likely freeway when ramps join it and no counted road meets it at grade."""
    g = np.array([r[3] for r in R]); T = STRtree(g); RT = STRtree(g[[i for i, r in enumerate(R) if r[1] == 8]])
    pts, own = [], []
    for i, r in enumerate(R):
        if r[1] == 8: continue
        for e in (r[3].coords[0], r[3].coords[-1]):
            lo, la = e[0] / KX * 10, e[1] / KY * 10
            if min(abs(lo - round(lo)), abs(la - round(la))) < 2e-4: continue        # cut by a tile edge, not a real end
            pts.append(Point(e)); own.append(i)
    near = set(RT.query(pts, predicate='dwithin', distance=450)[0].tolist()); jp = collections.defaultdict(list)
    for e, j in zip(*T.query(pts, predicate='dwithin', distance=12)):
        i = own[e]
        if i == j or R[j][1] == 8 or 1 in (R[i][1], R[j][1]) or route(R[i][2]) == route(R[j][2]) or e in near: continue
        jp[j].append(pts[e]); jp[i].append(pts[e])
    touch = collections.Counter(RT.query(g, predicate='dwithin', distance=14)[0].tolist())
    names = collections.defaultdict(list)
    for i, r in enumerate(R):
        if r[1] not in (1, 8) and r[2]: names[route(r[2])].append(i)
    fw = np.array([r[1] == 1 for r in R])
    for ix in names.values():
        rr = [i for i in ix if touch[i]]
        if not rr: continue
        jj = [p for i in ix for p in jp[i]]; JT = STRtree(jj) if jj else None; XT = STRtree(g[rr])
        for i in ix:
            v, cls, _, ln = R[i]
            if v < 6000 or cls == 5: continue
            nj = len(JT.query(ln, predicate='dwithin', distance=150)) if JT else 0
            fw[i] = (nj == 0 and (touch[i] >= 2 or (ln.length > 500 and len(XT.query(ln, predicate='dwithin', distance=1500))))) or (nj == 1 and touch[i] >= 4 and ln.length > 1500)
    return fw


# Controlled-access stretches the ramp test misses: (route, west, south, east, north). Anything over 85,000 a day is treated the same way.
KNOWN = [('NC 540', -80, 35, -78, 37), ('NC 147', -80, 35, -78, 37), ('NC 885', -80, 35, -78, 37), ('NC 140', -79, 34, -77, 35), ('NC 417', -79, 33, -77, 35), ('NC 74', -80.6, 35.9, -79.9, 36.4),
         ('US 52', -80.45, 36.03, -80.15, 36.27), ('US 421', -80.55, 36.03, -80.05, 36.16), ('US 421', -79.76, 35.53, -79.15, 35.97), ('US 1', -79.18, 35.48, -78.735, 35.765),
         ('US 64', -78.57, 35.7, -77.9, 36.0), ('US 264', -78.57, 35.7, -77.9, 36.0)]
def known_freeway(r):
    p = r[3].interpolate(0.5, normalized=True); x, y, n = p.x / KX, p.y / KY, route(r[2])
    return r[0] >= 85000 or 'All American' in r[2] or any(n == k and a <= x <= c and b <= y <= d for k, a, b, c, d in KNOWN)


USES = ['Not given', 'Vacant land', 'Homes', 'Commercial', 'Industrial', 'Apartments', 'Farm or forest', 'Exempt, civic or utility', 'Other']
def use_of(s, county):
    if not s: return 0
    u = s.upper()
    if county == 'Cumberland':
        c, b = u[0], u[1:4]
        if b == '100' and c != 'E': return 1                    # x100 = land with no building; the values bear this out
        return {'R': 2, 'F': 2, 'C': 3, 'H': 3, 'A': 5, 'E': 7, 'U': 7, 'M': 2, 'I': 4}.get(c, 8)
    if county == 'Harnett':
        a, _, b = u.partition(' -  ')
        if b == 'VACANT' and re.search('COMMERCIAL|INDUSTRIAL|FUTURE|NEW PARCEL|RURAL HOME SITE|SINGLE FAMILY', a): return 1
        u = a
    if re.search(r'EXEMPT|CHURCH|RELIG|GOV|CEMET|SCHOOL|COMMUNITY SER|CMNTY|EDUC|UTILITY|WATER/SEWER|STATE A|HOA|HOMEOWNERS|COMMON AREA|PARK/|REC/PARK|WILD/|AIRPORT|MUNICIPAL|PUBLC AREA|INSTITUT|-INST|INSTIT|CHARIT|UNDERWATER|LODGE|CLUBS', u): return 7
    if re.search(r'VACANT|^VAC|\bVAC\b|/VAC|BUILDERS LOT|WASTELAND|NON PERK|NO PERK|RES LAND|RES RU ACR|^COMM? VAC', u) and 'W/BUILD' not in u: return 1
    if re.search(r'APART|APT|MULTI-FAMILY5|MF DWELL|QUAD', u): return 5
    if re.search(r'INDUS|^IND|MANUFACTURING|LIGHT MANUF|HEAVY MANUF|WAREHOUSE|MANUF\b', u) and 'HOME' not in u: return 4
    if re.search(r'FARM|AGRI|FOREST|HORTI|PRESENT-USE|USE VALUE|AG LAND|^AG/', u): return 6
    if re.search(r'COM\b|COMM|^COM/|RETAIL|OFFICE|SHOP|RESTAUR|FOOD|SERVICE|BANK|HOTEL|MOTEL|STORE|AUTO|MEDICAL|DAY CARE|GOLF COURSE|FUNERAL|MORTUARY|CAR ?WASH|THEAT|SUPER MARKET|LAUND|LOUNGE|NIGHT CLUB|PETROL|PARKING LOT|SHOW ROOM|PROFESSIONAL BUILD', u): return 3
    if re.search(r'RESID|SINGLE|SFR|SFD|FAMILY|DWELL|TOWN|CONDO|MOBILE|MANU|MFG|DUPLEX|TRIPLEX|\bMH\b|PATIO|PH GOLF|HOUSE|HOME|MODULAR|TWINHOME|^RES', u): return 2
    return 8


OWNERS = ['Person or other', 'Company', 'Government, HOA, church or utility']
PUB = re.compile(r"\b(CITY OF|TOWN OF|VILLAGE OF|COUNTY OF|\w+ COUNTY$|COUNTY BOARD|STATE OF|NORTH CAROLINA (DEP|STATE|DOT)|NC DEP|N C DEP|NCDOT|DEPT OF|DEPARTMENT OF|DEPARTMENT TRANS|UNITED STATES|US GOV|BOARD OF ED\w*|BD OF ED\w*|HOUSING AUTH\w*|AUTHORITY|UNIVERSITY|COLLEGE|SCHOOLS?|CHURCH|MINISTR\w+|BAPTIST|METHODIST|PRESBYTERIAN|LUTHERAN|CATHOLIC|EPISCOPAL|TEMPLE OF|TABERNACLE|DIOCESE|CEMETERY|CHAPEL|HOA|H O A|POA|HOMEOWNERS?|HOME OWNERS?|PROPERTY OWNERS|OWNERS ASS\w*|OWNER ASS\w*|TOWNHOME ASS\w*|CONDOMINIUM ASS\w*|COMMUNITY ASS\w*|ASSOCIATION|ASSOC|ASSN|RAILROAD|RAILWAY|DUKE ENERGY|DUKE POWER|CAROLINA POWER|PIEDMONT NATURAL|UTILITIES|SANITARY DISTRICT|FIRE DEP\w*|HABITAT FOR|CONSERVANCY)\b")
CO = re.compile(r'\b(LLC|L L C|INC|CORP|CORPORATION|COMPANY|CO|LP|L P|LLP|LTD|LIMITED|PARTNERS|PARTNERSHIP|PROPERTIES|HOLDINGS|INVESTMENTS?|ENTERPRISES|DEVELOPMENT|DEVELOPERS|GROUP|REALTY|REAL ESTATE|VENTURES?|BANK|TRUSTCO|BUILDERS|HOMES|ASSOCIATES|CAPITAL|MANAGEMENT|STORES|REIT|FUND)\b')
def owner_kind(n):
    n = re.sub(r"[.,;']", ' ', (n or '').upper()); n = re.sub(r'\s+', ' ', n).strip()
    m = PUB.search(n)
    if m and m.group(1) in ('ASSOC', 'ASSOCIATION', 'ASSN', 'COLLEGE', 'UNIVERSITY', 'TEMPLE OF', 'CHAPEL', 'CHURCH', 'SCHOOL') and re.search(r'\b(LLC|L L C|LP|LLP|LTD)\b', n): return 1
    return 2 if m else 1 if CO.search(n) else 0


STATES = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR'.split()
ST = {s: i + 1 for i, s in enumerate(STATES)}
MAIL = re.compile(r"[ ,]([A-Z]{2})[ ,]+(\d{5})(?:-?\d{0,4})?\s*$"); ZIP = re.compile(r"[ ,](\d{5})(?:-?\d{4})?\s*$")
def owner_state(mail):
    mail = (mail or '').upper(); m = MAIL.search(mail)
    if m and m.group(1) in ST: return ST[m.group(1)]
    z = ZIP.search(mail)                                                  # Alamance and Franklin leave the state out: NC ZIP codes are 270-289
    return 0 if not z or z.group(1) == '00000' else ST['NC'] if '270' <= z.group(1)[:3] <= '289' else 99


SUF = set('RD ROAD ST STREET DR DRIVE LN LANE AVE AV AVENUE BLVD CT COURT CIR PL WAY TRL HWY N S E W NC US'.split())
def absentee(site, mail):
    """1 = tax bills go somewhere other than the property, 2 = same address, 0 = cannot tell"""
    w = lambda s: re.sub(r'[^A-Z0-9 ]', ' ', (s or '').upper()).split()
    a, m = w(site), w(mail)
    if len(a) < 2 or not m or not a[0].isdigit() or a[0] == '0': return 0
    key = [x for x in a[1:] if x not in SUF] or a[1:]
    return 2 if a[0] in m and key[0] in m else 1


def sale_year(v):
    m = re.match(r'(\d{4})-\d\d', v or '') or re.match(r'(\d{4})[01]\d[0-3]\d$', v or '') or re.match(r'\d\d?/\d\d?/(\d{4})', v or '')
    y = int(m.group(1)) if m else 0
    return y if 1900 <= y <= datetime.date.today().year else 0


def main(src, only):
    os.makedirs(OUT, exist_ok=True)
    R = load_roads(); fw = likely_freeway(R) | np.array([known_freeway(r) for r in R])
    keep = [i for i, r in enumerate(R) if r[1] not in (1, 8) and not r[2].startswith('I-')]            # interstates and ramps never count as frontage
    V = np.array([R[i][0] for i in keep]); F = fw[keep]; NM = [R[i][2] for i in keep]; G = np.array([R[i][3] for i in keep])
    print(len(R), 'road pieces,', int(F.sum()), 'likely freeway of', len(keep), flush=True)
    index = []
    for c in json.load(open(os.path.join(src, 'index.json'))):
        if only and c['dir'] not in only: continue
        index.append(build(src, c, V, F, NM, G))
    if not only: json.dump({'built': datetime.date.today().isoformat(), 'uses': USES, 'owners': OWNERS, 'states': STATES, 'minAcres': MIN_ACRES, 'counties': index}, open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))


def build(src, c, V, F, NM, G):
    d = os.path.join(src, c['dir']); meta = json.load(open(d + '/meta.json')); uses = meta['uses']; ucode = [use_of(u, c['county']) for u in uses]
    geo = {}
    for f in glob.glob(d + '/g/*.json'):
        for e in json.load(open(f)): geo.setdefault((e[1], e[2]), e[0])
    if meta.get('big'):
        for e in json.load(open(d + '/big.json')): geo.setdefault((e[1], e[2]), e[0])
    rows = {}
    for f in glob.glob(d + '/a/*.json'):
        k = os.path.basename(f)[:-5]
        for i, r in enumerate(json.load(open(f))): rows[(k, i)] = r
    stacks = collections.defaultdict(list)                                # condo units and other records drawn on one shared outline
    for key, rings in geo.items():
        if key in rows: stacks[tuple(rings)].append(key)
    keys, polys, multi = [], [], []
    for rings, ks in stacks.items():
        ps = [Polygon(q) for q in (decode(s, 1e5) for s in rings) if len(q) >= 4]
        if not ps: continue
        if len(ps) == 1: g = ps[0]
        else:                                                             # even-odd: holes and separate parts
            ps = [p if p.is_valid else p.buffer(0) for p in ps]; g = ps[0]
            for p in ps[1:]: g = g.symmetric_difference(p)
        if not g.is_valid: g = shapely.make_valid(g)
        if g.is_empty or g.area < 1: continue
        ks.sort(key=lambda k: -(rows[k][6] or 0)); keys.append(ks[0]); polys.append(g); multi.append(ks)
    P = np.array(polys); area = shapely.area(P); acres = area / 4046.8564; per = shapely.length(P)
    width = 2 * area / np.maximum(per, 1); solid = np.where(~((width < 25) & (per > 600)))[0]      # long thin shapes are road rights-of-way, not neighbours in the way
    big = np.where(acres >= MIN_ACRES)[0]
    reach = np.where(V >= 20000, 50, np.where(V >= 5000, 38, 27))
    RT = STRtree(G); a, b = RT.query(P[big], predicate='dwithin', distance=50)
    a = big[a]; sl = shapely.shortest_line(P[a], G[b]); L = shapely.length(sl); ok = L <= reach[b]; a, b, sl, L = a[ok], b[ok], sl[ok], L[ok]
    # a neighbour between the parcel and the road means it does not front that road
    ST_ = STRtree(P[solid]); qa, qb = ST_.query(sl, predicate='intersects'); qb = solid[qb]; m = qb != a[qa]; qa, qb = qa[m], qb[m]
    cut = shapely.length(shapely.intersection(sl[qa], P[qb])) > 2.5
    blocked = np.zeros(len(a), bool); blocked[qa[cut]] = True
    # and it has to face the road for about 40 feet, not touch it at a point
    face = shapely.length(shapely.intersection(shapely.boundary(P[a]), shapely.buffer(G[b], L + 8, quad_segs=2))) >= 12
    good = ~blocked & face; a, b, sl = a[good], b[good], sl[good]
    n = len(keys); v1 = np.zeros(n, int); v2 = np.zeros(n, int); vf = np.zeros(n, int); r1 = np.zeros(n, int); rf = np.zeros(n, int); names = ['']; ni = {'': 0}
    def nid(s):
        if s not in ni: ni[s] = len(names); names.append(s)
        return ni[s]
    fr = collections.defaultdict(list)
    mid = shapely.get_coordinates(sl).reshape(-1, 2, 2); ang = np.degrees(np.arctan2(mid[:, 1, 1] - mid[:, 0, 1], mid[:, 1, 0] - mid[:, 0, 0]))
    for i, j, t in zip(a, b, ang): fr[i].append((V[j], j, t))
    for i, fs in fr.items():
        fs.sort(key=lambda x: -x[0]); s = [x for x in fs if not F[x[1]]]; w = [x for x in fs if F[x[1]]]
        if w: vf[i] = w[0][0]; rf[i] = nid(NM[w[0][1]])
        if s:
            v1[i] = s[0][0]; r1[i] = nid(NM[s[0][1]])
            for x in s[1:]:
                g = abs((x[2] - s[0][2] + 180) % 360 - 180)
                if route(NM[x[1]]) != route(NM[s[0][1]]) and 35 <= g <= 145: v2[i] = x[0]; break
    # land with three or more other parcels cut out of it is the shared ground of condos or townhomes, not an empty site
    shell = np.array([Polygon(g.exterior) if g.geom_type == 'Polygon' else g for g in P[big]]); qa, qb = STRtree(P).query(shapely.buffer(shell, 1), predicate='contains')
    m = big[qa] != qb; common = {big[i] for i, k in collections.Counter(qa[m].tolist()).items() if k >= 3}
    ctr = shapely.get_coordinates(shapely.point_on_surface(P)); measured = 0
    recs = []
    for i in big:
        k = keys[i]; r = rows[k]; ks = multi[i]
        la = r[5] or 0; ac = acres[i]; drawn = not (la and abs(la - ac) <= 0.2 * ac)
        if not drawn: ac = la
        measured += drawn
        tot, land, bld = r[6] or 0, r[7], r[8]
        if len(ks) > 1: tot = sum(rows[x][6] or 0 for x in ks); bld = sum(rows[x][8] or 0 for x in ks) or None; land = sum(rows[x][7] or 0 for x in ks) or None
        u = ucode[r[10]] if r[10] is not None else 0
        if u == 1 and bld and tot and bld > 0.1 * tot: u = 8               # labelled vacant but carries a real building
        # building share of value, percent; 255 = the county gives nothing to go on
        if bld: share = min(100, max(1, round(100 * bld / max(tot, bld))))
        elif tot and land and land >= 0.98 * tot: share = 0
        elif u == 1: share = 0
        else: share = 255
        if share == 0 and i in common: share = 255; u = u if u == 7 else 8
        if share == 0 and r[11]: share = 255                              # a year built with no building value: do not call it vacant
        yr = sale_year(r[9])
        recs.append((k[0], k[1], zlib.crc32((r[0] or '').encode()) & 0xffff, ctr[i][0] / KX, ctr[i][1] / KY, ac, tot, share, u, owner_kind(r[1]) if r[1] else 0, owner_state(r[4]),
                     absentee(r[2], r[4]), yr, v1[i], v2[i], vf[i], r1[i], rf[i], (1 if drawn else 0) | (2 if len(ks) > 1 else 0), r[12] if len(r) > 12 else 0, sale_year(r[13]) if len(r) > 13 else 0))
    recs.sort(key=lambda r: (r[0], r[1]))
    cells = sorted({r[0] for r in recs}); ci = {k: i for i, k in enumerate(cells)}
    col = lambda i: [r[i] for r in recs]
    cols = [('cell', '<u2', [ci[x] for x in col(0)]), ('row', '<u2', col(1)), ('hash', '<u2', col(2)), ('lng', '<i4', np.round(np.array(col(3)) * 1e5)), ('lat', '<i4', np.round(np.array(col(4)) * 1e5)),
            ('ac', '<f4', col(5)), ('val', '<u4', np.round(np.array(col(6), float))), ('bld', 'u1', col(7)), ('use', 'u1', col(8)), ('own', 'u1', col(9)), ('st', 'u1', col(10)), ('abs', 'u1', col(11)),
            ('yr', '<u2', col(12)), ('v1', '<u4', col(13)), ('v2', '<u4', col(14)), ('vf', '<u4', col(15)), ('r1', '<u2', col(16)), ('rf', '<u2', col(17)), ('fl', 'u1', col(18)), ('pr', '<u4', np.minimum(np.array(col(19), float), 4e9)), ('py', '<u2', col(20))]
    cols.sort(key=lambda x: -int(x[1][-1])); N = len(recs)
    head = dict(n=N, cells=cells, roads=names, cols=[[k, t.replace('<', '')] for k, t, _ in cols], built=meta['built'])
    hb = json.dumps(head, separators=(',', ':')).encode(); hb += b' ' * (-(len(hb) + 4) % 4)
    body = struct.pack('<I', len(hb)) + hb + b''.join(np.asarray(v).astype(t).tobytes() for _, t, v in cols)
    z = gzip.compress(body, 9, mtime=0); open(os.path.join(OUT, c['dir'] + '.bin'), 'wb').write(z)
    sh = np.array(col(7)); us = np.array(col(8)); pct = lambda m: round(100 * float(np.mean(m)))
    info = dict(dir=c['dir'], county=c['county'], bounds=c['bounds'], n=N, bytes=len(z), built=meta['built'], source=c['source'],
                has=dict(use=pct(us > 0), bld=pct(sh < 255), owner=pct([bool(rows[(r[0], r[1])][1]) for r in recs]), sale=pct(np.array(col(12)) > 0), state=pct(np.array(col(10)) > 0), value=pct(np.array(col(6), float) > 0), price=pct(np.array(col(19), float) > 0)))
    print(c['dir'], N, f'{len(z)/1e6:.1f} MB', 'measured acres', pct(np.array(col(18)) & 1), 'front', int((np.array(col(13)) > 0).sum()), 'corner', int((np.array(col(14)) > 0).sum()), info['has'], flush=True)
    return info


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2:])
