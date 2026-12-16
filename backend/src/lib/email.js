'use strict';
// The optional email address on an account. It's used only after the person confirms it through
// a link, and only for what they choose: updates about their posts and notices about the account.
const crypto = require('node:crypto');
const { HttpError } = require('./http');

const ADDRESS = /^[^\s@<>()",;]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const PER_DAY = 5;
const LINK_HOURS = 24;

function createEmail({ store, users, mailer, siteUrl, now = () => Date.now() }) {
  const hash = (code) => crypto.createHash('sha256').update(code).digest('hex');
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);

  /** Sends a confirmation link to a new address. Nothing changes until it's confirmed. */
  async function request(user, body = {}) {
    const address = String(body.email || '').trim();
    if (address.length > 254 || !ADDRESS.test(address)) throw new HttpError(400, 'invalid_email', 'Enter a valid email address.');
    if (!mailer) throw new HttpError(503, 'email_unavailable', 'Email isn’t available right now.');
    const code = crypto.randomBytes(24).toString('base64url');
    const expires = now() + LINK_HOURS * 3_600_000;
    const counted = await store.createCounted(
      { pk: `EMAILCODE#${hash(code)}`, sk: 'CODE', userId: user.id, email: address, expires, expiresAt: Math.ceil(expires / 1000) },
      { pk: `USER#${user.id}`, sk: `EMAILDAY#${day(now())}`, field: 'count' }, PER_DAY);
    if (counted === 'full') throw new HttpError(429, 'too_many_emails', 'Too many confirmation emails today. Try again tomorrow.');
    const link = `${siteUrl}/auth/email/?code=${encodeURIComponent(code)}`;
    try {
      await mailer.send({
      to: address,
      subject: 'Confirm Your Email for RivSpotter',
      text: `Confirm this address for your RivSpotter account:\n\n${link}\n\nThe link works for ${LINK_HOURS} hours. If you didn’t ask for this, ignore this email and nothing changes.\n\nRivSpotter\n${siteUrl}\n`,
      });
    } catch {
      throw new HttpError(503, 'email_unavailable', 'The confirmation email couldn’t be sent. Try again later.');
    }
    return { pending: address };
  }

  /** The link from the confirmation email. Anyone holding it may confirm; it works once. */
  async function confirm(body = {}) {
    const code = String(body.code || '');
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(code)) throw new HttpError(400, 'invalid_code', 'This link isn’t valid. Send a new one from your account.');
    const item = await store.get(`EMAILCODE#${hash(code)}`, 'CODE');
    if (!item || item.expires <= now()) throw new HttpError(400, 'invalid_code', 'This link has expired. Send a new one from your account.');
    const user = await users.get(item.userId);
    if (!user || user.deletion) throw new HttpError(400, 'invalid_code', 'This link isn’t valid anymore.');
    await users.setEmail(item.userId, item.email);
    await store.delete(item.pk, 'CODE');
    return { email: item.email };
  }

  async function remove(user) { return users.setEmail(user.id, null); }

  return { request, confirm, remove };
}

module.exports = { createEmail };
