'use strict';
// Sessions: a 15-minute access token (HS256 JWT) and a rotating 60-day refresh token. Refresh
// tokens are `<session>.<generation>.<secret>`, and only the current and previous generations'
// hashes are stored. Any older generation presented again means a token leaked, so the whole
// session is revoked. One exception: a response can be lost (a page reloaded or the signal dropped
// mid-refresh), leaving the client with the previous token and the server with a new one nobody
// has. The previous generation is accepted once to recover; if the token from that recovery is
// later presented as a previous generation too, two clients hold the session and it is revoked.
const crypto = require('node:crypto');
const jwt = require('./jwt');
const { HttpError } = require('./http');

const ACCESS_SECONDS = 15 * 60;
const REFRESH_SECONDS = 60 * 24 * 60 * 60;
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('base64url');

function createSessions({ store, secret, now = () => Date.now() }) {
  function accessToken(userId, sessionId, roles) {
    const iat = Math.floor(now() / 1000);
    return jwt.signHS256({ sub: userId, sid: sessionId, roles, iat, exp: iat + ACCESS_SECONDS, typ: 'access' }, secret);
  }
  const expiry = () => Math.floor(now() / 1000) + REFRESH_SECONDS;
  async function issue(user, platform) {
    const sessionId = crypto.randomUUID();
    const token = crypto.randomBytes(32).toString('base64url');
    const at = now();
    await store.put({ pk: `SESSION#${sessionId}`, sk: 'SESSION', userId: user.id, platform,
      generation: 1, hash: sha256(token), createdAt: at, rotatedAt: at, expiresAt: expiry() });
    await store.put({ pk: `USER#${user.id}`, sk: `SESSIONREF#${sessionId}`, sessionId, createdAt: at, platform, expiresAt: expiry() });
    return { accessToken: accessToken(user.id, sessionId, user.roles || []), refreshToken: `${sessionId}.1.${token}`,
      expiresIn: ACCESS_SECONDS };
  }
  async function revoke(sessionId, userId) {
    await store.delete(`SESSION#${sessionId}`, 'SESSION');
    if (userId) await store.delete(`USER#${userId}`, `SESSIONREF#${sessionId}`);
  }
  async function revokeAll(userId) {
    for (const ref of await store.query(`USER#${userId}`, 'SESSIONREF#')) await revoke(ref.sessionId, userId);
  }
  async function refresh(refreshToken, loadUser) {
    const match = /^([0-9a-f-]{36})\.([1-9][0-9]{0,8})\.([A-Za-z0-9_-]{43})$/.exec(refreshToken || '');
    if (!match) throw new HttpError(401, 'invalid_refresh_token');
    const [, sessionId, gen, token] = match;
    const generation = Number(gen);
    const session = await store.get(`SESSION#${sessionId}`, 'SESSION');
    if (!session || session.expiresAt * 1000 <= now()) throw new HttpError(401, 'invalid_refresh_token');
    const current = generation === session.generation && sha256(token) === session.hash;
    // The previous token again, after a rotation nobody has used: its response was lost.
    const recovery = !current && generation === session.generation - 1 && !!session.prevHash
      && sha256(token) === session.prevHash && !session.recovered;
    // Anything else is an old generation, or a forged secret: a replayed or leaked token.
    if (!current && !recovery) {
      if (generation <= session.generation) await revoke(sessionId, session.userId);
      throw new HttpError(401, 'invalid_refresh_token');
    }
    const user = await loadUser(session.userId);
    if (!user || user.deletion) { await revoke(sessionId, session.userId); throw new HttpError(401, 'invalid_refresh_token'); }
    const next = crypto.randomBytes(32).toString('base64url');
    const nextGeneration = session.generation + 1;
    const rotated = await store.putIf({ ...session, generation: nextGeneration, hash: sha256(next), prevHash: session.hash,
      recovered: recovery, rotatedAt: now(), expiresAt: expiry() }, 'hash', session.hash);
    // Two refreshes raced with the same token: the loser gets a 401 and signs in again.
    if (!rotated) throw new HttpError(401, 'invalid_refresh_token');
    // Keep the account's list of sessions alive as long as the session, so revokeAll finds it.
    await store.put({ pk: `USER#${user.id}`, sk: `SESSIONREF#${sessionId}`, sessionId, createdAt: session.createdAt,
      platform: session.platform, expiresAt: expiry() });
    return { accessToken: accessToken(user.id, sessionId, user.roles || []), refreshToken: `${sessionId}.${nextGeneration}.${next}`,
      expiresIn: ACCESS_SECONDS };
  }
  /** Checks an access token and that its session still exists, so sign-out and deletion take effect at once. */
  async function authenticate(token) {
    const claims = token && jwt.verifyHS256(token, secret, now());
    if (!claims || claims.typ !== 'access') throw new HttpError(401, 'unauthorized');
    const session = await store.get(`SESSION#${claims.sid}`, 'SESSION');
    if (!session || session.userId !== claims.sub) throw new HttpError(401, 'unauthorized');
    return { userId: claims.sub, sessionId: claims.sid, roles: claims.roles || [] };
  }
  return { issue, refresh, revoke, revokeAll, authenticate };
}

module.exports = { createSessions, ACCESS_SECONDS, REFRESH_SECONDS };
