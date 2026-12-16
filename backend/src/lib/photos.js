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

/**
 * A JPEG with everything but the picture taken out: EXIF (which holds GPS location), XMP, IPTC,
 * comments, extra APP segments and anything after the image's end, where phones append more
 * images with their own EXIF. JFIF, Adobe and ICC colour segments stay, as they only describe how
 * to draw the pixels. Throws (code 'not_jpeg') for anything that isn't a well-formed JPEG.
 */
function stripJpegMetadata(input) {
  const buf = Buffer.from(input);
  const bad = () => Object.assign(new Error('Not a JPEG'), { code: 'not_jpeg' });
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw bad();
  const out = [buf.subarray(0, 2)];
  let i = 2;
  for (;;) {
    if (i + 4 > buf.length || buf[i] !== 0xff) throw bad();
    let marker = buf[i + 1];
    while (marker === 0xff && i + 2 < buf.length) { i += 1; marker = buf[i + 1]; } // fill bytes
    const length = buf.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > buf.length) throw bad();
    const segment = buf.subarray(i, i + 2 + length);
    if (marker === 0xda) {
      // Start of scan: the rest is image data (and, for progressive JPEGs, more tables and scans).
      // Inside the data 0xFF is always followed by 0x00 or a restart marker, so the first FFD9 is the end.
      let end = i + 2 + length;
      while (end + 1 < buf.length && !(buf[end] === 0xff && buf[end + 1] === 0xd9)) end += 1;
      if (end + 1 >= buf.length) throw bad();
      out.push(buf.subarray(i, end + 2));
      return Buffer.concat(out);
    }
    const isIcc = marker === 0xe2 && segment.subarray(4, 16).toString('latin1') === 'ICC_PROFILE\0';
    const keep = !(marker >= 0xe0 && marker <= 0xef) && marker !== 0xfe || marker === 0xe0 || marker === 0xee || isIcc;
    if (keep) out.push(segment);
    i += 2 + length;
  }
}

/** The production photo store. */
function createS3Photos({ bucket, region = process.env.AWS_REGION || 'us-east-1' }) {
  const { S3Client, HeadObjectCommand, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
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
    /** Publishes an upload: only a metadata-free copy is ever stored where people can see it. */
    async publish(from, to) {
      const upload = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: from }));
      const clean = stripJpegMetadata(Buffer.from(await upload.Body.transformToByteArray()));
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: to, Body: clean,
        ContentType: 'image/jpeg', CacheControl: 'private, max-age=86400' }));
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
    // An upload is a Buffer of its bytes, or just a size where the bytes don't matter.
    put(key, data) { objects.set(key, data); },
    async uploadUrl(key, contentType, bytes) { return { uploadUrl: `https://photos.test/${key}?type=${contentType}&bytes=${bytes}`, uploadHeaders: { 'Content-Type': contentType } }; },
    async viewUrl(key) { return `https://photos.test/${key}?signed`; },
    async size(key) { const o = objects.get(key); return Buffer.isBuffer(o) ? o.length : o || 0; },
    async publish(from, to) {
      const o = objects.get(from);
      objects.set(to, Buffer.isBuffer(o) ? stripJpegMetadata(o) : o);
      objects.delete(from);
    },
    async remove(key) { objects.delete(key); },
  };
}

module.exports = { presign, stripJpegMetadata, createS3Photos, createMemoryPhotos };
