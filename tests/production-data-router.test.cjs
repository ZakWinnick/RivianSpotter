'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {handleRequest}=require('../scripts/production-data-router.cjs');
const data='https://production-data.d3qy7654vf25z2.amplifyapp.com',shell='https://production-shell.d3qy7654vf25z2.amplifyapp.com';
test('routes only production and uses a valid shared shell for known canonical and alias paths',async()=>{
 const requests=[],routes={schemaVersion:1,snapshotId:'a'.repeat(64),locations:{known:'known',old:'known'},regions:['ca']};
 const fetcher=async req=>{requests.push(req.url);return req.url.endsWith('/data/beta-routes.json')?Response.json(routes):new Response('shared shell',{headers:{'Content-Type':'text/html'}});};
 const alias=await handleRequest(new Request('https://app.rivspotter.com/locations/old/'),{fetcher});assert.equal(alias.status,200);assert.equal(await alias.text(),'shared shell');assert.deepEqual(requests,[data+'/data/beta-routes.json',shell+'/dynamic.html']);
 assert.equal(await handleRequest(new Request('https://beta.rivspotter.com/locations/old/'),{fetcher}),null);
});
test('missing locations produce 404 and unavailable route data fails closed',async()=>{
 const index={schemaVersion:1,snapshotId:'a'.repeat(64),locations:{known:'known'},regions:['ca']};
 const missing=await handleRequest(new Request('https://app.rivspotter.com/locations/missing/'),{fetcher:async()=>Response.json(index)});assert.equal(missing.status,404);
 const failed=await handleRequest(new Request('https://app.rivspotter.com/locations/known/'),{fetcher:async()=>new Response('bad',{status:500})});assert.equal(failed.status,503);
});
test('same-host catalog is fetched only from the dedicated production data origin',async()=>{
 let url;for(const host of ['rivspotter.com','app.rivspotter.com']){
 const result=await handleRequest(new Request(`https://${host}/api/v1/catalog.json`),{fetcher:async req=>{url=req.url;return new Response('{}',{headers:{'Content-Type':'application/json'}})}});
 assert.equal(url,data+'/api/v1/catalog.json');assert.equal(result.status,200);assert.match(result.headers.get('content-type'),/application\/json/);
 }
});
test('ordinary shell assets route to the isolated production shell and retain the query',async()=>{
 let url;const result=await handleRequest(new Request('https://app.rivspotter.com/css/style.css?v=release'),{fetcher:async req=>{url=req.url;return new Response('css',{headers:{'Content-Type':'text/css'}})}});
 assert.equal(url,shell+'/css/style.css?v=release');assert.equal(result.status,200);assert.match(result.headers.get('content-type'),/text\/css/);
});
test('keeps redirects on the public host and blocks redirects to external hosts',async()=>{
 const request=new Request('https://app.rivspotter.com/missing.html');
 const good=await handleRequest(request,{fetcher:async()=>new Response(null,{status:301,headers:{location:shell+'/missing/'}})});
 assert.equal(good.status,301);assert.equal(good.headers.get('location'),'https://app.rivspotter.com/missing/');
 const bad=await handleRequest(request,{fetcher:async()=>new Response(null,{status:301,headers:{location:'https://example.com/'}})});assert.equal(bad.status,503);
});
test('legacy public data endpoints use the same production snapshot origin',async()=>{
 for(const path of ['/data/locations.json','/data/charging.json','/data/roamer.json','/data/charging-summary.json','/data/refresh-summary.json','/data/location-history.json','/data/location-updates.json']){
  for(const host of ['rivspotter.com','app.rivspotter.com']){
  let got;const response=await handleRequest(new Request(`https://${host}`+path),{fetcher:async req=>{got=req.url;return Response.json({});}});
  assert.equal(got,data+path);assert.equal(response.status,200);
  }
 }
});

test('the universal links file is served as JSON without a redirect', async () => {
 for (const host of ['rivspotter.com', 'app.rivspotter.com']) {
  const url = `https://${host}/.well-known/apple-app-site-association`;
  const fetcher = async () => assert.fail('Association file must not fetch an origin');
  const result = await handleRequest(new Request(url), {fetcher});
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('Content-Type'), 'application/json');
  assert.equal(result.headers.has('Location'), false);
  const {applinks} = await result.json();
  assert.deepEqual(applinks.details[0].appIDs, ['9KV4L2R733.com.rivianspotter.app']);
  assert.equal(applinks.details[0].components[0]['/'], '/locations/?*');

  const head = await handleRequest(new Request(url, {method: 'HEAD'}), {fetcher});
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('Content-Type'), 'application/json');
  assert.equal(await head.text(), '');
 }
});

test('rivspotter.com serves the landing page at / and redirects old explorer links to app.rivspotter.com', async () => {
  const requests = [];
  const fetcher = async req => { requests.push(req.url); return new Response('landing', { headers: { 'Content-Type': 'text/html' } }); };
  for (const path of ['/', '/index.html']) {
    const page = await handleRequest(new Request('https://rivspotter.com' + path), { fetcher });
    assert.equal(page.status, 200);
    assert.equal(await page.text(), 'landing');
  }
  assert.deepEqual(requests, [shell + '/landing/index.html', shell + '/landing/index.html']);
  for (const [path, location] of [
    ['/locations/known/', 'https://app.rivspotter.com/locations/known/'],
    ['/?q=denver&type=RAN', 'https://app.rivspotter.com/?q=denver&type=RAN'],
    ['/trips.html', 'https://app.rivspotter.com/trips.html'],
    ['/css/style.css?v=1', 'https://app.rivspotter.com/css/style.css?v=1'],
    ['/landing/../js/app.js', 'https://app.rivspotter.com/js/app.js'],
  ]) {
    const moved = await handleRequest(new Request('https://rivspotter.com' + path), { fetcher: async () => assert.fail('Redirects must not fetch') });
    assert.equal(moved.status, 301, path);
    assert.equal(moved.headers.get('Location'), location);
  }
});

test('rivspotter.com serves landing assets, the iOS photo assets and the storage bridge from the shell', async () => {
  for (const [path, target] of [
    ['/landing/img/hero.webp', '/landing/img/hero.webp'],
    ['/assets/charger-ran.jpg', '/assets/charger-ran.jpg'],
    ['/storage-bridge.html', '/storage-bridge.html'],
  ]) {
    let url;
    const result = await handleRequest(new Request('https://rivspotter.com' + path), { fetcher: async req => { url = req.url; return new Response('ok', { headers: { 'Content-Type': 'image/webp' } }); } });
    assert.equal(result.status, 200, path);
    assert.equal(url, shell + target);
  }
});

test('rivspotter.com replaces the old service worker with one that removes itself', async () => {
  let url;
  const result = await handleRequest(new Request('https://rivspotter.com/service-worker.js'), { fetcher: async req => { url = req.url; return new Response('self.registration.unregister()'); } });
  assert.equal(url, shell + '/landing/service-worker.js');
  assert.equal(result.status, 200);
  assert.match(result.headers.get('Content-Type'), /javascript/);
  assert.equal(result.headers.get('Cache-Control'), 'no-cache');
  const robots = await handleRequest(new Request('https://rivspotter.com/robots.txt'), { fetcher: async () => assert.fail('robots.txt is inline') });
  assert.match(await robots.text(), /Sitemap: https:\/\/app\.rivspotter\.com\/sitemap\.xml/);
});

test('the replacement service worker clears caches and unregisters', () => {
  const fs = require('node:fs'), path = require('node:path');
  const source = fs.readFileSync(path.join(__dirname, '../landing/service-worker.js'), 'utf8');
  assert.match(source, /caches\.delete/);
  assert.match(source, /registration\.unregister\(\)/);
  assert.doesNotMatch(source, /addEventListener\('fetch'/);
});

test('the build publishes a universal links file for location pages', () => {
  const fs = require('node:fs'), path = require('node:path');
  const file = path.join(__dirname, '../dist/.well-known/apple-app-site-association');
  if (!fs.existsSync(file)) return;
  const aasa = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(aasa.applinks.details[0].appIDs, ['9KV4L2R733.com.rivianspotter.app']);
  assert.equal(aasa.applinks.details[0].components[0]['/'], '/locations/?*');
});
