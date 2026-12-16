'use strict';
// Sign in with Apple: verifies identity tokens against Apple's published keys, and exchanges or
// revokes authorization codes when an Apple key is configured.
const jwt = require('./jwt');
const { HttpError } = require('./http');

const ISSUER = 'https://appleid.apple.com';
const KEYS_URL = 'https://appleid.apple.com/auth/keys';
const KEY_CACHE_MS = 6 * 60 * 60 * 1000;

function createApple({ audiences, teamId, keyId, privateKey, fetch = globalThis.fetch, now = () => Date.now() }) {
  let cache = null;
  async function keys(force = false) {
    if (!force && cache && now() - cache.at < KEY_CACHE_MS) return cache.keys;
    const response = await fetch(KEYS_URL);
    if (!response.ok) throw new HttpError(503, 'apple_unavailable', 'Apple sign-in is unavailable. Try again shortly.');
    const body = await response.json();
    if (!Array.isArray(body?.keys)) throw new HttpError(503, 'apple_unavailable');
    cache = { at: now(), keys: body.keys };
    return cache.keys;
  }

  /** Returns `{ sub, email, emailVerified, audience }` for a valid Apple identity token. */
  async function verifyIdentityToken(token, { nonce } = {}) {
    const parts = jwt.decode(token);
    if (!parts || parts.header.alg !== 'RS256' || !parts.header.kid) throw new HttpError(401, 'invalid_apple_token');
    let jwk = (await keys()).find((k) => k.kid === parts.header.kid);
    // Apple rotates keys; a new kid means the cache is stale.
    if (!jwk) jwk = (await keys(true)).find((k) => k.kid === parts.header.kid);
    if (!jwk || !jwt.verifyRS256(parts, jwk)) throw new HttpError(401, 'invalid_apple_token');
    const claims = parts.payload;
    const nowSeconds = now() / 1000;
    if (claims.iss !== ISSUER) throw new HttpError(401, 'invalid_apple_token');
    if (!audiences.includes(claims.aud)) throw new HttpError(401, 'invalid_apple_token');
    if (typeof claims.exp !== 'number' || claims.exp <= nowSeconds) throw new HttpError(401, 'expired_apple_token');
    if (typeof claims.iat !== 'number' || claims.iat > nowSeconds + 300) throw new HttpError(401, 'invalid_apple_token');
    if (typeof claims.sub !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(claims.sub)) throw new HttpError(401, 'invalid_apple_token');
    if (nonce !== undefined && claims.nonce !== nonce) throw new HttpError(401, 'invalid_apple_token');
    return { sub: claims.sub, audience: claims.aud,
      email: typeof claims.email === 'string' ? claims.email : null,
      emailVerified: claims.email_verified === true || claims.email_verified === 'true' };
  }

  const configured = Boolean(teamId && keyId && privateKey);
  function clientSecret(clientId) {
    const issued = Math.floor(now() / 1000);
    return jwt.signES256({ kid: keyId }, { iss: teamId, iat: issued, exp: issued + 300, aud: ISSUER, sub: clientId }, privateKey);
  }
  async function post(path, clientId, fields) {
    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret(clientId), ...fields });
    return fetch(`${ISSUER}/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  }
  /** Exchanges an authorization code for Apple's refresh token, which is needed to revoke access later. */
  async function exchangeCode(code, clientId, redirectUri) {
    if (!configured || !code) return null;
    const fields = { code, grant_type: 'authorization_code' };
    if (redirectUri) fields.redirect_uri = redirectUri;
    const response = await post('token', clientId, fields);
    if (!response.ok) return null;
    const body = await response.json();
    return typeof body.refresh_token === 'string' ? body.refresh_token : null;
  }
  async function revoke(refreshToken, clientId) {
    if (!configured || !refreshToken) return false;
    const response = await post('revoke', clientId, { token: refreshToken, token_type_hint: 'refresh_token' });
    return response.ok;
  }
  return { verifyIdentityToken, exchangeCode, revoke, configured };
}

module.exports = { createApple, ISSUER };
