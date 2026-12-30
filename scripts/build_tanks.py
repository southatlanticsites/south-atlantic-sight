"""Storage tanks and contamination layer: NC DEQ, Division of Waste Management public lists -> data/tanks/ (0.25 degree cells of points).

Usage: python3 scripts/build_tanks.py        (weekly in .github/workflows/data.yml; standard library only)

Row: [lat*1e5, lng*1e5, kind, name, address, city, state ID, status, risk, reported YYYY-MM, closed YYYY-MM, land use restriction, flags, tanks]
kind   o open leak or spill, r closed with a land use restriction, c closed, d dry cleaner, h inactive hazardous site, s federal Superfund list,
       l old landfill, b brownfields program, a facility with tanks in use, f facility whose tanks are closed
flags  1 = home or other non-commercial tank (mostly heating oil). The state's list often names the homeowner, so the name is left out.
       2 = only in the state's older (March 2026) leak list, not in the current one
"""
import collections, concurrent.futures as cf, datetime, json, math, os, re, shutil, sys, time, urllib.parse, urllib.request

ROOT = 'https://services2.arcgis.com/kCu40SDxsCGcuUWO/ArcGIS/rest/services/'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'tanks')
CELL = 0.25
LEAST = {'UST_Incidents': 32000, 'NonUST': 7000, 'RUST': 40000, 'UST_Active_Facilities_Public': 7500, 'UST_Closed_Facilities': 20000, 'DryCleaning_Contaminated': 400,
         'Inactive_Hazardous_Sites': 1700, 'Federal_Remediation_Branch': 60, 'Pre_Regulatory_Landfill_Sites': 500, 'Brownfields_WPDT_view': 900}


def ask(url, tries=5, **p):
    for t in range(tries):
        try:
            d = json.load(urllib.request.urlopen(url + '?' + urllib.parse.urlencode({'f': 'json', **p}), timeout=90))
            if 'error' in d: raise RuntimeError(d['error'])
            return d
        except Exception:
            if t == tries - 1: raise
            time.sleep(4 * (t + 1))


def pull(name):
    u = ROOT + name + '/FeatureServer/0'; m = ask(u); oid = next(f['name'] for f in m['fields'] if f['type'] == 'esriFieldTypeOID')
    n = ask(u + '/query', where='1=1', returnCountOnly='true')['count']; size = min(2000, m['maxRecordCount'])
    page = lambda o: ask(u + '/query', where='1=1', outFields='*', outSR=4326, geometryPrecision=6, orderByFields=oid, resultOffset=o, resultRecordCount=size)['features']
    with cf.ThreadPoolExecutor(4) as ex: rows = [x for p in ex.map(page, range(0, n, size)) for x in p]
    if len(rows) < n * 0.99 or len(rows) < LEAST[name]: raise SystemExit(f'{name}: {len(rows)} of {n} rows, expected at least {LEAST[name]}; keeping the earlier copy')
    e = m.get('editingInfo') or {}; ts = e.get('dataLastEditDate') or e.get('lastEditDate')
    print(name, len(rows), flush=True)
    return rows, datetime.datetime.fromtimestamp(ts / 1000, datetime.timezone.utc).strftime('%Y-%m-%d') if ts else None


t = lambda v: ' '.join(str(v).split()) if v not in (None, '', 'None') else ''
def nice(v):
    """ALL CAPS lists read better in title case; short codes, numbered roads and initials stay as they are"""
    v = t(v)
    if v != v.upper(): return v
    keep = {'NC', 'US', 'SR', 'LLC', 'INC', 'II', 'III', 'IV', 'NE', 'NW', 'SE', 'SW', 'N', 'S', 'E', 'W', 'BP', 'UPS', 'USPS', 'DOT', 'NCDOT', 'UNC', 'CVS', 'ABC', 'EMS', 'VFD', 'CP&L', 'AT&T'}
    return ' '.join(w if w.strip('.,()') in keep or re.search(r'\d', w) and not re.fullmatch(r'\d+(ST|ND|RD|TH)', w) else '-'.join(x.capitalize() for x in w.split('-')) for w in v.split())
ym = lambda ms: datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).strftime('%Y-%m') if isinstance(ms, (int, float)) and 0 < ms < time.time() * 1000 + 864e5 else ''
RISK = {'H': 'High', 'I': 'Intermediate', 'L': 'Low'}
HOME = re.compile(r'\b(RESIDENCE|RESIDENTIAL|RES\.?$|HOME ?OWNER|HEATING OIL)\b', re.I)


def main():
    src = {}; asof = {}
    for n in LEAST: src[n], asof[n] = pull(n)
    rows, skipped = [], collections.Counter()

    def add(f, lat, lng, kind, name, addr, city, sid, status='', risk='', rep='', closed='', lur='', flags=0, tanks=0):
        g = f.get('geometry') or {}; x, y = g.get('x'), g.get('y')
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)) or not (-84.5 < x < -75.3 and 33.7 < y < 36.7): x, y = lng, lat
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)) or not (-84.5 < x < -75.3 and 33.7 < y < 36.7): skipped[kind] += 1; return
        rows.append([round(y * 1e5), round(x * 1e5), kind, '' if flags & 1 else nice(name), nice(addr), nice(city), t(sid), t(status), risk, rep, closed, lur, flags, tanks])

    def leak(f, a, sid, name, city, comm, use, closed, status, risk, lur, gone, rep, extra=0):
        if status == 'Cancelled': return
        home = bool((re.match('NON', comm, re.I) and use in ('', 'Residential')) or HOME.search(t(name)))
        restricted = bool(lur) and not gone
        kind = 'o' if status == 'Open' else 'r' if restricted else 'c'
        add(f, a.get('Lat_Dec', a.get('LatDec')), a.get('Long_Dec', a.get('LongDec')), kind, name, a.get('Address'), city, sid, '', RISK.get(risk, ''), ym(rep), ym(closed), lur if restricted else '', extra | home)
    lur = lambda v: re.sub(r'^\w - ', '', t(v)).replace('Both', 'Soil and groundwater')
    for n in ('UST_Incidents', 'NonUST'):
        for f in src[n]:
            a = f['attributes']
            leak(f, a, a['UST_'] or a['Incident_Number'], a['Incident_Name'], a['City'], t(a['Commercial']), t(a['Operation_Type']), a['Close_Out'], t(a['Status']), t(a['Current_Risk']), lur(a['LUR_State']), a.get('LUR_Rescinded'), a['Reported'])
    # the current list leaves out some leaks that the state's March 2026 list has; add those unless the same place is already here
    ids = {r[6] for r in rows}; spot = {(r[0] // 40, r[1] // 40) for r in rows}; key = lambda ad, c: re.sub(r'[^A-Z0-9]', '', (t(ad) + t(c)).upper()); adr = {key(r[4], r[5]) for r in rows if r[4]}
    code = {'S': 'Soil', 'G': 'Groundwater', 'B': 'Soil and groundwater'}; old = 0
    for f in src['RUST']:
        a = f['attributes']; la, lo = a['LatDec'], a['LongDec']
        if t(a['USTNum']) in ids or not la or not lo or key(a['Address'], a['CityTown']) in adr: continue
        i, j = round(la * 1e5) // 40, round(lo * 1e5) // 40
        if any((i + x, j + y) in spot for x in (-1, 0, 1) for y in (-1, 0, 1)): continue
        L = t(a['LUR_State']); L = code.get(L[:1].upper(), '') if L else ''
        n0 = len(rows); leak(f, a, a['USTNum'], a['IncidentName'], a['CityTown'], t(a['Comm']), '', a['CloseOut'], t(a['IncStat']), t(a['ConfRisk'])[:1].upper(), L, a.get('LUR_Resc'), a['DateReported'], 2); old += len(rows) - n0
    for f in src['DryCleaning_Contaminated']:
        a = f['attributes']; add(f, None, None, 'd', a['Site_Name'], a['Site_Addr'], '', a['Site_ID'], 'No further action' if t(a['Status']) == 'NFA' else a['Status'])
    for f in src['Inactive_Hazardous_Sites']:
        a = f['attributes']; add(f, a['LATITUDE'], a['LONGITUDE'], 'h', a['SITENAME'], a['SITEADDR'], a['SITECITY'], a['EPAID'], lur='On record' if t(a['Land_Use_R']) == 'TRUE' else '')
    for f in src['Federal_Remediation_Branch']:
        a = f['attributes']; add(f, a['LATITUDE'], a['LONGITUDE'], 's', a['SITE_NAME'], a['SITE_ADD'], a['SITE_CITY'], a['SITE_ID'], a['OVERSITE_P'])
    for f in src['Pre_Regulatory_Landfill_Sites']:
        a = f['attributes']; add(f, a['LATITUDE'], a['LONGITUDE'], 'l', a['SITENAME'], a['SITEADDR'], a['SITECITY'], a['EPAID'], a['STATUS'], lur='On record' if t(a['NFA_RESTRI']) == 'TRUE' else '')
    for f in src['Brownfields_WPDT_view']:
        a = f['attributes']; add(f, None, None, 'b', a['BF_Name'], a['Address'], a['City'], a['BF_Number'])
    for n, k in (('UST_Active_Facilities_Public', 'a'), ('UST_Closed_Facilities', 'f')):
        for f in src[n]:
            a = f['attributes']; add(f, a['FACILLATDEC'], a['FACILLONGDEC'], k, a['FACILNAME'], a['FACILADDRESS'], a['FACILCITY'], a['FACILID'], tanks=sum(int(a[c] or 0) for c in ('NUMREGTANKS', 'NUMNONREGTANKS', 'NUMNONREGNONCOMTANKS')), flags=1 if HOME.search(t(a['FACILNAME'])) else 0)
    cells = collections.defaultdict(list)
    for r in rows: cells[f'{math.floor(r[1] / 1e5 / CELL)}_{math.floor(r[0] / 1e5 / CELL)}'].append(r)
    tmp = OUT + '.new'; shutil.rmtree(tmp, ignore_errors=True); os.makedirs(tmp); size = 0
    for k, v in cells.items():
        s = json.dumps(sorted(v, key=str), separators=(',', ':'), ensure_ascii=False); size += len(s); open(os.path.join(tmp, k + '.json'), 'w').write(s)
    kinds = collections.Counter(r[2] for r in rows)
    json.dump({'cell': CELL, 'cells': sorted(cells), 'built': datetime.date.today().isoformat(), 'asOf': asof, 'counts': kinds, 'homes': sum(r[12] & 1 for r in rows), 'fromOlderList': old, 'noLocation': dict(skipped)},
              open(os.path.join(tmp, 'meta.json'), 'w'), separators=(',', ':'))
    shutil.rmtree(OUT, ignore_errors=True); os.rename(tmp, OUT)
    print(len(rows), 'sites,', len(cells), 'cells,', round(size / 1e6, 1), 'MB;', dict(kinds), 'homes', sum(r[12] & 1 for r in rows), 'older list', old, 'no usable location', dict(skipped), 'as of', asof)


if __name__ == '__main__': main()
