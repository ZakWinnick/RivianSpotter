/* One-time move of saved places and trips from rivspotter.com to app.rivspotter.com.
   Browser storage belongs to one origin, so the explorer asks the old origin for it once.
   Only keys that are missing here are copied; saved places from both origins are combined. */
(function () {
  "use strict";
  var OLD_ORIGIN = "https://rivspotter.com";
  var FLAG = "rivspotter-origin-import-v1";
  var SAVED = "rivian-spotter-saved";
  var KEYS = [SAVED, "rivian_favorites", "rivianFavorites", "rivspotter-trips-v1"];
  if (location.hostname !== "app.rivspotter.com") return;
  try { if (localStorage.getItem(FLAG)) return; } catch (error) { return; }

  function list(value) {
    try { var parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch (error) { return []; }
  }
  function merge(data) {
    var changed = false;
    KEYS.forEach(function (key) {
      var incoming = data[key];
      if (typeof incoming !== "string" || incoming.length > 1000000) return;
      var current = localStorage.getItem(key);
      if (current === null) {
        localStorage.setItem(key, incoming);
        changed = true;
      } else if (key === SAVED) {
        var seen = {}, combined = [];
        list(current).concat(list(incoming)).forEach(function (id) {
          if (!seen[String(id)]) { seen[String(id)] = true; combined.push(id); }
        });
        if (combined.length !== list(current).length) {
          localStorage.setItem(key, JSON.stringify(combined));
          changed = true;
        }
      }
    });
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
