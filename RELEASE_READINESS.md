# Billion.co — Release readiness

**Decision: NOT PRODUCTION READY.** This is the current release summary as of 2026-12-07. Green CI, Pages deployment or browser smoke tests do not constitute Production approval.

## Repository and deployment boundary

- Repository: `mehranbakhtarani-gif/Billion-app`
- Working branch: `main`; audit changes are committed directly to this branch.
- Production Cloudflare Worker: `holoo-apex-api`.
- Production rollout remains v35 **1%** / v30 **99%**. No traffic allocation, Worker secret, route or Production binding was changed.
- Version-specific v35 Preview inherits the Production Supabase service-role binding. It is not an isolated staging environment; do not run setup/login/sync/restore mutations against it.
- No Production business-data mutation or destructive restore test was run.

## Current automated checkpoints

| Check | Latest known run | Status |
|---|---:|---|
| CI (TypeScript, lint, tests, build, dependency audit, manifest) | `47861816989` on `a79a93e9` | PASS |
| GitHub Pages build/deploy | `47861817029` on `a79a93e9` | PASS |
| Supabase clean-room replay + private-schema, restore and RBAC integration | `47860613100` on `02afe267` | PASS |
| Cross-browser/responsive QA + 320 KiB gzip entry budget | `47861057535` on `3dbce68f` | PASS |

The browser and database runs were executed on earlier source commits; subsequent commits through `bc817b41` were documentation-only. The latest CI and Pages checks passed on application-source commit `a79a93e9`.

## Six workstreams

1. **Accounting and statutory tax/payroll:** 1404/1405 insurance ceilings corrected; actual payroll period days are used; DSK exports capped insurable base; child allowance requires explicit per-employee eligibility. Payroll voucher posting and official payroll exports fail closed until an accountant confirms the annual parameters. Qualified accountant sign-off remains outstanding.
2. **Security and RBAC:** private synthetic schema remains isolated; local DB integration covers bootstrap, three device roles, permission denials, batch idempotency and replay mismatch. One legacy authenticated SECURITY DEFINER RPC warning remains intentionally visible. MFA factors are zero and no application MFA challenge/aal2 flow was found.
3. **Performance and reliability:** responsive browser smoke tests and a compressed initial-entry budget are in place. Large-ledger, sync-latency, memory and storage-quota benchmarks on target hardware remain outstanding.
4. **UI/UX and PWA:** RTL/PWA modules and cross-browser test coverage exist. Physical Android/iOS/Windows acceptance, accessibility and detailed usability review remain open.
5. **Privacy, legal and support:** internal data map, legal checklist and support runbook added. Manual exports use AES-256-GCM; local automatic browser snapshots remain unencrypted at the application layer. No published privacy notice, terms, DPA, retention/deletion policy, support contact or SLA has been supplied.
6. **Commercial release:** physical three-device sync/recovery, domestic network/TURN, attachment storage, certified Moadian schema, support staffing, legal review and final business-owner authorization remain open.

## Migration reproducibility

- Live Supabase history snapshot: 63 recorded migrations.
- Repository: 27 tracked SQL migrations; normalized comparison found 18 exact matches and 9 current files that are changed/consolidated/superseded; 45 live entries have no one-to-one exact source file in the current migration directory.
- Clean-room replay exposed two pre-history dependencies: Production's `ensure_rls` DDL event trigger uses `public.rls_auto_enable()`, and the forward-only ledger guard migration requires `public.holoo_apex_audit_log`, whose creation exists in legacy `supabase/schema.sql` but not in the 63-row migration archive.
- The replay-only bootstrap captures the live event-trigger function, pinned search path, ACL and trigger tags, plus the exact legacy audit-table shape/index. It is versioned `20261123001512` in the isolated replay output and remains outside tracked Production migrations.
- The clean-room run `47860613100` passed: one bootstrap plus all 63 archived live migrations (64 total), migration-version verification, private-schema isolation, synthetic restore, initial-device bootstrap, three-role RBAC matrix, batch idempotency and replay-mismatch checks. Do not replay this reconstruction against Production or rewrite live migration history.

Details: [Migration lineage reconciliation](docs/MIGRATION_LINEAGE_RECONCILIATION_2026-12-07.md).

## Security and MFA

The current Worker path uses service-role-only, pinned-search-path RPCs for batch apply, device permission checks, enrollment and first-admin bootstrap. The legacy five-argument `billion_apply_record_batch` SECURITY DEFINER RPC still grants EXECUTE to `authenticated`; it is not revoked because legacy-client compatibility has not been fully established. This remains the single Supabase Security Advisor warning.

The live `auth.mfa_factors` table has zero factors. No application TOTP/challenge/aal2 enforcement was found. MFA is **not implemented or verified**.

Details: [Security, RBAC, bootstrap and MFA review](docs/SECURITY_RBAC_MFA_REVIEW_2026-12-07.md).

## Tax, privacy and support

- 1405 daily minimum-wage basis: 5,541,850 IRR; daily insurance ceiling: 38,792,950 IRR; 30-day ceiling: 1,163,788,500 IRR; child allowance preset: 16,625,550 IRR per eligible child.
- 1404 daily insurance ceiling basis: 24,245,592 IRR; 30-day ceiling: 727,367,760 IRR.
- Annual tax/insurance values and individual eligibility still require qualified accountant confirmation.
- Moadian JSON is marked `BILLION-MOADIAN-DRAFT-NOT-VALIDATED` and `submissionReady: false`; it is not certified for submission.
- Manual backup exports use PBKDF2-SHA-256 (310,000 iterations) and AES-256-GCM. Passphrases are session-memory-only. Legacy plaintext imports require explicit confirmation. Local automatic snapshots are not app-level encrypted.
- Public legal documents and support contact/SLA are not yet provided.

Details: [Legal/tax/commercial checklist](docs/LEGAL_DOCUMENTS_RELEASE_CHECKLIST_2026-12-07.md), [Privacy data map](docs/PRIVACY_DATA_MAP_2026-12-07.md), [Support runbook](docs/SUPPORT_RUNBOOK_2026-12-07.md).

## Physical three-device gate

The required topology remains two Android phones and one Windows laptop with unique approved device identities. No physical three-device acceptance has been performed. Playwright's three isolated browser contexts do not count as physical-device synchronization.

Required tests include same-LAN offline full mesh, internet interruption/reconnect, duplicate delivery, simultaneous edit conflicts, tombstones, backup/restore, device revocation and replacement recovery. Domestic routing, trusted LAN HTTPS, TURN and binary attachment storage also remain unverified.

Details: [Three-device release readiness](docs/THREE_DEVICE_RELEASE_READINESS.md).

## Production approval criteria

Do not approve Production until:
1. Latest CI, Pages, clean-room replay, SQL RBAC tests and browser QA pass on the final commit.
2. MFA policy and legacy RPC compatibility are explicitly decided.
3. Qualified accountant signs off statutory values and payroll eligibility.
4. Moadian schema is validated through an authorized official sandbox/certified route.
5. Physical three-device and recovery acceptance passes.
6. Privacy/legal documents, retention/deletion, support contact and SLA are finalized.
7. Performance, accessibility, monitoring and rollback evidence is recorded.
8. Business owner and release owner explicitly authorize rollout.

**No Production-readiness percentage is claimed while these gates remain open.**
