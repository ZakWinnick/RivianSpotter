'use strict';
// RivSpotter API: one Lambda behind an API Gateway HTTP API.
const { HttpError, json, readBody, bearer } = require('./lib/http');
const { createApple } = require('./lib/apple');
const { createSessions } = require('./lib/sessions');
const { createUsers, publicProfile, sharedProfile } = require('./lib/users');
const { createJournal } = require('./lib/journal');
const { createPosts } = require('./lib/posts');

/** Return URLs registered on the Services ID. v2 runs on beta first. */
const WEB_RETURN_URLS = ['https://beta.rivspotter.com/auth/apple', 'https://app.rivspotter.com/auth/apple'];

/** Builds the request handler from its dependencies, so tests can pass memory and fakes. */
function createApp({ store, apple, secret, photos = null, notify = async () => {}, now = () => Date.now(), log = console }) {
  let posts;
  // An account purged for good takes its posts, photos and the reports it filed with it.
  const users = createUsers({ store, now, onPurgeItem: async (item) => {
    if (item.sk.startsWith('POSTREF#')) await posts.purge(item.postId);
    if (item.sk.startsWith('REPORTREF#')) await posts.forgetReport(item.postId, item.pk.slice('USER#'.length));
  } });
  posts = createPosts({ store, photos, now, notify: (event) => notify(event) });
  const needPhotos = () => { if (!photos) throw new HttpError(503, 'photos_unavailable', 'Photos aren’t available right now.'); };
  const sessions = createSessions({ store, secret, now });
  const journal = createJournal({ store, now });

  async function signedIn(event) {
    const auth = await sessions.authenticate(bearer(event));
    const user = await users.get(auth.userId);
    if (!user || user.deletion) throw new HttpError(401, 'unauthorized');
    return { ...auth, user };
  }

  const routes = {
    'GET /v1/health': async () => ({ ok: true }),

    // Sign in with Apple. The app sends Apple's identity token and, when it has one, the
    // authorization code, which is exchanged for the Apple refresh token used to revoke access later.
    'POST /v1/session': async (event) => {
      const body = readBody(event);
      const platform = body.platform === 'web' ? 'web' : 'ios';
      const identity = await apple.verifyIdentityToken(body.identityToken, { nonce: body.nonce });
      let { user, created } = await users.forApple(identity.sub, { email: identity.emailVerified ? identity.email : null });
      if (user.deletion) user = await users.cancelDeletion(user);
      if (body.authorizationCode) {
        // The web code exchange must name the return URL the sign-in used: the beta or the live site.
        const redirectUri = platform === 'web'
          ? (WEB_RETURN_URLS.includes(body.redirectUri) ? body.redirectUri : WEB_RETURN_URLS[0]) : undefined;
        const appleRefresh = await apple.exchangeCode(body.authorizationCode, identity.audience, redirectUri).catch(() => null);
        if (appleRefresh) await store.put({ pk: `USER#${user.id}`, sk: 'APPLETOKEN', token: appleRefresh, clientId: identity.audience });
      }
      const tokens = await sessions.issue(user, platform);
      return { status: created ? 201 : 200, body: { ...tokens, user: publicProfile(user), created } };
    },
    'POST /v1/session/refresh': async (event) => {
      const body = readBody(event);
      return sessions.refresh(body.refreshToken, users.get);
    },
    'DELETE /v1/session': async (event) => {
      const auth = await signedIn(event);
      await sessions.revoke(auth.sessionId, auth.userId);
      return { status: 204 };
    },

    'GET /v1/me': async (event) => publicProfile((await signedIn(event)).user),
    'PATCH /v1/me': async (event) => {
      const auth = await signedIn(event);
      return publicProfile(await users.update(auth.userId, readBody(event)));
    },
    // Apple requires in-app account deletion. Content is hidden and every session ends now;
    // everything is permanently deleted after 30 days unless the person signs in again.
    'DELETE /v1/me': async (event) => {
      const auth = await signedIn(event);
      const user = await users.requestDeletion(auth.userId);
      const appleToken = await store.get(`USER#${auth.userId}`, 'APPLETOKEN');
      if (appleToken) await apple.revoke(appleToken.token, appleToken.clientId).catch((e) => log.warn?.('apple revoke failed', e.message));
      await sessions.revokeAll(auth.userId);
      return { status: 202, body: publicProfile(user) };
    },

    'GET /v1/journal': async (event) => {
      const auth = await signedIn(event);
      const since = Number(event.queryStringParameters?.since || 0);
      if (!Number.isFinite(since) || since < 0) throw new HttpError(400, 'invalid_cursor');
      return journal.changes(auth.userId, since);
    },
    'POST /v1/journal': async (event) => {
      const auth = await signedIn(event);
      const body = readBody(event);
      return journal.apply(auth.userId, body.changes);
    },

    // Photos and reviews.
    'POST /v1/photos/upload': async (event) => {
      needPhotos();
      return posts.uploadUrl((await signedIn(event)).user, readBody(event));
    },
    'GET /v1/me/posts': async (event) => posts.mine((await signedIn(event)).user),
    'GET /v1/moderation/queue': async (event) => posts.queue((await signedIn(event)).user),
  };

  // Routes with a path parameter, tried in order after the exact routes.
  const ID = '([0-9a-f-]{36})';
  const PLACE = '([A-Za-z0-9_.:-]{1,80})';
  const patterns = [
    ['GET', new RegExp(`^/v1/places/${PLACE}/posts$`), async (event, [placeId]) => {
      needPhotos();
      return posts.forPlace(placeId);
    }],
    ['POST', new RegExp(`^/v1/places/${PLACE}/posts$`), async (event, [placeId]) => {
      needPhotos();
      const { user } = await signedIn(event);
      return { status: 201, body: (await posts.forPlaceAfterCreate(user, placeId, readBody(event))) };
    }],
    ['DELETE', new RegExp(`^/v1/posts/${ID}$`), async (event, [id]) => posts.remove((await signedIn(event)).user, id)],
    ['POST', new RegExp(`^/v1/posts/${ID}/report$`), async (event, [id]) => posts.report((await signedIn(event)).user, id, readBody(event))],
    ['POST', new RegExp(`^/v1/moderation/posts/${ID}$`), async (event, [id]) => posts.decide((await signedIn(event)).user, id, readBody(event))],
    // A profile its owner made public: alias or display name and published awards. Anything else
    // (no such account, private, being deleted) is the same 404, so profiles can't be probed.
    ['GET', new RegExp(`^/v1/profiles/${ID}$`), async (event, [id]) => {
      const user = await users.get(id);
      if (!user || user.deletion || !user.isPublic) throw new HttpError(404, 'not_found');
      return sharedProfile(user);
    }],
  ];

  /** The daily job: permanently deletes accounts whose 30-day window has ended. */
  async function purgeDue() {
    return { purged: await users.purgeDue() };
  }

  async function handle(event) {
    const route = `${event.requestContext?.http?.method} ${event.rawPath}`;
    if (event.requestContext?.http?.method === 'OPTIONS') return json(event, 204);
    let handler = routes[route], params = [];
    if (!handler) {
      const method = event.requestContext?.http?.method;
      for (const [m, re, fn] of patterns) {
        const match = method === m && re.exec(event.rawPath || '');
        if (match) { handler = fn; params = match.slice(1); break; }
      }
    }
    if (!handler) return json(event, 404, { error: 'not_found' });
    try {
      const result = await handler(event, params);
      if (result && typeof result.status === 'number' && ('body' in result || result.status === 204)) {
        return json(event, result.status, result.body);
      }
      return json(event, 200, result);
    } catch (error) {
      if (error instanceof HttpError) return json(event, error.status, { error: error.code, message: error.message !== error.code ? error.message : undefined });
      log.error?.('unhandled', route, error);
      return json(event, 500, { error: 'server_error' });
    }
  }
  handle.purgeDue = purgeDue;
  return handle;
}

let ready;
async function production() {
  const { SSMClient, GetParameterCommand } = require('@aws-sdk/client-ssm');
  const { createDynamoStore } = require('./lib/store');
  const ssm = new SSMClient({});
  const param = async (name, optional = false) => {
    try { return (await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: true }))).Parameter.Value; }
    catch (error) { if (optional && error.name === 'ParameterNotFound') return null; throw error; }
  };
  const prefix = process.env.PARAMETER_PREFIX;
  const [secret, privateKey] = await Promise.all([param(`${prefix}/session-secret`), param(`${prefix}/apple-private-key`, true)]);
  const apple = createApple({
    audiences: [process.env.APPLE_BUNDLE_ID, process.env.APPLE_SERVICES_ID].filter(Boolean),
    teamId: process.env.APPLE_TEAM_ID, keyId: process.env.APPLE_KEY_ID, privateKey,
  });
  const { createS3Photos } = require('./lib/photos');
  const photos = process.env.PHOTOS_BUCKET ? createS3Photos({ bucket: process.env.PHOTOS_BUCKET }) : null;
  return createApp({ store: createDynamoStore(process.env.TABLE_NAME), apple, secret, photos });
}

const app = () => (ready ??= production().catch((error) => { ready = undefined; throw error; }));
exports.handler = async (event) => (await app())(event);
exports.purge = async () => {
  const result = await (await app()).purgeDue();
  console.log(JSON.stringify(result));
  return result;
};
exports.createApp = createApp;
