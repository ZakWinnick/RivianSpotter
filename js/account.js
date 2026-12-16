/* Optional RivSpotter account: Sign in with Apple and private sync of saved places with the
   RivSpotter service, shared with the iPhone app. Signed out, nothing here contacts the service
   and saved places stay in this browser only. */
(function () {
  "use strict";
  const API = "https://nap82e5n7f.execute-api.us-east-1.amazonaws.com";
  const CLIENT_ID = "com.rivianspotter.web";
  // Apple only returns to the addresses registered for the web service.
  const ORIGINS = ["https://beta.rivspotter.com", "https://app.rivspotter.com"];
  const APPLE_JS = "https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js";
  const ACCOUNT_KEY = "rivspotter-account", SYNC_KEY = "rivspotter-account-sync", SAVED_KEY = "rivian-spotter-saved";
  const TRIPS_KEY = "rivspotter-trips-v1";
  // When each trip was last changed in the Trips editor here (ms, by "trip:<ID>"), so a change from
  // another device wins only if it's newer, and anything else this browser did to its copy never
  // holds back a deletion or edit made elsewhere.
  const TRIP_EDITS_KEY = "rivspotter-trip-edits";
  // The short-lived access token is shared by every tab, so a reload or another tab reuses it
  // instead of spending the refresh token again.
  const ACCESS_KEY = "rivspotter-account-access";
  const available = ORIGINS.includes(location.origin);

  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
  const listeners = new Set();
  let account = read(ACCOUNT_KEY, null); // { refresh, profile, syncOn, askToSync }
  // When this browser can't store the account (storage full or blocked), it stays signed in for
  // this page from memory instead.
  let persisted = true, accessPersisted = true, memoryAccess = null;
  const keepAccount = () => { persisted = write(ACCOUNT_KEY, account); };
  let pendingEmail = ""; // an address waiting for its confirmation link
  let pendingEmailFor = ""; // the account that asked for it
  let profileChanges = 0; // counts profile changes, so a slower read can't undo a newer change
  let catalogMissed = false, syncing = false, syncAgain = false, problem = "", timer = null, catalog = null;
  const notify = () => listeners.forEach((fn) => { try { fn(state()); } catch {} });
  const saveAccount = () => { keepAccount(); notify(); };

  function state() {
    const ledger = account ? read(SYNC_KEY, {}) : {};
    return { available, profile: account?.profile || null, syncOn: !!account?.syncOn, askToSync: !!account?.askToSync,
      syncing, problem, avatarBusy, pageCopied, pendingEmail: account && account.profile?.id === pendingEmailFor ? pendingEmail : "", lastSync: ledger.account === account?.profile?.id ? ledger.lastSync : null,
      visits: ledger.account === account?.profile?.id ? Object.values(ledger.visits || {}) : [] };
  }

  class ApiError extends Error {
    constructor(status, code, message) { super(message || "RivSpotter couldn’t complete that. Try again later."); this.status = status; this.code = code; }
  }
  async function api(method, path, { body, token } = {}) {
    let res;
    try {
      res = await fetch(API + path, { method, headers: { Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: body ? JSON.stringify(body) : undefined });
    } catch { throw new ApiError(0, "offline", "Couldn’t reach RivSpotter. Your saved places are kept in this browser and will sync later."); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error || "error", data.error === "clock_ahead"
      ? "This computer’s clock is ahead. Correct the date and time, then sync again." : data.message);
    return data;
  }

  function end(message = "") {
    clearTimeout(timer);
    account = null; memoryAccess = null; persisted = true; accessPersisted = true; problem = message; pendingEmail = "";
    write(ACCOUNT_KEY, null); write(SYNC_KEY, null); write(ACCESS_KEY, null); notify();
  }
  const keepAccess = (r, owner) => {
    memoryAccess = { token: r.accessToken, owner, expiry: Date.now() + r.expiresIn * 1000 };
    accessPersisted = write(ACCESS_KEY, memoryAccess);
  };
  // Storage is shared with other tabs; when this page's last write failed, memory is newer.
  const currentAccount = () => (persisted ? read(ACCOUNT_KEY, null) : account);
  function sharedAccess(owner) {
    const a = accessPersisted ? read(ACCESS_KEY, null) : memoryAccess;
    return a && a.owner === owner && a.expiry - Date.now() > 60_000 ? a.token : null;
  }
  async function token() {
    const owner = account?.profile?.id;
    if (!account?.refresh || !owner) throw new ApiError(401, "signed_out");
    const shared = sharedAccess(owner);
    if (shared) return shared;
    // One tab refreshes at a time. Refresh tokens rotate on every use, and two tabs spending the
    // same one would look like a stolen token to the service, which ends the session.
    const refresh = async () => {
      const stored = currentAccount();
      if (!stored?.refresh) { account = null; notify(); throw new ApiError(401, "signed_out"); }
      if (stored.profile?.id !== owner) throw new ApiError(409, "account_changed", "");
      // Another tab may have refreshed while this one waited.
      const ready = sharedAccess(owner);
      if (ready) { account = stored; return ready; }
      try {
        const r = await api("POST", "/v1/session/refresh", { body: { refreshToken: stored.refresh } });
        const latest = currentAccount();
        if (latest?.profile?.id !== owner) throw new ApiError(409, "account_changed", "");
        account = { ...latest, refresh: r.refreshToken };
        keepAccount(); keepAccess(r, owner);
        return r.accessToken;
      } catch (error) {
        if (error.status === 401) {
          end("You were signed out. Sign in again to keep syncing.");
          throw new ApiError(401, "signed_out");
        }
        throw error;
      }
    };
    const locks = typeof navigator === "undefined" ? null : navigator.locks;
    return locks?.request ? locks.request("rivspotter-account-refresh", refresh) : refresh();
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (window.AppleID) return resolve();
      const s = document.createElement("script");
      s.src = src; s.async = true; s.onload = resolve; s.onerror = () => reject(new Error("Couldn’t load Sign in with Apple."));
      document.head.append(s);
    });
  }
  const randomHex = (bytes) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

  async function signIn() {
    problem = ""; notify();
    if (!available) { problem = "Sign in works on beta.rivspotter.com."; notify(); return; }
    try {
      await loadScript(APPLE_JS);
      const nonce = randomHex(32), redirectUri = location.origin + "/auth/apple";
      window.AppleID.auth.init({ clientId: CLIENT_ID, scope: "", redirectURI: redirectUri, state: randomHex(16), nonce, usePopup: true });
      const result = await window.AppleID.auth.signIn();
      const r = await api("POST", "/v1/session", { body: { identityToken: result.authorization.id_token,
        authorizationCode: result.authorization.code, nonce, platform: "web", redirectUri } });
      keepAccess(r, r.user.id);
      const previous = read("rivspotter-account-choice", {})[r.user.id];
      account = { refresh: r.refreshToken, profile: r.user, syncOn: previous === true, askToSync: previous === undefined };
      saveAccount();
      if (account.syncOn) sync();
    } catch (error) {
      // Closing Apple's window isn't a problem worth reporting.
      if (error?.error === "popup_closed_by_user" || error?.error === "user_cancelled_authorize") return;
      problem = error?.error === "popup_blocked_by_browser" ? "Allow pop-ups for this site, then sign in again."
        : error?.message || "Sign in with Apple didn’t finish."; notify();
    }
  }

  function setSync(on) {
    if (!account) return;
    account.syncOn = on; account.askToSync = false;
    const choices = read("rivspotter-account-choice", {}); choices[account.profile.id] = on; write("rivspotter-account-choice", choices);
    saveAccount();
    if (on) sync();
  }

  async function signOut() {
    try { await api("DELETE", "/v1/session", { token: await token() }); } catch {}
    end();
  }
  async function deleteAccount() {
    try {
      const profile = await api("DELETE", "/v1/me", { token: await token() });
      const when = profile.deletion ? new Date(profile.deletion.permanentAt) : null;
      end(when ? `Your account is scheduled for deletion on ${when.toLocaleDateString(undefined, { dateStyle: "long" })}. Sign in again before then to keep it.` : "");
      return true;
    } catch (error) { problem = error.message; notify(); return false; }
  }
  // --- Profile picture -------------------------------------------------------------------------
  // Redrawn here as a square JPEG (no location or camera data), uploaded like a photo, then set on
  // the account, which keeps it in sync with the app.
  let avatarBusy = false, pageCopied = false;
  async function setAvatar(file) {
    if (!account?.profile || avatarBusy) return false;
    avatarBusy = true; problem = ""; notify();
    try {
      if (!window.RivPosts?.prepareAvatar) throw new Error("Photos aren’t available right now.");
      const blob = await window.RivPosts.prepareAvatar(file);
      const slot = await api("POST", "/v1/photos/upload", { body: { contentType: "image/jpeg", bytes: blob.size }, token: await token() });
      let put;
      try { put = await fetch(slot.uploadUrl, { method: "PUT", headers: slot.uploadHeaders || { "Content-Type": "image/jpeg" }, body: blob }); }
      catch { put = null; }
      if (!put?.ok) throw new Error("The photo couldn’t be uploaded. Try again.");
      return await updateProfile((t) => api("PUT", "/v1/me/avatar", { body: { photoKey: slot.photoKey }, token: t }));
    } catch (error) { problem = error.message; return false; }
    finally { avatarBusy = false; notify(); }
  }
  function removeAvatar() { return updateProfile((t) => api("DELETE", "/v1/me/avatar", { token: t })); }

  function rename(name) {
    const clean = String(name || "").trim();
    return updateProfile((t) => api("PATCH", "/v1/me", { body: { displayName: clean || null }, token: t }));
  }

  // --- Awards ---------------------------------------------------------------------------------
  // Worked out here from the synced visits and this browser's trips (js/awards.js, the same rules
  // as the iPhone app). The account keeps the list only to show it on a public profile.
  // The award rules load with the You page, and on demand anywhere else a sync may publish them.
  let awardsLoading = null;
  function loadAwards() {
    if (window.RivAwards) return Promise.resolve(window.RivAwards);
    awardsLoading ||= new Promise((resolve) => {
      const script = document.createElement("script");
      script.src = "/js/awards.js";
      script.onload = () => resolve(window.RivAwards || null);
      script.onerror = () => { awardsLoading = null; resolve(null); };
      document.head.append(script);
    });
    return awardsLoading;
  }
  async function earnedAwards() {
    if (!account?.syncOn) return null;
    const id = account.profile.id;
    if (!(await loadAwards())) return null;
    const places = [...new Set((await loadCatalog()).values())];
    // Read after the waits: the account or its ledger may have changed meanwhile.
    const ledger = read(SYNC_KEY, {});
    if (!account?.syncOn || account.profile.id !== id || ledger.account !== id) return null;
    // Older ledgers kept visits without their ID; it's in the key.
    const visits = Object.entries(ledger.visits || {}).map(([key, v]) => ({ ...v, id: v.id || key.slice(6), visitedAt: visitTime(v.visitedAt) }));
    const trips = (readTripData()?.trips || []).map((t) => t.stops.map((stop) => ({ placeId: stop.locationId, visitID: stop.visitID, visitDate: stop.visitDate })));
    return window.RivAwards.earned({ visits, trips, catalog: places.map((p) => ({ id: String(p.id), aliases: (p.aliases || []).map(String), types: p.types || [], status: p.status })) });
  }
  const sameAwards = (a = [], b = []) => a.length === b.length && a.every((x, i) => x.id === b[i]?.id && x.earnedAt === b[i]?.earnedAt);
  /** Sends the earned awards to the account when they're public and have changed. */
  async function publishAwards() {
    if (!account?.profile?.isPublic) return;
    const id = account.profile.id;
    const earned = await earnedAwards().catch(() => null);
    if (!earned || sameAwards(earned, account.profile.awards) || account?.profile?.id !== id) return;
    // Quiet on failure: tried again after the next sync.
    await updateProfile((t) => (sameAwards(earned, account?.profile?.awards) ? null
      : api("PATCH", "/v1/me", { body: { awards: earned }, token: t })), { quiet: true });
  }
  /** Turns one section of the public page on or off. */
  async function setPage(changes) {
    return updateProfile((t) => api("PATCH", "/v1/me", { body: { page: changes }, token: t }));
  }
  async function setPublic(on) {
    const ok = await updateProfile((t) => api("PATCH", "/v1/me", { body: { isPublic: !!on }, token: t }));
    if (ok && on) await publishAwards();
    return ok;
  }

  // --- Email ------------------------------------------------------------------------------------
  // Optional. An address is the account's only after the link emailed to it is opened.
  // Every change to the profile (name, public profile, awards, email) goes one at a time, so
  // answers can't arrive out of order and let an older one win.
  let profileQueue = Promise.resolve();
  function updateProfile(call, { quiet = false } = {}) {
    const owner = account?.profile?.id;
    const run = profileQueue.then(() => applyProfileChange(call, owner, quiet));
    profileQueue = run.catch(() => {});
    return run;
  }
  async function applyProfileChange(call, owner, quiet) {
    // Another tab may have switched accounts while this change waited its turn.
    if (!owner || account?.profile?.id !== owner) return false;
    try {
      const t = await token();
      if (account?.profile?.id !== owner) return false;
      const profile = await call(t);
      if (!profile) return false; // nothing left to change
      if (account?.profile?.id !== profile.id) return false;
      profileChanges++;
      account.profile = profile;
      if (profile.email && profile.email === pendingEmail) pendingEmail = "";
      problem = ""; saveAccount(); return true;
    } catch (error) { if (!quiet) { problem = error.message; notify(); } return false; }
  }
  async function requestEmail(address) {
    const owner = account?.profile?.id;
    try {
      const t = await token();
      if (!owner || account?.profile?.id !== owner) return false;
      const r = await api("POST", "/v1/me/email", { body: { email: String(address || "").trim() }, token: t });
      // Another tab may have switched accounts while the link was being sent.
      if (!owner || account?.profile?.id !== owner) return false;
      pendingEmail = r.pending; pendingEmailFor = owner; problem = ""; notify(); return true;
    } catch (error) { problem = error.message; notify(); return false; }
  }
  const removeEmail = () => updateProfile((t) => api("DELETE", "/v1/me/email", { token: t }));
  const setEmailPref = (kind, on) => updateProfile((t) => api("PATCH", "/v1/me", { body: { emailPrefs: { [kind]: !!on } }, token: t }));
  /** Picks up changes made elsewhere, such as an email confirmed from the link. Quiet on failure. */
  async function refreshProfile() {
    if (!account?.profile) return;
    const changes = profileChanges;
    try {
      const profile = await api("GET", "/v1/me", { token: await token() });
      // A change made while this read was out is newer than what it brought back.
      if (account?.profile?.id !== profile.id || changes !== profileChanges) return;
      account.profile = profile;
      if (profile.email && profile.email === pendingEmail) pendingEmail = "";
      saveAccount();
    } catch {}
  }

  // --- Saved place sync ---------------------------------------------------------------------
  // The browser keeps the server's newest revision for each saved key and the saved list as of the
  // last sync. Places added or removed here since then are this browser's changes; everything else
  // follows the account, which the iPhone app also writes to.
  const localSaved = () => {
    // Older versions of the site kept the list under other names; the site still reads them.
    const v = read(SAVED_KEY, null) ?? read("rivian_favorites", null) ?? read("rivianFavorites", []);
    return Array.isArray(v) ? [...new Set(v.map((x) => Number(typeof x === "object" ? x?.id : x)).filter(Number.isFinite))] : [];
  };
  // One catalog request per page, shared by every lookup (a failed one is retried next sync).
  function loadCatalog() {
    catalog ||= (async () => {
      const res = await fetch("/api/v1/catalog.json", { cache: "no-cache" });
      if (!res.ok) throw new ApiError(res.status, "catalog", "Couldn’t load locations to sync. Try again later.");
      const data = await res.json(), byId = new Map();
      for (const p of data.places || []) { byId.set(String(p.id), p); for (const alias of p.aliases || []) if (!byId.has(String(alias))) byId.set(String(alias), p); }
      return byId;
    })().catch((error) => { catalog = null; throw error; });
    return catalog;
  }
  async function iosPlace(id) { return (await loadCatalog()).get(String(id)) || null; }
  const newer = (a, b) => (a.updatedAt !== b.updatedAt ? a.updatedAt > b.updatedAt : a.revision > b.revision);
  const revision = () => (crypto.randomUUID ? crypto.randomUUID() : randomHex(16)).toUpperCase();

  /** Splits uploads under the service's limits: 500 changes, and its 1 MB request size measured
   *  as each change is actually sent (in UTF-8, escaping included), plus the request's framing. */
  const utf8Length = (text) => unescape(encodeURIComponent(text)).length;
  function batches(changes, maxCount = 500, maxBytes = 900000) {
    const framing = 16; // {"changes":[ ... ]}
    const out = []; let current = [], bytes = framing;
    for (const change of changes) {
      const size = utf8Length(JSON.stringify(change)) + 1;
      if (current.length && (current.length === maxCount || bytes + size > maxBytes)) { out.push(current); current = []; bytes = framing; }
      current.push(change); bytes += size;
    }
    if (current.length) out.push(current);
    return out;
  }

  // --- Trip sync ------------------------------------------------------------------------------
  // Trips travel in the iPhone app's format: { id, name, createdAt, stops: [{ place, visitID?,
  // note?, visitDate? }] }, with createdAt in seconds since 2001 as Swift writes it. The browser
  // keeps each trip as it was at the last sync (tripBase); a trip that differs is this browser's
  // change and goes up, and the account's changes replace only trips not edited here.
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const APPLE_EPOCH = 978307200;
  /** A visit's time in milliseconds. The iPhone app writes Swift dates (seconds since 2001); older
   *  copies of the ledger kept them as written, so they're converted wherever they're read. */
  function visitTime(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value < 1e11 ? (APPLE_EPOCH + value) * 1000 : value;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const MAX_TRIP_BYTES = 256 * 1024;
  const tripKey = (trip) => "trip:" + String(trip.id).toUpperCase();
  const readTripData = () => {
    const raw = localStorage.getItem(TRIPS_KEY);
    if (raw === null) return { activeId: null, trips: [] };
    // The same check as the trips page: anything else is left untouched and doesn't block other sync.
    const valid = (d) => d && Array.isArray(d.trips) && d.trips.every((trip) =>
      typeof trip?.id === "string" && typeof trip.name === "string" && Array.isArray(trip.stops) &&
      trip.stops.every((stop) => typeof stop?.id === "string" && typeof stop.locationId === "string" &&
        typeof stop.slug === "string" && typeof stop.name === "string" && typeof stop.note === "string"));
    try { const d = JSON.parse(raw); return valid(d) ? d : null; } catch { return null; }
  };
  /** The local calendar day of a visit, as the trip editor records it (YYYY-MM-DD). */
  function visitDayOf(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  function fromAccount(remote, existing, visits = {}) {
    // Stops here, in order, by place: a stop without its own ID on the account (from before stop
    // IDs) keeps the ID of the matching stop here, one per visit to that place.
    const before = new Map();
    for (const stop of existing?.stops || []) before.set(stop.locationId, [...(before.get(stop.locationId) || []), stop]);
    const used = new Set(), stops = [];
    for (const s of Array.isArray(remote.stops) ? remote.stops : []) {
      const place = s?.place;
      if (!place || place.id == null) continue;
      const locationId = String(place.id);
      // Stop IDs are unique across trips (the editor keeps drafts by stop ID); a stop already here keeps its own.
      const own = typeof s.id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(s.id) && !used.has(s.id) ? s.id : null;
      const id = own || (before.get(locationId) || []).find((x) => !used.has(x.id))?.id || crypto.randomUUID();
      used.add(id);
      const stop = { id, locationId, slug: String(place.slug || ""), name: String(place.name || ""), note: String(s.note || "") };
      if (typeof s.visitDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.visitDate)) stop.visitDate = s.visitDate;
      if (typeof s.visitID === "string") {
        stop.visitID = s.visitID;
        // The iPhone app links a stop to its visit rather than writing a date; the editor reads dates.
        if (!stop.visitDate) {
          const visit = Object.values(visits).find((v) => v && String(v.id).toUpperCase() === s.visitID.toUpperCase());
          const at = visit ? visitTime(visit.visitedAt) : null;
          if (at != null) stop.visitDate = visitDayOf(at);
        }
      }
      stops.push(stop);
    }
    return { id: String(remote.id).toUpperCase(), name: String(remote.name || "Trip").trim().slice(0, 100) || "Trip",
      createdAt: Number.isFinite(remote.createdAt) ? remote.createdAt : Date.now() / 1000 - APPLE_EPOCH, stops };
  }
  /** A trip as the account keeps it. Each stop carries its own ID, so a place can be a stop twice. */
  function toAccount(trip, byId) {
    const stops = [];
    for (const stop of trip.stops) {
      const place = byId.get(String(stop.locationId));
      if (!place) return null; // not in this catalog yet: stays pending
      stops.push({ id: String(stop.id), place, ...(stop.visitID ? { visitID: stop.visitID } : {}), ...(stop.note ? { note: stop.note } : {}), ...(stop.visitDate ? { visitDate: stop.visitDate } : {}) });
    }
    return { id: String(trip.id).toUpperCase(), name: trip.name, createdAt: trip.createdAt, stops };
  }
  /** True when trips here changed after this sync looked at them (an edit during the upload). */
  function tripsEditedSince(seen) {
    const data = readTripData();
    if (!data || !seen) return false;
    const now = new Map(data.trips.map((trip) => [tripKey(trip), JSON.stringify(trip)]));
    if (now.size !== Object.keys(seen).length) return true;
    for (const [key, json] of now) if (seen[key] !== json) return true;
    return false;
  }
  /**
   * Applies the account's trip changes to this browser and returns this browser's own changes to
   * upload. Runs without awaiting, so no edit in this tab can land halfway through.
   */
  function tripsToUpload(ledger, byId) {
    const none = { changes: [], sent: {}, seen: null, wrote: false };
    const incoming = ledger.tripIncoming || {};
    const data = readTripData();
    if (!data) return none; // unreadable trips are left alone
    // Worked on a copy: the baseline only moves once the trips it describes are stored.
    const base = { ...(ledger.tripBase || {}) };
    let wrote = false;
    // Trips need a UUID and a creation time to sync; older trips get them once.
    for (const trip of data.trips) {
      if (!UUID_RE.test(String(trip.id))) {
        const next = crypto.randomUUID().toUpperCase();
        if (data.activeId === trip.id) data.activeId = next;
        trip.id = next; wrote = true;
      }
      if (!Number.isFinite(trip.createdAt)) { trip.createdAt = Math.floor(Date.now() / 1000 - APPLE_EPOCH); wrote = true; }
    }
    const local = new Map(data.trips.map((trip) => [tripKey(trip), trip]));
    const edits = read(TRIP_EDITS_KEY, {}) || {};
    // Trips where this browser's version beat the account's: sent up even if unchanged since the
    // last sync, so both ends agree again.
    const keep = new Set();
    let editsChanged = false;
    for (const [key, payload] of Object.entries(incoming)) {
      const mine = local.get(key);
      // Changed in the Trips editor here after the account's version was made: this browser's goes
      // up and wins. Otherwise the account's change (an edit or a deletion) applies here.
      // A trip deleted here counts as edited here, so an older change can't bring it back.
      if (edits[key] && edits[key] > (ledger.items[key]?.updatedAt || 0)) {
        // Marked unsynced in the saved baseline, so it goes up (or its deletion does) on every
        // pass until the account accepts it, even after a failed upload.
        if (mine) delete base[key]; else base[key] ||= "deleted here";
        keep.add(key); continue;
      }
      if (edits[key]) { delete edits[key]; editsChanged = true; }
      let remote = null;
      if (payload) { try { remote = JSON.parse(payload); } catch { continue; } }
      if (remote && tripKey(remote) !== key) continue;
      if (!remote) {
        if (mine) { data.trips = data.trips.filter((t) => t !== mine); local.delete(key); if (data.activeId === mine.id) data.activeId = null; wrote = true; }
        delete base[key];
      } else {
        const next = fromAccount(remote, mine, ledger.visits);
        if (mine) data.trips[data.trips.indexOf(mine)] = next; else data.trips.push(next);
        if (mine && data.activeId === mine.id) data.activeId = next.id;
        local.set(key, next); base[key] = JSON.stringify(next); wrote = true;
      }
    }
    // Storage full: keep the account's changes for the next try, and change nothing else.
    if (wrote && !write(TRIPS_KEY, data)) return none;
    if (editsChanged) write(TRIP_EDITS_KEY, edits);
    ledger.tripBase = base; ledger.tripIncoming = {};
    const changes = [], sent = {}, seen = {}, now = Date.now();
    for (const [key, trip] of local) {
      const json = JSON.stringify(trip);
      seen[key] = json;
      if (json === ledger.tripBase[key] && !keep.has(key)) continue;
      const payload = toAccount(trip, byId);
      if (!payload) { catalogMissed = true; continue; }
      const text = JSON.stringify(payload);
      if (text.length > MAX_TRIP_BYTES) continue; // too large to sync; stays in this browser
      changes.push({ key, revision: revision(), updatedAt: now, payload: text });
      sent[key] = json;
    }
    for (const key of new Set([...Object.keys(ledger.tripBase), ...keep])) {
      if (!local.has(key)) changes.push({ key, revision: revision(), updatedAt: now, deleted: true });
    }
    return { changes, sent, seen, wrote, at: now };
  }

  async function sync() {
    if (!account?.syncOn) return;
    // An edit made while a sync runs (often during a slow upload) gets its own pass afterwards.
    if (syncing) { syncAgain = true; return; }
    syncing = true; notify();
    if (catalogMissed) { catalog = null; catalogMissed = false; }
    const id = account.profile.id;
    let ledger = read(SYNC_KEY, {});
    if (ledger.account !== id) ledger = { account: id, cursor: 0, items: {}, visits: {}, baseline: null };
    // A browser that synced before trips did has seen the account's trips without keeping them:
    // read the journal from the start once, taking each trip as it stands now.
    const replayTrips = !ledger.tripBase && ledger.cursor > 0;
    if (replayTrips) ledger.cursor = 0;
    try {
      for (let more = true; more;) {
        const page = await api("GET", "/v1/journal?since=" + encodeURIComponent(ledger.cursor), { token: await token() });
        for (const item of page.items) {
          const known = ledger.items[item.key];
          if (replayTrips && item.key.startsWith("trip:") && known && item.revision === known.revision) {
            (ledger.tripIncoming ||= {})[item.key] = item.deleted ? null : item.payload;
            continue;
          }
          if (known && !newer(item, known)) continue;
          ledger.items[item.key] = { revision: item.revision, updatedAt: item.updatedAt, deleted: !!item.deleted };
          if (item.key.startsWith("trip:")) (ledger.tripIncoming ||= {})[item.key] = item.deleted ? null : item.payload;
          if (item.key.startsWith("visit:")) {
            delete ledger.visits[item.key];
            if (!item.deleted) try {
              const v = JSON.parse(item.payload);
              ledger.visits[item.key] = { id: v.id, placeId: String(v.place?.id), name: v.place?.name, city: v.place?.city,
                region: v.place?.region, type: v.type, visitedAt: visitTime(v.visitedAt) };
            } catch {}
          }
        }
        ledger.cursor = page.cursor; more = page.more;
      }
      // Saved places on the account, then this browser's own adds and removals on top, all by the
      // catalog's current ID (a place saved here under an older ID counts as the same place).
      const canonical = async (x) => { const place = await iosPlace(x); return place ? Number(place.id) : x; };
      const canonicalAll = async (list) => [...new Set(await Promise.all(list.map(canonical)))];
      // Remote entries can sit under an older ID too; each current ID keeps the keys it was saved under,
      // so removing the place here removes every one of them.
      const remoteKeys = new Map();
      for (const raw of Object.entries(ledger.items).filter(([k, v]) => k.startsWith("saved:") && !v.deleted)
        .map(([k]) => Number(k.slice(6))).filter(Number.isFinite)) {
        const id = await canonical(raw);
        remoteKeys.set(id, [...(remoteKeys.get(id) || []), raw]);
      }
      const remote = new Set(remoteKeys.keys());
      const snapshot = localSaved(), here = await canonicalAll(snapshot);
      const baseline = new Set(ledger.baseline ? await canonicalAll(ledger.baseline) : []);
      // The first sync on a browser uploads everything saved here (the person agreed to it).
      const added = here.filter((x) => !baseline.has(x) && !remote.has(x));
      const removed = ledger.baseline ? [...baseline].filter((x) => !here.includes(x) && remote.has(x)) : [];
      const changes = [], now = Date.now(), refused = new Set();
      let full = false;
      for (const placeId of added) {
        const place = await iosPlace(placeId);
        // Not in this catalog (yet): keep it here and pending, and reload the catalog next time.
        if (!place) { refused.add(placeId); catalogMissed = true; continue; }
        changes.push({ key: "saved:" + place.id, revision: revision(), updatedAt: now, payload: JSON.stringify(place) });
      }
      for (const placeId of removed) for (const key of remoteKeys.get(placeId) || [placeId]) {
        changes.push({ key: "saved:" + key, revision: revision(), updatedAt: now, deleted: true });
      }
      // Turning sync off, or another tab switching accounts, stops this sync where it is.
      const stillOn = () => account?.syncOn && account.profile.id === id;
      const byId = await loadCatalog();
      // Another tab may have signed out or switched accounts while this sync read the journal.
      if (!stillOn()) return;
      const tripChanges = tripsToUpload(ledger, byId);
      if (tripChanges.wrote) window.dispatchEvent(new Event("rivspotter:trips-synced"));
      for (const batch of batches([...changes, ...tripChanges.changes])) {
        if (!stillOn()) return;
        let result;
        try { result = await api("POST", "/v1/journal", { body: { changes: batch }, token: await token() }); }
        catch (error) { if (error.code !== "journal_full") throw error; result = { applied: [], kept: [], full: batch.map((c) => c.key) }; }
        for (const change of batch) if (result.applied.includes(change.key)) {
          ledger.items[change.key] = { revision: change.revision, updatedAt: change.updatedAt, deleted: !!change.deleted };
          // Kept as it was sent, so a trip edited during the upload goes up again next time.
          if (change.key.startsWith("trip:")) {
            if (change.deleted) delete ledger.tripBase[change.key]; else ledger.tripBase[change.key] = tripChanges.sent[change.key];
            // The account has this browser's edits up to the upload; a later edit is still pending.
            const edits = read(TRIP_EDITS_KEY, {}) || {};
            if (edits[change.key] && edits[change.key] <= tripChanges.at) { delete edits[change.key]; write(TRIP_EDITS_KEY, edits); }
          }
        }
        for (const key of result.full || []) if (key.startsWith("saved:")) refused.add(Number(key.slice(6)));
        if (result.full?.length) full = true;
      }
      if (!stillOn()) return;
      const synced = [...new Set([...remote, ...added])].filter((x) => !removed.includes(x));
      // Places saved or removed here while this sync ran are kept as they are, and go up next time.
      const latest = localSaved(), during = { added: latest.filter((x) => !snapshot.includes(x)), removed: snapshot.filter((x) => !latest.includes(x)) };
      const finalSaved = [...new Set([...synced, ...during.added])].filter((x) => !during.removed.includes(x));
      // If this browser can't store the list (storage full), the baseline stays as it was: otherwise
      // the places that never arrived here would look like removals next time and be deleted.
      const stored = write(SAVED_KEY, finalSaved);
      const latestCanonical = stored ? [] : await canonicalAll(latest);
      // Refused or unknown places stay out of the baseline, so they're offered again next sync.
      // When it can't, only places both on the account and already in this browser's list count as synced:
      // uploads that succeeded stay recorded, and incoming places that weren't stored don't.
      const kept = stored ? synced : (() => { const here = new Set(latestCanonical); return synced.filter((x) => here.has(x)); })();
      ledger.baseline = kept.filter((x) => !refused.has(x));
      ledger.lastSync = Date.now();
      write(SYNC_KEY, ledger);
      problem = !stored ? "This browser’s storage is full, so some saved places couldn’t be kept here."
        : full ? "Your RivSpotter journal is full, so some places and trips are saved only in this browser." : "";
      if (during.added.length || during.removed.length || tripsEditedSince(tripChanges.seen)) scheduleSync(500);
      await publishAwards();
      window.dispatchEvent(new Event("rivspotter:saved-synced"));
    } catch (error) {
      if (error.code !== "signed_out" && error.code !== "account_changed") problem = error.message;
      if (account?.profile?.id === id) write(SYNC_KEY, ledger);
    } finally {
      syncing = false; notify();
      if (syncAgain) { syncAgain = false; scheduleSync(500); }
    }
  }
  function scheduleSync(delay = 1500) {
    if (!account?.syncOn) return;
    clearTimeout(timer); timer = setTimeout(sync, delay);
  }

  window.addEventListener("rivspotter:saved-edited", () => scheduleSync());
  window.addEventListener("rivspotter:trips-edited", (ev) => {
    const ids = Array.isArray(ev.detail?.ids) ? ev.detail.ids : [];
    if (ids.length) {
      const edits = read(TRIP_EDITS_KEY, {}) || {}, at = Date.now();
      for (const id of ids) edits["trip:" + String(id).toUpperCase()] = at;
      write(TRIP_EDITS_KEY, edits);
    }
    scheduleSync();
  });
  window.addEventListener("storage", (ev) => { if (ev.key === SAVED_KEY) { window.dispatchEvent(new Event("rivspotter:saved-synced")); scheduleSync(); } if (ev.key === TRIPS_KEY) scheduleSync(); if (ev.key === ACCOUNT_KEY) {
    // Another tab signed in, out, refreshed, or switched accounts. The shared access token is
    // checked against the account on every use, so only the account needs reloading here.
    account = read(ACCOUNT_KEY, null); notify();
  } });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") scheduleSync(300); });
  scheduleSync(300);

  // --- The account card and Visited list on the You page ------------------------------------
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const appleLogo = '<svg viewBox="0 0 17 20" width="15" height="18" aria-hidden="true" fill="currentColor"><path d="M14.1 10.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9 0 0-2.7-1-2.7-4.1ZM11.5 3C12.2 2.2 12.7 1.1 12.5 0c-1 0-2.2.7-2.9 1.5-.6.7-1.2 1.8-1.1 2.9 1.1.1 2.2-.6 3-1.4Z"/></svg>';
  function relative(ms) {
    const mins = Math.round((Date.now() - ms) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} min ago`;
    const hours = Math.round(mins / 60);
    return hours < 24 ? `${hours} hr ago` : new Date(ms).toLocaleDateString();
  }
  function renderCard(el, s) {
    if (!s.available) { el.hidden = true; return; }
    el.hidden = false;
    const note = s.problem ? `<p class="account-problem">${esc(s.problem)}</p>` : "";
    if (!s.profile) {
      el.innerHTML = `<h2>RivSpotter Account</h2><p>Optional. Sign in to sync your saved places and trips with the RivSpotter app on iPhone and your other browsers, and to see the visits you log in the app. Your journal stays private.</p><button class="button apple-sign-in" type="button" data-account="sign-in">${appleLogo}<span>Sign in with Apple</span></button>${note}`;
      return;
    }
    const p = s.profile, name = p.displayName || p.alias;
    const status = !s.syncOn ? "Journal sync is off" : s.syncing ? "Syncing…" : s.lastSync ? `Synced ${relative(s.lastSync)}` : "Journal sync is on";
    const ask = s.askToSync
      ? `<p>Sync your saved places and trips to your account, so they appear in the iPhone app and your other browsers?</p><div class="account-actions"><button class="button primary" type="button" data-account="sync-on">Sync My Journal</button><button class="button" type="button" data-account="sync-off">Not Now</button></div>`
      : `<div class="account-actions">${s.syncOn ? `<button class="button" type="button" data-account="sync"${s.syncing ? " disabled" : ""}>Sync Now</button>` : `<button class="button primary" type="button" data-account="sync-on">Turn On Journal Sync</button>`}</div>`;
    const face = p.avatarUrl ? `<img src="${esc(p.avatarUrl)}" alt="">` : esc(name.slice(0, 1).toUpperCase());
    el.innerHTML = `<div class="account-head"><span class="account-avatar" aria-hidden="true">${face}</span><div><h2>${esc(name)}</h2><p class="muted">${esc(status)}</p></div></div>${ask}${note}
      <details class="account-settings"><summary>Account Settings</summary>
        <form data-account="rename"><label for="account-name">Display Name</label><div class="account-row"><input id="account-name" name="name" maxlength="30" autocomplete="nickname" placeholder="${esc(p.alias)}" value="${esc(p.displayName || "")}"><button class="button" type="submit">Save Name</button></div>
        <p class="muted">Optional, 2 to 30 characters. Without one, you appear as ${esc(p.alias)}. Your journal is never public.</p></form>
        <h3 class="account-subhead">Profile Picture</h3>
        <div class="account-photo"><span class="account-photo-preview" aria-hidden="true">${face}</span>
          <div class="account-photo-actions"><label class="button account-photo-button${s.avatarBusy ? " is-busy" : ""}">${s.avatarBusy ? "Uploading…" : p.avatarUrl ? "Change Photo" : "Add Photo"}<input class="sr-only" type="file" accept="image/*" data-account="avatar-file"${s.avatarBusy ? " disabled" : ""}></label>${p.avatarUrl && !s.avatarBusy ? '<button class="text-button account-photo-remove" type="button" data-account="avatar-remove">Remove</button>' : ""}</div></div>
        <p class="muted">Optional. Shown next to your reviews and photos and on your public profile. Uploaded without location data.</p>
        ${pageSettingsHtml(p, s)}
        ${emailSettings(p, s)}
        ${s.syncOn ? '<button class="button" type="button" data-account="sync-off">Turn Off Journal Sync</button>' : ""}
        <button class="button" type="button" data-account="sign-out">Sign Out</button>
        <p class="muted">Signing out keeps your saved places in this browser.</p>
        <button class="button danger" type="button" data-account="delete">Delete Account</button>
        <p class="muted">Your account and its synced journal are hidden at once and permanently deleted after 30 days. Sign in again within 30 days to restore it.</p>
      </details>`;
  }
  // The public page: off until turned on, then each section separately.
  const PAGE_ROWS = [["checkIns", "Check-Ins", "Place, day and time of each visit."], ["awards", "Awards", "The awards you have earned and when."],
    ["posts", "Reviews and Photos", "Your posts are already public on each place."], ["baseCamp", "Base Camp", "Shows the Rivian place you picked as your Base Camp."]];
  function pageSettingsHtml(p, s) {
    const page = p.page || {}, url = p.handle ? `${location.origin}/u/${p.handle}` : "";
    const head = `<h3 class="account-subhead">Public Page</h3>
        <label class="account-toggle"><input type="checkbox" data-account="public"${p.isPublic ? " checked" : ""}> Public Page</label>`;
    if (!p.isPublic) return `${head}<p class="muted">Off. Turn it on for a page you can share, with your name, picture and only the sections you choose. Your notes and trips stay private.</p>`;
    return `${head}
        ${url ? `<div class="account-link"><a href="${esc(url)}" target="_blank" rel="noopener">${esc(url.replace(/^https?:\/\//, ""))}</a><button class="button" type="button" data-account="page-copy">${s.pageCopied ? "Copied" : "Copy Link"}</button></div>` : ""}
        <p class="muted">Anyone with the link can see your page. It shows your name, picture and only the sections you turn on below. If you change your name, the link changes with it and old links still work.</p>
        <h4 class="account-minorhead">Show on Your Page</h4>
        ${PAGE_ROWS.map(([key, label, hint]) => `<label class="account-toggle"><input type="checkbox" data-account="page" data-key="${key}"${page[key] ? " checked" : ""}> ${label}</label><p class="muted account-hint">${hint}</p>`).join("")}
        ${page.checkIns ? `<h4 class="account-minorhead">Check-In Privacy</h4>
        <label class="account-toggle"><input type="checkbox" data-account="page" data-key="waitADay"${page.waitADay !== false ? " checked" : ""}> Wait a Day</label><p class="muted account-hint">New check-ins appear the next day, not while you are there.</p>
        <p class="muted">To hide one visit, open it in the RivSpotter app and turn off Show on Public Page. Notes are never shared.</p>` : ""}`;
  }
  function emailSettings(p, s) {
    const note = '<p class="muted">Used only for the emails you choose. Never shown to anyone, shared or used for marketing.</p>';
    if (p.email) {
      return `<h3 class="account-subhead">Email</h3><p>${esc(p.email)}</p>
        <label class="account-toggle"><input type="checkbox" data-account="email-posts"${p.emailPrefs?.posts !== false ? " checked" : ""}> Updates About My Posts</label>
        <label class="account-toggle"><input type="checkbox" data-account="email-account"${p.emailPrefs?.account !== false ? " checked" : ""}> Account Notices</label>
        ${note}<button class="button" type="button" data-account="email-remove">Remove Email</button>`;
    }
    return `<form data-account="email"><label for="account-email">Email (Optional)</label><div class="account-row"><input id="account-email" name="email" type="email" autocomplete="email" maxlength="254" value="${esc(s.pendingEmail || "")}"><button class="button" type="submit">Send Confirmation Link</button></div></form>
      ${s.pendingEmail ? `<p class="muted" role="status">Check ${esc(s.pendingEmail)} for a confirmation link. It works for 24 hours.</p>` : ""}${note}`;
  }
  function renderVisits(el, s) {
    const visits = s.profile && s.syncOn ? [...s.visits].sort((a, b) => (visitTime(b.visitedAt) || 0) - (visitTime(a.visitedAt) || 0)) : [];
    el.hidden = !visits.length;
    el.innerHTML = visits.length ? `<h2>Visited</h2><p class="muted">${visits.length} ${visits.length === 1 ? "visit" : "visits"} logged in the RivSpotter app.</p><ul class="visit-list">${visits.map((v) => {
      const time = visitTime(v.visitedAt), day = time ? new Date(time) : null;
      return `<li><span class="visit-name">${esc(v.name)}</span><span class="muted">${esc([v.city, v.region].filter(Boolean).join(", "))}${day && !isNaN(day) ? " · " + esc(day.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })) : ""}</span></li>`;
    }).join("")}</ul>` : "";
  }
  const medal = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor"><path d="M7 2h4l1.5 4L14 2h3l-3 7.2A6 6 0 1 1 9.9 9.2L7 2Zm5 9a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0 1.6.9 1.9 2.1.3-1.5 1.4.4 2.1-1.9-1-1.9 1 .4-2.1-1.5-1.4 2.1-.3.9-1.9Z"/></svg>';
  let awardsDrawn = "", awardsRender = 0;
  async function renderAwards(el, s) {
    const run = ++awardsRender;
    const earned = s.profile && s.syncOn ? await earnedAwards().catch(() => null) : null;
    // A newer render (sync turned off, signed out, another account) wins over this one.
    if (run !== awardsRender) return;
    if (!earned || !window.RivAwards) { el.hidden = true; awardsDrawn = ""; return; }
    const at = new Map(earned.map((a) => [a.id, a.earnedAt]));
    const all = window.RivAwards.DEFINITIONS, ordered = [...all.filter((d) => at.has(d.id)), ...all.filter((d) => !at.has(d.id))];
    const html = `<h2>Awards</h2><p class="muted">${earned.length} of ${all.length} Earned${s.profile.isPublic && s.profile.page?.awards ? " · Shown on your public page" : ""}</p><ul class="award-grid">${ordered.map((d) => {
      const when = at.get(d.id);
      return `<li class="award${when ? " earned" : ""}"><span class="award-icon">${medal}</span><strong>${esc(d.name)}</strong><span class="muted">${when ? "Earned " + esc(new Date(when).toLocaleDateString(undefined, { dateStyle: "medium" })) : esc(d.detail)}</span></li>`;
    }).join("")}</ul>`;
    if (html !== awardsDrawn) { el.innerHTML = html; awardsDrawn = html; }
    el.hidden = false;
  }
  function mount() {
    const card = document.getElementById("account-card"), visits = document.getElementById("visited-results"), awards = document.getElementById("award-results");
    if (!card) return;
    card.addEventListener("click", async (ev) => {
      const action = ev.target.closest("[data-account]")?.dataset.account;
      if (action === "sign-in") signIn();
      else if (action === "sync-on") setSync(true);
      else if (action === "sync-off") setSync(false);
      else if (action === "sync") sync();
      else if (action === "sign-out") signOut();
      else if (action === "delete" && confirm("Delete your RivSpotter account? It’s permanently deleted after 30 days. Sign in again before then to restore it.")) deleteAccount();
    });
    card.addEventListener("change", (ev) => {
      const action = ev.target.dataset?.account;
      if (action === "public") setPublic(ev.target.checked);
      else if (action === "page") setPage({ [ev.target.dataset.key]: ev.target.checked });
      else if (action === "avatar-file") { const file = ev.target.files?.[0]; ev.target.value = ""; if (file) setAvatar(file); }
      else if (action === "email-posts") setEmailPref("posts", ev.target.checked);
      else if (action === "email-account") setEmailPref("account", ev.target.checked);
    });
    card.addEventListener("click", (ev) => {
      const action = ev.target.closest("[data-account]")?.dataset.account;
      if (action === "email-remove" && confirm("Remove your email address? RivSpotter won’t email you anymore.")) removeEmail();
      else if (action === "avatar-remove" && confirm("Remove your profile picture?")) removeAvatar();
    });
    card.addEventListener("submit", (ev) => {
      const action = ev.target.dataset.account;
      if (action === "rename") { ev.preventDefault(); rename(ev.target.elements.name.value); }
      else if (action === "email") { ev.preventDefault(); requestEmail(ev.target.elements.email.value); }
    });
    // An email confirmed in another tab or on another device shows up when this page is back.
    refreshProfile();
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshProfile(); });
    card.addEventListener("click", async (ev) => {
      if (ev.target.closest("[data-account]")?.dataset.account !== "page-copy") return;
      const handle = account?.profile?.handle;
      if (!handle) return;
      try { await navigator.clipboard.writeText(`${location.origin}/u/${handle}`); pageCopied = true; notify(); setTimeout(() => { pageCopied = false; notify(); }, 2500); } catch {}
    });
    window.RivAccount.subscribe((s) => {
      // Keep the settings open, and any name being typed, across re-renders from background syncs.
      const open = card.querySelector("details.account-settings")?.open;
      const input = document.activeElement?.matches?.("#account-name, #account-email") ? document.activeElement : null;
      const typing = input ? { id: input.id, value: input.value } : null;
      renderCard(card, s);
      if (open) card.querySelector("details.account-settings")?.setAttribute("open", "");
      if (typing) { const next = card.querySelector("#" + typing.id); if (next) { next.value = typing.value; next.focus(); } }
      if (visits) renderVisits(visits, s);
      if (awards) renderAwards(awards, s);
    });
  }

  /** A signed-in call to the RivSpotter service, for features built on the account (posts, moderation). */
  async function request(method, path, body) { return api(method, path, { body, token: await token() }); }
  window.RivAccount = { state, signIn, setSync, signOut, deleteAccount, rename, sync, setPublic, setPage, earnedAwards, request,
    requestEmail, removeEmail, setEmailPref, refreshProfile, setAvatar, removeAvatar,
    subscribe(fn) { listeners.add(fn); fn(state()); return () => listeners.delete(fn); } };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
})();
