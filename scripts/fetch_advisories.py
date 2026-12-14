#!/usr/bin/env python3
"""Pull Palo Alto Networks security advisories and write data/advisories.json.

Source: https://security.paloaltonetworks.com/json/ (paged list) plus the
per-advisory CVE 5.0 record for the "required configuration" text, which the
list endpoint does not include. Only advisories that affect PAN-OS (firewalls
and Panorama) are kept, since that is what the dashboard matches against.

Standard library only, so it runs on a stock GitHub Actions runner.
"""
import json
import os
import re
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://security.paloaltonetworks.com"
UA = "paloalto-vuln-dashboard (+https://github.com/masonlanders/paloalto_vuln)"
OUT = os.path.join(os.path.dirname(__file__), "..", "data", "advisories.json")
PAGE_SIZE = 100
def is_panos_product(name):
    """PAN-OS on firewalls and Panorama, under any of the feed's spellings
    ("PAN-OS", "PAN-OS 11.1", "PAN-OS Firewall", "PAN-OS " with a stray space).
    Plugins are versioned separately from PAN-OS, so they're left out."""
    n = name.strip()
    return n == "Panorama" or (n.startswith("PAN-OS") and "plugin" not in n.lower())


def get_json(url, tries=4):
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:  # network blips, 5xx, rate limits
            if attempt == tries - 1:
                raise
            print(f"retry {url}: {e}", file=sys.stderr)
            time.sleep(2 ** attempt)


ID_RE = re.compile(r"^(CVE-\d{4}-\d{3,}|PAN-SA-\d{4}-\d{4})$")
SEVERITIES = {"CRITICAL", "HIGH", "MEDIUM", "LOW", "INFORMATIONAL", "NONE"}


def as_score(v):
    """CVSS scores must be numbers in 0-10; anything else is dropped."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if 0 <= f <= 10 else None


def as_severity(v):
    v = str(v or "").upper()
    return v if v in SEVERITIES else None


# CVSS characteristics, in the order and wording Palo Alto's advisory pages use.
CVSS4_FIELDS = [
    ("exploitMaturity", "Exploit Maturity"), ("vulnerabilityResponseEffort", "Response Effort"),
    ("Recovery", "Recovery"), ("valueDensity", "Value Density"), ("attackVector", "Attack Vector"),
    ("attackComplexity", "Attack Complexity"), ("attackRequirements", "Attack Requirements"),
    ("Automatable", "Automatable"), ("userInteraction", "User Interaction"),
    ("vulnConfidentialityImpact", "Product Confidentiality"), ("vulnIntegrityImpact", "Product Integrity"),
    ("vulnAvailabilityImpact", "Product Availability"), ("privilegesRequired", "Privileges Required"),
    ("subConfidentialityImpact", "Subsequent Confidentiality"), ("subIntegrityImpact", "Subsequent Integrity"),
    ("subAvailabilityImpact", "Subsequent Availability"),
]
CVSS31_FIELDS = [
    ("attackVector", "Attack Vector"), ("attackComplexity", "Attack Complexity"),
    ("privilegesRequired", "Privileges Required"), ("userInteraction", "User Interaction"), ("scope", "Scope"),
    ("confidentialityImpact", "Confidentiality"), ("integrityImpact", "Integrity"), ("availabilityImpact", "Availability"),
]
ENUM_RE = re.compile(r"^[A-Z][A-Z_]{0,23}$")
VECTOR_RE = re.compile(r"^CVSS:(4\.0|3\.1)(/[A-Za-z]{1,3}:[A-Za-z]{1,8})+$")


def cvss_of(rec):
    """The highest-scoring CVSS scenario from a detail record, as [label, VALUE] pairs.
    Values are upper-case enums; anything else is dropped."""
    best = None
    for m in rec.get("containers", {}).get("cna", {}).get("metrics", []) or []:
        for key, fields in (("cvssV4_0", CVSS4_FIELDS), ("cvssV3_1", CVSS31_FIELDS)):
            v = m.get(key)
            if not isinstance(v, dict):
                continue
            score = as_score(v.get("baseScore")) or 0
            if best is None or score > best[0]:
                best = (score, key, v, fields, text_of(m.get("scenarios")))
    if not best:
        return None
    _, key, v, fields, scenario = best
    pairs = [[label, str(v[k]).upper()] for k, label in fields if k in v and ENUM_RE.match(str(v[k]).upper()) and str(v[k]).upper() != "NOT_DEFINED"]
    vector = v.get("vectorString") if isinstance(v.get("vectorString"), str) and VECTOR_RE.match(v["vectorString"]) else None
    return {"version": "4.0" if key == "cvssV4_0" else "3.1", "metrics": pairs, "vector": vector, "scenario": scenario[:800]}


def text_of(entries):
    """Join the English values of a list of {lang, value} entries."""
    return "\n\n".join(e.get("value", "") for e in (entries or []) if e.get("value")).strip()


def list_all():
    items, page = [], 1
    while True:
        batch = get_json(f"{BASE}/json/?limit={PAGE_SIZE}&page={page}")
        if not batch:
            break
        items.extend(batch)
        if len(batch) < PAGE_SIZE:
            break
        page += 1
    return items


def load_previous():
    try:
        with open(OUT) as f:
            return {a["id"]: a for a in json.load(f)["advisories"]}
    except (FileNotFoundError, KeyError, ValueError):
        return {}


def build(item, previous):
    aid = item["ID"]
    prev = previous.get(aid)
    # Reuse the expensive per-advisory fetch when nothing changed upstream.
    if prev and prev.get("updated") == item.get("updated") and "configuration" in prev and "cvss" in prev:
        configuration, cvss = prev["configuration"], prev["cvss"]
    else:
        try:
            rec = get_json(f"{BASE}/json/{aid}")
            configuration = text_of(rec["containers"]["cna"].get("configurations"))
            cvss = cvss_of(rec)
        except Exception as e:
            print(f"warn: no detail record for {aid}: {e}", file=sys.stderr)
            configuration, cvss = "", None

    # Per-product rows: "PAN-OS 11.1" -> affected / fixed range strings.
    branches = []
    for ver, aff, fix in zip(item.get("version", []), item.get("affected", []), item.get("fixed", [])):
        branches.append({"product": ver.strip(), "affected": aff, "fixed": fix})

    return {
        "id": aid,
        "title": item.get("title", ""),
        "severity": as_severity(item.get("severity")) or as_severity(item.get("baseSeverity")),
        "baseSeverity": as_severity(item.get("baseSeverity")),
        "baseScore": as_score(item.get("baseScore")),
        "threatSeverity": as_severity(item.get("threatSeverity")),
        "threatScore": as_score(item.get("threatScore")),
        "products": [p.strip() for p in item.get("product", [])],
        "published": item.get("date"),
        "updated": item.get("updated"),
        "branches": branches,
        # Exact list of affected builds, e.g. "PAN-OS 11.1.4-h7".
        "affectedList": [v.strip() for v in item.get("affected_list", []) if v.strip().startswith(("PAN-OS", "Panorama"))],
        "problem": text_of(item.get("problem")),
        "solution": text_of(item.get("solution")),
        "workaround": text_of(item.get("work_around")),
        "configuration": configuration,
        "cvss": cvss,
        "url": f"{BASE}/{aid}",
    }


RELEASES_URL = "https://endoflife.date/api/panos.json"
RELEASES_OUT = os.path.join(os.path.dirname(__file__), "..", "data", "releases.json")
CYCLE_RE = re.compile(r"^\d{1,2}\.\d{1,2}$")
BUILD_RE = re.compile(r"^\d{1,2}\.\d{1,2}\.\d{1,3}(-h\d{1,3})?$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def fetch_releases():
    """Newest build and end-of-life date for each PAN-OS branch, from endoflife.date.
    A failure keeps the previous file: release info is a hint, not essential."""
    try:
        rows = get_json(RELEASES_URL)
    except Exception as e:
        print(f"warn: release data unavailable: {e}", file=sys.stderr)
        return
    branches = []
    for r in rows if isinstance(rows, list) else []:
        cycle, latest = str(r.get("cycle", "")), str(r.get("latest", ""))
        if not (CYCLE_RE.match(cycle) and BUILD_RE.match(latest)):
            continue  # skips 9.0-XFR and anything unexpected
        link = r.get("link") if isinstance(r.get("link"), str) and r["link"].startswith("https://docs.paloaltonetworks.com/") else None
        date = lambda k: r[k] if isinstance(r.get(k), str) and DATE_RE.match(r[k]) else None
        branches.append({"branch": cycle, "latest": latest, "latestDate": date("latestReleaseDate"),
                         "released": date("releaseDate"), "eol": date("eol"), "notes": link})
    if not branches:
        print("warn: release data empty", file=sys.stderr)
        return
    out = {"source": "https://endoflife.date/panos", "branches": branches}
    try:
        with open(RELEASES_OUT) as f:
            if json.load(f).get("branches") == branches:
                print("releases: no change")
                return
    except (FileNotFoundError, ValueError):
        pass
    out["generatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    with open(RELEASES_OUT, "w") as f:
        json.dump(out, f, indent=1)
        f.write("\n")
    print(f"wrote {len(branches)} release branches")


def main():
    fetch_releases()
    previous = load_previous()
    all_items = list_all()
    items = [i for i in all_items if any(is_panos_product(p) for p in i.get("product", []))]
    # IDs end up in URLs and element ids, so only Palo Alto's own formats are accepted.
    bad = [i.get("ID") for i in items if not ID_RE.match(str(i.get("ID", "")))]
    if bad:
        print(f"warn: skipping advisories with unexpected IDs: {bad}", file=sys.stderr)
    items = [i for i in items if ID_RE.match(str(i.get("ID", "")))]
    print(f"{len(all_items)} advisories in the feed, {len(items)} affect PAN-OS")
    with ThreadPoolExecutor(max_workers=6) as pool:
        advisories = list(pool.map(lambda i: build(i, previous), items))
    advisories.sort(key=lambda a: a["published"] or "", reverse=True)

    out = {"source": f"{BASE}/json/", "feedTotal": len(all_items), "count": len(advisories), "advisories": advisories}
    # Only bump generatedAt when content changed, so the daily job doesn't commit noise.
    old = None
    try:
        with open(OUT) as f:
            old = json.load(f)
    except (FileNotFoundError, ValueError):
        pass
    if old and old.get("advisories") == advisories and old.get("feedTotal") == len(all_items):
        print(f"no change ({len(advisories)} advisories)")
        return
    out["generatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    with open(OUT, "w") as f:
        json.dump(out, f, indent=1, ensure_ascii=False)
        f.write("\n")
    print(f"wrote {len(advisories)} advisories")


if __name__ == "__main__":
    main()
