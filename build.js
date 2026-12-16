/* Reproducible static release. Only explicitly public files enter dist. */
const fs = require("node:fs"),
  path = require("node:path");
const { header } = require("./js/components.js");
const root = __dirname,
  dist = path.join(root, "dist");
const places = JSON.parse(
  fs.readFileSync(path.join(root, "data/locations.json"), "utf8"),
);
const charging = require('./scripts/generate-charging.cjs').generate();
const roamer = require('./scripts/generate-roamer.cjs').generate();
const locations = require('./js/location-model.js').combineLocations(places, charging, roamer.stations);
// Code changes must invalidate old shell caches, including when data has not changed.
const shellHash = require('node:crypto').createHash('sha256');
for (const file of ['index.html', 'dynamic.html', 'service-worker.js', 'css/style.css',
  'js/components.js', 'js/ran-performance.js', 'js/app.js', 'js/map.js', 'js/snapshot-store.js', 'js/dynamic-views.js', 'js/location-update-feed.js', 'js/updates.js',
  'trips.html', 'js/trips.js', 'js/storage-import.js']) {
  shellHash.update(file).update(fs.readFileSync(path.join(root, file)));
}
const release = require('./package.json').version + '-' + shellHash.digest('hex').slice(0, 12);
if (!Array.isArray(locations) || !locations.length)
  throw Error("Canonical location array is empty");
require("./scripts/generate-data.cjs").generate();
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
// Public, versioned read API: both normal and scheduled releases publish it.
require('./scripts/export-ios-catalog.cjs').writeCatalog(path.join(dist, 'api/v1/catalog.json'));
function copy(file) {
  const target = path.join(dist, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(root, file), target);
}
for (const file of [
  "index.html",
  "dynamic.html",
  "trips.html",
  "offline.html",
  "service-worker.js",
  "manifest.json",
  "CNAME",
  "css/style.css",
  "js/components.js",
  "js/location-model.js",
  "js/map.js",
  "js/app.js",
  "js/snapshot-store.js",
  "js/dynamic-views.js",
  "js/location-update-feed.js",
  "js/ran-performance.js",
  "js/trips.js",
  "js/config.js",
  "js/updates.js",
  "js/locations.js",
  "js/charging.js",
  "js/roamer.js",
  "data/roamer.json",
  "js/gallery.js",
  "js/storage-import.js",
  "storage-bridge.html",
  "assets/spotter-mark.svg",
  "assets/spotter-app-mark.png",
  "assets/spotter-social-card.png",
  "assets/spotter-social-card.svg",
  "assets/spotter-route.svg",
  "assets/spotter-route-icon.svg",
  "assets/charger-ran.jpg",
  "assets/charger-waypoint.jpg",
  "assets/jackson-wy-ran.jpg",
  "data/locations.json",
  "data/charging.json",
  "data/charging-summary.json",
  "data/refresh-summary.json",
  "data/location-history.json",
  "data/location-updates.json",
])
  copy(file);
const workerPath = path.join(dist, 'service-worker.js');
fs.writeFileSync(workerPath, fs.readFileSync(workerPath, 'utf8').replace(/const RELEASE = '[^']+';/, `const RELEASE = '${release}';`));
let index = fs.readFileSync(path.join(dist, "index.html"), "utf8");
index = index.replace(
  '<div data-site-header data-active="Map"></div>',
  header("Map"),
);
fs.writeFileSync(path.join(dist, "index.html"), index);
fs.mkdirSync(path.join(dist, "vendor"), { recursive: true });
for (const file of ["mapbox-gl.js", "mapbox-gl.css"])
  fs.copyFileSync(
    require.resolve("mapbox-gl/dist/" + file),
    path.join(dist, "vendor", file),
  );
// Editorial shells are design assets; location facts live only in the JSON snapshot.
for (const file of ["about.html", "privacy.html", "contact.html", "saved.html", "404.html"]) {
  let html=fs.readFileSync(path.join(root,file),"utf8");
  html=html.replace(/(<script defer src="\/js\/app\.js(?:\?[^"]*)?">)/, '<script defer src="/js/snapshot-store.js"></script>$1');
  fs.writeFileSync(path.join(dist,file),html);
}
fs.writeFileSync(path.join(dist, "robots.txt"), "User-agent: *\nAllow: /\nSitemap: https://app.rivspotter.com/sitemap.xml\n");
fs.writeFileSync(path.join(dist, ".nojekyll"), "");
// Universal links: rivspotter.com location pages open in the iOS app when it's installed.
fs.mkdirSync(path.join(dist, ".well-known"), { recursive: true });
const { APPLE_APP_SITE_ASSOCIATION } = require("./scripts/production-data-router.cjs");
fs.writeFileSync(path.join(dist, ".well-known/apple-app-site-association"),
  JSON.stringify(APPLE_APP_SITE_ASSOCIATION, null, 2) + "\n");
// Safari on iPhone shows the App Store banner from this tag; it appears once the app is public.
const appBanner = '<meta name="apple-itunes-app" content="app-id=' + require("./js/components.js").appStore.id + '">';
function versionAssets(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) versionAssets(file);
    else if (name.endsWith(".html"))
      fs.writeFileSync(
        file,
        fs
          .readFileSync(file, "utf8")
          .replace(
            /((?:src|href)="\/(?:js|css|vendor)\/[^"?]+\.(?:js|css))"/g,
            "$1?v=" + release + '"',
          )
          .replace(/(<meta name="viewport"[^>]*>)(?![^]*apple-itunes-app)/, "$1" + appBanner),
      );
  }
}
// rivspotter.com landing page (served at / by the production router; the explorer is at app.rivspotter.com).
fs.cpSync(path.join(root, "landing"), path.join(dist, "landing"), { recursive: true });
{
  const landingPath = path.join(dist, "landing/index.html");
  const listed = locations.filter(p => p.listed !== false).length;
  const live = require("./js/components.js").appStore.live === true;
  fs.writeFileSync(landingPath, fs.readFileSync(landingPath, "utf8")
    .replace(/(<span data-location-count>)[^<]*(<\/span>)/g, `$1${listed}$2`)
    .replace(/data-app-store="(?:pending|live)"/, `data-app-store="${live ? "live" : "pending"}"`));
}
// Explorer pages copy saved places and trips over from rivspotter.com once (see js/storage-import.js).
(function injectStorageImport(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) { if (file !== path.join(dist, "landing")) injectStorageImport(file); }
    else if (name.endsWith(".html") && file !== path.join(dist, "storage-bridge.html")) {
      const html = fs.readFileSync(file, "utf8");
      if (!html.includes("/js/storage-import.js") && html.includes("</head>"))
        fs.writeFileSync(file, html.replace("</head>", '<script defer src="/js/storage-import.js"></script></head>'));
    }
  }
})(dist);
versionAssets(dist);
const errors = [];
let htmlCount = 0;
function check(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) check(file);
    else if (name.endsWith(".html")) {
      htmlCount++;
      const text = fs.readFileSync(file, "utf8");
      for (const m of text.matchAll(
        /(?:href|src)="(\/[^"#?]*)(?:[?#][^"]*)?"/g,
      )) {
        const url = m[1];
        const target = path.join(dist, decodeURIComponent(url));
        if (!fs.existsSync(target) && !/^\/(?:locations|regions)(?:\/[a-z0-9-]+)?\/?$/.test(url) && !['/updates.html','/stats.html','/changelog.html','/sitemap.xml'].includes(url))
          errors.push(path.relative(dist, file) + ": " + url);
      }
    }
  }
}
check(dist);
if (errors.length)
  throw Error("Broken local URLs:\n" + [...new Set(errors)].join("\n"));
console.log(
  `Built ${htmlCount} HTML pages and ${locations.length} location records. All internal route and asset references resolve.`,
);
