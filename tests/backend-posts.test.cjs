const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApp } = require('../backend/src/index.js');
const { createApple } = require('../backend/src/lib/apple.js');
const { createMemoryStore } = require('../backend/src/lib/store.js');
const { createMemoryPhotos, presign, stripJpegMetadata } = require('../backend/src/lib/photos.js');

const BUNDLE = 'com.rivianspotter.app';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' };
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
function appleToken(sub, clock) {
  const now = Math.floor(clock / 1000);
  const input = `${b64({ alg: 'RS256', kid: 'k' })}.${b64({ iss: 'https://appleid.apple.com', aud: BUNDLE, sub, iat: now, exp: now + 600 })}`;
  return `${input}.${crypto.sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}

function setup() {
  let clock = Date.UTC(2026, 11, 15, 12);
  const store = createMemoryStore(), photos = createMemoryPhotos(), notices = [];
  const apple = createApple({ audiences: [BUNDLE], fetch: async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }), now: () => clock });
  apple.revoke = async () => true; apple.exchangeCode = async () => null;
  const app = createApp({ store, apple, secret: 'test-secret-'.repeat(4), photos, now: () => clock, notify: async (e) => { notices.push(e); }, log: { error() {}, warn() {} } });
  const call = async (method, path, { body, token } = {}) => {
    const res = await app({ rawPath: path, requestContext: { http: { method } }, headers: token ? { authorization: `Bearer ${token}` } : {},
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
  };
  const person = async (sub) => (await call('POST', '/v1/session', { body: { identityToken: appleToken(sub, clock) } })).body;
  return { store, photos, notices, call, person, tick: (ms) => { clock += ms; }, at: () => clock };
}

test('a review goes live at once and lists newest first with its author', async () => {
  const { call, person, tick } = setup();
  const a = await person('a'), b = await person('b');
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { displayName: 'Trail Zak' } });
  const made = await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: '  Fast   chargers,\r\n\r\n\r\ngood coffee. ' } });
  assert.equal(made.status, 201);
  assert.equal(made.body.text, 'Fast chargers,\n\ngood coffee.');
  assert.equal(made.body.author.name, 'Trail Zak');
  tick(1000);
  await call('POST', '/v1/places/41/posts', { token: b.accessToken, body: { kind: 'review', text: 'Second' } });
  const list = await call('GET', '/v1/places/41/posts');
  assert.deepEqual(list.body.posts.map((p) => p.text), ['Second', 'Fast chargers,\n\ngood coffee.']);
  assert.match(list.body.posts[1].author.name, /^Trail Zak$/);
  assert.equal((await call('GET', '/v1/places/99/posts')).body.posts.length, 0);
  // Signed out, empty, too long, or an unknown kind is refused.
  assert.equal((await call('POST', '/v1/places/41/posts', { body: { kind: 'review', text: 'x' } })).status, 401);
  for (const body of [{ kind: 'review', text: '   ' }, { kind: 'review', text: 'x'.repeat(1001) }, { kind: 'poll', text: 'x' }]) {
    assert.equal((await call('POST', '/v1/places/41/posts', { token: a.accessToken, body })).status, 400);
  }
});

test('a photo is uploaded to a signed URL, then moved under its post', async () => {
  const { call, person, photos } = setup();
  const a = await person('a');
  const up = await call('POST', '/v1/photos/upload', { token: a.accessToken, body: { contentType: 'image/jpeg', bytes: 2048 } });
  assert.equal(up.status, 200);
  assert.match(up.body.photoKey, new RegExp(`^pending/${a.user.id}/[0-9a-f-]{36}\\.jpg$`));
  assert.ok(up.body.uploadUrl);
  // Not uploaded yet: refused.
  assert.equal((await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'photo', photoKey: up.body.photoKey } })).status, 400);
  photos.put(up.body.photoKey, 2048);
  const made = await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'photo', photoKey: up.body.photoKey, text: 'Sunset' } });
  assert.equal(made.status, 201);
  assert.ok(!photos.objects.has(up.body.photoKey));
  assert.ok(photos.objects.has(`photos/${made.body.id}.jpg`));
  assert.match(made.body.photoUrl, /photos\/.*\.jpg\?signed/);
  // Only JPEGs up to 8 MB, and only your own uploads.
  assert.equal((await call('POST', '/v1/photos/upload', { token: a.accessToken, body: { contentType: 'image/png', bytes: 10 } })).status, 400);
  assert.equal((await call('POST', '/v1/photos/upload', { token: a.accessToken, body: { contentType: 'image/jpeg', bytes: 9 * 1024 * 1024 } })).status, 413);
  const b = await person('b');
  photos.put(`pending/${a.user.id}/x.jpg`, 10);
  assert.equal((await call('POST', '/v1/places/41/posts', { token: b.accessToken, body: { kind: 'photo', photoKey: `pending/${a.user.id}/x.jpg` } })).status, 400);
});

test('three reports hide a post until a moderator keeps or removes it', async () => {
  const { call, person, store, notices, photos } = setup();
  const author = await person('author');
  photos.put(`pending/${author.user.id}/p.jpg`, 100);
  const post = (await call('POST', '/v1/places/41/posts', { token: author.accessToken, body: { kind: 'photo', photoKey: `pending/${author.user.id}/p.jpg` } })).body;
  const reporters = [await person('r1'), await person('r2'), await person('r3')];
  assert.equal((await call('POST', `/v1/posts/${post.id}/report`, { token: author.accessToken, body: { reason: 'spam' } })).status, 400, 'not your own');
  assert.equal((await call('POST', `/v1/posts/${post.id}/report`, { token: reporters[0].accessToken, body: { reason: 'nope' } })).status, 400);
  await call('POST', `/v1/posts/${post.id}/report`, { token: reporters[0].accessToken, body: { reason: 'spam' } });
  await call('POST', `/v1/posts/${post.id}/report`, { token: reporters[0].accessToken, body: { reason: 'spam' } }); // repeat: no effect
  await call('POST', `/v1/posts/${post.id}/report`, { token: reporters[1].accessToken, body: { reason: 'offensive' } });
  assert.equal((await call('GET', '/v1/places/41/posts')).body.posts.length, 1, 'two reports: still live');
  await call('POST', `/v1/posts/${post.id}/report`, { token: reporters[2].accessToken, body: { reason: 'other' } });
  assert.equal((await call('GET', '/v1/places/41/posts')).body.posts.length, 0, 'three: hidden');
  assert.deepEqual(notices.filter((n) => n.type === 'moderation').map((n) => n.postId), [post.id], 'moderators told once');

  // Only moderators see the queue and decide.
  assert.equal((await call('GET', '/v1/moderation/queue', { token: reporters[0].accessToken })).status, 403);
  const mod = await person('mod');
  const profile = await store.get(`USER#${mod.user.id}`, 'PROFILE');
  profile.user.roles = ['moderator']; await store.put(profile);
  const queue = (await call('GET', '/v1/moderation/queue', { token: mod.accessToken })).body.posts;
  assert.equal(queue.length, 1);
  assert.deepEqual(queue[0].reasons.sort(), ['offensive', 'other', 'spam']);
  assert.equal(queue[0].status, 'hidden');
  await call('POST', `/v1/moderation/posts/${post.id}`, { token: mod.accessToken, body: { action: 'keep' } });
  assert.equal((await call('GET', '/v1/places/41/posts')).body.posts.length, 1, 'kept: live again');
  assert.equal((await call('GET', '/v1/moderation/queue', { token: mod.accessToken })).body.posts.length, 0);
  assert.deepEqual(notices.filter((n) => n.type === 'post-reviewed').map((n) => [n.userId, n.action]), [[author.user.id, 'keep']]);

  // A new report queues it again; removing it takes the photo too.
  const r4 = await person('r4');
  await call('POST', `/v1/posts/${post.id}/report`, { token: r4.accessToken, body: { reason: 'spam' } });
  assert.equal((await call('GET', '/v1/moderation/queue', { token: mod.accessToken })).body.posts.length, 1);
  await call('POST', `/v1/moderation/posts/${post.id}`, { token: mod.accessToken, body: { action: 'remove' } });
  assert.equal((await call('GET', '/v1/places/41/posts')).body.posts.length, 0);
  assert.ok(!photos.objects.has(`photos/${post.id}.jpg`));
  assert.equal((await call('GET', '/v1/moderation/queue', { token: mod.accessToken })).body.posts.length, 0);
});

test('authors delete their own posts; others can’t', async () => {
  const { call, person } = setup();
  const a = await person('a'), b = await person('b');
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Mine' } })).body;
  assert.equal((await call('DELETE', `/v1/posts/${post.id}`, { token: b.accessToken })).status, 403);
  assert.equal((await call('DELETE', `/v1/posts/${post.id}`, { token: a.accessToken })).status, 204);
  assert.equal((await call('GET', '/v1/places/41/posts')).body.posts.length, 0);
  assert.equal((await call('GET', '/v1/me/posts', { token: a.accessToken })).body.posts[0].status, 'removed');
});

test('posting is limited to 20 a day', async () => {
  const { call, person, tick } = setup();
  const a = await person('a');
  for (let i = 0; i < 20; i++) assert.equal((await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: `R${i}` } })).status, 201);
  assert.equal((await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'One more' } })).status, 429);
  tick(24 * 3600 * 1000);
  const again = await person('a');
  assert.equal((await call('POST', '/v1/places/41/posts', { token: again.accessToken, body: { kind: 'review', text: 'Next day' } })).status, 201);
});

test('a deleted account’s posts disappear at once and are gone after the purge', async () => {
  const { call, person, photos, store } = setup();
  const a = await person('a');
  photos.put(`pending/${a.user.id}/p.jpg`, 100);
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'photo', photoKey: `pending/${a.user.id}/p.jpg` } })).body;
  await call('DELETE', '/v1/me', { token: a.accessToken });
  assert.equal((await call('GET', '/v1/places/41/posts')).body.posts.length, 0);
  // The daily purge, 31 days later, runs through the app so posts go with the account.
  const purged = await createApp({ store, apple: {}, secret: 'test-secret-'.repeat(4), photos, now: () => Date.UTC(2027, 0, 20) }).purgeDue();
  assert.equal(purged.purged, 1);
  assert.equal(await store.get(`POST#${post.id}`, 'POST'), null);
  assert.equal((await store.query('PLACE#41')).length, 0);
  assert.ok(!photos.objects.has(`photos/${post.id}.jpg`));
});

test('upload URLs sign the photo’s type and size', () => {
  const url = presign({ method: 'PUT', bucket: 'b', region: 'us-east-1', key: 'pending/u/x.jpg', expires: 600,
    credentials: { accessKeyId: 'AK', secretAccessKey: 'SK', sessionToken: 'TOKEN' }, headers: { 'content-type': 'image/jpeg', 'content-length': '2048' } });
  assert.match(url, /^https:\/\/b\.s3\.us-east-1\.amazonaws\.com\/pending\/u\/x\.jpg\?/);
  assert.match(url, /X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost/);
  assert.match(url, /X-Amz-Security-Token=TOKEN/);
  assert.match(url, /X-Amz-Expires=600/);
});

test('a photo that isn’t uploaded yet doesn’t use up the day’s posts', async () => {
  const { call, person } = setup();
  const a = await person('a');
  for (let i = 0; i < 25; i++) {
    assert.equal((await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'photo', photoKey: `pending/${a.user.id}/missing.jpg` } })).status, 400);
  }
  assert.equal((await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Still allowed' } })).status, 201);
});

test('a failed post gives back its place in the day’s allowance', async () => {
  const { call, person, photos, store } = setup();
  const a = await person('a');
  photos.put(`pending/${a.user.id}/p.jpg`, 100);
  photos.publish = async () => { throw new Error('S3 down'); };
  assert.equal((await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'photo', photoKey: `pending/${a.user.id}/p.jpg` } })).status, 500);
  const counter = (await store.query(`USER#${a.user.id}`, 'POSTDAY#'))[0];
  assert.equal(counter.count, 0);
  assert.equal((await store.query(`USER#${a.user.id}`, 'POSTREF#')).length, 0);
});

test('older live posts still show behind many hidden ones', async () => {
  const { call, person, store, tick } = setup();
  const a = await person('a');
  const old = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'The old one' } })).body;
  // 120 newer posts, all hidden.
  for (let i = 0; i < 120; i++) {
    tick(1000);
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, createdAt = Date.UTC(2026, 11, 16) + i;
    await store.put({ pk: `POST#${id}`, sk: 'POST', version: 0, post: { id, placeId: '41', userId: a.user.id, kind: 'review', text: 'x', status: 'hidden', reports: 3, createdAt } });
    await store.put({ pk: 'PLACE#41', sk: `POST#${String(createdAt).padStart(15, '0')}#${id}`, postId: id });
  }
  assert.deepEqual((await call('GET', '/v1/places/41/posts')).body.posts.map((p) => p.id), [old.id]);
});

test('a purge keeps the post until its photo is really deleted', async () => {
  const { call, person, photos, store } = setup();
  const a = await person('a');
  photos.put(`pending/${a.user.id}/p.jpg`, 100);
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'photo', photoKey: `pending/${a.user.id}/p.jpg` } })).body;
  await call('DELETE', '/v1/me', { token: a.accessToken });
  const remove = photos.remove;
  photos.remove = async () => { throw new Error('S3 down'); };
  const app = createApp({ store, apple: {}, secret: 'test-secret-'.repeat(4), photos, now: () => Date.UTC(2027, 0, 20), log: { error() {}, warn() {} } });
  await assert.rejects(app.purgeDue());
  assert.ok(await store.get(`POST#${post.id}`, 'POST'), 'record kept for the retry');
  photos.remove = remove;
  assert.equal((await app.purgeDue()).purged, 1);
  assert.equal(await store.get(`POST#${post.id}`, 'POST'), null);
  assert.ok(!photos.objects.has(`photos/${post.id}.jpg`));
});

test('a moderator can’t bring back a post its author deleted', async () => {
  const { call, person, store } = setup();
  const a = await person('a'), r = await person('r'), mod = await person('mod');
  const profile = await store.get(`USER#${mod.user.id}`, 'PROFILE'); profile.user.roles = ['moderator']; await store.put(profile);
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Mine' } })).body;
  await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } });
  // The author deletes it just as the moderator's keep is being written.
  const putIf = store.putIf.bind(store);
  let raced = false;
  store.putIf = async (item, field, expected) => {
    if (!raced && item.post?.reviewedAt) { raced = true; await call('DELETE', `/v1/posts/${post.id}`, { token: a.accessToken }); }
    return putIf(item, field, expected);
  };
  assert.equal((await call('POST', `/v1/moderation/posts/${post.id}`, { token: mod.accessToken, body: { action: 'keep' } })).status, 404);
  assert.equal((await store.get(`POST#${post.id}`, 'POST')).post.status, 'removed');
});

test('a failed create leaves no post behind', async () => {
  const { call, person, store } = setup();
  const a = await person('a');
  const put = store.put.bind(store);
  store.put = async (item, opts) => { if (item.pk === 'PLACE#41') throw new Error('write failed'); return put(item, opts); };
  assert.equal((await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Lost' } })).status, 500);
  store.put = put;
  assert.equal([...store.rows.values()].filter((r) => String(r.pk).startsWith('POST#')).length, 0);
  assert.equal((await store.query(`USER#${a.user.id}`, 'POSTREF#')).length, 0);
});

test('a report that fails after its marker is saved still counts when retried', async () => {
  const { call, person, store, tick } = setup();
  const a = await person('a'), r = await person('r');
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Hi' } })).body;
  const putIf = store.putIf.bind(store);
  store.putIf = async () => { throw new Error('storage blip'); };
  assert.equal((await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } })).status, 500);
  store.putIf = putIf;
  tick(20_000);
  await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } });
  assert.equal((await store.get(`POST#${post.id}`, 'POST')).post.reports, 1);
  assert.equal((await store.query('MODQUEUE')).length, 1);
  // And it counts only once, however often it's retried.
  await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } });
  assert.equal((await store.get(`POST#${post.id}`, 'POST')).post.reports, 1);
});

test('a report racing the author’s delete leaves nothing in the queue', async () => {
  const { call, person, store } = setup();
  const a = await person('a'), r = await person('r');
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Bye' } })).body;
  const get = store.get.bind(store);
  let raced = false;
  store.get = async (pk, sk) => {
    // The author deletes right after the report reads the post.
    const row = await get(pk, sk);
    if (!raced && pk === `POST#${post.id}` && sk === 'POST') { raced = true; store.get = get; await call('DELETE', `/v1/posts/${post.id}`, { token: a.accessToken }); }
    return row;
  };
  await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } });
  assert.equal((await store.query('MODQUEUE')).length, 0);
  assert.equal((await get(`POST#${post.id}`, 'POST')).post.status, 'removed');
});

// A small JPEG with the metadata phones write: EXIF with GPS, XMP, a comment, an ICC profile,
// and a second image with its own EXIF appended after the end, as phones do.
function phoneJpeg() {
  const seg = (marker, body) => { const b = Buffer.from(body, 'latin1'); const h = Buffer.alloc(4); h[0] = 0xff; h[1] = marker; h.writeUInt16BE(b.length + 2, 2); return Buffer.concat([h, b]); };
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
    seg(0xe1, 'Exif\0\0GPSLatitude 37.7749 GPSLongitude -122.4194'),
    seg(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>exif:GPSLatitude</x:xmpmeta>'),
    seg(0xe2, 'ICC_PROFILE\0\x01\x01colour-data'),
    seg(0xe2, 'MPF\0secondary images'),
    seg(0xfe, 'Shot at home'),
    seg(0xdb, '\0' + 'q'.repeat(64)),
    seg(0xda, '\x01\x01\0\0\x3f\0'),
    Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd9]),
    Buffer.from([0xff, 0xd8]), seg(0xe1, 'Exif\0\0GPSLatitude 37.7749'), Buffer.from([0xff, 0xd9]),
  ]);
}

test('a published photo keeps its picture but loses its location and other metadata', async () => {
  const { call, person, photos } = setup();
  const a = await person('a');
  const key = `pending/${a.user.id}/geo.jpg`;
  photos.put(key, phoneJpeg());
  const made = await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'photo', photoKey: key } });
  assert.equal(made.status, 201);
  const published = photos.objects.get(`photos/${made.body.id}.jpg`).toString('latin1');
  for (const gone of ['Exif', 'GPS', 'xmpmeta', 'MPF', 'Shot at home']) assert.ok(!published.includes(gone), `${gone} removed`);
  for (const kept of ['JFIF', 'ICC_PROFILE', 'q'.repeat(64)]) assert.ok(published.includes(kept), `${kept} kept`);
  assert.ok(published.endsWith('\x12\xff\x00\x34\xff\xd0\x56\xff\xd9'), 'image data intact, nothing after its end');
  assert.ok(!photos.objects.has(key));
});

test('an upload that isn’t a JPEG is refused and gives back the day’s allowance', async () => {
  const { call, person, photos, store, at } = setup();
  const a = await person('a');
  photos.put(`pending/${a.user.id}/x.jpg`, Buffer.from('GIF89a not a jpeg'));
  const res = await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'photo', photoKey: `pending/${a.user.id}/x.jpg` } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'invalid_photo');
  const dayKey = new Date(at()).toISOString().slice(0, 10);
  assert.equal((await store.get(`USER#${a.user.id}`, `POSTDAY#${dayKey}`))?.count || 0, 0);
});

test('a report retried after its queue entry failed still counts once', async () => {
  const { call, person, store, tick } = setup();
  const a = await person('a'), r = await person('r');
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Hi' } })).body;
  const put = store.put.bind(store);
  store.put = async (item, opts) => { if (item.pk === 'MODQUEUE') throw new Error('storage blip'); return put(item, opts); };
  assert.equal((await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } })).status, 500);
  store.put = put;
  tick(20_000);
  await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } });
  assert.equal((await store.get(`POST#${post.id}`, 'POST')).post.reports, 1);
  assert.equal((await store.query('MODQUEUE')).length, 1);
});

test('a moderator removal that fails part way can be retried to finish', async () => {
  const { call, person, store, photos } = setup();
  const a = await person('a'), r = await person('r'), m = await person('m');
  const profile = await store.get(`USER#${m.user.id}`, 'PROFILE');
  profile.user.roles = ['moderator']; await store.put(profile);
  photos.put(`pending/${a.user.id}/p.jpg`, 100);
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'photo', photoKey: `pending/${a.user.id}/p.jpg` } })).body;
  await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } });
  const del = store.delete.bind(store);
  store.delete = async (pk, sk) => { if (pk === 'MODQUEUE') throw new Error('storage blip'); return del(pk, sk); };
  assert.equal((await call('POST', `/v1/moderation/posts/${post.id}`, { token: m.accessToken, body: { action: 'remove' } })).status, 500);
  store.delete = del;
  const again = await call('POST', `/v1/moderation/posts/${post.id}`, { token: m.accessToken, body: { action: 'remove' } });
  assert.equal(again.status, 200);
  assert.equal((await store.query('MODQUEUE')).length, 0);
  assert.equal((await store.query('PLACE#41')).length, 0);
  assert.ok(![...photos.objects.keys()].some((k) => k.startsWith('photos/')));
  // Done once, it's done: a third try finds nothing to decide.
  assert.equal((await call('POST', `/v1/moderation/posts/${post.id}`, { token: m.accessToken, body: { action: 'remove' } })).status, 404);
});

test('the queue clears entries an interrupted review left behind', async () => {
  const { call, person, store } = setup();
  const m = await person('m');
  const profile = await store.get(`USER#${m.user.id}`, 'PROFILE');
  profile.user.roles = ['moderator']; await store.put(profile);
  await store.put({ pk: 'MODQUEUE', sk: '000000000000001#gone', postId: 'gone' });
  assert.deepEqual((await call('GET', '/v1/moderation/queue', { token: m.accessToken })).body.posts, []);
  assert.equal((await store.query('MODQUEUE')).length, 0);
});

test('a published photo keeps its orientation, alone, so it isn’t shown sideways', () => {
  // EXIF in Intel byte order: Orientation 6 (rotate 90°), then a GPS IFD pointer.
  const tiff = Buffer.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 2, 0,
    0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0,
    0x25, 0x88, 4, 0, 1, 0, 0, 0, 38, 0, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff, Buffer.from('GPS 37.7749,-122.4194', 'latin1')]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, Buffer.from([0xff, 0xda, 0, 2, 0x11, 0xff, 0xd9])]);
  const out = stripJpegMetadata(jpeg).toString('latin1');
  assert.ok(!out.includes('GPS') && !out.includes('\x25\x88'), 'location gone');
  assert.ok(out.includes('Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06'), 'orientation 6 kept');
  // An upright photo gets no EXIF at all.
  const upright = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xda, 0, 2, 0x11, 0xff, 0xd9])]);
  assert.ok(!stripJpegMetadata(upright).toString('latin1').includes('Exif'));
});

test('reports that arrive while a moderator keeps a post stay in the queue', async () => {
  const { call, person, store } = setup();
  const a = await person('a'), m = await person('m');
  const profile = await store.get(`USER#${m.user.id}`, 'PROFILE');
  profile.user.roles = ['moderator']; await store.put(profile);
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Hi' } })).body;
  const first = [];
  for (const n of ['r1', 'r2', 'r3']) first.push(await person(n));
  for (const r of first) await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } });
  // Three new reports land between the keep and its cleanup.
  const del = store.delete.bind(store);
  let raced = false;
  store.delete = async (pk, sk) => {
    if (pk === 'MODQUEUE' && !raced) {
      raced = true;
      for (const n of ['s1', 's2', 's3']) { const r = await person(n); await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } }); }
    }
    return del(pk, sk);
  };
  assert.equal((await call('POST', `/v1/moderation/posts/${post.id}`, { token: m.accessToken, body: { action: 'keep' } })).status, 200);
  store.delete = del;
  const stored = (await store.get(`POST#${post.id}`, 'POST')).post;
  assert.equal(stored.status, 'hidden');
  assert.deepEqual((await call('GET', '/v1/moderation/queue', { token: m.accessToken })).body.posts.map((p) => p.id), [post.id]);
});

test('a purged account’s reports are deleted with it', async () => {
  const { call, person, store, photos } = setup();
  const a = await person('a'), r = await person('r');
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Hi' } })).body;
  await call('POST', `/v1/posts/${post.id}/report`, { token: r.accessToken, body: { reason: 'spam' } });
  await call('DELETE', '/v1/me', { token: r.accessToken });
  const purged = await createApp({ store, apple: {}, secret: 'test-secret-'.repeat(4), photos, now: () => Date.UTC(2027, 0, 20) }).purgeDue();
  assert.equal(purged.purged, 1);
  assert.equal(await store.get(`POST#${post.id}`, `REPORT#${r.user.id}`), null);
  const stored = (await store.get(`POST#${post.id}`, 'POST')).post;
  assert.ok(!stored.reportedBy.includes(r.user.id));
  assert.equal(stored.reports, 1);
});

test('the queue reads a post once when an old entry for it is still there', async () => {
  const { call, person, store, tick } = setup();
  const a = await person('a'), m = await person('m');
  const profile = await store.get(`USER#${m.user.id}`, 'PROFILE');
  profile.user.roles = ['moderator']; await store.put(profile);
  const post = (await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Hi' } })).body;
  const r1 = await person('r1');
  await call('POST', `/v1/posts/${post.id}/report`, { token: r1.accessToken, body: { reason: 'spam' } });
  // The keep's cleanup fails, then a new report queues the post again.
  const del = store.delete.bind(store);
  store.delete = async (pk, sk) => { if (pk === 'MODQUEUE') throw new Error('storage blip'); return del(pk, sk); };
  assert.equal((await call('POST', `/v1/moderation/posts/${post.id}`, { token: m.accessToken, body: { action: 'keep' } })).status, 200);
  store.delete = del;
  tick(1000);
  const r2 = await person('r2');
  await call('POST', `/v1/posts/${post.id}/report`, { token: r2.accessToken, body: { reason: 'spam' } });
  assert.equal((await store.query('MODQUEUE')).length, 2);
  const res = await call('GET', '/v1/moderation/queue', { token: m.accessToken });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.posts.map((p) => p.id), [post.id]);
  assert.equal((await store.query('MODQUEUE')).length, 1, 'old entry cleared');
});

test('a photo published for a post that then fails is still found and deleted by the purge', async () => {
  const { call, person, store, photos } = setup();
  const a = await person('a');
  photos.put(`pending/${a.user.id}/p.jpg`, 100);
  const put = store.put.bind(store);
  store.put = async (item, opts) => { if (item.pk === 'PLACE#41') throw new Error('write failed'); return put(item, opts); };
  const remove = photos.remove;
  photos.remove = async () => { throw new Error('S3 down'); };
  assert.equal((await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'photo', photoKey: `pending/${a.user.id}/p.jpg` } })).status, 500);
  store.put = put; photos.remove = remove;
  assert.equal([...photos.objects.keys()].filter((k) => k.startsWith('photos/')).length, 1);
  assert.deepEqual((await call('GET', '/v1/me/posts', { token: a.accessToken })).body.posts, [], 'not shown to the author');
  await call('DELETE', '/v1/me', { token: a.accessToken });
  const purged = await createApp({ store, apple: {}, secret: 'test-secret-'.repeat(4), photos, now: () => Date.UTC(2027, 0, 20) }).purgeDue();
  assert.equal(purged.purged, 1);
  assert.equal([...photos.objects.keys()].filter((k) => k.startsWith('photos/')).length, 0);
  assert.equal([...store.rows.values()].filter((r) => String(r.pk).startsWith('POST#')).length, 0);
});

test('a profile picture is uploaded like a photo, published under the account and shown with it', async () => {
  const { call, person, photos } = setup();
  const a = await person('a'), b = await person('b');
  assert.equal(a.user.avatarUrl, null);
  const up = (await call('POST', '/v1/photos/upload', { token: a.accessToken, body: { contentType: 'image/jpeg', bytes: 2048 } })).body;
  // Not uploaded yet, someone else's upload, or a path outside pending: refused.
  assert.equal((await call('PUT', '/v1/me/avatar', { token: a.accessToken, body: { photoKey: up.photoKey } })).status, 400);
  photos.put(up.photoKey, 2048);
  assert.equal((await call('PUT', '/v1/me/avatar', { token: b.accessToken, body: { photoKey: up.photoKey } })).status, 400);
  assert.equal((await call('PUT', '/v1/me/avatar', { token: a.accessToken, body: { photoKey: `pending/${a.user.id}/../photos/x.jpg` } })).status, 400);
  assert.equal((await call('PUT', '/v1/me/avatar', { body: { photoKey: up.photoKey } })).status, 401);
  const set = await call('PUT', '/v1/me/avatar', { token: a.accessToken, body: { photoKey: up.photoKey } });
  assert.equal(set.status, 200);
  assert.match(set.body.avatarUrl, new RegExp(`avatars/${a.user.id}/[0-9a-f-]{36}\\.jpg\\?signed$`));
  assert.ok(!photos.objects.has(up.photoKey));
  const first = [...photos.objects.keys()].find((k) => k.startsWith(`avatars/${a.user.id}/`));
  assert.ok(first);
  // It comes back on the account, next to posts, and on the public profile once that's on.
  assert.equal((await call('GET', '/v1/me', { token: a.accessToken })).body.avatarUrl, set.body.avatarUrl);
  await call('POST', '/v1/places/41/posts', { token: a.accessToken, body: { kind: 'review', text: 'Nice' } });
  assert.equal((await call('GET', '/v1/places/41/posts')).body.posts[0].author.avatarUrl, set.body.avatarUrl);
  assert.equal((await call('GET', `/v1/profiles/${a.user.id}`)).status, 404);
  await call('PATCH', '/v1/me', { token: a.accessToken, body: { isPublic: true } });
  assert.equal((await call('GET', `/v1/profiles/${a.user.id}`)).body.avatarUrl, set.body.avatarUrl);
  // A new picture replaces the old one, which is deleted.
  const up2 = (await call('POST', '/v1/photos/upload', { token: a.accessToken, body: { contentType: 'image/jpeg', bytes: 1024 } })).body;
  photos.put(up2.photoKey, 1024);
  const again = await call('PUT', '/v1/me/avatar', { token: a.accessToken, body: { photoKey: up2.photoKey } });
  assert.notEqual(again.body.avatarUrl, set.body.avatarUrl);
  assert.ok(!photos.objects.has(first));
  // Removing it deletes it and the account goes back to initials.
  const removed = await call('DELETE', '/v1/me/avatar', { token: a.accessToken });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.avatarUrl, null);
  assert.equal([...photos.objects.keys()].filter((k) => k.startsWith('avatars/')).length, 0);
  assert.equal((await call('GET', '/v1/places/41/posts')).body.posts[0].author.avatarUrl, null);
});

test('a profile picture is metadata-free and is deleted with the account', async () => {
  const { call, person, photos, store } = setup();
  const a = await person('a');
  const up = (await call('POST', '/v1/photos/upload', { token: a.accessToken, body: { contentType: 'image/jpeg', bytes: 64 } })).body;
  photos.put(up.photoKey, Buffer.from('not a jpeg'));
  assert.equal((await call('PUT', '/v1/me/avatar', { token: a.accessToken, body: { photoKey: up.photoKey } })).status, 400);
  assert.equal((await store.get(`USER#${a.user.id}`, 'PROFILE')).user.avatar ?? null, null);
  const up2 = (await call('POST', '/v1/photos/upload', { token: a.accessToken, body: { contentType: 'image/jpeg', bytes: 2048 } })).body;
  photos.put(up2.photoKey, 2048);
  await call('PUT', '/v1/me/avatar', { token: a.accessToken, body: { photoKey: up2.photoKey } });
  assert.equal([...photos.objects.keys()].filter((k) => k.startsWith('avatars/')).length, 1);
  // Scheduled for deletion: the picture stays (signing in restores it) until the purge.
  await call('DELETE', '/v1/me', { token: a.accessToken });
  assert.equal([...photos.objects.keys()].filter((k) => k.startsWith('avatars/')).length, 1);
  const purged = await createApp({ store, apple: {}, secret: 'test-secret-'.repeat(4), photos, now: () => Date.UTC(2027, 0, 20) }).purgeDue();
  assert.equal(purged.purged, 1);
  assert.equal([...photos.objects.keys()].filter((k) => k.startsWith('avatars/')).length, 0);
});

test('a picture whose deletion fails is kept for cleanup, then deleted by a later change or the purge', async () => {
  const { call, person, photos, store } = setup();
  const a = await person('a');
  const upload = async () => {
    const up = (await call('POST', '/v1/photos/upload', { token: a.accessToken, body: { contentType: 'image/jpeg', bytes: 2048 } })).body;
    photos.put(up.photoKey, 2048);
    return up.photoKey;
  };
  await call('PUT', '/v1/me/avatar', { token: a.accessToken, body: { photoKey: await upload() } });
  const first = [...photos.objects.keys()].find((k) => k.startsWith('avatars/'));
  // Storage refuses once: removal still succeeds for the person, and the old picture is remembered.
  const remove = photos.remove;
  photos.remove = async (key) => { if (key === first) throw new Error('S3 down'); return remove(key); };
  const removed = await call('DELETE', '/v1/me/avatar', { token: a.accessToken });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.avatarUrl, null);
  assert.ok(photos.objects.has(first));
  assert.equal((await store.query(`USER#${a.user.id}`, 'AVATARGONE#')).length, 1);
  // The next change retries it.
  photos.remove = remove;
  await call('PUT', '/v1/me/avatar', { token: a.accessToken, body: { photoKey: await upload() } });
  assert.ok(!photos.objects.has(first));
  assert.equal((await store.query(`USER#${a.user.id}`, 'AVATARGONE#')).length, 0);
  // A leftover that's still there at the purge goes with the account.
  const second = [...photos.objects.keys()].find((k) => k.startsWith('avatars/'));
  photos.remove = async (key) => { if (key === second) throw new Error('S3 down'); return remove(key); };
  await call('DELETE', '/v1/me/avatar', { token: a.accessToken });
  assert.ok(photos.objects.has(second));
  photos.remove = remove;
  await call('DELETE', '/v1/me', { token: a.accessToken });
  const purged = await createApp({ store, apple: {}, secret: 'test-secret-'.repeat(4), photos, now: () => Date.UTC(2027, 0, 20) }).purgeDue();
  assert.equal(purged.purged, 1);
  assert.equal([...photos.objects.keys()].filter((k) => k.startsWith('avatars/')).length, 0);
  assert.equal((await store.query(`USER#${a.user.id}`)).length, 0);
});

test('the browser API allows PUT for profile pictures', () => {
  const template = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'backend', 'template.yaml'), 'utf8');
  assert.match(template, /AllowMethods: \[[^\]]*\bPUT\b[^\]]*\]/);
});

test('a picture stored by a publish that then fails is deleted, not left behind', async () => {
  const { call, person, photos } = setup();
  const a = await person('a');
  const up = (await call('POST', '/v1/photos/upload', { token: a.accessToken, body: { contentType: 'image/jpeg', bytes: 2048 } })).body;
  photos.put(up.photoKey, 2048);
  const publish = photos.publish;
  photos.publish = async (from, to) => { photos.objects.set(to, 2048); throw new Error('pending delete failed'); };
  assert.equal((await call('PUT', '/v1/me/avatar', { token: a.accessToken, body: { photoKey: up.photoKey } })).status, 500);
  photos.publish = publish;
  assert.equal([...photos.objects.keys()].filter((k) => k.startsWith('avatars/')).length, 0);
});
