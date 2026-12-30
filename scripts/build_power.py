#!/usr/bin/env python3
"""Power layers for brokers: data/power/subs.json (substations) and data/power/plants.json (power plants, existing and planned).
Substations: OpenStreetMap (ODbL, credit OpenStreetMap contributors). Plants: US EIA-860M monthly generator list (public domain).
Not used: Duke Energy's interconnection heatmap. Its notice bars unauthorized use, so it needs Duke's written permission.
Each file is only replaced when the new pull has at least 80% of the rows it replaces."""
import datetime, io, json, os, re, sys, time, urllib.parse, urllib.request
import openpyxl

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "power")
UA = {"User-Agent": "map-data-refresh/1.0"}
TODAY = datetime.date.today().isoformat()
OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]


def get(url, data=None, timeout=240):
    return urllib.request.urlopen(urllib.request.Request(url, data=data, headers=UA), timeout=timeout).read()


def save(name, body, rows):
    path = os.path.join(OUT, name)
    old = len(json.load(open(path))["rows"]) if os.path.exists(path) else 0
    if len(rows) < max(old * 0.8, 50):
        raise SystemExit(f"{name}: only {len(rows)} rows (had {old}); keeping the old file")
    os.makedirs(OUT, exist_ok=True)
    with open(path, "w") as f:
        json.dump(dict(body, rows=rows), f, separators=(",", ":"), ensure_ascii=False)
    print(name, len(rows), "rows,", os.path.getsize(path) // 1024, "KB")


def subs():
    q = '[out:json][timeout:180];area["ISO3166-2"="US-NC"][admin_level=4]->.a;nwr["power"="substation"](area.a);out tags center;'
    els = None
    for i in range(6):
        try:
            els = json.loads(get(OVERPASS[i % 2], urllib.parse.urlencode({"data": q}).encode()))["elements"]
            if els:
                break
        except Exception as e:
            print("overpass", e, file=sys.stderr)
        time.sleep(20)
    rows = []
    for e in els or []:
        t, c = e["tags"], e.get("center", e)
        kv = [float(x) / 1000 for x in re.findall(r"\d+(?:\.\d+)?", t.get("voltage", "")) if float(x) >= 1000]
        rows.append([round(c["lat"], 5), round(c["lon"], 5), max(kv) if kv else 0, t.get("name", ""), t.get("operator", ""),
                     t.get("substation", "").split(";")[0], " / ".join(f"{k:g}" for k in sorted(set(kv), reverse=True))])
    rows.sort(key=lambda r: (r[2], r[0], r[1]))   # biggest drawn last, on top
    save("subs.json", {"built": TODAY, "source": "OpenStreetMap contributors"}, rows)


def plants():
    base = "https://www.eia.gov/electricity/data/eia860m/"
    page = get(base).decode("utf8", "replace")
    m = re.search(r'href="([^"]*?xls/([a-z]+)_generator(\d{4})\.xlsx)"', page)
    wb = openpyxl.load_workbook(io.BytesIO(get(urllib.parse.urljoin(base, m.group(1)))), read_only=True, data_only=True)
    P = {}
    for sheet in ("Operating", "Planned"):
        head = None
        for r in wb[sheet].iter_rows(values_only=True):
            if head is None:
                if r and "Plant ID" in r:
                    head = {str(h).strip(): i for i, h in enumerate(r) if h}
                continue
            if len(r) <= head["Longitude"] or r[head["Plant State"]] != "NC":
                continue

            def v(k):
                x = r[head[k]]
                return None if isinstance(x, str) and not x.strip() else x
            if v("Latitude") is None or v("Longitude") is None:
                continue
            p = P.setdefault((v("Plant ID"), sheet), {
                "la": round(float(v("Latitude")), 5), "lo": round(float(v("Longitude")), 5), "n": v("Plant Name"), "o": v("Entity Name"),
                "c": v("County"), "p": int(sheet == "Planned"), "mw": 0, "t": {}, "y": None, "s": None})
            mw = float(v("Nameplate Capacity (MW)") or 0)
            p["mw"] += mw
            p["t"][v("Technology")] = p["t"].get(v("Technology"), 0) + mw
            if p["p"] and v("Planned Operation Year"):
                d = f"{int(v('Planned Operation Year'))}-{int(v('Planned Operation Month') or 1):02d}"
                if p["y"] is None or d < p["y"]:
                    p["y"], p["s"] = d, re.sub(r"^\(\w+\)\s*", "", v("Status") or "")
    rows = []
    for p in P.values():
        p["mw"] = round(p["mw"], 1)
        p["t"] = [[k, round(x, 1)] for k, x in sorted(p["t"].items(), key=lambda z: -z[1])]
        rows.append({k: x for k, x in p.items() if x is not None})
    rows.sort(key=lambda p: p["mw"])
    save("plants.json", {"built": TODAY, "asOf": f"{m.group(2).title()} {m.group(3)}", "source": "US Energy Information Administration, Form EIA-860M"}, rows)


bad = 0
for f in (subs, plants):
    try:
        f()
    except (Exception, SystemExit) as e:
        bad = 1
        print(f.__name__, "failed:", e, file=sys.stderr)
sys.exit(bad)
