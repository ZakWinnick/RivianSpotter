'use strict';
// Photos and reviews on places. Posts go live at once; three reports from different people hide
// one until a moderator keeps or removes it. Each post is one item ("POST#<id>"), listed under its
// place and its author; photos live in S3 under photos/<post id>.jpg.
const crypto = require('node:crypto');
const { HttpError } = require('./http');

const PLACE_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const POST_ID = /^[0-9a-f-]{36}$/;
const MAX_REVIEW = 1000;
const MAX_CAPTION = 200;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PER_DAY = 20;
const HIDE_AT_REPORTS = 3;
const PAGE = 50;
const REASONS = new Set(['spam', 'offensive', 'wrong-place', 'personal-info', 'other']);

function cleanText(value, max, required) {
  const text = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() : '';
  if (required && !text) throw new HttpError(400, 'invalid_text', 'Write something first.');
  if (text.length > max) throw new HttpError(400, 'invalid_text', `Keep it under ${max} characters.`);
  return text;
}

function createPosts({ store, photos, now = () => Date.now(), notify = async () => {} }) {
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  const placeSort = (post) => `POST#${String(post.createdAt).padStart(15, '0')}#${post.id}`;

  async function get(id) {
    if (!POST_ID.test(String(id))) return null;
    const item = await store.get(`POST#${id}`, 'POST');
    return item ? item.post : null;
  }
  /** Read-modify-write on a post, conditioned on its version, retried on a conflict. */
  async function mutate(id, change) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const item = await store.get(`POST#${id}`, 'POST');
      if (!item) throw new HttpError(404, 'not_found');
      const result = await change(item.post);
      if (await store.putIf({ pk: `POST#${id}`, sk: 'POST', post: item.post, version: item.version + 1 }, 'version', item.version)) {
        return result === undefined ? item.post : result;
      }
    }
    throw new HttpError(409, 'conflict', 'This post changed at the same time. Try again.');
  }

  /** A short-lived URL the app or site uploads one JPEG to, before posting it. */
  async function uploadUrl(user, { contentType, bytes } = {}) {
    if (contentType !== 'image/jpeg') throw new HttpError(400, 'invalid_photo', 'Photos are uploaded as JPEG.');
    if (!Number.isInteger(bytes) || bytes < 1 || bytes > MAX_PHOTO_BYTES) throw new HttpError(413, 'photo_too_large', 'Photos can be up to 8 MB.');
    const key = `pending/${user.id}/${crypto.randomUUID()}.jpg`;
    return { photoKey: key, ...(await photos.uploadUrl(key, contentType, bytes)) };
  }

  async function create(user, placeId, body = {}) {
    if (!PLACE_ID.test(String(placeId))) throw new HttpError(400, 'invalid_place');
    const kind = body.kind;
    if (kind !== 'review' && kind !== 'photo') throw new HttpError(400, 'invalid_kind');
    const text = kind === 'review' ? cleanText(body.text, MAX_REVIEW, true) : cleanText(body.text, MAX_CAPTION, false);
    if (kind === 'photo' && (typeof body.photoKey !== 'string' || !body.photoKey.startsWith(`pending/${user.id}/`) || body.photoKey.includes('..'))) {
      throw new HttpError(400, 'invalid_photo');
    }
    // An upload that isn't there yet is refused before anything counts against the day.
    if (kind === 'photo') {
      const size = await photos.size(body.photoKey);
      if (!size) throw new HttpError(400, 'invalid_photo', 'The photo didn’t finish uploading. Try again.');
      if (size > MAX_PHOTO_BYTES) throw new HttpError(413, 'photo_too_large', 'Photos can be up to 8 MB.');
    }
    const at = now();
    const post = { id: crypto.randomUUID(), placeId: String(placeId), userId: user.id, kind, text, photoKey: null,
      status: 'live', reports: 0, createdAt: at };
    // The daily limit and the author's list entry are written together, so a burst can't pass it.
    const counter = { pk: `USER#${user.id}`, sk: `POSTDAY#${day(at)}`, field: 'count' };
    const counted = await store.createCounted({ pk: `USER#${user.id}`, sk: `POSTREF#${post.id}`, postId: post.id, createdAt: at }, counter, PER_DAY);
    if (counted === 'full') throw new HttpError(429, 'too_many_posts', `You can post up to ${PER_DAY} times a day.`);
    try {
      if (kind === 'photo') {
        post.photoKey = `photos/${post.id}.jpg`;
        await photos.publish(body.photoKey, post.photoKey);
      }
      await store.put({ pk: `POST#${post.id}`, sk: 'POST', post, version: 0 });
      await store.put({ pk: `PLACE#${post.placeId}`, sk: placeSort(post), postId: post.id });
    } catch (error) {
      // Nothing was posted, and the day's allowance is given back. A published photo is deleted
      // first; if that fails, a removed record and the author's reference stay behind so the
      // account purge can find the photo and finish. Otherwise the record goes, then the reference.
      await store.delete(`PLACE#${post.placeId}`, placeSort(post)).catch(() => {});
      await store.increment(counter.pk, counter.sk, counter.field, -1).catch(() => {});
      let photoGone = true;
      if (post.photoKey) await photos.remove(post.photoKey).catch(() => { photoGone = false; });
      if (photoGone) {
        await store.delete(`POST#${post.id}`, 'POST');
        await store.delete(`USER#${user.id}`, `POSTREF#${post.id}`);
      } else {
        await store.put({ pk: `POST#${post.id}`, sk: 'POST', post: { ...post, status: 'removed', removedBy: 'failed' }, version: 0 }).catch(() => {});
      }
      if (error.code === 'not_jpeg') throw new HttpError(400, 'invalid_photo', 'That photo isn’t a JPEG we can read.');
      throw error;
    }
    return post;
  }

  /** How a post is shown: its author by display name or alias, and a photo URL valid for an hour. */
  async function present(list, { forModerator = false } = {}) {
    const ids = [...new Set(list.map((p) => p.userId))];
    const authors = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      for (const item of await store.batchGet(ids.slice(i, i + 100).map((id) => ({ pk: `USER#${id}`, sk: 'PROFILE' })))) {
        authors.set(item.user.id, item.user);
      }
    }
    const out = [];
    for (const post of list) {
      const author = authors.get(post.userId);
      // An account being deleted takes its posts down at once.
      if (!author || (author.deletion && !forModerator)) continue;
      out.push({ id: post.id, placeId: post.placeId, kind: post.kind, text: post.text, createdAt: post.createdAt,
        photoUrl: post.photoKey ? await photos.viewUrl(post.photoKey) : null,
        author: { id: author.id, name: author.displayName || author.alias, isPublic: Boolean(author.isPublic),
          avatarUrl: author.avatar?.key ? await photos.viewUrl(author.avatar.key) : null },
        ...(forModerator ? { status: post.status, reports: post.reports } : {}) });
    }
    return out;
  }

  /** The newest posts anyone can see for a place: live, by an account that isn't being deleted. */
  async function forPlace(placeId) {
    if (!PLACE_ID.test(String(placeId))) throw new HttpError(400, 'invalid_place');
    const refs = (await store.query(`PLACE#${placeId}`, 'POST#')).sort((a, b) => (a.sk < b.sk ? 1 : -1));
    const shown = [];
    // A page of references at a time, so hidden posts or deleting authors never hide older ones.
    for (let i = 0; i < refs.length && shown.length < PAGE; i += 100) {
      const page = refs.slice(i, i + 100);
      // In the references' order (newest first, ties by post ID), since a batch read returns any order.
      const byId = new Map((await store.batchGet(page.map((r) => ({ pk: `POST#${r.postId}`, sk: 'POST' })))).map((item) => [item.post.id, item.post]));
      const posts = page.map((r) => byId.get(r.postId)).filter((p) => p && p.status === 'live');
      shown.push(...(await present(posts)));
    }
    return { posts: shown.slice(0, PAGE) };
  }

  async function mine(user) {
    const refs = await store.query(`USER#${user.id}`, 'POSTREF#');
    const posts = [];
    for (let i = 0; i < refs.length; i += 100) {
      for (const item of await store.batchGet(refs.slice(i, i + 100).map((r) => ({ pk: `POST#${r.postId}`, sk: 'POST' })))) posts.push(item.post);
    }
    // A post that never finished being created isn't the author's to see.
    const own = posts.filter((p) => p.removedBy !== 'failed');
    own.sort((a, b) => b.createdAt - a.createdAt);
    const shown = await present(own, { forModerator: true });
    return { posts: shown.map(({ reports, ...post }) => post) };
  }

  /** An author's posts anyone can see (live, newest first), for their public page. */
  async function byAuthor(user, limit = 100) {
    const refs = (await store.query(`USER#${user.id}`, 'POSTREF#')).sort((a, b) => b.createdAt - a.createdAt);
    const live = [];
    // A batch of references at a time, so removed or hidden posts never push older live ones out.
    for (let i = 0; i < refs.length && live.length < limit; i += 100) {
      const page = refs.slice(i, i + 100);
      const byId = new Map((await store.batchGet(page.map((r) => ({ pk: `POST#${r.postId}`, sk: 'POST' })))).map((item) => [item.post.id, item.post]));
      live.push(...page.map((r) => byId.get(r.postId)).filter((p) => p && p.status === 'live'));
    }
    return (await present(live.slice(0, limit))).map(({ author, ...post }) => post);
  }

  /** Takes a post down for good: its place listing, its photo, and its queue entry. */
  async function takeDown(post, { strict = false } = {}) {
    await store.delete(`PLACE#${post.placeId}`, placeSort(post));
    // A permanent purge keeps its records until the photo is really gone, so a failure can be retried.
    if (post.photoKey) await photos.remove(post.photoKey).catch((error) => { if (strict) throw error; });
    if (post.queuedAt) await store.delete('MODQUEUE', `${String(post.queuedAt).padStart(15, '0')}#${post.id}`);
  }

  async function remove(user, id) {
    const before = await get(id);
    if (!before) throw new HttpError(404, 'not_found');
    const moderator = (user.roles || []).some((r) => r === 'moderator' || r === 'admin');
    if (before.userId !== user.id && !moderator) throw new HttpError(403, 'forbidden');
    const post = await mutate(id, (p) => { p.status = 'removed'; p.removedBy = before.userId === user.id ? 'author' : 'moderator'; });
    await takeDown(post);
    return { status: 204 };
  }

  async function report(user, id, { reason } = {}) {
    if (!REASONS.has(reason)) throw new HttpError(400, 'invalid_reason');
    const post = await get(id);
    if (!post || post.status === 'removed') throw new HttpError(404, 'not_found');
    if (post.userId === user.id) throw new HttpError(400, 'own_post');
    // One report per person per post. The marker is written first and marked counted only once
    // the post's count and the queue have it, so a retry after a failure finishes the job.
    const markerKey = { pk: `POST#${id}`, sk: `REPORT#${user.id}` };
    const marker = await store.get(markerKey.pk, markerKey.sk);
    if (marker?.counted) return { reported: true };
    // A marker left uncounted by an attempt that failed more than 15 s ago is finished here; one
    // still in flight (or a second request racing this one) is left to that attempt.
    if (marker && now() - marker.at < 15_000) return { reported: true };
    // The reporter's own reference comes first, so purging their account always finds the report.
    if (!marker) await store.put({ pk: `USER#${user.id}`, sk: `REPORTREF#${id}`, postId: id });
    if (!marker && !(await store.put({ ...markerKey, reason, at: now(), counted: false }, { ifAbsent: true }))) return { reported: true };
    let newlyQueued = false;
    const updated = await mutate(id, (p) => {
      // Removed meanwhile: nothing to report, and nothing to queue.
      if (p.status === 'removed') throw new HttpError(404, 'not_found');
      newlyQueued = !p.queuedAt;
      // Counted once per person: a retry after a later step failed doesn't count them again.
      p.reportedBy = p.reportedBy || [];
      if (!p.reportedBy.includes(user.id)) { p.reportedBy.push(user.id); p.reports = (p.reports || 0) + 1; }
      // Each time a post is queued it gets a new key, so cleanup of an earlier review never removes it.
      if (!p.queuedAt) { p.queuedAt = Math.max(now(), (p.lastQueuedAt || 0) + 1); p.lastQueuedAt = p.queuedAt; }
      if (p.reports >= HIDE_AT_REPORTS && p.status === 'live') p.status = 'hidden';
    });
    const queueKey = `${String(updated.queuedAt).padStart(15, '0')}#${id}`;
    await store.put({ pk: 'MODQUEUE', sk: queueKey, postId: id });
    await store.put({ ...markerKey, reason: marker?.reason || reason, at: marker?.at || now(), counted: true });
    // A removal that finished while the queue entry was written takes the entry with it.
    if ((await get(id))?.status === 'removed') await store.delete('MODQUEUE', queueKey);
    else if (newlyQueued) await notify({ type: 'moderation', postId: id }).catch(() => {});
    return { reported: true };
  }

  function requireModerator(user) {
    if (!(user.roles || []).some((r) => r === 'moderator' || r === 'admin')) throw new HttpError(403, 'forbidden');
  }

  async function queue(user) {
    requireModerator(user);
    const refs = (await store.query('MODQUEUE')).slice(0, 100);
    // One post can have an old entry and a new one; DynamoDB takes each key once.
    const ids = [...new Set(refs.map((r) => r.postId))];
    const byId = new Map((await store.batchGet(ids.map((postId) => ({ pk: `POST#${postId}`, sk: 'POST' })))).map((i) => [i.post.id, i.post]));
    const posts = [];
    for (const ref of refs) {
      const post = byId.get(ref.postId);
      // An entry left behind by an interrupted removal or review is cleared, not shown.
      const current = post && post.queuedAt && queueKey(post) === ref.sk;
      if (current && post.status !== 'removed') posts.push(post);
      else if (current) await finishRemoval(post).catch(() => {}); // a removal that stopped part way
      else await store.delete('MODQUEUE', ref.sk).catch(() => {});
    }
    posts.sort((a, b) => a.queuedAt - b.queuedAt);
    const shown = await present(posts, { forModerator: true });
    for (const post of shown) {
      post.reasons = (await store.query(`POST#${post.id}`, 'REPORT#')).map((r) => r.reason);
    }
    return { posts: shown };
  }

  const queueKey = (post, at = post.queuedAt) => `${String(at).padStart(15, '0')}#${post.id}`;

  /** Finishes a removal: takes the post down, then lets go of its queue entry. Safe to repeat. */
  async function finishRemoval(post) {
    await takeDown(post);
    await mutate(post.id, (p) => { if (p.queuedAt === post.queuedAt) delete p.queuedAt; });
  }

  /** A moderator keeps a reported post (live again, reports cleared) or removes it. */
  async function decide(user, id, { action } = {}) {
    requireModerator(user);
    if (action !== 'keep' && action !== 'remove') throw new HttpError(400, 'invalid_action');
    const before = await get(id);
    if (!before) throw new HttpError(404, 'not_found');
    // A removal whose cleanup failed part way still has its queue entry: finish it.
    if (before.status === 'removed' && before.removedBy === 'moderator' && before.queuedAt && action === 'remove') {
      await finishRemoval(before);
      return { status: 'removed' };
    }
    if (before.status === 'removed') throw new HttpError(404, 'not_found');
    let reviewed = null;
    const post = await mutate(id, (p) => {
      // Removed meanwhile (by its author or another moderator): nothing to decide.
      if (p.status === 'removed') throw new HttpError(404, 'not_found');
      p.reviewedAt = now();
      if (action === 'remove') { p.status = 'removed'; p.removedBy = 'moderator'; return; }
      // Kept: the reviewed queue entry is done with, and any later report queues the post afresh.
      reviewed = p.queuedAt || null;
      p.status = 'live'; p.reports = 0; p.reportedBy = [];
      delete p.queuedAt;
    });
    if (action === 'remove') await finishRemoval(post);
    // If this fails the queue clears the entry itself, as it no longer matches the post.
    else if (reviewed) await store.delete('MODQUEUE', queueKey(post, reviewed)).catch(() => {});
    await notify({ type: 'post-reviewed', userId: post.userId, postId: id, placeId: post.placeId, action }).catch(() => {});
    return { status: post.status };
  }

  /** A purged account's report: its marker goes, and its name comes off the post. The count stays. */
  async function forgetReport(postId, userId) {
    await store.delete(`POST#${postId}`, `REPORT#${userId}`);
    if (!(await get(postId))) return;
    await mutate(postId, (p) => { p.reportedBy = (p.reportedBy || []).filter((u) => u !== userId); }).catch((error) => {
      if (error.status !== 404) throw error;
    });
  }

  /** Called while an account is purged: its posts go for good. */
  async function purge(postId) {
    const post = await get(postId);
    if (!post) return;
    await takeDown(post, { strict: true });
    for (const report of await store.query(`POST#${postId}`, 'REPORT#')) await store.delete(report.pk, report.sk);
    await store.delete(`POST#${postId}`, 'POST');
  }

  /** Creates a post and returns it as the place's list shows it. */
  async function forPlaceAfterCreate(user, placeId, body) {
    const post = await create(user, placeId, body);
    return (await present([post]))[0];
  }

  return { uploadUrl, create, forPlaceAfterCreate, forPlace, mine, byAuthor, remove, report, queue, decide, purge, forgetReport, get };
}

module.exports = { createPosts, MAX_PHOTO_BYTES, HIDE_AT_REPORTS, PER_DAY };
