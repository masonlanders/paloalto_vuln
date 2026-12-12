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
  //   group     panel section in the form
  //   pano      also asked for Panorama; panoOnly: asked only for Panorama
  //   gp        a GlobalProtect sub-option (settles GlobalProtect advisories that need more than GP)
  //   implies   a more specific feature that stands in for a broader one
  //   neg       text that means the advisory needs the feature turned OFF ("GTP Security disabled")
  //   skip      text that means the mention is not a precondition
  var GROUPS = [
    { key: "vpn", label: "VPN & remote access" },
    { key: "auth", label: "Authentication & identity" },
    { key: "inspect", label: "Inspection & security services" },
    { key: "net", label: "Networking & routing" },
    { key: "mgmt", label: "Management & logging" }
  ];

  // CVE-2026-0342 lists every service a SAML profile can be attached to; only SAML itself is required.
  var SAML_ANY = /in use by any authentication-enabled service/i;

  var FEATURES = [
    // VPN & remote access
    { key: "ipsec", group: "vpn", label: "IPsec / IKE VPN tunnels", re: /\bIPSec\b|\bIKE(v[12])?\b|Site-to-Site VPN/i, skip: /Enable IPSec/ },
    // Answered by the GlobalProtect question, not a row of its own.
    { key: "globalprotect", hidden: true, label: "GlobalProtect portal or gateway", re: /GlobalProtect (Portal|Gateway)/i, skip: SAML_ANY },
    { key: "pqc", group: "vpn", label: "Post-quantum (PQC) ciphers on IKEv2 tunnels", hint: "Any PQC algorithm in an IKE crypto profile",
      re: /post[- ]quantum|\bPQC\b/i, implies: "ipsec" },
    { key: "ikeCert", group: "vpn", label: "IKE certificate auth with CRL/OCSP checking", hint: "IKE gateway with a certificate profile that checks revocation",
      re: /CRL or OCSP|OCSP revocation/i, implies: "ipsec" },
    { key: "aesCcm", group: "vpn", label: "AES-128-CCM in an IPsec crypto profile", re: /AES-128-CCM/, implies: "ipsec" },
    { key: "lsvpn", group: "vpn", label: "Large Scale VPN (LSVPN) satellites", re: /\bLSVPN\b|Large Scale VPN/i },
    { key: "clientless", group: "vpn", label: "GlobalProtect Clientless VPN", re: /Clientless VPN/i, skip: SAML_ANY },
    { key: "gpThirdParty", group: "vpn", gp: true, label: "Third-party VPN clients on GlobalProtect", re: /third-party VPN clients/i, implies: "globalprotect" },
    { key: "gpCookies", group: "vpn", gp: true, label: "GlobalProtect authentication override cookies", re: /authentication override cookies|cookie for authentication override/i, implies: "globalprotect" },
    { key: "gpClientCert", group: "vpn", gp: true, label: "GlobalProtect client certificate authentication", re: /client certificate (authentication|verification)/i, implies: "globalprotect" },
    { key: "gpSslVpn", group: "vpn", gp: true, label: "GlobalProtect SSL VPN tunnel mode or fallback", re: /SSL VPN (either )?as a fallback|SSL VPN fallback/i, implies: "globalprotect" },
    { key: "gpPasscode", group: "vpn", gp: true, label: "GlobalProtect app disable/disconnect passcode", re: /Allow with Passcode/i, implies: "globalprotect" },
    { key: "gpLocalNet", group: "vpn", gp: true, label: "GlobalProtect split tunnel: local network access", re: /direct access to the local network/i, implies: "globalprotect" },
    { key: "sdwan", group: "vpn", label: "SD-WAN with Direct Internet Access", re: /SD-WAN Interface Profile/i },
    { key: "macsec", group: "vpn", label: "NGFW cluster with MACsec (PA-7500)", re: /\bMACsec\b/ },

    // Authentication & identity
    { key: "authPortal", group: "auth", label: "Authentication Portal (Captive Portal)", re: /Authentication Portal|Captive Portal/i, implies: "userId", skip: SAML_ANY },
    { key: "userId", group: "auth", label: "User-ID", re: /User-ID/i, skip: SAML_ANY },
    { key: "tsa", group: "auth", label: "User-ID Terminal Server Agent", re: /Terminal Server Agent/i, implies: "userId" },
    { key: "ntlm", group: "auth", label: "NTLM authentication", re: /\bNTLM\b/, implies: "userId" },
    { key: "cie", group: "auth", label: "Cloud Identity Engine", re: /Cloud Identity Engine/i },
    { key: "saml", group: "auth", pano: true, label: "SAML authentication", re: /\bSAML\b/ },
    { key: "cas", group: "auth", pano: true, label: "Cloud Authentication Service", re: /Cloud Authentication Service|\bCAS\b/ },
    { key: "radius", group: "auth", pano: true, label: "RADIUS authentication", hint: "Including CHAP or PAP", re: /\bRADIUS\b/ },
    { key: "mfa", group: "auth", pano: true, label: "Multi-factor authentication (MFA)", re: /Multi-Factor Authentication|\bMFA\b/i },
    { key: "scep", group: "auth", label: "SCEP certificate profile", re: /\bSCEP\b/, skip: /do not need to have explicitly configured SCEP/i },
    { key: "hsm", group: "auth", pano: true, label: "Hardware Security Module (Luna HSM)", re: /Hardware Security Module|\bHSM\b/ },

    // Inspection & security services
    { key: "decryption", group: "inspect", label: "SSL/TLS decryption", hint: "Forward proxy or inbound inspection", re: /decrypt|SSL Forward Proxy|SSL Inbound Inspection/i },
    { key: "decryptExclusions", group: "inspect", label: "Predefined decryption exclusions", re: /Decryption Exclusions/i, implies: "decryption" },
    { key: "http2", group: "inspect", pano: true, label: "HTTP/2 inspection or HTTP/2 support", re: /HTTP\/2/ },
    { key: "dnsSecurity", group: "inspect", label: "DNS Security", re: /DNS Security/i },
    { key: "webProxy", group: "inspect", label: "Web proxy (explicit or transparent)", re: /web proxy|explicit proxy|URL proxy/i },
    { key: "urlFiltering", group: "inspect", label: "URL Filtering profiles in security rules", re: /URL Filtering profile/i },
    { key: "urlCustom", group: "inspect", label: "Custom URL categories, EDLs or URL response pages",
      re: /URL filtering is enabled with customized response|custom URL Filtering HTML response|custom URL category|External Dynamic List/i, implies: "urlFiltering" },
    { key: "wildfire", group: "inspect", label: "WildFire", re: /WildFire services/i },
    { key: "gtp", group: "inspect", label: "GTP Security", re: /GTP security/i, neg: /GTP Security (is )?disabled/i },
    { key: "sctp", group: "inspect", label: "SCTP Security", re: /\bSCTP\b/ },

    // Networking & routing
    { key: "dnsProxy", group: "net", label: "DNS Proxy", re: /DNS Proxy/i },
    { key: "ipv6", group: "net", label: "IPv6 on any interface", re: /IPv6/ },
    { key: "ospfv3", group: "net", label: "OSPFv3 routing", re: /OSPFv3/, implies: "ipv6" },
    { key: "bgp", group: "net", label: "BGP routing", re: /\bBGP\b/ },
    { key: "lldp", group: "net", label: "LLDP", re: /\bLLDP\b/ },

    // Management & logging
    { key: "xmlApi", group: "mgmt", pano: true, label: "XML API access", re: /XML API/ },
    { key: "telnet", group: "mgmt", pano: true, label: "Telnet service", re: /Telnet service/i },
    { key: "sshCiphers", group: "mgmt", pano: true, label: "SSH with CHACHA20-POLY1305 or ETM ciphers", re: /CHACHA20|Encrypt-then-MAC/i },
    { key: "fips", group: "mgmt", pano: true, label: "FIPS-CC mode", re: /FIPS-CC/, neg: /non-FIPS-CC/i },
    { key: "customRole", group: "mgmt", pano: true, label: "Custom admin roles", re: /custom role/i },
    { key: "logForwarding", group: "mgmt", pano: true, label: "Log forwarding", re: /log forwarding/i },
    { key: "syslogAfterChange", group: "mgmt", pano: true, label: "after-change-detail field in custom syslog", re: /after-change-detail/i, implies: "logForwarding" },
    { key: "schedExport", group: "mgmt", pano: true, label: "Scheduled configuration exports", re: /scheduled configuration export/i },
    { key: "sysProxy", group: "mgmt", pano: true, label: "System proxy server for updates", re: /system proxy server/i },
    { key: "dynUpdates", group: "mgmt", pano: true, label: "Dynamic updates direct from the update server", hint: "Not only content pushed from Panorama", re: /dynamic updates from an update server/i },
    { key: "collectorGroup", group: "mgmt", pano: true, panoOnly: true, label: "Log Collector / Collector Group", re: /Collector Group/i },
    { key: "panoCustomCert", group: "mgmt", pano: true, panoOnly: true, label: "Custom certificate auth with managed firewalls",
      re: /custom certificate authentication/i, neg: /not applicable when custom certificate authentication/i }
  ];

  // "One or more of", "either", "any of the following", or numbered/bulleted items joined by "or".
  var OR_RE = /\beither\b|one or more of the following|any of the following|\bor\s*(\d+\.|\*)|\w,\s+or\s+\w/i;
  // Verification steps that follow the conditions mention menus and features that are not requirements.
  var STEPS_RE = /\b(To (check|verify|determine)|You (can|should) (verify|check|determine|find)|Follow these steps|Use the following steps|Navigate to)\b/;

  function conditionText(adv) {
    var t = adv.configuration || "";
    var m = STEPS_RE.exec(t);
    return m && m.index > 40 ? t.slice(0, m.index) : t;
  }
  var AND_RE = /all of the following|all three of the following|both of the following/i;

  /** Features an advisory's required-configuration text depends on, most specific first. */
  function featuresFor(adv) {
    var text = conditionText(adv);
    if (!hasSpecialConfiguration(adv)) return [];
    var needed = FEATURES.filter(function (x) { return x.re.test(text) && !(x.skip && x.skip.test(text)); });
    // A more specific feature stands in for the one it implies (PQC tunnels are IKE tunnels).
    var implied = needed.map(function (x) { return x.implies; }).filter(Boolean);
    return needed.filter(function (x) { return implied.indexOf(x.key) === -1; });
  }

  /**
   * Settle a configuration-dependent advisory from the user's answers.
   * Returns "settled" when the answers decided it, else "open".
   */
  function resolveFeatures(adv, f, out, only) {
    var text = conditionText(adv);
    var needed = featuresFor(adv);
    if (only) needed = needed.filter(only);
    if (!needed.length) return "none";
    // For an inverted requirement ("GTP Security disabled") the exposing answer is No.
    var exposing = function (x) { var v = f[x.key]; if (v == null) return null; return x.neg && x.neg.test(text) ? !v : v; };
    var off = needed.filter(function (x) { return exposing(x) === false; });
    var on = needed.filter(function (x) { return exposing(x) === true; });
    var label = function (x) { return x.neg && x.neg.test(text) ? x.label + " turned off" : x.label; };
    var names = function (xs) { return xs.map(label).join(", "); };
    var isOr = OR_RE.test(text) && !AND_RE.test(text);
    if (off.length === needed.length) {
      out.status = "not-exposed";
      out.reasons = [needed.length === 1
        ? "Requires " + label(off[0]) + ", which does not match this device."
        : "Requires " + names(off) + (isOr ? "; none" : "; these") + " do not match this device."];
      return "settled";
    }
    if (off.length && !isOr) {
      out.status = "not-exposed";
      out.reasons = ["Requires all listed conditions; " + names(off) + " does not match this device."];
      return "settled";
    }
    if (on.length === needed.length || (isOr && on.length)) {
      out.status = "affected";
      out.reasons = ["Uses " + names(on) + ", which this advisory requires. Confirm the details under “Required configuration”."];
      return "settled";
    }
    if (on.length) out.reasons.push("You use " + names(on) + ", mentioned in the required configuration.");
    return "open";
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
    var feats = Object.assign({}, device.features || {});
    feats.globalprotect = onPanorama ? false : device.globalprotect === false ? false : device.globalprotect === true ? true : undefined;
    if (out.status === "conditional") resolveFeatures(adv, feats, out);
    else if (needsGP && out.status === "affected") {
      // GlobalProtect is in use; some advisories also need a specific GlobalProtect option.
      var extra = function (x) { return x.key !== "globalprotect"; };
      if (featuresFor(adv).filter(extra).length && resolveFeatures(adv, feats, out) === "open") {
        out.status = "conditional";
        out.reasons.push("Also needs other configuration; see “Required configuration”.");
      }
    }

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
    parseVersion: parseVersion, isPanorama: isPanorama, FEATURES: FEATURES, GROUPS: GROUPS, featuresFor: featuresFor, applicability: applicability, compareVersions: cmp, formatVersion: fmt,
    evalRange: evalRange, evaluate: evaluate, evaluateAll: evaluateAll,
    recommendFix: recommendFix, fixedTargets: fixedTargets, threatCoverage: threatCoverage,
    requiresGlobalProtect: requiresGlobalProtect, isManagementIssue: isManagementIssue, SEV_ORDER: SEV_ORDER
  };
})(typeof window !== "undefined" ? window : globalThis);
