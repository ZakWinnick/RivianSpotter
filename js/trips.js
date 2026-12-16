(function (root, factory) {
  const model = typeof module === "object" && module.exports
    ? require("./location-model.js") : root.LocationModel;
  const api = factory(model);
  if (typeof module === "object" && module.exports) module.exports = api;
  else api.mount(root.SpotterSnapshot, root.SpotterUI);
})(globalThis, function (model) {
  "use strict";

  const STORAGE_KEY = "rivspotter-trips-v1";
  const NAME_LIMIT = 100;
  const NOTE_LIMIT = 2000;
  const escape = model.escapeHtml;

  function readTrips(storage) {
    const saved = storage.getItem(STORAGE_KEY);
    if (saved === null) return { activeId: null, trips: [] };
    const data = JSON.parse(saved);
    if (!Array.isArray(data?.trips) || !data.trips.every(trip =>
      typeof trip?.id === "string" && typeof trip.name === "string" &&
      Array.isArray(trip.stops) && trip.stops.every(stop =>
        typeof stop?.id === "string" && typeof stop.locationId === "string" &&
        typeof stop.slug === "string" && typeof stop.name === "string" &&
        typeof stop.note === "string"))) throw new Error("Invalid trips");
    return data;
  }

  function writeTrips(storage, data) {
    storage.setItem(STORAGE_KEY, JSON.stringify(data));
  }

  function createTrip(name, id) {
    const trimmed = String(name).trim();
    if (!trimmed || trimmed.length > NAME_LIMIT) return null;
    return { id, name: trimmed, stops: [] };
  }

  function makeStop(place, id) {
    return { id, locationId: String(place.id), slug: place.slug, name: place.name, note: "" };
  }

  function localDay(now = new Date()) {
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
      .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, "0")).join("-");
  }

  function visitDay(value) {
    if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
  }

  const displayDay = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
  const visitLabel = day => `Visited ${displayDay.format(new Date(`${day}T00:00:00Z`))}`;
  const stopCount = trip => `${trip.stops.length} ${trip.stops.length === 1 ? "stop" : "stops"}`;
  function visitCount(trip) {
    const count = trip.stops.filter(stop => visitDay(stop.visitDate)).length;
    return `${count} ${count === 1 ? "visit" : "visits"} logged`;
  }

  function updateStops(trip, id, action, value) {
    const index = trip.stops.findIndex(stop => stop.id === id);
    if (index === -1) return false;
    const destination = index + (action === "up" ? -1 : 1);
    if (action === "remove") trip.stops.splice(index, 1);
    else if (action === "note") trip.stops[index].note = value.trim().slice(0, NOTE_LIMIT);
    else if (action === "visit") {
      const day = visitDay(value);
      if (!day || day > localDay()) return false;
      trip.stops[index].visitDate = day;
    } else if (action === "unvisit") {
      // A stop the iPhone app linked to a visit drops the link too, so the next sync can't bring the date back.
      delete trip.stops[index].visitDate;
      delete trip.stops[index].visitID;
    }
    else if (["up", "down"].includes(action) && destination >= 0 && destination < trip.stops.length) {
      [trip.stops[index], trip.stops[destination]] = [trip.stops[destination], trip.stops[index]];
    } else return false;
    return true;
  }

  /** IDs of trips that differ between two versions of the saved data (changed, added or removed). */
  function changedTrips(before, after) {
    const old = new Map(before.trips.map(trip => [trip.id, JSON.stringify(trip)]));
    const ids = new Set();
    for (const trip of after.trips) { if (old.get(trip.id) !== JSON.stringify(trip)) ids.add(trip.id); old.delete(trip.id); }
    for (const id of old.keys()) ids.add(id);
    return [...ids];
  }

  function indexCatalog(places) {
    const ids = new Map(), slugs = new Map();
    for (const place of places) {
      for (const id of [place.id, ...(place.legacyIds || [])]) ids.set(String(id), place);
      for (const slug of [place.slug, ...(place.legacySlugs || [])]) slugs.set(slug, place);
    }
    return { ids, slugs };
  }

  function findPlace(catalog, stop) {
    return catalog.ids.get(stop.locationId) || catalog.slugs.get(stop.slug);
  }

  function searchPlaces(places, input) {
    const terms = input.toLowerCase().split(/[\s,]+/).filter(Boolean);
    if (!terms.length) return [];
    return places.filter(place => {
      const searchable = [place.name, place.city, place.state, place.address, place.displayAddress,
        ...model.locationTypes(place)].join(" ").toLowerCase();
      return terms.every(term => searchable.includes(term));
    }).slice(0, 10);
  }

  function stopUrl(place, stop) {
    if (place) return model.locationUrl(place);
    return /^[a-z0-9-]+$/.test(stop.slug) ? `/locations/${stop.slug}/` : "";
  }

  function recapText(trip, catalog, origin, includeNotes = false) {
    return [trip.name, `RivSpotter trip · ${stopCount(trip)} · ${visitCount(trip)}`, "",
      ...trip.stops.flatMap((stop, index) => {
        const place = findPlace(catalog, stop);
        const lines = [`${index + 1}. ${place?.name || stop.name}`];
        const href = stopUrl(place, stop);
        if (href) lines.push(new URL(href, origin).href);
        const day = visitDay(stop.visitDate);
        if (day) lines.push(visitLabel(day));
        if (includeNotes && stop.note) lines.push(`Visit note: ${stop.note}`);
        return [...lines, ""];
      }),
    ].join("\n").trim();
  }

  function mount(snapshot, ui) {
    const root = document.querySelector(".trips-page");
    const form = root.querySelector("#trip-create");
    const library = root.querySelector("#trip-library");
    const editor = root.querySelector("#trip-editor");
    const status = root.querySelector("#trip-status");
    let data = { activeId: null, trips: [] }, renderedTripId;
    let places = [], catalog = indexCatalog(places), catalogState = "loading", snapshotId, deferredRender = false;
    const drafts = new Map(), visitDrafts = new Map();
    const announce = message => { status.textContent = message; };
    const activeTrip = () => data.trips.find(trip => trip.id === data.activeId);

    function change(action, callback) {
      try {
        const next = readTrips(localStorage);
        if (next.trips.some(trip => trip.id === data.activeId)) next.activeId = data.activeId;
        const before = JSON.parse(JSON.stringify(next));
        if (!action(next)) {
          data = next;
          render();
          announce("That trip or stop changed in another tab.");
          return;
        }
        writeTrips(localStorage, next);
        data = next;
        render();
        // Lets the optional account sync these trips with the iPhone app, naming the trips changed.
        window.dispatchEvent(new CustomEvent("rivspotter:trips-edited", { detail: { ids: changedTrips(before, next) } }));
        callback?.();
      } catch {
        announce("Couldn’t save your changes. Check that browser storage is available and try again.");
      }
    }

    function render() {
      deferredRender = false;
      const trip = activeTrip();
      library.innerHTML = data.trips.map(item =>
        `<li><button type="button" data-trip="${escape(item.id)}"${item.id === trip?.id ? ' aria-current="true"' : ""}>
          <span>${escape(item.name)}</span><small>${stopCount(item)}</small>
        </button></li>`).join("");
      if (!trip) {
        renderedTripId = null;
        editor.innerHTML = '<section class="trips-card trip-empty"><h2>Plan a Trip</h2><p>Create a trip to start adding stops.</p></section>';
        return;
      }

      const sameTrip = trip.id === renderedTripId;
      const query = sameTrip ? editor.querySelector("#trip-search")?.value || "" : "";
      const recapOpen = sameTrip && editor.querySelector("#trip-recap")?.open;
      const includeNotes = sameTrip && editor.querySelector("#trip-share-notes")?.checked;
      renderedTripId = trip.id;
      const openDetails = new Set([...editor.querySelectorAll(".trip-stop details[open] > summary")].map(item => item.id));

      editor.innerHTML = `<section class="trips-card" aria-labelledby="trip-title">
        <div class="trip-heading"><h2 id="trip-title" tabindex="-1">${escape(trip.name)}</h2>
          <span class="trip-counts"><span class="tag">${stopCount(trip)}</span><span class="tag">${visitCount(trip)}</span></span>
        </div>
        <div class="form-field trip-search">
          <label for="trip-search">Add a Stop</label>
          <input id="trip-search" type="search" placeholder="Search by location, city, or state" autocomplete="off">
        </div>
        <div id="trip-results"></div>
        <h3>Stops</h3>
        ${trip.stops.length ? `<ol class="trip-stops">${trip.stops.map((stop, index) => stopRow(trip, stop, index, openDetails)).join("")}</ol>` : "<p class=\"trip-quiet\">No stops yet.</p>"}
      </section>
      ${trip.stops.length ? `<details class="trips-card trip-recap" id="trip-recap"${recapOpen ? " open" : ""}>
        <summary>Trip Recap</summary>
        <label class="trip-include-notes"><input id="trip-share-notes" type="checkbox"${includeNotes ? " checked" : ""}> Include visit notes in shared recap</label>
        <label class="sr-only" for="trip-recap-text">Recap Text</label>
        <textarea id="trip-recap-text" rows="7" readonly></textarea>
        <div class="trip-actions"><button class="button primary" type="button" data-copy>Copy Recap</button>
        ${typeof navigator.share === "function" ? '<button class="button" type="button" data-share>Share Recap</button>' : ""}</div>
      </details>` : ""}
      <div class="trip-delete"><button class="button danger" type="button" data-delete-trip>Delete Trip</button></div>`;
      editor.querySelector("#trip-search").value = query;
      renderResults();
      renderRecap();
    }

    function stopRow(trip, stop, index, openDetails) {
      const place = findPlace(catalog, stop), name = place?.name || stop.name;
      const note = drafts.get(stop.id) ?? stop.note;
      const href = stopUrl(place, stop);
      const day = visitDay(stop.visitDate);
      const today = localDay();
      const noteSummaryId = `note-summary-${stop.id}`;
      const visitSummaryId = `visit-summary-${stop.id}`;
      return `<li class="trip-stop" data-stop="${escape(stop.id)}">
        <div class="trip-stop-title">
          ${href ? `<a href="${escape(href)}">${escape(name)}</a>` : `<strong>${escape(name)}</strong>`}
          ${place ? `<small>${escape(ui.locationTypeLabel(place))}</small>` : ""}
          <small class="trip-visit-state">${day ? `<time datetime="${day}">${visitLabel(day)}</time>` : "Unvisited"}</small>
        </div>
        <div class="trip-actions trip-stop-actions">
          <button type="button" class="button" data-action="up" aria-label="Move ${escape(name)} up"${index === 0 ? " disabled" : ""}>↑ <span>Up</span></button>
          <button type="button" class="button" data-action="down" aria-label="Move ${escape(name)} down"${index === trip.stops.length - 1 ? " disabled" : ""}>↓ <span>Down</span></button>
          <button type="button" class="button" data-action="remove" aria-label="Remove ${escape(name)}">Remove</button>
        </div>
        <details class="trip-visit"${openDetails.has(visitSummaryId) ? " open" : ""}>
          <summary id="${escape(visitSummaryId)}">${day ? "Edit Visit Date" : "Log Visit"}</summary>
          <form data-visit-form>
            <label for="visit-${escape(stop.id)}">Visit date<span class="sr-only"> for ${escape(name)}</span></label>
            <input type="date" id="visit-${escape(stop.id)}" name="visitDate" max="${today}" value="${escape(visitDrafts.get(stop.id) ?? day ?? today)}" required>
            <div class="trip-actions">
              <button type="submit" class="button">${day ? "Save Visit Date" : "Save Visit"}</button>
              ${day ? '<button type="submit" class="button" value="unvisit" formnovalidate>Mark Unvisited</button>' : ""}
            </div>
          </form>
        </details>
        <details class="trip-note"${openDetails.has(noteSummaryId) ? " open" : ""}>
          <summary id="${escape(noteSummaryId)}">${stop.note ? "Edit Visit Note" : "Add Visit Note"}</summary>
          <form data-note-form>
            <label class="sr-only" for="note-${escape(stop.id)}">Visit Note for ${escape(name)}</label>
            <textarea id="note-${escape(stop.id)}" name="note" maxlength="${NOTE_LIMIT}" rows="3">${escape(note)}</textarea>
            <button type="submit" class="button">Save Note</button>
          </form>
        </details>
      </li>`;
    }

    function renderResults() {
      const input = editor.querySelector("#trip-search");
      if (!input) return;
      const result = editor.querySelector("#trip-results");
      input.disabled = catalogState !== "ready";
      if (catalogState === "loading") result.innerHTML = '<p class="trip-quiet">Loading locations…</p>';
      else if (catalogState === "unavailable") result.innerHTML = '<p class="trip-quiet">The location catalog couldn’t load. Reconnect to add stops.</p><button type="button" class="button" data-retry>Try Again</button>';
      else if (!input.value.trim()) result.replaceChildren();
      else {
        const matches = searchPlaces(places, input.value);
        result.innerHTML = matches.length ? `<ul class="trip-results">${matches.map(place =>
          `<li><button type="button" data-add="${escape(place.id)}" aria-label="Add ${escape(place.name)} (${escape(ui.locationTypeLabel(place))})">
            <span><strong>${escape(place.name)}</strong><small>${escape(ui.locationTypeLabel(place))} · ${escape(place.state)}</small></span>
            <span aria-hidden="true">+</span></button></li>`).join("")}</ul>` : '<p class="trip-quiet">No locations match your search.</p>';
      }
    }

    function renderRecap() {
      const output = editor.querySelector("#trip-recap-text");
      if (output) output.value = recapText(activeTrip(), catalog, location.origin, editor.querySelector("#trip-share-notes").checked);
    }

    function refreshCatalog(view) {
      if (!view || view.snapshotId === snapshotId) return;
      snapshotId = view.snapshotId;
      const all = model.combineLocations(view.locations, view.charging, view.roamer);
      catalog = indexCatalog(all);
      places = all.filter(place => place.listed !== false)
        .sort((a, b) => a.name.localeCompare(b.name));
      catalogState = "ready";
      if (!editor.contains(document.activeElement)) render();
      else {
        deferredRender = true;
        renderResults();
        renderRecap();
      }
    }

    function loadCatalog() {
      catalogState = "loading";
      renderResults();
      snapshot.refresh().then(refreshCatalog).catch(() => {
        if (catalogState !== "ready") catalogState = "unavailable";
        renderResults();
      });
    }

    try { data = readTrips(localStorage); }
    catch { announce("Saved trips couldn’t be loaded from this browser."); }
    render();
    form.addEventListener("submit", event => {
      event.preventDefault();
      const trip = createTrip(form.elements.name.value, crypto.randomUUID());
      if (!trip) {
        announce("Enter a trip name.");
        form.elements.name.focus();
        return;
      }
      change(next => {
        next.trips.unshift(trip);
        next.activeId = trip.id;
        return true;
      }, () => {
        form.reset();
        editor.querySelector("#trip-title").focus();
        announce("Trip created.");
      });
    });
    library.addEventListener("click", event => {
      const button = event.target.closest("[data-trip]");
      if (!button) return;
      change(next => {
        if (!next.trips.some(trip => trip.id === button.dataset.trip)) return false;
        next.activeId = button.dataset.trip;
        return true;
      }, () => {
        editor.querySelector("#trip-title").focus();
        announce("Trip opened.");
      });
    });
    editor.addEventListener("input", event => {
      if (event.target.id === "trip-search") renderResults();
      if (event.target.name === "note") drafts.set(event.target.closest("[data-stop]").dataset.stop, event.target.value);
      if (event.target.name === "visitDate") visitDrafts.set(event.target.closest("[data-stop]").dataset.stop, event.target.value);
    });
    editor.addEventListener("change", event => {
      if (event.target.id === "trip-share-notes") renderRecap();
    });
    editor.addEventListener("submit", event => {
      const form = event.target;
      if (!form.matches("[data-note-form], [data-visit-form]")) return;
      event.preventDefault();
      const tripId = activeTrip().id;
      const id = form.closest("[data-stop]").dataset.stop;
      if (form.hasAttribute("data-visit-form")) {
        const unvisit = event.submitter?.value === "unvisit";
        const field = form.elements.visitDate;
        const day = visitDay(field.value);
        if (!unvisit && (!day || day > localDay())) {
          announce("Enter a visit date of today or earlier.");
          field.focus();
          return;
        }
        change(next => {
          const trip = next.trips.find(item => item.id === tripId);
          return trip ? updateStops(trip, id, unvisit ? "unvisit" : "visit", day) : false;
        }, () => {
          visitDrafts.delete(id);
          const input = document.getElementById(`visit-${id}`);
          const details = input.closest("details");
          input.value = unvisit ? localDay() : day;
          details.open = false;
          details.querySelector("summary").focus();
          announce(unvisit ? "Marked unvisited." : "Visit saved.");
        });
        return;
      }
      const note = form.elements.note.value;
      change(next => {
        const trip = next.trips.find(item => item.id === tripId);
        return trip ? updateStops(trip, id, "note", note) : false;
      }, () => {
        drafts.delete(id);
        const field = document.getElementById(`note-${id}`);
        if (field) {
          field.value = note.trim();
          field.closest("details").querySelector("summary").focus();
        }
        announce("Note saved.");
      });
    });
    editor.addEventListener("click", async event => {
      const button = event.target.closest("button");
      const trip = activeTrip();
      if (!button || !trip) return;
      if (button.hasAttribute("data-retry")) return loadCatalog();
      if (button.hasAttribute("data-delete-trip")) {
        const synced = window.RivAccount?.state().syncOn;
        if (!window.confirm(`Delete “${trip.name}”? ${synced ? "It’s removed from your account and the iPhone app too. " : ""}This can’t be undone.`)) return;
        const name = trip.name;
        change(next => {
          const before = next.trips.length;
          next.trips = next.trips.filter(item => item.id !== trip.id);
          if (next.trips.length === before) return false;
          next.activeId = next.trips[0]?.id ?? null;
          data.activeId = next.activeId;
          return true;
        }, () => {
          announce(`Deleted ${name}.`);
          (library.querySelector('[aria-current="true"]') || form.querySelector("input"))?.focus();
        });
        return;
      }
      if (button.hasAttribute("data-copy") || button.hasAttribute("data-share")) {
        const output = editor.querySelector("#trip-recap-text");
        try {
          if (button.hasAttribute("data-share")) await navigator.share({ text: output.value });
          else {
            await navigator.clipboard.writeText(output.value);
            announce("Recap copied.");
          }
        } catch (error) {
          if (error?.name === "AbortError") return;
          output.focus();
          output.select();
          announce("Select and copy the recap text to share it.");
        }
        return;
      }
      if (button.dataset.add) {
        const place = catalog.ids.get(button.dataset.add);
        if (!place) return;
        change(next => {
          const target = next.trips.find(item => item.id === trip.id);
          if (!target) return false;
          target.stops.push(makeStop(place, crypto.randomUUID()));
          return true;
        }, () => {
          const search = editor.querySelector("#trip-search");
          if (search) { search.value = ""; renderResults(); search.focus(); }
          announce(`Added ${place.name}.`);
        });
      } else if (button.dataset.action) {
        const id = button.closest("[data-stop]").dataset.stop;
        const action = button.dataset.action;
        change(next => {
          const target = next.trips.find(item => item.id === trip.id);
          return target ? updateStops(target, id, action) : false;
        }, () => {
          if (action === "remove") {
            drafts.delete(id);
            visitDrafts.delete(id);
          }
          const row = [...editor.querySelectorAll("[data-stop]")].find(element => element.dataset.stop === id);
          (row?.querySelector(`[data-action="${action}"]:not(:disabled)`) ||
            row?.querySelector("[data-action]:not(:disabled)") || editor.querySelector("#trip-title"))?.focus();
          announce(action === "remove" ? "Stop removed." : "Stop moved.");
        });
      }
    });
    editor.addEventListener("focusout", () => setTimeout(() => {
      if (deferredRender && !editor.contains(document.activeElement)) render();
    }, 0));
    const reloadFromStorage = () => {
      try {
        const next = readTrips(localStorage);
        // Keep the trip currently being edited active in this tab.
        data = { ...next, activeId: next.trips.some(trip => trip.id === data.activeId) ? data.activeId : next.activeId };
        if (!editor.contains(document.activeElement)) render();
        else deferredRender = true;
      } catch { announce("Saved trips couldn’t be loaded from this browser."); }
    };
    window.addEventListener("storage", event => { if (event.key === STORAGE_KEY) reloadFromStorage(); });
    // The account brought trips from the iPhone app or another browser.
    window.addEventListener("rivspotter:trips-synced", reloadFromStorage);
    document.addEventListener("spotter:snapshot", event => refreshCatalog(event.detail));
    loadCatalog();
  }

  return { STORAGE_KEY, readTrips, writeTrips, createTrip, makeStop, updateStops, changedTrips, indexCatalog, findPlace, searchPlaces, recapText, mount };
});
