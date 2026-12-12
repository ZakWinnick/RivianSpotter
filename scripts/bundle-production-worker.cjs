'use strict';
// Writes the single-file Cloudflare Worker for rivspotter.com and app.rivspotter.com
// (worker name: rivspotter-production-router). Paste it into the Worker's editor or deploy it with Wrangler.
// Usage: node scripts/bundle-production-worker.cjs [output path]
const fs = require('node:fs'), path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, 'production-data-router.cjs'), 'utf8')
  .replace(/\nmodule\.exports = [^\n]+\n?$/, '\n');
if (/module\.exports|require\(/.test(source)) throw Error('Router must stay dependency-free to bundle');
const worker = source + "\nconst routeCache={};\nexport default {async fetch(request){const response=await handleRequest(request,{routeCache});return response || new Response('Not found',{status:404});}};\n";
const output = process.argv[2] || path.join(__dirname, '../dist-worker/rivspotter-production-router.js');
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, worker);
console.log(`Wrote ${output}`);
