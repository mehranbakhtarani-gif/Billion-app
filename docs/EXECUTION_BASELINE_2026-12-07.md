# Billion.co — Execution Baseline (2026-12-07)

## Scope and operating rule

This execution covers all six requested workstreams: (1) accounting and architecture, (2) security and data integrity, (3) performance and reliability, (4) UI/UX and responsive/PWA behavior, (5) product capability completeness, and (6) commercial release readiness.

The requested repository target is `main`. Low-risk documentation and verified corrections may be committed directly to `main`. Financial-engine, authentication, authorization, schema, and deployment changes require targeted regression tests and environment-specific verification before being treated as complete. A green GitHub Actions run is not evidence of physical-device or live-service validation.

## Verified repository baseline

- Repository: `mehranbakhtarani-gif/Billion-app`
- Baseline main commit observed: `915bd929bbca35c44953d44971eddef878f9a42b`
- CI run #662: success on the baseline commit.
- GitHub Pages build/deploy run #202: success on the baseline commit.
- The CI job `verify` completed successfully; Pages `build` and `deploy` jobs completed successfully.
- `package.json` defines TypeScript validation, ESLint for the Worker, a large sequential regression suite, and a Vite production build.
- The current source includes exact safe-integer IRR boundaries using BigInt, AES-256-GCM encrypted backup envelopes, fail-closed trusted-device secret storage, and persistent database-backed login rate limiting that fails closed when the limiter is unavailable.

## Six-workstream execution register

| Workstream | Verified baseline | Remaining validation / action |
|---|---|---|
| Accounting and architecture | BigInt IRR boundaries, accounting engine, payroll, costing, and broad regression tests exist. | Reconcile every report against ledger entries; verify payroll/tax statutory parameters by fiscal year; test voucher sequence concurrency, reversals, year-close, inventory valuation, and rounding boundaries. |
| Security and data integrity | Source has persistent fail-closed auth rate limiting, protected device secrets, server-side RBAC/migration hardening, RLS documentation, and encrypted backups. | Confirm live Worker version and deploy the reviewed source only through a controlled release; verify live RBAC denial cases, enrollment grant replay/expiry, session revocation, RLS, restore integrity, and secret bindings. |
| Performance and reliability | IndexedDB/offline-first, outbox, conflict handling, PWA caching, and stress-test suites exist. | Capture reproducible cold/warm startup, dashboard render, large-ledger, sync latency, memory, storage-quota, reconnect, and concurrent-write measurements on target devices. |
| UI/UX and PWA | RTL Persian UI and PWA configuration exist. | Review mobile/tablet/desktop flows, accessibility, keyboard use, contrast, reduced motion, offline states, install/update prompts, and real-device layouts. Draft PR #51 is not approved for merge; inspect it independently before adoption. |
| Product capabilities | ERP modules and dashboard capabilities exist in the source. | Run a capability-by-capability acceptance matrix for bank reconciliation, period close, approval workflow, role permissions, tax exports, management reports, and audit trails; extend only where a verified gap exists. |
| Commercial release readiness | CI and Pages deployment passed for the observed baseline. | Production remains NOT APPROVED until live Worker/RBAC smoke tests, three-device E2E, offline/reconnect/conflict tests, backup/restore drills, browser/device QA, monitoring, and rollback procedures pass. |

## Explicit release blockers

1. Worker v35 now uses the persistent Supabase rate-limit RPC and returns 503 when the authoritative limiter is unavailable; v30 remains on 99% of Production and retains the previously verified isolate-local fallback behavior. Do not ramp v35 beyond 1% until live endpoint smoke tests and health evidence are obtained.
2. Live Supabase state previously showed only one active admin device; accountant and store-clerk enrollment and physical three-device E2E remain to be verified.
3. Automated tests and successful Pages deployment do not prove live Worker, database authorization, physical-device, or restore behavior.
4. The open draft UI PR #51 must not be merged solely because it exists; inspect visual and interaction regressions and run the complete CI suite first.
5. The legacy audit documents contain historical snapshots. Use the latest migration and release-readiness notes as current-state references and update stale statements only after re-verification.

## Execution evidence policy

For every change, record the affected files, rationale, risk, test commands or GitHub Actions run, and outcome. Never claim a test, deployment, migration, backup restore, or physical-device scenario passed unless its execution evidence is available. Do not write production secrets into repository files or logs.

## Current decision

Status: **NOT PRODUCTION READY**. This baseline is a tracking and verification artifact, not a release approval. Current Cloudflare Production rollout is a controlled canary: Worker v35 receives 1% and v30 retains 99% under deployment `35eef6bc-71f2-4cad-97ca-f827de5c07fa`; v30 remains the rollback target. Worker v35 includes legacy scrypt workspace setup/login parity, but external live smoke tests and user/browser acceptance have not passed. The six-hour Cron Trigger remains configured, while 2 rate-limit rows older than 48 hours remain; cleanup execution is not yet evidenced. No accounting records or enrollment rows were changed during these checks.


## Stage 1–2 verification update (2026-12-07)

### Stage 1 — Worker security parity and release staging

- Re-read Cloudflare live state. holoo-apex-api is still on Worker version **30**, with **100%** of production traffic assigned to version fb4035b1-ca70-4dfb-bd26-d47144eef0ad (deployment 02c1f2f6-4b7c-4f97-a642-a16b10e8b041, created 2026-12-05).
- Downloaded deployed script content confirms it still declares isolate-local authAttempts = new Map() and falls back to checkAuthRateLimit(key) when the persistent Supabase RPC fails. This is a verified production security drift.
- main source is safer: checkPersistentAuthRateLimit returns null when configuration, RPC response, or network is unavailable; the login route responds with HTTP 503 / AUTH_RATE_LIMIT_STORE_UNAVAILABLE rather than using a local fallback.
- Added a regression guard to tests/cloudflare-worker-accounting.test.ts in commit b10f2114966b8f13e5763f174965546e7d4a38d7. It asserts the source contains no isolate-local auth counter and that the persistent limiter fails closed. The existing Worker integration test also exercises the 503 outage behavior.
- Cloudflare script settings expose the expected binding names SUPABASE_URL and secret SUPABASE_SERVICE_ROLE_KEY; secret values were not read or logged.
- **Stage 1 is not release-complete:** production still runs the older bundle. No Worker version was uploaded or deployed because the release procedure and preview validation have not been established.

### Stage 2 — Financial core, Supabase authorization, sync and restore barrier

- Latest pre-regression baseline CI and Pages deployment both passed on commit 728826e6f26748bc14a7654753b1310e54a77c28. The new Worker regression guard requires its own CI result before it is considered verified.
- Live Supabase catalog audit: **42/42** public tables have RLS enabled; **34/34** public SECURITY DEFINER functions have an explicit search_path.
- Supabase Security Advisor reports one warning: public.billion_apply_record_batch(uuid,jsonb,text,uuid,timestamp with time zone) is SECURITY DEFINER and executable by authenticated. Its body checks auth.uid(), company membership, active device enrollment, and record-level RBAC, so this is not automatically a vulnerability; it remains a manual authorization-review gate.
- The live Billion-specific tables billion_companies, billion_company_members, billion_company_devices, billion_records, and billion_operation_log currently contain **zero rows**. Thus there is no live Billion-company ledger dataset on which to claim end-to-end financial reconciliation.
- The legacy Holoo cloud snapshot archive contains **3 snapshots / 402 records**. A read-only server-side integrity drill ran the database verification RPC against all three: **3 verified, 0 failed**. This verifies stored snapshot hashes, sizes, workspace IDs, schema version, and record counts; it is not a restore-into-live-data drill.
- Device inventory shows 2 trusted-device records but only 1 active trusted device; 4 session records but only 1 currently active session; no unconsumed, unexpired enrollment grant. Three-device operational E2E is therefore not demonstrated.
- **Migration source drift:** live Supabase migration history contains 11 additional migrations after 20261205221804 (audit immutability, Billion RBAC enforcement, least-privilege grants, RPC-only writes, device sequence, three-user limit, and password-only enrollment/auth hardening). Those 11 migration files are absent from main/supabase/migrations. The live database cannot currently be reproduced from the checked-in migration directory. Do not apply more migrations until these definitions are recovered and reconciled into source control.
- The snapshot archive's newest record is dated 2026-12-05; no new snapshot was created during this read-only audit.

### Stage 1–2 completion gates

1. Reconcile and validate the Worker v30 production drift in a non-production/preview release, then obtain explicit production rollout approval.
2. Recover the 11 live-only migration definitions, commit a reproducible migration chain, and re-run schema/RLS/function ACL checks.
3. Review the authenticated execution warning for the device-aware Billion batch RPC with positive and negative role tests.
4. Enroll and verify the intended admin/accountant/store-clerk devices; run three-device sync/conflict tests.
5. Perform a controlled restore drill into an isolated test workspace and verify ledger/report balances afterward.

**Stage 1–2 status: partially complete; not production-ready.** No production Worker deployment, database DDL, migration, or accounting-data mutation was performed in this execution.

- RLS policy audit: all 42 public tables have at least one policy (47 policies total); no permissive policy with an unconditional TRUE predicate was found. 37 policies target anon and 47 target authenticated; table-level RLS remains enabled across all 42 tables.


## Stage 3 — Encryption and key-management hardening (2026-12-07)

### Implemented on main

- New encrypted backup exports now use **PBKDF2-HMAC-SHA-256 at 600,000 iterations** with a random 16-byte salt and **AES-256-GCM** with a random 12-byte IV. Existing v2 exports using 100,000 iterations remain accepted.
- New encrypted backup creation requires a 12-character passphrase. Decryption continues to accept 6-character legacy passphrases so existing user archives are not locked out.
- Encrypted backup input is capped at 25 MB; plaintext export is capped at 18 MB. Envelope parsing validates KDF/cipher identifiers, canonical Base64 fields, 16-byte salt, 12-byte IV, minimum GCM tag length, SHA-256 field format, and bounded PBKDF2 iterations before decryption.
- SHA-256 operations now fail closed when WebCrypto is unavailable; the code no longer labels a non-cryptographic deterministic fingerprint as SHA-256.
- Offline local-passcode verification now bounds the stored PBKDF2 iteration count (100,000–1,000,000) and validates auth scope, KDF label, salt length and hash format before invoking PBKDF2, preventing malformed local records from requesting unbounded KDF work.
- Local auto-backup fingerprint documentation and UI error wording now distinguish accidental-corruption detection from cryptographic tamper resistance. The local synchronous fingerprint is not a MAC; encrypted AES-GCM export is the tamper-resistant portable backup.
- Added regression coverage for stronger passphrases, KDF work factor, wrong password, ciphertext tampering, malformed IV, and malformed offline credential records.

### Stage 3 validation still required

- CI must pass on the final stage-3 source commit.
- Measure PBKDF2 600,000-iteration latency on supported low-end Android devices before declaring mobile UX performance acceptable.
- Browser E2E must verify encrypted export/import and wrong-password/tamper rejection on actual mobile browsers.
- Review whether the automatic local IndexedDB snapshots should be encrypted at rest; they currently use a synchronous deterministic corruption fingerprint, not AES-GCM. Changing that requires a backward-compatible migration and a reliable close/visibility persistence design.
- Review and remove or wire up the currently session-only `backupSession.ts` passphrase helper; it is not currently connected to the encrypted export UI.

**Stage 3 status: code hardening committed; pending CI and real-device validation.**


## Stage 3 validation result

- CI run **47720055194** passed on commit `758f1a9128a77091dad4a09ddf5cdc07761ae770`: npm dependency audit, TypeScript, ESLint, full sequential regression suite, production build, and delivery manifest/checksum verification.
- GitHub Pages run **47720055199** passed on the same commit.
- Automated validation is green. Physical Android KDF latency and browser-based encrypted backup E2E remain open, so Stage 3 is not fully accepted.

## Stage 4 — UI/UX and performance static audit (2026-12-07)

### Verified in source

- Major ERP modules, drawers, and import/print modals are code-split with React lazy loading and Suspense fallbacks.
- Dashboard aggregates and filtered views use memoization; quick search is debounced (90 ms); recent lists are bounded.
- Supabase accounting-record and change-feed reads enforce bounded page sizes (maximum 200 records / 500 events).
- Global keyboard focus-visible outlines and reduced-motion CSS rules exist.
- The mobile quick-navigation targets use a minimum 44 px height.
- Added explicit accessible names and autocomplete semantics to encrypted-backup password fields, with a regression assertion in the offline/PWA suite.
- Draft PR #51 (Liquid Glass redesign) remains open, draft, and not mergeable in the observed GitHub state. It was not merged.

### Still required for UI/performance acceptance

- Real browser visual QA at phone, tablet, and desktop breakpoints, including RTL layout, landscape, 200% text zoom, and long Persian labels.
- Keyboard-only and screen-reader testing of critical flows (voucher creation/finalization, restore, user/device enrollment, and settings).
- Contrast measurements for all themes and semantic states; static CSS presence does not prove WCAG AA.
- Lighthouse/Web Vitals and memory profiling on a representative low-end Android device and a desktop browser.
- Test PWA install, update, offline start, cache refresh, and interrupted download/restore behavior on actual browsers.

**Stage 4 status: static source audit and one targeted accessibility fix complete; visual, assistive-technology, and device performance validation pending.**


## Stage 5 — Product capability and statutory accounting review (2026-12-07)

### Verified capabilities and corrections

- Treasury includes CSV/TSV/JSON bank-statement import, deterministic matching, duplicate detection, explicit review decisions, and manual adjustment posting. Removed pre-populated synthetic bank rows from the live reconciliation input; it now starts empty and shows sample data only as a placeholder.
- Payroll, VAT, social-security DSK, TTMS salary-tax, Moadian JSON, year-end closing/opening vouchers, pending approvals, and audit/reconciliation views are present in source.
- Found and fixed a statutory-parameter bypass: sales-order invoices and subcontract-service VAT used a hard-coded 10% even though the app has fiscal-year VAT profiles. Both paths now call `calculateStatutoryVatIrr`, which uses the selected year's configured rate, respects VAT exemption, uses BigInt-backed exact Rial rounding, and rejects invalid rates.
- Added regression coverage for custom 5% VAT override, exempt items, invalid statutory rate, and prevention of synthetic default bank statement rows.

### Product acceptance still required

- The 1404 and 1405 Iranian statutory presets currently have `verifiedByUser: false` and `requiresUserVerification: true`. The company's accountant must confirm annual VAT, payroll-tax, insurance ceilings, and allowances against the official circulars before statutory use.
- Tax export formats are generated locally; acceptance by live government portals / trusted intermediaries has not been tested.
- Bank reconciliation needs tests against real anonymized statements from supported banks, including duplicate, reversal, fee, and same-amount/same-date ambiguity cases.
- Approval roles, audit immutability and period-close controls need negative tests against the live database, not only local simulations.

**Stage 5 status: source review and two targeted safety/correctness fixes committed; statutory and external-system acceptance pending.**

## Stage 6 — Commercial and production release readiness (2026-12-07)

### Actions taken

- Updated README to label GitHub Pages as a hosted build rather than an operational/production release, and added a visible warning not to use it for real financial books until the release gates pass.
- Linked the current execution baseline and tracking issue from README.
- Confirmed the repository is public. The repository tree contains no root `LICENSE`, privacy policy, terms of service, support/SLA document, incident-response policy, or public data-retention/deletion policy. No legal text was invented.

### Commercial release blockers

1. Decide whether the public repository is intended to be open-source or proprietary; add the appropriate license/rights notice only after that decision.
2. Publish reviewed Privacy Policy, Terms of Service, data-processing terms where applicable, support contact, service limitations, data export/deletion and retention policy, and incident-response contact/process.
3. Establish support ownership, uptime/maintenance communication, backup RPO/RTO, escalation and rollback procedures.
4. Close the production Worker v30 security drift, live-only Supabase migration drift, live RBAC warning review, and account-level Cloudflare MFA gap.
5. Complete three physical-device acceptance, actual-browser accessibility/performance QA, statutory accountant sign-off, real bank-statement reconciliation, and isolated restore drill.
6. Obtain explicit production release approval after staging evidence and a tested rollback path exist.

**Stage 6 status: public-facing release warning added; commercial/legal and operational release gates remain open.**

## Current overall progress

| Workstream | Estimated completion |
|---|---:|
| 1. Accounting core and architecture | 84% |
| 2. Security, database, sync and restore | 72% |
| 3. Encryption and key management | 75% |
| 4. UI/UX and performance | 50% |
| 5. Product capabilities and statutory workflows | 61% |
| 6. Commercial release readiness | 22% |
| **Overall across all six workstreams** | **60%** |

These are execution estimates, not certification scores. Production release remains **NOT APPROVED** until the external and live-environment gates above are closed.


## Stage 2 — live Supabase privilege and migration catalog deep dive

Read-only catalog verification after the earlier RLS review:

- The 11 live-only migration versions are:
  - `20261206204221` `20261206000100_billion_audit_logs_append_only`
  - `20261206204223` `20261206000110_billion_rbac_operator_admin_only`
  - `20261206204226` `20261206000120_billion_member_role_enforcement`
  - `20261206204228` `20261207000130_billion_prevent_member_finance_manager_escalation`
  - `20261206230140` `billion_least_privilege_table_grants`
  - `20261206230947` `billion_enforce_rpc_only_writes`
  - `20261206231221` `billion_device_sequence_rpc_only`
  - `20261206232012` `billion_three_user_limit`
  - `20261206232753` `billion_password_only_identity`
  - `20261206232940` `billion_password_auth_throttle`
  - `20261206233325` `billion_password_only_enrollment_guard`
- For the five `billion_*` application tables, `authenticated` has SELECT only; no direct INSERT/UPDATE/DELETE grants were found. `billion_company_invites` has no authenticated table grant. The private schema and its pepper/throttle/bootstrap tables have no USAGE/SELECT access for anon or authenticated; password-identity and password-throttle RPCs are executable only by service_role.
- The two-argument `billion_apply_record_batch(uuid,jsonb)` wrapper is SECURITY INVOKER, requires exactly one active device for the authenticated user, and delegates to the device-aware five-argument RPC. The five-argument SECURITY DEFINER RPC checks membership, active device, per-device sequence, and record-type/operation RBAC via `billion_can_write_record`. The authenticated EXECUTE grant on this five-argument RPC remains a manual security-review item, not an automatic finding of exploitability.
- Function definitions and live ACLs were inspected read-only. No SQL was applied and no secret/pepper value was selected or exposed.

This improves confidence in the live privilege posture, but does **not** solve migration reproducibility: catalog definitions are not a substitute for the original, ordered migration source. Do not synthesize and apply migration files without a complete object-by-object diff and a clean disposable-branch replay.


## Stage 2 — full migration-history reconciliation and current advisor review (2026-12-07)

A fresh read-only comparison of Supabase migration history against `main/supabase/migrations` found a wider history mismatch than the post-2026-12-05 delta previously recorded:

- Live Supabase reports **58 migration-history rows**; the repository contains **22 SQL migration files**.
- Only **2** repository files have an exact version match in live history (`20261205203000` and `20261205221804`).
- **18** additional live entries have a plausible name-level correspondence to repository files, but their applied versions differ. These must be checked against SQL contents before treating them as equivalent.
- **40** live entries have no same-name source file in the repository. This includes the 11 latest Billion security/RBAC/password-hardening migrations recorded above, plus older core, inventory/FIFO, device, event-engine, ledger and validation migrations.
- **20** repository migration files have no exact version entry in live history; 18 of those have a plausible name-level match to a live entry. This is evidence of version/name drift, not proof that those files were never applied.

Therefore the earlier statement that the migration gap consisted only of 11 live-only migrations is incomplete: 11 is the newest contiguous set after the last checked-in migration, while the full history has a much broader version/name divergence. The live catalog can document current objects and ACLs, but cannot recover the original ordered SQL for all historical migrations. No migration file was synthesized and no schema SQL was applied.

### Fresh Security Advisor review

- Security Advisor still reports one warning for the five-argument `public.billion_apply_record_batch(uuid,jsonb,text,uuid,timestamptz)` RPC: it is SECURITY DEFINER and executable by `authenticated`.
- Read-only inspection confirms the function pins `search_path` to `pg_catalog, public, auth, pg_temp` and checks authenticated identity, company membership, active device enrollment, per-device sequence, batch shape/size, duplicate identities, expected revisions, and record-level RBAC before writes.
- This function's definer privileges are consistent with the RPC-only write model: authenticated users have SELECT-only table grants on the Billion application tables. Switching it to SECURITY INVOKER without redesigning grants would break the intended write path. The warning remains an explicit manual security-review gate; do not suppress it or revoke EXECUTE without replacement-path tests.
- Performance Advisor reports 15 unused indexes. No indexes were removed: usage counters may be low because of recent deployment or limited traffic, and removal requires workload evidence and query-plan comparison.

**Migration reproducibility remains blocked.** Next safe step is a disposable database replay using recovered, authoritative migration source and a content-level diff against the live catalog. Do not mark the migration chain reproducible based on filename matching alone.


## Stage 2 follow-up — authoritative source recovery boundary (2026-12-07)

A second pass examined GitHub commit history for `supabase/migrations` and the live migration ledger:

- The repository contains 22 SQL migration files. Git history shows 14 commits touching the migration directory; no additional migration SQL source was found in the accessible path history beyond the checked-in files.
- 18 of 58 live migration rows have a plausible filename/name correspondence to one of the 22 checked-in SQL files, but only 2 also have the same version identifier. The other 40 live rows have no plausible same-name source in the current repository. Four checked-in SQL files have no corresponding live migration name/version.
- Several live rows share names or have renamed timestamp-prefixed identifiers, so name similarity is only a lead for content comparison, not proof of equivalence or execution order.
- The project has no existing disposable Supabase development branch; only the default branch is listed. Creating a branch can incur compute charges and was not performed. No branch or production database was created or modified.
- GitHub Actions for commit `d65ee6bd763b1849714c3daa126c6083dab42c2e` completed successfully: CI and GitHub Pages deployment both report success.

### Safe recovery decision

The missing historical SQL cannot be reconstructed safely from the current catalog alone. The migration commit history provides source for the tracked migrations, but not the 40 unmatched live entries. No migration source has been fabricated, no migration ledger row has been edited, and no schema replay has been attempted. A paid disposable branch is a prerequisite for an isolated replay, but it is not sufficient until authoritative SQL for the missing migrations is recovered from the original authoring environment or trusted backup.

### Worker preview boundary

Cloudflare reports Worker version 30 as deployed to 100% of production traffic and indicates preview capability on uploaded versions. No preview upload or deployment was performed. The source/content endpoint returned an unexpectedly large unstructured payload through the available integration, so no reliable source-level parity or preview smoke-test result is claimed. Production traffic remains untouched.


## Stage 2 follow-up — live PostgreSQL object-level catalog inventory (read-only)

A fresh catalog-only pass enumerated the current `public` schema without selecting application rows or secret values:

- **42 tables**, all 42 with RLS enabled; no public table/partitioned table without RLS was found.
- **99 indexes**, **202 constraints**, **47 RLS policies** (46 permissive and 1 restrictive), and **13 non-internal triggers**.
- No public views or materialized views were returned by the catalog inventory; one sequence was present.
- No table lacking a primary key was found. No RLS-enabled table without a policy was found.
- No policy with an unconditional `USING (true)` or `WITH CHECK (true)` expression was found.
- `authenticated` has SELECT grants on five public application tables only; no direct INSERT/UPDATE/DELETE table grants were found in the inspected grant set. `service_role` has broad table privileges as expected for the backend role.
- The current public schema has 48 functions; 34 are SECURITY DEFINER and all 34 have an explicit function-level `search_path` setting. Thirteen non-internal triggers were enumerated, including membership-role/default enforcement, three-member cap, audit immutability, ledger immutability, balanced-voucher validation, and accounting-change capture.
- RLS is enabled but `FORCE ROW LEVEL SECURITY` is set on **0** of the 42 tables. This is not automatically a vulnerability: table owners and BYPASSRLS roles have distinct behavior, and the service role is expected to bypass RLS. Still, the deployment/ownership model should be documented and tested so no application-facing connection accidentally runs as a table owner.

This is a current-state catalog inventory, not a content-equivalence comparison against the 22 checked-in migration files. It does not resolve the 58-row live migration ledger divergence, and it does not prove trigger/function behavior under each application role. No SQL, rows, grants, or database objects were changed.


## Stage 2 follow-up — explicit migration-source vs live-table reconciliation

Compared the current live `public` table inventory with all 22 SQL files checked into `supabase/migrations`. Fourteen live tables have a direct `CREATE TABLE` definition in the checked-in migration set. The following **28 live tables have no direct `CREATE TABLE` statement in those 22 files**:

- Billion tenant/authz tables: `billion_companies`, `billion_company_devices`, `billion_company_invites`, `billion_company_members`, `billion_operation_log`, `billion_records`.
- Legacy/parallel Holo tables: `holoo_apex_audit_log`, `holoo_apex_device_enrollment_codes`, `holoo_apex_device_pairing_codes`, `holoo_apex_device_tokens`, `holoo_apex_document_counters`, `holoo_apex_document_number_leases`, `holoo_apex_event_counters`, `holoo_apex_event_entities`, `holoo_apex_events`, `holoo_apex_ledger_journals`, `holoo_apex_ledger_lines`, `holoo_apex_pair_codes`, `holoo_apex_schema_version`, `holoo_apex_sequence_resolutions`, `holoo_apex_sync_conflict_decisions`, `holoo_apex_sync_conflicts`, `holoo_apex_sync_cursors`, `holoo_apex_sync_devices`, `holoo_apex_workspaces`.
- Legacy auth tables: `holoo_auth_challenges`, `holoo_auth_devices`, `holoo_auth_pairing_codes`.

All 14 tables explicitly created by the checked-in SQL files were present in the live catalog. This is a source-coverage finding, not proof that each of the 28 tables is incorrectly configured: some may originate from older migrations, dashboard SQL, or earlier provisioning paths; dynamic DDL may also evade a direct-statement scan. However, the checked-in migration directory is not a self-contained reproducible schema history for the current 42-table live database.

The 28-table list must be reconciled against the 58-row live migration ledger and authoritative historical SQL before any clean-room replay, disaster recovery certification, or new-environment provisioning. No inferred CREATE TABLE scripts were generated and no live schema was changed.

## CI confirmation

For commit `adc7bd60f97d9a1530675b468b05beff40c35b85`, both CI run `47723034474` and GitHub Pages run `47723034541` completed successfully. The CI automation then refreshed the delivery manifest/checksums and advanced `main` to `ecf506b99f844fb1e7b34ba64d9f4869890b48f3`. This confirms the documentation change passed the repository pipeline; it is not a production release approval.


## Stage 2 follow-up — SECURITY DEFINER function execution ACLs

A fresh function ACL inspection enumerated all 34 public SECURITY DEFINER functions. None is executable by `anon`; all have an explicit function-level `search_path` (including intentionally empty paths for several helpers). One SECURITY DEFINER RPC is executable by `authenticated`: `billion_apply_record_batch(uuid,jsonb,text,uuid,timestamptz)`. Its inspected definition performs `auth.uid()` validation, checks active company membership, validates the submitted device against an active device row owned by that user, enforces per-device sequence progression, validates record/action allowlists, and calls `billion_can_write_record` before applying changes. The two-argument overload is SECURITY INVOKER and requires exactly one active enrolled device before delegating to the five-argument RPC.

This reduces the concern from an unexplained broad grant to a documented, guarded RPC path, but it does not close the manual review item: the live SECURITY DEFINER function must be tested with negative cases for cross-company IDs, another user's device ID, revoked devices, unauthorized record types/actions, role escalation, stale sequence, replayed operation IDs, and mixed-authority batches. The function source is not fully represented by a tracked historical migration chain, so source parity and reproducible test coverage remain required. No function grants or definitions were changed.


## Stage 2 follow-up — deep inventory of the 28 source-unmatched live tables

A second read-only catalog pass expanded the 28-table reconciliation to columns, defaults, nullability, constraints, indexes, policies, triggers, owners, and table grants. No application rows, token contents, password material, or secret values were selected.

- All **28/28** tables are owned by `postgres`, have RLS enabled, and have at least one RLS policy. None has `FORCE ROW LEVEL SECURITY`.
- Among these 28 tables, `authenticated` has **SELECT only** on five `billion_*` tables (`billion_companies`, `billion_company_devices`, `billion_company_members`, `billion_operation_log`, `billion_records`). No direct client write grant was found. The `billion_company_invites` table has no `anon`/`authenticated` table grant. The 22 `holoo_*` tables in this set have no `anon`/`authenticated` table grants in the inspected table-grant catalog; their policies explicitly deny client access.
- The six `billion_*` tables use membership/self-scoped read policies, a self-scoped device update policy, and a member-scoped operation-log/record access model. Invite rows have an explicit deny-client policy. This is consistent with the previously inspected RPC-only write design, but it does not replace negative authorization tests against the live RPC.
- Legacy `holoo_*` event, ledger, workspace, sequence, device, and authentication tables consistently use deny-client RLS policies. The live schema contains database-side enforcement triggers: a three-member cap that serializes membership additions by locking the company row; audit-log immutability guards; a deferred posted-voucher capture/validation trigger that checks voucher balancing and, for invoice-linked postings, recomputes expected ledger postings and FIFO allocations; and immutable posted-ledger triggers. The three-member trigger function is SECURITY DEFINER with a pinned `search_path` (`pg_catalog, public, pg_temp`); its function body checks the company row lock before counting members.
- Several legacy authentication/device tables encode a finite device-label allowlist in CHECK constraints. This may be intentional for a fixed-device deployment, but it couples schema validity to a hard-coded device roster and will need an explicit migration when the roster changes. Treat this as a maintainability/operations constraint, not as evidence of an authorization bypass.
- Column-level review confirms the tables carry sensitive operational metadata (device identifiers, token/code hashes, public keys, sync cursors, and event payloads). The observed combination of no direct client grants plus deny-client RLS is an important boundary; keep service credentials server-side and do not add direct browser table grants as a shortcut.

The deep inventory strengthens confidence in the current client access boundary and several server-side accounting invariants. It still cannot establish historical DDL provenance for the 28 tables, prove all trigger paths under concurrent production load, or certify backup/restore. The source-history gap remains open. No DDL, grants, policies, triggers, or data were changed.


## Stage 2 follow-up — live RPC definition and authorization-path review

A read-only inspection retrieved the live definitions and ACLs for both overloads of `billion_apply_record_batch`, `billion_can_write_record`, and the Worker login-rate-limit RPC.

- The two-argument batch overload is SECURITY INVOKER. It requires `auth.uid()` and exactly one active enrolled device for the selected company before delegating with a generated operation ID and server timestamp.
- The five-argument overload is SECURITY DEFINER with a pinned `search_path`. It validates authenticated identity, active company membership, batch type/size, duplicate record identities, record/action allowlists, optimistic revision, device ownership/status, and per-device sequence progression. It calls `billion_can_write_record` for record-level role authorization and writes the operation log in the same function transaction.
- The record authorization function maps owner/admin membership to finance-manager permissions; other members use their operator role. Operator-definition changes are owner/admin-only, audit-log records are insert-only, inventory movements are append-only, and delete operations are restricted to finance manager.
- The live rate-limit RPC is SECURITY DEFINER, uses a row lock for per-key serialization, bounds caller-supplied limits/window values, and is not executable by `authenticated`; the Worker calls it using its server-side Supabase credential. Worker source fails closed with HTTP 503 when the shared limiter is unavailable.
- The batch SECURITY DEFINER overload remains executable by `authenticated`. This is an intentional RPC write boundary, not a direct table-write grant, but source inspection alone is insufficient to certify it.

**Required negative tests still not executed against a disposable, representative database:** cross-company access; another user's device; revoked device; unauthorized role/record/action; attempted owner/admin escalation; stale revision; duplicate/replayed operation ID; malformed or mixed-authority batch; and concurrent sequence submissions. No live business rows were read or changed, and no RPC was invoked against production for these tests. The missing authoritative migration history prevents safely constructing a faithful disposable database from the current repository. These tests remain a release gate rather than being marked passed.

## Latest pipeline confirmation

The push triggered by commit `db748dcd2d43a8aa38aeff7242152817ff4c271e` completed successfully: CI run `47800724721` passed dependency audit, TypeScript, ESLint, regression suite, production build, and delivery checksum verification; GitHub Pages run `47800724729` completed both build and deploy successfully. The automated delivery-manifest refresh advanced `main` to `e14b2d72064fdfba74089639bd5e29fab91c81bb`. GitHub Pages success is not production release approval.


## Stage 1 — Jalali fiscal-year report filter regression validation (2026-12-07)

- Hardened fiscal-year voucher filtering to require a structurally valid Jalali date, not merely a matching year prefix. Missing, short, and impossible Jalali dates are excluded from fiscal-year reports.
- Added regression coverage for missing dates, short date tokens, and the impossible non-leap-year date `1405/12/31`.
- CI run **47803878410** completed successfully on source commit `3465174e781eeca98fa268737a54a8376238e654`. The `verify` job passed dependency audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification.
- GitHub Pages run **47803878563** completed successfully on the same source commit; build and deploy succeeded.
- The automated manifest refresh subsequently advanced `main` to `4cc535fab6ba2a9a5581818b647221dbc3a1bba9`. This is a delivery-metadata commit; the tested application source is the parent commit above.

This closes the CI validation gate for this targeted report-filter correction. It does not constitute a full accounting-report reconciliation or production release approval. Remaining report work includes cross-checking report totals against ledger postings, reversals, opening/closing entries, and fiscal-period boundaries using representative fixtures.


## Stage 1 — fiscal-year report date integrity follow-up (2026-12-07)

- Extended strict Jalali date validation from voucher-based reports to invoice-derived product profitability, invoice profitability, and VAT summary reports. When a fiscal year is selected, records with missing, short, or impossible Jalali dates are excluded from these reports.
- Year-end closing now fails closed when a voucher carrying the selected fiscal-year prefix has an impossible Jalali date. It does not silently omit the malformed voucher and proceed with closing.
- Regression coverage includes a valid invoice date, missing date, short year token, impossible date (1405/12/31), and a year-end close rejection for an impossible fiscal-year voucher.
- CI run 47804666785 passed on test commit e40480ef2ab24a5900dc88ef5bda61e39f22e669; TypeScript, ESLint, full regression suite, production build, dependency audit, and delivery checksum verification succeeded.
- GitHub Pages run 47804666720 completed successfully on the same commit.
- Automated delivery metadata refresh advanced main to 20c6ae299324dcfd3f6c0703a035f298aae6e399 after the tested source commit.

This closes the targeted fiscal-year date-integrity code/CI gate. It does not establish full ledger-to-report reconciliation, statutory acceptance, or production readiness. Remaining accounting validation includes opening/closing carry-forward, reversals, cash-flow classification, VAT-to-ledger reconciliation, and representative multi-year fixtures.


## Stage 2 — fresh Supabase advisor recheck (2026-12-07)

- Reconnected to the Billion Supabase project and ran the current combined Security, Performance, and Health issue checks. All three check categories reported `complete`.
- Security remains at one warning: the authenticated role can execute the device-aware five-argument `public.billion_apply_record_batch` SECURITY DEFINER RPC. This is the documented RPC-only write boundary, with pinned search_path and identity, membership, device, sequence, and record-level authorization checks. It remains a manual negative-test gate; no grant was revoked and no function was changed.
- Performance still reports 15 unused-index advisories. No index was dropped because current usage counters alone are insufficient evidence for safe removal; query plans and representative workload data are required.
- No production SQL, grants, policies, functions, data, or secrets were modified or selected during this recheck.
- The preceding baseline update commit `c58caf213cd0c4d1fac0cfc345fd1364bd232292` passed CI run `47804860210` and GitHub Pages run `47804860351`.



## Stage 1 — chronological subsidiary-ledger correction (2026-12-07)

- Account-ledger and party-ledger entries previously sorted by voucher number alone. A backdated transaction with a lower voucher number could therefore appear after a later-dated transaction and produce a misleading running-balance sequence.
- Both ledger views now sort by Jalali transaction date, using voucher number as the deterministic tie-breaker. Opening balance accumulation before a selected `fromDate` remains preserved.
- Added regression coverage where voucher numbers intentionally run opposite to transaction dates; both ledgers must display chronological order and running balances of 100 then 300, while a date-scoped view retains the correct 300 opening running balance.
- CI run **47805807729** passed on test commit `dc57939e4d6e6dc6ad4473a93bfc4dff0ff074ce`; the full test suite and production build passed. GitHub Pages run **47805807662** also passed.
- Main subsequently advanced to `f1c228b215f6ddbe56fb025cf2973a4664149c04` through the automated delivery-manifest refresh.
- Accounting core/architecture estimate adjusted from 80% to 82%; overall six-workstream estimate adjusted from 58% to 59% (41% remains). These are execution estimates, not release certification.



## Stage 1 — invoice date integrity included in audit engine (2026-12-07)

- Extended the audit engine's date-integrity check to include invoice dates as well as voucher dates. Missing, short, malformed, and impossible Jalali invoice dates are now surfaced with the invoice reference in the audit result.
- Added regression coverage for an invoice with a short year-only date (`1405`) and asserted that the date-integrity check returns a warning and includes the invoice ID.
- Initial CI run `47806248078` identified a TypeScript strict-nullability issue in the new test (`relatedRefs` is optional). The test was corrected to use optional chaining; no application logic rollback was needed.
- Corrected test commit `17af9e8a42b4950d12a96ba8bf75cb1d15ba00d4` passed CI run **47806404511** and GitHub Pages run **47806404547**. TypeScript, full regression suite, production build, and Pages deployment passed.
- No production accounting records or database state were read or changed.



## Stage 1 — balance sheet and cash flow classification regression coverage (2026-12-07)

- Added a fixed-asset / accumulated-depreciation scenario proving that contra-asset credit balances reduce the net carrying value in the balance sheet and preserve Assets = Liabilities + Equity.
- Added a direct-method cash-flow scenario covering a fixed-asset cash purchase and an owner capital injection. Assertions verify investing outflow, financing inflow, net cash change, closing cash, and reconciliation to GL cash/bank accounts.
- CI run **47806676562** passed on test commit `37b14741913be2c9f7ee35f2615adcce4b6e4f47`; TypeScript, ESLint, full regression suite, production build, dependency audit, and delivery checksum verification succeeded. GitHub Pages run **47806676688** passed.
- These are additional regression controls; they do not replace accountant review of statutory presentation or reconciliation against anonymized production-like ledgers.



## Stage 2 — live-only Holoo table control inventory and immutable-ledger hardening (2026-12-07)

- Read-only catalog inventory covered all 28 live tables that lack direct `CREATE TABLE` definitions in the tracked migration sources. All 28 exist, have RLS enabled, are owned by `postgres`, and have primary keys. None has FORCE RLS. The set has 33 policies and 10 non-internal triggers.
- Client privileges across this 28-table subset: five `authenticated` SELECT grants, no `anon` grants, and no direct client write grants. The `billion_company_invites` table has no client grant. `service_role` has broad table grants; this is server-side only and was not changed by the read-only review.
- Trigger inspection confirmed `billion_records` has a separate statement-level TRUNCATE guard. In contrast, `holoo_apex_ledger_journals` and `holoo_apex_ledger_lines` had row-level UPDATE/DELETE guards but no TRUNCATE guards; `service_role` had UPDATE, DELETE, and TRUNCATE privileges on both tables. This meant a privileged TRUNCATE could bypass the row-level immutability triggers.
- Added forward-only candidate migration `20261207000200_holoo_apex_ledger_truncate_guard.sql`: it extends the immutable-ledger trigger function to reject TRUNCATE, adds statement-level TRUNCATE triggers on both ledger tables, and revokes UPDATE/DELETE/TRUNCATE from PUBLIC, anon, authenticated, and service_role while preserving the INSERT/SELECT path.
- Added a static regression test for the migration contract. CI run **47807454477** passed on test commit `008457f945392b51e9ae0171c773d2c1210636bf`; GitHub Pages run **47807454579** passed.
- **Not applied to the live database.** No Supabase branch was available and no disposable branch was created because branch creation may incur cost. The migration remains pending isolated database execution, negative TRUNCATE/DML tests, and live migration-history reconciliation. No production schema, grants, or data were changed.


### Stage 2 follow-up — legacy audit-log immutability and reset-RPC search path

- Read-only inspection found `holoo_apex_audit_log` is written by the service-role-only `holoo_safe_reset_workspace` SECURITY DEFINER RPC, which labels the event `immutable_audit` and reports `auditTrailPreserved=true`. The table had no UPDATE/DELETE/TRUNCATE triggers, while `service_role` held those privileges.
- The reset RPC is not executable by `anon` or `authenticated`; it is executable by `service_role` only. Its SECURITY DEFINER search_path was `public` only. Client/service roles do not have CREATE on `public`, but the function was still normalized to the standard pinned `pg_catalog, public, pg_temp` path in the candidate migration.
- Extended candidate migration `20261207000200_holoo_apex_ledger_truncate_guard.sql` to add row-level UPDATE/DELETE and statement-level TRUNCATE guards to `holoo_apex_audit_log`, revoke UPDATE/DELETE/TRUNCATE from PUBLIC/anon/authenticated/service_role, and pin `holoo_safe_reset_workspace` search_path. Its INSERT/SELECT path remains available to the server workflow.
- Static migration regression coverage and full CI passed on commit `499383174243f9c9cc256024357b0a75d72f2270`: CI run **47808012799** and Pages run **47808012885** both succeeded.
- This is still a candidate forward migration only. It has not been applied to the live Supabase project; isolated migration execution and negative tests for UPDATE/DELETE/TRUNCATE are required before production rollout.



### Stage 2 follow-up — SECURITY DEFINER search-path normalization

- Fresh live catalog review counted 34 public SECURITY DEFINER functions. All 34 are executable by `service_role`; only the device-aware `billion_apply_record_batch` overload is executable by `authenticated`; none is executable by `anon`.
- Fourteen functions had function-level `search_path=public` only (including the workspace reset RPC). The candidate migration now normalizes those functions to `pg_catalog, public, pg_temp`, keeping temporary objects last. The other functions already had `pg_temp` last, an empty pinned path, or explicit additional trusted schemas.
- The migration remains forward-only and unapplied. Static tests assert the key ALTER FUNCTION statements; CI run **47808450292** and Pages run **47808450186** passed on test commit `c09fa2c343f84d0f38f2840bcb4126587e9bd120`.
- This is defense-in-depth for server-only SECURITY DEFINER RPCs, not a claim that the authenticated batch RPC warning is closed. Negative authorization tests and isolated migration execution remain release gates.


### Stage 2 follow-up — migration preflight and live-contract verification (2026-12-07)

- Hardened candidate migration `20261207000200_holoo_apex_ledger_truncate_guard.sql` with a preflight block that runs before DDL. It fails clearly if the three required live ledger/audit tables or the existing ledger immutability trigger function are absent.
- The preflight validates all 14 target RPC signatures against the expected live catalog contract: each exists, is `SECURITY DEFINER`, has the current `search_path=public`, and is executable by `service_role` only (not `anon` or `authenticated`). A read-only live catalog query confirmed all 14 signatures and ACLs.
- Static regression coverage now checks all 14 signatures and preflight guard conditions. Full CI run **47809828847** passed; Pages run **47809828788** passed. Automated delivery-manifest refresh advanced `main` to `da0730f84b4b67a349afa08b6434463ab972738d`.
- This preflight intentionally does not make the repository migration history replay-complete: the historical live schema still has 28 tables without direct CREATE TABLE definitions in the checked-in SQL. It prevents partial execution when prerequisites are missing, but authoritative migration recovery and isolated PostgreSQL execution remain mandatory. No production schema or grants were changed.


## Stage 1 and 5 follow-up — balance-sheet presentation and statutory VAT label (2026-12-07)

- Corrected `computeBalanceSheet`: every debit-balance liability account is now reclassified to assets instead of being presented as a negative liability. The VAT input account `30302` retains its specific recoverable-credit label; other debit balances (e.g. supplier advances) are labeled as advances/debit balances.
- Added a balanced-voucher regression test for supplier advances, asserting asset classification, no negative liability presentation, and exact Assets = Liabilities + Equity balance.
- Removed the fixed `10%` suffix from the seeded sales-VAT account title. Statutory VAT is configured by fiscal year and must not be represented by a hardcoded chart-of-accounts label.
- CI run **47810247126** and Pages run **47810247121** both passed on commit `adfcdb24ae0f974a8db80048edbd09fe489c451c`. No live database, production financial data, or deployed services were changed.


## Stage 1 and 5 follow-up — bank-statement date validation and ledger regression coverage (2026-12-07)

- `parseBankStatementInput` now validates normalized Jalali dates in both CSV/TSV and JSON input paths using the shared Jalali calendar validator. Rows with impossible dates (including `1405/12/31`) are rejected rather than entering reconciliation as low-confidence unmatched rows.
- Added regression coverage for invalid CSV and JSON dates, valid Persian-digit CSV dates, and valid JSON dates. Added party-ledger `fromDate` opening-balance coverage and a test preventing a fixed VAT percentage from reappearing in the seeded sales VAT account title.
- CI run **47810902071** passed; Pages run **47810901933** passed. Main advanced through automated delivery-manifest refresh to `700ce1bee0838671a09f0a8693230c96c5474786`.
- No production accounting records, bank statement data, Supabase schema, or deployed services were modified.


### Progress recalibration after accounting and bank-reconciliation fixes

- Workstream 1 estimate: **84%**; Workstream 5 estimate: **61%**. The six-workstream overall estimate remains **59%**, leaving **41%**. The remaining work is weighted toward live database/Worker parity, isolated migration execution and authorization tests, device/browser acceptance, statutory sign-off, and commercial/legal release requirements.
- Documentation update commit `eead76d7db9b20732109791bf033a11d9196c44f` passed CI run **47811131800** and Pages run **47811131792**. Automated delivery metadata refreshed `main` to `fabdd9af8994db145d20f899269c2a679f768865`.


## Stage 2 follow-up — direct production Worker source comparison (2026-12-07)

- Read-only Cloudflare API inspection retrieved the actual `holoo-apex-api` production script content and deployment/version metadata. Current production deployment is version **30**, version ID `fb4035b1-ca70-4dfb-bd26-d47144eef0ad`, at **100% traffic**, created `2026-12-05T23:07:44Z`.
- The deployed v30 source contains `authAttempts = new Map()`, a local `checkAuthRateLimit` fallback, and returns that local decision when the shared Supabase RPC fails. The deployed login handler therefore does not fail closed when the persistent limiter is unavailable.
- Current repository `worker/index.js` explicitly has no local `authAttempts` fallback: persistent limiter failures return `null`, and the login route responds `503 AUTH_RATE_LIMIT_STORE_UNAVAILABLE`. `tests/cloudflare-worker-accounting.test.ts` asserts absence of isolate-local counters and verifies the fail-closed 503 path.
- This confirms a production/source security drift, not a speculative concern. Do not treat the repository fix as live until a controlled Preview validation, release review, and explicit production deployment approval are completed. No Worker version, deployment percentage, route, secret, or setting was changed during this inspection.
- Account-level Cloudflare `enforce_twofactor` remains `false` from prior read-only review; this account security setting was not changed.


## Stage 1 follow-up — inventory quantity input validation (2026-12-07)

- Hardened inventory costing inputs so non-finite quantities (`NaN`, `Infinity`) and quantities that cannot be represented safely at the engine's four-decimal precision are rejected before costing.
- Validation runs before all valuation modes, including periodic weighted average, and validates opening quantity as well as each movement quantity. This closes a path where malformed imported/runtime quantity values could otherwise propagate `Infinity`/`NaN` into Kardex, stock balances, or valuation pools.
- Added regression coverage across FIFO, moving weighted average, and periodic weighted average for non-finite/unsafe movement quantities and non-finite opening quantity.
- CI run **47814320151** passed; Pages run **47814320077** passed. Main commit at verification: `c5a121311f5129d7b50ba49760dd844be7873793`.

## Stage 2 follow-up — candidate migration rerun preflight

- Static review found the candidate migration's preflight accepted only the original `search_path=public` catalog state. A rerun after successful application would fail its own preflight because the migration intentionally normalizes those functions to `pg_catalog, public, pg_temp`.
- Updated preflight to accept either the audited original path or the intended normalized path, and extended the static regression assertion. This preserves first-run drift detection while making the forward migration's preflight safely rerunnable. The live catalog remains unchanged; no migration has been applied.
- CI run **47814038472** and Pages run **47814038664** passed on commit `4317e185aa30279068d55f92c1748d4499733c42` before the subsequent inventory quantity hardening. The later full CI/Pages run for `c5a121311f5129d7b50ba49760dd844be7873793` also passed.

## Current release posture

- Overall execution estimate remains **59% complete / 41% remaining**. The production Worker v30 mismatch is now confirmed by retrieving and inspecting the deployed source, not merely inferred from version metadata. No Cloudflare deployment or setting was changed.
- The next safe technical gate is isolated PostgreSQL execution of the candidate migration and negative DML/TRUNCATE/RBAC tests. That gate remains blocked until an isolated Supabase environment is authorized/available; production is not an acceptable test target.

## Stage 2 follow-up — IP-wide login throttling and rate-limit retention (2026-12-07)

- Hardened trusted-device login throttling to use only Cloudflare's edge-derived `cf-connecting-ip`; caller-controlled `x-forwarded-for`, workspace ID, and device label cannot rotate rate-limit buckets. The shared Supabase RPC remains fail-closed and enforces 10 attempts per 180 seconds.
- Added scheduled cleanup of rate-limit rows older than 48 hours. The maximum supported RPC window is 24 hours; cleanup runs from the existing six-hour Cron Trigger and is isolated from cloud snapshot maintenance with `Promise.allSettled`.
- Regression tests cover the IP-only key, policy values, no forwarded-header trust, cleanup cutoff, and scheduled invocation.
- CI run `47820436478` and GitHub Pages run `47820436568` both succeeded. This validates repository source only; it does not deploy the Worker or activate scheduled cleanup in Cloudflare.
- Overall execution estimate remains **59% complete / 41% remaining**. Production Worker v30 parity, controlled Preview validation, live RBAC/restore tests, physical-device/browser QA, statutory review, commercial/legal decisions, and explicit release approval remain open.

## Cloudflare Preview milestone (2026-12-07)

- User-approved Preview `main-readonly-validation` deployed from current `main`; no separate Git branch created.
- Preview created with `ignore_base_config=true`; no production Supabase URL/key, secrets, service bindings, Cron Triggers, or Production routes copied into the Preview.
- Preview smoke test `GET /api/health`: HTTP 200, expected service JSON.
- Production Worker remains v30 / version `fb4035b1-ca70-4dfb-bd26-d47144eef0ad`, deployment `02c1f2f6-4b7c-4f97-a642-a16b10e8b041`, 100% traffic. No Production code or traffic changed.
- The Preview URL is public by default. Do not send credentials or real accounting data to it. Only a read-only health route was tested.
- Overall execution estimate remains **59% complete / 41% remaining**. Preview upload and basic health smoke test do not close production parity, real-device QA, restore, statutory, legal, or release approval gates.

## Latest execution update — Preview and browser smoke QA (2026-12-07)

### Cloudflare Preview

- User-approved Preview `main-readonly-validation` deployed from current `main`, with parent config inheritance disabled and no Production Supabase bindings, secrets, Cron Triggers, or routes.
- Immutable Preview deployment URL: https://dae283f1-holoo-apex-api.mehranbakhtarani.workers.dev
- `GET /api/health`: HTTP 200, expected `status: ok` response.
- `GET /api/supabase/status`: HTTP 200 with `configured:false`, `connected:false`, and `NOT_CONFIGURED`; the Preview has no Supabase backend connection.
- Production was re-checked: deployment `02c1f2f6-4b7c-4f97-a642-a16b10e8b041`, version `fb4035b1-ca70-4dfb-bd26-d47144eef0ad`, 100% traffic. No Production version or traffic changed.

### Browser visual smoke checks

- Cloudflare Browser Rendering captured the live PWA at 390×844 (mobile portrait), 844×390 (mobile landscape), and 1440×900 (desktop).
- The first-run three-device local-mesh setup modal rendered at all three viewport sizes. Portrait and desktop views fit the viewport; landscape view uses the modal's bounded-height vertical scroll container, with lower content below the initial viewport as expected.
- This is a screenshot-based smoke check only. Keyboard/screen-reader operation, measured WCAG contrast, 200% zoom, physical devices, offline/update flows, and performance metrics remain open.

### CI evidence

- Main commit `6dda05e90fc01d38c9b45e4927b097a74fcc6f9c`: CI run `47821616819` succeeded; Pages run `47821617136` succeeded.

### Progress estimate

- Stage 1: 84%; Stage 2: 72%; Stage 3: 75%; Stage 4: 48%; Stage 5: 61%; Stage 6: 20%.
- Overall execution estimate: **60% complete / 40% remaining**. This is a planning estimate, not a certification or release status. Production parity, live RBAC/restore, physical-device/accessibility acceptance, statutory review, commercial/legal readiness, and explicit release approval remain open.

## UI accessibility follow-up — Mesh setup dialog (2026-12-07)

- A screenshot/source review found that the first-run mesh setup dialog used an unassociated text label for the shared passphrase input and did not expose the selected device button state to assistive technology.
- Added a regression test first. CI run `47822175082` failed at the expected missing `aria-labelledby` assertion (RED).
- Fixed the dialog with `aria-labelledby` and `aria-describedby`, a semantic `fieldset/legend` for the device group, `aria-pressed` on each device selection button, and a programmatic `label htmlFor` association for the shared passphrase field.
- The complete CI run `47822335557` passed (dependency audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification). GitHub Pages run `47822335646` passed build and deploy.
- Re-captured the live PWA at 390×844 after deployment; the three-device setup modal still renders and fits the portrait viewport. Keyboard/screen-reader execution, measured contrast, 200% zoom, and physical-device acceptance remain open.
- Stage 4 estimate: **50%**. Overall execution estimate remains **60% complete / 40% remaining**; this is not a production-readiness certification.

## Mesh setup keyboard and secret-toggle accessibility follow-up — 2026-12-07

- `MeshInitialSetupModal` now manages keyboard focus while the setup dialog is open: initial focus is moved into the dialog, Tab/Shift+Tab are contained, Escape dismisses the dialog, and focus is restored to the previously active connected element on cleanup.
- The shared passphrase visibility control now exposes its pressed state through `aria-pressed` and identifies its controlled input through `aria-controls`.
- Source-level regression assertions cover focus containment/restoration, Escape handling, and passphrase toggle semantics. These assertions are not a substitute for interactive browser keyboard and screen-reader acceptance; those checks remain open.
- Commits: focus management `13819bc76a1faf2efe0491dd2d50072e22784d44`; keyboard regression test `80ca3cd4777790e51757371515f22c75a69f6bc6`; passphrase toggle semantics `2db3f8205c494dd5e81cd6e3bcc803f41fdfe925`; toggle regression test `3a6fc28a9189a687d2b3857ad1503154c34b08a1`.
- Verification: CI run `47824057908` passed (focus-management and release-readiness correction); CI run `47824331227` passed (passphrase toggle semantics); Pages run `47824057876` and `47824331266` both completed build and deployment successfully.
- No production Worker, Supabase data, or traffic configuration was changed by this follow-up.


## Browser QA and Worker auth-state route parity — 2026-12-07

### Live PWA browser acceptance — first pass

- Chromium loaded the deployed GitHub Pages PWA successfully (HTTP 200). Checked 390×844, 844×390, 768×1024, and 1440×900. No horizontal document overflow was observed at any viewport.
- The first-run mesh setup dialog exposed `role=dialog`, `aria-modal=true`, and its `aria-labelledby` target at each viewport.
- Interactive checks confirmed initial focus inside the dialog; Shift+Tab and Tab remain within the dialog; Escape dismisses it and restores focus to the prior connected element; the shared-key visibility control changes the input to text and exposes `aria-pressed=true`.
- This is a targeted browser smoke pass, not complete WCAG acceptance. Screen-reader testing, 200% zoom, measured contrast, offline/update flows, performance metrics, and physical-device acceptance remain open.

### Network trace and remediation

- The browser trace identified a genuine HTTP 501: `GET /api/supabase/auth/state?workspaceId=atlasris_main`. The client calls this during independent Supabase workspace setup. `server.ts` implemented the read-only preflight, but `worker/index.js` did not, causing the Worker to fall through to `API_NOT_MIGRATED`.
- Implemented the Worker route as GET-only, validates the workspace slug, queries only `owner_id,updated_at` with `limit=1`, and returns only `workspaceId` and `initialized`. No passcode hash is returned and no data is written.
- Added regression coverage for response status/body, configured workspace table lookup, exact auth-owner key, and GET-only behavior.
- Main commits: test `1e33f86a32c97dc025e24a55ae8649ab711744a1`; implementation `b76b6743356e5081f2b0c1b75748261e29813032`; automated manifest refresh `a8b873570fcb6f5e7033743e28f080c5f1cbc3f4`.
- CI run `47825835858` passed dependency audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification. Pages run `47825835734` passed build and deployment.
- Other traced requests: same-origin `/api/health` HTTP 404 is the optional-backend discovery probe on static Pages; 401 responses from presence/workspace-extension endpoints occur before device authentication. These are not treated as successful authenticated flows.

### Cloudflare Preview-only version

- Uploaded Worker version 31 (`8ca0350e-ba77-40ca-9ba8-11f816a5d9b9`) and aliased version 32 (`16499b4d-29db-4675-b5c8-0004044dfc7d`) from commit `b76b6743356e5081f2b0c1b75748261e29813032`.
- Version 32 carries alias `main-readonly-validation` and explicitly has an empty bindings list. It contains no Supabase URL/key or secret bindings. The upload created versions only; it did not create a deployment or shift traffic. Cron and route configuration were not modified.
- Re-checked active Production deployment: deployment `02c1f2f6-4b7c-4f97-a642-a16b10e8b041` still routes 100% traffic to v30 `fb4035b1-ca70-4dfb-bd26-d47144eef0ad`; its own version metadata still retains its existing bindings. No Production Worker traffic/configuration or Supabase data was changed by the version uploads.
- Preview endpoint smoke test remains blocked: the new version-prefix URL and the `main-readonly-validation` alias both returned HTTP 404 for `/api/health`. The version metadata reports `has_preview: true` and the script reports `previews_enabled: true`, but route availability is not established. Do not rely on this Preview until its URL/routing configuration is reconciled.

### Progress and remaining gates

- Overall execution estimate remains **60% complete / 40% remaining**. Stage 4 remains **50%** in the baseline until the full responsive/accessibility/performance matrix is completed. This first-pass browser evidence does not close Stage 4.
- Production Worker v30 parity, authenticated end-to-end flows, restore drills, live RBAC acceptance, statutory review, legal/commercial readiness, and explicit Production release approval remain open.


### Narrow viewport / 200% zoom-equivalent layout probe

- Emulated the CSS viewport reduction expected at 200% zoom for a 390×844 device (195×422) and the corresponding landscape viewport (422×195). Both probes showed no horizontal document overflow; the setup dialog remained vertically scrollable and all seven dialog buttons remained present in the rendered layout.
- This is a viewport-emulation probe, not a substitute for testing the browser's actual 200% zoom control or OS-level text scaling.


### Workspace auth-state upstream response hardening — 2026-12-07

- Worker `GET /api/supabase/auth/state` now fails closed when Supabase returns malformed JSON or a non-array JSON payload. Both cases return HTTP 502 with `WORKSPACE_AUTH_STATE_INVALID_RESPONSE`; neither is misreported as an uninitialized workspace.
- Added regression cases for malformed JSON and object-shaped JSON, alongside the existing valid-empty-array, invalid-workspace-ID, and method-not-allowed cases.
- Worker commit: `9b7618eb977c13e8a01700abeb102fb95d38adcf`; test commit: `cb8d000a84665cd0c2721c6f0467da9220727c5d`.
- CI run `47827630296` passed dependency audit, TypeScript, ESLint, full regression suite, production build, manifest refresh, and checksum verification. Pages run `47827630208` passed build and deployment.
- Latest main HEAD after automatic manifest refresh should be re-read after documentation workflow completion before recording the final SHA.
- Cloudflare Browser Rendering returned HTTP 429 and instructed a 39,059-second cooldown. No further Browser Rendering calls should be attempted before that cooldown expires.


### Remaining Worker route-parity blocker found during static call-graph audit — 2026-12-07

- Cross-checked Express routes in `server.ts`, Worker handlers in `worker/index.js`, and actual frontend call sites in `src/hooks/useDualCloudSync.ts` and `src/lib/dualCloudSync.ts`.
- The first-run status preflight is now implemented in Worker, but the legacy password-based flow still calls `POST /api/supabase/auth/setup` and `POST /api/supabase/auth/login`. These routes exist in Express but are not implemented in Worker; the Worker catch-all returns HTTP 501 `API_NOT_MIGRATED` for them.
- The legacy full-snapshot sync path also calls Worker endpoints such as `/api/supabase/sync`, `/api/supabase/pull`, and `/api/supabase/backups`; those are not equivalent to the newer device-auth normalized-record flow. Do not claim legacy password-auth / snapshot sync works on static Pages until this is resolved.
- The newer device-auth flow uses separate Worker endpoints (`/auth/device/login`, `/auth/device/enrollment-grant`, `/auth/devices`, and normalized accounting APIs). A deliberate migration decision is required: either complete a security-reviewed Worker port for the legacy passcode/session/snapshot endpoints (including scrypt compatibility, cookie signing, CSRF, revision/conflict guards, and backup retention), or remove/redirect the legacy flow in the UI and prove the device-auth flow covers all intended user journeys. No insecure hash substitution or silent API fallback was introduced.
- This is a release blocker for complete static-PWA Supabase onboarding until resolved. No production service or data was modified during this source-level audit.


### Supabase status-probe configuration parity — 2026-12-07

- Worker `/api/supabase/status` now uses the same validated configuration helper as the other Worker routes and honors `SUPABASE_TABLE_NAME`; the prior implementation hard-coded `holoo_apex_workspaces`, which could misreport readiness when a custom table was configured.
- Read-only anon/publishable keys are now reported as `tableReady:false` with `INVALID_ANON_KEY`, matching Express behavior even when the status GET succeeds.
- Regression coverage checks the configured table name and verifies anon JWT keys are not reported as write-ready.
- Worker commits: `21d197720c9b2308848a87811ff9d0be7524a27f`, `ca203fada7d89077ac4a8655461071cfde10c3d4`; test commits: `f9db9fbc4646250b9b3abcf3cb11369b2c529ae2`, `6a38c09df4227f82421f51a937066f441022a5d0`.
- CI run `47828145938` passed all steps, including dependency audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification. Pages run `47828145915` passed build and deployment.
- No Production Worker deployment, traffic shift, route/config/secret edit, or Supabase write was performed.


### Final verification of Worker status-probe parity documentation — 2026-12-07

- Documentation commit `6078c251e59e30d0117c614e96aa115cf330b107` completed CI run `47828351269` successfully. Dependency audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification all passed.
- GitHub Pages run `47828351278` completed both build and deploy successfully.
- Re-traced the active UI entry points: legacy workspace activation and sign-in still call `setupSupabaseWorkspaceAuth` / `loginSupabaseWorkspaceAuth`; the legacy auto-sync, backup listing, and restore controls still depend on snapshot routes. The separate device-login callback uses `loginWithHolooDevice` and transitions to normalized record sync. This confirms that the two auth/sync modes coexist in the same hook and that simply adding device login does not retire the legacy route dependency.
- No UI flow was silently redirected and no password/session compatibility semantics were changed. The safe next step remains an explicit product-path decision plus end-to-end migration/acceptance; until then the static-PWA legacy path remains blocked on Worker.
- Production Worker remains unchanged; no traffic shift, secret/configuration change, or live Supabase data mutation occurred in this verification.


### Cloudflare Worker production canary — 2026-12-07

- User authorized completion of remaining work, including controlled Production rollout. The audited `worker/index.js` from main (Git blob `d0b3fb08d2e81080b97853f87520a85ba6b43806`) was uploaded as Worker version 34 (`eb96b835-6b98-4e72-85c7-d198bbcd7aa1`). Compatibility date/flag and runtime match the existing production Worker.
- Version 34 was created through the Workers API with an explicit inherited binding reference to production version 30 for `SUPABASE_SERVICE_ROLE_KEY`; only binding names/metadata were inspected. No secret values were read, logged, copied, or rotated. The version metadata confirms the secret binding exists, together with the expected `SUPABASE_URL` binding.
- A 1% canary deployment was created: version 34 receives 1% and prior Production version 30 retains 99%. Deployment ID `f73c4f79-98c8-480b-97d6-ae0a14f16f0c`. Version 30 remains immediately available as rollback target.
- A separate multipart upload attempt produced version 33 without the secret binding; it was deliberately NOT deployed. Version 34 is the valid candidate with the inherited production secret binding.
- This is a controlled canary, not final 100% rollout. Direct external smoke testing of the Workers.dev URL is not available in this execution environment; Cloudflare Browser Rendering remains under its previously recorded cooldown. Do not ramp beyond 1% until endpoint smoke tests and post-deploy health evidence are obtained.
- Known legacy compatibility gap remains: Worker `auth/setup` and `auth/login` endpoints are not implemented, while the UI still contains call sites for those routes. The normalized device-auth route is separate. This remains a release blocker for legacy password onboarding; no insecure password-hash or session-token substitution was introduced.
- The 1% canary activates the audited Worker code path for a small traffic share; scheduled cleanup of expired rate-limit rows may now run on that canary's Cron Trigger only if Cloudflare invokes the new version's scheduled handler. No manual Supabase row deletion or other live data mutation was performed.


### Live trusted-device onboarding preflight — 2026-12-07

- Read-only production counts returned 2 trusted-device rows, 1 enrollment-grant row, and 5 rows in `holoo_apex_workspaces`. No row contents, secret hashes, device identifiers, or backup payloads were selected.
- Aggregate device state for workspace `atlasris_main`: one active admin device labeled `مهران` and one revoked admin device. Aggregate enrollment-grant state: one `admin_issued` grant for the admin label, but it is expired/consumed and has zero usable grants. No active `initial_admin_bootstrap` grant was present in the aggregate result.
- This confirms an active admin trust anchor exists in production; device login can only succeed if the corresponding high-entropy secret remains in the authorized browser keystore. If it does not, recovery cannot safely mint a replacement from the current client UI: first-admin bootstrap is intentionally out-of-band and bound to a pre-registered device ID, while further grants require an authenticated admin device.
- No enrollment grant was created, no device was revoked or enrolled, and no database rows were changed. Do not weaken the one-time grant requirement. Physical/browser acceptance must verify that the existing admin browser can recover its protected device secret and complete login; otherwise a separately authorized out-of-band bootstrap ceremony is required.
- Docs CI `47830453882` passed dependency audit, TypeScript, ESLint, all regression tests, production build, and delivery manifest/checksum verification. GitHub Pages build/deploy run `47830454036` also succeeded.


### Legacy workspace password authentication restored on Worker — 2026-12-07

- `worker/index.js` now implements `POST /api/supabase/auth/setup` and `POST /api/supabase/auth/login`, preserving the existing Supabase auth-row layout, scrypt hash format (16-byte random salt, 32-byte derived hash), `sbw1` HMAC token format, 30-day HttpOnly `holoo_sb_session` cookie, response fields, and revision hydration behavior.
- Session signing is compatible with the Express fallback derivation from `SUPABASE_SERVICE_ROLE_KEY`; an explicit `SUPABASE_SESSION_SECRET` binding is honored when present. No secret values were read or added. Both setup and login use the persistent edge-IP rate limiter and fail closed when it is unavailable. Workspace setup rejects existing auth rows and does not overwrite them. Legacy logout no longer writes an empty device audit event.
- `actorFor` now verifies legacy `sbw1` workspace sessions in addition to signed trusted-device `sbd2` sessions, restoring access to the already-migrated snapshot, pull, sync, and backup routes for the legacy auth mode.
- Regression coverage includes CSRF rejection, first setup, duplicate setup rejection, non-plaintext scrypt record, wrong-password rejection, successful login, cookie-backed `auth/me`, persistent rate-limit outage fail-closed behavior, and verification of sessions signed with an explicit legacy secret.
- Code commits: `d8e92cb723259937b8c20c64b04884d0c28c88e4`; tests: `2eacce569ffb1143d30e1990f14c12735b7c4635`; logout audit fix: `ba122904ea74e8b955c73db777fa2b8cb72ad7dc`; explicit-secret compatibility test: `fd70ea00c6951ecc1ae911bf2ce99c0bee3de575`.
- CI run `47831176760` passed dependency audit, TypeScript, ESLint, full regression suite, production build, and delivery manifest/checksum verification. GitHub Pages run `47831176745` passed build and deploy.
- Cloudflare Worker version 35 (`e9765b6d-cd24-461b-94c9-b70804935840`) was created from the tested main source and inherits the existing production `SUPABASE_SERVICE_ROLE_KEY` binding from v34. Deployment `35eef6bc-71f2-4cad-97ca-f827de5c07fa` routes 1% to v35 and retains 99% on v30. No secret values were read or exposed.
- External Workers.dev smoke testing remains unavailable in this execution environment and Browser Rendering remains under cooldown. Keep the 1% canary until live endpoint checks and user/browser acceptance are completed; do not ramp to 100% solely on CI success.


### Progress estimate refresh — legacy Worker auth parity and operations runbook

- Stage 2 increases from 70% to 72% after the Worker gained the legacy scrypt workspace setup/login contract, session verification, and regression coverage for legacy pull/backup routes. The live production canary remains limited to 1%; this does not count as end-to-end acceptance.
- Stage 4 remains 50%; no new physical-device, screen-reader, 200%-zoom, or complete responsive QA evidence was obtained in this step.
- Stage 6 increases from 20% to 22% after adding `docs/OPERATIONS_RUNBOOK.md`. This is an internal draft; support ownership, SLA, RPO/RTO, legal policies, MFA enrollment, and final approval remain open.
- Overall estimate remains 60% complete / 40% remaining. The estimate is a planning aid, not production certification. CI and Pages passed for the latest legacy route regression commit (`47833831858`, `47833831777`).


## Supabase migration inventory reconciliation — 2026-12-08 (read-only)

A fresh read-only call to the connected Supabase project's migration inventory returned **63 applied migration rows**. A fresh GitHub directory listing of `main:supabase/migrations` returned **27 checked-in SQL files**. This supersedes older snapshots in this document and Issue #52 that reported 58 live rows / 22 repository files; those older counts are historical, not current.

Comparison results:
- **4 exact version-prefix matches** between live migration versions and checked-in filenames: `20261205203000`, `20261205221804`, `20261207144208`, and `20261207152712`.
- **19 additional name-level candidates** exist, but their live version IDs differ from the checked-in filename prefixes. Name similarity is not proof that SQL definitions are equivalent or replay-safe.
- **40 live migration rows** have neither an exact version-prefix match nor an obvious filename/name candidate in the current directory. Their current inventory identifiers are:

- `20261123001513` — `billion_core_schema_secure_enrollment`
- `20261123001517` — `billion_inventory_lots_fifo_records`
- `20261123001518` — `billion_device_aware_operation_log`
- `20261123001546` — `billion_harden_enrollment_rpc`
- `20261123001607` — `billion_invoker_rls_accounting_writes`
- `20261123021751` — `add_holoo_apex_device_pairing`
- `20261123194915` — `holoo_apex_event_engine_foundation`
- `20261123200919` — `holoo_apex_pull_complete_transactions`
- `20261123202540` — `holoo_apex_sequence_conflict_resolution`
- `20261123202731` — `holoo_apex_sequence_resolution_retry_safety`
- `20261123202959` — `holoo_apex_keep_local_conflict_audit`
- `20261123203020` — `holoo_apex_keep_local_conflict_audit`
- `20261123203737` — `holoo_apex_document_number_leases`
- `20261123205318` — `holoo_apex_fifo_layer_validation`
- `20261123205907` — `holoo_apex_normalized_ledger`
- `20261123205927` — `holoo_apex_normalized_ledger`
- `20261123205958` — `holoo_apex_ledger_read_api`
- `20261123210620` — `holoo_apex_server_invoice_posting_validation`
- `20261123210712` — `holoo_apex_fifo_source_cost_verification`
- `20261123210927` — `holoo_apex_fifo_receipt_layer_verification`
- `20261123211613` — `holoo_apex_purchase_return_fifo_carrying_value_guard`
- `20261123212308` — `holoo_apex_fifo_full_replay_validation`
- `20261123223813` — `holoo_apex_device_pairing_registry`
- `20261123225756` — `holoo_apex_event_idempotency_identity`
- `20261129214027` — `device_bound_authentication`
- `20261201060651` — `202612010013_advisor_fk_indexes_and_deny_policy`
- `20261201061513` — `202612010014_server_side_invoice_return_integrity`
- `20261201063029` — `202612010015_server_side_nonnegative_inventory`
- `20261201143144` — `trusted_device_enrollment_codes`
- `20261206204221` — `20261206000100_billion_audit_logs_append_only`
- `20261206204223` — `20261206000110_billion_rbac_operator_admin_only`
- `20261206204226` — `20261206000120_billion_member_role_enforcement`
- `20261206204228` — `20261207000130_billion_prevent_member_finance_manager_escalation`
- `20261206230140` — `billion_least_privilege_table_grants`
- `20261206230947` — `billion_enforce_rpc_only_writes`
- `20261206231221` — `billion_device_sequence_rpc_only`
- `20261206232012` — `billion_three_user_limit`
- `20261206232753` — `billion_password_only_identity`
- `20261206232940` — `billion_password_auth_throttle`
- `20261206233325` — `billion_password_only_enrollment_guard`
- The 27 checked-in SQL files therefore do not constitute a verified replayable representation of the 63-row live history. The directory also contains files whose versions/names do not directly map to a live row; each requires definition-level reconciliation.

This inventory operation only read migration metadata and repository filenames. It did not retrieve SQL definitions from the database, modify migration history, apply DDL, create a development branch, or touch production data. No missing SQL was reconstructed from migration names. Next safe step is to recover original migration source artifacts from the authoritative deployment history/CI artifacts or an owner-controlled source archive, then compare each definition with the current live schema before adding any migration files. Do not use `db push`, `apply_migration`, branch rebase, or guessed replacement migrations until that reconciliation is reviewed.


## Correction: authoritative SQL archive recovered and clean-room replay evidence — 2026-12-08

The filename-only inventory above must **not** be interpreted as missing SQL source. A deeper repository-tree inspection found the authoritative read-only export at `supabase/migration-history/live-history-2026-12-07.json`, containing all **63 exact SQL statement sets** from the live `supabase_migrations.schema_migrations` history (503,157 SQL characters), plus `supabase/migration-history/prehistory-bootstrap.sql` for the pre-history RLS event-trigger and legacy audit-table dependencies. The repository also contains `scripts/reconstruct-supabase-migrations.mjs`, which writes a separate replay directory and refuses to overwrite `supabase/migrations/`.

The existing lineage report `docs/MIGRATION_LINEAGE_RECONCILIATION_2026-12-07.md` records the more accurate SQL-level comparison: 18 exact matches, 9 current tracked migration files changed/consolidated/superseded, and 45 live entries without a one-to-one exact file in the tracked migration directory. This is compatible with the earlier 4 exact version-prefix / 19 name-candidate / 40 filename-unmatched inventory: those are filename comparisons only, not SQL-source availability counts.

A clean-room replay of one bootstrap plus all 63 archived live migrations is already recorded as successful in GitHub Actions run `47860613100` on 2026-12-07. The reconstruction test checks 64 output files and protects the tracked production migration directory. This proves replayability of the archived chain in a disposable local Supabase stack; it does **not** prove that all out-of-band Production catalog changes are represented in migration history. A final live catalog-to-source comparison remains open.

Accordingly, the previous statement that 40 live rows lack source files is superseded: 40 lack obvious one-to-one filename matches in the current active directory, but their SQL statements are present in the authoritative archive. No new SQL was reconstructed, no migrations were applied, and no Production schema or data was changed in this follow-up.
