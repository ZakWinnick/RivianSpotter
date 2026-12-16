(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RivPublicPage = api;
})(globalThis, function (root) {
  "use strict";
  /* A member's public page at /u/<handle>: their name and picture, plus only the sections they
     turned on (check-ins, awards, reviews and photos, Base Camp). Visit notes are never sent. */
  const API = "https://nap82e5n7f.execute-api.us-east-1.amazonaws.com";
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const svg = (d, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

  // Award symbols (the app's SF Symbol names), drawn as simple line icons.
  const AWARD_ICONS = {
    "flag.fill": "M5 21V4h11l-2 4 2 4H5",
    "map.fill": "M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15M15 6v15",
    "car.fill": "M4 16l2-6h12l2 6v3H4zM7 19v2M17 19v2",
    "bolt.fill": "M13 2L4 14h7l-1 8 9-12h-7z",
    "bolt.circle.fill": "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM13 6l-5 7h4l-1 5 5-7h-4z",
    "bolt.shield.fill": "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM13 7l-4 6h3l-1 4 4-6h-3z",
    "building.2.fill": "M4 21V7l6-3v17M10 21V9l10 3v9M3 21h18M14 14v1M17 14v1M14 17v1M17 17v1",
    "binoculars.fill": "M3 16a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 16a3 3 0 1 0 6 0 3 3 0 1 0-6 0M5 13l2-8h3v11M19 13l-2-8h-3v11M10 11h4",
    "checkmark.seal.fill": "M12 3l2.4 1.8 3-.2.9 2.8 2.4 1.8-1 2.8 1 2.8-2.4 1.8-.9 2.8-3-.2L12 21l-2.4-1.8-3 .2-.9-2.8-2.4-1.8 1-2.8-1-2.8 2.4-1.8.9-2.8 3 .2zM8.5 12l2.5 2.5 4.5-5",
    "crown.fill": "M3 8l4 4 5-7 5 7 4-4-2 11H5zM5 19h14",
    "globe.americas.fill": "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9M12 3c-2.5 2.5-3.8 5.5-3.8 9s1.3 6.5 3.8 9",
    "mountain.2.fill": "M2 20l7-12 4 6 3-4 6 10z",
    "powerplug.fill": "M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5",
    "road.lanes": "M8 3L5 21M16 3l3 18M12 4v3M12 10v3M12 16v3",
    "signpost.right.fill": "M11 21V3M5 5h12l3 3-3 3H5z",
    "star.circle.fill": "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7l1.5 3.2 3.5.4-2.6 2.4.7 3.5L12 14.8l-3.1 1.7.7-3.5L7 10.6l3.5-.4z",
    "steeringwheel": "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM3.5 11H10M14 11h6.5M12 14v7",
    "tent.fill": "M3 20L12 4l9 16zM12 4v16M9 20l3-5 3 5",
    "wrench.and.screwdriver.fill": "M14 6a4 4 0 0 0 5 5l-9 9-3-3 9-9a4 4 0 0 1-2-2z",
  };
  const STAR = "M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z";
  const ICONS = {
    pin: "M12 21s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12zM12 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4",
    star: STAR,
    text: "M4 5h16v11H8l-4 4z",
    photo: "M3 7h4l2-3h6l2 3h4v13H3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8",
    home: "M3 11l9-7 9 7v9H3zM9 20v-6h6v6",
    share: "M12 3v13M7 8l5-5 5 5M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5",
  };
  // Place types as the app writes them, mapped to the site's color names.
  const TYPE_CLASS = { "Space": "space", "Demo Center": "demo", "Service Center": "service", "Outpost": "outpost", "RAN": "ran", "Waypoint": "waypoint" };
  const REASONS = [["spam", "Spam"], ["offensive", "Offensive"], ["impersonation", "Pretending to Be Someone"], ["personal-info", "Personal Information"], ["other", "Other"]];
  const FILTERS = [["all", "All"], ["checkIn", "Check-Ins"], ["award", "Awards"], ["post", "Reviews and Photos"]];

  const monthYear = (ms) => new Date(ms).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const shortDay = (ms) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const dayTime = (ms) => `${shortDay(ms)} · ${new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;

  /** Place IDs to catalog places, by ID or alias, so old IDs still link to the right page. */
  function indexPlaces(places = []) {
    const byId = new Map();
    for (const p of places) { byId.set(String(p.id), p); for (const a of p.aliases || []) if (!byId.has(String(a))) byId.set(String(a), p); }
    return byId;
  }
  const placeLink = (byId, id) => { const p = byId.get(String(id)); return p?.slug ? `/locations/${encodeURIComponent(p.slug)}/` : ""; };

  /** The page's stat tiles, only for the sections that are on. */
  function stats(data, byId = new Map()) {
    const out = [];
    if (data.checkIns) {
      const places = new Set(data.checkIns.map((c) => String(byId.get(String(c.placeId))?.id ?? c.placeId)));
      const regions = new Set(data.checkIns.map((c) => c.region).filter(Boolean));
      out.push(["Check-Ins", data.checkIns.length], ["Places", places.size], ["States", regions.size]);
    }
    if (data.awards) out.push(["Awards", data.awards.length]);
    // Posts fill the fourth tile only when there's room, so the grid stays even.
    if (data.posts && out.length % 2) out.push(["Posts", data.posts.length]);
    return out;
  }

  /** Every shown item, newest first: check-ins, awards and posts. */
  function timeline(data, { byId = new Map(), definitions = [] } = {}) {
    const defs = new Map(definitions.map((d) => [d.id, d]));
    const items = [];
    for (const c of data.checkIns || []) {
      const title = c.name || byId.get(String(c.placeId))?.name || "A Rivian Place", where = [c.city, c.region].filter(Boolean).join(", ");
      items.push({ kind: "checkIn", at: c.at, verb: "Checked In", date: dayTime(c.at), title,
        sub: where === title ? "" : where, href: placeLink(byId, c.placeId), icon: ICONS.pin, tone: TYPE_CLASS[c.type] || "space" });
    }
    for (const a of data.awards || []) {
      const d = defs.get(a.id);
      if (!d) continue;
      items.push({ kind: "award", at: a.earnedAt, verb: "Earned an Award", date: shortDay(a.earnedAt), title: d.name, sub: d.detail || "", icon: ICONS.star, tone: "ran" });
    }
    for (const p of data.posts || []) {
      const place = byId.get(String(p.placeId));
      items.push({ kind: "post", at: p.createdAt, verb: p.kind === "photo" ? "Posted a Photo" : "Wrote a Review", date: shortDay(p.createdAt),
        title: place?.name || "A Rivian Place", href: placeLink(byId, p.placeId), text: p.text || "", photoUrl: p.photoUrl || "",
        icon: p.kind === "photo" ? ICONS.photo : ICONS.text, tone: "waypoint" });
    }
    return items.filter((i) => Number.isFinite(i.at)).sort((a, b) => b.at - a.at);
  }

  function avatar(data) {
    const name = String(data.name || "R");
    return `<span class="pp-avatar" aria-hidden="true">${data.avatarUrl ? `<img src="${esc(data.avatarUrl)}" alt="" decoding="async">` : esc(name.slice(0, 1).toUpperCase())}</span>`;
  }

  function infoHtml(data, view, byId) {
    const meta = [data.alias && data.alias !== data.name ? data.alias : "", data.memberSince ? `Member Since ${monthYear(data.memberSince)}` : ""].filter(Boolean).join(" · ");
    let camp = "";
    if (data.baseCamp) {
      const href = placeLink(byId, data.baseCamp.placeId), label = `Base Camp · ${esc(data.baseCamp.name)}`;
      camp = href ? `<a class="pp-camp" href="${href}">${svg(ICONS.home, 16)}${label}</a>` : `<p class="pp-camp">${svg(ICONS.home, 16)}${label}</p>`;
    }
    const tiles = stats(data, byId);
    const report = view.reporting
      ? `<form class="pp-report" data-pp-report><label for="pp-reason">Why are you reporting this page?</label><select id="pp-reason" name="reason">${REASONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select><div class="account-row"><button class="button" type="submit">Send Report</button><button class="button" type="button" data-pp="cancel-report">Cancel</button></div></form>`
      : view.reported ? `<p class="muted" role="status">Thanks. A moderator will look at this page.</p>` : "";
    const canReport = !view.reporting && !view.reported && !view.own;
    return `<aside class="pp-card pp-info">${avatar(data)}
      <div class="pp-name"><h1>${esc(data.name)}</h1>${meta ? `<p class="muted">${esc(meta)}</p>` : ""}${camp}</div>
      ${tiles.length ? `<dl class="pp-stats">${tiles.map(([l, v]) => `<div><dt>${esc(l)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
      <button class="button primary pp-share" type="button" data-pp="share">${svg(ICONS.share, 16)}${view.copied ? "Link Copied" : "Share Page"}</button>
      <p class="fine-print">Visit notes are never shown.${canReport ? ` <button class="text-button" type="button" data-pp="report">Report This Page</button>` : ""}</p>
      ${report}${view.reportError ? `<p class="notice warning" role="alert">${esc(view.reportError)}</p>` : ""}</aside>`;
  }

  function awardsHtml(data, definitions) {
    if (!data.awards) return "";
    const at = new Map(data.awards.map((a) => [a.id, a.earnedAt]));
    const earned = definitions.filter((d) => at.has(d.id));
    const tiles = earned.map((d) => `<li><span class="pp-award-icon">${svg(AWARD_ICONS[d.symbol] || STAR, 22)}</span><strong>${esc(d.name)}</strong><span class="muted">${esc(shortDay(at.get(d.id)))}</span></li>`).join("");
    return `<section class="pp-card pp-awards" aria-labelledby="pp-awards-title"><div class="pp-head"><h2 id="pp-awards-title">Awards</h2><span class="muted">${earned.length} Earned</span></div>
      ${earned.length ? `<ul class="pp-award-grid">${tiles}</ul>` : `<p class="muted">No awards yet.</p>`}</section>`;
  }

  function activityHtml(data, items, filter) {
    const kinds = new Set(items.map((i) => i.kind));
    const on = { checkIn: !!data.checkIns, award: !!data.awards, post: !!data.posts };
    const filters = FILTERS.filter(([k]) => k === "all" || on[k]);
    const shown = filter === "all" ? items : items.filter((i) => i.kind === filter);
    const months = [];
    for (const item of shown) {
      const label = monthYear(item.at);
      if (months.at(-1)?.label !== label) months.push({ label, items: [] });
      months.at(-1).items.push(item);
    }
    const chips = filters.length > 2 ? `<div class="pp-filters" role="group" aria-label="Show">${filters.map(([k, l]) => `<button type="button" class="pp-chip" data-pp-filter="${k}" aria-pressed="${filter === k}">${l}</button>`).join("")}</div>` : "";
    const list = months.length ? months.map((m) => `<h3 class="pp-month">${esc(m.label)}</h3>${m.items.map((e) => `<article class="pp-event">
        <span class="pp-event-icon tone-${e.tone}">${svg(e.icon)}</span>
        <div class="pp-event-body"><p class="muted">${esc(e.verb)} · ${esc(e.date)}</p>
          ${e.href ? `<a class="pp-event-title" href="${e.href}">${esc(e.title)}</a>` : `<strong class="pp-event-title">${esc(e.title)}</strong>`}
          ${e.sub ? `<p class="muted pp-event-sub">${esc(e.sub)}</p>` : ""}
          ${e.text ? `<p class="pp-event-text">${esc(e.text)}</p>` : ""}
          ${e.photoUrl ? `<img class="pp-photo" src="${esc(e.photoUrl)}" alt="${esc(e.text || "Photo at " + e.title)}" loading="lazy" decoding="async">` : ""}
        </div></article>`).join("")}`).join("")
      : `<p class="muted pp-empty">${kinds.size || filter !== "all" ? "Nothing here yet." : "Nothing shared yet."}</p>`;
    return `<section class="pp-activity" aria-labelledby="pp-activity-title"><h2 id="pp-activity-title">Activity</h2>${chips}${list}</section>`;
  }

  /** The whole page body for a loaded page. */
  function pageHtml(data, { places = [], definitions = [], filter = "all", view = {} } = {}) {
    const byId = places instanceof Map ? places : indexPlaces(places);
    const items = timeline(data, { byId, definitions });
    const hasActivity = data.checkIns || data.awards || data.posts;
    return `<div class="pp-layout"><div class="pp-side">${infoHtml(data, view, byId)}${awardsHtml(data, definitions)}</div>
      <div class="pp-main">${hasActivity ? activityHtml(data, items, filter) : `<section class="pp-activity"><h2>Activity</h2><p class="muted pp-empty">${esc(data.name)} hasn’t shared any activity.</p></section>`}</div></div>`;
  }

  function messageHtml(title, text) {
    return `<div class="pp-card pp-message"><h1>${esc(title)}</h1><p class="muted">${esc(text)}</p><a class="button" href="/">Open the Map</a></div>`;
  }

  /** "/u/zak-winnick" → "zak-winnick". */
  function handleFrom(pathname) {
    const m = /^\/u\/([a-z0-9-]{1,48})\/?$/.exec(String(pathname || ""));
    return m ? m[1] : null;
  }

  // ---- Browser ----
  function mount() {
    const main = document.getElementById("public-page");
    if (!main) return;
    let data = null, places = new Map(), filter = "all", view = {};
    const definitions = () => root.RivAwards?.DEFINITIONS || [];
    const paint = () => {
      if (!data) return;
      const me = root.RivAccount?.state?.().profile;
      view.own = !!me && me.id === data.id;
      main.innerHTML = pageHtml(data, { places, definitions: definitions(), filter, view });
    };
    async function load(handle, hops = 0) {
      try {
        const res = await fetch(`${API}/v1/u/${handle}`, { headers: { Accept: "application/json" } });
        if (res.status === 404) { main.innerHTML = messageHtml("Page Not Available", "This page doesn’t exist, or its owner made it private."); return; }
        if (!res.ok) throw new Error("load_failed");
        const body = await res.json();
        // Renamed: show the current address, so the link that gets shared next is the new one.
        if (body.moved && hops < 2) { history.replaceState(null, "", `/u/${body.moved}`); return load(body.moved, hops + 1); }
        data = body;
        document.title = `${data.name} · RivSpotter`;
        paint();
      } catch { main.innerHTML = messageHtml("Page Didn’t Load", "Check your connection and try again."); }
    }
    const handle = handleFrom(location.pathname);
    if (!handle) { main.innerHTML = messageHtml("Page Not Available", "This page doesn’t exist."); return; }
    load(handle);
    // Place names link to their pages once the catalog is in.
    fetch("/api/v1/catalog.json").then((r) => (r.ok ? r.json() : null)).then((c) => { if (c?.places) { places = indexPlaces(c.places); paint(); } }).catch(() => {});

    main.addEventListener("click", async (ev) => {
      const chip = ev.target.closest("[data-pp-filter]");
      if (chip) { filter = chip.dataset.ppFilter; paint(); main.querySelector(`[data-pp-filter="${filter}"]`)?.focus(); return; }
      const action = ev.target.closest("[data-pp]")?.dataset.pp;
      if (action === "share") {
        const url = location.origin + location.pathname;
        try {
          if (navigator.share) await navigator.share({ title: `${data.name} on RivSpotter`, url });
          else { await navigator.clipboard.writeText(url); view.copied = true; paint(); setTimeout(() => { view.copied = false; paint(); }, 2500); }
        } catch { /* Share sheet closed. */ }
      } else if (action === "report") {
        if (!root.RivAccount?.state?.().profile) { view.reportError = "Sign in on the You page to report a page."; paint(); return; }
        view = { ...view, reporting: true, reportError: "" }; paint(); main.querySelector("#pp-reason")?.focus();
      } else if (action === "cancel-report") { view.reporting = false; paint(); }
    });
    main.addEventListener("submit", async (ev) => {
      if (!ev.target.matches("[data-pp-report]")) return;
      ev.preventDefault();
      try {
        await root.RivAccount.request("POST", `/v1/u/${data.handle}/report`, { reason: ev.target.elements.reason.value });
        view = { ...view, reporting: false, reported: true, reportError: "" };
      } catch (error) { view.reportError = error.message || "The report didn’t send. Try again."; }
      paint();
    });
    root.RivAccount?.subscribe?.(() => paint());
  }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
  }
  return { pageHtml, timeline, stats, indexPlaces, handleFrom, AWARD_ICONS, REASONS };
});
