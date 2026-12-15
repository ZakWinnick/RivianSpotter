# RivSpotter Community API

The account and journal-sync service behind v2. Design: [docs/V2_ARCHITECTURE.md](../docs/V2_ARCHITECTURE.md).

- **Code:** `src/`, plain Node 22 with no dependencies. The AWS SDK comes with the Lambda runtime.
- **Infrastructure:** `template.yaml` (AWS SAM): one Lambda, an HTTP API, and the `rivspotter-community` DynamoDB table in us-east-1.
- **Deploys:** `.github/workflows/backend.yml` runs on pushes to `main` that touch the backend. GitHub signs in to AWS as `RivSpotter-GitHub-Backend`, and CloudFormation builds the stack as `RivSpotter-CFN-Backend`. No AWS keys are stored anywhere.
- **Secrets:** Parameter Store, under `/rivspotter/api/`. `session-secret` signs access tokens. `apple-private-key` is copied there from the `APPLE_SIGNIN_PRIVATE_KEY` GitHub secret on each deploy.
- **Tests:** `node --test tests/backend-*.test.cjs` runs everything against an in-memory table and a fake Apple.

## Endpoints

| Method and Path | What It Does |
| --- | --- |
| `GET /v1/health` | Liveness check |
| `POST /v1/session` | Sign in with Apple: `{ identityToken, authorizationCode?, nonce?, platform, redirectUri? }`. Web return URLs: beta.rivspotter.com and app.rivspotter.com |
| `POST /v1/session/refresh` | Trade a refresh token for new tokens (the refresh token rotates) |
| `DELETE /v1/session` | Sign out this device |
| `GET /v1/me`, `PATCH /v1/me` | Profile: alias, display name, public or private |
| `DELETE /v1/me` | Start account deletion: 30 days, then permanent |
| `GET /v1/journal?since=` | Journal items changed after a cursor |
| `POST /v1/journal` | `{ changes: [{ key, revision, updatedAt, deleted, payload }] }`; the newest change to each key wins. Returns `applied` and `kept` keys, plus `full` for new keys refused at the 20,000-item limit (413 `journal_full` when nothing else in the batch went through) |
