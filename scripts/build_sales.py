"""Recorded sales from 19 counties' own public records -> one small binary file per county, for South Atlantic Sites admins and brokers.

Usage:  python3 scripts/build_sales.py <folder of the south-atlantic-sight-parcels repo> [county dir ...]
        SALES_OUT  = where to write (default /tmp/sales)      SALES_PREV = last run's files, for the running history and as the fallback

NEVER commit what this writes. Both repos are public and clients must not be able to load it (Mike, 2026-12-30).
.github/workflows/sales.yml puts it in the private storage bucket under _staff/sales/, which cloudflare/_worker.js hands only to admins and active brokers.
Logs are public too: print counts only, never a sale.

Each sale is tied to a row of the hosted parcel copy (cell, row, hash of the parcel ID), the same way build_finder.py does it, so owner and address are
looked up there and not repeated here. File layout is the same as build_finder.py: 4-byte header length, JSON header, columns, gzipped.
Most counties publish only the latest sale of a parcel. hist/<county>.json.gz keeps every sale ever seen, so older ones stay when a newer one replaces them.
"""
import collections, concurrent.futures as cf, csv, datetime, glob, gzip, io, json, math, os, re, struct, sys, time, urllib.parse, urllib.request, zipfile, zlib
import numpy as np, shapely
from shapely import Polygon

HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
from build_finder import KX, KY, USES, decode, owner_kind, use_of
from county_sources import JOCO, SAMPSON, SVC, UA, num

OUT = os.environ.get('SALES_OUT', '/tmp/sales'); PREV = os.environ.get('SALES_PREV', '')
D0 = datetime.date(1900, 1, 1); TODAY = datetime.date.today(); FIRST = datetime.date(1950, 1, 1)
STAMPS_FROM = datetime.date(1992, 1, 1)      # the deed tax has been $2 per $1,000 since August 1991; before that the sum would be wrong

# flags
MULTI, FAMILY, GOV, FORCED, COUNTY, DEED, PRICE, STAMPS, BUILT, GUESS, QUAL, MEASURED, UNSURE, PART = (1 << i for i in range(14))
# The state's reason codes, as Forsyth County spells them out in its sales file. D (outside the study dates) and B (building not in the tax value yet) are not
# about the sale being unfair, so they are not flagged.
CODES = {'A': MULTI, 'E': FAMILY, 'I': GOV, 'J': GOV, 'K': GOV, 'P': FORCED, **{c: COUNTY for c in 'CFGORSX'}}


def code(c):
    c = str(c or '').strip().upper()
    return QUAL if c == 'Q' else CODES.get(c, 0)


def day(v):
    """days since 1900 for a believable date, else None"""
    d = None
    if isinstance(v, (int, float)):
        if v == 0: return None
        if v > 1e9 or v < 0:
            try: d = (datetime.datetime(1970, 1, 1) + datetime.timedelta(milliseconds=v)).date()
            except OverflowError: return None
        else: v = str(int(v))
    if d is None:
        s = str(v or '').strip()
        m = re.match(r'(\d{4})-(\d\d?)-(\d\d?)', s) or re.match(r'(\d{4})(\d\d)(\d\d)$', s)
        if m: y, mo, da = map(int, m.groups())
        else:
            m = re.match(r'(\d\d?)/(\d\d?)/(\d{4})', s)
            if not m: return None
            mo, da, y = map(int, m.groups())
        try: d = datetime.date(y, mo or 1, da or 1)
        except ValueError: return None
    return (d - D0).days if FIRST <= d <= TODAY else None


def money(v):
    return num(str(v).replace('$', '').replace(',', '').strip()) if v is not None else None


def intp(v):
    s = re.sub(r'^0+', '', str(v or '').strip())
    return int(s) if s.isdigit() and int(s) < 65536 else 0


def sale(pid, date, price, st=0, fl=0, bk=None, pg=None, use=None, tot=None):
    """st: 1 = land only when it sold, 2 = with a building, 0 = not said. tot: what the whole deed sold for, from its tax stamps"""
    d, p = day(date), money(price); pid = str(pid or '').strip()
    return dict(pid=pid, d=d, p=round(p), st=st, fl=fl, bk=intp(bk), pg=intp(pg), use=use, tot=round(money(tot) or 0)) if pid and d is not None and p and 1000 <= p < 4e9 else None


# ---------------------------------------------------------------- reading a county's server
def ask(url, params, tries=6):
    body = urllib.parse.urlencode({**params, 'f': 'json'}).encode()
    for t in range(tries):
        try:
            d = json.load(urllib.request.urlopen(urllib.request.Request(url + '/query', data=body, headers=UA), timeout=150))
            if 'error' in d: raise RuntimeError(str(d['error'])[:200])
            return d
        except Exception:
            if t == tries - 1: raise
            time.sleep(4 * (t + 1))


def meta(url):
    for t in range(5):
        try:
            d = json.load(urllib.request.urlopen(urllib.request.Request(url + '?f=json', headers=UA), timeout=90))
            if 'error' in d: raise RuntimeError(str(d['error'])[:200])
            return d
        except Exception:
            if t == 4: raise
            time.sleep(4 * (t + 1))


def pull(url, fields, where='1=1', threads=3):
    m = meta(url); oid = next(f['name'] for f in m['fields'] if f['type'] == 'esriFieldTypeOID'); size = min(2000, m.get('maxRecordCount') or 1000)
    total = ask(url, {'where': where, 'returnCountOnly': 'true'})['count']
    page = lambda n: [f['attributes'] for f in ask(url, {'where': where, 'outFields': fields, 'returnGeometry': 'false', 'resultOffset': n * size, 'resultRecordCount': size, 'orderByFields': oid})['features']]
    out = []
    with cf.ThreadPoolExecutor(threads) as ex:
        for r in ex.map(page, range(math.ceil(total / size))): out.extend(r)
    if len(out) < total * 0.98: raise RuntimeError(f'only {len(out)} of {total} rows came back')
    return out


def slots(p, pin, bk='DEED_BOOK', pg='DEED_PAGE', stamps='REVENUE_STAMPS'):
    """Durham, Guilford and Cumberland run the same tax system: a package sale (land and building), a land sale, and the tax stamps on the last deed."""
    on = day(p.get('DEED_DATE')); ref = lambda d: (p.get(bk), p.get(pg), None, (money(p.get(stamps)) or 0) * 500 if on >= (STAMPS_FROM - D0).days else 0) if on is not None and day(d) is not None and abs(day(d) - on) <= 5 else (None, None)
    a = sale(pin, p['PKG_SALE_DATE'], p['PKG_SALE_PRICE'], 2, 0, *ref(p['PKG_SALE_DATE'])); b = sale(pin, p['LAND_SALE_DATE'], p['LAND_SALE_PRICE'], 1, 0, *ref(p['LAND_SALE_DATE']))
    if a and b and a['d'] == b['d']: b = None
    out = [x for x in (a, b) if x]
    return out + stamped(pin, p.get('DEED_DATE'), p.get(stamps), p.get(bk), p.get(pg), out)


def stamped(pin, date, stamps, bk, pg, have=()):
    s = money(stamps); d = day(date)
    if not s or d is None or d < (STAMPS_FROM - D0).days or any(abs(x['d'] - d) <= 45 for x in have): return []
    x = sale(pin, date, s * 500, 0, STAMPS, bk, pg, None, s * 500)
    return [x] if x else []


# ---------------------------------------------------------------- the counties
def wake():
    good = {}
    try:                                         # sales the county's appraisers reviewed and accepted, last 24 months
        import openpyxl
        b = urllib.request.urlopen(urllib.request.Request('https://services.wake.gov/realdata_extracts/Qualified_Sales_Past_24Months.xlsx', headers={'User-Agent': 'Mozilla/5.0'}), timeout=300).read()
        it = openpyxl.load_workbook(io.BytesIO(b), read_only=True).worksheets[0].iter_rows(values_only=True); h = None
        for r in it:
            if h is None:
                n = [re.sub(r'[^a-z]', '', str(x or '').lower()) for x in r]
                i = next((k for k, x in enumerate(n) if x in ('realestateid', 'reid', 'realestateidnumber')), None); j = next((k for k, x in enumerate(n) if 'sale' in x and 'price' in x), None)
                if i is not None and j is not None: h = (i, j)
                continue
            if r[h[0]] and r[h[1]]: good[str(r[h[0]]).strip().zfill(7)] = round(money(r[h[1]]) or 0)
        print('Wake: reviewed sales listed by the county:', len(good), flush=True)
    except Exception as e:
        print('Wake: the reviewed-sales file did not load:', type(e).__name__, flush=True)
    for p in pull(SVC['Wake'][0], 'PIN_NUM,REID,TOTSALPRICE,SALE_DATE,DEED_DATE,DEED_BOOK,DEED_PAGE', 'TOTSALPRICE>=1000'):
        same = day(p['SALE_DATE']) is not None and day(p['DEED_DATE']) is not None and abs(day(p['SALE_DATE']) - day(p['DEED_DATE'])) <= 5
        ok = good.get(str(p['REID'] or '').strip().zfill(7)) == round(p['TOTSALPRICE'])
        yield sale(p['PIN_NUM'], p['SALE_DATE'], p['TOTSALPRICE'], 0, QUAL if ok else 0, *((p['DEED_BOOK'], p['DEED_PAGE']) if same else (None, None)))


def durham():
    for p in pull(SVC['Durham'][0], 'PIN,DEED_DATE,DEED_BOOK,DEED_PAGE,REVENUE_STAMPS,PKG_SALE_DATE,PKG_SALE_PRICE,LAND_SALE_DATE,LAND_SALE_PRICE'): yield from slots(p, p['PIN'])


def guilford():
    u = 'https://gcgis.guilfordcountync.gov/arcgis/rest/services/GC_Cadastral_Current/Parcels_Ownership/FeatureServer/0'
    for p in pull(u, 'PIN,DEED_DATE,DEED_BOOK,DEED_PAGE,REVENUE_STAMPS,PKG_SALE_DATE,PKG_SALE_PRICE,LAND_SALE_DATE,LAND_SALE_PRICE'): yield from slots(p, p['PIN'])


def cumberland():
    for p in pull(SVC['Cumberland'][0], 'PIN,NAD83_PIN,DEED_DATE,DEED_BOOK,DEED_PAGE,REVENUE_STAMPS,PKG_SALE_DATE,PKG_SALE_PRICE,LAND_SALE_DATE,LAND_SALE_PRICE'): yield from slots(p, p['PIN'] or p['NAD83_PIN'])


def forsyth():
    # reviewed home sales since 2021, with the county's reason when one is not a fair market sale
    seen = {}
    for p in pull('https://maps.co.forsyth.nc.us/arcgis/rest/services/Tax/SalesApp/MapServer/0', 'XFER_PIN,XFER_QUALCODE,XFER_DQCODE,XFER_XFERDATE,XFER_SALEPRICE,XFER_BOOK,XFER_PAGE'):
        dq = (p['XFER_QUALCODE'] or '').strip() == 'DQ'
        x = sale(p['XFER_PIN'], p['XFER_XFERDATE'], p['XFER_SALEPRICE'], 0, (code(p['XFER_DQCODE']) or (0 if (p['XFER_DQCODE'] or '').strip() in ('D', 'B', '$') else FORCED if (p['XFER_DQCODE'] or '').strip() in ('1', '2', 'Z', 'Y') else COUNTY)) if dq else QUAL, p['XFER_BOOK'], p['XFER_PAGE'])
        if x: seen.setdefault(x['pid'], []).append(x); yield x
    # LASTQUALIFIEDSALEPRICE has no date of its own, so the price comes from the stamps on the current deed
    for p in pull(SVC['Forsyth'][0], 'PIN,TAXPIN,CURRENTDEEDDATE,CURRENTDEEDSTAMPS,CURRENTDEEDBKPG,LASTQUALIFIEDSALEPRICE', 'CURRENTDEEDSTAMPS>=2'):
        pin = (p['PIN'] or p['TAXPIN'] or '').strip(); bp = re.findall(r'\d+', str(p['CURRENTDEEDBKPG'] or '')) + [None, None]
        for x in stamped(pin, p['CURRENTDEEDDATE'], p['CURRENTDEEDSTAMPS'], bp[0], bp[1], seen.get(pin, ())):
            if p['LASTQUALIFIEDSALEPRICE'] and abs(p['LASTQUALIFIEDSALEPRICE'] - x['p']) <= 600: x['p'] = round(p['LASTQUALIFIEDSALEPRICE']); x['fl'] |= QUAL
            yield x


ODD = {'EA', 'ROW', 'QC', 'TD', 'TR', 'CD', 'DC', 'ED', 'LP', 'SP', 'AF', 'OB', 'SA', 'LW', 'M', '**'}      # easements, rights of way, quitclaims, trustee and commissioner deeds, wills
def new_hanover():
    for p in pull('https://gis.nhcgov.com/server/rest/services/Layers/PropertyOwners/MapServer/0', 'MAPID,SALE_DATE,SALE_PRICE,SALE_INSTRUMENT,SALE_BOOK,SALE_PAGE', "SALE_PRICE<>'0'", 2):
        yield sale(p['MAPID'], p['SALE_DATE'], p['SALE_PRICE'], 0, DEED if (p['SALE_INSTRUMENT'] or '').strip() in ODD else 0, p['SALE_BOOK'], p['SALE_PAGE'])


def johnston():
    z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(urllib.request.Request(JOCO + 'Tax_Assessment_Attributes.zip', headers={'User-Agent': 'Mozilla/5.0'}), timeout=300).read())); q = collections.Counter()
    for p in csv.DictReader(io.TextIOWrapper(z.open(next(x for x in z.namelist() if x.lower().endswith('.csv'))), 'utf-8', 'replace')):
        x = sale(p['PIN'], p['SALES_DATE'], p['SALES_PRIC'], 0, code(p['QUALIFIED']), p['DEEDBOOK'], p['DEEDPAGE'])
        if x: q[p['QUALIFIED']] += 1; yield x
    print('Johnston: codes on priced sales', dict(q.most_common(30)), flush=True)


def pender():
    for p in pull(SVC['Pender'][0], 'PIN,DATE,SALE_PRICE,DEED_BOOK,DEED_PAGE', 'SALE_PRICE>=1000'): yield sale(p['PIN'], p['DATE'], p['SALE_PRICE'], 0, 0, p['DEED_BOOK'], p['DEED_PAGE'])


def sampson():
    for p in pull(SAMPSON, 'PIN,DATE_RECOR,SALE_PRICE,BK_PG', 'SALE_PRICE>=1000'):
        bp = re.findall(r'\d+', str(p['BK_PG'] or '')) + [None, None]; yield sale(p['PIN'], p['DATE_RECOR'], p['SALE_PRICE'], 0, 0, bp[0], bp[1])


def orange():
    for p in pull('https://gis.orangecountync.gov/arcgis/rest/services/WebParcelService/MapServer/0', 'PIN,DATESOLD,TAXSTAMPS,DEEDREF', 'TAXSTAMPS>=2'):
        bp = re.findall(r'\d+', str(p['DEEDREF'] or '')) + [None, None]; yield from stamped(p['PIN'], p['DATESOLD'], p['TAXSTAMPS'], bp[0], bp[1])


same = lambda a, b: owner_kind(a) == 0 == owner_kind(b) and bool(set(sur(a)) & set(sur(b)))
def sur(n):
    """surnames in 'SMITH, JOHN A;SMITH, MARY' or 'SMITH JOHN A & MARY'"""
    return [w[0] for w in (re.findall(r"[A-Z'-]+", x) for x in str(n or '').upper().split(';')) if w and len(w[0]) > 2 and w[0] not in ('HEIRS', 'ESTATE', 'THE')]


def chatham():
    odd = re.compile('QUIT|NON-WARR|TRUSTEE|COMMISSIONER|GUARDIAN|CORRECTION|COMBINE|SPLIT')
    for p in pull('https://gisservices.chathamcountync.gov/opendataagol/rest/services/Cadastral/Chatham_PropertySales/MapServer/0', 'parcel_number,date_of_sale,gross_selling_price,valid_sale_flag,reason,sale_type_desc,vacant_land_yn,grantor_1,grantor_2,current_owners,py_use_code,stamps', 'gross_selling_price>=1000'):
        bad = p['valid_sale_flag'] == 'N'; r = (p['reason'] or '').strip(); fl = (code(r) or (0 if r in ('D', 'B') else COUNTY)) & ~QUAL if bad else QUAL if p['valid_sale_flag'] == 'Y' else 0
        if odd.search(p['sale_type_desc'] or ''): fl |= DEED
        if any(same(g, p['current_owners']) for g in (p['grantor_1'], p['grantor_2']) if g): fl |= FAMILY
        v = p['vacant_land_yn']
        yield sale(p['parcel_number'], p['date_of_sale'], p['gross_selling_price'], 1 if v == 'Y' else 2 if v == 'N' else 0, fl, use={'C': 3, 'I': 4, 'F': 6}.get((p['py_use_code'] or '').strip()), tot=(money(p['stamps']) or 0) * 500)


def vac(v):
    return {'V': 1, 'I': 2}.get(str(v or '').strip().upper(), 0)


def davidson():
    f = ['PIN'] + [k + str(i) for i in range(1, 6) for k in ('SaleMonth', 'SaleYear', 'QualifiedCode', 'VacantOrImproved', 'SalePrice', 'DeedBook', 'DeedPage')]
    for p in pull('https://webgis.co.davidson.nc.us/arcgis/rest/services/Parcels/MapServer/0', ','.join(f)):
        for i in map(str, range(1, 6)):
            if p['SaleYear' + i]: yield sale(p['PIN'], '%04d-%02d-01' % (int(p['SaleYear' + i]), min(12, max(1, int(p['SaleMonth' + i] or 1)))), p['SalePrice' + i], vac(p['VacantOrImproved' + i]), code(p['QualifiedCode' + i]), p['DeedBook' + i], p['DeedPage' + i])


def harnett():
    for p in pull('https://gis.harnett.org/arcgis/rest/services/Tax/Parcels/MapServer/0', 'PIN,SaleMonth,SaleYear,SalePrice,QualifiedCode,SaleVacantOrImproved,DeedBook,DeedPage', 'SalePrice>=1000'):
        if p['SaleYear']: yield sale(p['PIN'], '%04d-%02d-01' % (int(p['SaleYear']), min(12, max(1, int(p['SaleMonth'] or 1)))), p['SalePrice'], vac(p['SaleVacantOrImproved']), code(p['QualifiedCode']), p['DeedBook'], p['DeedPage'])


def person():
    for p in pull('https://gis.personcountync.gov/arcgis/rest/services/Tax/BitekParcelInfo/MapServer/1', 'PIN,Sale_Price,Sale_Date,Sales_Code,DeedBook,DeedPage,Property_Class,Assessing_Use_Description', 'Sale_Price>=1000'):
        c, u = p['Property_Class'] or '', p['Assessing_Use_Description'] or ''
        yield sale(p['PIN'], p['Sale_Date'], p['Sale_Price'], 0, code(p['Sales_Code']), p['DeedBook'], p['DeedPage'], 3 if 'Commercial' in c else 4 if 'Industrial' in c else 1 if u == 'Vacant' else 2 if u == 'Dwelling' else None)


def rockingham():
    for p in pull('https://services2.arcgis.com/6ceReeeoWYqSyV5I/arcgis/rest/services/Tax_gdb/FeatureServer/2', 'PIN,DateSold,SalesAmount,QualifyCode,DeedBook,DeedPage', 'SalesAmount>=1000'): yield sale(p['PIN'], p['DateSold'], p['SalesAmount'], 0, code(p['QualifyCode']), p['DeedBook'], p['DeedPage'])


def granville():
    for p in pull('https://services8.arcgis.com/dT3Tew5pivPd2bWH/arcgis/rest/services/Granville_Service/FeatureServer/8', 'MAPN,DeedDate,SalePrice,DeedBookPage', 'SalePrice>=1000'):
        bp = re.findall(r'\d+', str(p['DeedBookPage'] or '')) + [None, None]; yield sale(p['MAPN'], p['DeedDate'], p['SalePrice'], 0, 0, bp[0], bp[1])


def franklin():
    u = 'https://franklincountymaps.net/arcgis/rest/services/OperationalLayers/MapServer/'; good = {}
    for l in meta(u[:-1])['layers']:
        if re.match(r'20\d\d Qualified Sales', l['name']):
            for p in pull(u + str(l['id']), 'PIN,PRICE,SALEDT', threads=1):
                x = sale(p['PIN'], p['SALEDT'], p['PRICE'], 0, QUAL)
                if x: good.setdefault(x['pid'], []).append(x); yield x
    for p in pull(u + '0', 'PIN,PRICE,SALEDT,CLASS,DeedBook,DeedPage', 'PRICE>=1000', 1):
        c = (p['CLASS'] or '').strip()
        x = sale(p['PIN'], p['SALEDT'], p['PRICE'], 0, 0, p['DeedBook'], p['DeedPage'], {'D': 2, 'LWMH': 2, 'MHP': 2, 'CAMP': 2, 'V': 1, 'C': 3, 'I': 4, 'A': 5, 'E': 7, 'HOA': 7}.get(c))
        if x and any(abs(g['d'] - x['d']) <= 3 and g['p'] == x['p'] for g in good.get(x['pid'], ())): x['fl'] |= QUAL
        yield x


def lee():
    u = 'https://lee-arcgis.leecountync.gov/arcgis/rest/services/Sales/Sales/MapServer/'
    for l in meta(u[:-1])['layers']:
        q = l['name'].lower().startswith('qsales')
        if not q and not l['name'].upper().startswith('ALLSALES'): continue
        names = {f['name'].upper(): f['name'] for f in meta(u + str(l['id']))['fields']}; g = lambda p, k: p.get(names.get(k, ''))
        rows = pull(u + str(l['id']), ','.join(names[k] for k in ('PIN', 'PRICE', 'SALEDT', 'BOOK', 'PAGE', 'DWEL_SFLA') if k in names), threads=1)
        for p in rows:
            yield sale(re.sub(r'\D', '', str(g(p, 'PIN') or '')), g(p, 'SALEDT'), g(p, 'PRICE'), 0, QUAL if q else 0, g(p, 'BOOK'), g(p, 'PAGE'), 2 if num(g(p, 'DWEL_SFLA')) else None)


def alamance():
    u = 'https://apps.alamance-nc.com/arcgis/rest/services/Tax/Sales_History/FeatureServer/'
    pin = {str(p['AKPAR_']).strip(): str(p['GPIN'] or '').strip() for p in pull(u + '0', 'AKPAR_,GPIN') if p['AKPAR_']}; by = collections.defaultdict(list)
    for p in pull(u + '2', 'WSPAR,DATE_SOLD,SALE_AMOUNT,NAME,WSQFCD,AMCOD3,BOOK,PAGE'):
        if day(p['DATE_SOLD']) is not None: by[str(p['WSPAR']).strip()].append(p)
    for k, ps in by.items():                     # each transfer names the buyer, so the seller is whoever bought last time
        ps.sort(key=lambda p: day(p['DATE_SOLD']))
        for i, p in enumerate(ps):
            fl = code(p['WSQFCD'])
            if i and same(ps[i - 1]['NAME'], p['NAME']): fl |= FAMILY
            yield sale(pin.get(k), p['DATE_SOLD'], p['SALE_AMOUNT'], 0, fl, p['BOOK'], p['PAGE'])


COUNTIES = {f.__name__: f for f in (wake, durham, guilford, forsyth, johnston, cumberland, new_hanover, pender, sampson, orange, chatham, franklin, granville, harnett, lee, person, alamance, davidson, rockingham)}
NOTE = {'durham': 'Prices start in 2012; older ones are worked out from the tax stamps on the deed.', 'forsyth': 'Most prices are worked out from the tax stamps on the deed.', 'orange': 'Prices are worked out from the tax stamps on the deed.',
        'sampson': 'From the county\'s 2025 file: no 2026 sales.', 'lee': 'Most 2024 sales are missing from the county\'s files.'}


# ---------------------------------------------------------------- tie sales to the hosted parcels
norm = lambda s: re.sub(r'[^A-Z0-9]', '', str(s or '').upper())
def load(src, c):
    d = os.path.join(src, c['dir']); m = json.load(open(d + '/meta.json')); rows, byid = {}, {}
    for f in glob.glob(d + '/a/*.json'):
        k = os.path.basename(f)[:-5]
        for i, r in enumerate(json.load(open(f))):
            rows[(k, i)] = r; n = norm(r[0])
            if n: byid.setdefault(n, []).append((k, i))
    return m, rows, byid


def shapes(src, c, need):
    d = os.path.join(src, c['dir']); geo = {}
    for f in glob.glob(d + '/g/*.json'):
        for e in json.load(open(f)):
            if (e[1], e[2]) in need: geo.setdefault((e[1], e[2]), e[0])
    if os.path.exists(d + '/big.json'):
        for e in json.load(open(d + '/big.json')):
            if (e[1], e[2]) in need: geo.setdefault((e[1], e[2]), e[0])
    ks, ps = [], []
    for k, rings in geo.items():
        q = [Polygon(x) for x in (decode(s, 1e5) for s in rings) if len(x) >= 4]
        if not q: continue
        q = [p if p.is_valid else p.buffer(0) for p in q]; g = q[0]
        for p in q[1:]: g = g.symmetric_difference(p)
        if not g.is_empty: ks.append(k); ps.append(g)
    P = np.array(ps); xy = shapely.get_coordinates(shapely.point_on_surface(P)); a = shapely.area(P) / 4046.8564
    return {k: (xy[i][0] / KX, xy[i][1] / KY, a[i]) for i, k in enumerate(ks)}


def fold(s, r, use, geo, acres):
    """what the hosted parcel record adds to one sale"""
    tot, land, bld, yb = r[6] or 0, r[7] or 0, r[8] or 0, r[11] or 0; year = (D0 + datetime.timedelta(days=s['d'])).year
    u = s['use'] if s.get('use') is not None else use; fl, st = s['fl'], s['st']
    if yb and yb > year and st != 2: st = 1
    if st == 0: st = 2 if bld or (yb and yb <= year) else 1 if tot else 0
    elif st == 2 and not bld and not yb and tot and land: st = 1                # a "package" price on land with no building
    if st == 1 and (bld or yb): fl |= BUILT
    if u == 1 and bld and tot and bld > 0.1 * tot: u = 0
    if u == 0 and bld and owner_kind(r[1]) == 0 and acres < 25: u = 2; fl |= GUESS
    return u, st, fl, tot, land


def build(src, c, sales):
    m, rows, byid = load(src, c); uses = [use_of(u, c['county']) for u in m['uses']]; hits, lost = {}, 0
    for s in sales:
        k = byid.get(norm(s['pid'])) or byid.get(re.sub(r'000$', '', norm(s['pid'])))
        if not k: lost += 1; continue
        hits.setdefault(k[0], []).append(s)
    geo = shapes(src, c, set(hits)); out = []; latest = {k: max(x['d'] for x in v) for k, v in hits.items()}
    for k, ss in hits.items():
        g = geo.get(k)
        if not g: lost += len(ss); continue
        r = rows[k]; la = r[5] or 0; drawn = not (la and abs(la - g[2]) <= 0.25 * g[2]); ac = g[2] if drawn else la
        for s in ss:
            u, st, fl, tot, land = fold(s, r, uses[r[10]] if r[10] is not None else 0, g, ac)
            if s['d'] == latest[k] and owner_kind(r[1]) == 2: fl |= GOV
            out.append(dict(k=k, h=zlib.crc32((r[0] or '').encode()) & 0xffff, x=g[0], y=g[1], ac=ac, p=s['p'], d=s['d'], u=u, st=st, fl=fl | (MEASURED if drawn else 0), n=1, v=tot, land=land, bk=s['bk'], pg=s['pg'], own=norm(r[1]), who=owner_kind(r[1]), tot=s.get('tot') or 0, last=s['d'] == latest[k]))
    out = group(out, c['dir'])
    for s in out:                                # a price far from today's tax value: often a family price, a part interest, or a whole tract's price on one lot
        # A new house sold before the county put it on the books still looks like a vacant lot: a recent sale of a small lot at many times its tax value.
        if s['st'] == 1 and not s['fl'] & BUILT and s['u'] in (0, 1, 8) and s['n'] == 1 and s['v'] and s['d'] >= (TODAY - D0).days - 1100 and 150000 <= s['p'] <= 3e6 and s['p'] >= 4 * s['v'] and s['ac'] <= (5 if s['who'] == 0 else 0.3 if s['who'] == 1 else 0):
            s['u'], s['st'] = 2, 2; s['fl'] |= GUESS; continue
        v = s['land'] if s['st'] == 1 and s['fl'] & BUILT else s['v']
        if s['d'] >= (datetime.date(2016, 1, 1) - D0).days and v >= 5000 and (s['p'] < 0.3 * v or (s['n'] == 1 and s['ac'] < 5 and s['u'] != 6 and s['p'] > 10 * v)): s['fl'] |= PRICE
    return m, out, lost


# How a county shows one deed that covers several parcels, checked 2026-12-30. Wake, Guilford and Cumberland divide the price among the parcels (Wake against vault comps, the
# other two against tax stamps: 97% and 88%). The second set repeats the full price on each. The rest are mixed or cannot be told, so those rows say so.
SPLITS = {'wake', 'guilford', 'cumberland'}
REPEATS = {'forsyth', 'orange', 'harnett', 'franklin', 'granville', 'new_hanover', 'pender'}
near = lambda a, b: abs(a - b) <= max(600, 0.01 * b)


def group(rows, county):
    """Join the parcels of one deed into one sale with the whole price and the total acres."""
    sets = collections.defaultdict(dict); out = []
    for r in rows:
        key = ('b', r['d'], r['bk'], r['pg']) if r['bk'] and r['pg'] else ('o', r['d'], r['p'], r['own']) if r['own'] and r['last'] else ('one', id(r))
        sets[key].setdefault(r['k'], r)
    for g in sets.values():
        g = sorted(g.values(), key=lambda r: -r['ac']); tot = max(r['tot'] for r in g); t = dict(g[0])
        if len(g) > 1:
            add, one, unsure = sum(r['p'] for r in g), g[0]['p'], False
            if len({r['p'] for r in g}) > 1: p = tot if tot and add > 1.03 * tot else add
            elif tot: p = one if abs(one - tot) <= abs(add - tot) else add; unsure = p > 1.03 * tot
            else: p = add if county in SPLITS else one; unsure = county not in SPLITS | REPEATS
            t.update(p=p, ac=sum(r['ac'] for r in g), v=sum(r['v'] for r in g), land=sum(r['land'] for r in g), n=len(g)); t['st'] = 2 if any(r['st'] == 2 for r in g) else g[0]['st']
            for r in g: t['fl'] |= r['fl'] & ~QUAL
            t['fl'] |= MULTI | (UNSURE if unsure else 0)
        t['tot'] = tot
        if tot > 1.03 * t['p'] and not near(t['p'], tot): t['fl'] |= PART          # other parcels on the deed have sold again since, or carry no price
        out.append(t)
    return out


def merge(new, old):
    """Keep every sale seen before unless the county now gives another price for that parcel and date."""
    key = lambda s: (norm(s['pid']), s['d']); out = {}
    for s in new:
        o = out.get(key(s))
        if o is None: out[key(s)] = s
        else:                                    # the same sale from two of the county's lists
            o['fl'] |= s['fl'] & ~STAMPS
            for f in ('bk', 'pg', 'st', 'use', 'tot'): o[f] = o.get(f) or s.get(f)
    for s in old: out.setdefault(key(s), s)
    return list(out.values())


F = ['pid', 'd', 'p', 'st', 'fl', 'bk', 'pg', 'use', 'tot']
def main(src, only):
    os.makedirs(OUT + '/hist', exist_ok=True); prev = {}; index, failed = [], []
    if PREV and os.path.exists(PREV + '/index.json'): prev = {c['dir']: c for c in json.load(open(PREV + '/index.json'))['counties']}
    for c in json.load(open(os.path.join(src, 'index.json'))):
        n = c['dir']
        if n not in COUNTIES or (only and n not in only): continue
        hist = os.path.join(PREV, 'hist', n + '.json.gz') if PREV else ''; old = [dict(zip(F, r)) for r in json.load(gzip.open(hist))] if hist and os.path.exists(hist) else []; t0 = time.time()
        try:
            got = [s for s in COUNTIES[n]() if s]; seen = prev.get(n, {}).get('pulled', 0)
            if not got or len(got) < seen * 0.9: raise RuntimeError(f'{len(got)} sales, down from {seen}')
        except Exception as e:                   # the county did not answer: rebuild from what we already had
            failed.append(n); print(f'{n}: FAILED ({type(e).__name__}: {str(e)[:160]}); ' + ('using the saved history' if old else 'nothing saved to fall back on'), flush=True); got = None
            if not old: continue
        sales = merge(got or [], old); m, rows, lost = build(src, c, sales)
        json.dump([[s.get(f) for f in F] for s in sales], gzip.open(f'{OUT}/hist/{n}.json.gz', 'wt'), separators=(',', ':'))
        index.append(write(c, m, rows, len(got) if got else prev.get(n, {}).get('pulled', 0), prev.get(n, {}).get('read') if got is None else TODAY.isoformat(), len(sales), lost)); print(f'   {time.time() - t0:.0f} seconds', flush=True)
    json.dump({'built': TODAY.isoformat(), 'uses': USES, 'counties': index}, open(OUT + '/index.json', 'w'), separators=(',', ':'))
    if failed: print('FAILED:', ', '.join(failed)); sys.exit(1)


def write(c, m, rows, pulled, read, total, lost):
    rows.sort(key=lambda r: -r['d']); cells = sorted({r['k'][0] for r in rows}); ci = {k: i for i, k in enumerate(cells)}; col = lambda f: [f(r) for r in rows]
    cols = [('lng', '<i4', col(lambda r: round(r['x'] * 1e5))), ('lat', '<i4', col(lambda r: round(r['y'] * 1e5))), ('ac', '<f4', col(lambda r: r['ac'])), ('pr', '<u4', col(lambda r: r['p'])), ('val', '<u4', col(lambda r: min(r['v'], 4e9))), ('tot', '<u4', col(lambda r: min(r['tot'], 4e9) if r['fl'] & PART else 0)),
            ('cell', '<u2', col(lambda r: ci[r['k'][0]])), ('row', '<u2', col(lambda r: r['k'][1])), ('hash', '<u2', col(lambda r: r['h'])), ('day', '<u2', col(lambda r: r['d'])), ('fl', '<u2', col(lambda r: r['fl'])), ('n', '<u2', col(lambda r: min(r['n'], 65535))),
            ('bk', '<u2', col(lambda r: r['bk'])), ('pg', '<u2', col(lambda r: r['pg'])), ('use', 'u1', col(lambda r: r['u'])), ('st', 'u1', col(lambda r: r['st']))]
    hb = json.dumps(dict(n=len(rows), cells=cells, cols=[[k, t.replace('<', '')] for k, t, _ in cols]), separators=(',', ':')).encode(); hb += b' ' * (-(len(hb) + 4) % 4)
    z = gzip.compress(struct.pack('<I', len(hb)) + hb + b''.join(np.asarray(v).astype(t).tobytes() for _, t, v in cols), 9, mtime=0); open(f'{OUT}/{c["dir"]}.bin', 'wb').write(z)
    yr = collections.Counter((D0 + datetime.timedelta(days=r['d'])).year for r in rows); fl = collections.Counter(i for r in rows for i in range(14) if r['fl'] >> i & 1); peak = max(yr.values())
    info = dict(dir=c['dir'], county=c['county'], bounds=c['bounds'], n=len(rows), bytes=len(z), read=read, pulled=pulled, since=min(y for y, k in yr.items() if k >= max(5, peak * 0.05)), newest=(D0 + datetime.timedelta(days=max(r['d'] for r in rows))).isoformat(),
                note=NOTE.get(c['dir'], ''), coded=bool(fl[10]))
    names = 'multi family gov forced county deed price stamps built guess qual measured unsure part'.split()
    print(f"{c['dir']}: pulled {pulled}, history {total}, no parcel match {lost} ({100 * lost / max(1, total):.1f}%), written {len(rows)}, since {info['since']}, newest {info['newest']}, {len(z) / 1e6:.1f} MB; 2016 on {sum(v for y, v in yr.items() if y >= 2016)}; "
          + ', '.join(f'{names[i]} {k}' for i, k in sorted(fl.items())) + '; use ' + str(dict(collections.Counter(USES[r['u']] for r in rows).most_common())) + '; land/bldg/unknown ' + '/'.join(str(sum(r['st'] == s for r in rows)) for s in (1, 2, 0)), flush=True)
    return info


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2:])
