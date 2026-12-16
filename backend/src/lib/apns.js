'use strict';
// Apple Push Notification service over HTTP/2, signed with a token (.p8) key. No extra packages.
const http2 = require('node:http2');
const crypto = require('node:crypto');

const HOSTS = { production: 'https://api.push.apple.com', sandbox: 'https://api.sandbox.push.apple.com' };
// Apple's answers that mean the token will never work again for this app: forget the device.
const GONE = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic']);

function createApns({ keyId, teamId, key, topic, now = () => Date.now(), timeoutMs = 4000 }) {
  let jwt = null, jwtAt = 0;
  /** The provider token, reused for 50 minutes (Apple refuses ones older than an hour). */
  function token() {
    if (jwt && now() - jwtAt < 50 * 60 * 1000) return jwt;
    const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const input = `${part({ alg: 'ES256', kid: keyId })}.${part({ iss: teamId, iat: Math.floor(now() / 1000) })}`;
    const signature = crypto.sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    jwt = `${input}.${signature}`; jwtAt = now();
    return jwt;
  }
  const sessions = new Map();
  function session(environment) {
    let s = sessions.get(environment);
    if (!s || s.closed || s.destroyed) {
      s = http2.connect(HOSTS[environment] || HOSTS.production);
      s.on('error', () => sessions.delete(environment));
      s.on('goaway', () => sessions.delete(environment));
      sessions.set(environment, s);
    }
    return s;
  }
  /** Sends one alert. Resolves { ok, gone, status, reason }; never rejects. */
  function send(device, payload) {
    return new Promise((resolve) => {
      let status = 0, body = '';
      let req;
      try {
        req = session(device.environment).request({
          ':method': 'POST', ':path': `/3/device/${device.token}`, authorization: `bearer ${token()}`,
          'apns-topic': topic, 'apns-push-type': 'alert', 'apns-priority': '10', 'content-type': 'application/json',
        });
      } catch (error) { resolve({ ok: false, gone: false, status: 0, reason: error.message }); return; }
      req.setTimeout(timeoutMs, () => { req.close(); resolve({ ok: false, gone: false, status: 0, reason: 'timeout' }); });
      req.on('response', (headers) => { status = headers[':status']; });
      req.setEncoding('utf8');
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        let reason = '';
        try { reason = JSON.parse(body).reason || ''; } catch {}
        resolve({ ok: status === 200, gone: status === 410 || GONE.has(reason), status, reason });
      });
      req.on('error', (error) => resolve({ ok: false, gone: false, status: 0, reason: error.message }));
      req.end(JSON.stringify(payload));
    });
  }
  function close() { for (const s of sessions.values()) s.close(); sessions.clear(); }
  return { send, close, token };
}

/** A stand-in for tests: records what would be sent; tokens in `gone` answer as unregistered. */
function createMemoryApns() {
  const sent = [], gone = new Set();
  return {
    sent, gone,
    async send(device, payload) {
      sent.push({ device, payload });
      const isGone = gone.has(device.token);
      return { ok: !isGone, gone: isGone, status: isGone ? 410 : 200, reason: isGone ? 'Unregistered' : '' };
    },
    close() {},
  };
}

module.exports = { createApns, createMemoryApns };
