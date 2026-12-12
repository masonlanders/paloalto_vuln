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
    if prev and prev.get("updated") == item.get("updated") and "configuration" in prev:
        configuration = prev["configuration"]
    else:
        try:
            rec = get_json(f"{BASE}/json/{aid}")
            configuration = text_of(rec["containers"]["cna"].get("configurations"))
        except Exception as e:
            print(f"warn: no detail record for {aid}: {e}", file=sys.stderr)
            configuration = ""

    # Per-product rows: "PAN-OS 11.1" -> affected / fixed range strings.
    branches = []
    for ver, aff, fix in zip(item.get("version", []), item.get("affected", []), item.get("fixed", [])):
        branches.append({"product": ver.strip(), "affected": aff, "fixed": fix})

    return {
        "id": aid,
        "title": item.get("title", ""),
        "severity": item.get("severity") or item.get("baseSeverity"),
        "baseSeverity": item.get("baseSeverity"),
        "baseScore": item.get("baseScore"),
        "threatSeverity": item.get("threatSeverity"),
        "threatScore": item.get("threatScore"),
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
        "url": f"{BASE}/{aid}",
    }


def main():
    previous = load_previous()
    all_items = list_all()
    items = [i for i in all_items if any(is_panos_product(p) for p in i.get("product", []))]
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
