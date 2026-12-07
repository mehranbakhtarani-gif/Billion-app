# Billion.co — Release readiness

**Decision: NOT PRODUCTION READY.**

- Remote engineering completion estimate: **92%**.
- Production readiness estimate: **65%**.
- These are engineering estimates, not test scores. The remaining gates require physical devices, owner decisions and external professional/official approvals.

## Repository and deployment boundary

- Repository: `mehranbakhtarani-gif/Billion-app`
- Working branch: `main`; all audit changes were committed directly to this branch.
- Production Cloudflare Worker: `holoo-apex-api`.
- Production rollout remains v35 **1%** / v30 **99%**. No `holoo-apex-api` Production secret, route, deployment, binding or traffic allocation was changed. A one-time secret was used only on the separate `billion-validation-worker`, then deleted; its workers.dev subdomain was disabled.
- Version-specific v35 Preview inherits the Production Supabase service-role binding. It is not an isolated staging environment; no setup/login/sync/restore mutations were run against it.
- No Production business-data mutation or destructive restore test was run.

## Latest automated evidence

| Check | Run | Result |
|---|---:|---|
| CI: TypeScript, ESLint, npm audit, tests, production build and delivery checksums | `47864454577` | PASS |
| GitHub Pages app deployment | `47864454371` | PASS |
| Supabase clean-room replay + synthetic isolation/RBAC SQL | `47860613100` | PASS |
| Cross-browser responsive QA + compressed entry budget | `47861057535` | PASS |
| Isolated Cloudflare Worker → Supabase validation | `47862909599` | PASS |

Browser QA passed on Chromium, Firefox and WebKit across mobile, tablet and desktop viewports and three isolated browser contexts. Initial JavaScript entry was 298.9 KiB gzip against a 320 KiB budget; PWA precache was approximately 10.5 MiB.

## Migration reproducibility

- Live Supabase history snapshot: 63 recorded migrations.
- Repository: 27 tracked SQL migrations; normalized comparison found 18 exact matches and 9 current files that are changed/consolidated/superseded; 45 live entries have no one-to-one exact source file in the current migration directory.
- Clean-room replay exposed a pre-history dependency: Production's `ensure_rls` DDL event trigger uses `public.rls_auto_enable()`, which the first recorded migration revokes but does not create.
- The dependency is captured in `supabase/migration-history/prehistory-bootstrap.sql` as version `20261123001512`.
- A local `supabase db reset` successfully applied and verified all 64 replay files (one bootstrap plus 63 archived live migrations). Private-schema isolation, synthetic restore, device bootstrap, RBAC role matrix, batch idempotency and replay-mismatch checks passed.
- Do not replay this reconstruction against Production or rewrite live migration history.

Details: [Migration lineage reconciliation](docs/MIGRATION_LINEAGE_RECONCILIATION_2026-12-07.md).

## Security, RBAC and MFA

- The current Worker RPC path uses service-role-only, pinned-search-path functions for batch apply, device permission checks, enrollment and first-admin bootstrap.
- The isolated validation path uses `billion_validation_executor`, a NOLOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS role that owns the validation RPC and has only private-schema privileges. Cloudflare received a temporary single-use token, not the Supabase service-role key; the secret was removed and the validation workers.dev subdomain disabled after the successful run.
- The validation Worker verified the scrypt reference and synthetic workspace/device, duplicate-operation, same-workspace restore, cross-workspace rejection, cleanup and one-time-token checks. This does not prove the full Production login/session-cookie flow.
- One Supabase Security Advisor warning remains: the legacy five-argument `billion_apply_record_batch` SECURITY DEFINER RPC grants EXECUTE to `authenticated`. It was not revoked because legacy-client compatibility has not been fully established.
- The live `auth.mfa_factors` table has zero factors. No application TOTP/challenge/aal2 enforcement was found. MFA is **not implemented or verified**.

Details: [Security/RBAC/MFA review](docs/SECURITY_RBAC_MFA_REVIEW_2026-12-07.md), [isolated validation Worker result](docs/ISOLATED_VALIDATION_WORKER_RESULT_2026-12-07.md).

## Tax, privacy and support

- 1405 daily minimum-wage basis: 5,541,850 IRR; daily insurance ceiling: 38,792,950 IRR; 30-day ceiling: 1,163,788,500 IRR; child allowance preset: 16,625,550 IRR per eligible child.
- 1404 daily insurance ceiling basis: 24,245,592 IRR; 30-day ceiling: 727,367,760 IRR.
- DSK/TTMS use actual period days and DSK exports capped insurable base. Child allowance requires explicit per-employee eligibility.
- Payroll voucher posting and official payroll exports fail closed until the company accountant confirms the annual statutory profile.
- Moadian JSON is marked `BILLION-MOADIAN-DRAFT-NOT-VALIDATED` and `submissionReady: false`; it is not certified for submission.
- Manual backup exports use PBKDF2-HMAC-SHA-256 (600,000 iterations) and AES-256-GCM. Passphrases remain in session memory. Legacy plaintext imports require explicit confirmation. New rolling and pre-update safety snapshots use AES-256-GCM with a non-extractable device-local key; legacy plaintext snapshots remain readable and migrate only after verified restore. Primary operational IndexedDB tables and the sync outbox are not independently encrypted at the application layer.
- No published privacy notice, terms, DPA, subprocessor register, retention/deletion policy, support contact or SLA has been supplied.

Details: [Legal/tax/commercial checklist](docs/LEGAL_DOCUMENTS_RELEASE_CHECKLIST_2026-12-07.md), [privacy data map](docs/PRIVACY_DATA_MAP_2026-12-07.md), [support runbook](docs/SUPPORT_RUNBOOK_2026-12-07.md).

## Physical three-device gate

The required topology remains two Android phones and one Windows laptop with unique approved device identities. No physical three-device acceptance has been performed. Playwright's three isolated browser contexts and the synthetic database test do not count as physical-device synchronization.

Required tests include same-LAN offline full mesh, internet interruption/reconnect, duplicate delivery, simultaneous edit conflicts, tombstones, backup/restore, device revocation and replacement recovery. Domestic routing, trusted LAN HTTPS, TURN and binary attachment storage remain unverified.

Details: [Three-device release readiness](docs/THREE_DEVICE_RELEASE_READINESS.md).

## Production approval criteria

Do not approve Production until:
1. MFA policy and legacy RPC compatibility are explicitly decided.
2. Qualified accountant signs off statutory values and payroll eligibility.
3. Moadian schema is validated through an authorized official sandbox/certified route.
4. Physical three-device and recovery acceptance passes.
5. Full Production login/session-cookie compatibility is verified in an isolated environment.
6. Privacy/legal documents, retention/deletion, support contact and SLA are finalized.
7. Performance, accessibility, monitoring and rollback evidence is recorded.
8. Business owner and release owner explicitly authorize rollout.

**Production approval remains withheld.**
