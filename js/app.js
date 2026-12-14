(function () {
  "use strict";
  var M = window.PanMatch;
  var advisories = [];
  var preferred = {};  // TAC preferred build per branch (data/preferred.json, kept by hand)
  var releases = [];   // newest build per PAN-OS branch (data/releases.json, from endoflife.date)
  var lastResults = [];
  var STORAGE_KEY = "panos-check:device";
  var VISIT_KEY = "panos-check:visits";
  var prevVisit = null;   // ISO time of the visit before this one; advisories after it are "new"
  var onlyNew = false;
  var feedInfo = null;    // advisories.json header (generatedAt etc.)
  var $ = function (id) { return document.getElementById(id); };
  var form = $("device-form");

  // ---------- hardware catalog ----------
  // Matching works on the series (PA-5450 -> PA-5400), so listing exact models is
  // only for the user's convenience. Values are what the matcher receives.
  var HARDWARE = [
    { group: "PA-400 Series", models: ["PA-410", "PA-415", "PA-415-5G", "PA-440", "PA-445", "PA-450", "PA-450R", "PA-455", "PA-455-5G", "PA-460"] },
    { group: "PA-500 Series (5th gen, PAN-OS 12.1+)", models: ["PA-501", "PA-505", "PA-510", "PA-520", "PA-520-5G", "PA-540", "PA-545-POE", "PA-550", "PA-555-POE", "PA-560"] },
    { group: "PA-1400 Series", models: ["PA-1410", "PA-1420"] },
    { group: "PA-3400 Series", models: ["PA-3410", "PA-3420", "PA-3430", "PA-3440"] },
    { group: "PA-3500 Series", models: [["PA-3500", "PA-3500 Series (any model)"]] },
    { group: "PA-5400 Series", models: ["PA-5410", "PA-5420", "PA-5430", "PA-5440", "PA-5445", "PA-5450"] },
    { group: "PA-5500 Series", models: [["PA-5500", "PA-5500 Series (any model)"]] },
    { group: "PA-7500 Series", models: ["PA-7500"] },
    { group: "Earlier models", models: [
      ["PA-200", "PA-200"], ["PA-220", "PA-220"], ["PA-220R", "PA-220R"], ["PA-500-legacy", "PA-500 (original)"],
      ["PA-820", "PA-820"], ["PA-850", "PA-850"],
      ["PA-3020", "PA-3020"], ["PA-3050", "PA-3050"], ["PA-3060", "PA-3060"],
      ["PA-3220", "PA-3220"], ["PA-3250", "PA-3250"], ["PA-3260", "PA-3260"],
      ["PA-5020", "PA-5020"], ["PA-5050", "PA-5050"], ["PA-5060", "PA-5060"],
      ["PA-5220", "PA-5220"], ["PA-5250", "PA-5250"], ["PA-5260", "PA-5260"], ["PA-5280", "PA-5280"],
      ["PA-7050", "PA-7050"], ["PA-7080", "PA-7080"]] },
    { group: "Virtual and container", models: [["VM-Series", "VM-Series"], ["CN-Series", "CN-Series"]] },
    { group: "Panorama", models: [["M-300", "Panorama M-300"], ["M-700", "Panorama M-700"], ["M-200", "Panorama M-200"],
      ["M-600", "Panorama M-600"], ["M-500", "Panorama M-500"], ["M-100", "Panorama M-100"], ["Panorama", "Panorama virtual appliance"]] }
  ];

  // Hardware end-of-sale / end-of-life dates, from Palo Alto's published list:
  // https://www.paloaltonetworks.com/services/support/end-of-life-announcements/hardware-end-of-life-dates
  // (checked Dec 2026). Models not listed have no announced dates.
  var LIFECYCLE_SOURCE = "https://www.paloaltonetworks.com/services/support/end-of-life-announcements/hardware-end-of-life-dates";
  var LIFECYCLE = {};
  [
    [["PA-410", "PA-415", "PA-440", "PA-445", "PA-450", "PA-455", "PA-460"], "2027-03-22", "2032-03-21"],
    [["PA-5450"], "2026-11-22", "2031-11-21"],
    [["PA-7050", "PA-7080"], "2025-12-31", "2030-12-31"],
    [["PA-220R"], "2025-01-31", "2030-01-31"],
    [["PA-820", "PA-850"], "2024-08-31", "2029-08-31"],
    [["M-200", "M-600"], "2024-02-15", "2029-02-15"],
    [["PA-3220", "PA-3250", "PA-3260", "PA-5220", "PA-5250", "PA-5260", "PA-5280"], "2023-08-31", "2028-08-31"],
    [["PA-220"], "2023-01-31", "2028-01-31"],
    [["M-500"], "2020-02-29", "2025-02-28"],
    [["PA-3020", "PA-3050", "PA-3060"], "2019-10-31", "2024-10-31"],
    [["PA-5020", "PA-5050", "PA-5060"], "2019-01-31", "2024-01-31"],
    [["PA-200", "PA-500-legacy", "M-100"], "2018-10-31", "2023-10-31"]
  ].forEach(function (row) { row[0].forEach(function (m) { LIFECYCLE[m] = { eos: row[1], eol: row[2] }; }); });

  /** { state: "eol" | "eos" | "eos-soon", eos, eol } or null when nothing is announced. */
  function lifecycle(model) {
    var l = LIFECYCLE[model];
    if (!l) return null;
    var today = new Date().toISOString().slice(0, 10);
    var state = l.eol <= today ? "eol" : l.eos <= today ? "eos" : "eos-soon";
    return { state: state, eos: l.eos, eol: l.eol };
  }

  function lifeBadge(model) {
    var l = lifecycle(model);
    if (!l) return "";
    var txt = { eol: "End of life", eos: "End of sale", "eos-soon": "EoS " + l.eos.slice(0, 7) }[l.state];
    return '<span class="life life-' + l.state + '" title="End of sale ' + fmtDay(l.eos) + " · End of life " + fmtDay(l.eol) + '">' + txt + "</span>";
  }

  function lifeNotice(model) {
    var l = lifecycle(model);
    if (!l) return "";
    var name = esc(labelFor(model));
    var msg = {
      eol: "<b>" + name + " reached end of life on " + fmtDay(l.eol) + ".</b> Palo Alto no longer provides software updates, security fixes or support for it. Plan a replacement. Some fixes below may not be installable on this hardware.",
      eos: "<b>" + name + " is end of sale</b> since " + fmtDay(l.eos) + ". It stays supported until end of life on <b>" + fmtDay(l.eol) + "</b>; plan its replacement before then.",
      "eos-soon": "<b>" + name + " reaches end of sale on " + fmtDay(l.eos) + "</b>, and end of life on " + fmtDay(l.eol) + "."
    }[l.state];
    var kind = M.isPanorama(platformForMatch(model)) ? "Panorama appliance" : "firewall";
    var reach = CONTACT_KEY
      ? '<span class="reach">If you need assistance procuring a new ' + kind + ', please <button type="button" data-contact="' + esc(model) + '">reach out</button>.</span>'
      : "";
    return '<div class="notice notice-' + l.state + '"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M8 4.5v4M8 11v.5"/></svg><p>' + msg +
      ' <a href="' + LIFECYCLE_SOURCE + '" target="_blank" rel="noopener noreferrer">Lifecycle dates ↗</a>' + reach + "</p></div>";
  }

  // ---- which PAN-OS branches each model runs ----
  // From Palo Alto's compatibility matrix (checked Dec 11, 2026):
  // https://docs.paloaltonetworks.com/compatibility-matrix/reference/supported-os-releases-by-model
  // The matrix covers 10.1 and later only; models no longer in it are left out (unknown).
  var COMPAT_SOURCE = "https://docs.paloaltonetworks.com/compatibility-matrix/reference/supported-os-releases-by-model";
  var ALL_BR = ["10.1", "10.2", "11.0", "11.1", "11.2", "12.1", "12.2"];
  function brFrom(first, last) {
    var a = ALL_BR.indexOf(first), b = ALL_BR.indexOf(last || "12.2");
    return ALL_BR.slice(a, b + 1);
  }
  var MODEL_BRANCHES = {
    "PA-410": { br: brFrom("10.1"), min: "10.1.2" },
    "PA-415": { br: brFrom("11.0", "12.1") }, "PA-415-5G": { br: brFrom("11.1", "12.1") },
    "PA-440": { br: brFrom("10.1") }, "PA-450": { br: brFrom("10.1") }, "PA-460": { br: brFrom("10.1") },
    "PA-445": { br: brFrom("11.0") }, "PA-450R": { br: brFrom("11.1") }, "PA-455": { br: brFrom("11.1") },
    "PA-455-5G": { br: brFrom("11.2"), min: "11.2.3" },
    "PA-501": { br: brFrom("12.1"), min: "12.1.4-h2" }, "PA-505": { br: brFrom("12.1"), min: "12.1.3" },
    "PA-510": { br: brFrom("12.1"), min: "12.1.3" }, "PA-520": { br: brFrom("12.1") },
    "PA-520-5G": { br: brFrom("12.1"), min: "12.1.10" }, "PA-540": { br: brFrom("12.1") },
    "PA-545-POE": { br: brFrom("12.1") }, "PA-550": { br: brFrom("12.1") }, "PA-555-POE": { br: brFrom("12.1") },
    "PA-560": { br: brFrom("12.1") },
    "PA-1410": { br: brFrom("11.0") }, "PA-1420": { br: brFrom("11.0") },
    "PA-3410": { br: brFrom("10.2") }, "PA-3420": { br: brFrom("10.2") }, "PA-3430": { br: brFrom("10.2") }, "PA-3440": { br: brFrom("10.2") },
    "PA-3500": { br: ["12.2"], min: "12.2.4" },
    "PA-5410": { br: brFrom("10.2") }, "PA-5420": { br: brFrom("10.2") }, "PA-5430": { br: brFrom("10.2") },
    "PA-5440": { br: brFrom("11.0") }, "PA-5445": { br: brFrom("11.1") }, "PA-5450": { br: brFrom("10.1") },
    "PA-5500": { br: brFrom("12.1") },
    "PA-7500": { br: ["11.1", "12.1", "12.2"] },
    "PA-220": { br: brFrom("10.1", "10.2") }, "PA-220R": { br: brFrom("10.1", "10.2") },
    "PA-820": { br: brFrom("10.1", "11.1") }, "PA-850": { br: brFrom("10.1", "11.1") },
    "PA-3220": { br: brFrom("10.1", "11.1") }, "PA-3250": { br: brFrom("10.1", "11.1") }, "PA-3260": { br: brFrom("10.1", "11.1") },
    "PA-5220": { br: brFrom("10.1", "11.2") }, "PA-5250": { br: brFrom("10.1", "11.2") }, "PA-5260": { br: brFrom("10.1", "11.2") }, "PA-5280": { br: brFrom("10.1", "11.2") },
    "PA-7050": { br: brFrom("10.1", "11.2"), note: "depends on installed cards" }, "PA-7080": { br: brFrom("10.1", "11.2"), note: "depends on installed cards" },
    "VM-Series": { br: brFrom("10.1"), note: "by VM model" }, "CN-Series": { br: brFrom("10.1", "11.2") },
    "M-300": { br: brFrom("10.2", "12.1") }, "M-700": { br: brFrom("10.2", "12.1") },
    "M-200": { br: ["9.1"].concat(brFrom("10.1", "11.2")) }, "M-600": { br: ["9.1"].concat(brFrom("10.1", "11.2")) },
    "M-500": { br: ["9.1", "10.1"] }, "Panorama": { br: ["9.1"].concat(brFrom("10.1", "12.1")) }
  };
  function modelBranches(model) { return MODEL_BRANCHES[model] || null; }
  function branchRange(mb) { var b = mb.br; return b.length === 1 ? b[0] : b[0] + "–" + b[b.length - 1]; }

  // ---- "reach out" contact form for end-of-sale / end-of-life hardware ----
  // Messages go through Web3Forms, which forwards them by email; the destination address is
  // stored with Web3Forms and never appears on this site. The access key is public by design.
  var CONTACT_KEY = "990a868a-d0fe-4e99-8371-a0d423540419";
  var CONTACT_URL = "https://api.web3forms.com/submit";

  // Modes: "replace" (end-of-sale hardware), "report" (a wrong result), "general".
  var CONTACT_COPY = {
    replace: { title: "Get help replacing this device", intro: "Send a note and I'll get back to you about procuring a replacement." },
    report: { title: "Report a problem", intro: "Spotted a wrong match, a missing advisory or a bug? Tell me what you saw and I'll look into it." },
    general: { title: "Contact", intro: "Questions, ideas or feedback about this tool are welcome." }
  };

  function openContact(opts) {
    var f = $("contact-form"), mode = CONTACT_COPY[opts.mode] ? opts.mode : "general", copy = CONTACT_COPY[mode];
    f.reset();
    var st = $("contact-status"); st.hidden = true; st.className = "contact-status";
    $("contact-send").disabled = false;
    $("contact-title").textContent = copy.title;
    f.dataset.mode = mode;
    f.dataset.model = opts.model || "";
    f.dataset.context = "";
    if (mode === "replace") {
      var l = lifecycle(opts.model);
      f.message.value = "I'd like help replacing my " + labelFor(opts.model) +
        (l ? " (" + (l.state === "eol" ? "end of life " + fmtDay(l.eol) : "end of sale " + fmtDay(l.eos)) + ")" : "") + ".";
    } else if (mode === "report") {
      var d = active();
      var ctx = d && M.parseVersion(d.panos) ? labelFor(d.platform) + " on PAN-OS " + d.panos : "";
      if (opts.adv) {
        var r = (results[d.id] || []).filter(function (x) { return x.adv.id === opts.adv; })[0];
        ctx = opts.adv + (ctx ? " · " + ctx : "") + (r ? " · shown as " + STATUS_LABEL[r.result.status] : "");
        f.message.value = "This result looks wrong: " + ctx + ".\n\nWhat I expected: ";
      }
      f.dataset.context = ctx;
    }
    // Say exactly what leaves the browser besides what the person types.
    var extra = f.dataset.model ? " The device model (" + labelFor(f.dataset.model) + ") is included."
      : f.dataset.context ? " This is included: " + f.dataset.context + "." : "";
    $("contact-intro").textContent = copy.intro + extra +
      " It's sent through Web3Forms by email; device names and your device list are never sent.";
    $("contact-dialog").showModal();
    f.name.focus();
  }

  function sendContact(e) {
    e.preventDefault();
    var f = $("contact-form"), st = $("contact-status");
    if (f.botcheck.checked) return;
    if (!f.checkValidity()) { f.reportValidity(); return; }
    var body = {
      access_key: CONTACT_KEY,
      subject: "PAN-OS Advisory Check: " + ({ replace: "replacement help for " + labelFor(f.dataset.model || ""),
        report: "problem report" + (f.dataset.context ? " (" + f.dataset.context + ")" : ""), general: "message" }[f.dataset.mode] || "message"),
      from_name: "PAN-OS Advisory Check",
      name: f.name.value.trim(),
      email: f.email.value.trim(),
      company: f.company.value.trim(),
      device: f.dataset.model ? labelFor(f.dataset.model) : (f.dataset.context || ""),
      message: f.message.value.trim()
    };
    $("contact-send").disabled = true;
    st.hidden = false; st.className = "contact-status"; st.textContent = "Sending…";
    fetch(CONTACT_URL, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { return r.ok && j.success; }); })
      .then(function (ok) {
        if (!ok) throw new Error("send failed");
        st.className = "contact-status ok"; st.textContent = "Thanks, your message was sent. You'll hear back by email.";
        setTimeout(function () { $("contact-dialog").close(); }, 2200);
      })
      .catch(function () {
        st.className = "contact-status err"; st.textContent = "Couldn't send right now. Please try again in a moment.";
        $("contact-send").disabled = false;
      });
  }

  function fmtDay(ymd) {
    var d = new Date(ymd + "T12:00:00");
    return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  // The original PA-500 shares a series number with the new one; the matcher only needs "PA-500".
  function platformForMatch(value) { return value === "PA-500-legacy" ? "PA-500" : value; }

  function labelFor(value) {
    var label = value;
    HARDWARE.forEach(function (g) {
      g.models.forEach(function (m) { if ((Array.isArray(m) ? m[0] : m) === value) label = Array.isArray(m) ? m[1] : m; });
    });
    return label;
  }

  // ---- hardware picker (searchable) ----

  var HW_ITEMS = [];
  HARDWARE.forEach(function (g) {
    g.models.forEach(function (m) {
      var v = Array.isArray(m) ? m[0] : m, l = Array.isArray(m) ? m[1] : m;
      HW_ITEMS.push({ value: v, label: l, group: g.group.replace(/\s*\(.*\)$/, "") });
    });
  });
  var hwCombo;

  function fillHardware() {
    HW_ITEMS.forEach(function (it) {
      var l = lifecycle(it.value);
      if (l) it.meta = { eol: "End of life", eos: "End of sale", "eos-soon": "" }[l.state];
    });
    hwCombo = Combo({
      input: $("platform-input"),
      items: function () { return HW_ITEMS; },
      match: function (it, q) {
        var hay = (it.label + " " + it.group + " " + it.value).toLowerCase();
        return q.split(/\s+/).every(function (w) { return hay.indexOf(w) !== -1 || hay.replace(/pa-/g, "").indexOf(w) !== -1; });
      },
      onPick: function (it) { $("platform").value = it.value; onPlatformChange(); }
    });
    setPlatform("PA-3410");
  }

  function setPlatform(value) {
    $("platform").value = value;
    hwCombo.set(value);
  }

  // Older bookmarks used series values ("PA-3400"); map them to the first model in that series.
  function selectPlatform(value) {
    if (HW_ITEMS.some(function (it) { return it.value === value; })) { setPlatform(value); return; }
    var m = /^PA-(\d+)$/.exec(value || "");
    if (!m) { setPlatform("PA-3410"); return; }
    var series = Math.floor(+m[1] / 100) * 100;
    var hit = HW_ITEMS.filter(function (it) {
      var o = /^PA-(\d+)/.exec(it.value);
      return o && Math.floor(+o[1] / 100) * 100 === series;
    })[0];
    if (hit) setPlatform(hit.value);
  }

  var STATUS_LABEL = {
    affected: "Affected",
    conditional: "Depends on config",
    unknown: "Manual review",
    "not-exposed": "Not exposed",
    unaffected: "Not affected"
  };
  var SEVS = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

  // ---------- text helpers ----------

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // Escape, then turn bare https URLs into links. Advisory text is never trusted as HTML.
  function linkify(s) {
    return esc(s).replace(/https?:\/\/[^\s)<]+[^\s).,<]/g, function (u) {
      return '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + u + "</a>";
    });
  }

  function paragraphs(s) {
    return String(s || "").split(/\n{2,}/).map(function (p) {
      return "<p>" + linkify(p.trim()).replace(/\n/g, "<br>") + "</p>";
    }).join("");
  }

  // Severity comes from the feed and lands in class/style attributes: only known values pass.
  var SEV_KEYS = { CRITICAL: "critical", HIGH: "high", MEDIUM: "medium", LOW: "low", INFORMATIONAL: "info", NONE: "info" };
  function sevKey(sev) { return SEV_KEYS[String(sev || "").toUpperCase()] || "info"; }
  function sevClass(sev) { return "sev-" + sevKey(sev); }
  var SEV_SHORT = { INFORMATIONAL: "Info", NONE: "None" };

  function sevBadge(sev, score) {
    var label = sev ? (SEV_SHORT[sev] || sev.charAt(0) + sev.slice(1).toLowerCase()) : "n/a";
    // A 0.0 score (informational notices) says nothing, so it's left off.
    var showScore = score != null && Number(score) > 0;
    return '<span class="sev ' + sevClass(sev) + '" title="' + esc(sev ? cap(sev) : "") + (showScore ? " · CVSS " + esc(Number(score).toFixed(1)) : "") + '">' +
      '<span class="sev-label">' + esc(label) + "</span>" +
      (showScore ? ' <span class="score">' + esc(Number(score).toFixed(1)) + "</span>" : "") + "</span>";
  }
  // Palo Alto's severity label follows the CVSS-BT (threat) score; fall back to the base score.
  function advScore(a) { return a.threatScore != null ? a.threatScore : a.baseScore; }
  function cap(s) { return s.charAt(0) + s.slice(1).toLowerCase(); }

  function fmtDate(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  function ago(iso) {
    var ms = Date.now() - new Date(iso).getTime();
    if (isNaN(ms)) return "";
    var h = Math.round(ms / 3600000);
    if (h < 1) return "just now";
    if (h < 48) return h + " h ago";
    return Math.round(h / 24) + " days ago";
  }

  // ---------- device state (a fleet of one or more firewalls) ----------

  var devices = [];
  var activeId = null;
  var results = {};   // device id -> evaluateAll() output
  var nextId = 1;

  // Panorama manages firewalls but passes no traffic: only admin-access questions apply to it.
  var FEATURE_ROWS = [
    { key: "threatPrevention", group: "general", label: "Threat Prevention subscription", hint: "Needed for signature-based protection" },
    { key: "mgmtExposed", group: "general", label: "Management interface reachable from untrusted networks", hint: "Internet or user networks, not just an admin subnet", panorama: true }
  ].concat(M.FEATURES.filter(function (f) { return !f.hidden; }).map(function (f) {
    return { key: f.key, group: f.group, label: f.label, hint: f.hint, panorama: !!f.pano, panoOnly: !!f.panoOnly };
  }));
  var FEATURE_GROUPS = [{ key: "general", label: "General" }].concat(M.GROUPS);
  var relevantFeatures = {};   // feature key -> number of open advisories for the active device
  var relevantTouched = false; // the user changed the "only what affects this device" switch

  function isPanoramaModel(platform) { return M.isPanorama(platformForMatch(platform)); }

  /** Show only the questions that apply to the selected model. */
  function applyDeviceKind(platform) {
    var pano = isPanoramaModel(platform);
    document.querySelectorAll("[data-firewall-only]").forEach(function (el) { el.hidden = pano; });
    $("features-hint").textContent = pano
      ? "Panorama passes no traffic, so only questions about admin access and logging apply. Each answer settles advisories that depend on it."
      : "Answer what you know. Each answer settles advisories that only apply with that feature, and checks whether signature protection actually works.";
    filterFeatureRows();
  }

  /** Row visibility: device kind, the search box, and the "only what affects this device" switch. */
  function filterFeatureRows() {
    var pano = isPanoramaModel($("platform").value);
    var q = $("feature-filter").value.trim().toLowerCase();
    var onlyRel = $("feature-relevant").checked;
    var shown = 0;
    FEATURE_ROWS.forEach(function (f) {
      var row = $("row-" + f.key);
      if (!row) return;
      var kindOk = pano ? f.panorama : !f.panoOnly;
      var textOk = !q || (f.label + " " + (f.hint || "")).toLowerCase().indexOf(q) !== -1;
      var answered = !!row.querySelector('input[value="yes"]:checked, input[value="no"]:checked');
      var relOk = !onlyRel || relevantFeatures[f.key] || answered || f.group === "general";
      var n = relevantFeatures[f.key] || 0;
      var badge = row.querySelector(".fcount");
      badge.textContent = n ? n + (n === 1 ? " advisory" : " advisories") : "";
      badge.hidden = !n;
      row.hidden = !(kindOk && textOk && relOk);
      if (!row.hidden) shown++;
    });
    document.querySelectorAll(".fgroup").forEach(function (g) {
      g.hidden = !g.querySelector(".frow:not([hidden])");
    });
    $("feature-empty").hidden = shown > 0;
  }

  /** Which questions would settle this device's "depends on configuration" advisories. */
  function updateRelevantFeatures(res) {
    relevantFeatures = {};
    (res || []).forEach(function (r) {
      if (r.result.status !== "conditional") return;
      M.featuresFor(r.adv).forEach(function (f) { relevantFeatures[f.key] = (relevantFeatures[f.key] || 0) + 1; });
    });
    var any = Object.keys(relevantFeatures).length > 0;
    var sw = $("feature-relevant");
    sw.disabled = !res;
    $("feature-relevant-label").classList.toggle("disabled", !res);
    $("feature-relevant-label").title = res ? "" : "Check advisories first";
    if (!res) sw.checked = false;
    else if (!relevantTouched) sw.checked = true;
    var cnt = $("feature-relevant-count");
    cnt.textContent = res ? (any ? String(Object.keys(relevantFeatures).length) : "0") : "";
    cnt.hidden = !res;
    filterFeatureRows();
  }

  function newDevice(base) {
    var n = devices.length + 1;
    return {
      id: "d" + (nextId++),
      name: "",
      platform: base ? base.platform : "PA-3410",
      panos: "",
      content: base ? base.content : "",
      globalprotect: true,
      features: {}
    };
  }

  // Unnamed devices are called "Firewall 2" or "Panorama 2" after their model and list position.
  function defaultName(d, platform) {
    return (M.isPanorama(platformForMatch(platform || d.platform)) ? "Panorama " : "Firewall ") + (devices.indexOf(d) + 1);
  }
  function displayName(d) { return d.name || defaultName(d); }
  function active() { return devices.filter(function (d) { return d.id === activeId; })[0] || devices[0]; }

  function fillFeatureRows() {
    $("feature-rows").innerHTML = FEATURE_GROUPS.map(function (g) {
      var rows = FEATURE_ROWS.filter(function (f) { return f.group === g.key; });
      if (!rows.length) return "";
      return '<div class="fgroup" id="fgroup-' + g.key + '"><h4 class="fgroup-title">' + esc(g.label) + "</h4>" + rows.map(function (f) {
        var nm = "f-" + f.key;
        return '<div class="frow" id="row-' + f.key + '"><div class="flabel" id="lbl-' + f.key + '">' + esc(f.label) +
          '<span class="fcount" hidden></span>' + (f.hint ? "<small>" + esc(f.hint) + "</small>" : "") + "</div>" +
          '<div class="tri" role="radiogroup" aria-labelledby="lbl-' + f.key + '">' +
          '<label><input type="radio" name="' + nm + '" value="" checked><span title="Unknown">?</span></label>' +
          '<label><input type="radio" name="' + nm + '" value="yes"><span>Yes</span></label>' +
          '<label><input type="radio" name="' + nm + '" value="no"><span>No</span></label>' +
          "</div></div>";
      }).join("") + "</div>";
    }).join("");
  }

  function featuresCountLabel(f) {
    var n = Object.keys(f || {}).filter(function (k) { return f[k] === true || f[k] === false; }).length;
    return n ? n + " answered" : "";
  }

  function readForm(d) {
    var fd = new FormData(form);
    d.name = String(fd.get("name") || "").trim();
    d.platform = fd.get("platform");
    d.panos = String(fd.get("panos") || "").trim().replace(/^pan-?os\s*/i, "");
    d.content = String(fd.get("content") || "").trim();
    var pano = isPanoramaModel(d.platform);
    d.globalprotect = pano ? false : fd.get("globalprotect") === "yes";
    if (pano) d.content = "";
    d.features = {};
    FEATURE_ROWS.forEach(function (f) {
      if (pano ? !f.panorama : f.panoOnly) return;
      var v = fd.get("f-" + f.key);
      if (v === "yes") d.features[f.key] = true;
      else if (v === "no") d.features[f.key] = false;
    });
    return d;
  }

  function writeForm(d) {
    form.name.value = d.name || "";
    form.name.placeholder = defaultName(d);
    selectPlatform(d.platform);
    applyDeviceKind($("platform").value);
    updateLifeHint();
    panosCombo.set(d.panos || "");
    contentCombo.set(d.content || "");
    form.querySelector('input[name="globalprotect"][value="' + (d.globalprotect === false ? "no" : "yes") + '"]').checked = true;
    FEATURE_ROWS.forEach(function (f) {
      var v = d.features && d.features[f.key];
      var val = v === true ? "yes" : v === false ? "no" : "";
      form.querySelector('input[name="f-' + f.key + '"][value="' + val + '"]').checked = true;
    });
    $("features-count").textContent = featuresCountLabel(d.features);
    $("form-error").hidden = true;
    form.panos.removeAttribute("aria-invalid");
  }

  // ---- persistence: URL fragment (shareable, never sent to a server) + localStorage ----

  function serialize() {
    return devices.map(function (d) {
      var o = { n: d.name, hw: d.platform, v: d.panos, gp: d.globalprotect ? 1 : 0 };
      if (d.content) o.c = d.content;
      var f = {};
      Object.keys(d.features || {}).forEach(function (k) { f[k] = d.features[k] ? 1 : 0; });
      if (Object.keys(f).length) o.f = f;
      return o;
    });
  }

  // Device lists come from the URL or localStorage, so treat them as untrusted:
  // known models and feature names only, short strings, and a sane device count.
  var MAX_DEVICES = 50;
  function str(v, max) { return typeof v === "string" ? v.slice(0, max) : ""; }

  function deserialize(list) {
    if (!Array.isArray(list)) return [];
    var known = {};
    FEATURE_ROWS.forEach(function (f) { known[f.key] = true; });
    return list.slice(0, MAX_DEVICES).filter(function (o) { return o && typeof o === "object"; }).map(function (o) {
      var f = {};
      if (o.f && typeof o.f === "object") {
        Object.keys(o.f).forEach(function (k) { if (known[k] === true) f[k] = !!o.f[k]; });
      }
      var hw = str(o.hw, 40);
      return { id: "d" + (nextId++), name: str(o.n, 40), platform: hw || "PA-3410", panos: str(o.v, 24), content: str(o.c, 24),
               globalprotect: o.gp !== 0, features: f };
    });
  }

  function b64urlEncode(str) {
    return btoa(unescape(encodeURIComponent(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function b64urlDecode(s) {
    s = s.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    return decodeURIComponent(escape(atob(s)));
  }

  function save() {
    var data = serialize();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (e) { /* private mode */ }
    history.replaceState(null, "", "#fleet=" + b64urlEncode(JSON.stringify(data)));
  }

  function load() {
    var h = location.hash.slice(1);
    if (h.indexOf("fleet=") === 0) {
      try { return deserialize(JSON.parse(b64urlDecode(h.slice(6)))); } catch (e) { /* fall through */ }
    }
    // Links from the first version: #hw=..&v=..&gp=..&c=..
    var p = new URLSearchParams(h);
    if (p.get("v")) {
      return deserialize([{ hw: p.get("hw"), v: p.get("v"), c: p.get("c") || "", gp: p.get("gp") === "0" ? 0 : 1 }]);
    }
    try {
      var saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (Array.isArray(saved) && saved.length) return deserialize(saved);
      if (saved && saved.panos) {
        return deserialize([{ hw: saved.platform, v: saved.panos, c: saved.content, gp: saved.globalprotect === false ? 0 : 1 }]);
      }
    } catch (e) { /* ignore */ }
    return [];
  }

  // ---------- upgrade recommendation ----------

  /**
   * Find the lowest build that clears every advisory needing action. Fixes are
   * per maintenance line, so "highest fix number" is not enough: each candidate
   * build is re-evaluated against all the advisories.
   */
  function recommendUpgrade(actionable, device) {
    var cur = M.parseVersion(device.panos);
    var cand = {};
    actionable.forEach(function (r) {
      if (!r.result.branchRow) return;
      M.fixedTargets(r.result.branchRow.fixed).forEach(function (t) {
        if (t.v.branch !== cur.branch || M.compareVersions(t.v, cur) <= 0) return;
        var key = M.formatVersion(t.v);
        cand[key] = cand[key] || { v: t.v, eta: null };
        if (t.eta) cand[key].eta = t.eta;
      });
    });
    var list = Object.keys(cand).map(function (k) { return cand[k]; })
      .sort(function (a, b) { return M.compareVersions(a.v, b.v); });

    function pick(cands) {
      var best = null;
      cands.forEach(function (c) {
        var dev = Object.assign({}, device, { panos: M.formatVersion(c.v) });
        var remaining = actionable.filter(function (r) {
          var s = M.evaluate(r.adv, dev).status;
          return s === "affected" || s === "conditional" || s === "unknown";
        });
        var score = actionable.length - remaining.length;
        // Most advisories cleared; on a tie prefer a released build, then the lowest one.
        if (!best || score > best.score || (score === best.score && best.c.eta && !c.eta)) {
          best = { c: c, score: score, remaining: remaining };
        }
      });
      return best;
    }
    var best = pick(list);
    // If the best build is still pending (ETA), also name the best one you can install today.
    var available = best && best.c.eta ? pick(list.filter(function (c) { return !c.eta; })) : null;
    var noFix = actionable.filter(function (r) { return !r.result.fix; });
    return { best: best, available: available, noFix: noFix };
  }

  // ---- CVE lookup across the device list ----
  function findAdvisories(q) {
    q = String(q || "").trim().toUpperCase().replace(/\s+/g, "");
    if (!q) return [];
    var exact = advisories.filter(function (a) { return a.id === q; });
    if (exact.length) return exact;
    var tail = /^\d[\d-]*$/.test(q) ? "-" + q.replace(/^-/, "") : null;
    return advisories.filter(function (a) {
      var id = a.id.toUpperCase(), t = String(a.title || "").toUpperCase();
      return (tail && id.slice(-tail.length) === tail) || id.indexOf(q) !== -1 || t.indexOf(q) !== -1;
    }).slice(0, 8);
  }

  function lookupDetail(a) {
    var devs = devices.filter(function (d) { return M.parseVersion(d.panos); });
    var rows = devs.map(function (d) {
      var r;
      try { r = M.evaluate(a, matchDevice(d)); } catch (e) { r = null; }
      if (!r) return "";
      return '<li><span class="ld-name">' + esc(displayName(d)) + '<small>' + esc(labelFor(d.platform)) + " · " + esc(d.panos) + "</small></span>" +
        '<span class="ld-st st-' + r.status + '">' + STATUS_LABEL[r.status] + "</span>" +
        '<span class="ld-fix">' + (r.fix && (r.status === "affected" || r.status === "conditional") ? "Fix " + esc(r.fix.version) + "+" : "") + "</span></li>";
    }).join("");
    var br = (a.branches || []).map(function (b) {
      return "<tr><td>" + esc(b.product) + "</td><td>" + esc(b.affected || "—") + "</td><td>" + esc(b.fixed || "—") + "</td></tr>";
    }).join("");
    return '<div class="ld">' +
      '<div class="ld-top">' + sevBadge(a.severity, advScore(a)) + '<span class="ld-id">' + esc(a.id) + "</span><span class=\"ld-date\">" + fmtDate(a.published) + "</span></div>" +
      "<h3>" + esc(String(a.title || "").trim()) + "</h3>" +
      '<h4>Your devices</h4>' +
      (rows ? '<ul class="ld-devs">' + rows + "</ul>" : '<p class="hint">Add a device with its PAN-OS version to see whether it\'s affected.</p>') +
      (br ? '<h4>Affected and fixed versions</h4><div class="ld-table"><table><thead><tr><th>Product</th><th>Affected</th><th>Fixed</th></tr></thead><tbody>' + br + "</tbody></table></div>" : "") +
      '<p class="ld-links"><a href="' + esc(a.url) + '" target="_blank" rel="noopener noreferrer">Open advisory on security.paloaltonetworks.com ↗</a></p></div>';
  }

  function runLookup() {
    var q = $("lookup-q").value, out = $("lookup-out");
    var found = findAdvisories(q);
    if (!String(q).trim()) { out.innerHTML = ""; return; }
    if (!found.length) { out.innerHTML = '<p class="hint">No PAN-OS advisory matches “' + esc(q) + '”. It may affect another product, or not be published yet.</p>'; return; }
    if (found.length === 1) { out.innerHTML = lookupDetail(found[0]); return; }
    out.innerHTML = '<p class="hint">' + found.length + " advisories match:</p><ul class=\"ld-pick\">" + found.map(function (a) {
      return '<li><button type="button" data-pick="' + esc(a.id) + '">' + sevBadge(a.severity, advScore(a)) + '<span class="ld-id">' + esc(a.id) + '</span><span class="t">' + esc(String(a.title || "").trim()) + "</span></button></li>";
    }).join("") + "</ul>";
  }

  function openLookup(q) {
    $("lookup-q").value = q || "";
    runLookup();
    $("lookup-dialog").showModal();
    if (!q) $("lookup-q").focus();
  }

  // ---- notification bar: latest critical/high advisories, measured against the device list ----
  function renderAlerts() {
    var el = $("alerts");
    if (!advisories.length) { el.hidden = true; return; }
    var checked = devices.filter(function (d) { return results[d.id]; });
    var items = advisories.filter(function (a) { return a.severity === "CRITICAL" || a.severity === "HIGH"; })
      .sort(function (x, y) { return (y.published || "").localeCompare(x.published || ""); }).slice(0, 5);
    function tagFor(a) {
      if (!checked.length) return "";
      var aff = 0, dep = 0;
      checked.forEach(function (d) {
        var r = results[d.id].filter(function (x) { return x.adv.id === a.id; })[0];
        if (!r) return;
        if (r.result.status === "affected") aff++;
        else if (r.result.status === "conditional" || r.result.status === "unknown") dep++;
      });
      return aff ? '<span class="lf lf-bad">Affects ' + (checked.length === 1 ? "this device" : aff + " of " + checked.length) + "</span>"
        : dep ? '<span class="lf lf-warn">Depends on config' + (checked.length > 1 ? " · " + dep : "") + "</span>"
        : '<span class="lf lf-ok">Not affected</span>';
    }
    var top = items[0];
    $("alerts-top").innerHTML = top ? sevBadge(top.severity, advScore(top)) +
      '<a class="id" href="#" data-lookup="' + esc(top.id) + '">' + esc(top.id) + "</a>" +
      '<span class="t">' + esc(String(top.title || "").trim()) + "</span>" +
      '<span class="d">' + fmtDate(top.published) + "</span>" + tagFor(top) : "";
    // Advisories affecting a checked device get called out even while collapsed.
    var hits = items.slice(1).filter(function (a) { return /lf-bad/.test(tagFor(a)); }).length;
    $("alerts-more-text").textContent = items.length > 1
      ? (hits ? hits + " more affect" + (hits === 1 ? "s" : "") + " you" : (items.length - 1) + " more") : "";
    $("alerts-more-text").parentNode.classList.toggle("hot", !!hits);
    $("alerts-scope").textContent = checked.length
      ? "The 5 newest critical and high advisories, checked against your " + (checked.length === 1 ? "device" : checked.length + " devices") + "."
      : "The 5 newest critical and high advisories. Add a device to see which affect you.";
    $("alerts-list").innerHTML = items.map(function (a) {
      return "<li>" + sevBadge(a.severity, advScore(a)) +
        '<a class="id" href="#" data-lookup="' + esc(a.id) + '" title="Check this advisory against your devices">' + esc(a.id) + "</a>" +
        '<span class="t" title="' + esc(a.title) + '">' + esc(String(a.title || "").trim()) + "</span>" +
        '<span class="d">Announced ' + fmtDate(a.published) + "</span>" +
        '<span class="tagcell">' + tagFor(a) + "</span></li>";
    }).join("");
    el.hidden = false;
  }

  // ---- print / save as PDF ----
  var printOpened = [];
  window.addEventListener("beforeprint", function () {
    var d = active();
    $("print-head").innerHTML = "<b>PAN-OS Advisory Check</b> · " + esc(displayName(d)) + " · " + esc(labelFor(d.platform)) + " · PAN-OS " + esc(d.panos || "—") +
      "<span>Generated " + esc(new Date().toLocaleString()) + (feedInfo && feedInfo.generatedAt ? " · advisory data from " + esc(new Date(feedInfo.generatedAt).toLocaleString()) : "") +
      " · " + esc(location.host) + "</span>";
    printOpened = Array.prototype.filter.call(document.querySelectorAll("#overview details:not([open])"), function (x) { x.open = true; return true; });
  });
  window.addEventListener("afterprint", function () {
    printOpened.forEach(function (x) { x.open = false; });
    printOpened = [];
  });

  // ---------- rendering ----------

  function countStatuses(results) {
    var c = { affected: 0, conditional: 0, unknown: 0, "not-exposed": 0, unaffected: 0, bySev: {} };
    results.forEach(function (r) {
      c[r.result.status]++;
      if (r.result.status === "affected") c.bySev[r.adv.severity] = (c.bySev[r.adv.severity] || 0) + 1;
    });
    return c;
  }

  function matchDevice(d) {
    return Object.assign({}, d, { platform: platformForMatch(d.platform) });
  }

  function sevCountsHtml(c) {
    var worst = SEVS.filter(function (k) { return c.bySev[k]; })[0];
    if (!c.affected) return '<span class="count ok">0</span>';
    return '<span class="count" style="--c:var(--sev-' + (worst ? worst.toLowerCase() : "info") + ')">' + c.affected + "</span>";
  }

  // Small square in the device's worst severity: green when clear, gray before a check.
  function healthDot(r) {
    if (!r) return '<i class="hd" aria-hidden="true"></i>';
    var c = countStatuses(r), worst = SEVS.filter(function (k) { return c.bySev[k]; })[0];
    var v = !c.affected ? "var(--good)" : "var(--sev-" + (worst ? worst.toLowerCase() : "info") + ")";
    return '<i class="hd" aria-hidden="true" style="--c:' + v + '"></i>';
  }

  function renderDeviceList() {
    $("device-list").innerHTML = devices.map(function (d) {
      var r = results[d.id];
      var sub = labelFor(d.platform) + (d.panos ? " · " + d.panos : " · no version yet");
      return "<li>" +
        '<button type="button" class="dev-btn" data-id="' + d.id + '" aria-current="' + (d.id === activeId) + '">' +
          '<span class="nm">' + healthDot(r) + esc(displayName(d)) + "</span>" +
          '<span class="ct">' + (r ? sevCountsHtml(countStatuses(r)) : "") + "</span>" +
          '<span class="sb">' + esc(sub) + "</span>" +
          (lifecycle(d.platform) && lifecycle(d.platform).state !== "eos-soon" ? '<span class="sb2">' + lifeBadge(d.platform) + "</span>" : "") +
        "</button>" +
        '<button type="button" class="dev-del" data-del="' + d.id + '" title="Remove ' + esc(displayName(d)) + '" aria-label="Remove ' + esc(displayName(d)) + '"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M7 7v4M9 7v4"/></svg></button>' +
        "</li>";
    }).join("");
  }

  function renderFleet() {
    var checked = devices.filter(function (d) { return results[d.id]; });
    var el = $("fleet");
    if (checked.length < 2) { el.hidden = true; $("detail-title").hidden = true; return; }

    var unique = {}, critHigh = 0;
    var rows = checked.map(function (d) {
      var r = results[d.id], c = countStatuses(r);
      r.forEach(function (x) { if (x.result.status === "affected") unique[x.adv.id] = true; });
      if ((c.bySev.CRITICAL || 0) + (c.bySev.HIGH || 0)) critHigh++;
      var actionable = r.filter(function (x) { return x.result.status === "affected" || x.result.status === "conditional"; });
      var rec = actionable.length ? recommendUpgrade(actionable, matchDevice(d)) : null;
      var target = rec && rec.best && rec.best.score ? M.formatVersion((rec.available && rec.available.score ? rec.available : rec.best).c.v) : (actionable.length ? "No fix on branch" : "—");
      var elevated = r.some(function (x) { return x.result.risk === "elevated" && x.result.status === "affected"; });
      var cell = function (k) {
        var v = c.bySev[k] || 0;
        return '<td class="num' + (v ? "" : " zero") + '">' + v + "</td>";
      };
      return '<tr data-id="' + d.id + '" aria-current="' + (d.id === activeId) + '" tabindex="0">' +
        '<td class="nm">' + esc(displayName(d)) + (elevated ? ' <span class="risk-flag">Mgmt exposed</span>' : "") + "</td>" +
        '<td><span class="mdl">' + esc(labelFor(d.platform)) + '</span><span class="mono ver">' + esc(d.panos) + "</span>" +
          (lifeBadge(d.platform) ? '<span class="lb">' + lifeBadge(d.platform) + "</span>" : "") + "</td>" +
        cell("CRITICAL") + cell("HIGH") + cell("MEDIUM") + cell("LOW") +
        '<td class="num' + (c.conditional ? "" : " zero") + '">' + c.conditional + "</td>" +
        '<td class="mono">' + esc(target) + "</td></tr>";
    }).join("");

    var th = function (k) { return '<th class="num"><span class="sevh" style="--c:var(--sev-' + k.toLowerCase() + ')">' + cap(k) + "</span></th>"; };
    el.innerHTML = '<div class="card-head"><h2 class="card-title">Fleet overview</h2><span class="muted">' + Object.keys(unique).length + " unique advisories affect the fleet</span></div>" +
      '<div class="hero-num' + (critHigh ? "" : " clear") + '"><span class="n">' + critHigh + " of " + checked.length + '</span><span class="l">devices have critical or high advisories</span></div>' +
      '<div class="table-wrap"><table class="fleet-table"><thead><tr><th>Device</th><th>Model · PAN-OS</th>' +
      th("CRITICAL") + th("HIGH") + th("MEDIUM") + th("LOW") + '<th class="num">Depends</th><th>Upgrade to</th></tr></thead><tbody>' + rows + "</tbody></table></div>";
    el.hidden = false;
    var t = $("detail-title");
    t.textContent = "Details · " + displayName(active());
    t.hidden = false;
  }

  function renderSummary(results, device) {
    var c = countStatuses(results);
    var n = c.affected;
    var otherSev = n - SEVS.reduce(function (s, k) { return s + (c.bySev[k] || 0); }, 0);

    var bar = SEVS.map(function (k) {
      var v = c.bySev[k] || 0;
      return v ? '<span class="' + sevClass(k) + '" style="flex:' + v + ';--c:var(--sev-' + k.toLowerCase() + ')" title="' + cap(k) + ": " + v + '"></span>' : "";
    }).join("") + (otherSev ? '<span style="flex:' + otherSev + ';--c:var(--sev-info)" title="Informational: ' + otherSev + '"></span>' : "");

    var legend = SEVS.map(function (k) {
      var v = c.bySev[k] || 0;
      return '<div class="item' + (v ? "" : " zero") + '"><span class="v">' + v + "</span>" + sevBadge(k) + "</div>";
    }).join("");

    $("summary").innerHTML =
      '<span class="eyebrow">What applies to this device</span>' +
      '<div class="hero-num' + (n ? "" : " clear") + '"><span class="n">' + n + '</span><span class="l">' +
        (n === 1 ? "advisory affects this device" : "advisories affect this device") + "</span></div>" +
      (n ? '<div class="segbar" role="img" aria-label="Affected advisories by severity: ' +
        SEVS.map(function (k) { return cap(k) + " " + (c.bySev[k] || 0); }).join(", ") + '">' + bar + "</div>" +
        '<div class="legend">' + legend + "</div>" : "") +
      '<p class="others"><span><b>' + c.conditional + "</b> depend on configuration</span>" +
        "<span><b>" + c.unknown + "</b> need manual review</span>" +
        "<span><b>" + c["not-exposed"] + "</b> not exposed</span>" +
        "<span><b>" + c.unaffected + "</b> not affected</span>" +
        (function () {
          var n = results.filter(freshRelevant).length;
          return n ? '<span class="fresh-note"><b>' + n + "</b> new or updated since your last visit</span>" : "";
        })() + "</p>";
  }



  function deviceLine(device) {
    var parts = [esc(labelFor(device.platform)), "PAN-OS " + esc(device.panos)];
    if (device.content) parts.push("Content " + (/^latest/i.test(device.content) ? "latest" : esc(device.content)));
    if (!isPanoramaModel(device.platform)) parts.push("GlobalProtect " + (device.globalprotect ? "in use" : "not used"));
    var html = '<p class="device-line">' + parts.join('<span class="sep">·</span>') + lifeBadge(device.platform) + "</p>";
    var mb = modelBranches(device.platform), v = M.parseVersion(device.panos);
    if (mb && v && mb.br.indexOf(v.branch) === -1 && branchNum(v.branch) >= 1001) {
      html += '<p class="compat-warn">Palo Alto lists ' + esc(labelFor(device.platform)) + " as supporting PAN-OS " + esc(branchRange(mb)) +
        ", not " + esc(v.branch) + ". Double-check the version you entered.</p>";
    } else if (mb && v && mb.min && M.compareVersions(v, M.parseVersion(mb.min)) < 0) {
      html += '<p class="compat-warn">' + esc(labelFor(device.platform)) + " needs PAN-OS " + esc(mb.min) + " or later.</p>";
    }
    return html;
  }

  // ---- recommended build: newest release on the device's branch, or the nearest supported branch ----
  var PREFERRED_URL = "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA10g000000ClNSCA0";

  function branchNum(b) { var p = String(b).split("."); return (+p[0]) * 100 + (+p[1]); }
  function daysSince(ymd) { return (Date.now() - new Date(ymd + "T00:00:00Z").getTime()) / 864e5; }
  // A branch still counts as supported while it gets builds, even past its listed end-of-life date
  // (Palo Alto extends some branches for hardware that can't move on).
  function branchSupported(r) {
    var today = new Date().toISOString().slice(0, 10);
    return !!((r.eol && r.eol >= today) || (r.latestDate && daysSince(r.latestDate) <= 180));
  }

  function recommendedBuild(device) {
    var v = M.parseVersion(device.panos);
    if (!v || !releases.length) return "";
    var mb = modelBranches(device.platform);
    var fits = function (r) { return !mb || mb.br.indexOf(r.branch) !== -1; };
    var cur = releases.filter(function (r) { return r.branch === v.branch; })[0];
    var supported = releases.filter(branchSupported);
    var target = cur && branchSupported(cur) && fits(cur) ? cur : null, moved = false;
    if (!target) {
      // Nearest newer supported branch the model can run; fewer upgrade hops than jumping to the newest.
      target = supported.filter(function (r) { return fits(r) && branchNum(r.branch) > branchNum(v.branch); })
        .sort(function (a, b) { return branchNum(a.branch) - branchNum(b.branch); })[0] || null;
      moved = !!target;
    }
    if (!target) {
      if (!mb) return "";
      // Nothing supported runs on this hardware.
      return '<div class="rec-build"><span class="eyebrow">Recommended build</span>' +
        "<p><b>" + esc(labelFor(device.platform)) + " can't run a PAN-OS branch that still gets fixes.</b> It supports PAN-OS " + esc(branchRange(mb)) +
        ". Replacing the hardware is the only way to keep receiving security updates.</p>" +
        '<p class="rb-links"><a href="' + COMPAT_SOURCE + '" target="_blank" rel="noopener noreferrer">Compatibility matrix ↗</a></p></div>';
    }
    var res = M.evaluateAll(advisories, Object.assign({}, matchDevice(device), { panos: target.latest }));
    var c = countStatuses(res);
    var onIt = M.compareVersions(M.parseVersion(target.latest), v) === 0;
    var behind = M.compareVersions(M.parseVersion(target.latest), v) > 0;

    var pref = preferred[target.branch], isPref = pref && M.compareVersions(M.parseVersion(pref), M.parseVersion(target.latest)) === 0;
    var h = '<div class="rec-build"><span class="eyebrow">' + (isPref ? "Preferred release" : "Recommended build") + "</span>" +
      '<div class="rb-main"><span class="build">PAN-OS ' + esc(target.latest) + "</span>" +
      (isPref ? '<span class="pref-tag">Palo Alto preferred</span>' : "") +
      '<span class="rb-meta">Newest on ' + esc(target.branch) + (target.latestDate ? " · released " + fmtDay(target.latestDate) : "") + "</span></div>";
    if (moved) {
      h += "<p>PAN-OS " + esc(v.branch) + " no longer gets fixes" + (cur && cur.eol ? " (end of life " + fmtDay(cur.eol) + ")" : "") +
        ". " + esc(target.branch) + " is the nearest supported branch" +
        (mb ? " that " + esc(labelFor(device.platform)) + " can run." : ". Check that your model can run it first.") + "</p>";
    }
    var verdict = c.affected
      ? "Still affected by <b>" + c.affected + "</b> " + (c.affected === 1 ? "advisory" : "advisories") + " on that build."
      : "No known advisory affects this device on that build" + (c.conditional ? "" : ".");
    var dep = c.conditional === 1 ? " depends" : " depend";
    if (!c.affected && c.conditional) verdict += ", other than <b>" + c.conditional + "</b> that" + dep + " on configuration.";
    else if (c.affected && c.conditional) verdict += " <b>" + c.conditional + "</b> more" + dep + " on configuration.";
    h += "<p>" + (onIt ? "You're on it. " : behind ? "" : "Your build is newer than the latest listed. ") + verdict + "</p>";
    if (pref && !isPref) {
      var pc = countStatuses(M.evaluateAll(advisories, Object.assign({}, matchDevice(device), { panos: pref })));
      h += "<p>Palo Alto's preferred release on " + esc(target.branch) + " is <b>PAN-OS " + esc(pref) + "</b>" +
        (pc.affected ? ", which is still affected by <b>" + pc.affected + "</b> " + (pc.affected === 1 ? "advisory" : "advisories") + "."
          : ", with no known advisory affecting this device" + (pc.conditional ? " outside configuration-dependent ones." : ".")) + "</p>";
    }
    if (mb && mb.br[mb.br.length - 1] === target.branch && branchNum(target.branch) < branchNum(releases[0].branch)) {
      h += "<p>" + esc(target.branch) + " is the newest branch " + esc(labelFor(device.platform)) + " supports.</p>";
    }
    h += '<p class="rb-links">' +
      (target.notes ? '<a href="' + esc(target.notes) + '" target="_blank" rel="noopener noreferrer">Release notes ↗</a>' : "") +
      '<a href="' + PREFERRED_URL + '" target="_blank" rel="noopener noreferrer">Palo Alto preferred releases ↗</a>' +
      (mb ? '<a href="' + COMPAT_SOURCE + '" target="_blank" rel="noopener noreferrer">Compatibility matrix ↗</a>' : "") +
      '<span class="rb-note">Preferred releases need a support login' + (preferredDate ? "; checked " + fmtDay(preferredDate) : "") + '. Build data: endoflife.date.</span></p>';
    return h + "</div>";
  }

  var CHECKLIST = '<details class="sub"><summary>Upgrade checklist</summary><ol class="steps">' +
    "<li>Review the items marked <em>Depends on config</em> to see whether their required configuration applies to you.</li>" +
    "<li>Until you upgrade, apply the listed workarounds and enable Threat Prevention signatures where offered.</li>" +
    "<li>Install the target build under Device › Software, following Palo Alto's upgrade path for your release.</li>" +
    "<li>Run this check again with the new version.</li></ol></details>";

  // ---- what to do besides upgrading ----
  var NO_WORKAROUND = /^(no (known )?workarounds?|there (are|is) no (known )?workaround|no workaround or mitigation|n\/a|tbd|none)\b/i;

  /** A short, readable mitigation from an advisory's workaround text, or null. */
  function mitigationText(adv) {
    var t = String(adv.workaround || "").replace(/\(?https?:\/\/\S+\)?/g, "").replace(/\s+/g, " ").trim();
    if (!t || NO_WORKAROUND.test(t)) return null;
    var parts = t.split(/\s\*\s|\s\d\.\s/).map(function (x) { return x.trim(); }).filter(Boolean);
    var out = parts[0];
    // "Mitigate by taking any of the following actions:" — use the actions' lead-ins instead.
    if (/:$/.test(out) && parts.length > 1) {
      out = parts.slice(1, 4).map(function (x) { return x.split(/[:.]\s/)[0].replace(/[.;:\s]+$/, ""); }).join("; ") + ".";
    } else {
      var m = /^(.{40,260}?[.!])\s/.exec(out + " ");
      if (m) out = m[1];
    }
    out = out.replace(/^recommended mitigation\s*[—:–-]\s*/i, "").replace(/\.{2,}$/, ".");
    out = out.charAt(0).toUpperCase() + out.slice(1);
    if (out.length > 280) out = out.slice(0, 277).replace(/\s+\S*$/, "") + "…";
    return out;
  }

  function advLinks(list) {
    return list.map(function (r) { return '<a href="#adv-' + esc(r.adv.id) + '">' + esc(r.adv.id) + "</a>"; }).join(", ");
  }

  /** Mitigations for confirmed advisories; management-interface ones collapse into one step. */
  function mitigationsHtml(affected) {
    var mgmt = [], items = [];
    affected.forEach(function (r) {
      if (M.isManagementIssue(r.adv)) { mgmt.push(r); return; }
      var t = mitigationText(r.adv);
      if (t) items.push('<li><a href="#adv-' + esc(r.adv.id) + '" class="mono">' + esc(r.adv.id) + "</a> " + esc(t) + "</li>");
    });
    if (mgmt.length) {
      items.unshift("<li><b>Restrict management interface access</b> to trusted internal addresses only (" + advLinks(mgmt) + ").</li>");
    }
    if (!items.length) return "";
    return '<details class="sub mitig"' + (items.length <= 4 ? " open" : "") + "><summary>Can't upgrade yet? Mitigate now (" + items.length + ")</summary>" +
      '<ul class="mitig-list">' + items.join("") + "</ul>" +
      "<p class=\"hint\">Mitigations reduce risk until you upgrade; open each advisory for the full steps.</p></details>";
  }

  /** Config-dependent advisories grouped by the feature that decides them. */
  function configItemsHtml(conditional) {
    var byKey = {}, order = [], other = [];
    conditional.forEach(function (r) {
      var fs = M.featuresFor(r.adv).filter(function (f) { return f.key !== "globalprotect"; });
      if (!fs.length) { other.push(r); return; }
      fs.forEach(function (f) {
        if (!byKey[f.key]) { byKey[f.key] = { label: f.label, list: [] }; order.push(f.key); }
        byKey[f.key].list.push(r);
      });
    });
    var li = order.sort(function (a, b) { return byKey[b].list.length - byKey[a].list.length; }).map(function (k) {
      var g = byKey[k];
      return '<li><span class="cfg-name">' + esc(g.label) + '</span><span class="cfg-ids">' + advLinks(g.list) + "</span></li>";
    });
    if (other.length) li.push('<li><span class="cfg-name">Other specific settings</span><span class="cfg-ids">' + advLinks(other) + "</span></li>");
    return '<ul class="cfg-list">' + li.join("") + "</ul>";
  }

  /** The first thing a reader sees: what to do, in one sentence. */
  function renderUpgrade(results, device) {
    var md = matchDevice(device);
    var actionable = results.filter(function (r) {
      return r.result.status === "affected" || r.result.status === "conditional";
    });
    var el = $("upgrade");
    var html = deviceLine(device);
    $("life-note").innerHTML = lifeNotice(device.platform);
    $("overview").classList.toggle("ok", !actionable.length);
    if (!actionable.length) {
      el.className = "upgrade ok";
      el.innerHTML = html + '<div class="action"><span class="eyebrow">Recommended action</span>' +
        '<h2 class="action-title">No upgrade needed</h2>' +
        "<p>No published advisory applies to PAN-OS " + esc(device.panos) + " on this device. Keep content updates on and check again after new advisories.</p></div>" + recommendedBuild(device);
      return;
    }
    var rec = recommendUpgrade(actionable, md);
    var affected = actionable.filter(function (r) { return r.result.status === "affected"; });
    var conditional = actionable.filter(function (r) { return r.result.status === "conditional"; });
    html += '<div class="action"><span class="eyebrow">Recommended action</span>';
    if (!affected.length) {
      // Nothing confirmed: the first step is checking configuration, not upgrading.
      el.className = "upgrade review";
      html += '<h2 class="action-title">Review your configuration</h2>' +
        "<p>Nothing is confirmed to affect this device. <b>" + conditional.length + "</b> " +
        (conditional.length === 1 ? "advisory applies" : "advisories apply") +
        " only if you use the features below. Turn off any you don't need, or answer them under <a href=\"#features\" data-open-features>Security features</a> to settle them.</p>" +
        configItemsHtml(conditional);
      if (rec.best && rec.best.score) {
        html += '<p class="alt">If you use them, upgrade to <b class="mono">PAN-OS ' + esc(M.formatVersion(rec.best.c.v)) + "</b>" +
          (rec.best.c.eta ? " (ETA " + esc(rec.best.c.eta) + ")" : "") + " or later to clear " +
          (rec.best.score === conditional.length ? "them all" : rec.best.score + " of them") + ".</p>";
      }
      el.innerHTML = html + "</div>" + recommendedBuild(device);
      return;
    }
    if (rec.best && rec.best.score) {
      var b = rec.best, target = M.formatVersion(b.c.v);
      html += '<h2 class="action-title">Upgrade to <span class="build">PAN-OS ' + esc(target) + "</span> or later" +
        ' <button type="button" class="copy" data-copy="' + esc(target) + '">Copy</button></h2>';
      if (b.c.eta) html += '<p><span class="eta">Not released yet · ETA ' + esc(b.c.eta) + "</span></p>";
      var openIds = b.remaining.map(function (r) { return r.adv.id; });
      var fixedA = affected.filter(function (r) { return openIds.indexOf(r.adv.id) === -1; }).length;
      var fixedC = conditional.filter(function (r) { return openIds.indexOf(r.adv.id) === -1; }).length;
      html += "<p>This fixes " + (fixedA === affected.length ? (affected.length === 1 ? "the <b>1</b> confirmed advisory" : "all <b>" + affected.length + "</b> confirmed advisories")
          : "<b>" + fixedA + " of the " + affected.length + "</b> confirmed advisories") +
        (conditional.length ? ", plus " + (fixedC === conditional.length ? "all " : fixedC + " of ") + "the <b>" + conditional.length + "</b> that depend on configuration" : "") + ".";
      if (b.remaining.length) {
        html += " Still open on that build: " + b.remaining.map(function (r) {
          return '<a href="#adv-' + esc(r.adv.id) + '">' + esc(r.adv.id) + "</a>";
        }).join(", ") + "; check those for a later build or another branch.";
      }
      html += "</p>";
      if (b.c.eta) {
        html += rec.available && rec.available.score
          ? '<p class="alt">Available today: <b class="mono">PAN-OS ' + esc(M.formatVersion(rec.available.c.v)) + "</b>, which fixes " +
            rec.available.score + " of them.</p>"
          : '<p class="alt">No released build fixes these yet. Apply the workarounds and signatures below until it ships.</p>';
      }
    } else {
      html += '<h2 class="action-title">Move to a supported PAN-OS branch</h2>' +
        "<p>No fixed build is published on the PAN-OS " + esc(M.parseVersion(device.panos).branch) +
        " branch for these advisories. The branch may be end-of-life; each advisory's solution table lists the fixed releases.</p>";
    }
    if (conditional.length) {
      html += "<p>Answer the <a href=\"#features\" data-open-features>Security features</a> questions to settle the configuration-dependent ones.</p>";
    }
    html += mitigationsHtml(affected);
    el.className = "upgrade";
    el.innerHTML = html + CHECKLIST + "</div>" + recommendedBuild(device);
  }

  function coverageBox(cov) {
    if (!cov) return "";
    var state = {
      covered: '<span class="pill good">✓ Your content version includes it</span>',
      outdated: '<span class="pill bad">Update content to ' + esc(cov.minContentLabel) + "+</span>",
      unknown: '<span class="pill">Enter your content version to check</span>',
      unlicensed: '<span class="pill bad">No Threat Prevention subscription: not protected</span>',
      "no-decryption": '<span class="pill bad">Needs SSL decryption, which is off: not effective</span>'
    }[cov.status || "unknown"];
    return '<div class="box"><h4>Threat Prevention signature</h4>' +
      '<div class="big">' + (cov.threatIds ? "ID " + esc(cov.threatIds) : "Available") + "</div>" +
      "<p>Content " + esc(cov.minContentLabel) + " or later" + (cov.needsDecryption ? ", requires SSL decryption" : "") + ".</p>" +
      state + "<p>Reduces risk while you upgrade. It doesn't fix the issue.</p></div>";
  }

  function fixBox(res) {
    if (!res.fix) return "";
    return '<div class="box"><h4>Fixed in</h4><div class="big">' + esc(res.fix.version) + "+</div>" +
      (res.fix.eta ? '<p><span class="eta">ETA ' + esc(res.fix.eta) + "</span></p>" : "<p>Upgrade to this build or later on your branch.</p>") +
      "</div>";
  }

  var CHEV = '<svg class="chev" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>';

  // ---- "new since your last visit" ----
  // A visit counts once per 6 hours, so reloading the page doesn't clear the badges.
  function trackVisit() {
    var now = new Date(), v = null;
    try { v = JSON.parse(localStorage.getItem(VISIT_KEY)); } catch (e) { v = null; }
    var iso = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
    if (!v || typeof v !== "object" || !iso.test(v.last || "")) v = { last: null, prev: null };
    if (v.prev && !iso.test(v.prev)) v.prev = null;
    if (!v.last || now - new Date(v.last) > 6 * 3600e3) { v.prev = v.last; v.last = now.toISOString(); }
    try { localStorage.setItem(VISIT_KEY, JSON.stringify(v)); } catch (e) { /* private mode */ }
    prevVisit = v.prev;
  }
  function freshness(a) {
    if (!prevVisit) return null;
    var p = Date.parse(prevVisit);
    if (Date.parse(a.published) > p) return "new";
    if (a.updated && Date.parse(a.updated) > p) return "updated";
    return null;
  }
  // New items worth flagging: ones that apply to the device (or might).
  function freshRelevant(r) { return freshness(r.adv) && r.result.status !== "unaffected" && r.result.status !== "not-exposed"; }
  function freshTag(a) {
    var f = freshness(a);
    return f ? '<span class="fresh fresh-' + f + '">' + (f === "new" ? "New" : "Updated") + "</span>" : "";
  }

  // ---- export: plain-text summary and CSV ----
  function planText(res, d) {
    var md = matchDevice(d);
    var actionable = res.filter(function (r) { return r.result.status === "affected" || r.result.status === "conditional"; });
    var aff = actionable.filter(function (r) { return r.result.status === "affected"; });
    var cond = actionable.filter(function (r) { return r.result.status === "conditional"; });
    var lines = ["PAN-OS advisory summary: " + displayName(d),
      labelFor(d.platform) + " · PAN-OS " + d.panos + (d.content ? " · Content " + d.content : "") +
        (isPanoramaModel(d.platform) ? "" : " · GlobalProtect " + (d.globalprotect ? "in use" : "not used")),
      "Checked " + new Date().toLocaleString() + (feedInfo && feedInfo.generatedAt ? " · advisory data from " + new Date(feedInfo.generatedAt).toLocaleString() : ""),
      ""];
    if (!actionable.length) lines.push("Recommended action: no upgrade needed. No published advisory applies.");
    else if (!aff.length) lines.push("Recommended action: review configuration. " + cond.length + " advisories apply only with specific features enabled.");
    else {
      var rec = recommendUpgrade(actionable, md);
      lines.push(rec.best && rec.best.score
        ? "Recommended action: upgrade to PAN-OS " + M.formatVersion(rec.best.c.v) + " or later" + (rec.best.c.eta ? " (ETA " + rec.best.c.eta + ")" : "") + "."
        : "Recommended action: move to a supported PAN-OS branch.");
    }
    var sec = function (title, list) {
      if (!list.length) return;
      lines.push("", title + " (" + list.length + "):");
      list.forEach(function (r) {
        var a = r.adv, sc = advScore(a);
        lines.push("- " + a.id + " [" + cap(a.severity || "") + (sc != null && +sc > 0 ? " " + sc : "") + "] " + String(a.title || "").trim() +
          (r.result.fix ? " · fixed in " + r.result.fix.version : ""));
      });
    };
    sec("Affected", aff);
    sec("Depends on configuration", cond);
    sec("Needs manual review", res.filter(function (r) { return r.result.status === "unknown"; }));
    lines.push("", "Source: " + location.origin + location.pathname + " (data from security.paloaltonetworks.com)");
    return lines.join("\n");
  }

  // Spreadsheet apps run cells that start with = + - @ as formulas; prefix those with '.
  function csvCell(v) {
    var t = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
    return '"' + t.replace(/"/g, '""') + '"';
  }
  function fleetCsv() {
    var rows = [["Device", "Model", "PAN-OS", "Advisory", "Title", "Severity", "Score", "Status", "Fixed in", "Published", "URL"]];
    devices.forEach(function (d) {
      (results[d.id] || []).forEach(function (r) {
        var st = r.result.status;
        if (st !== "affected" && st !== "conditional" && st !== "unknown") return;
        var a = r.adv;
        rows.push([displayName(d), labelFor(d.platform), d.panos, a.id, String(a.title || "").trim(), cap(a.severity || ""), advScore(a),
          STATUS_LABEL[st], r.result.fix ? r.result.fix.version : "", (a.published || "").slice(0, 10), a.url]);
      });
    });
    return rows.map(function (r) { return r.map(csvCell).join(","); }).join("\r\n") + "\r\n";
  }
  function flash(btn, text) {
    var old = btn.dataset.label || btn.textContent;
    btn.dataset.label = old; btn.textContent = text;
    setTimeout(function () { btn.textContent = old; }, 1600);
  }

  function row(r) {
    var a = r.adv, res = r.result;
    var scores = [];
    if (a.threatScore != null) scores.push("CVSS-BT " + esc(a.threatScore));
    if (a.baseScore != null) scores.push("Base " + esc(a.baseScore) + " (" + esc(cap(a.baseSeverity || "")) + ")");

    var subs = "";
    if (a.configuration && !/no special configuration/i.test(a.configuration)) {
      subs += '<details class="sub"' + (res.status === "conditional" ? " open" : "") + "><summary>Required configuration</summary>" + paragraphs(a.configuration) + "</details>";
    }
    if (a.workaround) subs += '<details class="sub"><summary>Workarounds and mitigations</summary>' + paragraphs(a.workaround) + "</details>";
    if (a.solution) subs += '<details class="sub"><summary>Solution table</summary><pre class="solution">' + linkify(a.solution) + "</pre></details>";
    if (a.problem) subs += '<details class="sub"><summary>Description</summary>' + paragraphs(a.problem) + "</details>";

    var boxes = fixBox(res) + coverageBox(res.coverage);
    var c = "var(--sev-" + sevKey(a.severity) + ")";

    return '<details class="adv st-' + res.status + '" id="adv-' + esc(a.id) + '">' +
      '<summary style="--c:' + c + '">' +
        sevBadge(a.severity, advScore(a)) +
        '<div class="head"><div class="idrow"><span class="id">' + esc(a.id) + "</span><span>" + fmtDate(a.published) + "</span>" + freshTag(a) + "</div>" +
          "<h3>" + esc(a.title) + "</h3></div>" +
        '<div class="right"><span class="status">' + STATUS_LABEL[res.status] + "</span>" +
          (res.risk === "elevated" && res.status !== "not-exposed" ? '<span class="risk-flag">Mgmt exposed</span>' : "") +
          (res.fix ? '<span class="fixmini">Fix <b class="mono">' + esc(res.fix.version) + "</b></span>" : "") + "</div>" +
      "</summary>" +
      '<div class="body">' +
        '<p class="meta">' + scores.join(" · ") + (scores.length ? " · " : "") + "Published " + fmtDate(a.published) +
          (a.updated && a.updated !== a.published ? " · Updated " + fmtDate(a.updated) : "") + "</p>" +
        (res.reasons.length ? '<ul class="reasons">' + res.reasons.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" : "") +
        (boxes ? '<div class="boxes">' + boxes + "</div>" : "") +
        "<div>" + subs + "</div>" +
        '<p class="row-links"><a class="open-link" href="' + esc(a.url) + '" target="_blank" rel="noopener noreferrer">Open advisory on security.paloaltonetworks.com ↗</a>' +
          (CONTACT_KEY ? '<button type="button" class="link-btn" data-report="' + esc(a.id) + '">Report a wrong result</button>' : "") + "</p>" +
      "</div></details>";
  }

  var shown = { affected: true, conditional: true, unknown: true, "not-exposed": false, unaffected: false };

  function renderFilters() {
    var c = countStatuses(lastResults);
    $("filters").innerHTML = ["affected", "conditional", "unknown", "not-exposed", "unaffected"].map(function (s) {
      return '<button type="button" class="fchip" data-status="' + s + '" aria-pressed="' + shown[s] + '">' +
        STATUS_LABEL[s] + ' <span class="c">' + c[s] + "</span></button>";
    }).join("") + (function () {
      var n = lastResults.filter(freshRelevant).length;
      if (!n) { onlyNew = false; return ""; }
      return '<button type="button" class="fchip fchip-new" data-new="1" aria-pressed="' + onlyNew + '" title="Published or updated since ' +
        esc(new Date(prevVisit).toLocaleString()) + '">New since last visit <span class="c">' + n + "</span></button>";
    })();
  }

  function renderList() {
    var q = $("search").value.trim().toLowerCase();
    var items = lastResults.filter(function (r) {
      if (onlyNew) { if (!freshRelevant(r)) return false; }
      else if (!shown[r.result.status]) return false;
      if (!q) return true;
      return (r.adv.id + " " + r.adv.title + " " + r.adv.problem).toLowerCase().indexOf(q) !== -1;
    });
    $("list").innerHTML = items.length ? items.map(row).join("")
      : '<p class="empty">Nothing matches these filters.</p>';
  }



  // ---------- data freshness ----------

  function fmtStamp(iso) {
    var d = new Date(iso);
    return isNaN(d) ? "—" : d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function renderSync(data, status) {
    var checked = (status && status.checkedAt) || data.generatedAt;
    var newest = advisories.reduce(function (m, a) { return !m || (a.updated || a.published) > (m.updated || m.published) ? a : m; }, null);
    $("data-status").textContent = "Synced " + (checked ? ago(checked) : "—");
    $("data-chip").title = "Last checked against security.paloaltonetworks.com: " + fmtStamp(checked);
    $("data-chip").classList.add("live");
    $("hero-sync").innerHTML = '<span class="dot"></span>Last synced <b class="nw">' + fmtStamp(checked) + "</b>" +
      (newest ? '<span class="sep">·</span><span class="nw">Newest: <a href="#" data-lookup="' + esc(newest.id) + '">' + esc(newest.id) + "</a> (" + fmtDate(newest.updated || newest.published) + ")</span>" : "");
    var facts = [
      ["Last synced", fmtStamp(checked)],
      ["Advisory data last changed", fmtStamp(data.generatedAt)],
      ["Newest advisory", newest ? esc(newest.id) + " · " + fmtDate(newest.updated || newest.published) : "—"],
      ["Coverage", advisories.length + " PAN-OS advisories" + (data.feedTotal ? " of " + data.feedTotal + " published for all products" : "")]
    ];
    $("sync-facts").innerHTML = facts.map(function (f) { return "<div><dt>" + f[0] + "</dt><dd>" + f[1] + "</dd></div>"; }).join("");
  }

  // ---------- flow ----------

  function evaluateDevice(d) {
    if (!M.parseVersion(d.panos)) { delete results[d.id]; return; }
    results[d.id] = M.evaluateAll(advisories, matchDevice(d));
  }

  function showActive() {
    var d = active();
    renderDeviceList();
    renderFleet();
    renderAlerts();
    var r = results[d.id];
    if (!r) { $("results").hidden = !Object.keys(results).length; $("intro").hidden = !$("results").hidden;
      $("overview").hidden = true;
      updateRelevantFeatures(null);
      $("list").innerHTML = Object.keys(results).length ? '<p class="empty">Enter a PAN-OS version for ' + esc(displayName(d)) + " and press Check advisories.</p>" : "";
      document.querySelector(".toolbar").hidden = true;
      return; }
    $("overview").hidden = false;
    document.querySelector(".toolbar").hidden = false;
    lastResults = r;
    renderUpgrade(r, d);
    renderSummary(r, d);
    updateRelevantFeatures(r);
    renderFilters();
    renderList();
    $("intro").hidden = true;
    $("results").hidden = false;
  }

  function submit() {
    var d = readForm(active());
    var err = $("form-error");
    if (!M.parseVersion(d.panos)) {
      err.textContent = "Enter a full PAN-OS build, such as 11.1.4 or 11.1.4-h7.";
      err.hidden = false;
      form.panos.setAttribute("aria-invalid", "true");
      form.panos.focus();
      renderDeviceList();
      return;
    }
    err.hidden = true;
    form.panos.removeAttribute("aria-invalid");
    $("features-count").textContent = featuresCountLabel(d.features);
    evaluateDevice(d);
    save();
    showActive();
  }

  function selectDevice(id) {
    // Keep unsaved edits to the current device's fields (without re-running it).
    readForm(active());
    activeId = id;
    writeForm(active());
    showActive();
  }

  // ---- PAN-OS version picker: every build named in the advisories, grouped by branch ----

  var BUILD_ITEMS = [];
  var panosCombo;

  function fillBuilds() {
    var seen = {};
    function add(v) { var p = M.parseVersion(v); if (p) seen[v] = p; }
    advisories.forEach(function (a) {
      (a.affectedList || []).forEach(function (s) { add(s.replace(/^(PAN-OS|Panorama)\s+/, "")); });
      (a.branches || []).forEach(function (b) { M.fixedTargets(b.fixed).forEach(function (t) { add(M.formatVersion(t.v)); }); });
    });
    BUILD_ITEMS = Object.keys(seen)
      .sort(function (x, y) { return M.compareVersions(seen[y], seen[x]); })
      .map(function (v) { return { value: v, label: v, group: "PAN-OS " + seen[v].branch }; });
    panosCombo.refresh();
  }

  // ---- Apps & Threats picker: "Latest", plus content versions named in advisories ----

  var CONTENT_ITEMS = [];
  var contentCombo;

  function fillContent() {
    var seen = {};
    advisories.forEach(function (a) {
      var re = /content versions?\s+(\d+)(?:-(\d+))?/gi, m;
      while ((m = re.exec(a.workaround || ""))) {
        var k = m[1] + (m[2] ? "-" + m[2] : "");
        if (!seen[k] || a.published > seen[k].published) seen[k] = a;
      }
    });
    var keys = Object.keys(seen).sort(function (x, y) { return parseInt(y, 10) - parseInt(x, 10); });
    var top = keys[0];
    CONTENT_ITEMS = [{
      value: "Latest", label: "Latest", group: "Up to date",
      meta: "Auto-updates on" + (top ? " · at least " + top + " as of " + fmtDate(seen[top].published) : "")
    }].concat(keys.map(function (k) {
      return { value: k, label: k, group: "Named in advisories", meta: seen[k].id + " · " + fmtDate(seen[k].published) };
    }));
    contentCombo.refresh();
  }

  function initContentCombo() {
    contentCombo = Combo({
      input: form.content,
      free: true,
      items: function () { return CONTENT_ITEMS; },
      match: function (it, q) { return it.value.toLowerCase().indexOf(q) === 0 || (it.value === "Latest" && "latest".indexOf(q) === 0); }
    });
  }

  function initPanosCombo() {
    panosCombo = Combo({
      input: form.panos,
      free: true,
      items: function () { return BUILD_ITEMS; },
      match: function (it, q) { return it.value.indexOf(q.replace(/^pan-?os\s*/, "")) === 0; }
    });
  }

  fillHardware();
  initPanosCombo();
  initContentCombo();
  fillFeatureRows();
  $("contact-form").addEventListener("submit", sendContact);
  $("contact-cancel").addEventListener("click", function () { $("contact-dialog").close(); });
  document.addEventListener("click", function (e) {
    var fl = e.target.closest && e.target.closest("[data-open-features]");
    if (fl) {
      e.preventDefault();
      var det = $("features"); det.open = true;
      det.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    var b = e.target.closest && e.target.closest("[data-contact]");
    if (b) { openContact({ mode: "replace", model: b.getAttribute("data-contact") }); return; }
    var cm = e.target.closest && e.target.closest("[data-contact-mode]");
    if (cm) { openContact({ mode: cm.getAttribute("data-contact-mode") }); return; }
    var rp = e.target.closest && e.target.closest("[data-report]");
    if (rp) { e.preventDefault(); openContact({ mode: "report", adv: rp.getAttribute("data-report") }); return; }
    var lk = e.target.closest && e.target.closest("[data-lookup]");
    if (lk) { e.preventDefault(); openLookup(lk.getAttribute("data-lookup")); }
  });
  $("feature-filter").addEventListener("input", filterFeatureRows);
  $("feature-relevant").addEventListener("change", function () { relevantTouched = true; filterFeatureRows(); });
  devices = [newDevice()];
  activeId = devices[0].id;
  writeForm(devices[0]);
  renderDeviceList();

  function updateLifeHint() {
    var m = $("platform").value, l = lifecycle(m), mb = modelBranches(m), h = $("life-hint"), out = [];
    if (l) out.push(lifeBadge(m) + " " + (l.state === "eol" ? "Support ended " + fmtDay(l.eol)
      : l.state === "eos" ? "Supported until " + fmtDay(l.eol) : "End of sale " + fmtDay(l.eos)));
    if (mb) out.push("Runs PAN-OS " + esc(branchRange(mb)) + (mb.note ? " (" + esc(mb.note) + ")" : ""));
    h.innerHTML = out.join(" · ");
    h.hidden = !out.length;
  }
  function onPlatformChange() {
    applyDeviceKind($("platform").value);
    updateLifeHint();
    form.name.placeholder = defaultName(active(), $("platform").value);
  }

  form.addEventListener("submit", function (e) { e.preventDefault(); submit(); });
  form.addEventListener("change", function (e) {
    if (/^f-/.test(e.target.name)) $("features-count").textContent = featuresCountLabel(readForm(Object.assign({}, active())).features);
  });
  $("add-device").addEventListener("click", function () {
    readForm(active());
    var d = newDevice(active());
    devices.push(d);
    activeId = d.id;
    writeForm(d);
    showActive();
    form.panos.focus();
  });
  function removeDevice(id) {
    var d = devices.filter(function (x) { return x.id === id; })[0];
    if (!d) return;
    var dlg = $("confirm-dialog");
    $("confirm-title").textContent = "Remove " + displayName(d) + "?";
    $("confirm-text").innerHTML = "<b>" + esc(labelFor(d.platform)) + (d.panos ? " · PAN-OS " + esc(d.panos) : "") + "</b> will be removed from your list, " +
      (devices.length === 1 ? "and the page will start over with an empty device." : "along with its security feature answers.");
    dlg.returnValue = "";
    dlg.onclose = function () { if (dlg.returnValue === "confirm") doRemove(id); };
    dlg.showModal();
  }

  function doRemove(id) {
    devices = devices.filter(function (x) { return x.id !== id; });
    delete results[id];
    if (!devices.length) {
      // Removing the last firewall starts over with an empty one.
      nextId = 1;
      devices = [newDevice()];
      results = {};
    }
    if (activeId === id || !devices.some(function (x) { return x.id === activeId; })) activeId = devices[0].id;
    writeForm(active());
    save();
    showActive();
  }
  $("remove-device").addEventListener("click", function () { removeDevice(activeId); });
  $("forget").addEventListener("click", function () {
    try { localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(VISIT_KEY); } catch (e) { /* ignore */ }
    prevVisit = null;
    history.replaceState(null, "", location.pathname);
    nextId = 1;
    devices = [newDevice()];
    activeId = devices[0].id;
    results = {};
    writeForm(active());
    showActive();
    $("forget").textContent = "Cleared";
    setTimeout(function () { $("forget").textContent = "Forget my devices"; }, 2000);
  });

  $("device-list").addEventListener("click", function (e) {
    var del = e.target.closest("[data-del]");
    if (del) { removeDevice(del.dataset.del); return; }
    var b = e.target.closest("[data-id]");
    if (b && b.dataset.id !== activeId) selectDevice(b.dataset.id);
  });
  $("fleet").addEventListener("click", function (e) {
    var tr = e.target.closest("tr[data-id]");
    if (tr && tr.dataset.id !== activeId) selectDevice(tr.dataset.id);
  });
  $("fleet").addEventListener("keydown", function (e) {
    var tr = e.target.closest("tr[data-id]");
    if (tr && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); selectDevice(tr.dataset.id); }
  });
  $("filters").addEventListener("click", function (e) {
    var b = e.target.closest(".fchip");
    if (!b) return;
    if (b.dataset.new) { onlyNew = !onlyNew; b.setAttribute("aria-pressed", onlyNew); renderList(); return; }
    shown[b.dataset.status] = !shown[b.dataset.status];
    b.setAttribute("aria-pressed", shown[b.dataset.status]);
    renderList();
  });
  $("search").addEventListener("input", renderList);
  $("print-report").addEventListener("click", function () { window.print(); });
  $("lookup-open").addEventListener("click", function () { openLookup(""); });
  $("lookup-close").addEventListener("click", function () { $("lookup-dialog").close(); });
  $("lookup-form").addEventListener("submit", function (e) { e.preventDefault(); runLookup(); });
  $("lookup-out").addEventListener("click", function (e) {
    var b = e.target.closest("[data-pick]");
    if (b) { $("lookup-q").value = b.getAttribute("data-pick"); runLookup(); }
  });
  $("lookup-dialog").addEventListener("click", function (e) { if (e.target === this) this.close(); });
  $("copy-summary").addEventListener("click", function () {
    var d = active(), r = results[d.id], btn = this;
    if (!r || !navigator.clipboard) return;
    navigator.clipboard.writeText(planText(r, d)).then(function () { flash(btn, "Copied"); }, function () { flash(btn, "Copy failed"); });
  });
  $("download-csv").addEventListener("click", function () {
    var blob = new Blob(["\ufeff" + fleetCsv()], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "panos-advisories-" + new Date().toISOString().slice(0, 10) + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    flash(this, "Downloaded");
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest(".copy");
    if (!b) return;
    e.preventDefault();
    navigator.clipboard && navigator.clipboard.writeText(b.dataset.copy).then(function () {
      b.textContent = "Copied";
      setTimeout(function () { b.textContent = "Copy"; }, 1500);
    });
  });
  // Jumping to an advisory from the remediation card opens it.
  document.addEventListener("click", function (e) {
    var a = e.target.closest('a[href^="#adv-"]');
    if (!a) return;
    e.preventDefault();
    var el = document.getElementById(a.getAttribute("href").slice(1));
    if (el) { el.open = true; el.scrollIntoView({ behavior: "smooth", block: "start" }); }
  });

  // Release data is optional: without it the page just skips the recommended build.
  var preferredDate = "";
  var preferredLoaded = fetch("data/preferred.json", { cache: "no-cache" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      var b = d && d.branches && typeof d.branches === "object" ? d.branches : {};
      Object.keys(b).forEach(function (k) {
        var pv = M.parseVersion(b[k]);
        if (/^\d+\.\d+$/.test(k) && pv && pv.branch === k) preferred[k] = String(b[k]);
      });
      if (d && /^\d{4}-\d{2}-\d{2}$/.test(d.updated || "")) preferredDate = d.updated;
    })
    .catch(function () { preferred = {}; });
  var releasesLoaded = fetch("data/releases.json", { cache: "no-cache" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      releases = (d && Array.isArray(d.branches) ? d.branches : []).filter(function (r) {
        return r && /^\d+\.\d+$/.test(r.branch) && M.parseVersion(r.latest) && (!r.notes || /^https:\/\/docs\.paloaltonetworks\.com\//.test(r.notes));
      });
    })
    .catch(function () { releases = []; })
    .then(function () { return preferredLoaded; });

  fetch("data/advisories.json", { cache: "no-cache" })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (data) { return releasesLoaded.then(function () { return data; }); })
    .then(function (data) {
      advisories = data.advisories || [];
      feedInfo = data;
      trackVisit();
      renderSync(data, null);
      fetch("data/status.json", { cache: "no-cache" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (st) { if (st) renderSync(data, st); })
        .catch(function () { /* local copy without a sync record */ });
      fillBuilds();
      fillContent();
      renderAlerts();
      var loaded = load();
      if (loaded.length) {
        devices = loaded;
        activeId = devices[0].id;
        devices.forEach(evaluateDevice);
        writeForm(active());
        showActive();
      }
    })
    .catch(function (e) {
      $("data-status").textContent = "Couldn't load advisory data";
      $("data-chip").classList.add("err");
      $("data-chip").title = e.message;
    });
})();
