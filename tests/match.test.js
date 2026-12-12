// Run: ./tests/run.sh   (uses macOS JavaScriptCore, or `node tests/match.test.js`)
var isNode = typeof require === "function" && typeof process !== "undefined";
var here = isNode ? __dirname + "/" : "tests/";
if (isNode) { require(here + "../js/match.js"); } else { load(here + "../js/match.js"); }
var raw = isNode ? require("fs").readFileSync(here + "../data/advisories.json", "utf8") : readFile(here + "../data/advisories.json");
var data = JSON.parse(raw).advisories;
var M = globalThis.PanMatch;
var log = isNode ? console.log : print;

var fails = 0, passes = 0;
function eq(actual, expected, msg) {
  if (actual === expected) { passes++; return; }
  fails++; log("FAIL: " + msg + " — expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual));
}
function adv(id) {
  var a = data.filter(function (x) { return x.id === id; })[0];
  if (!a) throw new Error("fixture advisory missing: " + id);
  return a;
}
function dev(o) {
  return Object.assign({ platform: "PA-3400", panos: "11.1.2", content: "", globalprotect: true }, o);
}
function status(id, o) { return M.evaluate(adv(id), dev(o)).status; }

// ---- version parsing ----
eq(M.compareVersions(M.parseVersion("10.2.4-h16"), M.parseVersion("10.2.4")) > 0, true, "hotfix sorts above base");
eq(M.compareVersions(M.parseVersion("10.2.10"), M.parseVersion("10.2.9-h1")) > 0, true, "numeric, not lexical");
eq(M.parseVersion("11.1"), null, "branch-only is not a build");

// ---- range strings ----
var v = M.parseVersion;
eq(M.evalRange("< 11.2.4-h26, < 11.2.7-h26", v("11.2.5"), "PA-400").status, "affected", "between lines");
eq(M.evalRange("< 11.2.4-h26, < 11.2.7-h26", v("11.2.4-h30"), "PA-400").status, "unaffected", "fixed on own line");
eq(M.evalRange("< 11.2.4-h26, < 11.2.7-h26", v("11.2.7-h26"), "PA-400").status, "unaffected", "exact fix build");
eq(M.evalRange("< 11.2.4-h26, < 11.2.7-h26", v("11.2.8"), "PA-400").status, "unaffected", "above all bounds");
eq(M.evalRange("<= 9.1.3", v("9.1.3"), "PA-400").status, "affected", "inclusive bound");
eq(M.evalRange("10.2.*", v("10.2.9"), "PA-400").status, "affected", "wildcard");
eq(M.evalRange("None", v("10.2.9"), "PA-400").status, "unaffected", "None");
eq(M.evalRange("", v("10.1.3"), "PA-400", "All").status, "unaffected", "empty affected, fixed All");
eq(M.evalRange("< 10.2.4 on Panorama", v("10.2.3"), "PA-3400").platformMismatch, true, "Panorama-only on firewall");
eq(M.evalRange("< 10.2.4 on Panorama", v("10.2.3"), "Panorama").status, "affected", "Panorama-only on Panorama");
eq(M.evalRange("< 9.1.3 on PA-7000 Series", v("9.1.2"), "PA-7000").status, "affected", "series match");
eq(M.evalRange("< 9.1.3 on PA-5450", v("9.1.2"), "PA-5400").status, "affected", "model -> series");
eq(M.evalRange("< 9.1.3 on PA-7000 Series", v("9.1.2"), "PA-400").platformMismatch, true, "series mismatch");

// ---- real advisories ----
// CVE-2024-3400: GlobalProtect command injection, 10.2 / 11.0 / 11.1.
eq(status("CVE-2024-3400", { panos: "11.1.2-h2" }), "affected", "3400 vulnerable build with GP");
eq(status("CVE-2024-3400", { panos: "11.1.2-h2", globalprotect: false }), "not-exposed", "3400 without GP");
eq(status("CVE-2024-3400", { panos: "11.1.2-h3" }), "unaffected", "3400 fixed build");
eq(status("CVE-2024-3400", { panos: "10.1.11" }), "unaffected", "3400 unaffected branch");
eq(M.evaluate(adv("CVE-2024-3400"), dev({ panos: "11.1.2-h1" })).fix.version, "11.1.2-h3", "3400 fix on same line");
eq(M.evaluate(adv("CVE-2024-3400"), dev({ panos: "10.2.5" })).fix.version, "10.2.5-h6", "3400 10.2.5 -> h6");

// CVE-2024-5911: Panorama only.
eq(status("CVE-2024-5911", { panos: "10.2.3", platform: "Panorama" }), "affected", "5911 Panorama");
eq(status("CVE-2024-5911", { panos: "10.2.3", platform: "PA-3400" }) !== "affected", true, "5911 firewall not affected");

// Model-level platforms map to their series; M-Series counts as Panorama.
eq(M.evalRange("< 9.1.3 on PA-7000 Series", v("9.1.2"), "PA-7080").status, "affected", "PA-7080 in PA-7000 series");
eq(M.evalRange("< 11.2.8 on PA-7500", v("11.2.4"), "PA-1410").platformMismatch, true, "PA-1410 not PA-7500");
eq(status("CVE-2024-5911", { panos: "10.2.3", platform: "M-600" }), "affected", "M-600 is Panorama");
eq(status("CVE-2024-3400", { panos: "11.1.2-h2", platform: "M-600" }), "not-exposed", "Panorama has no GP gateway");

// CVE-2025-0127: VM-Series only.
eq(status("CVE-2025-0127", { panos: "10.2.8", platform: "PA-3400" }) !== "affected", true, "0127 not on hardware");
eq(status("CVE-2025-0127", { panos: "10.2.8", platform: "VM-Series" }), "affected", "0127 VM-Series");
// CVE-2019-17437 only covers 7.1-9.0: a newer branch is unaffected.
eq(status("CVE-2019-17437", { panos: "11.1.4" }), "unaffected", "old-branch advisory");
// CVE-2024-3094 (xz): PAN-OS row with fixed "All" = not affected.
eq(status("CVE-2024-3094", { panos: "11.1.4" }), "unaffected", "PAN-OS not affected row");
// CVE-2026-0229: rows named "PAN-OS Firewall 11.1.0".
eq(status("CVE-2026-0229", { panos: "11.1.4" }) !== "unknown", true, "Firewall-prefixed rows parse");
// CVE-2026-0265: GlobalProtect is one login surface, not a precondition.
eq(M.requiresGlobalProtect(adv("CVE-2026-0265")), false, "0265 not GP-gated");
eq(M.requiresGlobalProtect(adv("CVE-2024-3400")), true, "3400 GP-gated");

// Security features resolve configuration preconditions.
(function () {
  var cas = adv("CVE-2026-0265");
  eq(M.evaluate(cas, dev({ panos: "11.1.4-h7" })).status, "conditional", "CAS unknown -> conditional");
  eq(M.evaluate(cas, dev({ panos: "11.1.4-h7", features: { cas: false } })).status, "not-exposed", "CAS off -> not exposed");
  eq(M.evaluate(cas, dev({ panos: "11.1.4-h7", features: { cas: true, authPortal: true } })).status, "affected", "CAS + portal on -> affected");
  var dec = adv("CVE-2026-0343");
  eq(M.evaluate(dec, dev({ panos: "11.1.4-h7", content: "9200", features: { decryption: false } })).coverage.status, "no-decryption", "signature needs decryption");
  eq(M.evaluate(dec, dev({ panos: "11.1.4-h7", content: "9200", features: { threatPrevention: false } })).coverage.status, "unlicensed", "no TP license");
  eq(M.evaluate(dec, dev({ panos: "11.1.4-h7", content: "9200", features: { decryption: true } })).coverage.status, "covered", "covered with decryption");
  var pq = adv("CVE-2026-0263");
  eq(M.evaluate(pq, dev({ panos: "11.1.4-h7" })).status, "conditional", "PQC unknown -> conditional");
  eq(M.evaluate(pq, dev({ panos: "11.1.4-h7", features: { pqc: false, ipsec: true } })).status, "not-exposed", "IPsec without PQC -> not exposed");
  eq(M.evaluate(pq, dev({ panos: "11.1.4-h7", features: { pqc: true } })).status, "affected", "PQC tunnels -> affected");
  eq(M.evaluate(dec, dev({ panos: "11.1.4-h7", content: "Latest", features: { decryption: true } })).coverage.status, "covered", "Latest content covers signatures");
  eq(M.evaluate(dec, dev({ panos: "11.1.4-h7", content: "9100-9999" })).coverage.status, "outdated", "old content outdated");
  eq(M.evaluate(adv("CVE-2025-0108"), dev({ panos: "11.1.4-h7", features: { mgmtExposed: true } })).risk, "elevated", "mgmt exposed");
})();

// Firewall-only vs Panorama-only advisories.
eq(M.applicability(adv("CVE-2026-0263")), "firewall", "0263: Panorama not affected");
eq(M.applicability(adv("CVE-2026-0343")), null, "0343 applies to both");
eq(status("CVE-2026-0263", { panos: "11.1.4-h7", platform: "M-600", features: { pqc: true } }), "not-exposed", "Panorama skips firewall-only CVE");
eq(M.applicability({ problem: "This issue applies only to Panorama in panorama mode.", configuration: "" }), "panorama", "Panorama-only text");
eq(M.applicability({ problem: "NOTE: PAN-OS 10.2 and PAN-OS 11.0 versions for Panorama are not impacted by these issues.", configuration: "" }), null, "version-specific note ignored");

// ---- feature preconditions: OR / AND / inverted / GlobalProtect options ----
function withConf(conf) { return Object.assign({}, adv("CVE-2026-0263"), { configuration: conf }); }
function st(conf, o) { return M.evaluate(withConf(conf), dev(Object.assign({ panos: "11.1.4-h7" }, o))).status; }
var orConf = "Customers are impacted if the following conditions are true:  1. SCTP is enabled or  2. DNS proxy object is configured.";
eq(st(orConf, { features: { sctp: false } }), "conditional", "OR: one of two off stays open");
eq(st(orConf, { features: { sctp: false, dnsProxy: false } }), "not-exposed", "OR: all off -> not exposed");
eq(st(orConf, { features: { sctp: true } }), "affected", "OR: any on -> affected");
var andConf = "All of the following must be true: 1. LLDP enabled 2. BGP routing enabled.";
eq(st(andConf, { features: { lldp: false } }), "not-exposed", "AND: one off -> not exposed");
eq(st(andConf, { features: { lldp: true } }), "conditional", "AND: one on, one unknown -> open");
eq(st(andConf, { features: { lldp: true, bgp: true } }), "affected", "AND: all on -> affected");
var gtpOff = "This issue affects only PAN-OS configurations with GTP Security disabled.";
eq(st(gtpOff, { features: { gtp: true } }), "not-exposed", "inverted: GTP enabled -> not exposed");
eq(st(gtpOff, { features: { gtp: false } }), "affected", "inverted: GTP disabled -> affected");
eq(st("This issue is applicable only to firewalls in normal (non-FIPS-CC) operational mode.", { features: { fips: true } }), "not-exposed", "FIPS-CC mode -> not exposed");
eq(st("This vulnerability affects PAN-OS firewalls configured with one or more of the following: * IPSec Tunnels * GlobalProtect Gateways", { globalprotect: true, features: { ipsec: false } }), "affected", "IPsec or GP: GP on -> affected");
eq(st("This vulnerability affects PAN-OS firewalls configured with one or more of the following: * IPSec Tunnels * GlobalProtect Gateways", { globalprotect: false, features: { ipsec: false } }), "not-exposed", "IPsec or GP: both off -> not exposed");
eq(st("NOTE: You do not need to have explicitly configured SCEP on your firewall to be at risk.", { features: { scep: false } }), "conditional", "SCEP mention that is not a precondition");
eq(st("Customers are impacted if the following conditions are true: 1. Authentication Profile with CAS is enabled. To verify, navigate to Device > User Identification > Authentication Portal Settings.", { features: { cas: true, authPortal: false } }), "affected", "verification steps are not conditions");
eq(status("CVE-2026-0342", { panos: "11.1.4-h7", features: { saml: true, clientless: false, userId: false } }) !== "not-exposed", true, "SAML service list is not a set of requirements");
eq(M.FEATURES.every(function (f) { return f.hidden || M.GROUPS.some(function (g) { return g.key === f.group; }); }), true, "every visible feature has a group");

// Whole feed: every PAN-OS advisory evaluates without throwing, for several builds.
["8.1.20", "9.1.17", "10.1.14-h4", "10.2.9-h1", "11.1.4-h7", "11.2.4", "12.1.2"].forEach(function (b) {
  ["PA-400", "PA-7000", "VM-Series", "Panorama"].forEach(function (p) {
    try { M.evaluateAll(data, dev({ panos: b, platform: p })); passes++; }
    catch (e) { fails++; log("FAIL: evaluateAll " + b + " " + p + ": " + e); }
  });
});

log(passes + " passed, " + fails + " failed");
if (fails) { if (isNode) process.exit(1); else throw new Error("tests failed"); }
