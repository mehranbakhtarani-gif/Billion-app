# Billion.co — Post-migration authorization and Worker parity checks (2026-12-07)

## Supabase migration follow-up

Project: `pnzxxdaxvjfacztussxl`.

Read-only catalog verification after the primary migration confirmed:
- `holoo_apex_ledger_journals`, `holoo_apex_ledger_lines`, and `holoo_apex_audit_log` retain service_role SELECT and INSERT privileges.
- These tables do not grant SELECT to anon or authenticated.
- UPDATE, DELETE and TRUNCATE are revoked for PUBLIC, anon, authenticated and service_role.
- Immutability triggers are present and enabled; the 14 target service-only SECURITY DEFINER functions have the normalized `search_path=pg_catalog, public, pg_temp`.

## Non-destructive authorization checks

Executed a PL/pgSQL negative-test block against the live database using synthetic, non-existent company/user/device identifiers and no valid JWT identity. The block asserted:
1. `billion_can_write_record` returns false when `auth.uid()` is absent.
2. `billion_can_write_record` returns false for a non-member identity and a non-existent company, including an attempted `rbacOperators` update.
3. The five-argument SECURITY DEFINER `billion_apply_record_batch` rejects a request without an authenticated identity before reaching device or record writes.

The block completed without raising a test-failure exception. A post-test count query confirmed the Billion application tables remained empty: 0 membership rows, 0 device rows, 0 records, and 0 operation-log rows.

### Test boundary

These checks establish unauthenticated/non-member denial only. They do not establish positive authorization for owner/admin/accountant/warehouse/sales/treasurer roles, because the live Billion membership, device, record and operation-log tables currently contain no test fixtures. No synthetic rows were inserted. Required positive and negative role-matrix tests must use an isolated database or an explicitly approved test tenant.

## Authenticated SECURITY DEFINER warning

Supabase Security Advisor continues to report one warning for the five-argument `public.billion_apply_record_batch(uuid,jsonb,text,uuid,timestamptz)` function because authenticated can execute it. Live source inspection confirms the function checks authenticated identity, active company membership, active user-owned device, sequence progression, duplicate record identities, record/action allowlists, optimistic revision, and record-level RBAC. The two-argument overload is SECURITY INVOKER and requires exactly one active enrolled device. The warning remains open pending positive/negative role-matrix testing; no grant was revoked and no function was changed in this follow-up.

## Cloudflare production Worker parity recheck

Read-only Cloudflare API retrieval confirmed:
- Worker: `holoo-apex-api`
- Latest production deployment: `02c1f2f6-4b7c-4f97-a642-a16b10e8b041`
- Production version: `fb4035b1-ca70-4dfb-bd26-d47144eef0ad`
- Traffic allocation: 100%
- Deployment timestamp: `2026-12-05T23:07:44.900241Z`

The deployed script contains `const authAttempts = new Map()`, the isolate-local `checkAuthRateLimit`, and `checkPersistentAuthRateLimit` returns `checkAuthRateLimit(key)` after the Supabase RPC path fails. This is fail-open fallback behavior.

The current main source `worker/index.js` (GitHub blob SHA `6695c01adf77b595104dc1d3b59111b3e2c1163e`) has no local counter fallback: it returns `null` on unavailable persistent limiter and the login route is designed to fail closed. Production and main remain materially divergent.

No Cloudflare upload, Worker version creation, deployment, traffic change, route, secret, or setting was performed. A Preview/non-production validation and explicit production rollout authorization are still required.

## Repository automation

The documentation commit triggered:
- CI run `47816087881`: success. Dependency audit, TypeScript, ESLint, full regression suite, production build and delivery checksum verification all passed.
- GitHub Pages run `47816087650`: build and deploy both succeeded.

GitHub Pages success is not a production release approval.

## Current release posture

Overall execution estimate remains **59% complete / 41% remaining**. No progress increase is claimed because positive live RBAC testing, clean-room migration replay, Worker Preview parity, physical-device/browser QA, statutory sign-off, and commercial/legal gates remain open.

Production remains **NOT APPROVED / NOT PRODUCTION READY**.


## Worker configuration and Preview-readiness inventory

A read-only settings review of the production Worker confirmed the following configuration metadata (secret values were not requested or exposed):
- Compatibility date: `2026-11-27`; compatibility flag: `nodejs_compat`; usage model: `standard`.
- Production bindings: `SUPABASE_URL` (plain text) and `SUPABASE_SERVICE_ROLE_KEY` (secret binding). The secret-name inventory contains only `SUPABASE_SERVICE_ROLE_KEY`.
- Cron schedule: `0 */6 * * *`, matching the checked-in `worker/wrangler.toml` schedule.
- The checked-in Worker source references optional `NETARZ_FX_API_KEY`, `ALLOWED_ORIGINS`, `SESSION_SIGNING_SECRET`, `SUPABASE_TABLE_NAME`, and `SUPABASE_AUDIT_TABLE_NAME`. The session signer has a documented derivation fallback from the Supabase service key; table names have code defaults; additional origins are optional. Selecting the NetArz FX provider without `NETARZ_FX_API_KEY` intentionally returns a configuration error. The legacy shared enrollment secret is explicitly rejected as an enrollment credential.

This inventory is not proof of complete runtime compatibility: production currently runs a materially different source revision. In particular, the deployed build's isolate-local rate-limit fallback must be removed, then the candidate must pass the Worker integration suite against mocked Supabase success, denial, malformed RPC response, timeout, and outage cases. A non-production Preview also needs a separately provisioned test Supabase project/credentials and explicit confirmation of bindings before any version upload. No Preview version was uploaded or created, no production secret was read, and no Cloudflare resource was modified in this pass.

The Pages workflow for the preceding parity-document commit completed successfully: build and deploy jobs both concluded `success` (run `47817131151`).


## Expanded Worker rate-limit regression coverage

The Worker integration test now exercises four independent persistent rate-limit failure modes: HTTP 503, rejected network request, malformed JSON response, and a successful HTTP response with an invalid `allowed` field type. Each case asserts HTTP 503 with `AUTH_RATE_LIMIT_STORE_UNAVAILABLE`; the existing source assertion also prohibits isolate-local `authAttempts` counters.

Validation for the test commit `ccd2a0870f37263b8cf374f7476ca7d1142e4765`:
- CI run `47818740743`: success, including npm audit, TypeScript, ESLint, full sequential regression suite, production build, and delivery manifest/checksum verification.
- GitHub Pages run `47818740837`: build and deploy both succeeded.

## IP-wide Worker login rate-limit hardening

A source review identified that the prior persistent rate-limit key included client IP, workspace ID, and device label. Since workspace IDs and labels are request inputs, an attacker could rotate those values to obtain separate buckets from one client address. The Worker now keys login attempts only by the Cloudflare edge-provided `cf-connecting-ip`, with a conservative `unknown` fallback; it no longer trusts caller-controlled `x-forwarded-for`. The shared database RPC still enforces 10 attempts per 180-second window and fails closed on HTTP, network, malformed JSON, or invalid response failures.

Regression coverage asserts the IP-only key, the 10/180 policy, and the absence of `x-forwarded-for` use. Commits: Worker source `48fdad76d8b9087c758d7d0050e4808f3512ee27`; test `298a9bdc929bd32f386b940c61a386b46dc7c2e1`.

Validation for the test commit:
- CI run `47819456987`: success. npm audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification all passed.
- GitHub Pages run `47819457003`: build and deploy both succeeded.

This change is on `main`. No Cloudflare Worker upload, Preview creation, production version, traffic, route, secret, or setting was changed. The production Worker parity gap remains open pending separately authorized Preview validation and rollout.

## Scheduled retention for persistent authentication rate limits

The shared rate-limit table is keyed by Cloudflare edge IP. To prevent unbounded growth as client IPs rotate, the Worker scheduled handler now deletes rows whose `updated_at` is older than 48 hours. The database RPC allows windows up to 24 hours, so the 48-hour retention exceeds the maximum supported active window. Cleanup uses the existing server-side service-role binding, a bounded 8-second request, and the existing six-hour Cron Trigger; snapshot maintenance and rate-limit cleanup are isolated with `Promise.allSettled` so one failure does not suppress the other job.

Regression coverage invokes the scheduled handler and verifies that it issues a DELETE filtered by the 48-hour cutoff. CI run `47820436478` passed (dependency audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification). GitHub Pages run `47820436568` passed both build and deploy. Source commits: Worker `f76e6c1b588017ea05c6e72bc17964aa520cb2a7`; test `bb8c3973f4e223d9eaed68b0802940638be7a358`; assertion correction `b305202187938c4d69b70d4742e1faad594883cc`.

This change is on `main` only. It has not been activated in Cloudflare Production because the Worker has not been uploaded or deployed. No production database rows were deleted by this code change.

## Cloudflare Worker Preview deployment — 2026-12-07

User approved a Preview-only deployment of the current Worker source from GitHub `main`. Cloudflare Preview `main-readonly-validation` was created for Worker `holoo-apex-api` (Preview ID `43d586e6bddd42daa9448bd4c210d7ba`) with `ignore_base_config=true`, so the parent Worker's production bindings were not inherited. Preview deployment #1 is `dae283f1-3b21-4b15-a4ad-c9cb348b6286`, uploaded from `worker/index.js` at source blob `ad2d859d28aa6d1d05a4d4bcbf26ebf4eb414ffc`, associated with main commit `0685145fa0bada013620ef99c05bddecfa62f79d`.

Preview URL: https://main-readonly-validation-holoo-apex-api.mehranbakhtarani.workers.dev
Immutable deployment URL: https://dae283f1-holoo-apex-api.mehranbakhtarani.workers.dev

Isolation controls: no `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, other secret, service binding, Cron Trigger, or production route was included in the Preview deployment. The Preview therefore cannot connect to the production Supabase project through those bindings. The Preview is public by default on its workers.dev URL; query strings are redacted in Preview observability logs. `previews_enabled` was enabled on the existing workers.dev subdomain solely to make Preview URLs routable; the production subdomain `enabled` setting remained true and was not changed.

Smoke test: Cloudflare Browser Rendering fetched `GET /api/health` from the immutable deployment URL and returned HTTP 200 with JSON `status: ok` and service `holoo-apex-cloudflare-worker`. No login, write, Supabase, or accounting endpoint was invoked. The production deployment list was re-read afterward: latest production deployment remains `02c1f2f6-4b7c-4f97-a642-a16b10e8b041`, with version `fb4035b1-ca70-4dfb-bd26-d47144eef0ad` at 100% traffic. No Production Worker version or traffic changed.

This completes Preview deployment and a read-only health smoke test only. It does not certify end-to-end authentication, database connectivity, Cron cleanup, or production readiness. Preview URLs are publicly reachable; do not send credentials or real business data to them.

Additional Preview isolation check: read-only `GET /api/supabase/status` returned HTTP 200 with `configured:false`, `connected:false`, `tableReady:false`, and `errorCode: NOT_CONFIGURED`. This confirms the Preview has no Supabase backend binding and did not connect to Production. No authentication or write route was called.

## Production rate-limit table authorization and cleanup preflight (read-only)

Verified directly against Supabase project `pnzxxdaxvjfacztussxl` after implementing the Worker-side 48-hour cleanup:

- `holoo_apex_auth_rate_limits` has RLS enabled.
- `anon` and `authenticated` have no direct SELECT/INSERT grants; the table's explicit client policy denies all commands with `USING(false)` and `WITH CHECK(false)`.
- `service_role` retains SELECT/INSERT/UPDATE/DELETE privileges required by the limiter and cleanup.
- An index exists on `updated_at` (`idx_holoo_apex_auth_rate_limits_updated`) to support age-based pruning.
- Read-only count: 3 rows total, 2 rows older than 48 hours at inspection time. No rows were deleted or changed.

The Worker cleanup is not active in Production until the separately approved Worker rollout. These two stale rows remain untouched pending that rollout; do not claim cleanup has run in Production.

## Fresh Supabase Advisor snapshot (2026-12-07 12:42 UTC)

- Security Advisor still reports one WARN: authenticated can execute the five-argument `public.billion_apply_record_batch(uuid,jsonb,text,uuid,timestamptz)` SECURITY DEFINER function. The function remains intentionally unchanged pending a reviewed replacement/permission design and integration tests; do not suppress the warning or revoke its grant without validating the sync path.
- Performance Advisor reports 15 unused-index INFO findings. No indexes were removed because the production workload and query plans have not been measured sufficiently. This includes `idx_holoo_apex_auth_rate_limits_updated`, which is intended for the new cleanup path but remains unused until the Worker cleanup is deployed to Production.


## Current Worker rollout and legacy workspace-auth parity — 2026-12-07 13:31 UTC

The earlier sections above are historical checkpoints. Current status supersedes their statements that no Production Worker version had been uploaded:

- Legacy `POST /api/supabase/auth/setup` and `POST /api/supabase/auth/login` are now implemented in `worker/index.js`. They preserve the Express scrypt storage format and `sbw1` HMAC session contract, including compatibility with the server's service-role-derived fallback key and optional explicit `SUPABASE_SESSION_SECRET`. Both routes require `X-Requested-With: HolooApex`, use the persistent edge-IP limiter, and fail closed when that limiter is unavailable.
- Worker actor resolution accepts both legacy `sbw1` workspace sessions and trusted-device `sbd2` sessions. This restores the legacy UI's password onboarding and makes its existing snapshot/pull/sync/backup routes reachable from the static PWA. No hash weakening or session-token substitution was introduced.
- Tests cover setup, duplicate workspace rejection, scrypt hash storage, bad password rejection, successful login, cookie-backed session resolution, rate-limit outage, and explicit-secret compatibility. CI run `47831176760` passed all steps; Pages run `47831176745` passed build/deploy.
- Current Production canary: Worker version 35 `e9765b6d-cd24-461b-94c9-b70804935840` receives 1%; previous version 30 `fb4035b1-ca70-4dfb-bd26-d47144eef0ad` retains 99%. Deployment ID `35eef6bc-71f2-4cad-97ca-f827de5c07fa`. Version 35 inherits the existing service-role secret binding from version 34; no secret values were read or exposed. Rollback target v30 remains available.
- The six-hour Cron Trigger `0 */6 * * *` remains configured. A read-only count after the canary still shows 3 rate-limit rows, 2 older than 48 hours; no rows were deleted. Therefore cleanup code is in the canary but successful scheduled execution has not yet been evidenced.
- External Workers.dev smoke tests could not be run from this execution environment; Cloudflare Browser Rendering remains under its recorded cooldown. Do not ramp beyond 1% until authenticated endpoint smoke tests and user/browser acceptance pass. Production is not certified ready.
- Latest documentation CI run `47831459049` passed dependency audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification. GitHub Pages run `47831459194` passed build and deploy.


### Canary telemetry checkpoint — 2026-12-07 13:43 UTC

- Cloudflare deployment API still reports v35 at 1% and v30 at 99% under deployment `35eef6bc-71f2-4cad-97ca-f827de5c07fa`; no rollout percentage was changed.
- Cloudflare Observability returned 0 detected Worker issues for `holoo-apex-api`. In the preceding 24-hour telemetry query, 63 requests were attributed to the older isolated Preview version `dae283f1-3b21-4b15-a4ad-c9cb348b6286` (Preview ID `43d586e6bddd42daa9448bd4c210d7ba`); the recent error-filtered query returned zero error events.
- This telemetry is **Preview-only evidence**. It does not show production v35 requests or establish that the 1% canary has been exercised. The production version therefore remains unverified by external smoke test; keep v30 at 99% and do not increase v35 until the actual production endpoint can be checked.
- The current execution environment cannot resolve external Workers.dev hosts (DNS failure), and Cloudflare Browser Rendering remains under its recorded cooldown. This is an environment limitation, not evidence that the Worker or Cloudflare API is disconnected.
- CI run `47831927830` and Pages run `47831927930` both completed successfully after the release-readiness documentation changes. The automated delivery-manifest refresh moved `main` to `1ba75b462018f91af354bcee90432c9a00962ece`.


### Legacy snapshot/pull/backup regression coverage — 2026-12-07

- Extended the legacy workspace-auth integration tests to verify that an authenticated `sbw1` cookie can reach `GET /api/supabase/pull` and `GET /api/supabase/backups` and receive the expected empty-workspace responses without inserting accounting records.
- Added a negative test confirming `POST /api/supabase/sync` rejects a request without the CSRF header, and a positive-authentication/payload-validation test confirming the same session passes authentication and reaches the empty-payload 400 validation response.
- Commit: `be4566a06674f7b23ec8e3ae3e435ebd1cbc7a50`. CI run `47833831858` passed dependency audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification. Pages run `47833831777` passed build and deploy.
- These are mocked integration tests, not a live production restore drill. The canary remains v35 1% / v30 99%; no production business data was read or written by these new tests.


### Legacy snapshot synchronization round-trip regression — 2026-12-07

- Extended the mocked Supabase Worker integration harness to support exact-owner and backup-prefix reads for the legacy workspace table.
- Added a complete legacy session round trip: create a `sbw1` session, submit a CSRF-protected initial full-snapshot sync, verify server revision 1, pull the stored snapshot, validate the original accounting collections and workspace marker, verify the persisted idempotency operation ID, and list the retained cloud backup.
- No production Supabase rows were inserted or modified; all sync and backup writes in this test are intercepted by the test mock.
- Commits: round-trip test `d360d9e161733dc8ccc8242a6a12b88e585f3d42`; wildcard mock correction `a7ba5c4f4c32545110d4849107d1c6aba4235859`; sync metadata assertion correction `352334f3be286f6e2eb98b2e7e0a49e08f195f1a`.
- CI run `47834706235` passed dependency audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification. Pages run `47834706263` passed build and deploy.
- This closes the mocked legacy setup/login/pull/sync/backup contract gap in code tests; it does not replace a live isolated workspace test or a production restore drill. The Worker canary remains v35 1% / v30 99% pending external smoke tests.


### Cloudflare Node.js crypto runtime compatibility review — 2026-12-07

- Reviewed the current Cloudflare Workers Node.js crypto documentation (last updated 2026-10-17). Cloudflare states that all `node:crypto` APIs are fully supported in Workers, subject to a short documented exception list that does not include `scrypt` or `scryptSync`. The current Worker has `compatibility_date = "2026-11-27"` and `compatibility_flags = ["nodejs_compat"]`, so the import is compatible with the documented runtime contract.
- The legacy Express implementation calls `crypto.scryptSync(passcode, salt, 32)` without explicit cost options. The Worker uses the same derivation API and parameters, preserving stored password hashes; do not replace it with PBKDF2 or another KDF because that would break existing password compatibility.
- Runtime API support is now documented as confirmed; **live execution and latency are still unverified**. Cloudflare's current limits page states Free Workers have 10 ms CPU per HTTP request, while Paid Workers default to 30 seconds (configurable up to 5 minutes). The account's effective Workers billing tier and the actual CPU time of the scrypt operation have not been independently established. The account API's `usage_model=standard` value is not being treated as proof of a paid tier.
- Therefore keep the canary at v35 1% / v30 99%. Before increasing traffic, run a controlled Preview/isolated-workspace login test and inspect invocation CPU time and errors. If the account is on the Free limit and scrypt exceeds 10 ms, resolve the plan/limit constraint through an explicit billing decision or a separately reviewed compatible implementation; do not weaken the KDF or alter the persisted hash format.
- References reviewed: Cloudflare Workers `node:crypto` docs (updated 2026-10-17), and Workers Limits docs (updated 2026-11-25). This review used documentation and source configuration only; no Worker settings, secrets, or production data were changed.
