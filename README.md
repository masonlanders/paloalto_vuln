# PAN-OS Advisory Check

**<https://paloalto.masonlanders.com>**

Built by [Mason Landers](https://masonlanders.com), network security engineer.

A free tool that checks Palo Alto Networks firewalls and Panorama against every published PAN-OS security advisory. Enter a device model, PAN-OS version and Apps & Threats version. It shows which advisories apply, what to upgrade to and what to do if you can't upgrade yet.

Not affiliated with Palo Alto Networks. Always confirm a result against the linked advisory before acting on it.

## What it does

- **Matches every PAN-OS and Panorama advisory** from Palo Alto's [PSIRT feed](https://security.paloaltonetworks.com/), re-checked hourly (GitHub may skip some runs).
- **Recommends an action, not always an upgrade.**
  - If advisories are confirmed, it names the lowest build that clears the most of them and lists mitigations for the meantime: workarounds and Threat Prevention signature IDs.
  - If the only open advisories depend on configuration, it starts with "Review your configuration" and lists the feature behind each one.
- **Recommended build:** the newest release on the device's branch, checked against the device. When that branch no longer gets fixes, it suggests the nearest branch the model can run.
- **Security feature questions:** about 45 Yes/No questions (GlobalProtect options, decryption, DNS Proxy, SAML, XML API, LSVPN, HTTP/2 and more). Advisories that need a feature you don't use drop off.
- **Threat Prevention coverage:** checks whether your content version already includes the relevant signatures.
- **Multiple devices**, including Panorama, which only gets the questions that apply to it.
- **Hardware lifecycle:** end-of-sale and end-of-life notices, plus the PAN-OS branches each model supports.
- **New since your last visit:** badges and a filter for advisories published or updated since you last checked.
- **Export:** copy a plain-text summary for a ticket, download a CSV of open advisories for every device, or print a clean report (or save it as PDF).
- **CVE lookup:** enter a CVE or advisory ID to see whether each of your devices is affected, plus the affected and fixed versions per branch.
- **Notification bar**: a one-line alert for the newest critical or high advisory that expands to the latest five, with announced dates, marked against your devices ("Affects 2 of 3", "Not affected").
- **Report a problem:** each result has a "Report a wrong result" link that opens a pre-filled GitHub issue you can review before posting.

## Privacy

Everything runs in your browser. Device details stay in the browser's local storage and in the page's URL fragment, which is the shareable link. The link holds everything entered, including device names and security-feature answers, so anyone given the link can read them. Neither is sent to a server. There is no analytics or tracking. "Forget my devices" clears everything the page saved.

The page makes no outbound requests beyond its own data files. "Report a wrong result" opens a pre-filled GitHub issue in a new tab; nothing is posted unless you submit it there.

## Run it yourself

You don't have to trust the hosted site with anything. It's a static page with no server side, so your own copy works the same and nothing leaves your machine. All it needs is Python 3 (no dependencies):

```sh
git clone https://github.com/masonlanders/paloalto_vuln.git
cd paloalto_vuln
python3 -m http.server 8000     # then open http://localhost:8000
```

The repo's `data/` folder is refreshed hourly, so `git pull` gets the latest advisories. To fetch them straight from Palo Alto instead, run `python3 scripts/fetch_advisories.py`. Open the page through the local server rather than double-clicking `index.html`: browsers block the data files over `file://`.

To host your own copy, fork the repo, delete the `CNAME` file (it points at this site's domain), and enable GitHub Pages with "GitHub Actions" as the source. The included workflow refreshes the data and deploys.

## Data sources

| Data | Source | File |
|---|---|---|
| Security advisories | [security.paloaltonetworks.com/json](https://security.paloaltonetworks.com/json/) plus each advisory's CVE record (for the "required configuration" text) | `data/advisories.json` |
| Newest build per PAN-OS branch | [endoflife.date/panos](https://endoflife.date/panos) | `data/releases.json` |
| TAC preferred build per branch | Palo Alto preferred-release KB (support login), copied by hand | `data/preferred.json` |
| Hardware end-of-sale / end-of-life dates | [Palo Alto end-of-life list](https://www.paloaltonetworks.com/services/support/end-of-life-announcements/hardware-end-of-life-dates) | built into `js/app.js` |
| PAN-OS branches per model | [Palo Alto compatibility matrix](https://docs.paloaltonetworks.com/compatibility-matrix/reference/supported-os-releases-by-model) | built into `js/app.js` |

Palo Alto's "preferred release" list needs a support login, so the site links to it rather than reading it.

## How matching works

`js/match.js` decides, for each advisory, whether a device is affected:

1. **Version.** If the advisory lists exact affected builds, use them. Otherwise parse the branch's range text (e.g. `< 11.2.4-h26, < 11.2.7-h26`), where each fix applies only to its own maintenance line.
2. **Platform.** Apply qualifiers such as "on Panorama", "on PA-7000 Series" or "on VM-Series", and statements like "Panorama is not affected".
3. **GlobalProtect.** Advisories that need a GlobalProtect portal or gateway don't apply when it isn't in use.
4. **Configuration.** The "required configuration" text is matched against the feature questions. "Any of" conditions clear only when every listed feature is off. Inverted requirements ("GTP Security disabled", "non-FIPS-CC mode") are read the right way round. "How to check" steps are not treated as requirements.
5. **Signatures.** Compare the Threat Prevention signature's minimum content version with the device's.

Each result is one of: *Affected*, *Depends on config*, *Manual review*, *Not exposed* or *Not affected*.

`js/app.js` renders results and picks the upgrade target. It re-evaluates every candidate fixed build against the device, then chooses the lowest one that clears the most advisories, preferring released builds over ones that only have an ETA.

## Repository layout

```
index.html                  the page
css/styles.css              styles (light and dark)
js/match.js                 matching logic (no DOM, unit-tested)
js/combo.js                 searchable dropdowns
js/app.js                   UI, device list, recommendations, export
js/theme.js                 light/dark toggle (runs before first paint)
scripts/fetch_advisories.py pulls advisories and release data (standard library only)
data/preferred.json         TAC preferred build per branch, kept by hand
tests/                      matcher tests
.github/workflows/deploy.yml  refresh, test, commit data, deploy
```

## Local development

```sh
python3 scripts/fetch_advisories.py   # refresh data/advisories.json and data/releases.json
./tests/run.sh                        # matcher tests (node, or macOS JavaScriptCore)
python3 -m http.server 8000           # then open http://localhost:8000
```

## Deployment and security

- A GitHub Actions workflow runs hourly (GitHub may skip some scheduled runs) and on every push to `main`. It fetches the feeds, runs the tests, commits any data change, and deploys to GitHub Pages.
- Only the site files (`index.html`, `css/`, `js/`, `data/`) are published, never scripts, tests or workflow files.
- Actions are pinned to commit SHAs, and each job has only the permissions it needs. Dependabot keeps the pinned Actions current.
- The page sets a strict Content Security Policy. All feed data is escaped before display, and links shared via the URL are validated before use.
- CSV exports guard against spreadsheet formula injection.

## Feedback

Found a wrong match or have an idea? Open an issue in this repository.

## License

The code is under the [MIT License](LICENSE): fork it, self-host it, change it. The advisory and release data in `data/` comes from the sources listed above and stays under their terms. This is an independent project, not affiliated with or endorsed by Palo Alto Networks.
