(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RivAwards = api;
})(globalThis, function () {
  "use strict";
  // Milestone awards worked out from the journal. These definitions match the iPhone app's
  // awards.json, and both pass the same shared cases (tests/fixtures/award-cases.json).
  const DEFINITIONS = [
  {
    "id": "first-stop",
    "name": "First Stop",
    "detail": "Log your first visit.",
    "symbol": "flag.fill",
    "rule": {
      "kind": "places",
      "count": 1
    }
  },
  {
    "id": "places-10",
    "name": "Getting Around",
    "detail": "Visit 10 different places.",
    "symbol": "map.fill",
    "rule": {
      "kind": "places",
      "count": 10
    }
  },
  {
    "id": "places-25",
    "name": "Road Regular",
    "detail": "Visit 25 different places.",
    "symbol": "car.fill",
    "rule": {
      "kind": "places",
      "count": 25
    }
  },
  {
    "id": "places-50",
    "name": "Seasoned Explorer",
    "detail": "Visit 50 different places.",
    "symbol": "binoculars.fill",
    "rule": {
      "kind": "places",
      "count": 50
    }
  },
  {
    "id": "places-100",
    "name": "Century Club",
    "detail": "Visit 100 different places.",
    "symbol": "star.circle.fill",
    "rule": {
      "kind": "places",
      "count": 100
    }
  },
  {
    "id": "ran-first",
    "name": "First Charge",
    "detail": "Visit a Rivian Adventure Network site.",
    "symbol": "bolt.fill",
    "rule": {
      "kind": "type",
      "type": "RAN",
      "count": 1
    }
  },
  {
    "id": "ran-10",
    "name": "Network Navigator",
    "detail": "Visit 10 Rivian Adventure Network sites.",
    "symbol": "bolt.circle.fill",
    "rule": {
      "kind": "type",
      "type": "RAN",
      "count": 10
    }
  },
  {
    "id": "ran-25",
    "name": "Network Veteran",
    "detail": "Visit 25 Rivian Adventure Network sites.",
    "symbol": "bolt.shield.fill",
    "rule": {
      "kind": "type",
      "type": "RAN",
      "count": 25
    }
  },
  {
    "id": "waypoint-first",
    "name": "Waypoint Found",
    "detail": "Visit a Waypoint charger.",
    "symbol": "powerplug.fill",
    "rule": {
      "kind": "type",
      "type": "Waypoint",
      "count": 1
    }
  },
  {
    "id": "space-first",
    "name": "First Space",
    "detail": "Visit a Rivian Space.",
    "symbol": "building.2.fill",
    "rule": {
      "kind": "type",
      "type": "Space",
      "count": 1
    }
  },
  {
    "id": "space-all",
    "name": "Every Space",
    "detail": "Visit every open Rivian Space.",
    "symbol": "crown.fill",
    "rule": {
      "kind": "allOfType",
      "type": "Space"
    }
  },
  {
    "id": "demo-first",
    "name": "Test Driver",
    "detail": "Visit a Demo Center.",
    "symbol": "steeringwheel",
    "rule": {
      "kind": "type",
      "type": "Demo Center",
      "count": 1
    }
  },
  {
    "id": "service-first",
    "name": "Service Stop",
    "detail": "Visit a Service Center.",
    "symbol": "wrench.and.screwdriver.fill",
    "rule": {
      "kind": "type",
      "type": "Service Center",
      "count": 1
    }
  },
  {
    "id": "outpost-first",
    "name": "Outpost Found",
    "detail": "Visit a Rivian Outpost.",
    "symbol": "tent.fill",
    "rule": {
      "kind": "type",
      "type": "Outpost",
      "count": 1
    }
  },
  {
    "id": "outpost-all",
    "name": "Every Outpost",
    "detail": "Visit every open Rivian Outpost.",
    "symbol": "mountain.2.fill",
    "rule": {
      "kind": "allOfType",
      "type": "Outpost"
    }
  },
  {
    "id": "regions-5",
    "name": "State Hopper",
    "detail": "Visit places in 5 states or provinces.",
    "symbol": "signpost.right.fill",
    "rule": {
      "kind": "regions",
      "count": 5
    }
  },
  {
    "id": "regions-10",
    "name": "Cross Country",
    "detail": "Visit places in 10 states or provinces.",
    "symbol": "road.lanes",
    "rule": {
      "kind": "regions",
      "count": 10
    }
  },
  {
    "id": "regions-25",
    "name": "Coast to Coast",
    "detail": "Visit places in 25 states or provinces.",
    "symbol": "globe.americas.fill",
    "rule": {
      "kind": "regions",
      "count": 25
    }
  },
  {
    "id": "trip-complete",
    "name": "Trip Complete",
    "detail": "Visit every stop on a trip with at least 3 stops.",
    "symbol": "checkmark.seal.fill",
    "rule": {
      "kind": "trip",
      "minStops": 3
    }
  }
];

  const APPLE_EPOCH_MS = 978307200000;
  /** Visit dates in milliseconds: the iPhone app writes seconds since 2001, older data ISO text. */
  function visitTime(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value < 1e11 ? APPLE_EPOCH_MS + value * 1000 : value;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  /**
   * The awards earned, in definition order, each dated (ms, whole seconds) by the visit that
   * completed it. visits: [{ id?, placeId, type, region, visitedAt (ms) }]; trips: [[{ placeId,
   * visitID?, visitDate? }]]; catalog: [{ id, aliases, types, status }].
   */
  function earned({ visits = [], trips = [], catalog = [], definitions = DEFINITIONS } = {}) {
    const canonical = new Map();
    for (const place of catalog) {
      canonical.set(String(place.id), String(place.id));
      for (const alias of place.aliases || []) if (!canonical.has(String(alias))) canonical.set(String(alias), String(place.id));
    }
    const id = (raw) => canonical.get(String(raw)) || String(raw);
    const ordered = visits.filter((v) => Number.isFinite(v.visitedAt)).sort((a, b) => a.visitedAt - b.visitedAt);
    const nth = (n, list, key) => {
      if (!(n > 0)) return null;
      const seen = new Set();
      for (const v of list) { const k = key(v); if (!seen.has(k)) { seen.add(k); if (seen.size === n) return v.visitedAt; } }
      return null;
    };
    const firstVisit = new Map();
    for (const v of ordered) if (!firstVisit.has(id(v.placeId))) firstVisit.set(id(v.placeId), v.visitedAt);
    const visitDates = new Map(visits.filter((v) => v.id).map((v) => [String(v.id).toUpperCase(), v.visitedAt]));
    const out = [];
    for (const d of definitions) {
      const r = d.rule;
      let at = null;
      if (r.kind === "places") at = nth(r.count, ordered, (v) => id(v.placeId));
      else if (r.kind === "type") at = nth(r.count, ordered.filter((v) => v.type === r.type), (v) => id(v.placeId));
      else if (r.kind === "regions") at = nth(r.count, ordered, (v) => v.region);
      else if (r.kind === "allOfType") {
        const targets = catalog.filter((p) => p.status === "open" && (p.types || []).includes(r.type)).map((p) => String(p.id));
        if (targets.length && targets.every((t) => firstVisit.has(t))) at = Math.max(...targets.map((t) => firstVisit.get(t)));
      } else if (r.kind === "trip") {
        for (const stops of trips) {
          if (stops.length < (r.minStops || 1)) continue;
          const dates = stops.map((s) => {
            if (s.visitID && visitDates.has(String(s.visitID).toUpperCase())) return visitDates.get(String(s.visitID).toUpperCase());
            // A day without a time counts at noon UTC, so it shows as that day across the Americas and Europe.
            if (typeof s.visitDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.visitDate)) return Date.parse(s.visitDate + "T12:00:00Z");
            return null;
          });
          if (dates.every((t) => Number.isFinite(t))) { const done = Math.max(...dates); if (at === null || done < at) at = done; }
        }
      }
      if (at !== null && Number.isFinite(at)) out.push({ id: d.id, earnedAt: Math.floor(at / 1000) * 1000 });
    }
    return out;
  }

  return { DEFINITIONS, earned, visitTime };
});
