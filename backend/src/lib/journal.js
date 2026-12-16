'use strict';
// Private journal sync. Items use the same keys as the iOS journal events ("visit:<UUID>",
// "saved:<placeId>", "basecamp", "trip:<UUID>"). Each change carries the client's `updatedAt`
// and a random `revision`; the newer (updatedAt, revision) wins, so the same change sent twice,
// or sent from two devices, always ends the same way. Deletions stay as tombstones.
const { HttpError } = require('./http');

const KEY = /^(visit:[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}|saved:[A-Za-z0-9_.:-]{1,80}|basecamp|trip:[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$/;
const REVISION = /^[0-9A-Za-z-]{8,64}$/;
const MAX_PAYLOAD = 16 * 1024;
/** A trip carries a snapshot of each stop's place (up to about 5 KB each), so it gets more room.
 *  DynamoDB items stop at 400 KB. */
const MAX_TRIP_PAYLOAD = 256 * 1024;
const MAX_BATCH = 500;
const MAX_ITEMS = 20_000;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Longer than a write can stay in flight: the API Lambda can run 20 s (template.yaml), and the
 *  change index needs a moment more to show it. Downloads only return changes older than this.
 *  A test keeps it at least 10 s above the Lambda timeout. */
const SETTLE_MS = 35_000;
/** A change dated further ahead than this is refused, so a fast device clock can't win forever.
 *  Refusing (rather than capping) keeps a retried change exactly the same each time. */
const FUTURE_SLACK_MS = 5 * 60 * 1000;
const PAGE_ITEMS = 100;

const newer = (a, b) => a.updatedAt !== b.updatedAt ? a.updatedAt > b.updatedAt : a.revision > b.revision;

function validate(change, now) {
  if (!change || typeof change !== 'object') throw new HttpError(400, 'invalid_change');
  const { key, revision, deleted = false } = change;
  let { updatedAt, payload = null } = change;
  if (typeof key !== 'string' || !KEY.test(key)) throw new HttpError(400, 'invalid_key', `Unsupported journal key: ${String(key).slice(0, 80)}`);
  if (typeof revision !== 'string' || !REVISION.test(revision)) throw new HttpError(400, 'invalid_revision');
  if (!Number.isFinite(updatedAt) || updatedAt < Date.UTC(2020, 0, 1)) throw new HttpError(400, 'invalid_updated_at');
  updatedAt = Math.floor(updatedAt);
  if (updatedAt > now + FUTURE_SLACK_MS) {
    throw new HttpError(400, 'clock_ahead', 'This device’s clock is ahead. Check Date & Time in Settings, then sync again.');
  }
  if (deleted !== true && deleted !== false) throw new HttpError(400, 'invalid_change');
  if (deleted) payload = null;
  else {
    if (typeof payload !== 'string' || !payload.length) throw new HttpError(400, 'invalid_payload');
    if (Buffer.byteLength(payload) > (key.startsWith('trip:') ? MAX_TRIP_PAYLOAD : MAX_PAYLOAD)) throw new HttpError(413, 'payload_too_large');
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
  // Journal items also sit on the `byChange` index (changeOwner, changedAt), so a sync reads only
  // what changed instead of the whole journal.
  const owner = (userId) => `JOURNAL#${userId}`;
  const shape = (item) => ({ key: item.key, revision: item.revision, updatedAt: item.updatedAt,
    deleted: item.deleted, payload: item.payload, changedAt: item.changedAt });

  /**
   * Items changed after `since` (server time, ms), at most about 4 MB at a time. `more` says to
   * call again with `cursor` at once. Only changes older than the settling margin are returned,
   * on every page: a write still in flight is always stamped later than that boundary, so no
   * cursor, final or continuing, can pass a change that hasn't landed yet. Re-reading an overlap
   * is harmless because merging is idempotent.
   */
  async function changes(userId, since = 0) {
    const settled = now() - SETTLE_MS;
    const items = [];
    let bytes = 0, startKey, lastAt = since;
    for (;;) {
      const page = await store.changesAfter(owner(userId), since, PAGE_ITEMS, startKey);
      for (const raw of page.items) {
        if (raw.changedAt > settled) return { items, cursor: Math.max(since, settled), more: false };
        // Never split one millisecond across pages, so the continuation cursor can be strict.
        if (bytes > MAX_RESPONSE_BYTES && raw.changedAt !== lastAt) return { items, cursor: lastAt, more: true };
        const item = shape(raw);
        // Counted as it will be sent: inside the JSON body string, which Lambda escapes again.
        bytes += Buffer.byteLength(JSON.stringify(JSON.stringify(item)));
        items.push(item);
        lastAt = raw.changedAt;
      }
      startKey = page.next;
      if (!startKey) break;
    }
    return { items, cursor: Math.max(since, settled), more: false };
  }

  async function apply(userId, batch) {
    if (!Array.isArray(batch)) throw new HttpError(400, 'invalid_batch');
    if (batch.length > MAX_BATCH) throw new HttpError(413, 'batch_too_large', `Send at most ${MAX_BATCH} changes at once.`);
    const valid = batch.map((c) => validate(c, now()));
    const keys = [...new Set(valid.map((c) => c.key))];
    const existing = new Map();
    for (let i = 0; i < keys.length; i += 100) {
      for (const item of await store.batchGet(keys.slice(i, i + 100).map((k) => ({ pk: pk(userId), sk: `J#${k}` })))) existing.set(item.key, item);
    }
    const applied = [], kept = [], full = [];
    // Within one batch the newest change to a key wins, the same as across batches.
    const latest = new Map();
    for (const change of valid) {
      const prior = latest.get(change.key);
      if (!prior || newer(change, prior)) latest.set(change.key, change);
    }
    let last = 0;
    const counter = { pk: pk(userId), sk: 'JCOUNT', field: 'count' };
    for (const change of latest.values()) {
      let current = existing.get(change.key), outcome = 'kept';
      // A write that loses a race to another request re-reads the key and tries again while this
      // change is still the newer one, so a conflict never stands in for "the server is newer".
      for (let attempt = 0; attempt < 5; attempt++) {
        if (attempt) current = await store.get(pk(userId), `J#${change.key}`);
        if (current && !newer(change, current)) { outcome = 'kept'; break; }
        // Stamped just before each write, and strictly increasing within the batch.
        last = Math.max(now(), last + 1);
        const item = { pk: pk(userId), sk: `J#${change.key}`, ...change, changedAt: last, changeOwner: owner(userId) };
        if (current) {
          // Edits and deletions of existing keys need no room, so a full journal still syncs.
          if (await store.putIf(item, 'revision', current.revision)) { outcome = 'applied'; break; }
        } else {
          // A new key and its place in the count are written together, so concurrent uploads
          // can't pass the limit and a failed write can't use up room.
          const result = await store.createCounted(item, counter, MAX_ITEMS);
          if (result === 'created') { outcome = 'applied'; break; }
          if (result === 'full') { outcome = 'full'; break; }
        }
      }
      ({ applied, kept, full })[outcome].push(change.key);
    }
    if (full.length && !applied.length && !kept.length) {
      throw new HttpError(413, 'journal_full', 'Your journal is full. Delete some visits or saved places to add more.');
    }
    return full.length ? { applied, kept, full } : { applied, kept };
  }

  /** Every live (non-deleted) item, for import checks and export. */
  async function all(userId) {
    return (await store.query(pk(userId), 'J#')).filter((i) => !i.deleted).map(shape);
  }
  return { changes, apply, all };
}

module.exports = { createJournal, validate, MAX_BATCH, KEY, SETTLE_MS };
