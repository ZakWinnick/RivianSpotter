'use strict';
// Minimal JSON Web Token handling with Node's crypto: RS256 verification for Apple's identity
// tokens and HS256 for the API's own short-lived access tokens. No dependencies.
const crypto = require('node:crypto');

const b64url = (input) => Buffer.from(input).toString('base64url');
const fromB64url = (text) => Buffer.from(text, 'base64url');

function decode(token) {
  if (typeof token !== 'string' || token.length > 8192) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    return { header: JSON.parse(fromB64url(parts[0])), payload: JSON.parse(fromB64url(parts[1])),
      signingInput: `${parts[0]}.${parts[1]}`, signature: fromB64url(parts[2]) };
  } catch { return null; }
}

function signHS256(payload, secret) {
  const input = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(JSON.stringify(payload))}`;
  return `${input}.${crypto.createHmac('sha256', secret).update(input).digest('base64url')}`;
}

/** Returns the payload when the signature, algorithm and expiry are valid; otherwise null. */
function verifyHS256(token, secret, now = Date.now()) {
  const parts = decode(token);
  if (!parts || parts.header.alg !== 'HS256') return null;
  const expected = crypto.createHmac('sha256', secret).update(parts.signingInput).digest();
  if (expected.length !== parts.signature.length || !crypto.timingSafeEqual(expected, parts.signature)) return null;
  if (typeof parts.payload.exp !== 'number' || parts.payload.exp * 1000 <= now) return null;
  return parts.payload;
}

function verifyRS256(parts, jwk) {
  if (parts.header.alg !== 'RS256' || jwk.kty !== 'RSA') return false;
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  return crypto.verify('RSA-SHA256', Buffer.from(parts.signingInput), key, parts.signature);
}

/** An ES256 client secret, signed with an Apple .p8 key, for Apple's token and revoke endpoints. */
function signES256(header, payload, privateKeyPem) {
  const input = `${b64url(JSON.stringify({ ...header, alg: 'ES256' }))}.${b64url(JSON.stringify(payload))}`;
  const signature = crypto.sign('SHA256', Buffer.from(input), { key: privateKeyPem, dsaEncoding: 'ieee-p1363' });
  return `${input}.${signature.toString('base64url')}`;
}

module.exports = { decode, signHS256, verifyHS256, verifyRS256, signES256 };
