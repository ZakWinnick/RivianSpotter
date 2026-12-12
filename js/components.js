(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.SpotterUI = api;
    api.mount();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const paths = {
    search: "M21 21l-5-5m2-6a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
    pin: "M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    arrow: "m5 12 14-7-7 14-1-6-6-1Z",
    close: "m6 6 12 12M18 6 6 18",
    chevron: "m9 5 7 7-7 7",
    save: "M6 3h12v18l-6-4-6 4V3Z",
    share: "M12 16V2m-5 5 5-5 5 5M5 12H3v10h18V12h-2",
    sun: "M12 3V1m0 22v-2M3 12H1m22 0h-2M5 5 3 3m18 18-2-2M5 19l-2 2M21 3l-2 2M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0",
    filter: "M3 6h18M3 12h18M3 18h18M8 3v6m8 0v6m-8 0v6",
    space: "M4 21V8l8-5 8 5v13M1 21h22M9 21v-7h6v7M8 9h1m6 0h1",
    drive: "m3 11 2-6h14l2 6M2 11h20v8H2v-8Zm3 8v3m14-3v3M5 14h3m8 0h3",
    service: "m14 3-3 4 2 4 4 2 4-3a7 7 0 0 1-9 9L5 23l-4-4 7-7a7 7 0 0 1 6-9Z",
    outpost: "m2 21 10-18 10 18H2Zm6 0 4-7 4 7",
    bolt: "m13 2-9 12h7l-1 8 10-12h-7l1-8Z",
    plug: "M8 2v5m8-5v5M6 7h12v4a6 6 0 0 1-12 0V7Zm6 10v5",
    check: "m4 12 5 5L20 6",
    clock: "M12 6v6l4 2M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
    map: "m2 5 6-3 8 3 6-3v17l-6 3-8-3-6 3V5Zm6-3v17m8-14v17",
    list: "M8 5h14M8 12h14M8 19h14M2 5h1m-1 7h1m-1 7h1",
    external: "M14 3h7v7m0-7L10 14M10 4H4v16h16v-6",
    phone: "M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2Z",
    calendar: "M4 6h16v15H4zM4 10h16M8 3v4m8-4v4",
  };
  function icon(name, cls = "") {
    return `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name] || paths.pin}"/></svg>`;
  }
  function escape(value) {
    return String(value ?? "").replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function typeLabel(type) {
    return type === "RAN" ? "Rivian Adventure Network" : type;
  }
  function relatedPlaces(items, heading) {
    if (!items?.length) return "";
    return `<section class="related-places"><h3>${heading}</h3>${items.map(p=>`<a class="link-row" href="/locations/${encodeURIComponent(p.slug)}/"><span><strong>${escape(p.name)}</strong><br><small>${escape(typeLabel(p.type))}${p.chargerCount != null ? ` · ${p.chargerCount} ${p.chargerCount===1?'charger':'chargers'}` : ''}</small></span>${icon('chevron')}</a>`).join('')}</section>`;
  }
  function gradePresentation(record) {
    const grade = record?.reliabilityGrade;
    if (!/^[A-F][+-]?$/.test(grade || "")) return null;
    const allowed = ["emerald", "lime", "yellow", "amber", "orange", "red", "rose"];
    const tone = allowed.includes(record.reliabilityTone) ? record.reliabilityTone : ({A:"emerald",B:"lime"}[grade] || "neutral");
    const background = {emerald:'#10b981',lime:'#84cc16',yellow:'#eab308',amber:'#f59e0b',orange:'#f97316',red:'#ef4444',rose:'#f43f5e',neutral:'#a3a3a3'}[tone];
    const foreground = {emerald:'#042f2e',lime:'#1a2e05'}[tone] || '#171717';
    return { grade, tone, background, foreground };
  }
  function gradeBadge(record, compact = false) {
    const presentation = gradePresentation(record);
    if (!presentation) return "";
    const {grade, tone} = presentation;
    return `<span class="reliability-badge reliability-${tone}${compact ? " reliability-compact" : ""}" role="img" aria-label="Reliability ${escape(grade)}"><span aria-hidden="true">${escape(grade)}</span></span>`;
  }
  function locationReliability(p) {
    if(p.status === "planned") return null;
    const grade = p.reliabilityGrade;
    return gradePresentation(/^[A-F][+-]?$/.test(grade || "") ? {reliabilityGrade:grade, reliabilityTone:p.roamer?.reliabilityGrade === grade ? p.roamer.reliabilityTone : null} : p.roamer);
  }
  function locationGrade(p, compact = false) {
    const value = locationReliability(p);
    return value ? gradeBadge({reliabilityGrade:value.grade, reliabilityTone:value.tone}, compact) : "";
  }
  function hasReportedIssue(status) {
    return /^(?:inoperable|offline|out of service|maintenance|under maintenance|unavailable|downtime|outage|temporarily closed)$/i.test(status || "");
  }
  function locationTypeLabel(p) {
    if (p.type === 'Demo Center' && p.capabilities?.includes('service')) return 'Service + Demo Center';
    return p.chargingNetworks ? p.chargingNetworks.map(c=>typeLabel(c.type)).join(' + ') : typeLabel(p.type);
  }
  function parseRate(value) {
    if(!value)return {summary:null,periods:[],note:null};
    const [headline,...rest]=String(value).split(/Time-of-Use Rates/i),schedule=rest.join(' ').trim();
    const summary=headline.trim().replace(/\s*\/kWh$/i,'');
    const periods=[],pattern=/([A-Za-z]{3}(?:\s*[-–]\s*[A-Za-z]{3})?)\s+(\d{1,2}:\d{2}\s*[ap]m)\s*[-–]\s*(\d{1,2}:\d{2}\s*[ap]m)\s*\$(\d+(?:\.\d+)?)/gi;
    for(const match of schedule.matchAll(pattern))periods.push({days:match[1],start:match[2],end:match[3],rate:'$'+match[4]});
    // If the published format changes, keep the entire schedule readable as text.
    if(schedule.replace(pattern,'').trim())return {summary,periods:[],note:schedule};
    return {summary,periods,note:null};
  }
  function roamerDetails(r, {showUnavailable = false} = {}) {
    if(!r && !showUnavailable) return "";
    if(r && !/^https:\/\/(?:evroamer|rivianroamer)\.com\/charging\/sites\/US-RIV-L\d+$/.test(r.sourceUrl||"")) return "";
    r ||= {};
    const date = value=>new Date(value).toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"});
    const observed = r.observedAt ? date(r.observedAt) : null, detailsDate=r.detailsObservedAt?date(r.detailsObservedAt):null;
    const detailPricesCurrent = !r.observedAt || Date.parse(r.detailsObservedAt)>=Date.parse(r.observedAt);
    const useDetailIssue = r.detailReportedStatus && (detailPricesCurrent || !r.reportedStatus);
    const reportedStatus = useDetailIssue ? r.detailReportedStatus : r.reportedStatus;
    const issue = hasReportedIssue(reportedStatus), averageKw=r.averagePeakKw || r.averageKw;
    const price = (detail,network)=>detailPricesCurrent ? detail || network : network || detail;
    const priceRows = (detailPricesCurrent || !(r.rates?.Rivian || r.rates?.['Other EVs'])) && r.detailRates?.Energy && !r.detailRates?.Rivian && !r.detailRates?.Other ? [['Energy',r.detailRates.Energy]] : [['Rivian', price(r.detailRates?.Rivian,r.rates?.Rivian)], ['Other EVs', price(r.detailRates?.Other,r.rates?.['Other EVs'])]];
    const parsedPrices=priceRows.map(([label,value])=>({label,...parseRate(value)}));
    const rates = parsedPrices.map(p=>`<div><dt>${escape(p.label)}</dt><dd>${p.summary ? escape(p.summary)+'<small>/kWh</small>' : 'Not available'}</dd></div>`).join("");
    const schedules=parsedPrices.filter(p=>p.periods.length||p.note);
    const scheduleHtml=schedules.length?`<details class="rate-schedule"><summary>Time-of-Use Rates</summary><p class="charging-note">Times are local to the charging site.</p>${schedules.map(p=>`<h5>${escape(p.label)}</h5>${p.note?`<p>${escape(p.note)}</p>`:`<table><thead><tr><th scope="col">When</th><th scope="col">Per kWh</th></tr></thead><tbody>${p.periods.map(t=>`<tr><td><span>${escape(t.days)}</span><br>${escape(t.start)} – ${escape(t.end)}</td><td>${escape(t.rate)}</td></tr>`).join('')}</tbody></table>`}`).join('')}</details>`:'';
    const ports = (r.chargers||[]).map(p=>`<tr><td>${escape(p.name)}</td><td>${escape(p.connector)}</td><td>${p.powerKw?escape(p.powerKw)+" kW":"—"}</td><td>${(p.features||[]).map(f=>`<span title="${escape(f.description)}">${escape(f.label)}</span>`).join(" · ") || 'None listed'}</td></tr>`).join("");
    return `<section class="roamer-details"><h3>Charging Details</h3>${observed?`<p class="charging-note">Charging snapshot · ${observed}</p>`:""}${issue?`<p class="notice warning"><strong>Reported Charger Issue</strong><br>Reported as “${escape(reportedStatus)}” on ${useDetailIssue?detailsDate:observed}. This is a daily snapshot.</p>`:""}<h4>Connectors</h4><div class="charging-tags"><span class="tag">${escape(r.connectorSummary || 'Not available')}</span></div><h4>Pricing per kWh</h4><dl class="charging-prices">${rates}</dl>${scheduleHtml}<p class="charging-note">Prices may vary by time or vehicle. Confirm the rate before charging.</p><p class="power-observation"><strong>Average Peak Power:</strong> ${averageKw?escape(averageKw)+' kW':'Not available'}</p>${averageKw?'<p class="charging-note">Reported charging performance. Rated maximum power is listed separately above.</p>':''}<p><strong>Charging Hours:</strong> ${escape(r.hours || 'Not available')}</p><p><strong>Idle Fee:</strong> ${escape(r.detailRates?.Idle || 'Not available')}</p><h4>Site Features</h4>${r.amenities?.length?`<div class="charging-tags">${r.amenities.map(a=>`<span class="tag">${escape(a)}</span>`).join("")}</div>`:`<p class="charging-note">${detailsDate?'None listed':'Not available'}</p>`}<details class="charger-table"><summary>Individual Chargers${ports?' ('+r.chargers.length+')':''}</summary>${ports?`<div class="table-scroll"><table><thead><tr><th>Port</th><th>Connector</th><th>Rated Power</th><th>Features</th></tr></thead><tbody>${ports}</tbody></table></div>`:'<p class="charging-note">Individual charger details are not available yet.</p>'}</details>${detailsDate?`<p class="charging-note">Hours, amenities, idle fees, and individual charger details captured ${detailsDate}.</p>`:""}</section>`;
  }
  function permitDate(value) {
    return new Intl.DateTimeFormat("en-US", {month: "long", day: "numeric", year: "numeric", timeZone: "UTC"}).format(new Date(value + "T12:00:00Z"));
  }
  // Coming-soon sites: Rivian's announcement, a site reported by RAN Tracker, or both.
  function plannedDetails(p) {
    const M = typeof LocationModel !== "undefined" ? LocationModel : require("./location-model.js");
    const gone = p.listed === false, permit = p.permit;
    const fromTracker = p.planningSource === "permit-filing";
    const heading = gone ? "No Longer Listed as Coming Soon" : M.permitLabel(p);
    const place = `${escape(p.city)}, ${escape(p.state)}`;
    const intro = fromTracker
      ? (permit.stage === "reported-open"
        ? `${escape(permit.sourceName)} reported a Rivian Adventure Network site open in ${place}, but Rivian’s charging map doesn’t list it.`
        : `Rivian hasn’t announced ${place}. ${escape(permit.sourceName)} reported a Rivian Adventure Network site here${permit.stage === "reported" ? "" : " from permit filings and site visits"}.`)
      : permit?.stage === "reported-open"
        ? `Rivian still lists ${place} as a future Rivian Adventure Network location. ${escape(permit.sourceName)} reported the site open, and Rivian’s charging map doesn’t list it.`
        : `Rivian ${gone ? "previously listed" : "lists"} ${place} as a future Rivian Adventure Network location.${p.roamer?.matchedBy === "location" && !gone ? "" : " An opening date and station details have not been published."}`;
    const funding = permit?.stage === "funding-awarded" ? `<p class="charging-note">This site was awarded federal NEVI (National Electric Vehicle Infrastructure) charging funds, an early step before permits and construction.</p>` : "";
    const stalled = permit?.stalled ? `<p class="notice warning">No update since ${escape(permitDate(permit.reportedOn))}. Plans for this site may have changed or stopped.</p>` : "";
    const facts = permit ? [["Status", permit.stageLabel], permit.siteName ? ["Site", permit.siteName] : null, ["Address", permit.address + (permit.addressNote ? ` (${permit.addressNote})` : "")],
      permit.firstReported && permit.firstReported !== permit.reportedOn ? ["First reported", permitDate(permit.firstReported)] : null, ["Last update", permitDate(permit.reportedOn)],
      ...M.openingFacts(permit)].filter(Boolean) : [];
    const detailSource = permit?.opening?.sourceUrl
      ? `Station details are from <a href="${escape(permit.opening.sourceUrl)}" target="_blank" rel="noopener">the site page</a>. `
      : (permit?.opening ? "Charger count, trailer-friendly stalls, prices, and nearby amenities are from that report. " : "");
    const workingNote = permit?.opening?.working ? "The working count is that page’s snapshot, not live availability. " : "";
    const reportNote = permit?.stage === "reported-open"
      ? `${detailSource}${workingNote}Rivian’s charging map doesn’t list this station yet, so treat the report as unverified. The map pin is at the address above.`
      : "The map pin is at the address above. Plans can change before a station opens.";
    const permitHtml = permit ? `<h3 class="permit-heading">Site Status</h3><dl class="permit-facts">${facts.map(([k, v]) => `<dt>${escape(k)}</dt><dd>${escape(v)}</dd>`).join("")}</dl><p class="charging-note">Reported by <a href="${escape(permit.sourceUrl)}" target="_blank" rel="noopener">${escape(permit.sourceName)}${permit.fromMap ? "’s map" : ""}</a>. ${reportNote}</p>` : "";
    const pinNote = permit ? "" : `<p class="charging-note">Approximate location from Rivian’s map. The exact charging-site address is not yet listed.</p>`;
    // Rivian's map still shows the site as coming soon, but a station here is already reported.
    // Public copy never names the network-data source.
    const roamer = p.roamer?.matchedBy === "location" && !gone
      ? `<p class="notice">A station here is reported as ${escape((p.roamer.reportedStatus || "listed").toLowerCase())}${p.roamer.chargerCount ? `, with ${escape(p.roamer.chargerCount)} chargers` : ""}. Rivian’s map doesn’t show it open yet.</p>${roamerDetails(p.roamer)}`
      : "";
    return `<p class="notice coming-soon"><strong>${escape(heading)}</strong></p>${stalled}<p>${intro}</p>${roamer}${funding}${permitHtml}${pinNote}`;
  }
  function chargingDetails(p, {showPerformance = false} = {}) {
    if(p.chargingNetworks)return `<p class="charging-note">Fast charging and Level 2 charging at this location.</p>${p.chargingNetworks.map(c=>`<section class="charging-network"><h3>${escape(typeLabel(c.type))}</h3>${chargingDetails(c, {showPerformance})}</section>`).join('')}${relatedPlaces(p.nearbyPlaces,'Nearby Rivian Places')}`;

    const performanceState = p.listed === false ? "unlisted" : p.status === "planned" ? "planned" : "";
    const performanceId = !performanceState && /^US-RIV-L\d+$/.test(p.sourceId) ? p.sourceId : "";
    const performance = showPerformance && p.type === "RAN"
      ? '<div data-ran-performance="' + escape(performanceId) + '"' +
        (performanceState ? ' data-ran-performance-state="' + performanceState + '"' : "") + '></div>' : "";
    if(p.status === "planned") return plannedDetails(p) + performance;
    const access=p.rivianOnly===true?'Rivian Vehicles Only':p.rivianOnly===false?'Open to Other EVs':'Access Not Listed';
    return `${p.listed===false?'<p class="notice">This station is no longer listed on Rivian’s current charging map.</p>':''}<div class="charging-facts"><div><strong>${p.chargerCount == null ? '—' : escape(p.chargerCount)}</strong><span>${p.chargerCount===1?'Charger':'Chargers'}</span></div><div><strong>${p.maxKw>0?escape(p.maxKw)+' <small>kW</small>':'—'}</strong><span>Maximum Power</span></div></div><div class="charging-tags"><span class="tag">${p.type==='RAN'?'DC Fast Charging':'Level 2 Charging'}</span><span class="tag">${access}</span></div><p class="charging-note">Station details, not live charger availability. Charging speed depends on the vehicle and conditions. Check connector compatibility and any host access rules before your visit.</p>${performance}${roamerDetails(p.roamer, {showUnavailable:p.type === "RAN"})}${relatedPlaces(p.nearbyPlaces,'Nearby Rivian Places')}`;
  }
  const tabIcons = {
    Locations: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/>',
    Map: '<path d="M2 5.5 8 3v16l-6 2.5V5.5ZM9.5 3l5 2v16l-5-2V3ZM16 5l6-2.5v16L16 21V5Z"/>',
    Saved: '<path d="M6 2h12a1 1 0 0 1 1 1v19l-7-4.5L5 22V3a1 1 0 0 1 1-1Z"/>',
    Trips: '<circle cx="5" cy="5" r="2"/><circle cx="19" cy="19" r="2"/><path d="M8 4h7a5 5 0 0 1 0 10H9a2 2 0 0 0 0 4h7v2H9a4 4 0 0 1 0-8h6a3 3 0 0 0 0-6H8Z"/>',
    Browse: '<path d="M7 3h10v2H7zM5 6h14v2H5z"/><rect x="3" y="9" width="18" height="12" rx="3"/>',
  };
  const tabs = [["Locations", "/locations/"], ["Map", "/"], ["Saved", "/saved.html"], ["Browse", "/regions/"], ["Trips", "/trips.html"]];
  // Pages written before the redesign still pass their old section names.
  const activeAlias = { Explore: "Map" };
  // Keep the most useful secondary links inline until the narrow tablet layout.
  const pages = [
    ["Updates", "/updates.html", "tablet"],
    ["Location data", "/stats.html", "desktop"],
    ["Changelog", "/changelog.html", "desktop"],
    ["About", "/about.html", "tablet"],
    ["Report an update", "/contact.html", "wide"],
  ];
  function header(active = "") {
    const current = activeAlias[active] || active;
    const here = (n) => (n === active ? ' aria-current="page"' : "");
    const secondaryLinks = pages.map(([name, href, tier]) =>
      `<a href="${href}" data-nav-tier="${tier}"${here(name)}>${name}</a>`).join("");
    const moreIcon = '<svg class="tab-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="7.5" cy="12" r=".7" fill="currentColor"/><circle cx="12" cy="12" r=".7" fill="currentColor"/><circle cx="16.5" cy="12" r=".7" fill="currentColor"/></svg>';
    return `<a class="skip-link" href="#main">Skip to Content</a><header class="site-header"><a class="brand" href="/" aria-label="RivSpotter home"><img src="/assets/spotter-app-mark.png" width="40" height="40" alt=""><span>RivSpotter</span></a><nav class="tab-bar" aria-label="Main navigation">${tabs
      .map(([n, h]) => `<a href="${h}"${current === n ? ' aria-current="page"' : ""}><svg class="tab-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${tabIcons[n]}</svg><span>${n}</span></a>`)
      .join("")}<details class="more-menu"><summary>${moreIcon}<span>More</span></summary><div class="more-list">${secondaryLinks}</div></details></nav><nav class="page-links" aria-label="More pages">${secondaryLinks}</nav></header>`;
  }
  // The iPhone app. Set live to true once the App Store listing is public; until then
  // only the Safari banner tag ships (Safari ignores it for an app that isn't available).
  const appStore = { id: "6825136178", live: false, url: "https://apps.apple.com/app/rivspotter/id6825136178" };
  function appPromo(p) {
    if (!appStore.live) return "";
    const what = p ? `Check in at ${escape(p.name)}, keep private notes and plan trips with the RivSpotter app for iPhone and iPad.` : "Check in when you visit, keep private notes, plan trips and add a check-in widget with the RivSpotter app for iPhone and iPad.";
    return `<p class="app-promo"><span>${what}</span> <a href="${appStore.url}" target="_blank" rel="noopener">Get the app ${icon("external")}</a></p>`;
  }
  function footer() {
    return `<footer class="site-footer"><span>Independent and community maintained. Not affiliated with Rivian.</span><span><a href="/updates.html">Updates</a><a href="/stats.html">Location Data</a><a href="/changelog.html">Changelog</a><a href="/about.html">About</a><a href="/privacy.html">Privacy</a><a href="/contact.html">Report an Update</a></span></footer>`;
  }
  function mount() {
    const h = document.querySelector("[data-site-header]");
    if (h && !h.children.length) h.innerHTML = header(h.dataset.active || "");
    const f = document.querySelector("[data-site-footer]");
    if (f && !f.children.length) f.innerHTML = footer();
    document.addEventListener?.("click", (ev) => {
      document.querySelectorAll(".more-menu[open]").forEach((menu) => { if (!menu.contains(ev.target)) menu.open = false; });
    });
    document.addEventListener?.("keydown", (ev) => {
      if (ev.key === "Escape") document.querySelectorAll(".more-menu[open]").forEach((menu) => { menu.open = false; menu.querySelector("summary").focus(); });
    });
    const media = matchMedia("(prefers-color-scheme: dark)");
    function apply(dark) {
      const value = dark ? "dark" : "light";
      document.documentElement.dataset.theme = value;
      document.dispatchEvent(new CustomEvent("themechange", { detail: value }));
    }
    // System appearance is authoritative, including for visitors with an old override.
    apply(media.matches);
    media.addEventListener("change", (e) => apply(e.matches));
    if ("serviceWorker" in navigator && window.isSecureContext)
      navigator.serviceWorker
        .register("/service-worker.js", { updateViaCache: "none" })
        .catch(() => {});
  }
  return { typeLabel, locationTypeLabel, parseRate, header, footer, icon, mount, chargingDetails, roamerDetails, hasReportedIssue, gradeBadge, gradePresentation, locationReliability, locationGrade, relatedPlaces, appStore, appPromo };
});
