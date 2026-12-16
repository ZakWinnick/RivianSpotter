'use strict';
// HTTP helpers for API Gateway HTTP API (payload format 2.0) events.

// Room for one trip at its 256 KB limit once escaped inside the request, with other changes.
// Clients split larger uploads into several requests.
const MAX_BODY = 1024 * 1024;
const ALLOWED_ORIGINS = new Set([
  'https://app.rivspotter.com', 'https://rivspotter.com', 'https://www.rivspotter.com',
  'https://beta.rivspotter.com', 'http://localhost:8080', 'http://127.0.0.1:8080',
]);

class HttpError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}

function corsHeaders(event) {
  const origin = event?.headers?.origin || event?.headers?.Origin;
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return {};
  return { 'access-control-allow-origin': origin, vary: 'origin' };
}

function json(event, status, body, extra = {}) {
  return {
    statusCode: status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...corsHeaders(event), ...extra },
    body: body === undefined ? '' : JSON.stringify(body),
  };
}

function readBody(event) {
  if (!event.body) return {};
  const text = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
  if (Buffer.byteLength(text) > MAX_BODY) throw new HttpError(413, 'body_too_large');
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch { throw new HttpError(400, 'invalid_json', 'The request body must be a JSON object.'); }
}

function bearer(event) {
  const header = event?.headers?.authorization || event?.headers?.Authorization || '';
  const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(header);
  return match ? match[1] : null;
}

module.exports = { HttpError, json, readBody, bearer, corsHeaders, ALLOWED_ORIGINS };
