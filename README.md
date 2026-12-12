# PAN-OS vulnerability check

A static dashboard at <https://paloalto.masonlanders.com>. You enter a Palo Alto Networks device's details (hardware series, PAN-OS build, Applications & Threats content version, and whether GlobalProtect is in use). It lists the published security advisories that apply to that device, along with the build to upgrade to and any signature or workaround mitigations.

Everything runs in the browser. Device details are kept only in the page's URL fragment and the browser's local storage. They are never sent to a server.

## How it works

- `scripts/fetch_advisories.py` pulls every advisory from the [Palo Alto Networks security advisory feed](https://security.paloaltonetworks.com/json/). It keeps the ones that affect PAN-OS and writes them to `data/advisories.json`, along with each advisory's "required configuration" text.
- `js/match.js` decides whether a device is affected:
  1. If the advisory lists exact affected builds for the device's branch, it matches against that list.
  2. Otherwise it parses the branch's range string (for example `< 11.2.4-h26, < 11.2.7-h26`). A fix applies only to its own maintenance line.
  3. It applies platform qualifiers (`on Panorama`, `on PA-7000 Series`, `on VM-Series`).
  4. It applies the GlobalProtect precondition, and flags other configuration preconditions as "depends on configuration".
  5. It compares the Threat Prevention signature's minimum content version with the device's content version.
- `js/app.js` renders the results. To recommend an upgrade target, it re-evaluates each candidate fixed build against every affected advisory, then picks the lowest build that clears the most of them.
- `.github/workflows/deploy.yml` refreshes the data every 6 hours, runs the tests, commits any data change and deploys to GitHub Pages.

## Local development

```sh
python3 scripts/fetch_advisories.py   # refresh data
./tests/run.sh                        # matcher tests (node, or macOS JavaScriptCore)
python3 -m http.server 8000           # then open http://localhost:8000
```

Not affiliated with Palo Alto Networks. Always confirm a result against the linked advisory.
