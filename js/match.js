/*
 * Matching engine: decides whether a device profile is affected by an advisory.
 * Plain script (no modules) so it runs in the browser and in the JSC test runner.
 *
 * Device profile:
 *   { platform: "PA-400" | ... | "VM-Series" | "Panorama", panos: "11.1.4-h7",
 *     content: "8950-9254" (optional), globalprotect: true|false }
 */
(function (root) {
  "use strict";

  var VER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-h(\d+))?$/;

  function parseVersion(s) {
    var m = VER_RE.exec(String(s || "").trim());
    if (!m) return null;
    return { major: +m[1], minor: +m[2], patch: +m[3], hotfix: m[4] ? +m[4] : 0,
             branch: m[1] + "." + m[2], line: m[1] + "." + m[2] + "." + m[3] };
  }

  function cmp(a, b) {
    return (a.major - b.major) || (a.minor - b.minor) || (a.patch - b.patch) || (a.hotfix - b.hotfix);
  }

  function fmt(v) {
    return v.line + (v.hotfix ? "-h" + v.hotfix : "");
  }

  // ---- Platform qualifiers ("< 10.2.4 on Panorama", "on PA-7000 Series", ...) ----

  function isPanorama(platform) { return /^(Panorama|M-\d+)/i.test(String(platform || "")); }

  // PA-5450 -> 5400, PA-7050 -> 7000, PA-410 -> 400: model numbers collapse to their series.
  function paSeries(n) { return Math.floor(+n / 100) * 100; }

  /** Returns true/false if the qualifier text names platforms, null if it names none. */
  function qualifierAppliesTo(qual, platform) {
    var names = qual.toLowerCase().match(/panorama|m-\d+|vm-series|cn-series|pa-\d+/g);
    if (!names) return null;
    var p = String(platform || "");
    var pm = /^PA-(\d+)/.exec(p);
    return names.some(function (n) {
      if (n === "panorama" || /^m-/.test(n)) return isPanorama(p);
      if (n === "vm-series") return p === "VM-Series";
      if (n === "cn-series") return p === "CN-Series";
      return !!pm && paSeries(n.slice(3)) === paSeries(pm[1]);
    });
  }

  // ---- Range strings ("< 11.2.4-h26, < 11.2.7-h26", "<= 9.1.3", "10.2.*", "All", "None") ----

  /**
   * Evaluate one branch row's affected string for a version.
   * Returns { status: "affected"|"unaffected"|"unknown", platformMismatch, needsGP }.
   */
  function evalRange(text, v, platform, fixedText) {
    var res = { status: "unknown", platformMismatch: false, needsGP: false };
    var t = String(text || "").trim();
    // Empty "affected" with "fixed: All" is how the feed marks an unaffected branch.
    if (!t) {
      var f = String(fixedText || "").trim();
      // "All", "All on Panorama", "11.1.0" or ">= 11.1.0": every build of the branch is fixed.
      if (/^all\b/i.test(f) || /^(>=\s*)?\d+\.\d+\.0$/.test(f)) res.status = "unaffected";
      return res;
    }

    var clauses = t.split(",").map(function (c) { return c.trim(); }).filter(Boolean);
    var uppers = [], lowers = [], anyAll = false, anyNone = false, parsed = 0, skipped = 0;

    clauses.forEach(function (c) {
      var qual = "";
      var on = /\s(on|with)\s(.*)$/i.exec(c);
      if (on) {
        qual = on[2];
        c = c.slice(0, on.index).trim();
        if (/globalprotect/i.test(qual)) res.needsGP = true;
        var ap = qualifierAppliesTo(qual, platform);
        if (ap === false) {
          if (!/^none$/i.test(c)) res.platformMismatch = true;
          parsed++; skipped++; return;
        }
      }
      var m;
      if (/^all$/i.test(c)) { anyAll = true; parsed++; }
      else if (/^none$/i.test(c)) { anyNone = true; parsed++; }
      else if ((m = /^(<=?)\s*(\S+)$/.exec(c)) && parseVersion(m[2])) {
        uppers.push({ v: parseVersion(m[2]), inclusive: m[1] === "<=" }); parsed++;
      } else if ((m = /^>=\s*(\S+)$/.exec(c)) && parseVersion(m[1])) {
        lowers.push(parseVersion(m[1])); parsed++;
      } else if ((m = /^(\d+)\.(\d+)\.\*$/.exec(c))) {
        if (v.major === +m[1] && v.minor === +m[2]) anyAll = true;
        parsed++;
      } else if ((m = /^(\d+\.\d+)\s+(all|none)$/i.exec(c))) {
        // Generic-row form: "11.1 None, 9.1 All".
        if (m[1] === v.branch) { if (/all/i.test(m[2])) anyAll = true; else anyNone = true; }
        parsed++;
      } else if (parseVersion(c)) {
        if (cmp(parseVersion(c), v) === 0) anyAll = true;
        parsed++;
      }
    });

    if (!parsed) return res;
    // Every clause names a different platform: this device isn't covered by the row.
    if (skipped === clauses.length) { res.status = "unaffected"; return res; }
    if (anyAll) { res.status = "affected"; return res; }
    if (lowers.length && lowers.every(function (l) { return cmp(v, l) < 0; })) {
      res.status = "unaffected"; return res;
    }
    if (uppers.length) {
      // Fixed if the same maintenance line (x.y.z) has a fix at or below this build.
      var sameLineFixed = uppers.some(function (u) {
        return u.v.line === v.line && (u.inclusive ? cmp(v, u.v) > 0 : cmp(v, u.v) >= 0);
      });
      var below = uppers.some(function (u) {
        return u.inclusive ? cmp(v, u.v) <= 0 : cmp(v, u.v) < 0;
      });
      res.status = !sameLineFixed && below ? "affected" : "unaffected";
      return res;
    }
    if (anyNone || res.platformMismatch) res.status = "unaffected";
    return res;
  }

  // ---- Conditions in the "required configuration" / problem text ----

  // A sentence that makes a GlobalProtect portal/gateway a precondition,
  // e.g. "applicable only to ... firewalls configured with GlobalProtect gateway or portal".
  var GP_PRECOND = /(only|requires?|required|must|configured with|enabled|exposed if|impacted if|vulnerable if)[^.]{0,160}globalprotect\s+(portal|gateway)|globalprotect\s+(portal|gateway)[^.]{0,80}(must be|is|are)\s+(enabled|configured)/i;
  // ...but not when GlobalProtect is just one of several login surfaces.
  var GP_ONE_OF = /(any|other) login interfaces?|(management|captive portal)[^.]{0,60}(or|and)[^.]{0,30}globalprotect/i;

  function requiresGlobalProtect(adv) {
    var text = adv.configuration || adv.problem || "";
    return GP_PRECOND.test(text) && !GP_ONE_OF.test(text);
  }

  function hasSpecialConfiguration(adv) {
    var c = (adv.configuration || "").trim();
    return !!c && !/no special configuration/i.test(c);
  }

  // Threat signature coverage, e.g. "Threat ID 510058 (... content version 9183-10399 and later)".
  function threatCoverage(adv) {
    var w = adv.workaround || "";
    var ids = (w.match(/Threat IDs?\s+([\d,\s and]+)/i) || [])[1];
    var cv = /content versions?\s+(\d+)(?:-(\d+))?/i.exec(w);
    if (!cv) return null;
    return {
      threatIds: ids ? ids.replace(/\s+and\s+/g, ", ").replace(/[\s,]+$/, "").trim() : null,
      minContent: +cv[1],
      minContentLabel: cv[1] + (cv[2] ? "-" + cv[2] : ""),
      needsDecryption: /requires SSL Decryption/i.test(w)
    };
  }

  // "Latest" means content updates install automatically: every published signature is present.
  function contentMajor(s) {
    var t = String(s || "").trim();
    if (/^latest\b/i.test(t)) return Infinity;
    var m = /^(\d+)/.exec(t);
    return m ? +m[1] : null;
  }

  // ---- Security features the user can answer (Yes / No / Unknown) ----

  // Features that show up as preconditions in advisories' "required configuration" text.
  var FEATURES = [
    { key: "decryption", label: "SSL/TLS decryption", re: /decryption/i },
    { key: "ipsec", label: "IPsec / IKE VPN", re: /\bIPSec\b|\bIKE(v[12])?\b/i },
    { key: "pqc", label: "Post-quantum (PQC) ciphers on IKEv2 tunnels", hint: "Any PQC algorithm in an IKE crypto profile",
      re: /post[- ]quantum|\bPQC\b/i, implies: "ipsec" },
    { key: "authPortal", label: "Authentication Portal (Captive Portal)", re: /Authentication Portal|Captive Portal/i },
    { key: "userId", label: "User-ID", re: /User-ID/i },
    { key: "saml", label: "SAML authentication", re: /\bSAML\b/ },
    { key: "cas", label: "Cloud Authentication Service", re: /Cloud Authentication Service|\bCAS\b/ },
    { key: "clientless", label: "GlobalProtect Clientless VPN", re: /Clientless VPN/i },
    { key: "dnsSecurity", label: "DNS Security", re: /DNS Security/i },
    { key: "webProxy", label: "Web proxy", re: /web proxy|explicit proxy/i }
  ];

  function resolveFeatures(adv, f, out) {
    var text = adv.configuration || "";
    var needed = FEATURES.filter(function (x) { return x.re.test(text); });
    // A more specific feature stands in for the one it implies (PQC tunnels are IKE tunnels).
    var implied = needed.map(function (x) { return x.implies; }).filter(Boolean);
    needed = needed.filter(function (x) { return implied.indexOf(x.key) === -1; });
    if (!needed.length) return;
    var off = needed.filter(function (x) { return f[x.key] === false; });
    var on = needed.filter(function (x) { return f[x.key] === true; });
    var names = function (xs) { return xs.map(function (x) { return x.label; }).join(", "); };
    if (needed.length === 1 && off.length === 1) {
      out.status = "not-exposed";
      out.reasons = ["Requires " + off[0].label + ", which is not in use."];
    } else if (off.length && /all of the following|following conditions/i.test(text)) {
      out.status = "not-exposed";
      out.reasons = ["Requires all listed conditions; " + names(off) + " not in use."];
    } else if (on.length === needed.length) {
      out.status = "affected";
      out.reasons = ["Uses " + names(on) + ", which this advisory requires. Confirm the details under “Required configuration”."];
    } else if (on.length) {
      out.reasons.push("You use " + names(on) + ", mentioned in the required configuration.");
    }
  }

  function isManagementIssue(adv) {
    return /management (web )?interface/i.test((adv.title || "") + " " + (adv.problem || "").slice(0, 600));
  }

  /**
   * "firewall" when the advisory says Panorama is not affected (or applies only to firewalls),
   * "panorama" when it applies only to Panorama, else null.
   */
  function applicability(adv) {
    var sentences = String((adv.problem || "") + "\n" + (adv.configuration || "")).split(/(?<=\.)\s+|\n+/);
    var result = null;
    sentences.forEach(function (st) {
      // "Panorama, Cloud NGFW, and Prisma Access are not impacted by this vulnerability."
      var m = /^(.*?)\b(?:is|are) not (?:affected|impacted)\b(.*)$/i.exec(st);
      if (m && /\bPanorama\b/.test(m[1]) && !/firewall|PA-Series|VM-Series/i.test(m[1]) &&
          !/\d+\.\d+/.test(m[1]) && !/\bby CVE-/i.test(m[2])) result = "firewall";
      // "This issue is applicable only to PAN-OS firewalls ..." with no mention of Panorama.
      if (/\b(?:applicable|applies)\s+(?:only\s+)?to\b/i.test(st)) {
        var fw = /firewall|PA-Series|VM-Series|CN-Series/i.test(st), pano = /\bPanorama\b/.test(st);
        if (fw && !pano && /\bonly\b/i.test(st)) result = result || "firewall";
        if (pano && !fw && /\bonly\b/i.test(st)) result = "panorama";
      }
    });
    return result;
  }

  // ---- Remediation: pick the fixed build to upgrade to ----

  function fixedTargets(fixedText) {
    return String(fixedText || "").split(",").map(function (c) {
      var m = />=?\s*(\d+\.\d+\.\d+(?:-h\d+)?)(\s*\(ETA[^)]*\))?/.exec(c);
      return m ? { v: parseVersion(m[1]), eta: m[2] ? m[2].replace(/[()]/g, "").replace(/^\s*ETA:?\s*/i, "").trim() : null } : null;
    }).filter(function (x) { return x && x.v; });
  }

  /** Smallest fixed build >= current, preferring the current maintenance line. */
  function recommendFix(branchRow, v) {
    if (!branchRow) return null;
    var targets = fixedTargets(branchRow.fixed).filter(function (t) { return cmp(t.v, v) > 0; });
    if (!targets.length) return null;
    targets.sort(function (a, b) { return cmp(a.v, b.v); });
    var same = targets.filter(function (t) { return t.v.line === v.line; });
    var pick = same[0] || targets[0];
    return { version: fmt(pick.v), eta: pick.eta, sameLine: !!same.length };
  }

  // ---- Main entry point ----

  var SEV_ORDER = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFORMATIONAL: 4, NONE: 5 };

  /**
   * Evaluate one advisory against a device. Returns null if the advisory is
   * not about PAN-OS at all, else:
   * { status: "affected"|"conditional"|"not-exposed"|"unaffected"|"unknown",
   *   reasons: [..], fix, coverage, branchRow }
   */
  function rowBranch(b) {
    var m = /^PAN-OS(?:\s+Firewall)?\s+(\d+\.\d+)(?:\.\d+)?$/i.exec(String(b && b.product || "").trim());
    return m ? m[1] : null;
  }

  function evaluate(adv, device) {
    var v = parseVersion(device.panos);
    if (!v) throw new Error("Invalid PAN-OS version: " + device.panos);
    var onPanorama = isPanorama(device.platform);

    var rows = (adv.branches || []).filter(function (b) { return /^PAN-OS\b/.test(b.product.trim()); });
    if (!rows.length) return null;

    // Row for this branch ("PAN-OS 11.1", or "PAN-OS Firewall 11.1.0"), else a generic "PAN-OS" row.
    var row = rows.filter(function (b) { return rowBranch(b) === v.branch; })[0] ||
              rows.filter(function (b) {
                return /^PAN-OS(\s+all)?$/i.test(b.product.trim()) && (b.affected.trim() || b.fixed.trim());
              })[0] || null;
    var hasBranchRows = rows.some(function (b) { return rowBranch(b) !== null; });

    var out = { status: "unknown", reasons: [], fix: null, coverage: threatCoverage(adv), branchRow: row };

    // 1) Exact build list is authoritative when it covers this branch.
    var list = adv.affectedList || [];
    var exactForBranch = list.filter(function (s) {
      var p = parseVersion(s.replace(/^(PAN-OS|Panorama)\s+/, ""));
      return p && p.branch === v.branch;
    });
    var rangeRes = row ? evalRange(row.affected, v, device.platform, row.fixed) : null;
    var branchListed = list.indexOf("PAN-OS " + v.branch) !== -1;

    var versionHit;
    if (exactForBranch.length) {
      versionHit = exactForBranch.some(function (s) {
        return cmp(parseVersion(s.replace(/^(PAN-OS|Panorama)\s+/, "")), v) === 0;
      });
    } else if (branchListed && !(rangeRes && rangeRes.status !== "unknown" && rowBranch(row) === v.branch)) {
      out.reasons.push("Advisory lists PAN-OS " + v.branch + " as affected without build ranges; check the advisory.");
      return out;
    } else if (rangeRes && rangeRes.status !== "unknown") {
      versionHit = rangeRes.status === "affected";
    } else if (!row && hasBranchRows) {
      // Advisory lists specific branches, and this one isn't among them.
      versionHit = false;
    } else {
      out.reasons.push("No machine-readable version data; check the advisory.");
      return out;
    }

    if (!versionHit) {
      out.status = "unaffected";
      return out;
    }

    out.fix = recommendFix(row, v);
    out.status = "affected";

    // 2) Platform restrictions ("on Panorama", "on PA-7000 Series").
    if (rangeRes && rangeRes.platformMismatch && rangeRes.status !== "affected") {
      out.status = "not-exposed";
      out.reasons.push("This version is affected only on other platforms (" + row.affected.trim() + ").");
      return out;
    }

    // 2b) Firewall-only or Panorama-only advisories, from their applicability statements.
    var scope = applicability(adv);
    if (onPanorama && scope === "firewall") {
      out.status = "not-exposed";
      out.reasons.push("The advisory says Panorama is not affected.");
      return out;
    }
    if (!onPanorama && scope === "panorama") {
      out.status = "not-exposed";
      out.reasons.push("The advisory applies only to Panorama.");
      return out;
    }

    // 3) GlobalProtect requirement.
    var needsGP = (rangeRes && rangeRes.needsGP) || requiresGlobalProtect(adv);
    if (needsGP) {
      if (onPanorama || device.globalprotect === false) {
        out.status = "not-exposed";
        out.reasons.push("Requires a GlobalProtect portal or gateway, which is not in use.");
        return out;
      }
      out.reasons.push("Requires GlobalProtect, which is in use.");
      // GlobalProtect plus other preconditions ("all of the following conditions").
      if (/following conditions|all of the following|and\s*\n|\b2\.\s/i.test(adv.configuration || "")) {
        out.status = "conditional";
        out.reasons.push("Also needs other configuration; see “Required configuration”.");
      }
    }

    // 4) Other configuration preconditions the user has to confirm.
    if (hasSpecialConfiguration(adv) && !needsGP) {
      out.status = "conditional";
      out.reasons.push("Only exposed with a specific configuration; see “Required configuration”.");
    }

    // 4b) Resolve configuration preconditions from the features the user answered.
    if (out.status === "conditional") resolveFeatures(adv, device.features || {}, out);

    // 4c) Management-interface issues: exposure of the interface is the main risk factor.
    if (isManagementIssue(adv)) {
      var mg = (device.features || {}).mgmtExposed;
      if (mg === true) { out.risk = "elevated"; out.reasons.push("Management interface is reachable from untrusted networks: highest risk. Restrict access now."); }
      else if (mg === false) { out.risk = "reduced"; out.reasons.push("Risk reduced: management access is restricted to trusted addresses."); }
    }

    // 5) Content-version based signature coverage (a mitigation, not a fix).
    if (out.coverage) {
      var f = device.features || {};
      var have = contentMajor(device.content);
      out.coverage.status = have == null ? "unknown" : (have >= out.coverage.minContent ? "covered" : "outdated");
      if (f.threatPrevention === false) out.coverage.status = "unlicensed";
      else if (out.coverage.needsDecryption && f.decryption === false) out.coverage.status = "no-decryption";
    }
    return out;
  }

  function score(a) { var s = a.threatScore != null ? a.threatScore : a.baseScore; return s == null ? -1 : +s; }

  function evaluateAll(advisories, device) {
    var results = [];
    advisories.forEach(function (adv) {
      var r = evaluate(adv, device);
      if (r) results.push({ adv: adv, result: r });
    });
    var stOrder = { affected: 0, conditional: 1, unknown: 2, "not-exposed": 3, unaffected: 4 };
    results.sort(function (a, b) {
      return (stOrder[a.result.status] - stOrder[b.result.status]) ||
        ((SEV_ORDER[a.adv.severity] ?? 9) - (SEV_ORDER[b.adv.severity] ?? 9)) ||
        (score(b.adv) - score(a.adv)) ||
        String(b.adv.published).localeCompare(String(a.adv.published));
    });
    return results;
  }

  root.PanMatch = {
    parseVersion: parseVersion, isPanorama: isPanorama, FEATURES: FEATURES, applicability: applicability, compareVersions: cmp, formatVersion: fmt,
    evalRange: evalRange, evaluate: evaluate, evaluateAll: evaluateAll,
    recommendFix: recommendFix, fixedTargets: fixedTargets, threatCoverage: threatCoverage,
    requiresGlobalProtect: requiresGlobalProtect, SEV_ORDER: SEV_ORDER
  };
})(typeof window !== "undefined" ? window : globalThis);
