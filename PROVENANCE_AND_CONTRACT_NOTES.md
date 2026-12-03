# Provenance, Behavior & API Contract Notes

## 1. Repository & Workspace Provenance (Verified State)
- **Authoritative Project Repository**: `https://github.com/mehranbakhtarani-gif/Billion-app` (`mehranbakhtarani-gif/Billion-app`)
- **Authoritative Working Branch Policy**: Work strictly on the existing `main` branch; do not create or switch branches. Commit/push only when explicitly authorized by the repository owner. Deployments and live migrations require separate explicit authorization.
- **Historical Subpath / Naming Note (Preserved Intentionally)**:
  - `index.html` (`#billion-splash`, `Holo Accounting • Billion.co`) and `vite.config.ts` PWA manifest (`Billion.co`) align with `Billion-app`.
  - Pre-existing `vite.config.ts` still specifies `base: '/Holo-11.29-/'`, and pre-existing `tests/enterprise-mesh-atomicity-audit.test.ts` asserts that exact subpath. Per repository preservation rules (do not alter existing app behavior or test contracts without explicit approval), `vite.config.ts` was preserved untouched; if the repository owner deploys `Billion-app` under a different subpath (e.g., `/Billion-app/` or `/`), both `vite.config.ts` and `tests/enterprise-mesh-atomicity-audit.test.ts` should be updated together in an approved change.
- **Git Repository & Baseline Commit Status**:
  - There is **NO `.git` directory** in `/app/applet`.
  - Consequently, local Git branch metadata, commit SHA, and unified Git patch cannot be obtained from this container; GitHub API is the source of truth for the remote `main` branch. No synthetic local patch is fabricated.
- **Verification Runtime Disclosure (Separated by Environment)**:
  - **GitHub Actions CI & Pages (`ubuntu-latest`)**: **Node.js `24.12.0` / npm `11.6.2`** — pre-correction `main` head `ab448eef0a4332cd06c4773c6f9e95615d0c7435` passed CI Run `47105232063` and Pages Run `47105232010`; earlier verified heads `97448a9` (CI `47102770235`, Pages `47102770311`) and `91071c17` (CI `47099502471`, Pages `47099502589`) also passed.
  - **Local Container (`/app/applet`)**: **Node.js `v22.23.5` / npm `10.9.9`** (emits `EBADENGINE` warning on `html2canvas-pro@2.6.6` requesting `node >=24.0.0` during `npm ci`). An earlier separate ephemeral local run on Node `v24.12.0` / npm `11.6.2` was used prior to commit `91071c17` solely to regenerate `package-lock.json` (`361,289` bytes) and run pre-push checks.
- **Delivery Integrity Artifacts (`290` / `291` / `294` Count Reconciliation & `baseCommit` Semantics)**:
  - Recursive Git Tree API comparison confirms that `91071c17` and `ab448eef` contain the same **294 tracked file paths**, with no added or removed paths; however, six tracked files have changed contents and Git blob IDs: the four documentation reports, `MANIFEST.json`, and `SHA256SUMS.txt`. Thus, the path sets are identical, but the Git blobs are not.
  - `MANIFEST.json` retains `"baseCommit": "91071c17fc68f4bc1fd3e2dc563e813ac818e708"` as the original **path-inventory baseline only**, not as a content snapshot claim; no script or test depends on this field.
  - The manifest contains 290 paths, all independently confirmed to exist in the current Git tree. The four tracked paths intentionally excluded are `MANIFEST.json`, `SHA256SUMS.txt`, `billion-app-erp-hardening-delivery.zip`, and `holo-erp-hardening-delivery-v3.zip`; `SHA256SUMS.txt` contains 291 entries (290 manifest files plus `MANIFEST.json`).
  - `scripts/verify-delivery-manifest.mjs` verifies the manifest-listed files and their checksums but does not independently compare complete Git-tree membership; that membership comparison was performed separately through the Git Tree API. Local-only/gitignored files (`bun.lock`, `dev-dist/*`, `node_modules/*`, `dist/*`, `.env` secrets) remain excluded. The ZIP was not rebuilt and still represents the older `91071c17` snapshot.

---

## 2. Breaking & Behavioral API Contract Changes

### 2.1 Complete 3-Role × 16-Collection RBAC (`worker/index.js`, `server.ts`, Migration `0015`)
- **Identical `RBAC_COLLECTION_MATRIX`** enforced in Cloudflare Worker, Express, and PostgreSQL RPCs:
  - `admin` (`مهران`): Read/Upsert all 16 collections; Delete 15 collections (`auditLogs` is immutable — `403 IMMUTABLE_AUDIT_LOG`). Full access to backups, snapshots, workspace extensions, reset, migration inventory, and device management (`/auth/devices`, `/auth/device/revoke`, `/auth/device/enrollment-grant`).
  - `accountant` (`احسان`): Read/Upsert 15 collections (denied `rbacOperators`); Delete 8 collections (`parties`, `products`, `vouchers`, `invoices`, `cheques`, `salesOrders`, `costCenters`, `exchangeRates`). Read/create backups/snapshots/extensions/migration inventory; denied `DELETE /backups`, `DELETE /snapshots/:id`, `POST /reset`, and all admin device management routes.
  - `store_clerk` (`مغازه`): Read 10 operational collections (`accounts`, `parties`, `products`, `vouchers`, `invoices`, `cheques`, `salesOrders`, `costCenters`, `currencies`, `exchangeRates`); Upsert 7 collections (`parties`, `products`, `vouchers`, `invoices`, `cheques`, `salesOrders`, `auditLogs`); Delete only `salesOrders`. Denied `/pull`, `/sync`, `/backups`, `/snapshots`, `/workspace-extensions`, `/reset`, `/migration/inventory`, and all admin device management routes.
- **Change Feed Filtering**: `GET /api/supabase/accounting/changes` omits events from collections the caller's role cannot read while advancing `nextCursor` cleanly.
- **PostgreSQL `42501` Error Mapping**: Database-level RBAC denials (`SQLSTATE 42501`) return HTTP `403 INSUFFICIENT_DEVICE_ROLE` in both Worker and Express.

### 2.2 Out-of-Band First-Admin Bootstrap (`supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql`, `worker/index.js`, `server.ts`)
- **Breaking Change**: Reusable `DEVICE_ENROLLMENT_SECRET` is **explicitly disabled** for device enrollment. Any login attempt submitting `DEVICE_ENROLLMENT_SECRET` returns `403 SHARED_BOOTSTRAP_SECRET_DISABLED`.
- **New First-Admin Onboarding Flow**:
  1. Workspace operator provisions a single-use, time-bounded `initial_admin_bootstrap` grant out-of-band in Supabase SQL Editor (`service_role`) via `public.holoo_provision_workspace_bootstrap_grant(p_workspace_id, p_grant_token_hash, p_expected_device_id, p_ttl_minutes)`.
  2. Unique partial index `idx_holoo_one_bootstrap_grant_per_workspace` guarantees at most one active bootstrap grant per workspace.
  3. First admin device (`مهران`) enrolls by submitting that one-time token (hashed as `SHA-256(workspaceId + ':' + deviceLabel + ':' + token)`). `holoo_enroll_trusted_device` enforces `pg_advisory_xact_lock`, `BOOTSTRAP_DEVICE_MISMATCH` (if `expected_device_id` does not match), `BOOTSTRAP_ALREADY_COMPLETED` (if workspace already has any device), expiry, and single-use consumption.
  4. Subsequent devices (`احسان`, `مغازه`) enroll via admin-issued `POST /api/supabase/auth/device/enrollment-grant` tokens (`admin_issued`).

### 2.3 P2P Mesh Protocol v3 (`src/lib/p2pMeshSync.ts`, `src/hooks/useLocalFirstMeshSync.ts`)
- **Breaking Protocol Change**: Upgraded from v2 (`htag2_`/`hmac2_`) to **v3 (`htag3_`/`hmac3_`)**.
- **Passphrase Policy**: Enforces ≥12 chars and ≥40 estimated entropy bits (`MeshWeakPassphraseError`). Legacy weak/default passphrases are rejected.
- **Workspace-Scoped KDF & Domain Separation**: Derives distinct keys per `workspaceId` and per purpose (`auth-tag`, `envelope-mac`, `aes-gcm`, `direct-hmac`) via PBKDF2-SHA256 + HKDF-SHA256.
- **Canonical JSON MAC & Fail-Closed CSPRNG**: Eliminates delimiter collision attacks and removes all `Math.random()` fallbacks (`P2P_AUTH_CRYPTO_UNAVAILABLE`).

### 2.4 Consistent Safe-Integer IRR Monetary Boundary (`src/lib/moneyMath.ts`, `accountingEngine.ts`, `enterpriseAccounting.ts`, `inventoryCostingEngine.ts`, `sandboxEngine.ts`, `iranStatutoryParams.ts`)
- Every IRR input, intermediate export, and report/payroll/inventory/landed-cost aggregate enforces finite safe integers in `[-Number.MAX_SAFE_INTEGER, +Number.MAX_SAFE_INTEGER]`, throwing `IrrBoundaryError` (`ERR_IRR_SAFE_INTEGER_BOUNDARY`) on overflow or fractional Rials.

### 2.5 Fail-Closed Outbox Archival & Remote Restore (`src/lib/syncConflictResolver.ts`, `dualCloudSync.ts`, `operationalDb.ts`, `localFolderDexieDb.ts`, `useDualCloudSync.ts`)
- `archivePendingSyncOutboxOperationsBeforeRestore`, `archivePendingDexieOutboxBeforeRestore`, and `archiveOfflineOutboxBeforeRestore` return structured `OutboxArchiveResult` objects and **fail closed** (`OUTBOX_ARCHIVE_IDB_UNAVAILABLE`, `OUTBOX_ARCHIVE_TX_FAILED`, `OUTBOX_ARCHIVE_INCOMPLETE`) whenever storage is unavailable, a transaction aborts, or post-commit verification detects remaining pending rows (`verifiedRemainingPendingCount !== 0` or `archivedCount < expectedCount`).
- `executeSafeRemoteRestore` aborts BEFORE `applyRemoteImport` on any archival verification failure, and catches `applyRemoteImport` errors/false returns with `blockedReason: 'REMOTE_IMPORT_FAILED'` and `recoverableBackupPreserved: true` while preserving both the safety backup and archived outbox items.

---

## 3. Database Assumptions & Execution Prerequisites
1. **Unapplied Migrations**: Neither `0014` nor `0015` has been applied to any live Supabase instance from this isolated container.
2. **Required Order**: Apply `202611300001` through `202611300015` sequentially on Supabase Staging PostgreSQL before deploying `worker/index.js` or `server.ts`.
3. **Existing Active Devices**: Previously enrolled trusted devices in `holoo_apex_trusted_devices` continue authenticating with their existing `deviceSecret` hash (trigger in `0014` aligns roles safely without dropping rows).

---

## 4. Backward-Compatibility Risks & Unresolved Issues
1. **P2P Protocol v3 Upgrade**: All 3 devices must be upgraded together; v1/v2 peers (`mtag_`, `mmac_`, `htag2_`, `hmac2_`) are intentionally rejected.
2. **Legacy Shared-Secret Enrollment Clients**: Any deployment script still relying on `DEVICE_ENROLLMENT_SECRET` for first-admin enrollment will receive `403 SHARED_BOOTSTRAP_SECRET_DISABLED` and must transition to `holoo_provision_workspace_bootstrap_grant`.
3. **Strict `MAX_SAFE_INTEGER` Cap**: Totals exceeding `9,007,199,254,740,991` IRR throw `IrrBoundaryError` explicitly; supporting multi-quadrillion IRR ledgers end-to-end would require string/BigInt serialization across DB, API, IndexedDB, exports, and React state.
4. **IndexedDB Plaintext at Rest**: Client IndexedDB accounting records remain plaintext on local workstation disk (device secrets, offline backups, and P2P wire payloads are encrypted).
5. **Advisory & Archive Hygiene**: `npm audit` reports pre-existing transitive advisories (4 moderate, 1 high) in build/tooling dependencies (`bun.lock` exists only in the local container and is NOT tracked in GitHub `main`); pre-existing `.zip` artifacts in GitHub `main` (`billion-app-erp-hardening-delivery.zip`, `holo-erp-hardening-delivery-v3.zip`) are excluded from `MANIFEST.json`.
6. **Unexecuted Live Verification**: GitHub Actions CI (`47105232063` on `ab448eef`; `47102770235` on `97448a9`; `47099502471` on `91071c17`) and Pages (`47105232010` on `ab448eef`; `47102770311` on `97448a9`; `47099502589` on `91071c17`) passed on those respective commits. Live Supabase SQL migration execution (`0001`–`0015`), live out-of-band bootstrap, Cloudflare Worker staging deployment, real 3-physical-device E2E verification, and real browser visual QA remain **`NOT EXECUTED`** — release verdict remains **`NOT PRODUCTION READY`**.
