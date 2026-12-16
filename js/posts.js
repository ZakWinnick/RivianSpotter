/* Reviews and photos on places, and the moderation queue for moderators. Anyone can read a
   place's posts; posting, reporting and deleting go through the RivSpotter account
   (window.RivAccount). Photos are redrawn in the browser before upload, so only the picture
   leaves the device: no location or other camera data. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RivPosts = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";
  const API = "https://nap82e5n7f.execute-api.us-east-1.amazonaws.com";
  const MAX_EDGE = 2048, MAX_BYTES = 8 * 1024 * 1024, MAX_REVIEW = 1000, MAX_CAPTION = 200, AVATAR_EDGE = 512;
  const FRESH_MS = 60 * 1000;
  const REASONS = [["spam", "Spam"], ["offensive", "Offensive"], ["wrong-place", "Wrong Place"],
    ["personal-info", "Personal Info"], ["other", "Something Else"]];
  const CAMERA = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7"/></svg>';

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const when = (ms) => { try { return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); } catch { return ""; } };

  /** The size a photo is redrawn at: its longest side at most MAX_EDGE, never enlarged. */
  function fitSize(width, height, max = MAX_EDGE) {
    const scale = Math.min(1, max / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  }

  /** The centered square a profile picture is cut from, and the size it's drawn at (never enlarged). */
  function squareCrop(width, height, max = AVATAR_EDGE) {
    const side = Math.min(width, height);
    return { sx: Math.round((width - side) / 2), sy: Math.round((height - side) / 2), side, size: Math.max(1, Math.min(side, max)) };
  }

  const account = () => root.RivAccount?.state?.() || { available: false, profile: null };
  let toastTimer = null;
  function toast(text) {
    let el = document.getElementById("toast");
    if (!el) { el = document.createElement("div"); el.id = "toast"; el.className = "toast"; el.setAttribute("role", "status"); document.body.append(el); }
    clearTimeout(toastTimer);
    el.textContent = text; el.hidden = false;
    toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
  }
  const isModerator = (profile) => (profile?.roles || []).some((r) => r === "moderator" || r === "admin");

  // ---- Rendering (pure, so it can be tested without a browser) ----

  function postHtml(post, { me, reporting = "" } = {}) {
    const own = me && post.author?.id === me;
    const photo = post.photoUrl ? `<img class="post-photo" src="${esc(post.photoUrl)}" alt="${esc(post.text ? "Photo: " + post.text : "Photo of this place")}" loading="lazy" decoding="async">` : "";
    const text = post.text ? `<p class="post-text">${esc(post.text)}</p>` : "";
    let actions = "";
    if (reporting === post.id) {
      actions = `<form class="report-form" data-posts-report="${esc(post.id)}"><label for="reason-${esc(post.id)}">Reason</label><select id="reason-${esc(post.id)}" name="reason">${REASONS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select><button class="button" type="submit">Send Report</button><button class="button" type="button" data-posts-cancel>Cancel</button></form>`;
    } else if (own) {
      actions = `<button class="text-button" type="button" data-posts-delete="${esc(post.id)}">Delete</button>`;
    } else if (me) {
      actions = `<button class="text-button" type="button" data-posts-flag="${esc(post.id)}">Report</button>`;
    }
    return `<li class="post" data-post="${esc(post.id)}"><div class="post-meta">${authorHtml(post.author)}<time datetime="${esc(new Date(post.createdAt || 0).toISOString())}">${esc(when(post.createdAt))}</time></div>${photo}${text}${actions ? `<div class="post-actions">${actions}</div>` : ""}</li>`;
  }

  /** A profile picture, or the name's first letter when there isn't one. Decorative: the name is beside it. */
  function avatarHtml(person, cls = "post-avatar") {
    const name = String(person?.name || person?.displayName || person?.alias || "R");
    const url = person?.avatarUrl;
    return `<span class="${cls}" aria-hidden="true">${url ? `<img src="${esc(url)}" alt="" loading="lazy" decoding="async">` : esc(name.slice(0, 1).toUpperCase())}</span>`;
  }

  /** The author's picture and name; the name is a button that opens their profile when they've made it public. */
  function authorHtml(author) {
    const name = esc(author?.name || "RivSpotter Member");
    const who = !author?.id || !author.isPublic ? `<strong>${name}</strong>`
      : `<button class="post-author" type="button" data-posts-author="${esc(author.id)}" aria-haspopup="dialog">${name}</button>`;
    return `<span class="post-who">${avatarHtml(author)}${who}</span>`;
  }

  const monthYear = (ms) => { try { return new Date(ms).toLocaleDateString("en-US", { month: "long", year: "numeric" }); } catch { return ""; } };

  /** A public profile: name, member since and earned awards in the order the app lists them. */
  function profileHtml(view, definitions = root.RivAwards?.DEFINITIONS || []) {
    const close = `<button class="button profile-close" type="button" data-profile-close>Close</button>`;
    if (!view || view.loading) return `<p class="muted" role="status">Loading profile…</p>${close}`;
    if (view.missing) return `<h2 id="profile-title">Profile Not Available</h2><p class="muted">This member’s profile isn’t public.</p>${close}`;
    if (view.failed) return `<h2 id="profile-title">Profile Not Available</h2><p class="muted">The profile couldn’t load. Try again later.</p>${close}`;
    const p = view.profile || {};
    const earnedAt = new Map((p.awards || []).filter((a) => a && a.id).map((a) => [a.id, a.earnedAt]));
    const awards = definitions.filter((d) => earnedAt.has(d.id));
    const since = p.memberSince ? `<p class="muted">Member Since ${esc(monthYear(p.memberSince))}</p>` : "";
    const list = awards.length
      ? `<ul class="profile-awards">${awards.map((d) => `<li><strong>${esc(d.name)}</strong><span>${esc(d.detail || "")}</span>${earnedAt.get(d.id) ? `<time datetime="${esc(new Date(earnedAt.get(d.id)).toISOString())}">${esc(when(earnedAt.get(d.id)))}</time>` : ""}</li>`).join("")}</ul>`
      : `<p class="muted">No awards yet.</p>`;
    const count = definitions.length ? `<span class="muted">${awards.length} of ${definitions.length}</span>` : "";
    return `${avatarHtml({ name: p.displayName || p.alias, avatarUrl: p.avatarUrl }, "profile-avatar")}<h2 id="profile-title">${esc(p.displayName || p.alias || "RivSpotter Member")}</h2>${p.displayName && p.alias ? `<p class="muted">${esc(p.alias)}</p>` : ""}${since}${p.handle ? `<a class="button profile-page-link" href="/u/${encodeURIComponent(p.handle)}">View Public Page</a>` : ""}${awards.length ? `<div class="profile-awards-head"><h3>Awards</h3>${count}</div>${list}` : ""}${close}`;
  }

  function composerHtml(placeId, { signedIn, available, draft = "", photo = null, busy = false, error = "" }) {
    if (!available) return "";
    if (!signedIn) return `<p class="muted posts-signin"><a href="/saved.html">Sign in with Apple on the You page</a> to add a review or photo.</p>`;
    const id = esc(placeId);
    // Its own form, so Enter in the caption posts the photo and never the review.
    const photoBlock = photo
      ? `<form class="post-preview" data-posts-photo-form><img src="${esc(photo.url)}" alt="Selected photo"><div class="post-preview-fields"><label for="caption-${id}">Caption (Optional)</label><input id="caption-${id}" name="caption" maxlength="${MAX_CAPTION}" value="${esc(photo.caption || "")}"><div class="account-row"><button class="button primary" type="submit" data-posts-send-photo${busy ? " disabled" : ""}>${busy ? "Posting…" : "Post Photo"}</button><button class="button" type="button" data-posts-clear-photo${busy ? " disabled" : ""}>Cancel</button></div></div></form>`
      : "";
    return `<div class="post-composer"><form class="post-composer-form" data-posts-form><label for="review-${id}" class="sr-only">Write a Review</label><textarea id="review-${id}" name="review" rows="3" maxlength="${MAX_REVIEW}" placeholder="What should other drivers know about this place?"${busy ? " disabled" : ""}>${esc(draft)}</textarea><div class="account-row"><button class="button primary" type="submit"${busy ? " disabled" : ""}>Post Review</button><label class="button post-photo-button">${CAMERA}Add Photo<input class="sr-only" type="file" accept="image/*" data-posts-photo${busy ? " disabled" : ""}></label></div></form>${photoBlock}${error ? `<p class="notice warning" role="alert">${esc(error)}</p>` : ""}<p class="fine-print">Posts appear right away and can be reported. Photos are uploaded without location data.</p></div>`;
  }

  function sectionHtml(placeId, view) {
    const { posts = null, failed = false } = view;
    let list;
    if (failed) list = `<p class="muted">Reviews and photos couldn’t load. Try again later.</p>`;
    else if (!posts) list = `<p class="muted">Loading reviews and photos…</p>`;
    else if (!posts.length) list = `<p class="muted">No reviews or photos yet.</p>`;
    else list = `<ul class="post-list">${posts.map((p) => postHtml(p, view)).join("")}</ul>`;
    return `<h2><span class="tile tile-record">${CAMERA}</span>Reviews &amp; Photos</h2>${composerHtml(placeId, view)}${list}`;
  }

  /** A place's name where the page has the location list, otherwise its ID. */
  function placeName(id) {
    // locations.js declares its list with const, so it's a global name rather than a window property.
    let all = [];
    try { all = [...(typeof rivianLocations !== "undefined" ? rivianLocations : []), ...(typeof rivianChargingLocations !== "undefined" ? rivianChargingLocations : [])]; } catch {}
    return all.find((x) => String(x.id) === String(id))?.name || `Place ${id}`;
  }

  function queueHtml(posts, { reasons = {} } = {}) {
    if (!posts.length) return `<h2>Moderation Queue</h2><p class="muted">Nothing to review.</p>`;
    return `<h2>Moderation Queue</h2><p class="muted">${posts.length} ${posts.length === 1 ? "post" : "posts"} reported</p><ul class="post-list">${posts.map((p) => {
      const why = (p.reasons || reasons[p.id] || []).map((r) => (REASONS.find(([v]) => v === r) || [r, r])[1]);
      return `<li class="post" data-post="${esc(p.id)}"><div class="post-meta"><strong>${esc(p.author?.name || "RivSpotter Member")}</strong><time>${esc(when(p.createdAt))}</time></div><p class="fine-print"><a href="/?location=${encodeURIComponent(p.placeId)}">${esc(placeName(p.placeId))}</a> · ${p.status === "hidden" ? "Hidden" : "Live"} · ${Number(p.reports) || 0} ${Number(p.reports) === 1 ? "report" : "reports"}${why.length ? ` · ${esc([...new Set(why)].join(", "))}` : ""}</p>${p.photoUrl ? `<img class="post-photo queue-photo" src="${esc(p.photoUrl)}" alt="Reported photo" loading="lazy">` : ""}${p.text ? `<p class="post-text">${esc(p.text)}</p>` : ""}<div class="post-actions"><button class="button" type="button" data-queue="keep" data-id="${esc(p.id)}">Keep</button><button class="button danger" type="button" data-queue="remove" data-id="${esc(p.id)}">Remove</button></div></li>`;
    }).join("")}</ul>`;
  }

  if (typeof document === "undefined") return { fitSize, squareCrop, avatarHtml, postHtml, authorHtml, profileHtml, composerHtml, sectionHtml, queueHtml, REASONS };

  // ---- Network ----

  async function publicGet(path) {
    const res = await fetch(API + path, { headers: { Accept: "application/json" } });
    if (!res.ok) { const error = new Error("load_failed"); error.status = res.status; throw error; }
    return res.json();
  }

  // ---- Public profiles ----

  let profileDialog = null, profileFor = "", profileOpener = null;
  function paintProfile(view) {
    if (!profileDialog) return;
    profileDialog.innerHTML = profileHtml(view);
  }
  /** Opens the profile of a post's author in a dialog. Private or missing profiles say so. */
  async function openProfile(id, opener) {
    if (!profileDialog) {
      profileDialog = document.createElement("dialog");
      profileDialog.className = "profile-dialog";
      profileDialog.setAttribute("aria-labelledby", "profile-title");
      profileDialog.addEventListener("click", (ev) => {
        // A click on the backdrop lands on the dialog itself; inside, only Close closes it.
        if (ev.target === profileDialog || ev.target.closest("[data-profile-close]")) profileDialog.close();
      });
      // Escape closes only the profile: the map's place details underneath stay open.
      profileDialog.addEventListener("keydown", (ev) => { if (ev.key === "Escape") ev.stopPropagation(); });
      profileDialog.addEventListener("close", () => { profileFor = ""; profileOpener?.focus?.(); profileOpener = null; });
      document.body.append(profileDialog);
    }
    profileFor = id; profileOpener = opener || null;
    paintProfile({ loading: true });
    if (!profileDialog.open) profileDialog.showModal();
    let view;
    try { view = { profile: await publicGet(`/v1/profiles/${encodeURIComponent(id)}`) }; }
    catch (error) { view = error.status === 404 ? { missing: true } : { failed: true }; }
    if (profileFor === id) { paintProfile(view); profileDialog.querySelector("[data-profile-close]")?.focus(); }
  }
  async function signed(method, path, body) {
    if (!root.RivAccount?.request) throw new Error("Sign in first.");
    return root.RivAccount.request(method, path, body);
  }

  /** Redraws a photo as a JPEG at most MAX_EDGE on its long side, upright, with no metadata. */
  async function decode(file) {
    let source, width, height;
    try {
      source = await createImageBitmap(file, { imageOrientation: "from-image" });
      width = source.width; height = source.height;
    } catch {
      // Safari decodes some formats (HEIC) only through an image element, which also applies orientation.
      const url = URL.createObjectURL(file);
      try {
        source = await new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = url; });
        width = source.naturalWidth; height = source.naturalHeight;
      } catch { throw new Error("That photo couldn’t be read. Try a JPEG or PNG."); }
      finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
    }
    return { source, width, height };
  }
  async function encode(canvas) {
    for (const quality of [0.85, 0.72, 0.6]) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= MAX_BYTES) return blob;
    }
    throw new Error("That photo is too large. Try a smaller one.");
  }
  async function prepare(file) {
    const { source, width, height } = await decode(file);
    const size = fitSize(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = size.width; canvas.height = size.height;
    canvas.getContext("2d").drawImage(source, 0, 0, size.width, size.height);
    source.close?.();
    return encode(canvas);
  }
  /** A profile picture: the centered square of the photo, redrawn as a JPEG with no metadata. */
  async function prepareAvatar(file) {
    const { source, width, height } = await decode(file);
    const crop = squareCrop(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = crop.size;
    canvas.getContext("2d").drawImage(source, crop.sx, crop.sy, crop.side, crop.side, 0, 0, crop.size, crop.size);
    source.close?.();
    return encode(canvas);
  }

  // ---- Place sections ----

  const cache = new Map();   // placeId -> { at, posts }
  const drafts = new Map();  // placeId -> review text
  const photos = new Map();  // placeId -> { blob, url, caption }
  const views = new Map();   // placeId -> transient view state
  const mounted = new Set(); // sections on the page
  const edits = new Map();   // placeId -> count of changes made here, so an older read can't undo them

  function viewFor(placeId) {
    const s = account();
    const v = views.get(placeId) || {};
    return { ...v, posts: cache.get(placeId)?.posts || null, me: s.profile?.id || null, signedIn: !!s.profile,
      available: !!s.available, draft: drafts.get(placeId) || "", photo: photos.get(placeId) || null };
  }
  function paint(section) {
    const placeId = section.dataset.posts;
    const focused = document.activeElement && section.contains(document.activeElement) ? document.activeElement.id : "";
    section.innerHTML = sectionHtml(placeId, viewFor(placeId));
    if (focused) document.getElementById(focused)?.focus();
  }
  const paintPlace = (placeId) => { for (const s of mounted) if (s.isConnected && s.dataset.posts === placeId) paint(s); };
  function setView(placeId, patch) { views.set(placeId, { ...(views.get(placeId) || {}), ...patch }); paintPlace(placeId); }

  async function load(placeId, force = false) {
    const hit = cache.get(placeId);
    if (!force && hit && Date.now() - hit.at < FRESH_MS) return;
    const before = edits.get(placeId) || 0;
    try {
      const data = await publicGet(`/v1/places/${encodeURIComponent(placeId)}/posts`);
      // A post or deletion made while this read was out is newer than its answer: keep it, and
      // read again on the next visit.
      if ((edits.get(placeId) || 0) !== before) { const hit = cache.get(placeId); if (hit) hit.at = 0; return; }
      cache.set(placeId, { at: Date.now(), posts: data.posts || [] });
      setView(placeId, { failed: false });
    } catch {
      if (!cache.get(placeId)) setView(placeId, { failed: true });
    }
  }

  function wire(section) {
    if (section.dataset.postsWired) return;
    section.dataset.postsWired = "1";
    const placeId = section.dataset.posts;
    section.addEventListener("input", (ev) => {
      if (ev.target.name === "review") drafts.set(placeId, ev.target.value);
      if (ev.target.name === "caption" && photos.get(placeId)) photos.get(placeId).caption = ev.target.value;
    });
    section.addEventListener("change", async (ev) => {
      if (!ev.target.matches("[data-posts-photo]")) return;
      const file = ev.target.files?.[0];
      ev.target.value = "";
      if (!file) return;
      try {
        const blob = await prepare(file);
        const old = photos.get(placeId);
        if (old) URL.revokeObjectURL(old.url);
        photos.set(placeId, { blob, url: URL.createObjectURL(blob), caption: "" });
        setView(placeId, { error: "" });
      } catch (error) { setView(placeId, { error: error.message }); }
    });
    section.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const form = ev.target;
      if (form.matches("[data-posts-form]")) {
        const text = (drafts.get(placeId) || "").trim();
        if (!text) { setView(placeId, { error: "Write something first." }); return; }
        await send(placeId, { kind: "review", text }, () => drafts.delete(placeId));
      } else if (form.matches("[data-posts-photo-form]")) {
        const photo = photos.get(placeId);
        if (photo) await send(placeId, null, () => { URL.revokeObjectURL(photo.url); photos.delete(placeId); }, photo);
      } else if (form.matches("[data-posts-report]")) {
        const id = form.dataset.postsReport, reason = form.reason.value;
        try {
          await signed("POST", `/v1/posts/${id}/report`, { reason });
          setView(placeId, { reporting: "" });
          toast("Thanks. A moderator will take a look.");
        } catch (error) { setView(placeId, { reporting: "", error: error.message }); }
      }
    });
    section.addEventListener("click", async (ev) => {
      const b = ev.target.closest("button");
      if (!b) return;
      if (b.hasAttribute("data-posts-author")) openProfile(b.dataset.postsAuthor, b);
      else if (b.hasAttribute("data-posts-flag")) setView(placeId, { reporting: b.dataset.postsFlag });
      else if (b.hasAttribute("data-posts-cancel")) setView(placeId, { reporting: "" });
      else if (b.hasAttribute("data-posts-clear-photo")) { const p = photos.get(placeId); if (p) URL.revokeObjectURL(p.url); photos.delete(placeId); paintPlace(placeId); }
      else if (b.hasAttribute("data-posts-delete")) {
        const id = b.dataset.postsDelete;
        if (!root.confirm?.("Delete this post? This can’t be undone.")) return;
        try {
          await signed("DELETE", `/v1/posts/${id}`);
          edits.set(placeId, (edits.get(placeId) || 0) + 1);
          const hit = cache.get(placeId);
          if (hit) hit.posts = hit.posts.filter((p) => p.id !== id);
          setView(placeId, { error: "" });
        } catch (error) { setView(placeId, { error: error.message }); }
      }
    });
  }

  async function send(placeId, body, done, photo = null) {
    setView(placeId, { busy: true, error: "" });
    try {
      if (photo) {
        const up = await signed("POST", "/v1/photos/upload", { contentType: "image/jpeg", bytes: photo.blob.size });
        let res;
        try { res = await fetch(up.uploadUrl, { method: "PUT", headers: up.uploadHeaders || { "Content-Type": "image/jpeg" }, body: photo.blob }); }
        catch { throw new Error("The photo couldn’t upload. Check your connection and try again."); }
        if (!res.ok) throw new Error("The photo couldn’t upload. Try again.");
        body = { kind: "photo", photoKey: up.photoKey, text: (photo.caption || "").trim() };
      }
      const post = await signed("POST", `/v1/places/${encodeURIComponent(placeId)}/posts`, body);
      edits.set(placeId, (edits.get(placeId) || 0) + 1);
      const hit = cache.get(placeId) || { at: 0, posts: [] };
      hit.posts = [post, ...hit.posts.filter((p) => p.id !== post.id)];
      cache.set(placeId, hit);
      done();
      setView(placeId, { busy: false, failed: false });
    } catch (error) {
      setView(placeId, { busy: false, error: error.message || "That couldn’t be posted. Try again." });
    }
  }

  /** Fills every [data-posts] section inside `container`. Safe to call after each re-render. */
  function mount(container = document) {
    for (const section of container.querySelectorAll("[data-posts]")) {
      mounted.add(section);
      wire(section);
      paint(section);
      load(section.dataset.posts);
    }
    for (const s of [...mounted]) if (!s.isConnected) mounted.delete(s);
  }

  // ---- Moderation queue (You page) ----

  async function mountQueue(section) {
    if (!section) return;
    let loadedFor = "";
    const refresh = async () => {
      try {
        const data = await signed("GET", "/v1/moderation/queue");
        section.innerHTML = queueHtml(data.posts || []);
      } catch (error) { section.innerHTML = `<h2>Moderation Queue</h2><p class="notice warning">${esc(error.message)}</p>`; }
    };
    section.addEventListener("click", async (ev) => {
      const b = ev.target.closest("[data-queue]");
      if (!b) return;
      if (b.dataset.queue === "remove" && !root.confirm?.("Remove this post for good?")) return;
      b.disabled = true;
      try { await signed("POST", `/v1/moderation/posts/${b.dataset.id}`, { action: b.dataset.queue }); }
      catch (error) { toast(error.message); }
      await refresh();
    });
    root.RivAccount?.subscribe?.((s) => {
      const on = isModerator(s.profile);
      section.hidden = !on;
      const who = on ? s.profile.id : "";
      if (on && who !== loadedFor) { loadedFor = who; section.innerHTML = "<h2>Moderation Queue</h2><p class=\"muted\">Loading…</p>"; refresh(); }
      if (!on) loadedFor = "";
    });
  }

  root.RivAccount?.subscribe?.(() => { for (const s of mounted) if (s.isConnected) paint(s); });
  const start = () => mountQueue(document.getElementById("moderation-queue"));
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();

  return { mount, mountQueue, openProfile, prepareAvatar, fitSize, squareCrop, avatarHtml, postHtml, authorHtml, profileHtml, composerHtml, sectionHtml, queueHtml, REASONS };
});
