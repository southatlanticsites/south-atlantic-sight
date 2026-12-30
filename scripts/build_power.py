#!/usr/bin/env python3
"""Substations for the broker layers: data/power/subs.json, from OpenStreetMap (ODbL, credit OpenStreetMap contributors).
The file is only replaced when the new pull has at least 80% of the rows it replaces.
data/power/plants.json is a hand-made snapshot of North Carolina rows in the US EIA-860M monthly file (public domain): every planned
plant, and operating plants of 100 MW and up. EIA refuses GitHub's servers, so refresh it by hand from eia.gov/electricity/data/eia860m.
Not used: Duke Energy's interconnection heatmap. Its notice bars unauthorized use, so it needs Duke's written permission."""
import datetime, json, os, re, sys, time, urllib.parse, urllib.request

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


subs()
