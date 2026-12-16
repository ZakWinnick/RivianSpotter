# RivSpotter cross-platform community plan

**Status:** Draft for Zak's review. No implementation or release is authorized by this document.

## Goal

Give people one optional RivSpotter account across the website and iOS app, with shared visit stats, adventure-themed recognition, and user-contributed photos and reviews. Both platforms should offer the same core capabilities while using interfaces appropriate to each. Browsing remains available without an account.

## Confirmed product decisions

- Privacy first: visits and stats are private by default. Account holders can earn titles regardless of profile privacy; private holders appear under an anonymous Spotter identifier.
- **Trailmaster** is the overall leader by qualifying check-ins across locations.
- **Outpost Scout** is the first person to check in at an individual location.
- **Site Ranger** is the current check-in leader at an individual location.
- People can contribute attributed photos and leave star ratings and/or written reviews in a “RivSpotter Reviews” section on each location in both platforms. Video is shelved for now. Eligible user-submitted photos rotate as location featured images on both platforms.
- v2 includes opt-in iOS push alerts for followed locations and on-device arrival reminders. Live Activities and charging-session telemetry are outside v2 scope.
- Trips is part of the v2 website scope, with a beta preview and a native iOS version for App Review. People can create a private trip, order catalog stops, log visits with notes, and share a recap. The initial iOS and beta implementations store trips locally on each device or browser.
- Launch all planned features together; configure an AWS spend alert at $50 per month. The alert does not cap spending.
- AWS is the preferred platform for the entire website and shared backend. Plan a full website migration, including the public catalog, existing URLs, domain and HTTPS, while preserving the separate iOS app. Final service choices, architecture, and costs need review.
- The web and iOS apps are developed in their respective existing chats; this chat coordinates shared requirements and decisions.

## Current starting point

- The website is statically hosted, and saved locations are stored locally in the browser. It needs a separate service for accounts and user data.
- The iOS journal is stored locally and synchronized through the user's private iCloud database. Its check-ins are self-reported and can include past visits; Sign in with Apple is a separate identity from iCloud.
- The shared location catalog already has location IDs and aliases. The new service must resolve aliases to canonical IDs and preserve user contributions across location renames and merges.
- Existing location photographs have separate rights considerations. User uploads do not establish rights to existing third-party photographs.

## Proposed experience

### Account, privacy, and migration

1. Browse locations without signing in. Offer Sign in with Apple on web and iOS for shared stats and contributions. A backend validates Apple credentials and issues RivSpotter sessions; it never relies on an email address as the account identifier.
2. After sign-in, explain which visit fields will sync and allow an explicit choice to import existing visits. Show a preview and the import result. Never upload private notes or Base Camp data by default. Keep the original iCloud journal intact until an import is verified; make retries idempotent using visit IDs.
3. Offer an explicit browser-saves import on the website. Define merge and deletion behavior before enabling two-way sync. Handle offline edits, retries, duplicate records, conflict resolution, and deletion tombstones without silently losing data.
4. Provide settings for a private or public profile. Private title holders appear under a non-sensitive, randomly assigned public alias such as Spotter #482; do not expose an internal account identifier. Explain that a title or badge date may reveal limited achievement information. Private visit history and exact visit times are not publicly visible by default.
5. Offer account deletion in both apps with a 30-day retention and recovery period, followed by permanent deletion. Explain the deadline and how to cancel the request and recover the account during that period; define access, public visibility, notification, token revocation, backup expiration, and completion behavior before implementation. After permanent deletion, remove the account’s public contributions, including photos and reviews, and their attribution, as well as associated account data, subject to any legally required retention. Revoke Sign in with Apple tokens and remove public media from caches. A returning person can create a new account, with no promise of restoring deleted data. Verify the 30-day period and deletion timing against applicable legal requirements. Apple guidance: https://developer.apple.com/support/offering-account-deletion-in-your-app/.

### Check-ins, badges, and titles

Check-ins are self-reported; do not describe them as verified physical visits. Apply the same versioned server-side rules to both apps. Show eligibility, progress, and the effective period in plain language.

**Proposed rules for review:**

- A person can record another check-in in their personal journal at the same location after two hours have elapsed since their last check-in there. The same interval applies to reward qualification. This allows multiple legitimate visits in a day while limiting spam. Enforce the rule consistently across web and iOS, including the iOS widget; define timestamp handling, historical entries, imports, and offline reconciliation before implementation. Do not silently delete existing journal entries when introducing the rule.
- Trailmaster and Site Ranger use all-time qualifying check-in totals, overall and per location respectively. The holder keeps the title until another account exceeds their total. Ties do not displace the incumbent; define a stable tie-breaker if there is no incumbent. Each person who earns either title receives a permanent profile badge with the date earned, even if later surpassed; privacy settings govern its display.
- Outpost Scout goes to the account with the earliest eligible dated check-in at a location, including explicitly imported historical journal visits. Preserve existing data and visit dates; imports are self-reported and can arrive later, so an earlier eligible import can change the current Scout. Retain each earned badge and its award date on that person's profile. Use the stored visit timestamp to order existing visits, as Zak requested. For identical timestamps, prefer the earliest import with a stable final tie-breaker. Define handling of missing or invalid timestamps before implementation; do not pretend the data proves physical presence.
- All account holders participate in title eligibility, including private accounts. Show a private title holder using their anonymous Spotter alias. Make clear that showing a title still reveals limited achievement information, and do not expose underlying private visit history. After a holder's permanent account deletion, pass the title to the next eligible person; for Scout use the next earliest eligible visit. Define behavior during the recovery period and on disqualification before implementation.
- Start with a small set of badges: first check-in, five distinct locations, first visit to each supported location category, and an explorer milestone across multiple regions. Final thresholds and definitions need catalog validation. Badges can be private; publishing them requires consent.

### Photos and reviews

- Signed-in users can submit content from either platform to a canonical location. Show contributor display name, submission status, and an edit/delete control. Before submitting a photo (and video if added later), require an unchecked checkbox by which the contributor gives RivSpotter permission to use the media; clearly state alongside it that the media will be publicly displayed. Link the applicable media-use terms, ask the contributor to confirm they have the right to grant permission, and retain a record of consent and the terms version. Apply this to each upload flow on both platforms.
- Provide a “RivSpotter Reviews” section on each location on web and iOS. Let each signed-in person submit a star rating, a written review, or both; require at least one. Use a five-star scale and one review per person per location, editable at any time; show creation and edit dates and support reporting and removal.
- Store uploaded originals privately; validate and process uploads before publication, remove sensitive metadata including GPS from published derivatives, and restrict file size and type. Use a secure upload flow and keep moderation decisions server-side.
- Choose the featured photo from published, eligible, non-deleted user photos for that canonical location. Use one deterministic, server-provided rotation per location per day so web and iOS show the same choice, subject to cache refresh. Show attribution alongside it. Fall back to an appropriately licensed existing image or a neutral placeholder when the pool is empty; removal or revocation must invalidate cached selections promptly.
- Video uploads are shelved and outside the current delivery scope. Revisit demand and processing costs later.

### Push notifications — proposed for review

- Add optional iOS push using Amazon SNS and Apple Push Notification service (APNs). Request iOS permission in context and provide per-category controls; notifications are optional.
- Candidate categories: earned badges or titles, changes to a held title, reports requiring an authorized moderator's attention, and moderation decisions on the user's own submissions. Confirm categories, defaults, and frequency before implementation.
- Use optional on-device location-triggered reminders (approved approach): with explicit notification and appropriate location permission, use Core Location region monitoring and a quiet local notification to suggest checking in or viewing the location. Prefer processing proximity on-device without sending continuous location to AWS. Do not check in automatically. Respect disabled permissions and make the feature independently switchable. Propose a dwell or repeat-suppression interval and avoid prompting again after a recent check-in; settle thresholds during review.
- iOS monitors at most 20 conditions at once, so design and test a strategy for choosing and refreshing nearby locations, sparse coverage, travel, power use, permissions, and behavior after force quit. Region events may be delayed or missed; do not promise a reminder at every arrival. Apple silent background pushes are different: they do not display reminders and are not guaranteed; use only for appropriate background refresh. References: [Core Location monitoring](https://developer.apple.com/documentation/corelocation/monitoring-the-user-s-proximity-to-geographic-regions) and [background pushes](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app).
- Keep lock-screen copy discreet, avoid exposing private visits, and remove or disassociate device tokens on sign-out and deletion. Handle token refresh, invalid endpoints and duplicate events; maintain an in-app source of truth because push delivery is not guaranteed.
- Test on physical devices in development and production APNs environments. Include notification costs in the AWS estimate and $50 alert. Web push is a separate option to evaluate, not assumed in this scope.
- References: [AWS SNS mobile push prerequisites](https://docs.aws.amazon.com/sns/latest/dg/sns-prerequisites-for-mobile-push-notifications.html) and [Apple notification permission](https://developer.apple.com/documentation/usernotifications/asking-permission-to-use-notifications).

### Location alerts — proposed for v2

- Put **Follow updates** on every location detail page on web and iOS, including coming-soon locations. Keep it separate from **Save** so saving a location does not subscribe anyone. Show when a location is followed and let the person unfollow it from the same page. Let people opt in separately to iOS push and email while keeping followed updates available in the app.
- Keep follows private and synced through the shared RivSpotter account. Store follows by canonical location ID and resolve aliases so they survive listing renames, merges, and the transition from coming soon to open. Include a **Following** list in account settings and a manage-preferences and unsubscribe link in each digest.
- Let people follow individual sites, choose broader state/province and location-type alerts, or use both. Include a location only once when it matches multiple preferences. Send one digest per day after the verified refresh when there are matching changes. Skip entries whose only change is average peak power.
- Send optional push alerts for meaningful changes at followed stations, such as a RAN opening or a change in reported charger equipment status. Show when the status was checked. Broader watchlists and custom digests remain candidates for RivSpotter Plus. Delivery by push is available without a subscription for updates a person can already follow.

### Trust and operations

Publish photos and reviews after automatic technical validation; people can report them for human review. Provide reporting, blocking, contact information, published content rules, and prompt review and removal. Design for copyright complaints and consent withdrawal. Zak can assign Admin and Moderator roles to trusted accounts. Provide authenticated dashboards on web and in the iOS app for reports, review, removal, and audit history, with independently configurable push, email, or both for report notifications. Role permissions: Admins have full site administration access, including updating and changing site items, managing roles, and moderating content. Moderators can review reports and moderate reviews and photos, including removal or restoration, and can view site stats read-only. Moderators cannot edit or change other site items, settings, or role assignments. The moderation section is their only editing area in the admin dashboard. Enforce permissions server-side on every request, log privileged actions, and protect role assignment. Define site-item editing workflows, catalog refresh interactions, and sensitive infrastructure access separately before implementation. Agree on notification channel and response coverage before launch. Account deletion, privacy disclosures, retention, backups, audit logs, and media-use terms must match actual behavior. Review current Apple requirements before submission.

## Shared technical design

Use AWS as the preferred platform for both the website and the shared backend. Evaluate AWS Amplify Hosting against S3 with CloudFront for the static site; evaluate Amazon Cognito with Sign in with Apple, a suitable database, Amazon S3 for photo storage, and API/compute and notification services. Select specific services after reviewing access controls, security, backups, portability, operating effort, and usage-based costs. Build an estimated monthly cost for plausible traffic and storage scenarios and set an AWS spend alert at $50 per month; AWS pricing varies by service and usage (https://aws.amazon.com/amplify/pricing/). No infrastructure provisioning or migration is authorized yet.

The shared service owns account identity and sessions; canonical location references; opted-in synced visits and stats; versioned achievement calculations; profile privacy and anonymous aliases; reviews; contribution metadata; moderation state; and featured-photo selection. Use least-privilege access, server-side authorization, rate limits, secure upload paths, and separation of private user records from public content. Public catalog browsing must continue when community services are unavailable.

Plan migration of the static build and all assets, location catalog feeds, redirects and canonical URLs, HTTPS certificates, DNS, automated deployments and scheduled catalog refreshes. Inventory current integrations and secrets without copying them into source control. Use a staging environment to test the site and iOS catalog compatibility, then plan DNS cutover, monitoring, and a reversible rollback to the prior hosting. Confirm domain and DNS access, costs, and production deployment authority before cutover.

Web and iOS consume the same documented contracts for identity, visits, achievements, review and media submission, moderation status, and featured images. Use fixtures and contract tests to check consistent results. New media hosts must be explicitly supported by iOS. Keep the existing catalog feed and its refresh pipeline independent of community uploads.

## Admin edits and the source catalog — agreed approach

Preserve the automatically refreshed catalog as the underlying source of record. Admin changes should be stored separately as field-level overrides, never written over the imported source records. A location shows the override when one is active and otherwise the latest source value; show both values, origin, editor, date and reason in the dashboard. Allow an Admin to remove an override to reveal the current source value, and keep an audit history. When a source refresh changes an overridden field, flag it for review rather than silently discarding either value. Existing location IDs and aliases must remain stable.

Zak approved this approach; the list of editable fields remains to be defined. Before implementation, inventory the fields, their sources and current validation; decide which fields are editable, how explicit blanks and conflicting sources work, and how overrides propagate into the public website and iOS catalog without changing the API v1 contract. Validate overrides, retain rollback and revision history, and test refreshes, alias merges, deleted locations, caching, concurrent edits and restores. Moderators may only view stats and moderate photos/reviews; they cannot change catalog overrides.

### Initial editable-field proposal

| Field group | Admin controls | Validation and source safeguards |
| --- | --- | --- |
| Presentation | Display name and location category | Preserve canonical identity, aliases and source records; category affects both apps' filters. |
| Address and map | Street address, city, region, postal code, country, coordinates and precision | Validate together. An address change must not silently retain an unverified precise pin or directions link; label approximate coordinates. |
| Hours and contact | General, service and charging hours, time zone, phone, booking/directions URLs | Keep hours by service and network, validate time zone and URLs, and explicitly date exceptions. |
| Status and services | Location/service status, capabilities and services | Keep statuses distinct; require reason and supporting evidence for status changes. Do not infer operations from a check-in. |
| Charging details | Per-network charger/connector counts, power, access, hours and rates | Validate structured values and keep co-located RAN and Waypoint information separate. |
| Editorial | A clearly labeled Admin note | Escape content, record author, reason, and date. |

Never make source or canonical IDs, aliases, source URLs/hashes, retrieval timestamps, source verification dates, grades or calculated statistics directly editable. Photos and reviews use their separate community workflows. This allowlist is a starting proposal for review, not permission to change source facts.

Each override records canonical source identity and field, value (distinguishing an explicit clear from no override), editor, reason, evidence, timestamps, and observed source revision/value. Require optimistic concurrency, reversible history, and authorized API requests. Source refreshes continue normally; compare changed fields to the observed source and flag conflicts for an Admin without discarding either value or changing the source verification date. For aliases or merged locations, migrate overrides only when the mapping is unambiguous; queue conflicts, especially between co-located charging networks. Publish an effective catalog built from a specific source commit and override revision. An Admin change, normal release and scheduled refresh each run validation and publish their exact tested artifact under one serialization scheme.

### iOS migration and date precision

Existing journal visits have UUIDs and dates, and the shared local SQLite journal is mirrored to private CloudKit; the widget writes to that same journal. Preserve those records and private notes, use explicit account import consent and idempotent UUIDs, and reconcile edits, deletions, account changes and retry checkpoints. Never silently delete an existing visit. Share a canonical-location two-hour check in app and widget; exactly two hours is allowed. Use an atomic local write and a server conditional write for account-linked check-ins. If offline devices produce a conflict, retain the local visit and clearly mark it as not qualifying pending resolution rather than silently losing it; final journal behavior needs review against the two-hour requirement.

Use the existing stored visit timestamp to order historical Outpost Scout candidates, as Zak requested. Preserve that timestamp on import; the existing editor selects a date, so the stored time may not always represent an actual arrival time and check-ins remain self-reported. For identical timestamps, use earliest import and a stable final tie-breaker. Earlier imports can change the current Scout while previous earners keep their dated badges. Define handling for missing or invalid timestamps without discarding existing journal records.

The existing iOS arrival monitor already manages up to 20 regions for the widget. Coordinate region ownership so independently disabling reminders or widget proximity never disables the other. Test permissions, recent-check-in and repeat suppression, region refresh, force quit, and real-device limitations. Preserve `/api/v1/catalog.json`, same-host HTTPS, revision, aliases and offline caching for installed clients.

### Cutover and recovery gates

1. Inventory production hostnames, redirects, DNS including mail records, TLS, feeds, cache policy, site build and GitHub integrations; record a baseline and rollback owner. Prepare staging using production-like fixtures and restricted AWS access.
2. Validate ordinary releases, daily refreshes, and override publications from immutable source and override revisions. Preserve the existing refresh validations, source pacing, recovery artifacts, and shared publish lock. Confirm the exact tested artifact is what AWS publishes; a bot push cannot be assumed to start a second workflow.
3. Verify web paths, old domains, catalog and aliases, installed iOS clients, widget, permissions, offline behavior, photos, notifications, Admin/Moderator access, deletion and restored backups. Exercise site/API failure separately; keep private iCloud journal available.
4. Coordinate the iOS release and website cutover with DNS/TLS checks and monitoring. Hold the old host as a rollback target; avoid unintended changes to email DNS records. Verify live site, catalog revision and refresh after cutover.
5. For a catalog rollback, publish restored content under a **newer** revision: installed iOS clients reject older revisions. Roll back site assets separately from community database, and never restore private/deleted data from backup without reapplying deletion requests.

## AWS architecture recommendation

**Proposed region:** US East (N. Virginia), subject to verification of pricing, data residency, and service availability. Use infrastructure as code, separate production and staging resources, a dedicated AWS account or appropriately isolated environment, least-privilege roles, MFA for administrators, and GitHub OIDC rather than long-lived AWS keys. No provisioning is authorized until review.

| Need | Recommended AWS service | Design and trade-off |
| --- | --- | --- |
| Website and public catalog | **Amplify Hosting** | Host the existing static `dist` build with managed HTTPS, CDN and Git-based deployment. Prefer its simpler deployment and rollback over maintaining an S3/CloudFront deployment ourselves; validate redirects, headers, catalog paths and custom domains in staging. Keep DNS with its current provider unless a change is needed. |
| Sign-in | **Cognito user pool**, federated with Sign in with Apple | One identity across web and iOS; configure Apple's app/Services ID association and callbacks. Verify the full native iOS, web, token revocation and deletion flows before committing to this integration. Use MFA for privileged moderators and separate authorization for admin access. |
| API and logic | **API Gateway HTTP API + Lambda** | Server-authorized check-ins, permissions, awards, reviews, moderation and photo selection. Keep public catalog static and available if API services fail. Use idempotent requests and conditional writes for the two-hour rule and title transitions. |
| User data | **DynamoDB on-demand** | Store account references, visits, consent, badges, leader state, reviews and moderation metadata. Design access patterns, transaction boundaries, global/per-location rankings and deletion indexes first; on-demand capacity avoids maintaining a database server, but reporting and migrations need explicit design. Enable point-in-time recovery and test restores. |
| Photos | **Private S3 buckets + Lambda processing + CloudFront delivery** | Signed uploads to quarantine; validate and strip metadata; automatic validation and processing before publishing safe derivatives, with reporting and moderator removal. Keep originals private; use first-party HTTPS URLs, caching and invalidation. Do not expose the upload bucket or trust client-provided approval state. |
| Moderation | **Restricted web and iOS dashboards + SES notifications** | Admins have full site administration and role management; Moderators can moderate reviews and photos and view stats read-only, with no other editing privileges. Record privileged actions in an audit log. Let each eligible Admin or Moderator choose push, email, or both for report notifications. Use SES for email after configuring a verified sender and production sending access; confirm destination and batching. |
| Operations | **CloudWatch, AWS Budgets, CloudTrail and EventBridge Scheduler** | Logs/alerts, a $50 monthly AWS spend alert and anomaly notifications, audit events, and scheduled deletion processing. Budget alerts are not hard spending limits; confirm recipient and alert basis before setup. Configure retention, backups and deletion verification explicitly. |

**Deployment and migration:** GitHub Actions currently tests and builds `dist` and publishes it to GitHub Pages; the scheduled refresh also publishes its own tested artifact because bot pushes do not trigger the regular deployment workflow. Keep the existing validated refresh workflow initially, but change both publishing paths to publish the exact tested artifact to the selected AWS host, with one concurrency lock. Verify Amplify's artifact deployment and commit-trigger behavior in staging before selecting the mechanism; a bot push alone must not be assumed to trigger a deployment. Preserve catalog revision invariants, `/api/v1` paths, redirects, cache behavior, external integrations and failure handling. Inventory all live domains, DNS, verification records, certificates and outbound dependencies before cutover. Test old iOS clients against staging without changing production, then cut over DNS and monitor; retain the previous deployment and documented rollback procedure until verification is complete.

## Illustrative monthly AWS cost

These are planning scenarios, not a quote or measured traffic. They assume US East pricing, a single production environment, no AWS promotional credits, no video, and standard Amplify builds. Staging, data transfer between services, taxes, existing domain/DNS charges, GitHub Actions, Mapbox and other third-party services are additional. Actual AWS account free-tier eligibility, region, image sizes, caching, retries, security and backups can materially change charges. Validate each line in the AWS Pricing Calculator before provisioning.

| Monthly assumption | Initial scenario | Larger scenario |
| --- | ---: | ---: |
| Site/CDN transfer and stored build | 100 GB; 1 GB | 500 GB; 2 GB |
| Amplify build minutes | 400 | 1,000 |
| Active account users | 1,000 | 10,000 |
| API requests / Lambda invocations | 1 million | 5 million |
| DynamoDB on-demand read / write request units | 5 million / 1 million | 25 million / 5 million |
| Total stored photos, originals and derivatives | 20 GB | 100 GB |

Illustrative metered components at published rates, without assuming promotional credits: Amplify transfer at $0.15/GB is **$15 / $75** and build minutes at $0.01/minute are **$4 / $10**, plus stored artifacts. API Gateway HTTP API at the published $1/million example is **$1 / $5**, excluding transfer. DynamoDB on-demand request units at AWS's $0.125/million reads and $0.625/million writes example are **$1.25 / $6.25**; transactional requests, indexes and larger records consume additional units. Lambda requests and duration, Cognito, S3 storage and requests, CloudFront photo delivery, processing, monitoring, backup, SES, and DNS remain additional; account-level free allowances and existing usage affect several lines. Photo delivery is deliberately **not included** in site transfer above and must be estimated separately from expected views and derivative size. These components total approximately **$21.25 / $96.25 per month before the omitted costs**, so they are a partial subtotal, not a total bill. Establish a working budget only after photo traffic and the other omitted items are priced.

### Expanded sizing model for review

For a more useful starting budget, assume additionally: 50,000 / 250,000 photo views per month at a 1 MB derivative (about 50 / 250 GB of photo delivery); 20 / 100 GB total S3 originals and derivatives; 1 / 10 GB DynamoDB table data; 1,000 notification emails; and the API invocations above running for 200 ms at 128 MB. These are invented planning inputs, not observed traffic. Calculate conservatively without assuming free allocations or promotional credits:

| Incremental component | Initial | Larger | Basis |
| --- | ---: | ---: | --- |
| S3 photo storage | $0.46 | $2.30 | 20 / 100 GB at an illustrative $0.023 per GB-month; excludes requests and backup versions. |
| DynamoDB table storage | $0.25 | $2.50 | 1 / 10 GB at $0.25 per GB-month; excludes free storage and indexes. |
| DynamoDB point-in-time recovery | $0.20 | $2.00 | 1 / 10 GB at $0.20 per GB-month; restoration is extra. |
| CloudFront photo transfer | $4.25 | $21.25 | 50 / 250 GB at an illustrative $0.085/GB; excludes allowances, geographic variation and requests. |
| Lambda API requests and compute | ~$0.62 | ~$3.08 | 1M / 5M requests at $0.20/M plus 25,000 / 125,000 GB-seconds at $0.0000166667; excludes separate processing invocations and free allowance. |
| SES notifications | ~$0.16 | ~$0.16 | 1,000 emails at $0.16/1,000, excluding data transfer; current Essentials pricing. |

Adding these illustrative items to the previous partial subtotal yields **about $27 / $128 per month**, still excluding CloudFront/S3 requests, image processing, Cognito if applicable, API transfer, monitoring, storage backups/versions, domain/DNS, staging and other external services. These numbers are **not a complete estimate or price ceiling**. Even the initial scenario could exceed $50 once omissions or usage grow; the larger scenario already exceeds it. Reprice with actual AWS account, billing plan and region, current rates, traffic analytics and AWS Pricing Calculator before provisioning. Confirm CloudFront's pricing-plan/free-tier eligibility and avoid double-counting shared allowances. Reference: [S3 pricing](https://aws.amazon.com/s3/pricing/), [DynamoDB backup pricing](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamodbDisasterRecoveryStrategy.html), [Lambda pricing](https://aws.amazon.com/lambda/pricing/), [SES pricing](https://aws.amazon.com/ses/pricing/), and [CloudFront plans](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html).

Pricing references: [Amplify](https://aws.amazon.com/amplify/pricing/), [API Gateway](https://aws.amazon.com/api-gateway/pricing/), [DynamoDB](https://aws.amazon.com/dynamodb/pricing/), [Lambda](https://aws.amazon.com/lambda/pricing/), [Cognito](https://aws.amazon.com/cognito/pricing/), [S3](https://aws.amazon.com/s3/pricing/), and [SES](https://aws.amazon.com/ses/pricing/).

## Delivery phases and ownership

0. **Shared design and AWS architecture — coordination chat.** Confirm open product decisions, privacy and moderation practices, location identity, API contracts, threat/cost assumptions, and AWS service choices. Define launch scope and acceptance criteria before implementation.
1. **Website migration — web chat with coordination.** Inventory current hosting, build, refresh workflows, redirects, DNS and integrations; design and stage AWS hosting and deployments; validate existing URLs, catalog feeds, HTTPS, performance, refresh and iOS compatibility; prepare cutover, monitoring and rollback. Coordinate the actual cutover only after review.
2. **Accounts and private synchronization — shared service, then both platform chats.** Apple sign-in, account settings, private stats, explicit migration, deletion, and offline/retry handling. Validate imports against a copy of existing data. Web owns browser flows and saved-place import; iOS owns native sign-in, journal migration, and offline behavior.
3. **Check-ins and recognition — shared service plus both platforms.** Qualification rules, abuse controls, private badges, anonymous and named public titles. Web and iOS each implement check-in, progress, and privacy controls against the same results. Test ties, aliases, disqualifications, profile privacy, and historical imports.
4. **Photos, reviews and notifications — shared service plus both platforms.** Moderation and reporting foundations first; then uploads, reviews, attribution, role-based web and iOS dashboards, and shared featured-image rotation. Test removal, privacy, permissions, fallback, caching, inaccessible service behavior, push settings and on-device reminders.
5. **Release and observation — coordination chat.** Test complete journeys on both platforms with separate test accounts and real devices, verify privacy and moderation flows, check Apple review and disclosure requirements, then coordinate web deployment and an iOS release. Track failures, moderation workload, storage costs, and rollback readiness.

Phases describe implementation dependencies. Launch all planned features together across web and iOS; stage and test them before release. Coordinate the website cutover and iOS availability, with an explicit release gate for both platforms. Apple review and App Store propagation can affect exact timing, so prepare a coordinated release procedure and contingency rather than assuming simultaneous availability.

## Review decisions

1. Define handling for missing or invalid timestamps and test historical stored-time ordering, late imports and the agreed earliest-import tie-breaker for Outpost Scout.
2. Define content visibility during the 30-day recovery period, recovery and deletion timing, and how accounts pending deletion affect titles and Scout awards; on permanent deletion, pass titles to the next eligible person. Verify the proposed retention period against applicable requirements.
3. Define moderation response coverage, Admin site-editing workflows and which stats Moderators can view, consistent with the confirmed role permissions and selectable push/email channels.
4. Plan the coordinated release of all features across both platforms.
5. Finalize AWS service choices and expected costs, configure the requested $50 monthly alert during implementation, and agree on migration and DNS cutover timing.

## Definition of done

A person can sign in with Apple on both platforms, consent to sync, see matching private stats, control profile privacy, earn and understand the same awards, contribute and manage permitted media and reviews, and see the same eligible featured-photo rotation. Admins can safely manage site overrides and roles; Moderators can view stats and review and act on reports without other editing access. Optional notifications and location reminders work within their documented limitations. Existing data survives migration, account deletion works as described, catalog browsing remains available during service failures, and the agreed launch phases pass platform, privacy, and cross-platform verification.
