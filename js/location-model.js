/* Shared by the browser, page generator and behavioral tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.LocationModel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  function safeUrl(value, domain) {
    try {
      const u = new URL(value);
      return u.protocol === "https:" &&
        (!domain || u.hostname === domain || u.hostname.endsWith("." + domain))
        ? u.href
        : null;
    } catch {
      return null;
    }
  }
  function coordinates(p) {
    return (
      p &&
      Number.isFinite(p.lat) &&
      Number.isFinite(p.lng) &&
      Math.abs(p.lat) <= 90 &&
      Math.abs(p.lng) <= 180
    );
  }
  function isCharging(p) { return p?.sourceKind === "charging-map"; }
  function isMapped(p) { return coordinates(p) && (["exact", "map-pin"].includes(p.coordinatePrecision) || (p.status === "planned" && ["city", "permit-address"].includes(p.coordinatePrecision))); }
  // The status line for a planned site with a permit or tracker report.
  function permitLabel(p) {
    const permit = p.permit;
    if (!permit) return "Coming Soon";
    if (permit.stage === "reported-open") return "Reported open · Not on Rivian’s map";
    if (permit.stalled) return `${permit.stageLabel} · No update since ${new Intl.DateTimeFormat("en-US", {month: "short", year: "numeric", timeZone: "UTC"}).format(new Date(permit.reportedOn + "T12:00:00Z"))}`;
    return permit.stage === "reported" ? "Coming Soon" : `Coming Soon · ${permit.stageLabel}`;
  }
  // Nearby places for a location page. Tracker reports are kept apart from Rivian's own
  // places so they never crowd them out; reports with no recent update are grouped last.
  function nearbyGroups(p, list, {limit = 4, reportMiles = 150} = {}) {
    const report = x => x.planningSource === "permit-filing";
    const distance = x => isMapped(p) && isMapped(x) ? distanceMiles(p, x) : Infinity;
    const sorted = list.filter(x => x.id !== p.id && x.state === p.state && x.country === p.country)
      .map(x => [x, distance(x)])
      .sort(([a, da], [b, db]) => da === db ? String(a.id).localeCompare(String(b.id), "en") : da - db);
    const reports = sorted.filter(([x, d]) => report(x) && d <= reportMiles).map(([x]) => x);
    return {
      places: sorted.filter(([x]) => !report(x)).slice(0, limit).map(([x]) => x),
      reports: reports.filter(x => !x.permit?.stalled),
      olderReports: reports.filter(x => x.permit?.stalled),
    };
  }
  // A short line that tells reports in the same city apart.
  function reportDetail(p) {
    const permit = p.permit || {};
    return [permit.siteName || permit.address, permitLabel(p)].filter(Boolean).join(" · ");
  }
  function addressLine(p) { return p.displayAddress || p.address || p.permit?.address || "Street address not listed"; }
  // Who published the record: Rivian, or (for a site Rivian hasn't announced) the tracker.
  function sourceLine(p) {
    if (p.planningSource === "permit-filing" && p.permit) return `Reported by ${p.permit.sourceName} · ${formatDate(p.permit.reportedOn)}`;
    // A station opened before Rivian's map lists it isn't Rivian's record yet.
    const label = p.reportedOpen ? "Updated" : "Updated from Rivian";
    if (Number.isFinite(Date.parse(p.lastVerifiedAt))) return `${label} · ${formatCheckTime(p.lastVerifiedAt)}`;
    return p.lastVerified ? `${label} · ${formatDate(p.lastVerified)}` : "";
  }
  function chargingSummary(p) {
    if(p.chargingNetworks) return p.chargingNetworks.map(c=>`${c.chargerCount ?? "—"} ${c.type === "RAN" ? "fast" : "Level 2"} ${c.chargerCount===1?"charger":"chargers"}`).join(" · ");
    if(p.status === "planned") return permitLabel(p);
    return [p.chargerCount != null ? `${p.chargerCount} ${p.chargerCount === 1 ? "charger" : "chargers"}` : null,
      p.maxKw > 0 ? `Up to ${p.maxKw} kW` : null].filter(Boolean).join(" · ") || (p.type === "RAN" ? "DC Fast Charging" : "Level 2 Charging");
  }
  // A Service + Demo Center is browsed under both kinds; Demo Center stays first for its icon and color.
  function locationTypes(p) {
    if (p.chargingNetworks) return [...new Set(p.chargingNetworks.map(c=>c.type))];
    return p.type === 'Demo Center' && p.capabilities?.includes('service') ? ['Demo Center', 'Service Center'] : [p.type];
  }
  function groupChargingSites(chargers) {
    const key=p=>[p.country,p.state,(p.city||'').trim().toLowerCase(),(p.displayAddress||p.address||'').split(',')[0].toLowerCase().replace(/[^a-z0-9]/g,'')].join('|');
    const eligible=p=>p.listed!==false && p.status!=='planned' && p.address && isMapped(p);
    const buckets=new Map(), consumed=new Set(), groups=new Map();
    for(const p of chargers.filter(eligible)){const k=key(p);if(!buckets.has(k))buckets.set(k,[]);buckets.get(k).push(p);}
    for(const members of buckets.values()){
      const ran=members.filter(p=>p.type==='RAN'),waypoints=members.filter(p=>p.type==='Waypoint');
      // One fast-charging station and one Waypoint station at the same address.
      // Ambiguous multi-station campuses and merely adjacent addresses stay separate.
      if(ran.length!==1 || waypoints.length!==1 || distanceMiles(ran[0],waypoints[0])>0.15)continue;
      const primary=ran[0],secondary=waypoints[0];
      groups.set(primary.id,{...primary,chargingNetworks:[primary,secondary],
        legacyIds:[...new Set([...(primary.legacyIds||[]),secondary.id,...(secondary.legacyIds||[])])],
        legacySlugs:[...new Set([...(primary.legacySlugs||[]),secondary.slug,...(secondary.legacySlugs||[])])]});
      consumed.add(secondary.id);
    }
    return chargers.filter(p=>!consumed.has(p.id)).map(p=>groups.get(p.id)||p);
  }
  // Roamer often lists a new station before Rivian's map does. When Rivian still shows the site as
  // coming soon under its own placeholder ID, pair the nearest unclaimed Roamer station within half
  // a mile (or, for a city-center pin, the one station named for that city), so the page shows
  // what's reported there. Each station pairs with one site at most.
  function roamerNearbyMatches(chargers, observations = [], miles = 0.5) {
    const claimed = new Set(chargers.map(c => c.sourceId));
    const free = observations.filter(s => !claimed.has(s.sourceId) && s.networkListed !== false && coordinates(s));
    const matches = new Map(), taken = new Set();
    const pairs = [];
    for (const c of chargers) {
      if (c.status !== "planned" || c.listed === false || !isMapped(c)) continue;
      for (const s of free) {
        const d = distanceMiles(c, s);
        if (d <= miles) pairs.push([d, c, s]);
      }
    }
    for (const [, c, s] of pairs.sort((a, b) => a[0] - b[0])) {
      if (matches.has(c.sourceId) || taken.has(s.sourceId)) continue;
      matches.set(c.sourceId, {...s, matchedBy: "location"});
      taken.add(s.sourceId);
    }
    // Rivian announces most sites with only a city-center pin, which can sit a mile or more from
    // the station. Pair those by name instead: the one station named for that city, within 10 km,
    // when the city has one announcement and one such station.
    const cityKey = p => `${String(p.city || "").trim().toLowerCase()}|${String(p.state || "").trim().toUpperCase()}`;
    const planned = chargers.filter(c => c.status === "planned" && c.listed !== false && isMapped(c));
    for (const c of planned) {
      if (c.coordinatePrecision !== "city" || matches.has(c.sourceId)) continue;
      // Any other planned site in the city, such as a separate permit filing, makes it ambiguous.
      if (planned.filter(o => cityKey(o) === cityKey(c)).length !== 1) continue;
      const named = free.filter(s => {
        const m = String(s.name || "").match(/^(.+?),\s*([A-Z]{2})$/);
        return m && cityKey({city: m[1], state: m[2]}) === cityKey(c);
      });
      const s = named.length === 1 ? named[0] : null;
      if (!s || taken.has(s.sourceId) || distanceMiles(c, s) > 6.2) continue;
      matches.set(c.sourceId, {...s, matchedBy: "location"});
      taken.add(s.sourceId);
    }
    return matches;
  }
  function combineLocations(places, chargers, observations = []) {
    const byId = new Map(observations.map(p=>[p.sourceId,p]));
    const nearby = roamerNearbyMatches(chargers, observations);
    chargers = groupChargingSites(chargers.map(p=>{
      const roamer = byId.get(p.sourceId) || nearby.get(p.sourceId) || null;
      // Rivian's map publishes no hours; use the network report's access hours when it has them.
      const reportedHours = p.status !== "planned" && !p.chargingHours && /^(?:open )?24\/7$/i.test(String(roamer?.hours || "").trim()) ? "Open 24/7" : null;
      return {...p, roamer, ...(reportedHours ? {chargingHours: reportedHours} : {})};
    }));
    const active = chargers.filter(p=>p.listed!==false&&p.status!=="planned");
    return [...places.map(p=>({...p, chargingStations: active.filter(c=>c.state===p.state && isMapped(p) && distanceMiles(p,c)<=0.15)
      .map(c=>({id:c.id,slug:c.slug,name:c.name,type:c.type,chargerCount:c.chargerCount,maxKw:c.maxKw}))})),
      ...chargers.map(c=>({...c, nearbyPlaces: places.filter(p=>c.status!=="planned" && p.state===c.state && isMapped(p) && distanceMiles(c,p)<=0.15)
        .map(p=>({id:p.id,slug:p.slug,name:p.name,type:p.type}))}))];
  }
  function formatDate(value) {
    if (!value) return "Date unavailable";
    const d = new Date(String(value).slice(0, 10) + "T12:00:00Z");
    return Number.isNaN(+d)
      ? "Date unavailable"
      : new Intl.DateTimeFormat("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
          timeZone: "UTC",
        }).format(d);
  }
  // Refresh times read in Pacific Time, where the schedule runs, with the zone named.
  function formatCheckTime(value) {
    const d = new Date(value);
    if (Number.isNaN(+d)) return "Date unavailable";
    return new Intl.DateTimeFormat("en-US", {
      month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
      timeZone: "America/Los_Angeles", timeZoneName: "short",
    }).format(d);
  }
  function clock(s) {
    const m = s.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
    if (!m || +m[1] > 12 || +m[1] < 1 || +(m[2] || 0) > 59) return null;
    return (
      (+m[1] % 12) * 60 + +(m[2] || 0) + (m[3].toLowerCase() === "pm" ? 720 : 0)
    );
  }
  function schedule(text) {
    if (typeof text !== "string" || !text.trim()) return null;
    if (/^(?:open )?24\/7$/i.test(text.trim())) return Object.fromEntries(DAYS.map((_,i)=>[i,[[0,1440]]]));
    const normalized = text
      .toLowerCase()
      .replace(/[–—−]/g, "-")
      .replace(/\u00a0/g, " ")
      .replace(/\n\s*24-hour restroom access\s*/g, "")
      .replace(/sat\s*&\s*sun/g, "sat-sun")
      .replace(/\./g, "");
    const day =
      "(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)";
    const regex = new RegExp(
      "(" +
        day +
        "(?:\\s*-\\s*" +
        day +
        ")?)\\s*:\\s*(.*?)(?=" +
        day +
        "\\s*(?:-|:)|$)",
      "gis",
    );
    const result = {};
    let found = false,
      m;
    while ((m = regex.exec(normalized))) {
      const range = m[1]
        .split("-")
        .map((x) => DAYS.indexOf(x.trim().slice(0, 3)));
      if (range.some((x) => x < 0)) return null;
      let value = m[2]
          .trim()
          .replace(/[,;]+$/, "")
          .trim(),
        periods = [];
      if (value === "closed") periods = [];
      else if (/^(?:by )?appointments? only$/.test(value)) periods = null;
      else if (/^(open )?24 hours$/.test(value)) periods = [[0, 1440]];
      else {
        const parts = value.split(/\s*[,;]\s*/);
        for (const part of parts) {
          const bits = part.split(/\s*-\s*/);
          if (bits.length !== 2) return null;
          const a = clock(bits[0]),
            b = clock(bits[1]);
          if (a === null || b === null) return null;
          periods.push([a, b]);
        }
      }
      let d = range[0],
        end = range[range.length - 1];
      for (let count = 0; count < 7; count++) {
        result[d] = periods;
        if (d === end) break;
        d = (d + 1) % 7;
      }
      found = true;
    }
    return found ? result : null;
  }
  function getHoursState(p, now = new Date(), mode = "general") {
    if(mode === "general" && p.type === "Service Center") mode = "service";
    // A charging station's only schedule is its charging hours.
    if(mode === "general" && isCharging(p)) mode = "charging";
    const labels = {
      planned: "Coming soon",
      "temporarily-closed": "Temporarily closed",
      closed: "Permanently closed",
    };
    if (labels[p.status]) return { state: p.status, label: labels[p.status] };
    if (mode === "service" && labels[p.serviceStatus])
      return {
        state: p.serviceStatus,
        label: "Service " + labels[p.serviceStatus].toLowerCase(),
      };
    const unknown = { state: "unknown", label: mode === "charging" ? "Charging hours not listed" : "Hours not listed" };
    if (p.status !== "open") return unknown;
    // Round-the-clock hours do not depend on the local time zone.
    const hoursText = mode === "service" ? p.serviceHours : mode === "charging" ? p.chargingHours : p.hours;
    if (!(p.hoursExceptions || []).length && /^(?:open )?24\/7$/i.test(String(hoursText || "").trim()))
      return { state: "open", label: "Open 24/7" };
    if (!p.timezone) return unknown;
    let local;
    try {
      local = Object.fromEntries(
        new Intl.DateTimeFormat("en-US", {
          timeZone: p.timezone,
          weekday: "short",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        })
          .formatToParts(now)
          .map((v) => [v.type, v.value]),
      );
    } catch {
      return unknown;
    }
    const date = `${local.year}-${local.month}-${local.day}`,
      d = DAYS.indexOf(local.weekday.toLowerCase()),
      minutes = +local.hour * 60 + +local.minute;
    const exception = (p.hoursExceptions || []).find(
      (e) => e.date === date && (!e.mode || e.mode === mode),
    );
    if (exception?.closed) return { state: "closed", label: "Closed today" };
    const s = schedule(
      exception?.hours || (mode === "service" ? p.serviceHours : mode === "charging" ? p.chargingHours : p.hours),
    );
    if (!s) return unknown;
    const today = s[d] || [],
      previous = s[(d + 6) % 7] || [];
    const open =
      today.some(([a, b]) =>
        b > a ? minutes >= a && minutes < b : minutes >= a,
      ) || previous.some(([a, b]) => b < a && minutes < b);
    if (!open && s[d] == null) return unknown;
    return {
      state: open ? "open" : "closed",
      label: mode === "charging" ? (open ? "Within charging hours" : "Outside charging hours") : open
        ? mode === "service"
          ? "Service open now"
          : "Open now"
        : mode === "service"
          ? "Service closed now"
          : "Closed now",
    };
  }
  function distanceMiles(a, b) {
    if (!coordinates(a) || !coordinates(b)) return Infinity;
    const rad = Math.PI / 180,
      dlat = (b.lat - a.lat) * rad,
      dlng = (b.lng - a.lng) * rad;
    const h =
      Math.sin(dlat / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dlng / 2) ** 2;
    return 3958.8 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
  }
  // Site-to-site distances use the same trusted pins as the map, never the visitor's location.
  function placeDistanceLabel(a, b) {
    if (!isMapped(a) || !isMapped(b)) return null;
    const miles = distanceMiles(a, b);
    const approximate = !["exact", "map-pin"].includes(a.coordinatePrecision) ||
      !["exact", "map-pin"].includes(b.coordinatePrecision);
    return `${approximate ? "Approx. " : ""}${miles < 0.1 ? "<0.1" : miles.toFixed(1)} mi`;
  }
  function filterLocations(list, f = {}) {
    const q = (f.query || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
    return list.filter(
      (p) =>
        (p.listed !== false || f.savedOnly) &&
        q.every((w) =>
          [
            p.name,
            p.address,
            p.city,
            p.state,
            p.country,
            p.type,
            p.network,
            ...(p.chargingNetworks || []).flatMap(c=>[c.name,c.type,c.network]),
            ...(p.services || []),
          ]
            .join(" ")
            .toLowerCase()
            .includes(w),
        ) &&
        (!f.mode || f.mode === "all" || (f.mode === "charge" ? isCharging(p) : !isCharging(p))) &&
        (!f.type || locationTypes(p).includes(f.type)) &&
        (!f.state || p.state === f.state) &&
        (!f.intent || (p.capabilities || []).includes(f.intent)) &&
        (!f.savedOnly || [p.id,...(p.legacyIds||[])].some(id=>(f.savedIds||[]).includes(id))) &&
        (!f.openNow ||
          getHoursState(
            p,
            f.now || new Date(),
            ["service","charging"].includes(f.intent) ? f.intent : "general",
          ).state === "open"),
    );
  }
  function getDirectionsUrl(p) {
    if(isCharging(p) && p.status === "planned") return null;
    if (isCharging(p) && isMapped(p)) {
      const destination = p.address || `${p.lat},${p.lng}`;
      return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&travelmode=driving`;
    }
    const published = safeUrl(p.officialDirectionsUrl);
    if (published && p.coordinatePrecision === "exact" && new URL(published).hostname === "maps.app.goo.gl") return published;
    return (p.sourceKind === "directory" && p.address && p.city && p.state) ||
      (p.coordinatePrecision === "exact" && coordinates(p))
      ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(p.address + ", " + p.city + ", " + p.state)}&travelmode=driving`
      : null;
  }
  function getOfficialLink(p) {
    // A page containing shared map data is provenance, not this place's page.
    if (p.sourceKind === "service-map") return {
      url: "https://rivian.com/experience/service#map",
      label: "Rivian Service Centers",
      locationSpecific: false,
    };
    const url = safeUrl(p.rivianUrl, "rivian.com");
    if (!url) return null;
    const locationSpecific = new URL(url).pathname.startsWith("/spaces/") &&
      new URL(url).pathname !== "/spaces/locations";
    return { url, label: locationSpecific ? "Official Location" : "Rivian Location Directory", locationSpecific };
  }
  function locationUrl(p) {
    return "/locations/" + encodeURIComponent(p.slug) + "/";
  }
  function escapeHtml(s) {
    return String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  }
  return {
    isCharging,
    isMapped,
    permitLabel,
    nearbyGroups,
    roamerNearbyMatches,
    reportDetail,
    addressLine,
    sourceLine,
    chargingSummary,
    combineLocations,
    locationTypes,
    groupChargingSites,
    safeUrl,
    coordinates,
    formatDate,
    formatCheckTime,
    schedule,
    getHoursState,
    distanceMiles,
    placeDistanceLabel,
    filterLocations,
    getDirectionsUrl,
    getOfficialLink,
    locationUrl,
    escapeHtml,
  };
});
