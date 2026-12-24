#!/usr/bin/env python3
"""Daytime workers (jobs by where people work) for the Demographics layer.

Source: US Census Bureau LEHD LODES8, Workplace Area Characteristics, primary jobs (JT01:
one job per worker, private + government + federal civilian). One count per 2020 census block.
Not covered by the source: most self-employed people and uniformed military.

Outputs
  data/jobs.json                per-block counts for the 1/3/5 mile rings. Columns la, lo are
                                delta-coded in 1/10,000 degree; n is workers. big = [row, main industry]
                                for blocks with BIG or more workers.
  data/demographics_bg.geojson  adds w (workers) and wd (workers per sq mi) to each block group.
                                build_demographics.py rewrites that file, so run this after it.

Usage: python3 scripts/build_jobs.py    (LODES comes out about once a year; the newest year is found automatically)
"""
import csv, gzip, json, os, sys, tempfile, time, urllib.error, urllib.request

BASE = "https://lehd.ces.census.gov/data/lodes/LODES8/nc/"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.environ.get("SIGHT_CACHE", os.path.join(tempfile.gettempdir(), "sight-cache"))
BIG = 2500
IND = dict(zip(["CNS%02d" % i for i in range(1, 21)], [
    "farming", "mining", "utilities", "construction", "manufacturing", "wholesale", "retail",
    "transportation and warehousing", "information", "finance and insurance", "real estate",
    "professional services", "company headquarters", "administrative and staffing services", "education",
    "health care", "arts and recreation", "hotels and restaurants", "other services", "government"]))

# Jobs the source records at a payroll address, not where people work: {year: {block: (industry column, reason)}}.
# Wake County's state-payroll jobs sat on one north Raleigh block (371830527012031: 48,527 in 2019, 20,883 in 2023,
# 911 in 2024). In 2024, 16,336 government jobs appeared on this south Raleigh block, which had 0 the year before.
# When a new year comes out, read the "jumped" list this script prints and update this table.
SET_ASIDE = {2024: {"371830530091016": ("CNS20", "government payroll address in south Raleigh")}}


def fetch(name):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, os.path.basename(name))
    if not os.path.exists(path):
        req = urllib.request.Request(BASE + name, headers={"User-Agent": "south-atlantic-sight-build"})
        with urllib.request.urlopen(req, timeout=300) as r, open(path + ".part", "wb") as f:
            f.write(r.read())
        os.replace(path + ".part", path)
    return path


def rows(name):
    with gzip.open(fetch(name), "rt", encoding="latin-1") as f:
        yield from csv.DictReader(f)


def wac(y):
    return "wac/nc_wac_S000_JT01_%d.csv.gz" % y


def main():
    for year in range(time.gmtime().tm_year, 2020, -1):
        try:
            fetch(wac(year)); break
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
    else:
        sys.exit("no LODES year found")
    where = {r["tabblk2020"]: (float(r["blklatdd"]), float(r["blklondd"]), r["bgrp"]) for r in rows("nc_xwalk.csv.gz")}
    aside = SET_ASIDE.get(year, {})
    if year not in SET_ASIDE:
        print("WARNING: no payroll-address review for", year, "- check the list below")
    prev = {r["w_geocode"]: int(r["C000"]) for r in rows(wac(year - 1))}

    pts, bg, left, raw = [], {}, [], 0
    for r in rows(wac(year)):
        g, n = r["w_geocode"], int(r["C000"])
        raw += n
        la, lo, grp = where[g]
        if n - prev.get(g, 0) >= 2500 and n >= 2.5 * prev.get(g, 0):
            print("  jumped: %s %.4f,%.4f %d -> %d%s" % (g, la, lo, prev.get(g, 0), n, " (set aside)" if g in aside else ""))
        if g in aside:
            col, why = aside[g]
            cut = int(r[col]); n -= cut
            left.append([round(la, 4), round(lo, 4), cut, why])
        if n <= 0:
            continue
        bg[grp] = bg.get(grp, 0) + n
        top = max(IND, key=lambda k: int(r[k]) if not (g in aside and k == aside[g][0]) else -1)
        pts.append((round(la * 1e4), round(lo * 1e4), n, IND[top]))
    if raw < 3500000 or len(pts) < 60000:
        sys.exit("file looks incomplete: %d workers in %d blocks" % (raw, len(pts)))

    pts.sort()
    out = {"meta": {"year": year, "workers": sum(p[2] for p in pts), "left": left}, "la": [], "lo": [], "n": [], "big": []}
    a = b = 0
    for i, (la, lo, n, ind) in enumerate(pts):
        out["la"].append(la - a); out["lo"].append(lo - b); out["n"].append(n)
        a, b = la, lo
        if n >= BIG:
            out["big"].append([i, ind])
    json.dump(out, open(os.path.join(ROOT, "data", "jobs.json"), "w"), separators=(",", ":"))

    path = os.path.join(ROOT, "data", "demographics_bg.geojson")
    geo = json.load(open(path))
    pop = json.load(open(os.path.join(ROOT, "data", "bgpts.json")))["rows"]
    if len(pop) != len(geo["features"]):
        sys.exit("bgpts.json and demographics_bg.geojson do not match")
    seen = 0
    for ft, row in zip(geo["features"], pop):
        p = ft["properties"]
        w = bg.get(p["g"], 0); seen += w
        p["w"] = w
        p["wd"] = round(w / row[2]) if row[2] > 0.001 else None
    geo["meta"]["jobs_year"] = year
    json.dump(geo, open(path, "w"), separators=(",", ":"))
    print(year, "workers in file:", raw, "| set aside:", sum(x[2] for x in left), "| on the map:", out["meta"]["workers"],
          "| in block groups:", seen, "| blocks:", len(pts))


if __name__ == "__main__":
    main()
