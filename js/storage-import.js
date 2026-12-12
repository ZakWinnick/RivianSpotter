/* One-time move of saved places and trips from rivspotter.com to app.rivspotter.com.
   Browser storage belongs to one origin, so the explorer asks the old origin for it once.
   Only keys that are missing here are copied; saved places from both origins are combined. */
(function () {
  "use strict";
  var OLD_ORIGIN = "https://rivspotter.com";
  var FLAG = "rivspotter-origin-import-v1";
  var SAVED = "rivian-spotter-saved";
  if (location.hostname !== "app.rivspotter.com") return;
  try { if (localStorage.getItem(FLAG)) return; } catch (error) { return; }

  var LEGACY = ["rivian_favorites", "rivianFavorites"];
  var TRIPS = "rivspotter-trips-v1";

  // Saved places may be ids or { id } objects under the current or an older key. The explorer
  // reads only the current key once it exists, so every source is folded into it as numbers.
  function ids(value) {
    try {
      var parsed = JSON.parse(value);
      if (!Array.isArray(parsed)) return [];
      return parsed
        .map(function (x) { return Number(x && typeof x === "object" ? x.id : x); })
        .filter(function (x) { return isFinite(x); });
    } catch (error) { return []; }
  }
  function merge(data) {
    var changed = false;
    var current = localStorage.getItem(SAVED);
    var local = current === null
      ? LEGACY.reduce(function (all, key) { return all.concat(ids(localStorage.getItem(key))); }, [])
      : ids(current);
    var incoming = [SAVED].concat(LEGACY).reduce(function (all, key) {
      return typeof data[key] === "string" && data[key].length < 1000000 ? all.concat(ids(data[key])) : all;
    }, []);
    var seen = {}, combined = [];
    local.concat(incoming).forEach(function (id) { if (!seen[id]) { seen[id] = true; combined.push(id); } });
    if (combined.length && (current === null || combined.length !== local.length)) {
      localStorage.setItem(SAVED, JSON.stringify(combined));
      changed = true;
    }
    var trips = data[TRIPS];
    if (typeof trips === "string" && trips.length < 1000000 && localStorage.getItem(TRIPS) === null) {
      localStorage.setItem(TRIPS, trips);
      changed = true;
    }
    return changed;
  }

  function start() {
    var frame = document.createElement("iframe");
    var finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      window.removeEventListener("message", receive);
      frame.remove();
    }
    function receive(event) {
      if (event.origin !== OLD_ORIGIN || event.source !== frame.contentWindow) return;
      var message = event.data;
      if (!message || message.type !== "rivspotter-storage" || typeof message.data !== "object") return;
      var changed = false;
      try {
        changed = merge(message.data || {});
        localStorage.setItem(FLAG, new Date().toISOString());
      } catch (error) { /* Try again next visit. */ }
      finish();
      if (changed) location.reload();
    }
    window.addEventListener("message", receive);
    frame.hidden = true;
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    frame.title = "";
    frame.src = OLD_ORIGIN + "/storage-bridge.html";
    document.body.appendChild(frame);
    // If the old origin can't answer, leave the flag unset and try on the next visit.
    setTimeout(finish, 15000);
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
