# Deployment

GitHub Pages serves the `dist` artifact produced by `.github/workflows/test.yml`. Pages must use GitHub Actions as its build source. The CNAME remains `rivspotter.com`.

Pull requests run tests, build and production dependency audit. A successful push to `main` deploys with `pages: write` and `id-token: write` scoped to the deployment job. Build permissions are read-only.

Before releasing: run `npm test`, `npm run build`, and `npm audit --omit=dev`; check desktop/mobile finder flows and exact changed destination pages. After releasing, reopen the public site and confirm deployed data/date, styles, old-cache upgrade, source links, and at least one destination route.

Rollback by reverting the release commit, advancing the service worker/build release stamp, and allowing the same workflow to deploy. Never revert to a release containing browser-stored write credentials.

See `docs/OPERATIONS.md` for cache and maintenance boundaries.

## Domains

- **rivspotter.com:** the landing page (`landing/`), served at `/` by the production Cloudflare Worker (`rivspotter-production-router`, source `scripts/production-data-router.cjs`). It also keeps serving the read-only data the iOS app and widgets fetch (`/api/v1/catalog.json`, `/data/*.json`), `/assets/*`, the universal-links file and `/storage-bridge.html`. Every other path, including `/locations/<slug>/` and `/?q=...`, redirects permanently (301) to the same path on app.rivspotter.com.
- **app.rivspotter.com:** the explorer and every location page. Canonical URLs, Open Graph tags, feeds and the sitemap use this host.
- **Old visitors:** `/service-worker.js` on rivspotter.com is a replacement worker that clears the explorer's old caches and removes itself. On first visit, app.rivspotter.com copies saved places and trips from rivspotter.com's browser storage through `/storage-bridge.html` (`js/storage-import.js`).

The Worker isn't deployed by GitHub Actions. To change it, run `node scripts/bundle-production-worker.cjs` and paste `dist-worker/rivspotter-production-router.js` into the Worker's editor in Cloudflare (or deploy it with Wrangler).

### Moving the explorer to app.rivspotter.com (one-time)

Do these in order, so rivspotter.com never redirects to a host that doesn't answer yet:

1. Merge the release so production has `landing/`, `storage-bridge.html` and the app.rivspotter.com URLs.
2. In Cloudflare DNS for rivspotter.com, add `app` as a proxied (orange cloud) record. The Worker answers every request, so the target only has to exist: `AAAA app 100::` works.
3. In Workers Routes, add `app.rivspotter.com/*` for `rivspotter-production-router`, next to the existing `rivspotter.com/*` route.
4. Deploy the bundled Worker.
5. Check: `https://rivspotter.com/` shows the landing page; `https://rivspotter.com/locations/<slug>/` redirects to app.rivspotter.com; `https://app.rivspotter.com/` shows the map; both hosts return JSON at `/.well-known/apple-app-site-association`; the iOS app still loads its catalog.
