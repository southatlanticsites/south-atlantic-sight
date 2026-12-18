"""Statewide traffic volume by road segment for South Atlantic Sight.

Source: NCDOT 2025 AADT Segments and Stations (NCDOT Traffic Survey Group, hosted
on NCDOT's ArcGIS Online account). NCDOT publishes once a year under a new service
name; change SERVICE and YEAR for the next release, then rerun.

Usage:  python3 scripts/build_traffic_segments.py

Writes data/traffic/detail (every counted road and ramp, 0.1-degree cells, used
from zoom 11) and data/traffic/overview (main roads, simplified, 0.5-degree cells,
used when zoomed out). Each entry is [[AADT, trucks a day or null, route class], encoded
polyline, road name]. Road names come from the nearest NCDOT count station on the
same route, because the segment file only has route numbers.
"""
import collections, json, math, os, shutil, time, urllib.parse, urllib.request
from shapely.geometry import LineString, MultiLineString, box
from shapely.ops import linemerge

YEAR = 2025
SERVICE = 'https://services.arcgis.com/NuWFvHYDMVmmxMeM/arcgis/rest/services/NCDOT_2025_AADTandTrafficSegments_gdb/FeatureServer/'
MIN_SEGMENTS = 35000      # refuse to overwrite from a short download
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'data', 'traffic')
PREC = 1e6
RAMP = 8
PREFIX = {'1': 'I-', '2': 'US ', '3': 'NC ', '4': 'SR '}


def pull(layer, fields, geom):
    out, last = [], -1
    while True:
        p = dict(where=f'OBJECTID>{last}', outFields=fields, orderByFields='OBJECTID', resultRecordCount=2000, f='json',
                 outSR=4326, geometryPrecision=6, returnGeometry=str(geom).lower())
        for attempt in range(4):
            try:
                d = json.load(urllib.request.urlopen(SERVICE + f'{layer}/query?' + urllib.parse.urlencode(p), timeout=120))
                if 'error' in d:
                    raise RuntimeError(d['error'])
                break
            except Exception:
                if attempt == 3:
                    raise
                time.sleep(5 * (attempt + 1))
        if not d['features']:
            return out
        out += d['features']
        last = d['features'][-1]['attributes']['OBJECTID']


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


def lines(g):
    if g.is_empty:
        return []
    if isinstance(g, LineString):
        return [g]
    return [p for x in getattr(g, 'geoms', []) for p in lines(x)]


def write(name, feats, cell, tol):
    cells = collections.defaultdict(list)
    for code, road, geom in feats:
        for g in lines(geom.simplify(tol)):
            x0, y0, x1, y1 = g.bounds
            for i in range(math.floor(x0 / cell), math.floor(x1 / cell) + 1):
                for j in range(math.floor(y0 / cell), math.floor(y1 / cell) + 1):
                    bx = box(i * cell, j * cell, (i + 1) * cell, (j + 1) * cell)
                    for p in lines(g if bx.contains(g) else g.intersection(bx)):
                        cells[f'{i}_{j}'].append([code, enc(p.coords), road])
    out = os.path.join(OUT, name)
    shutil.rmtree(out, ignore_errors=True); os.makedirs(out)
    total = 0
    for k, v in cells.items():
        v.sort(key=lambda e: e[0][0])      # busiest roads draw on top
        s = json.dumps(v, separators=(',', ':')); total += len(s)
        open(os.path.join(out, k + '.json'), 'w').write(s)
    json.dump(dict(cell=cell, cells=sorted(cells), year=YEAR, source=f'NCDOT {YEAR} AADT segments', built=time.strftime('%Y-%m-%d')),
              open(os.path.join(out, 'meta.json'), 'w'), separators=(',', ':'))
    print(name, len(feats), 'roads,', len(cells), 'cells,', round(total / 1e6, 1), 'MB')


def main():
    segs = pull(0, 'OBJECTID,RouteID,AADT,AADTT', True)
    stations = pull(1, 'OBJECTID,RouteID,Located_On,Latitude,Longitude', False)
    print(len(segs), 'segments,', len(stations), 'stations')
    if len(segs) < MIN_SEGMENTS:
        raise SystemExit('Too few segments came back; keeping the published copy.')
    by_route, by_number = collections.defaultdict(list), {}
    for s in stations:
        a = s['attributes']
        nm = ' '.join((a['Located_On'] or '').split())
        if nm and a['Latitude'] and a['RouteID']:
            by_route[a['RouteID']].append((a['Longitude'], a['Latitude'], nm))
            by_number.setdefault(a['RouteID'][:8], nm)

    def road(rid, g):
        if rid in by_route:
            m = g.interpolate(0.5, normalized=True)
            nm = min(by_route[rid], key=lambda s: ((s[0] - m.x) * 0.81) ** 2 + (s[1] - m.y) ** 2)[2]
        elif rid[:1] in '123' and rid[:8] in by_number:
            nm = by_number[rid[:8]]
        elif rid[:1] in PREFIX:
            nm = PREFIX[rid[0]] + str(int(rid[3:8]))
        else:
            nm = ''
        if rid[:1] == str(RAMP):
            nm = (nm + ' ramp').strip().capitalize() if not nm else nm + ' ramp'
        return nm

    groups = collections.defaultdict(list)
    for s in segs:
        a = s['attributes']
        if not s.get('geometry') or not a['AADT']:
            continue
        for p in s['geometry']['paths']:
            if len(p) < 2:
                continue
            g = LineString([c[:2] for c in p])
            if g.length:
                groups[(a['RouteID'], int(a['AADT']), a['AADTT'], road(a['RouteID'], g))].append(g)
    feats = []
    for (rid, v, trucks, nm), gs in groups.items():
        g = linemerge(MultiLineString(gs)) if len(gs) > 1 else gs[0]
        feats.append(([v, int(trucks) if trucks else None, int(rid[0])], nm, g))
    write('detail', feats, 0.1, 0.00001)
    write('overview', [f for f in feats if f[0][2] != RAMP and (f[0][2] <= 3 or f[0][0] >= 10000)], 0.5, 0.0006)


if __name__ == '__main__':
    main()
