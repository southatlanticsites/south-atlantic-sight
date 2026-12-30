"""Parcels straight from eleven counties, renamed to the NC OneMap field names that build_parcels.py uses.

Checked 2026-12-23. Wake, Durham, Guilford, Forsyth and New Hanover have public ArcGIS services; Johnston posts a
download every working day. Cumberland, Pender, Hoke, Brunswick and Sampson were added 2026-12-30: Brunswick's service has no tax
values, so those come from NC OneMap; Sampson's is a 2025 copy, so its outlines and owners stay with NC OneMap and only sale dates, prices
and building values are added. js/app.js (COUNTY_LIVE) reads the same services when someone clicks a parcel, so a field
that a county renames has to be changed in both places.
"""
import concurrent.futures as cf
import csv, datetime, io, json, math, os, re, time, urllib.parse, urllib.request, zipfile

UA = {'User-Agent': 'south-atlantic-sight data refresh'}
JOCO = 'https://www.johnstonnc.gov/files/gis/files/'


def txt(*v):
    return ' '.join(' '.join(str(x).split()) for x in v if x not in (None, '')).strip() or None


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def day(v):
    """(ms since 1970, None) for a believable past date; counties have typos such as the year 9999, and 1900 means none."""
    if isinstance(v, (int, float)):
        try:
            v = datetime.datetime(1970, 1, 1) + datetime.timedelta(milliseconds=v)
        except OverflowError:
            return None
    elif isinstance(v, str):
        try:
            v = datetime.datetime.strptime(v[:10], '%Y-%m-%d')
        except ValueError:
            return None
    if v is None or v.year <= 1901 or v > datetime.datetime.now() + datetime.timedelta(days=1):
        return None
    return (v - datetime.datetime(1970, 1, 1)).total_seconds() * 1000


def iso(v):
    """'01/14/2026' or 20210205 -> '2026-01-14' style; anything else is no date"""
    s = str(int(v)) if isinstance(v, float) else str(v or '').strip()
    for fmt in ('%m/%d/%Y', '%Y%m%d'):
        try:
            return datetime.datetime.strptime(s, fmt).strftime('%Y-%m-%d')
        except ValueError:
            pass
    return None


def row(pin, owner, site, city, mail, acres, total, land, bldg, date, use, year, price=None, pdate=None):
    """price / pdate: last recorded sale price and its own date. Under $1,000 is a family or legal transfer, not a sale."""
    y, pr, pd = num(year), num(price), day(pdate)
    return {**({'price': pr, 'pricedate': pd} if pr and pr >= 1000 and pd is not None else {}),
            'parno': txt(pin), 'ownname': txt(owner), 'siteadd': txt(site), 'scity': txt(city), 'mailadd': mail, 'gisacres': num(acres),
            'parval': num(total), 'landval': num(land), 'improvval': num(bldg), 'saledate': day(date), 'parusedesc': txt(use), 'structyear': int(y) if y else None}


def join(*v):
    return ', '.join(x for x in map(txt, v) if x) or None


def wake(p):
    return row(p['PIN_NUM'], p['OWNER'], p['SITE_ADDRESS'], p['CITY_DECODE'], join(p['ADDR1'], p['ADDR2'], p['ADDR3']), p['CALC_AREA'],
               p['TOTAL_VALUE_ASSD'], p['LAND_VAL'], p['BLDG_VAL'], p['SALE_DATE'] or p['DEED_DATE'], p['LAND_CLASS_DECODE'], p['YEAR_BUILT'])


def durham(p):
    return row(p['PIN'], (p['PROPERTY_OWNER'] or '').replace(';', '; '), p['LOCATION_ADDR'], p['PHYADDR_CITY'],
               join(p['OWNER_MAIL_1'], p['OWNER_MAIL_2'], p['OWNER_MAIL_3'], p['OWNER_MAIL_CITY'], p['OWNER_MAIL_STATE'], p['OWNER_MAIL_ZIP']),
               p['CALCULATED_ACRES'], p['TOTAL_PROP_VALUE'], p['TOTAL_LAND_VALUE_ASSESSED'], p['TOTAL_BLDG_VALUE_ASSESSED'], p['DEED_DATE'], p['LAND_CLASS'], None)


def guilford(p):
    return row(p['PIN'], (p['Owner'] or '').replace(';', '; '), p['LOCATION_ADDR'], None, join(p['Mail_Address'], p['Mail_City'], p['Mail_State'], p['Mail_Zip']),
               p['Lot_Size'], p['Total_Assessed'], p['Total_Land_Value'], p['Total_Building_Value'], p['DEED_DATE'], p['Property_Type'], p['YEAR_BUILT'])


def forsyth(p):
    return row(p['PIN'] or p['TAXPIN'], join(p['CURRENTOWNERNAME1'], p['CURRENTOWNERNAME2']), p['PROPERTYADDRESS'], None, join(p['CURRENTOWNERADDRESS'], p['CURRENTOWNERCITYSTZIP']),
               p['CALCULATEDACREAGE'], p['TOTALVALUE'], None, None, p['CURRENTDEEDDATE'], None, p['RESCOMYRBLT'])


def hanover(p):
    return row(p.get('PIN'), p.get('OWN1'), txt(p.get('ADRNO'), p.get('ADRDIR'), p.get('ADRSTR'), p.get('ADRSUF'), p.get('UNITNO')), p.get('CITYNAME'),
               join(p.get('OWNER_ADDR1') or txt(p.get('OWNER_NUM'), p.get('OWNER_DIR'), p.get('OWNER_STREET'), p.get('OWNER_STREETTYPE'), p.get('OWNER_UNITNO')),
                    p.get('OWNER_ADDR2'), p.get('OWNER_ADDR3'), p.get('OWNER_CITY'), p.get('OWNER_STATE'), p.get('OWNER_ZIP')),
               p.get('_ACRES'), p.get('APRTOT'), p.get('APRLAND'), p.get('APRBLDG'), p.get('SALE_DATE'), None, None)


def cumberland(p):
    sales = [(d, v) for d, v in ((p['PKG_SALE_DATE'], p['PKG_SALE_PRICE']), (p['LAND_SALE_DATE'], p['LAND_SALE_PRICE'])) if d and num(v)]
    d, v = max(sales) if sales else (None, None)
    return row(p['PIN'] or p['NAD83_PIN'], (p['OWNER'] or '').replace(';', '; '), p['LOCATION_ADDR'], None, join(p['ADDRESS'], p['CITY'], p['STATE'], p['ZIP']), p['ACREAGE'],
               p['TOTAL_PROP_VALUE'], p['TOTAL_LAND_VALUE_ASSESSED'], p['TOTAL_BLDG_VALUE_ASSESSED'], p['DEED_DATE'], p['LAND_CLASS'], p['YEAR_BUILT'], v, d)


def pender(p):
    return row(p['PIN'], p['NAME'], p['PROPERTY_ADDRESS'], None, join(p['ADDR'], p['CITY'], p['STATE'], p['ZIP']), p['CALCACRES'], p['TOTAL_VALUE'], p['LAND_VALUE'], p['BUILDING_VALUE'],
               p['DATE'], None, None, p['SALE_PRICE'], p['DATE'])


def hoke(p):
    return row(p['TWN_PIN'], join(p['OWNER_NAME'], p['OWNER_NA_1']), p['PHY_ADDRES'], None, join(p['MAILING_AD'], p['MAILING__1'], p['CITY'], p['STATE_OR_C'], p['ZIP_CODE']), p['CAL_ACRES'],
               p['COST_TOTAL'], None, None, iso(p['DEED_DATE']), None, None)


def brunswick(p):
    return row(p['ParcelNumber'], join(p['Name1'], p['Name2']), txt((p['HouseNumber'] or '').lstrip('0'), p['StreetDirection'], p['StreetName'], p['StreetType']), None,
               join(p['Address1'], p['Address2'], p['Address3'], p['City'], p['State'], p['ZipCode']), p['CALCAC'], None, None, None, iso(p['DeedDate']), None, p['ActualYearBuilt'])


SVC = {
    'Cumberland': ('https://gis.co.cumberland.nc.us/server/rest/services/Tax/Parcels/MapServer/0', 'OBJECTID', cumberland,
                   'PIN,NAD83_PIN,OWNER,LOCATION_ADDR,ADDRESS,CITY,STATE,ZIP,ACREAGE,TOTAL_PROP_VALUE,TOTAL_LAND_VALUE_ASSESSED,TOTAL_BLDG_VALUE_ASSESSED,DEED_DATE,LAND_CLASS,YEAR_BUILT,PKG_SALE_DATE,PKG_SALE_PRICE,LAND_SALE_DATE,LAND_SALE_PRICE'),
    'Pender': ('https://gis.pendercountync.gov/arcgis/rest/services/Energov/MapServer/1', 'OBJECTID_1', pender,
               'PIN,NAME,ADDR,CITY,STATE,ZIP,PROPERTY_ADDRESS,DATE,SALE_PRICE,CALCACRES,LAND_VALUE,BUILDING_VALUE,TOTAL_VALUE'),
    'Hoke': ('https://maps.hokecounty.org/server/rest/services/Parcels/MapServer/0', 'OBJECTID', hoke,
             'TWN_PIN,PHY_ADDRES,CAL_ACRES,OWNER_NAME,OWNER_NA_1,MAILING_AD,MAILING__1,CITY,STATE_OR_C,ZIP_CODE,DEED_DATE,COST_TOTAL'),
    'Brunswick': ('https://bcgis.brunswickcountync.gov/arcgis/rest/services/Layers/TaxParcels/MapServer/0', 'OBJECTID_1', brunswick,
                  'ParcelNumber,Name1,Name2,Address1,Address2,Address3,City,State,ZipCode,HouseNumber,StreetName,StreetType,StreetDirection,CALCAC,DeedDate,ActualYearBuilt'),
    'Wake': ('https://maps.wake.gov/arcgis/rest/services/Property/Parcels/MapServer/0', 'OBJECTID', wake,
             'PIN_NUM,OWNER,SITE_ADDRESS,CITY_DECODE,ADDR1,ADDR2,ADDR3,CALC_AREA,TOTAL_VALUE_ASSD,LAND_VAL,BLDG_VAL,SALE_DATE,DEED_DATE,LAND_CLASS_DECODE,YEAR_BUILT'),
    'Durham': ('https://webgis2.durhamnc.gov/server/rest/services/PublicServices/Property/MapServer/4', 'OBJECTID_1', durham,
               'PIN,PROPERTY_OWNER,LOCATION_ADDR,PHYADDR_CITY,OWNER_MAIL_1,OWNER_MAIL_2,OWNER_MAIL_3,OWNER_MAIL_CITY,OWNER_MAIL_STATE,OWNER_MAIL_ZIP,CALCULATED_ACRES,TOTAL_PROP_VALUE,TOTAL_LAND_VALUE_ASSESSED,TOTAL_BLDG_VALUE_ASSESSED,DEED_DATE,LAND_CLASS'),
    'Guilford': ('https://gcgis.guilfordcountync.gov/arcgis/rest/services/GISDV/Parcels/MapServer/0', 'OBJECTID', guilford,
                 'PIN,Owner,LOCATION_ADDR,Mail_Address,Mail_City,Mail_State,Mail_Zip,Lot_Size,Total_Assessed,Total_Land_Value,Total_Building_Value,DEED_DATE,Property_Type,YEAR_BUILT'),
    'Forsyth': ('https://maps.co.forsyth.nc.us/arcgis/rest/services/CAD/CAD_Parcels/MapServer/0', 'OBJECTID', forsyth,
                'PIN,TAXPIN,CURRENTOWNERNAME1,CURRENTOWNERNAME2,PROPERTYADDRESS,CURRENTOWNERADDRESS,CURRENTOWNERCITYSTZIP,CALCULATEDACREAGE,TOTALVALUE,CURRENTDEEDDATE,RESCOMYRBLT'),
    'New Hanover': ('https://gis.nhcgov.com/server/rest/services/Layers/Parcels/MapServer/0', 'OBJECTID', None, 'PID,PIN,ACRES'),
}
OWNERS = 'https://gis.nhcgov.com/server/rest/services/Layers/PropertyOwners/MapServer/0'
OWNER_FIELDS = ('PARID,OWN1,OWNER_NUM,OWNER_DIR,OWNER_STREET,OWNER_STREETTYPE,OWNER_UNITNO,OWNER_ADDR1,OWNER_ADDR2,OWNER_ADDR3,OWNER_CITY,OWNER_STATE,OWNER_ZIP,'
                'ADRNO,ADRDIR,ADRSTR,ADRSUF,UNITNO,CITYNAME,APRTOT,APRLAND,APRBLDG,SALE_DATE')
DATE_LABEL = {'Durham': 'Last deed', 'Guilford': 'Last deed', 'Forsyth': 'Last deed', 'Cumberland': 'Last deed', 'Hoke': 'Last deed', 'Brunswick': 'Last deed', 'Sampson': 'Last deed'}      # the others give a sale date
SAMPSON = 'https://services3.arcgis.com/fM4kjZmPOS4ay2Ff/arcgis/rest/services/Sampson_County_Viewer/FeatureServer/9'
NOTE = {'Brunswick': 'Tax values and land use come from NC OneMap.',
        'Sampson': 'Sale dates, prices and building values come from the county\'s 2025 parcel file, where they still match.'}
NAMES = list(SVC) + ['Johnston', 'Sampson']


def ask(url, params, tries=5):
    body = urllib.parse.urlencode(params)
    for t in range(tries):
        try:
            d = json.load(urllib.request.urlopen(urllib.request.Request(url + '/query?' + body, headers=UA), timeout=120))
            if 'error' in d:
                raise RuntimeError(d['error'])
            return d
        except Exception:
            if t == tries - 1:
                raise
            time.sleep(3 * (t + 1))


def pull(label, url, oid, fields, geom, cache):
    total = ask(url, {'where': '1=1', 'returnCountOnly': 'true', 'f': 'json'})['count']
    d = os.path.join(cache, 'county_' + label.replace(' ', '_') + '_' + datetime.date.today().isoformat())   # never reuse an older day's pages
    os.makedirs(d, exist_ok=True)
    top = json.load(urllib.request.urlopen(urllib.request.Request(url + '?f=json', headers=UA), timeout=120)).get('maxRecordCount') or 1000
    size = min(2000, top)            # Pender, Hoke and Sampson hand out 1,000 at a time

    def page(n):
        fn = os.path.join(d, '%05d.json' % n)
        if os.path.exists(fn):
            return json.load(open(fn))
        p = {'where': '1=1', 'outFields': fields, 'resultOffset': n * size, 'resultRecordCount': size, 'orderByFields': oid}
        p.update({'outSR': 4326, 'geometryPrecision': 6, 'f': 'geojson'} if geom else {'returnGeometry': 'false', 'f': 'json'})
        fs = ask(url, p)['features']
        json.dump(fs, open(fn + '.tmp', 'w')); os.replace(fn + '.tmp', fn)
        return fs
    out = []
    with cf.ThreadPoolExecutor(3) as ex:
        for fs in ex.map(page, range(math.ceil(total / size))):
            out.extend(fs)
    print(f'{label}: {len(out)} of {total} rows from the county', flush=True)
    if len(out) < total * 0.98:
        raise SystemExit(f'{label}: only {len(out)} of {total} rows came back; not writing')
    return out


def johnston():
    import pyproj, shapefile
    from shapely.geometry import shape, mapping
    from shapely.ops import transform

    def get(n):
        return zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(urllib.request.Request(JOCO + n, headers={'User-Agent': 'Mozilla/5.0'}), timeout=300).read()))
    site = {}
    with get('Tax_Assessment_Attributes.zip') as z:
        n = next(x for x in z.namelist() if x.lower().endswith('.csv'))
        for r in csv.DictReader(io.TextIOWrapper(z.open(n), 'utf-8', 'replace')):
            if r.get('STNAME') and r.get('STNO'):
                site.setdefault(r['TAG'], (txt(r['STNO'], r['STSUB'], r['PREDIR'], r['STNAME'], r['SUFFIX'], r['POSTDIR']), r['CITY_1']))
    z = get('TaxParcels.zip')
    part = lambda e: io.BytesIO(z.read(next(x for x in z.namelist() if x.lower().endswith(e))))
    sf = shapefile.Reader(shp=part('.shp'), shx=part('.shx'), dbf=part('.dbf'), encoding='utf-8', encodingErrors='replace')
    to = pyproj.Transformer.from_crs(2264, 4326, always_xy=True).transform
    feats = []
    for sr in sf.iterShapeRecords():
        p = sr.record.as_dict()
        if not sr.shape.points:
            continue
        s, c = site.get(p['TAG'], (None, None))
        d = p['SALES_DATE']
        feats.append({'geometry': mapping(transform(to, shape(sr.shape.__geo_interface__))), 'properties': row(
            p['PIN'], join(p['NAME1'], p['NAME2']), s, c, join(p['ADDRESS1'], p['ADDRESS2'], p['CITY'], p['STATE'], p['ZIPCODE']), p['CALC_ACRG'],
            p['TOT_VALUE'], p['LAND_VALUE'], p['BUILD_VALU'], d.isoformat() if d else None, p['USE_CODE'], p['YEAR_BUILT'])})
    print(f'Johnston: {len(feats)} of {len(sf)} rows from the county, {len(site)} site addresses', flush=True)
    return feats


def dollars(v):
    return sum(float(x) for x in re.findall(r'[\d.]+', (v or '').replace(',', '')))


def sampson(state, cache):
    """NC OneMap outlines, owners and totals, plus what the county's 2025 file adds. A date or price is used only if the owner has not changed since, a building value only if the total has not."""
    same = lambda v: re.sub(r'[^A-Z0-9]', '', (v or '').upper())
    county = {f['attributes']['PIN'].strip(): f['attributes'] for f in pull('Sampson', SAMPSON, 'FID', 'PIN,CURRENT_OW,DATE_RECOR,SALE_PRICE,APPRAISED,TOTAL_TAX_,LIVING_ARE,YEAR_BUILT', False, cache) if (f['attributes']['PIN'] or '').strip()}
    n = [0, 0, 0]
    for f in state:
        p = f['properties']; c = county.get((p.get('parno') or '').strip())
        if not c:
            continue
        n[0] += 1
        if same(c['CURRENT_OW']) and same(c['CURRENT_OW']) == same(p.get('ownname')):
            n[1] += 1; d = day(c['DATE_RECOR']); pr = num(c['SALE_PRICE'])
            if d is not None:
                p['saledate'] = d
                if pr and pr >= 1000:
                    p['price'], p['pricedate'] = pr, d
        t = num(p.get('parval'))
        if t and num(c['TOTAL_TAX_']) and abs(t - num(c['TOTAL_TAX_'])) <= 1:
            b = dollars(c['APPRAISED'])
            if b and b <= t * 1.01:
                n[2] += 1; p['improvval'], p['landval'] = b, max(0, t - b)
            elif not b and not num(c['LIVING_ARE']) and not num(c['YEAR_BUILT']):
                n[2] += 1; p['improvval'], p['landval'] = 0, t
    print(f'Sampson: {n[0]} of {len(state)} matched to the county file; owner unchanged {n[1]}, value split added {n[2]}', flush=True)
    if n[0] < len(state) * 0.85:
        raise SystemExit('Sampson: too few parcels matched; not writing')
    return state


def fetch(name, cache, state=None):
    """state: function that downloads a county from NC OneMap"""
    if name == 'Johnston':
        return johnston()
    if name == 'Sampson':
        return sampson(state(name)[0], cache)
    url, oid, conv, fields = SVC[name]
    rows = pull(name, url, oid, fields, True, cache)
    if name == 'Brunswick':
        out = [{'geometry': f['geometry'], 'properties': conv(f['properties'])} for f in rows]
        try:
            vals = {(f['properties'].get('parno') or '').strip(): f['properties'] for f in state(name)[0]}
        except (Exception, SystemExit) as e:
            print(f'Brunswick: NC OneMap did not answer ({e}); values carry forward from the earlier copy', flush=True); vals = {}
        hit = 0
        for f in out:
            v = vals.get(f['properties']['parno'] or '-')
            if v:
                hit += 1; f['properties'].update({k: v.get(k) for k in ('parval', 'landval', 'improvval', 'parusedesc')})
                f['properties']['siteadd'] = f['properties']['siteadd'] or txt(v.get('siteadd'))
        print(f'Brunswick: NC OneMap values matched to {hit} of {len(out)}', flush=True)
        return out
    if name != 'New Hanover':
        return [{'geometry': f['geometry'], 'properties': conv(f['properties'])} for f in rows]
    own = {}
    for f in pull('New Hanover owners', OWNERS, 'OBJECTID', OWNER_FIELDS, False, cache):
        own.setdefault(f['attributes']['PARID'], f['attributes'])
    hit = 0
    out = []
    for f in rows:
        p = f['properties']; o = own.get(p['PID']) or {}
        hit += bool(o)
        out.append({'geometry': f['geometry'], 'properties': hanover({**o, 'PIN': p['PIN'], '_ACRES': p['ACRES']})})
    print(f'New Hanover: owners matched to {hit} of {len(rows)} outlines', flush=True)
    if hit < len(rows) * 0.9:
        raise SystemExit('New Hanover: too few owners matched; not writing')
    return out
