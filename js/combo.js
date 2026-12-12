/*
 * Compact searchable dropdown (combobox) used for the hardware model and PAN-OS version.
 * Type to filter, arrow keys to move, Enter to pick, Esc to close. The list is
 * fixed-positioned under the input so the sidebar's scroll area never clips it.
 *
 * Combo({ input, items: () => [{ value, label, group, meta }], onPick(item),
 *         free: bool (allow values not in the list), match(item, query) })
 */
(function (root) {
  "use strict";
  var uid = 0;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function Combo(opts) {
    var input = opts.input;
    var id = "combo-" + (++uid);
    var list = document.createElement("ul");
    list.className = "combo-list";
    list.id = id;
    list.setAttribute("role", "listbox");
    list.hidden = true;
    document.body.appendChild(list);

    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-controls", id);
    input.setAttribute("autocomplete", "off");

    var shown = [];      // items currently rendered
    var active = -1;     // index into shown
    var dirty = false;   // typed since focus: filter by the text; otherwise show everything
    var current = null;  // last picked value

    var MAX = 300;       // render cap; typing narrows the list

    function filtered() {
      var q = dirty ? input.value.trim().toLowerCase() : "";
      var all = opts.items();
      if (!q) return all;
      return all.filter(function (it) {
        return opts.match ? opts.match(it, q)
          : (it.label + " " + (it.group || "") + " " + it.value).toLowerCase().indexOf(q) !== -1;
      });
    }

    function render() {
      shown = filtered().slice(0, MAX);
      var html = "", lastGroup = null;
      shown.forEach(function (it, i) {
        if (it.group && it.group !== lastGroup) {
          html += '<li class="combo-group" role="presentation">' + esc(it.group) + "</li>";
          lastGroup = it.group;
        }
        // Long details go on a second line so the value itself never wraps.
        var two = it.meta && it.meta.replace(/<[^>]*>/g, "").length > 14;
        html += '<li class="combo-opt' + (it.value === current ? " selected" : "") + (two ? " two-line" : "") + '" role="option" id="' + id + "-" + i +
          '" data-i="' + i + '" aria-selected="' + (it.value === current) + '"><span>' + esc(it.label) + "</span>" +
          (it.meta ? '<span class="combo-meta">' + it.meta + "</span>" : "") + "</li>";
      });
      if (!shown.length) html = '<li class="combo-empty" role="presentation">' + (opts.free ? "No known build matches. You can still use it." : "No match") + "</li>";
      list.innerHTML = html;
      var sel = shown.findIndex(function (it) { return it.value === current; });
      setActive(dirty ? (shown.length ? 0 : -1) : sel);
    }

    function setActive(i) {
      var prev = list.querySelector(".combo-opt.active");
      if (prev) prev.classList.remove("active");
      active = i;
      if (i < 0) { input.removeAttribute("aria-activedescendant"); return; }
      var el = document.getElementById(id + "-" + i);
      if (!el) return;
      el.classList.add("active");
      input.setAttribute("aria-activedescendant", el.id);
      var top = el.offsetTop, bottom = top + el.offsetHeight;
      if (top < list.scrollTop + 28) list.scrollTop = Math.max(0, top - 28);
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }

    function place() {
      var r = input.getBoundingClientRect();
      var below = window.innerHeight - r.bottom - 12, above = r.top - 12;
      var h = Math.min(300, Math.max(below, above));
      list.style.left = r.left + "px";
      list.style.width = r.width + "px";
      list.style.maxHeight = h + "px";
      if (below >= Math.min(220, above)) { list.style.top = (r.bottom + 4) + "px"; list.style.bottom = ""; }
      else { list.style.top = ""; list.style.bottom = (window.innerHeight - r.top + 4) + "px"; }
    }

    function open() {
      render();
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      place();
      if (active >= 0) setActive(active);
    }

    function close() {
      list.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }

    function pick(i) {
      var it = shown[i];
      if (!it) return;
      current = it.value;
      input.value = opts.free ? it.value : it.label;
      dirty = false;
      close();
      opts.onPick && opts.onPick(it);
    }

    input.addEventListener("focus", function () { dirty = false; open(); input.select(); });
    input.addEventListener("click", function () { if (list.hidden) open(); });
    input.addEventListener("input", function () { dirty = true; if (list.hidden) open(); else { render(); place(); } });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (list.hidden) { open(); return; }
        var n = shown.length;
        if (!n) return;
        setActive(e.key === "ArrowDown" ? (active + 1) % n : (active <= 0 ? n - 1 : active - 1));
      } else if (e.key === "Enter") {
        if (!list.hidden && active >= 0) { e.preventDefault(); pick(active); }
        else close();
      } else if (e.key === "Escape") {
        if (!list.hidden) { e.preventDefault(); close(); revert(); }
      } else if (e.key === "Tab") {
        if (!list.hidden && dirty && active >= 0 && !opts.free) pick(active);
        close();
      }
    });
    input.addEventListener("blur", function () { close(); revert(); });

    // mousedown, not click: picking must happen before the input's blur closes the list.
    list.addEventListener("mousedown", function (e) {
      e.preventDefault();
      var li = e.target.closest(".combo-opt");
      if (li) pick(+li.dataset.i);
    });
    window.addEventListener("resize", function () { if (!list.hidden) place(); });
    document.addEventListener("scroll", function (e) {
      if (list.hidden || e.target === list || list.contains(e.target)) return;
      place();
    }, true);

    // A strict combo (hardware) shows the picked label again if the typed text matched nothing.
    function revert() {
      if (opts.free) { dirty = false; return; }
      var it = opts.items().filter(function (x) { return x.value === current; })[0];
      input.value = it ? it.label : "";
      dirty = false;
    }

    return {
      set: function (value) {
        current = value;
        var it = opts.items().filter(function (x) { return x.value === value; })[0];
        input.value = opts.free ? (value || "") : (it ? it.label : "");
      },
      value: function () { return current; },
      refresh: function () { if (!list.hidden) { render(); place(); } }
    };
  }

  root.Combo = Combo;
})(window);
