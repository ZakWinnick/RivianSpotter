# RivSpotter v2 Architecture

**Draft for review · December 14, 2026**

This builds on the [cross-platform community plan](superpowers/plans/2026-11-15-cross-platform-community-plan.md). That plan's website migration step is already done: the site runs on AWS Amplify behind Cloudflare. What's left is the community backend and the web and iOS features that use it.

## Principles

- **Browsing never depends on the backend.** The catalog stays a static JSON feed. If the API is down, both apps still show every location, and the private iCloud journal keeps working.
- **Accounts are optional.** People who never sign in keep today's private, iCloud-only app.
- **Private by default.** Visits, notes, trips and Base Camp are private. Awards are public, under an anonymous Spotter alias unless the person chooses a display name.
- **Small and cheap.** Serverless and pay-per-use, so a quiet month costs a few dollars.

## Services

| Need | Choice | Why |
| --- | --- | --- |
| Sign-in | Sign in with Apple, verified in Lambda | Apple's identity token is checked against Apple's public keys, and the API issues its own session. Cognito adds a hosted sign-in flow that native apps don't need. |
| API | API Gateway HTTP API + Lambda (Node 22) | One small router function plus a photo processor. |
| Data | DynamoDB, one table, on-demand | Simple access patterns and nothing to manage. |
| Photos | Private S3 bucket, CloudFront at `media.rivspotter.com` | Upload with a short-lived URL. A processor strips location data, makes three sizes, and only processed copies are ever public. |
| Photo screening | Rekognition content moderation | Flagged uploads wait for a moderator instead of going live. |
| Push | APNs directly from Lambda | One Apple key; no SNS setup per device. |
| Email | SES from `notify@rivspotter.com` | Moderator alerts for people who choose email. |
| Secrets | SSM Parameter Store (SecureString) | Free, unlike Secrets Manager. |
| Infrastructure | AWS SAM template in `backend/`, deployed by GitHub Actions | Reviewable in pull requests. GitHub signs in to AWS with OIDC, so no AWS keys live in the repo or its secrets. |
| Spend | AWS Budget alert at $50 per month | Emails at 80% and 100% of the forecast. An alert doesn't stop spending. |

Region: us-west-2, next to the Amplify site.

## Sign-in and Sessions

1. **iOS** uses the native Apple button. **The web** uses Sign in with Apple JS with a Services ID.
2. The app sends Apple's identity token and authorization code to `POST /v1/session`.
3. The API checks the token's signature, issuer, audience and expiry. It then exchanges the code for an Apple refresh token, which is needed to revoke access when an account is deleted, and stores it encrypted.
4. The API returns a 15-minute access token and a 60-day rotating refresh token. Refresh tokens are stored hashed. Reusing an old one signs out every session on the account.

Apple only shares a name and email on the very first sign-in. Neither is required, and neither is ever shown publicly.

## Data Model

One DynamoDB table with partition key `pk` and sort key `sk`, plus two indexes for leaderboards and moderation queues.

| Item | Key | Notes |
| --- | --- | --- |
| Account | `USER#id` / `PROFILE` | Alias such as "Spotter 4F7K", optional display name, public or private, roles, created time, deletion state |
| Apple link | `APPLE#sub` / `USER` | Finds the account at sign-in |
| Journal item | `USER#id` / `J#visit#uuid`, `J#saved#placeId`, `J#basecamp`, `J#trip#uuid` | The same keys as the iOS journal events, with `updatedAt` and tombstones, so sync and merge work the same way |
| Qualifying check-in | `USER#id` / `CHK#placeId#time` | Written by the server from journal visits |
| Place stats | `PLACE#id` / `STATS` | Scout, Ranger, check-in counts, featured photo |
| Photo | `PLACE#id` / `PHOTO#time#id` | Owner, state (pending, live, hidden, removed), sizes, consent record |
| Review | `PLACE#id` / `REVIEW#userId` | One per person per place: stars and/or text, state |
| Report | `REPORT#id` | Target, reason, reporter; indexed by open state for the queue |
| Block | `USER#id` / `BLOCK#userId` | Hides that person's photos and reviews from the blocker |
| Device | `USER#id` / `DEVICE#token` | APNs token, alert categories |
| Follow | `USER#id` / `FOLLOW#placeId` | Independent of Saved |

## Journal Sync and Migration

- Signed out, nothing changes: the journal lives on the device and syncs through private iCloud.
- On sign-in, the app asks before uploading anything. The import is idempotent: every visit keeps its UUID, so importing twice creates nothing new. The iCloud copy stays where it is and is never deleted.
- Once signed in, every journal change goes to the API too. Each item is merged by its `updatedAt`, with tombstones, the same rule the iCloud store uses. A device offline for a week catches up on reconnect.
- The web keeps its browser journal for signed-out visitors and offers the same one-time import at sign-in.
- Trips join the journal (`J#trip#…`), so they sync to every device for signed-in people. Signed-out iOS users get trips in iCloud too.

## Check-ins and Awards

A **qualifying check-in** is a journal visit to a listed location at least two hours after the account's previous qualifying check-in at that same location. The widget, the place page and Trips all go through the same rule. Check-ins are self-reported.

- **Trailmaster:** the account with the most qualifying check-ins.
- **Site Ranger:** the account with the most qualifying check-ins at one location. A tie doesn't change the holder.
- **Outpost Scout:** the earliest qualifying check-in at a location, including historic visits imported with their stored date.
- Earned badges keep their award date. When someone passes a holder, the old holder keeps the badge as "Former Site Ranger" with the dates held.

**Abuse limits:** at most 30 qualifying check-ins per account per day. A visit dated before the place was first listed doesn't qualify. Moderators can disqualify check-ins, and awards are recalculated.

## Photos and Reviews

- **Consent:** an unchecked box, which the person must check, explains public display, credit and RivSpotter's right to use the photo. The record is stored with the photo.
- **Upload:** JPEG, HEIC or PNG, up to 20 MB. Location metadata is removed from every public copy. Sizes: 400, 1200 and 2400 pixels.
- **Featured photo:** live photos rotate daily per location on both platforms, falling back to today's photo when none qualify.
- **RivSpotter Reviews:** 1 to 5 stars, a written review, or both. One review per person per location, which they can edit or delete.

### Apple's User-Content Requirements (Guideline 1.2)

Every photo and review gets:

- a Report button;
- a Block Author option;
- an automated filter: Rekognition for photos, a word list for text;
- a published contact address;
- action on reports within 24 hours.

## Moderation and Roles

- **Admin:** everything, including roles and catalog overrides.
- **Moderator:** the report queue, hiding or restoring photos and reviews, disqualifying check-ins, and read-only stats.
- One dashboard, built once for the web at `app.rivspotter.com/admin/` and mirrored in a native iOS screen. Alerts go by push, email or both, as each person chooses.
- **Catalog overrides** are stored as `data/overrides.json` in this repo. The dashboard opens a pull request for each change, so every edit has history and can be rolled back. The refresh applies overrides after collecting source data, so a refresh never overwrites an editorial change.

## Alerts

- **Followed locations:** opening, status, hours and charger changes, using the same events as the Updates page. Region and type digests come later.
- **Moderation:** new reports, for people with that role.
- **Arrival reminders:** stay on the device. They share the 20-region budget with the widget's arrival monitor, so there is one region list, not two.

## Account Deletion

- **Delete Account** appears in Settings on both platforms, as Apple requires.
- On request, the account and its content are hidden right away, Apple access is revoked, and every session is signed out. Signing in again within 30 days restores everything.
- After 30 days, the journal, photos, reviews, reports filed and devices are permanently deleted. Awards pass to the next eligible person. Backups expire within 35 days.

## Monthly Cost Estimate

Assumes 2,000 accounts, 20,000 check-ins and 1,000 photos per month.

| Service | Estimate |
| --- | --- |
| API Gateway and Lambda | $1 to $3 |
| DynamoDB on-demand | $1 to $3 |
| S3 and CloudFront | $1 to $3 |
| Rekognition (1,000 photos) | about $1 |
| SES, SSM, CloudWatch | under $2 |
| **Total** | **about $5 to $12** |

## Setup Only Zak Can Do

1. **Apple Developer:** turn on Sign in with Apple for `com.rivianspotter.app`. Create a Services ID for the web with `app.rivspotter.com` as the domain and return URL. Create one key with Sign in with Apple and Apple Push Notifications enabled. Add its Key ID and `.p8` file as GitHub secrets; the deploy job moves them into SSM.
2. **AWS:** keep the AWS connector signed in so I can create the GitHub deploy role and the budget alert.
3. **App Store Connect:** answer the privacy questions for account data and user photos before submission.

I can add the SES and `media.rivspotter.com` DNS records through Cloudflare.

## Build Order

1. Backend foundation: SAM template, deploy role, budget, sessions, journal sync API, tests.
2. iOS and web: sign-in, the You tab, journal import and sync, trips sync, account deletion.
3. Awards: qualifying rules, leaderboards, badges on both platforms.
4. Photos, reviews, reporting, blocking, the moderation dashboard, catalog overrides.
5. Alerts: follow, push, moderator email.
6. Release: TestFlight and a hidden web flag, then the iOS v2 submission. The web flag turns on when Apple approves.

## Decisions for Zak

1. **Trailmaster:** most qualifying check-ins in total, as drafted? Or most distinct locations, which can't be won by checking in at the same charger every two hours?
2. **Abuse limits:** is 30 qualifying check-ins a day the right cap?
3. **Reports:** should a photo or review be hidden automatically after three separate reports, before a moderator looks at it?
