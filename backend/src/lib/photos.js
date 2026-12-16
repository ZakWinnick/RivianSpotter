'use strict';
// Photo storage in a private S3 bucket. Uploads and views use short-lived presigned URLs, signed
// here with the function's own credentials (SigV4, query string), so no extra package is needed.
const crypto = require('node:crypto');

const hash = (v) => crypto.createHash('sha256').update(v).digest('hex');
const hmac = (key, v) => crypto.createHmac('sha256', key).update(v).digest();
const encode = (v) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/**
 * A presigned S3 URL for one request. `headers` (lowercase names) are signed, so the request must
 * send exactly those values: an upload can't change its type or size.
 */
function presign({ method, bucket, region, key, expires, credentials, headers = {}, now = Date.now(), host = `${bucket}.s3.${region}.amazonaws.com` }) {
  const stamp = new Date(now).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const date = stamp.slice(0, 8);
  const scope = `${date}/${region}/s3/aws4_request`;
  const signed = { host, ...headers };
  const names = Object.keys(signed).map((n) => n.toLowerCase()).sort();
  const query = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${credentials.accessKeyId}/${scope}`,
    'X-Amz-Date': stamp,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': names.join(';'),
    ...(credentials.sessionToken ? { 'X-Amz-Security-Token': credentials.sessionToken } : {}),
  };
  const canonicalQuery = Object.keys(query).sort().map((k) => `${encode(k)}=${encode(query[k])}`).join('&');
  const path = '/' + key.split('/').map(encode).join('/');
  const lower = Object.fromEntries(Object.entries(signed).map(([k, v]) => [k.toLowerCase(), v]));
  const canonicalHeaders = names.map((n) => `${n}:${String(lower[n]).trim()}\n`).join('');
  const request = [method, path, canonicalQuery, canonicalHeaders, names.join(';'), 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, hash(request)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, date), region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', signingKey).update(toSign).digest('hex');
  return `https://${host}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/** The production photo store. */
function createS3Photos({ bucket, region = process.env.AWS_REGION || 'us-east-1' }) {
  const { S3Client, HeadObjectCommand, CopyObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  const s3 = new S3Client({ region });
  const credentials = () => ({ accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    sessionToken: process.env.AWS_SESSION_TOKEN });
  return {
    async uploadUrl(key, contentType, bytes) {
      const headers = { 'content-type': contentType, 'content-length': String(bytes) };
      return { uploadUrl: presign({ method: 'PUT', bucket, region, key, expires: 600, credentials: credentials(), headers }),
        uploadHeaders: { 'Content-Type': contentType } };
    },
    async viewUrl(key) {
      return presign({ method: 'GET', bucket, region, key, expires: 3600, credentials: credentials() });
    },
    async size(key) {
      try { return (await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))).ContentLength || 0; }
      catch (error) { if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) return 0; throw error; }
    },
    async move(from, to) {
      await s3.send(new CopyObjectCommand({ Bucket: bucket, Key: to, CopySource: `${bucket}/${from}`,
        ContentType: 'image/jpeg', CacheControl: 'private, max-age=86400', MetadataDirective: 'REPLACE' }));
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: from }));
    },
    async remove(key) { await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })); },
  };
}

/** A stand-in for tests: uploads are "made" by calling put(). */
function createMemoryPhotos() {
  const objects = new Map();
  return {
    objects,
    put(key, bytes) { objects.set(key, bytes); },
    async uploadUrl(key, contentType, bytes) { return { uploadUrl: `https://photos.test/${key}?type=${contentType}&bytes=${bytes}`, uploadHeaders: { 'Content-Type': contentType } }; },
    async viewUrl(key) { return `https://photos.test/${key}?signed`; },
    async size(key) { return objects.get(key) || 0; },
    async move(from, to) { objects.set(to, objects.get(from)); objects.delete(from); },
    async remove(key) { objects.delete(key); },
  };
}

module.exports = { presign, createS3Photos, createMemoryPhotos };
