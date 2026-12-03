# Provenance, Behavior & API Contract Notes

## 1. Repository & Workspace Provenance (Verified State)
- **Authoritative Project Repository**: `https://github.com/mehranbakhtarani-gif/Billion-app` (`mehranbakhtarani-gif/Billion-app`)
- **Authoritative Working Branch Policy**: Work strictly on the existing `main` branch (no branch creation, switching, commits, pushes, deploys, or live migrations performed from this workspace).
- **Historical Subpath / Naming Note (Preserved Intentionally)**:
  - `index.html` (`#billion-splash`, `Holo Accounting • Billion.co`) and `vite.config.ts` PWA manifest (`Billion.co`) align with `Billion-app`.
  - Pre-existing `vite.config.ts` still specifies `base: '/Holo-11.29-/'`, and pre-existing `tests/enterprise-mesh-atomicity-audit.test.ts` asserts that exact subpath. Per repository preservation rules (do not alter existing app behavior or test contracts without explicit approval), `vite.config.ts` was preserved untouched; if the repository owner deploys `Billion-app` under a different subpath (e.g., `/Billion-app/` or `/`), both `vite.config.ts` and `tests/enterprise-mesh-atomicity-audit.test.ts` should be updated together in an approved change.
- **Git Repository & Baseline Commit Status**:
  - There is **NO `.git` directory** in `/app/applet`.
  - Consequently, no local Git branch metadata, commit SHA, or unified Git patch exists in this workspace, and **no Git patch is fabricated** (see `PATCH_STATUS.txt`).
- **Verification Runtime Disclosure**:
  - Full CI verification (`npm ci --no-audit --no-fund`, `npm ci`, `npm run lint`, `npm run lint:eslint`, `npm test`, `npm run build`, and `node scripts/verify-delivery-manifest.mjs .`) ran on official SHA-256-verified **Node.js `v24.12.0`** and **npm `11.6.2`** (matching `.github/workflows/ci.yml`), after regenerating `package-lock.json` (`361,289` bytes, `720` `registry.npmjs.org` entries with SHA-512 `integrity` + `6` `inBundle: true` nested wasm entries + `134` cross-platform optional packages) without changing `package.json` dependencies.
- **Delivery Integrity Artifacts**:
  - `MANIFEST.json`, `SHA256SUMS.txt`, and `scripts/verify-delivery-manifest.mjs` are generated directly from the actual workspace files (excluding `node_modules/`, `dist/`, `.aistudio/`, `.git/`, `*.zip`, `.env` secrets, and temporary files), verified in `.github/workflows/ci.yml`, and packaged identically into `billion-app-erp-hardening-delivery.zip`.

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
5. **Lockfile & Advisory Hygiene**: `bun.lock` remains alongside `package-lock.json`, and `npm audit` reports pre-existing transitive advisories (4 moderate, 1 high) in build/tooling dependencies.
6. **Unexecuted Live Verification**: Live GitHub Actions CI run on a pushed commit, live Supabase SQL migration execution, Cloudflare Worker staging deployment, real 3-physical-device E2E verification, and real browser visual QA remain unexecuted in this container — release verdict remains **`NOT PRODUCTION READY`**.
