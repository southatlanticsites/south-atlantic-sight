"""City of Greensboro water mains and sewer lines -> data/gso/water and data/gso/sewer (grid cells, like Johnston County).

Self-hosted because the city's server does not answer from many ordinary networks. Run weekly by .github/workflows/data.yml.
Only active, city or neighboring-utility pipes are kept, and only type, diameter, material and year. Anything the city marks
as sensitive is left out, as are private lines, hydrant and service laterals, asset numbers and drawing links.
Usage:  python3 scripts/build_greensboro_utilities.py
"""
import importlib.util, json, os, shutil, sys, time, urllib.parse, urllib.request
import geopandas as gpd
from shapely.geometry import LineString, MultiLineString

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('bj', os.path.join(HERE, 'build_johnston.py'))
bj = importlib.util.module_from_spec(spec); spec.loader.exec_module(bj)
FINAL = os.path.normpath(os.path.join(HERE, '..', 'data', 'gso'))
B = 'https://gis.greensboro-nc.gov/arcgis/rest/services/'
FIELDS = 'Ownership,Diameter,Material,InstallDate,LifeCycle,IsSensitiveData_YN'
JOBS = {
    'sewer': (B + 'WaterResources/SpillResponse_MS/MapServer/13', FIELDS, 25000),
    'water': (B + 'Fire/HydrantMapper_MS/MapServer/11', FIELDS + ',FeatureType,WaterType', 15000),
}


def keep(a):
    return (a.get('LifeCycle') == 'Active' and a.get('IsSensitiveData_YN') != 'Yes' and a.get('Ownership') != 'Private'
            and 'Lateral' not in (a.get('FeatureType') or '') and (a.get('WaterType') or 'Treated') == 'Treated')


def get(url, params):
    err = None
    for attempt in range(4):
        try:
            req = urllib.request.Request(url + '?' + urllib.parse.urlencode(dict(params, f='json')),
                                         headers={'User-Agent': 'Mozilla/5.0 (south-atlantic-sight weekly refresh)'})
            d = json.load(urllib.request.urlopen(req, timeout=120))
            if 'error' in d:
                raise RuntimeError(d['error'])
            return d
        except Exception as e:
            err = e; time.sleep(8 * (attempt + 1))
    raise err


def pull(url, fields):
    ids = sorted(get(url + '/query', {'where': '1=1', 'returnIdsOnly': 'true'})['objectIds'])
    rows, geoms, seen = [], [], 0
    for i in range(0, len(ids), 200):
        d = get(url + '/query', {'objectIds': ','.join(map(str, ids[i:i + 200])), 'outFields': fields, 'outSR': 2264, 'returnGeometry': 'true'})
        for f in d.get('features', []):
            seen += 1
            if not keep(f['attributes']):
                continue
            ps = [p for p in (f.get('geometry') or {}).get('paths', []) if len(p) > 1]
            if ps:
                rows.append(f['attributes']); geoms.append(LineString([q[:2] for q in ps[0]]) if len(ps) == 1 else MultiLineString([[q[:2] for q in p] for p in ps]))
    if seen < 0.97 * len(ids):
        sys.exit('only %d of %d lines came back' % (seen, len(ids)))
    return gpd.GeoDataFrame(rows, geometry=geoms, crs=2264)


def main():
    tmp = FINAL + '.new'
    shutil.rmtree(tmp, ignore_errors=True); os.makedirs(tmp)
    bj.OUT = tmp
    for name, (url, fields, least) in JOBS.items():
        g = pull(url, fields)
        if len(g) < least:
            sys.exit('%s: only %d lines; keeping the previous copy' % (name, len(g)))
        props, index = [], {}

        def code(r):
            d = r.Diameter if r.Diameter == r.Diameter and r.Diameter and 0 < r.Diameter < 97 else None
            y = time.gmtime(r.InstallDate / 1000).tm_year if r.InstallDate == r.InstallDate and r.InstallDate is not None else None
            m = r.Material if isinstance(r.Material, str) and r.Material.strip() and r.Material != 'Unknown' else None
            own = r.Ownership if isinstance(r.Ownership, str) and r.Ownership.strip() not in ('', 'City', 'Unknown') else None
            key = ('Gravity sewer' if name == 'sewer' else 'Water main', int(d) if d and d == int(d) else d, m, y if y and 1880 < y <= time.gmtime().tm_year else None, own)
            if key not in index:
                index[key] = len(props); props.append(list(key))
            return index[key]
        bj.grid(name, g, code, 0.02, 1.0, {'fields': ['Type', 'Diameter (in)', 'Material', 'Year installed', 'Owner if not Greensboro'], 'props': props, 'built': time.strftime('%Y-%m-%d')})
    shutil.rmtree(FINAL, ignore_errors=True); os.rename(tmp, FINAL)


if __name__ == '__main__':
    main()
