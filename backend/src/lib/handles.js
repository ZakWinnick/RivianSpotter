'use strict';
// Public page addresses: rivspotter.com/u/<handle>. A handle comes from the display name (or the
// Spotter alias), with -2, -3… when it's taken. Renaming moves the page to a new handle; the old
// ones stay reserved for the same account, so shared links keep working and redirect.

const MAX_BASE = 40;
const MAX_TRIES = 50;
const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
// Words a page address shouldn't be, so a handle never looks like part of the site.
const RESERVED = new Set(['admin', 'administrator', 'moderator', 'rivspotter', 'rivian', 'support', 'help',
  'settings', 'account', 'me', 'you', 'api', 'about', 'privacy', 'contact', 'login', 'signin', 'signup', 'null', 'undefined']);

/** "Zak Winnick" → "zak-winnick"; accents dropped, anything else becomes a single hyphen. */
function slugify(name) {
  return String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_BASE).replace(/-+$/, '');
}

/** The base handle for an account: its display name, or its alias when the name gives nothing usable. */
function baseFor(user) {
  const fromName = slugify(user.displayName);
  if (fromName.length >= 2 && !RESERVED.has(fromName)) return fromName;
  return slugify(user.alias) || `spotter-${user.id.slice(0, 6)}`;
}

/** Whether `handle` is `base` or `base-N`. */
function fits(handle, base) {
  return handle === base || new RegExp(`^${base.replace(/-/g, '\\-')}-\\d{1,3}$`).test(handle || '');
}

function createHandles({ store }) {
  const key = (handle) => `HANDLE#${handle}`;
  async function owner(handle) {
    if (!HANDLE.test(String(handle))) return null;
    return (await store.get(key(handle), 'USER'))?.userId || null;
  }
  /**
   * The handle this account should have now. Keeps the current one while it still fits the name;
   * otherwise reuses one of its own old handles or claims the first free base, base-2, base-3….
   * Each claim also writes a record under the account, so the purge releases it.
   */
  async function assign(user) {
    const base = baseFor(user);
    if (user.handle && fits(user.handle, base)) return user.handle;
    for (let n = 1; n <= MAX_TRIES; n++) {
      const candidate = n === 1 ? base : `${base}-${n}`;
      const holder = await owner(candidate);
      if (holder === user.id) return candidate;
      if (holder) continue;
      if (await store.put({ pk: key(candidate), sk: 'USER', userId: user.id }, { ifAbsent: true })) {
        await store.put({ pk: `USER#${user.id}`, sk: `HANDLEREF#${candidate}`, handle: candidate });
        return candidate;
      }
      // Someone claimed it at the same moment; try the next number.
    }
    // Practically unreachable: fall back to an address no one else can have.
    const unique = `${base.slice(0, 30)}-${user.id.slice(0, 8)}`;
    await store.put({ pk: key(unique), sk: 'USER', userId: user.id });
    await store.put({ pk: `USER#${user.id}`, sk: `HANDLEREF#${unique}`, handle: unique });
    return unique;
  }
  /** Releases a handle when its account is purged, only while it still names that account. */
  async function release(handle, userId) {
    await store.deleteIf(key(handle), 'USER', 'userId', userId);
  }
  return { owner, assign, release };
}

module.exports = { createHandles, slugify, baseFor, HANDLE };
