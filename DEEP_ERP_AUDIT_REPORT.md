# Deep ERP Audit, Refactoring & Hardening Report — Billion-app

- **Authoritative Repository**: `https://github.com/mehranbakhtarani-gif/Billion-app` (`mehranbakhtarani-gif/Billion-app`)
- **Latest independently CI-verified `main` commit before this documentation correction**: `ab448eef0a4332cd06c4773c6f9e95615d0c7435` (`2026-12-03T12:24:01Z`; CI `47105232063` and Pages `47105232010` both succeeded). `MANIFEST.json` `baseCommit` remains the original path-inventory baseline `91071c17`.
- **Workspace Git State**: **No `.git` directory** exists in the local `/app/applet` container (`git status` exits `128`); local Git status/diff is therefore unavailable. GitHub `main` history is checked independently. This correction is applied directly to existing `main`; no branch is created/switched, and no deployment or live migration is performed.
- **Verification Runtimes**: GitHub Actions on pre-correction main head `ab448eef` passed CI Run `47105232063` (TypeScript, ESLint, tests, production build, manifest/checksum verification) and Pages Run `47105232010` (`build` + `deploy`); earlier verified runs are CI `47102770235` / Pages `47102770311` on `97448a9` and CI `47099502471` / Pages `47099502589` on `91071c17`. Local container runtime remains Node `v22.23.5` / npm `10.9.9` with the previously documented `EBADENGINE` warning.
- **Target Operational Model**: 3 concurrent Persian-language ERP devices (`مهران` Admin, `احسان` Accountant, `مغازه` Store Clerk) with offline-first IndexedDB/Dexie persistence, Supabase normalized + snapshot sync, Cloudflare Worker gateway, Express server, and P2P Mesh v3 sync.
- **Final Engineering Status**: **`NOT PRODUCTION READY`** *(Ready for controlled staging verification only — see Section G)*.

---

## A. Executive Engineering Report

Following the initial audit and independent source-level security review, the core architectural and cryptographic fixes remain intact in the `mehranbakhtarani-gif/Billion-app` workspace source and are verified with automated regression tests plus standalone delivery integrity verification:

1. **Complete 3-Role × 16-Collection Server-Side & DB RBAC Parity**: Identical, explicit `RBAC_COLLECTION_MATRIX` across `worker/index.js`, `server.ts`, and PostgreSQL Migration `0015` (`holoo_assert_device_workspace_role`, `holoo_assert_device_collection_permission`), covering every `read`, `upsert`, `delete`, single-record `GET`/`PUT`/`DELETE`, change-feed filtering, backups, snapshots, workspace extensions, reset, migration inventory, and device administration routes.
2. **Elimination of First-Admin Shared-Secret Bootstrap Race**: Removed the legacy first-admin bootstrap bypass that relied on reusable `DEVICE_ENROLLMENT_SECRET` + client-supplied label `مهران`. Requests presenting `DEVICE_ENROLLMENT_SECRET` fail closed with `403 SHARED_BOOTSTRAP_SECRET_DISABLED`. First-admin onboarding strictly requires an out-of-band, single-use, workspace-specific `initial_admin_bootstrap` grant provisioned via `public.holoo_provision_workspace_bootstrap_grant` with optional `expected_device_id` binding and `pg_advisory_xact_lock` serialization.
3. **P2P Mesh v3 Cryptographic Hardening**: Upgraded protocol to `v3` (`htag3_` / `hmac3_`), rejecting weak/default passphrases (`MeshWeakPassphraseError`, min 12 chars & ≥40 entropy bits), deriving workspace-scoped keys via PBKDF2-SHA256 + HKDF-SHA256 with strict domain separation (`auth-tag`, `envelope-mac`, `aes-gcm`, `direct-hmac`), signing canonical JSON payloads (eliminating delimiter-collision attacks), and failing closed if `crypto.subtle`/`getRandomValues` is unavailable (zero `Math.random()` fallback).
4. **End-to-End Safe-Integer IRR Boundary Enforcement**: Hardened `moneyMath.ts`, `accountingEngine.ts`, `enterpriseAccounting.ts`, `inventoryCostingEngine.ts`, `sandboxEngine.ts`, and `iranStatutoryParams.ts` so every IRR input, intermediate export, and aggregate enforces safe integers within `[-Number.MAX_SAFE_INTEGER, +Number.MAX_SAFE_INTEGER]`, throwing `IrrBoundaryError` on overflow or fractional Rials.
5. **Fail-Closed Outbox Archival Verification & Remote Restore Integrity**: Hardened `syncConflictResolver.ts`, `dualCloudSync.ts`, `operationalDb.ts`, `localFolderDexieDb.ts`, and `useDualCloudSync.ts` so every outbox store pre-counts expected pending items, archives atomically, runs a fresh post-commit verification readback (`verifiedRemainingPendingCount === 0`), fails closed when IndexedDB/Dexie is unavailable or partial (`OUTBOX_ARCHIVE_IDB_UNAVAILABLE`, `OUTBOX_ARCHIVE_TX_FAILED`, `OUTBOX_ARCHIVE_INCOMPLETE`) BEFORE `applyRemoteImport`, and preserves both the pre-restore safety backup and archived outbox records if `applyRemoteImport` throws or returns false (`REMOTE_IMPORT_FAILED`, `recoverableBackupPreserved: true`).
6. **Delivery Provenance & Integrity Verification**: Reconciled repository identity to `mehranbakhtarani-gif/Billion-app`, generated `MANIFEST.json` and `SHA256SUMS.txt` in the workspace root, and added standalone verifier `scripts/verify-delivery-manifest.mjs`. The ZIP archive was not rebuilt during the documentation-only updates and remains the older `91071c17` snapshot.

---

## B. Detailed Findings Register (Reconciled)

| ID | Severity | Exact File(s) | Root Cause (Previously Observed) | Implemented Fix | Regression Test Ref |
|---|---|---|---|---|---|
| **F-01** | **CRITICAL** | `src/lib/moneyMath.ts`, `src/lib/accountingEngine.ts`, `src/lib/enterpriseAccounting.ts`, `src/lib/inventoryCostingEngine.ts`, `src/lib/sandboxEngine.ts`, `src/lib/iranStatutoryParams.ts` | IEEE-754 `Number` accumulation silently lost precision above `2^53 - 1` (`9,007,199,254,740,991` IRR) and some report/payroll/aging helpers summed with plain `+`/`-`. | Standardized BigInt internal arithmetic + explicit `assertSafeIrrNumber` / `IrrBoundaryError` boundary across ALL accounting, payroll, aging, commission, costing, landed-cost, and sandbox engines. | `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (Part 4), `tests/deep-audit-3device-bigint.test.ts` |
| **F-02** | **CRITICAL** | `src/lib/p2pMeshSync.ts`, `src/hooks/useLocalFirstMeshSync.ts` | Legacy weak MAC/tag, reusable/weak passphrases, non-workspace-scoped KDF, delimiter-concatenated MAC input, and `Math.random()` fallback. | Upgraded to P2P Mesh v3 (`htag3_`/`hmac3_`), `MeshWeakPassphraseError`, workspace-scoped PBKDF2+HKDF with strict key domain separation, canonical JSON MAC input, and fail-closed WebCrypto/CSPRNG. | `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (Part 3), `tests/enterprise-mesh-atomicity-audit.test.ts` |
| **F-03** | **CRITICAL** | `worker/index.js`, `server.ts`, `supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql` | Incomplete RBAC (only restricted `rbacOperators` & `auditLogs` delete); `store_clerk` could mutate other collections or read restricted endpoints directly via HTTP. | Enforced identical 3-role × 16-collection `RBAC_COLLECTION_MATRIX` across Worker, Express, and PostgreSQL RPCs (`holoo_assert_device_workspace_role`, `holoo_assert_device_collection_permission`) + all sensitive endpoints + `/changes` filtering. | `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (Part 1) |
| **F-04** | **CRITICAL** | `supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql`, `worker/index.js`, `server.ts` | First-admin bootstrap accepted reusable `DEVICE_ENROLLMENT_SECRET` + client label `مهران` when workspace had 0 devices (first-enrollment race vulnerability). | Removed shared-secret bootstrap (`403 SHARED_BOOTSTRAP_SECRET_DISABLED`); added out-of-band `initial_admin_bootstrap` grant via `holoo_provision_workspace_bootstrap_grant` with `expected_device_id` binding & `idx_holoo_one_bootstrap_grant_per_workspace`. | `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (Part 2), `tests/cloudflare-worker-accounting.test.ts` |
| **F-05** | **HIGH** | `src/lib/syncConflictResolver.ts`, `src/lib/dualCloudSync.ts`, `src/lib/operationalDb.ts`, `src/lib/localFolderDexieDb.ts`, `src/hooks/useDualCloudSync.ts` | Outbox archival returned silent `0` when IndexedDB/Dexie was unavailable, lacked post-commit readback verification, and did not guarantee recovery metadata when `applyRemoteImport` failed. | Added structured `OutboxArchiveResult`, `combineOutboxArchiveResults`, fail-closed IDB/Dexie unavailability & tx error codes, post-commit verification tx (`verifiedRemainingPendingCount === 0`), and `REMOTE_IMPORT_FAILED` recovery guarantees. | `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (Part 5) |
| **F-06** | **HIGH** | `src/lib/deviceAuth.ts` | Fallback could silently persist/read plaintext device secret in `localStorage`. | Production path fails closed with `DeviceSecureKeystoreError`; plaintext fallback strictly isolated to explicit test-only helper. | `tests/device-auth-contract.test.ts`, `tests/deep-audit-3device-bigint.test.ts` |
| **F-07** | **MEDIUM / RESIDUAL** | `src/lib/operationalDb.ts`, `src/lib/localFolderDexieDb.ts`, `package-lock.json`, `vite.config.ts` | (1) Client IndexedDB accounting records remain plaintext on local workstation disk (secrets, backups, and P2P payloads are encrypted). (2) `npm audit` flags pre-existing transitive `vite-plugin-pwa`/`workbox-build` advisories (`bun.lock` exists only in the local container and is NOT tracked in GitHub `main`). (3) Legacy `base: '/Holo-11.29-/'` remains in `vite.config.ts` (asserted by existing test). | **OPEN / DOCUMENTED** — Preserved intentionally pending explicit repository owner approval. | Documented in Section G & `PROVENANCE_AND_CONTRACT_NOTES.md` |
| **F-08** | **CRITICAL** | `worker/index.js`, `server.ts` | Worker/Express previously failed to map PostgreSQL `40001`/`23505` consistently to `VERSION_CONFLICT` / `VOUCHER_SEQUENCE_CONFLICT` (and `42501` to HTTP `403`). | Mapped PG `23505` (`voucher_sequence`) -> `409 VOUCHER_SEQUENCE_CONFLICT`, `40001`/`23505` -> `409 VERSION_CONFLICT`, and `42501` -> `403 INSUFFICIENT_DEVICE_ROLE` identically in Worker and Express. | `tests/deep-audit-3device-bigint.test.ts`, `tests/deep-erp-hardening-audit.test.ts` |

---

## C. Key Security, Integrity & Verification Files

- `worker/index.js` (ESLint-clean, full 3-role × 16-collection RBAC + out-of-band bootstrap)
- `server.ts` (full RBAC parity + `SHARED_BOOTSTRAP_SECRET_DISABLED` + `42501`->`403`)
- `supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql` (out-of-band `holoo_provision_workspace_bootstrap_grant`, `expected_device_id`, DB RBAC helpers wired into RPCs)
- `src/lib/p2pMeshSync.ts` & `src/hooks/useLocalFirstMeshSync.ts` (P2P Mesh v3 cryptography)
- `src/lib/moneyMath.ts`, `src/lib/accountingEngine.ts`, `src/lib/enterpriseAccounting.ts`, `src/lib/inventoryCostingEngine.ts`, `src/lib/sandboxEngine.ts`, `src/lib/iranStatutoryParams.ts` (safe-integer IRR enforcement)
- `src/lib/syncConflictResolver.ts`, `src/lib/dualCloudSync.ts`, `src/lib/operationalDb.ts`, `src/lib/localFolderDexieDb.ts`, `src/hooks/useDualCloudSync.ts` (fail-closed outbox archival & remote restore integrity)
- `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (registered in `package.json` `"test"` script alongside 36 other suites = 37 total)
- `MANIFEST.json`, `SHA256SUMS.txt`, and `scripts/verify-delivery-manifest.mjs` (workspace + delivery ZIP integrity verification)

---

## D. Verification Evidence (Real Container Execution)

Full command-by-command outputs and exit codes are recorded in `TEST_VERIFICATION_REPORT.md`:

| Verification Gate | Exact Command / Workflow | Runtime | Exit Code | Classification |
|---|---|---|---|---|
| Live GitHub Actions CI (`47102770235` latest / `47099502471` baseline) | `.github/workflows/ci.yml` on `97448a9` & `91071c17` | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | `0` | **PASSED** (all 9/9 steps including TypeScript, ESLint, `npm test`, Production Build, `verify-delivery-manifest.mjs`) |
| Live GitHub Pages Deploy (`47102770311` latest / `47099502589` baseline) | `.github/workflows/pages.yml` on `97448a9` & `91071c17` | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | `0` | **PASSED** (`build` + `deploy` jobs succeeded) |
| Local Baseline Suite | `npm ci --no-audit --no-fund`, `lint`, `lint:eslint`, `test` (37), `build` | Local Node `v22.23.5` / npm `10.9.9` | `0` | **PASSED** (`EBADENGINE` warning on `html2canvas-pro@2.6.6`; earlier separate Node `24.12.0` run passed before `91071c17`) |
| Workspace Manifest & Checksum Check | `node scripts/verify-delivery-manifest.mjs .` & `sha256sum -c SHA256SUMS.txt` | Local Node `v22.23.5` | `0` (previously reported) | **PASSED** (`290` manifest entries and `291` SHA-256 entries); separate Git Tree API comparison confirms all 290 manifest paths are tracked and exactly four tracked paths are excluded. The verifier itself does not perform that Git-tree membership comparison. `baseCommit` is the original path-inventory baseline `91071c17`; ZIP remains its older snapshot and was not rebuilt. |
| Live Supabase SQL Migrations (`0001`–`0015`) | N/A | No live DB credentials/access | N/A | **NOT EXECUTED** |
| Live Out-of-Band First-Admin Bootstrap | N/A | No live Supabase execution | N/A | **NOT EXECUTED** |
| Live Cloudflare Worker Deploy & Negative RBAC | N/A | No live Cloudflare access | N/A | **NOT EXECUTED** |
| Real 3-Physical-Device E2E & Browser Visual QA | N/A | No physical devices / Chromium binary | N/A | **NOT EXECUTED** |

---

## G. Final Engineering Verdict

### Verdict: **`NOT PRODUCTION READY`**

Mandatory gates before Production cutover:
1. Apply migrations `202611300001`–`202611300015` on staging Supabase PostgreSQL and verify `holoo_provision_workspace_bootstrap_grant`, `holoo_enroll_trusted_device`, and all 4 RBAC-guarded RPCs live.
2. Deploy updated `worker/index.js` to Cloudflare Worker staging and execute live negative RBAC & anti-race bootstrap checks.
3. Upgrade all 3 physical devices together to P2P Mesh v3 (`htag3_`/`hmac3_`) and execute real 3-device offline/online/conflict/restore E2E tests plus real browser visual QA (RTL, mobile/tablet/desktop, dark/light).
4. Decide on `vite.config.ts` base subpath (`/Holo-11.29-/` vs target Pages path), IndexedDB at-rest encryption, and pre-existing transitive `npm audit` advisory hygiene (`F-07`). (Note: GitHub Actions CI `47102770235` / `47099502471` and Pages `47102770311` / `47099502589` success alone do NOT establish Production readiness.)
