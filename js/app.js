(function () {
  "use strict";
  var M = window.PanMatch;
  var advisories = [];
  var lastResults = [];
  var STORAGE_KEY = "panos-check:device";

  var $ = function (id) { return document.getElementById(id); };
  var form = $("device-form");

  var STATUS_LABEL = {
    affected: "Affected",
    conditional: "Depends on configuration",
    unknown: "Needs manual review",
    "not-exposed": "Not exposed",
    unaffected: "Not affected"
  };

  // ---------- text helpers ----------

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  // Escape, then turn bare https URLs into links. Input is advisory text, never trusted as HTML.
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

  function sevClass(sev) { return "sev-" + String(sev || "none").toLowerCase(); }

  function fmtDate(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  }

  // ---------- device input ----------

  function readDevice() {
    var fd = new FormData(form);
    return {
      platform: fd.get("platform"),
      panos: String(fd.get("panos") || "").trim().replace(/^pan-?os\s*/i, ""),
      content: String(fd.get("content") || "").trim(),
      globalprotect: fd.get("globalprotect") === "yes"
    };
  }

  function writeDevice(d) {
    if (!d) return;
    if (d.platform) form.platform.value = d.platform;
    if (d.panos) form.panos.value = d.panos;
    if (d.content) form.content.value = d.content;
    form.querySelector('input[name="globalprotect"][value="' + (d.globalprotect === false ? "no" : "yes") + '"]').checked = true;
  }

  // Device details live in the URL fragment (never sent to a server) so a check can be bookmarked.
  function deviceFromHash() {
    if (location.hash.length < 2) return null;
    var p = new URLSearchParams(location.hash.slice(1));
    if (!p.get("v")) return null;
    return { platform: p.get("hw"), panos: p.get("v"), content: p.get("c") || "", globalprotect: p.get("gp") !== "0" };
  }

  function deviceToHash(d) {
    var p = new URLSearchParams({ hw: d.platform, v: d.panos, gp: d.globalprotect ? "1" : "0" });
    if (d.content) p.set("c", d.content);
    history.replaceState(null, "", "#" + p.toString());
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

  // ---------- rendering ----------

  function renderSummary(results, device) {
    var counts = { affected: {}, conditional: 0, unknown: 0, "not-exposed": 0, unaffected: 0 };
    var affectedTotal = 0;
    results.forEach(function (r) {
      var s = r.result.status;
      if (s === "affected") {
        affectedTotal++;
        counts.affected[r.adv.severity] = (counts.affected[r.adv.severity] || 0) + 1;
      } else counts[s]++;
    });

    var sevs = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];
    var tiles = sevs.map(function (sv) {
      var n = counts.affected[sv] || 0;
      return '<div class="tile ' + sevClass(sv) + (n ? "" : " zero") + '"><span class="n">' + n +
        '</span><span class="l">' + sv.charAt(0) + sv.slice(1).toLowerCase() + "</span></div>";
    }).join("");

    var headline = affectedTotal
      ? "<strong>" + affectedTotal + "</strong> advisor" + (affectedTotal === 1 ? "y affects" : "ies affect") + " this device"
      : "No advisories affect this device unconditionally";

    $("summary").innerHTML =
      '<div class="panel summary-head"><div>' +
        '<p class="device-line">' + esc(device.platform) + " · PAN-OS " + esc(device.panos) +
          (device.content ? " · Content " + esc(device.content) : "") +
          " · GlobalProtect " + (device.globalprotect ? "on" : "off") + "</p>" +
        '<p class="headline">' + headline + "</p>" +
        '<p class="secondary">' + counts.conditional + " more depend on configuration · " +
          counts.unknown + " need manual review · " + counts["not-exposed"] + " not exposed · " +
          counts.unaffected + " not affected</p>" +
      "</div>" +
      '<div class="tiles" aria-label="Affected advisories by severity">' + tiles + "</div></div>";
  }

  function renderUpgrade(results, device) {
    var actionable = results.filter(function (r) {
      return r.result.status === "affected" || r.result.status === "conditional";
    });
    var el = $("upgrade");
    if (!actionable.length) {
      el.className = "panel upgrade ok";
      el.innerHTML = "<h2>No upgrade needed</h2><p>No published advisory that affects PAN-OS " + esc(device.panos) +
        " applies to this device. Keep content updates current and check back after new advisories are published.</p>";
      return;
    }
    var rec = recommendUpgrade(actionable, device);
    var html = "<h2>Recommended remediation</h2>";
    if (rec.best && rec.best.score) {
      var b = rec.best;
      html += '<p class="target">Upgrade to <strong>PAN-OS ' + esc(M.formatVersion(b.c.v)) + "</strong> or later" +
        (b.c.eta ? ' <span class="eta">ETA ' + esc(b.c.eta) + "</span>" : "") + "</p>";
      html += "<p>That build fixes " + b.score + " of the " + actionable.length +
        " advisories that are affected or depend on configuration.";
      if (b.remaining.length) {
        html += " The rest have no fix on that build: " + b.remaining.map(function (r) {
          return '<a href="#adv-' + esc(r.adv.id) + '">' + esc(r.adv.id) + "</a>";
        }).join(", ") + ". Check those advisories for a later build or another branch.";
      }
      html += "</p>";
      if (b.c.eta) {
        html += rec.available && rec.available.score
          ? "<p>That build isn't released yet. The best build available now is <strong>PAN-OS " +
            esc(M.formatVersion(rec.available.c.v)) + "</strong>, which fixes " + rec.available.score + " of them.</p>"
          : "<p>That build isn't released yet. Apply the workarounds and signatures below until it is.</p>";
      }
    }
    if (rec.noFix.length && !(rec.best && rec.best.score)) {
      html += "<p>No fixed build is published on the PAN-OS " + esc(M.parseVersion(device.panos).branch) +
        " branch for these advisories. This branch may be end-of-life, so plan an upgrade to a supported branch " +
        "(see the solution table in each advisory below).</p>";
    }
    html += '<ol class="steps">' +
      "<li>Read the <em>Required configuration</em> notes below to see whether the conditional items apply to you.</li>" +
      "<li>Until you can upgrade, apply the listed workarounds and enable the Threat Prevention signatures where offered.</li>" +
      "<li>Download and install the target build (Device › Software), following Palo Alto's upgrade path for your current release.</li>" +
      "<li>Re-run this check with the new version.</li></ol>";
    el.className = "panel upgrade";
    el.innerHTML = html;
  }

  function coverageHtml(cov) {
    if (!cov) return "";
    var state = {
      covered: '<span class="pill good">Your content version includes it</span>',
      outdated: '<span class="pill bad">Update content to ' + esc(cov.minContentLabel) + " or later</span>",
      unknown: '<span class="pill">Enter your content version to check</span>'
    }[cov.status || "unknown"];
    return '<div class="cov"><h4>Threat Prevention signature</h4><p>' +
      (cov.threatIds ? "Threat ID " + esc(cov.threatIds) + ", " : "") +
      "content " + esc(cov.minContentLabel) + " or later. " + state +
      (cov.needsDecryption ? ' <span class="pill">Needs SSL decryption</span>' : "") +
      "</p><p class=\"muted\">A signature reduces risk but doesn't fix the issue. Upgrade as well.</p></div>";
  }

  function card(r) {
    var a = r.adv, res = r.result;
    var fix = res.fix
      ? '<p class="fix">Fix: upgrade to <strong>' + esc(res.fix.version) + "</strong> or later" +
        (res.fix.eta ? ' <span class="eta">ETA ' + esc(res.fix.eta) + "</span>" : "") + "</p>"
      : "";
    var scores = [];
    if (a.threatScore != null) scores.push("CVSS-BT " + a.threatScore + " (" + esc(a.threatSeverity) + ")");
    if (a.baseScore != null) scores.push("Base " + a.baseScore + " (" + esc(a.baseSeverity) + ")");

    var details = "";
    if (a.configuration && !/no special configuration/i.test(a.configuration)) {
      details += "<details" + (res.status === "conditional" ? " open" : "") + "><summary>Required configuration</summary>" + paragraphs(a.configuration) + "</details>";
    }
    if (a.workaround) details += "<details><summary>Workarounds and mitigations</summary>" + paragraphs(a.workaround) + "</details>";
    if (a.solution) details += '<details><summary>Solution table</summary><pre class="solution">' + linkify(a.solution) + "</pre></details>";
    if (a.problem) details += "<details><summary>Description</summary>" + paragraphs(a.problem) + "</details>";

    return '<article class="card st-' + res.status + '" id="adv-' + esc(a.id) + '">' +
      '<header><span class="sev ' + sevClass(a.severity) + '">' + esc(a.severity || "n/a") + "</span>" +
        '<a class="id" href="' + esc(a.url) + '" target="_blank" rel="noopener noreferrer">' + esc(a.id) + "</a>" +
        '<span class="status">' + STATUS_LABEL[res.status] + "</span></header>" +
      "<h3>" + esc(a.title) + "</h3>" +
      '<p class="meta">' + scores.join(" · ") + (scores.length ? " · " : "") + "Published " + fmtDate(a.published) +
        (a.updated && a.updated !== a.published ? " · Updated " + fmtDate(a.updated) : "") + "</p>" +
      (res.reasons.length ? '<ul class="reasons">' + res.reasons.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" : "") +
      fix + coverageHtml(res.coverage) + details +
      "</article>";
  }

  function renderList() {
    var show = {};
    document.querySelectorAll(".filters input").forEach(function (c) { show[c.dataset.status] = c.checked; });
    var q = $("search").value.trim().toLowerCase();
    var items = lastResults.filter(function (r) {
      if (!show[r.result.status]) return false;
      if (!q) return true;
      return (r.adv.id + " " + r.adv.title + " " + r.adv.problem).toLowerCase().indexOf(q) !== -1;
    });
    $("list").innerHTML = items.length ? items.map(card).join("")
      : '<p class="empty">Nothing matches these filters.</p>';
  }

  // ---------- flow ----------

  function run(device) {
    var err = $("form-error");
    if (!M.parseVersion(device.panos)) {
      err.textContent = "Enter a full PAN-OS build such as 11.1.4 or 11.1.4-h7.";
      err.hidden = false;
      return;
    }
    err.hidden = true;
    deviceToHash(device);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(device)); } catch (e) { /* private mode */ }

    lastResults = M.evaluateAll(advisories, device);
    renderSummary(lastResults, device);
    renderUpgrade(lastResults, device);
    renderList();
    $("results").hidden = false;
  }

  function fillBuilds() {
    var seen = {};
    advisories.forEach(function (a) {
      (a.affectedList || []).forEach(function (s) {
        var v = s.replace(/^(PAN-OS|Panorama)\s+/, "");
        if (M.parseVersion(v)) seen[v] = M.parseVersion(v);
      });
    });
    var builds = Object.keys(seen).sort(function (x, y) { return M.compareVersions(seen[y], seen[x]); });
    $("panos-builds").innerHTML = builds.map(function (b) { return '<option value="' + esc(b) + '">'; }).join("");
  }

  form.addEventListener("submit", function (e) { e.preventDefault(); run(readDevice()); });
  document.querySelectorAll(".filters input").forEach(function (c) { c.addEventListener("change", renderList); });
  $("search").addEventListener("input", renderList);

  fetch("data/advisories.json", { cache: "no-cache" })
    .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
    .then(function (data) {
      advisories = data.advisories || [];
      $("data-status").textContent = advisories.length + " PAN-OS advisories · data refreshed " +
        (data.generatedAt ? new Date(data.generatedAt).toLocaleString() : "unknown");
      fillBuilds();
      var saved = deviceFromHash();
      if (!saved) { try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch (e) { saved = null; } }
      if (saved) { writeDevice(saved); if (saved.panos) run(readDevice()); }
    })
    .catch(function (e) {
      $("data-status").textContent = "Couldn't load advisory data (" + e.message + ").";
    });
})();
