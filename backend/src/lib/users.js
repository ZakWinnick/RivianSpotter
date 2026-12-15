'use strict';
// Accounts. Each has a random ID, a public "Spotter" alias, optional display name, privacy
// setting, roles and a deletion state. An Apple subject maps to one account.
const crypto = require('node:crypto');
const { HttpError } = require('./http');

const ALIAS_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const ROLES = new Set(['admin', 'moderator']);
const DELETION_DAYS = 30;

function alias() {
  const bytes = crypto.randomBytes(4);
  return `Spotter ${[...bytes].map((b) => ALIAS_CHARS[b % ALIAS_CHARS.length]).join('')}`;
}

function publicProfile(user) {
  return { id: user.id, alias: user.alias, displayName: user.displayName || null, isPublic: Boolean(user.isPublic),
    roles: user.roles || [], createdAt: user.createdAt,
    deletion: user.deletion ? { requestedAt: user.deletion.requestedAt, permanentAt: user.deletion.permanentAt } : null };
}

function createUsers({ store, now = () => Date.now() }) {
  async function get(id) {
    const item = await store.get(`USER#${id}`, 'PROFILE');
    return item ? item.user : null;
  }
  async function save(user) { await store.put({ pk: `USER#${user.id}`, sk: 'PROFILE', user }); }

  /** Finds the account for an Apple subject, creating it on first sign-in. */
  async function forApple(sub, { email = null } = {}) {
    const link = await store.get(`APPLE#${sub}`, 'USER');
    if (link) {
      const user = await get(link.userId);
      if (user) return { user, created: false };
    }
    const user = { id: crypto.randomUUID(), alias: alias(), displayName: null, isPublic: false, roles: [],
      createdAt: now(), email: email || null, appleSub: sub, deletion: null };
    try {
      await store.transact([
        { item: { pk: `APPLE#${sub}`, sk: 'USER', userId: user.id }, ifAbsent: true },
        { item: { pk: `USER#${user.id}`, sk: 'PROFILE', user }, ifAbsent: true },
      ]);
    } catch (error) {
      // Two first sign-ins raced; use the account the other one created.
      const winner = await store.get(`APPLE#${sub}`, 'USER');
      if (winner) return { user: await get(winner.userId), created: false };
      throw error;
    }
    return { user, created: true };
  }

  async function update(id, changes) {
    const user = await get(id);
    if (!user) throw new HttpError(404, 'not_found');
    if ('displayName' in changes) {
      const name = changes.displayName === null ? null : String(changes.displayName).trim().replace(/\s+/g, ' ');
      if (name !== null && (name.length < 2 || name.length > 30 || /[<>@]|https?:/i.test(name))) {
        throw new HttpError(400, 'invalid_display_name', 'Use 2 to 30 characters, without links or @.');
      }
      user.displayName = name || null;
    }
    if ('isPublic' in changes) user.isPublic = changes.isPublic === true;
    await save(user);
    return user;
  }

  async function setRoles(id, roles) {
    const user = await get(id);
    if (!user) throw new HttpError(404, 'not_found');
    user.roles = [...new Set(roles)].filter((r) => ROLES.has(r)).sort();
    await save(user);
    return user;
  }

  /** Starts the 30-day deletion window. Signing in again during the window restores the account. */
  async function requestDeletion(id) {
    const user = await get(id);
    if (!user) throw new HttpError(404, 'not_found');
    const requestedAt = now();
    user.deletion = { requestedAt, permanentAt: requestedAt + DELETION_DAYS * 86_400_000 };
    await save(user);
    await store.put({ pk: 'DELETION', sk: `${user.deletion.permanentAt}#${id}`, userId: id });
    return user;
  }
  async function cancelDeletion(user) {
    if (!user.deletion) return user;
    await store.delete('DELETION', `${user.deletion.permanentAt}#${user.id}`);
    user.deletion = null;
    await save(user);
    return user;
  }
  return { get, save, forApple, update, setRoles, requestDeletion, cancelDeletion };
}

module.exports = { createUsers, publicProfile, alias, DELETION_DAYS };
