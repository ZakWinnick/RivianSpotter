'use strict';
// Devices that receive notifications. Each is kept under its account ("DEVICE#<id>", the ID being
// a hash of the token), with a reverse entry so a token that moves to another account leaves the
// first one. Devices that want new places near Base Camp are also listed under "NEARBY", with the
// Base Camp rounded to about a kilometer.
const crypto = require('node:crypto');
const { HttpError } = require('./http');

const TOKEN = /^[0-9a-f]{64,200}$/;
const TOPICS = ['nearby', 'posts', 'moderation'];
const DEVICE_ID = /^[0-9a-f]{32}$/;

function createDevices({ store, now = () => Date.now() }) {
  const idFor = (token) => crypto.createHash('sha256').update(token).digest('hex').slice(0, 32);

  async function register(user, sessionId, body = {}) {
    const token = String(body.token || '').toLowerCase();
    if (!TOKEN.test(token)) throw new HttpError(400, 'invalid_token');
    const environment = body.environment === 'sandbox' ? 'sandbox' : 'production';
    const topics = Object.fromEntries(TOPICS.map((t) => [t, body.topics?.[t] === true]));
    let basecamp = null;
    if (topics.nearby) {
      const lat = Number(body.basecamp?.latitude), lng = Number(body.basecamp?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        throw new HttpError(400, 'invalid_basecamp', 'Set a Base Camp first.');
      }
      basecamp = { latitude: Math.round(lat * 100) / 100, longitude: Math.round(lng * 100) / 100 };
    }
    const id = idFor(token);
    // The token is this device's; if another account had it (a different sign-in on the same
    // phone), that account stops getting this device's notifications.
    const owner = await store.get('DEVICE', id);
    if (owner && owner.userId !== user.id) await remove(owner.userId, id);
    await store.put({ pk: 'DEVICE', sk: id, userId: user.id });
    // Moderators are listed for report alerts; this also lists anyone who had the role before the list existed.
    if ((user.roles || []).some((r) => r === 'moderator' || r === 'admin')) await store.put({ pk: 'ROLE#moderator', sk: `USER#${user.id}`, userId: user.id });
    const device = { id, token, environment, topics, basecamp, sessionId: sessionId || null, updatedAt: now() };
    await store.put({ pk: `USER#${user.id}`, sk: `DEVICE#${id}`, device });
    if (topics.nearby) await store.put({ pk: 'NEARBY', sk: `DEVICE#${id}`, userId: user.id, token, environment, basecamp });
    else await store.delete('NEARBY', `DEVICE#${id}`);
    return { id, topics };
  }

  /** Removes a device from one account. Shared entries go only while that account still owns them,
   *  so a late request from a previous owner can't touch the device's new account. */
  async function remove(userId, id) {
    if (!DEVICE_ID.test(String(id))) throw new HttpError(404, 'not_found');
    await store.deleteIf('NEARBY', `DEVICE#${id}`, 'userId', userId);
    await store.deleteIf('DEVICE', id, 'userId', userId);
    await store.delete(`USER#${userId}`, `DEVICE#${id}`);
  }

  async function forUser(userId) {
    return (await store.query(`USER#${userId}`, 'DEVICE#')).map((item) => item.device).filter(Boolean);
  }
  /** Signing out on a device stops its notifications. */
  async function removeForSession(userId, sessionId) {
    for (const device of await forUser(userId)) if (device.sessionId === sessionId) await remove(userId, device.id);
  }
  async function removeAll(userId) {
    for (const device of await forUser(userId)) await remove(userId, device.id);
  }
  /** Every device that wants new places near its Base Camp. */
  async function nearby() { return store.query('NEARBY'); }

  /** The account purge deletes "DEVICE#" items itself; this clears their other entries first. */
  async function forgetForPurge(userId, sk) {
    const id = sk.slice('DEVICE#'.length);
    await store.deleteIf('NEARBY', `DEVICE#${id}`, 'userId', userId);
    await store.deleteIf('DEVICE', id, 'userId', userId);
  }

  /** The device's current account, as its reverse entry names it. Two sign-ins registering the
   *  same token at once can each leave a registration behind; only the owner's is used. */
  async function owns(userId, id) {
    return (await store.get('DEVICE', id))?.userId === userId;
  }

  /** The nearby entry for a device as its current account registered it. Overlapping sign-ins can
   *  leave the entry naming the other account; this rewrites it from the owner's registration. */
  async function nearbyFor(id) {
    const owner = (await store.get('DEVICE', id))?.userId;
    const device = owner && (await store.get(`USER#${owner}`, `DEVICE#${id}`))?.device;
    if (!device?.topics?.nearby || !device.basecamp) { await store.delete('NEARBY', `DEVICE#${id}`); return null; }
    const entry = { pk: 'NEARBY', sk: `DEVICE#${id}`, userId: owner, token: device.token, environment: device.environment, basecamp: device.basecamp };
    await store.put(entry);
    return entry;
  }

  return { register, remove, forUser, owns, nearbyFor, removeForSession, removeAll, nearby, forgetForPurge, idFor };
}

module.exports = { createDevices, TOPICS };
