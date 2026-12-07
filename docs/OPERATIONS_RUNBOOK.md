# Billion.co — Operations and Incident Runbook

**Status:** Internal operational draft; not a production support commitment.  
**Last reviewed:** 2026-12-07  
**Release status:** NOT PRODUCTION READY

This runbook records verified operating facts and safe response steps. Unknown ownership, service objectives, and external commitments are explicitly left open rather than invented.

## 1. Current deployment state

- PWA source of truth: GitHub repository `mehranbakhtarani-gif/Billion-app`, branch `main`.
- PWA delivery: GitHub Pages; CI verifies dependency audit, TypeScript, ESLint, regression suite, production build, and delivery manifest/checksums.
- API: Cloudflare Worker `holoo-apex-api`.
- Current Worker gradual deployment: version 35 (`e9765b6d-cd24-461b-94c9-b70804935840`) at 1%; version 30 (`fb4035b1-ca70-4dfb-bd26-d47144eef0ad`) at 99%. Deployment `35eef6bc-71f2-4cad-97ca-f827de5c07fa`.
- Version 30 is the known rollback target. Do not increase version 35's percentage until authenticated live smoke tests, log review, and device/browser acceptance have passed.
- Supabase is the production database. Do not run ad-hoc destructive SQL, delete business records, or alter privileges during incident response.
- The six-hour Worker Cron Trigger is configured as `0 */6 * * *`. The Worker source includes 48-hour auth-rate-limit row cleanup. As of the last read-only check, 2 rows older than 48 hours remained; scheduled cleanup execution is not yet evidenced.

## 2. Health and release verification

For each candidate Worker release:

1. Confirm the GitHub commit is on `main`.
2. Require successful CI: dependency audit, TypeScript, ESLint, full tests, production build, delivery manifest/checksum verification.
3. Require successful Pages build and deploy.
4. Review the Worker version metadata and bindings by name only. Never read or copy secret values into logs, issues, or documents.
5. Confirm the active gradual deployment percentages and retain the prior known-good version for rollback.
6. Run authenticated endpoint smoke tests against the exact candidate version using a controlled test workspace. Never use a real user's production accounting data for synthetic setup, sync, restore, or destructive tests.
7. Review Worker Observability for exceptions, 5xx responses, and unexpected request patterns. Separate Preview telemetry from Production telemetry; Preview events do not prove Production health.
8. Test login, session continuity, pull, backup listing, sync, device authentication, and restore on supported physical devices before increasing traffic.

Current known limitation: the execution environment could not resolve external Workers.dev hosts, and Cloudflare Browser Rendering was under a temporary cooldown. The latest Observability checkpoint showed no detected Worker issues and Preview-only requests, not a confirmed Production v35 smoke test.

## 3. Rollback procedure

Use rollback only after confirming the failure is attributable to the new Worker version and that the previous version remains available.

1. Capture the current deployment ID, version IDs, percentages, time, and observed error codes.
2. Stop further rollout. Do not upload another version as an improvised rollback.
3. Through Cloudflare Workers gradual deployment controls, create a deployment assigning 100% to the verified rollback version 30 and 0% to version 35. Verify the resulting deployment response and re-read the deployment list.
4. Re-run read-only health checks and the affected authentication/sync path.
5. Preserve logs and add an evidence comment to GitHub Issue #52.
6. Do not roll back Supabase migrations automatically. Database migrations may have independent data/privilege effects and require a separately reviewed database recovery plan.

Rollback must not delete or rewrite Supabase accounting records.

## 4. Authentication and security incidents

### Persistent rate limiter unavailable

- Expected behavior: login/setup requests fail closed with HTTP 503 and `AUTH_RATE_LIMIT_STORE_UNAVAILABLE`.
- Do not disable the limiter or add isolate-local fallback counters.
- Check Supabase connectivity, the rate-limit RPC, Worker binding names, and Worker logs.
- Retry only after the authoritative limiter is healthy.

### Legacy workspace password login/setup failure

- The Worker preserves the existing scrypt password-record format and `sbw1` HMAC session format.
- The Worker uses explicit `SUPABASE_SESSION_SECRET` when configured; otherwise it derives the same signing key from `SUPABASE_SERVICE_ROLE_KEY` as the Express server.
- Do not rotate the service-role key or session secret as a first response. Such rotation can invalidate existing sessions and requires a planned credential-rotation procedure.
- Check CSRF header handling, rate-limit RPC health, the auth row under the reserved workspace auth owner key, and the secret binding's presence (name only).

### Suspected credential exposure

1. Restrict access to affected accounts and systems.
2. Preserve relevant audit and deployment evidence.
3. Rotate only the affected credential using the approved provider workflow; never paste secret values into GitHub issues or source code.
4. Assess session invalidation, database permissions, and downstream integrations.
5. Notify affected users and authorities only under an approved incident/legal process. The accountable incident owner and notification deadlines are not yet assigned.

## 5. Backup and restore safeguards

- New local encrypted backup exports use PBKDF2-HMAC-SHA-256 with 600,000 iterations and AES-256-GCM. Legacy v2 backups remain readable for compatibility.
- Local integrity fingerprints are corruption checks, not cryptographic authenticity proofs.
- Cloud snapshots use database-side snapshot functions and integrity metadata; restore must require a successful integrity verification result.
- Never restore an unverified backup over the only current copy.
- Before a restore: preserve a separate current backup, identify the workspace and target snapshot, verify integrity, confirm the restore target, and record operator/time.
- After a restore: verify voucher balancing, ledger totals, fiscal year, record counts, revision, and audit trail.
- A production restore drill with isolated test data has not yet been completed.
- **RPO and RTO are not established.** Do not promise backup frequency, recovery time, or zero data loss until a timed restore drill validates them.

## 6. Database safeguards

- Production Supabase has 42/42 public tables with RLS enabled.
- The approved ledger immutability and TRUNCATE guard migration is applied and verified.
- A live Security Advisor warning remains for authenticated execution of the five-argument SECURITY DEFINER batch function. Do not suppress the warning, revoke its grant, or alter its function body without a reviewed replacement and end-to-end authorization tests.
- Migration history and tracked SQL files are not fully reconciled. Do not attempt clean-room replay or reconstruct missing migrations from guessed schemas.
- Do not remove unused indexes without query-plan and workload evidence.

## 7. Incident record template

For every material incident, record:

- Incident ID, date/time (UTC), reporter, and accountable incident owner.
- Affected service, version, workspace scope, and user impact.
- First observed symptom and exact HTTP/error codes.
- Deployment and database migration IDs.
- Read-only evidence collected and actions taken.
- Whether any data was read, written, restored, or deleted.
- Rollback decision, operator, and verified outcome.
- User communication and legal/privacy review status.
- Root cause, corrective action, owner, and due date.

Do not include passwords, API keys, session tokens, customer accounting payloads, or unnecessary personal data.

## 8. Operational ownership still required before launch

The business owner must assign and approve:

- Primary and backup incident responders.
- Support contact and escalation channel.
- Support hours, response targets, and any SLA.
- RPO/RTO after restore-drill evidence.
- Data retention/deletion and privacy-request ownership.
- Security incident notification decision-maker and jurisdiction-specific deadlines.
- Cloudflare account MFA enrollment and enforcement.
- Final Production release approver.

Until these are assigned and tested, Billion.co remains **NOT PRODUCTION READY**.

## Automated release-safety regression — 2026-12-07

- Added `tests/release-safety-gates.test.ts` to the required `npm test` suite.
- The regression asserts that GitHub Pages deployment remains gated by the explicit owner-controlled repository variable `BILLION_PIN_ROLLOUT_APPROVED == 'true'`, and that deployment depends on a successful build.
- It also asserts that the version-specific Worker Preview health workflow remains manually invocable and GET-only, transmits no credentials, and that the isolated validation Worker smoke workflow remains manual and does not target the Production Worker.
- CI run `47909658511` passed on source checkpoint `da3898959e8f016f07b2267bf22f23757fc527fd`: dependency audit, TypeScript, ESLint, full test suite (including the new release-gate contract), production build and delivery manifest/checksum verification.
- Pages build and artifact upload passed on run `47909657917`; the deploy job was skipped by the existing owner-approval gate. This is expected and is not a production deployment.
- Browser/responsive QA run `47909657877` was still running at the time of this note. Its outcome must be checked separately.


## Production operations acceptance plan — 2026-12-07

- Added `docs/PRODUCTION_OPERATIONS_ACCEPTANCE_PLAN_2026-12-07.md` with release evidence gates, staging-only restore drill protocol, financial invariant checks, monitoring/alerting validation, incident tabletop exercises, operational ownership and final acceptance register.
- The plan explicitly keeps Production isolated from load, fault-injection, synthetic setup/sync/restore and destructive tests. It also prohibits using the non-isolated Worker Preview for authentication or mutation testing.
- RPO/RTO remain unset until a timed staging restore drill is completed and objectives are approved. Monitoring thresholds, alert destinations and on-call owners remain open rather than invented.
- This is an execution plan, not evidence that a restore drill, alert test, incident exercise or Production acceptance has been performed.


## Latest documentation checkpoint verification — 2026-12-07

- Exact main checkpoint: `7145c05bbc946bb00c552eee884e47a02500340d`.
- CI run `47910644543` passed: dependency security audit, TypeScript, ESLint, full test suite, production build, direct-push delivery manifest refresh and SHA-256 verification.
- Pages run `47910644499` passed the PWA build and artifact upload. Its deploy job was **skipped** by the existing owner-approval gate; no Pages production deployment is claimed.
- This was a documentation-only checkpoint. It does not constitute a staging restore drill, Production health check, alert-delivery test, physical-device acceptance or release approval.
