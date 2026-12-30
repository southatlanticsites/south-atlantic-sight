"""County parcels -> self-hosted tiles in data/parcels/<county>/. Eleven counties
come straight from the county (county_sources.py); every other county comes from NC OneMap's statewide parcel service.

Why: the live NC OneMap service went to "Token Required" for several days in Dec 2026. A hosted copy keeps
parcels working in the counties Mike works in, and loads from GitHub's CDN.

Layout per county (cell = 0.01 degree square):
  g/<i>_<j>.json   outlines to draw:  [[encoded ring, ...], "<home cell>", <row number>]   (each outline is stored whole, in every
                   cell it touches, so no false lines are drawn at cell edges)
  a/<i>_<j>.json   details for the parcels whose centre is in that cell, same order as the row number:
                   [parcel id, owner, site address, site city, owner mailing, acres, assessed, land, building, last sale (YYYY-MM), use, year built] and, where the
                   county publishes one, [last recorded sale price, its date YYYY-MM]
  big.json         the few very large tracts (lakes, forests), stored once: [rings, home, idx, [west, south, east, north]]
  meta.json        county, bounds, cells, uses, source dates, parcel count
data/parcels/index.json lists the counties built, with bounds.

        python3 scripts/build_parcels.py --county-direct           (only the ones that come straight from the county)
        python3 scripts/build_parcels.py --state                   (only the ones from NC OneMap)
Usage:  python3 scripts/build_parcels.py Johnston [Wake ...]      (county names as NC OneMap spells them)
        python3 scripts/build_parcels.py --regions                 (all counties in COUNTIES below)
Raw pages are cached in $PARCEL_CACHE (default /tmp/parcel_cache) so reruns are quick.
"""
import concurrent.futures as cf
import datetime, json, math, os, re, shutil, sys, time, urllib.parse, urllib.request

from shapely.geometry import shape

import county_sources

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.environ.get('PARCEL_OUT') or os.path.join(HERE, '..', 'data', 'parcels')
CACHE = os.environ.get('PARCEL_CACHE', '/tmp/parcel_cache')
SVC = 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/MapServer/1'
FIELDS = 'objectid,parno,nparno,ownname,siteadd,scity,mailadd,munit,mcity,mstate,mzip,gisacres,parval,landval,improvval,parusedesc,saledate,saledatetx,structyear,transfdate'
CELL = 0.01
PREC = 1e5
SIMPLIFY = 0.000004          # about 0.45 m; below what a screen can show at the deepest zoom
PAGE = 5000
BIG_CELLS = 25

# Wilmington, Triangle, Triad and Fayetteville areas (Mike, 2026-12-14). Add a county here to host it too.
COUNTIES = [
    'New Hanover', 'Brunswick', 'Pender',
    'Wake', 'Durham', 'Orange', 'Chatham', 'Johnston', 'Franklin', 'Granville', 'Harnett', 'Lee', 'Person',
    'Guilford', 'Forsyth', 'Randolph', 'Alamance', 'Davidson', 'Rockingham',
    'Cumberland', 'Hoke', 'Sampson', 'Robeson',
]


def get(params, tries=5):
    url = SVC + '/query?' + urllib.parse.urlencode(params)
    for t in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'south-atlantic-sight data refresh'})
            d = json.load(urllib.request.urlopen(req, timeout=120))
            if 'error' in d:
                raise RuntimeError(d['error'])
            return d
        except Exception as e:
            if t == tries - 1:
                raise
            time.sleep(3 * (t + 1))


def fetch_county(name):
    where = "cntyname='%s'" % name.replace("'", "''")
    total = get({'where': where, 'returnCountOnly': 'true', 'f': 'json'})['count']
    d = os.path.join(CACHE, name.replace(' ', '_'))
    os.makedirs(d, exist_ok=True)

    def page(n):
        fn = os.path.join(d, '%05d.json' % n)
        if os.path.exists(fn):
            return json.load(open(fn))['features']
        r = get({'where': where, 'outFields': FIELDS, 'outSR': 4326, 'geometryPrecision': 6, 'resultOffset': n * PAGE,
                 'resultRecordCount': PAGE, 'orderByFields': 'objectid', 'f': 'geojson'})
        json.dump(r, open(fn + '.tmp', 'w'))
        os.replace(fn + '.tmp', fn)          # never leave a half-written page behind if the run is stopped
        return r['features']
    pages = math.ceil(total / PAGE)
    feats = []
    with cf.ThreadPoolExecutor(3) as ex:
        for fs in ex.map(page, range(pages)):
            feats.extend(fs)
    print(f'{name}: {len(feats)} of {total} parcels downloaded', flush=True)
    if len(feats) < total * 0.98:
        raise SystemExit(f'{name}: only {len(feats)} of {total} parcels came back; not writing')
    return feats, total


def enc(coords):
    out, plat, plng = [], 0, 0
    for lng, lat in coords:
        la, ln = int(round(lat * PREC)), int(round(lng * PREC))
        for v in (la - plat, ln - plng):
            v = ~(v << 1) if v < 0 else (v << 1)
            while v >= 0x20:
                out.append(chr((0x20 | (v & 0x1f)) + 63)); v >>= 5
            out.append(chr(v + 63))
        plat, plng = la, ln
    return ''.join(out)


def clean(v):
    return v.strip() if isinstance(v, str) and v.strip() else None


def ym(ms, txt):
    if isinstance(ms, (int, float)) and ms > -2.1e12 and ms != 0:
        return (datetime.datetime(1970, 1, 1) + datetime.timedelta(milliseconds=ms)).strftime('%Y-%m')
    return clean(txt)


def same_id(v):
    return re.sub(r'-000$', '', v or '')          # the state adds -000 to Guilford's parcel IDs


def earlier(name):
    """Forsyth and New Hanover publish no land use, Forsyth no land/building split, Forsyth and Guilford no city. Those carry forward from the copy being replaced
    (first filled from NC OneMap, Dec 2026) by parcel ID; the value split only while the total is unchanged."""
    d = os.path.join(OUT, name.lower().replace(' ', '_'))
    if (name in county_sources.NAMES and name not in ('Forsyth', 'New Hanover', 'Guilford', 'Pender', 'Brunswick')) or not os.path.exists(os.path.join(d, 'meta.json')):
        return {}
    uses, out = json.load(open(os.path.join(d, 'meta.json')))['uses'], {}
    for fn in os.listdir(os.path.join(d, 'a')):
        for r in json.load(open(os.path.join(d, 'a', fn))):
            out.setdefault(same_id(r[0]), (r[3], uses[r[10]], r[6], r[7], r[8], r[1], r[9], r[11]))
    return out


def build(name, feats):
    before = earlier(name)
    uses, use_ix = [], {}
    cells_g, cells_a = {}, {}
    big, dropped = [], 0
    rows_n = 0
    bnds = [180, 90, -180, -90]
    newest = 0
    for f in feats:
        g = f.get('geometry')
        if not g:
            continue
        try:
            geom = shape(g)
            if geom.is_empty:
                continue
            # Very large tracts (lakes, forests, farms) are stored once per cell they touch, so they get a coarser outline.
            ext = max(geom.bounds[2] - geom.bounds[0], geom.bounds[3] - geom.bounds[1])
            tol = SIMPLIFY if ext < 0.02 else min(0.00006, max(SIMPLIFY, ext * 0.0003))
            geom = geom.simplify(tol, preserve_topology=True)
            if geom.is_empty:
                continue
        except Exception:
            continue
        p = f['properties']
        b = before.get(same_id(p.get('parno')))
        if b and name not in county_sources.NAMES:
            # A county's newest file to the state can drop columns (Orange, Dec 2026: no sale dates or years built). Keep what we had while it still applies.
            if b[6] and not p.get('saledate') and clean(p.get('saledatetx')) in (None, '0') and clean(p.get('ownname')) == b[5]:
                p['saledate'], p['saledatetx'] = None, b[6]
            iv = p.get('improvval')
            if b[7] and not p.get('structyear') and iv and round(iv) == b[4]:
                p['structyear'] = b[7]
        elif b:
            p['scity'], p['parusedesc'] = p.get('scity') or b[0], p.get('parusedesc') or b[1]
            if name == 'Brunswick' and p.get('parval') is None:      # its service has no tax values
                p['parval'], p['landval'], p['improvval'] = b[2], b[3], b[4]
            elif p.get('landval') is None and p.get('improvval') is None and b[2] and p.get('parval') and round(p['parval']) == b[2]:
                p['landval'], p['improvval'] = b[3], b[4]
        polys = list(geom.geoms) if geom.geom_type == 'MultiPolygon' else [geom]
        rings = []
        for pg in polys:
            rings.append(enc(pg.exterior.coords))
            for h in pg.interiors:
                rings.append(enc(h.coords))
        x0, y0, x1, y1 = geom.bounds
        if max(x1 - x0, y1 - y0) > 0.15 and not clean(p.get('ownname')) and not (isinstance(p.get('parval'), (int, float)) and p['parval'] > 0):
            dropped += 1          # a no-data placeholder shape the size of a county, not a parcel
            continue
        bnds = [min(bnds[0], x0), min(bnds[1], y0), max(bnds[2], x1), max(bnds[3], y1)]
        c = geom.representative_point()
        home = '%d_%d' % (math.floor(c.x / CELL), math.floor(c.y / CELL))
        use = clean(p.get('parusedesc'))
        if use not in use_ix:
            use_ix[use] = len(uses); uses.append(use)
        mail = ', '.join(x for x in [clean(p.get('mailadd')), clean(p.get('munit')), clean(p.get('mcity')), clean(p.get('mstate')), clean(p.get('mzip'))] if x)
        a = cells_a.setdefault(home, [])
        idx = len(a)
        sy = p.get('structyear')
        a.append([clean(p.get('parno')) or clean(p.get('nparno')), clean(p.get('ownname')), clean(p.get('siteadd')), clean(p.get('scity')), mail or None,
                  round(p['gisacres'], 2) if isinstance(p.get('gisacres'), (int, float)) else None,
                  round(p['parval']) if isinstance(p.get('parval'), (int, float)) and p['parval'] > 0 else None,
                  round(p['landval']) if isinstance(p.get('landval'), (int, float)) and p['landval'] > 0 else None,
                  round(p['improvval']) if isinstance(p.get('improvval'), (int, float)) and p['improvval'] > 0 else None,
                  ym(p.get('saledate'), p.get('saledatetx')), use_ix[use], sy if isinstance(sy, int) and sy > 1700 else None]
                 + ([round(p['price']), ym(p['pricedate'], None)] if p.get('price') else []))
        t = p.get('transfdate')
        if isinstance(t, (int, float)):
            newest = max(newest, t)
        nx, ny = math.floor(x1 / CELL) - math.floor(x0 / CELL) + 1, math.floor(y1 / CELL) - math.floor(y0 / CELL) + 1
        if nx * ny > BIG_CELLS:     # lakes, forests, big farms: kept once in big.json instead of copied into every cell
            big.append([rings, home, idx, [round(x0, 5), round(y0, 5), round(x1, 5), round(y1, 5)]])
            rows_n += 1
            continue
        entry = [rings, home, idx]
        for i in range(math.floor(x0 / CELL), math.floor(x1 / CELL) + 1):
            for j in range(math.floor(y0 / CELL), math.floor(y1 / CELL) + 1):
                cells_g.setdefault('%d_%d' % (i, j), []).append(entry)
        rows_n += 1
    d = os.path.join(OUT, name.lower().replace(' ', '_'))
    old = os.path.join(d, 'meta.json')
    was = json.load(open(old))['parcels'] if os.path.exists(old) else 0
    if rows_n < was * 0.9:
        raise SystemExit(f'{name}: {rows_n} parcels, down from {was}; keeping the earlier copy')
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(os.path.join(d, 'g')); os.makedirs(os.path.join(d, 'a'))
    size = 0
    for k, v in cells_g.items():
        s = json.dumps(v, separators=(',', ':'), ensure_ascii=False)
        size += len(s.encode()); open(os.path.join(d, 'g', k + '.json'), 'w').write(s)
    asize = 0
    for k, v in cells_a.items():
        s = json.dumps(v, separators=(',', ':'), ensure_ascii=False)
        asize += len(s.encode()); open(os.path.join(d, 'a', k + '.json'), 'w').write(s)
    json.dump(big, open(os.path.join(d, 'big.json'), 'w'), separators=(',', ':'))
    meta = {'county': name, 'big': len(big), 'cell': CELL, 'cells': sorted(cells_g), 'bounds': [round(x, 5) for x in bnds], 'uses': uses, 'parcels': rows_n,
            'stateCopy': datetime.datetime.fromtimestamp(newest / 1000, datetime.timezone.utc).strftime('%Y-%m-%d') if newest else None,
            'source': 'county' if name in county_sources.NAMES else 'state', 'dateLabel': county_sources.DATE_LABEL.get(name, 'Last sale'),
            **({'note': county_sources.NOTE[name]} if name in county_sources.NOTE else {}),
            'built': datetime.date.today().isoformat()}
    json.dump(meta, open(os.path.join(d, 'meta.json'), 'w'), separators=(',', ':'))
    print(f'{name}: {rows_n} parcels, {len(cells_g)} cells, {len(big)} big tracts, {dropped} placeholder dropped, outlines {size / 1e6:.1f} MB, details {asize / 1e6:.1f} MB (before gzip)', flush=True)
    return meta


def write_index():
    out = []
    for d in sorted(os.listdir(OUT)):
        fn = os.path.join(OUT, d, 'meta.json')
        if os.path.exists(fn):
            m = json.load(open(fn))
            out.append({'dir': d, 'county': m['county'], 'bounds': m['bounds'], 'parcels': m['parcels'], 'built': m['built'], 'stateCopy': m['stateCopy'], 'source': m.get('source', 'state')})
    json.dump(out, open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))


FORCE = '--force' in sys.argv


def built_today(name):
    fn = os.path.join(OUT, name.lower().replace(' ', '_'), 'meta.json')
    return os.path.exists(fn) and json.load(open(fn)).get('built') == datetime.date.today().isoformat()


def main(names):
    os.makedirs(OUT, exist_ok=True)
    failed = []
    for n in names:
        if not FORCE and built_today(n):
            print(f'{n}: already built today, skipping', flush=True)
            continue
        try:
            build(n, county_sources.fetch(n, CACHE, fetch_county) if n in county_sources.NAMES else fetch_county(n)[0])
        except SystemExit as e:
            failed.append(n); print(e, flush=True)
        except Exception as e:
            failed.append(n); print(f'{n}: failed ({e})', flush=True)
    write_index()
    if failed:
        print('Not built (kept any earlier copy):', ', '.join(failed))
        sys.exit(1)


if __name__ == '__main__':
    args = [a for a in sys.argv[1:] if a != '--force']
    main(COUNTIES if args == ['--regions'] else county_sources.NAMES if args == ['--county-direct'] else
         [c for c in COUNTIES if c not in county_sources.NAMES] if args == ['--state'] else args)
