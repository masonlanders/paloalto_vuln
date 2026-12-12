// Applies the saved light/dark choice before first paint; falls back to the system setting.
(function () {
  "use strict";
  var KEY = "panos-check:theme";
  var mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function saved() { try { var v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : ""; } catch (e) { return ""; } }
  function current() { return saved() || (mq && mq.matches ? "dark" : "light"); }
  function apply() {
    var t = current();
    document.documentElement.setAttribute("data-theme", t);
    var b = document.getElementById("theme-toggle");
    if (b) {
      var next = t === "dark" ? "light" : "dark";
      b.setAttribute("aria-label", "Switch to " + next + " mode");
      b.title = "Switch to " + next + " mode";
    }
  }
  apply();
  // Paper is always light.
  window.addEventListener("beforeprint", function () { document.documentElement.setAttribute("data-theme", "light"); });
  window.addEventListener("afterprint", apply);
  if (mq && mq.addEventListener) mq.addEventListener("change", function () { if (!saved()) apply(); });
  document.addEventListener("DOMContentLoaded", function () {
    apply();
    var b = document.getElementById("theme-toggle");
    if (b) b.addEventListener("click", function () {
      try { localStorage.setItem(KEY, current() === "dark" ? "light" : "dark"); } catch (e) {}
      apply();
    });
  });
})();
