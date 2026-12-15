'use strict';
// Private journal sync. Items use the same keys as the iOS journal events ("visit:<UUID>",
// "saved:<placeId>", "basecamp", "trip:<UUID>"). Each change carries the client's `updatedAt`
// and a random `revision`; the newer (updatedAt, revision) wins, so the same change sent twice,
// or sent from two devices, always ends the same way. Deletions stay as tombstones.
const { HttpError } = require('./http');

const KEY = /^(visit:[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}|saved:[A-Za-z0-9_.:-]{1,80}|basecamp|trip:[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$/;
const REVISION = /^[0-9A-Za-z-]{8,64}$/;
const MAX_PAYLOAD = 16 * 1024;
const MAX_BATCH = 500;
const MAX_ITEMS = 20_000;
/** A device clock running fast can't make a change win forever: later times are capped at the server's. */
const FUTURE_SLACK_MS = 5 * 60 * 1000;

const newer = (a, b) => a.updatedAt !== b.updatedAt ? a.updatedAt > b.updatedAt : a.revision > b.revision;

function validate(change, now) {
  if (!change || typeof change !== 'object') throw new HttpError(400, 'invalid_change');
  const { key, revision, deleted = false } = change;
  let { updatedAt, payload = null } = change;
  if (typeof key !== 'string' || !KEY.test(key)) throw new HttpError(400, 'invalid_key', `Unsupported journal key: ${String(key).slice(0, 80)}`);
  if (typeof revision !== 'string' || !REVISION.test(revision)) throw new HttpError(400, 'invalid_revision');
  if (!Number.isFinite(updatedAt) || updatedAt < Date.UTC(2020, 0, 1)) throw new HttpError(400, 'invalid_updated_at');
  updatedAt = Math.min(Math.floor(updatedAt), now + FUTURE_SLACK_MS);
  if (deleted !== true && deleted !== false) throw new HttpError(400, 'invalid_change');
  if (deleted) payload = null;
  else {
    if (typeof payload !== 'string' || !payload.length) throw new HttpError(400, 'invalid_payload');
    if (Buffer.byteLength(payload) > MAX_PAYLOAD) throw new HttpError(413, 'payload_too_large');
    let parsed;
    try { parsed = JSON.parse(payload); } catch { throw new HttpError(400, 'invalid_payload'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'invalid_payload');
    // The key names what the payload is; a mismatch would show the wrong item on other devices.
    if (key.startsWith('visit:') && String(parsed.id).toLowerCase() !== key.slice(6).toLowerCase()) throw new HttpError(400, 'key_mismatch');
    if (key.startsWith('trip:') && String(parsed.id).toLowerCase() !== key.slice(5).toLowerCase()) throw new HttpError(400, 'key_mismatch');
    if (key.startsWith('saved:') && parsed.id !== key.slice(6)) throw new HttpError(400, 'key_mismatch');
  }
  return { key, revision, updatedAt, deleted, payload };
}

function createJournal({ store, now = () => Date.now() }) {
  const pk = (userId) => `USER#${userId}`;
  const shape = (item) => ({ key: item.key, revision: item.revision, updatedAt: item.updatedAt,
    deleted: item.deleted, payload: item.payload, changedAt: item.changedAt });

  /** Items changed after `since` (server time, ms), and the cursor to pass next time. */
  async function changes(userId, since = 0) {
    const all = await store.query(pk(userId), 'J#');
    const items = all.filter((i) => i.changedAt > since).sort((a, b) => a.changedAt - b.changedAt).map(shape);
    // Two writes can share a millisecond; the overlap makes a re-read harmless and nothing is skipped.
    const cursor = Math.max(since, ...all.map((i) => i.changedAt), 0);
    return { items, cursor: Math.max(0, cursor - 1) };
  }

  async function apply(userId, batch) {
    if (!Array.isArray(batch)) throw new HttpError(400, 'invalid_batch');
    if (batch.length > MAX_BATCH) throw new HttpError(413, 'batch_too_large', `Send at most ${MAX_BATCH} changes at once.`);
    const at = now();
    const valid = batch.map((c) => validate(c, at));
    const existing = new Map((await store.query(pk(userId), 'J#')).map((i) => [i.key, i]));
    const adding = new Set(valid.filter((c) => !existing.has(c.key)).map((c) => c.key)).size;
    if (existing.size + adding > MAX_ITEMS) throw new HttpError(413, 'journal_full');
    const applied = [], kept = [];
    // Within one batch the newest change to a key wins, the same as across batches.
    const latest = new Map();
    for (const change of valid) {
      const prior = latest.get(change.key);
      if (!prior || newer(change, prior)) latest.set(change.key, change);
    }
    let tick = 0;
    for (const change of latest.values()) {
      const current = existing.get(change.key);
      if (current && !newer(change, current)) { kept.push(change.key); continue; }
      const item = { pk: pk(userId), sk: `J#${change.key}`, ...change, changedAt: at + tick++ };
      const stored = current ? await store.putIf(item, 'revision', current.revision) : await store.put(item, { ifAbsent: true });
      // Another request changed this key in between; the client re-reads and merges again.
      if (stored) applied.push(change.key); else kept.push(change.key);
    }
    return { applied, kept };
  }

  /** Every live (non-deleted) item, for import checks and export. */
  async function all(userId) {
    return (await store.query(pk(userId), 'J#')).filter((i) => !i.deleted).map(shape);
  }
  return { changes, apply, all };
}

module.exports = { createJournal, validate, MAX_BATCH, KEY };
