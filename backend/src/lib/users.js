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

/**
 * What the public page shows, besides the name and picture. Privacy first: every section is off
 * until its owner turns it on. Wait a Day (new check-ins appear the next day) is opt-in too.
 */
const PAGE_SECTIONS = ['checkIns', 'awards', 'posts', 'baseCamp'];
function pageSettings(user) {
  const page = user.page || {};
  return { ...Object.fromEntries(PAGE_SECTIONS.map((k) => [k, page[k] === true])), waitADay: page.waitADay === true };
}

function publicProfile(user) {
  return { id: user.id, alias: user.alias, displayName: user.displayName || null, isPublic: Boolean(user.isPublic),
    handle: user.handle || null, page: pageSettings(user),
    roles: user.roles || [], createdAt: user.createdAt, awards: user.awards || [],
    // Only a confirmed address is the account's; it's shown to its owner and no one else.
    email: user.emailVerifiedAt ? user.email : null, emailPrefs: emailPrefs(user),
    deletion: user.deletion ? { requestedAt: user.deletion.requestedAt, permanentAt: user.deletion.permanentAt } : null };
}

const EMAIL_KINDS = ['posts', 'account'];
/** Which emails a confirmed address gets. Each kind is on until turned off. */
function emailPrefs(user) {
  return Object.fromEntries(EMAIL_KINDS.map((k) => [k, user.emailPrefs?.[k] !== false]));
}

/** What anyone may see of an account, only while its owner keeps the profile public. */
function sharedProfile(user) {
  return { id: user.id, alias: user.alias, displayName: user.displayName || null, handle: user.handle || null,
    awards: pageSettings(user).awards ? user.awards || [] : [], memberSince: user.createdAt };
}

const AWARD_ID = /^[a-z0-9-]{2,40}$/;
const MAX_AWARDS = 60;

/** Awards are worked out on the person's devices; the service keeps the list they publish. */
function validAwards(value, now) {
  if (!Array.isArray(value) || value.length > MAX_AWARDS) throw new HttpError(400, 'invalid_awards');
  const seen = new Set();
  return value.map((a) => {
    if (!a || typeof a.id !== 'string' || !AWARD_ID.test(a.id) || seen.has(a.id)) throw new HttpError(400, 'invalid_awards');
    if (!Number.isFinite(a.earnedAt) || a.earnedAt < Date.UTC(2020, 0, 1) || a.earnedAt > now + 86_400_000) throw new HttpError(400, 'invalid_awards');
    seen.add(a.id);
    return { id: a.id, earnedAt: Math.floor(a.earnedAt) };
  });
}

function createUsers({ store, now = () => Date.now(), onPurgeItem = async () => {} }) {
  async function get(id) {
    const item = await store.get(`USER#${id}`, 'PROFILE');
    return item ? item.user : null;
  }
  /**
   * Read-modify-write on a profile, conditioned on its version, so concurrent changes (an edit
   * racing a deletion request) never overwrite each other. Retries a few times on a conflict.
   */
  async function mutate(id, change) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const item = await store.get(`USER#${id}`, 'PROFILE');
      if (!item) throw new HttpError(404, 'not_found');
      const user = item.user;
      const result = await change(user);
      const version = (item.version || 0) + 1;
      const saved = item.version === undefined
        ? await store.putIf({ pk: `USER#${id}`, sk: 'PROFILE', user, version }, 'pk', `USER#${id}`)
        : await store.putIf({ pk: `USER#${id}`, sk: 'PROFILE', user, version }, 'version', item.version);
      if (saved) return result === undefined ? user : result;
    }
    throw new HttpError(409, 'conflict', 'Your account changed at the same time. Try again.');
  }

  /** Finds the account for an Apple subject, creating it on first sign-in. */
  async function forApple(sub) {
    const link = await store.get(`APPLE#${sub}`, 'USER');
    if (link) {
      const user = await get(link.userId);
      // Past the 30 days the old account is gone for good, even if the daily purge hasn't run yet.
      if (user && user.deletion && user.deletion.permanentAt <= now()) await purge(user.id);
      else if (user) return { user, created: false };
      // A link whose account is gone (an interrupted purge) is cleared so a new account can be made.
      else await store.deleteIf(`APPLE#${sub}`, 'USER', 'userId', link.userId);
    }
    const user = { id: crypto.randomUUID(), alias: alias(), displayName: null, isPublic: false, roles: [],
      createdAt: now(), email: null, appleSub: sub, deletion: null };
    try {
      await store.transact([
        { item: { pk: `APPLE#${sub}`, sk: 'USER', userId: user.id }, ifAbsent: true },
        { item: { pk: `USER#${user.id}`, sk: 'PROFILE', user, version: 0 }, ifAbsent: true },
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
    return mutate(id, (user) => {
    if ('displayName' in changes) {
      const name = changes.displayName === null ? null : String(changes.displayName).trim().replace(/\s+/g, ' ');
      if (name !== null && (name.length < 2 || name.length > 30 || /[<>@]|https?:/i.test(name))) {
        throw new HttpError(400, 'invalid_display_name', 'Use 2 to 30 characters, without links or @.');
      }
      user.displayName = name || null;
    }
    if ('isPublic' in changes) user.isPublic = changes.isPublic === true;
    if ('awards' in changes) user.awards = validAwards(changes.awards, now());
    if ('page' in changes) {
      const page = changes.page;
      const allowed = [...PAGE_SECTIONS, 'waitADay'];
      if (!page || typeof page !== 'object' || Array.isArray(page) ||
          Object.entries(page).some(([k, v]) => !allowed.includes(k) || typeof v !== 'boolean')) {
        throw new HttpError(400, 'invalid_page');
      }
      user.page = { ...pageSettings(user), ...page };
    }
    if ('emailPrefs' in changes) {
      const prefs = changes.emailPrefs;
      if (!prefs || typeof prefs !== 'object' || Object.entries(prefs).some(([k, v]) => !EMAIL_KINDS.includes(k) || typeof v !== 'boolean')) {
        throw new HttpError(400, 'invalid_email_prefs');
      }
      user.emailPrefs = { ...emailPrefs(user), ...prefs };
    }
    });
  }

  /**
   * Sets the profile picture (its key in the photo bucket) or removes it with null. Returns the
   * account and the key it replaced, so the old picture can be deleted once nothing points at it.
   */
  async function setAvatar(id, key) {
    let previous = null;
    const user = await mutate(id, (u) => {
      previous = u.avatar?.key || null;
      u.avatar = key ? { key, updatedAt: now() } : null;
    });
    return { user, previous };
  }

  /** The public page address, worked out by the handles module. */
  async function setHandle(id, handle) {
    return mutate(id, (u) => { u.handle = handle; });
  }

  /** A confirmed address, or null to remove it. */
  async function setEmail(id, address) {
    return mutate(id, (user) => {
      user.email = address || null;
      user.emailVerifiedAt = address ? now() : null;
    });
  }

  /** Moderators are also listed under "ROLE#moderator", so new reports can reach them. */
  async function setRoles(id, roles) {
    const user = await mutate(id, (u) => { u.roles = [...new Set(roles)].filter((r) => ROLES.has(r)).sort(); });
    if (user.roles.length) await store.put({ pk: 'ROLE#moderator', sk: `USER#${id}`, userId: id });
    else await store.delete('ROLE#moderator', `USER#${id}`);
    return user;
  }

  /** Starts the 30-day deletion window. Signing in again during the window restores the account. */
  async function requestDeletion(id) {
    // The queue marker is written first: if the profile write then fails, the purge finds a marker
    // whose account isn't marked and just removes it. The reverse order could strand a marked
    // account that no marker would ever purge.
    const requestedAt = now();
    const permanentAt = requestedAt + DELETION_DAYS * 86_400_000;
    await store.put({ pk: 'DELETION', sk: `${permanentAt}#${id}`, userId: id });
    const user = await mutate(id, (u) => {
      if (!u.deletion) u.deletion = { requestedAt, permanentAt }; // a repeat request keeps the first deadline
    });
    if (user.deletion.permanentAt !== permanentAt) await store.delete('DELETION', `${permanentAt}#${id}`);
    return user;
  }
  /**
   * Permanently removes an account and everything stored under it, if its deletion is still
   * requested and due. The profile goes last, so an interrupted purge can simply run again.
   */
  async function purge(id) {
    const user = await get(id);
    if (!user || !user.deletion || user.deletion.permanentAt > now()) return false;
    // Only while the link still names this account: a sign-in racing this purge may already have
    // made the replacement account and linked it.
    if (user.appleSub) await store.deleteIf(`APPLE#${user.appleSub}`, 'USER', 'userId', id);
    // A page of keys at a time, deleted before the next page is read, so memory stays small.
    let startKey;
    do {
      const page = await store.keysPage(`USER#${id}`, 200, startKey);
      for (const item of page.items) {
        if (item.sk === 'PROFILE') continue;
        if (item.sk.startsWith('SESSIONREF#')) await store.delete(`SESSION#${item.sessionId}`, 'SESSION');
        await onPurgeItem(item);
        await store.delete(item.pk, item.sk);
      }
      startKey = page.next;
    } while (startKey);
    await store.delete('ROLE#moderator', `USER#${id}`);
    // The picture is named on the profile itself, so it goes just before the profile.
    if (user.avatar?.key) await onPurgeItem({ pk: `USER#${id}`, sk: 'AVATAR', avatarKey: user.avatar.key });
    await store.delete(`USER#${id}`, 'PROFILE');
    return true;
  }
  /** Accounts whose 30 days have passed. */
  async function dueForDeletion() {
    return (await store.query('DELETION')).filter((m) => Number(m.sk.split('#')[0]) <= now());
  }
  /** Runs every due marker. A marker that no longer matches the account's state is just removed. */
  async function purgeDue() {
    let purged = 0;
    for (const marker of await dueForDeletion()) {
      if (await purge(marker.userId)) purged++;
      await store.delete('DELETION', marker.sk);
    }
    return purged;
  }
  async function cancelDeletion(user) {
    if (!user.deletion) return user;
    // Removes only the marker for the request this restore cancels. A deletion requested after
    // the restore keeps its own marker; any other leftover marker is dropped by the purge, which
    // checks the account's own deadline before deleting anything.
    let canceled = null;
    const restored = await mutate(user.id, (u) => { canceled = u.deletion; u.deletion = null; });
    if (canceled) await store.delete('DELETION', `${canceled.permanentAt}#${user.id}`);
    return restored;
  }
  return { get, forApple, update, setHandle, setAvatar, setEmail, setRoles, requestDeletion, cancelDeletion, purge, purgeDue };
}

module.exports = { createUsers, publicProfile, sharedProfile, pageSettings, alias, DELETION_DAYS };
