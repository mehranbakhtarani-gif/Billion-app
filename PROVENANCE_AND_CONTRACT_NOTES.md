# Provenance, Behavior & API Contract Notes

## 1. Repository & Workspace Provenance (Verified State)
- **Target Integration Repository**: `https://github.com/mehranbakhtarani-gif/Holo-11.29-`
- **Observed Workspace Origin**: Mixed origin between a `Billion-app` Remix baseline and `Holo-11.29-` target code:
  - Pre-existing workspace files contained `Billion-app` / `Billion.co` origin markers (`vite.config.ts` originally had `base: '/Billion-app/'`, `index.html` retains `#billion-splash` and `Holo Accounting • Billion.co`, `vite.config.ts` PWA manifest uses `Billion.co`, `metadata.json` starts with `Remix Remix ...`).
  - Pre-existing migrations (`supabase/migrations/202611300001`–`0013`) and tests (`tests/enterprise-mesh-atomicity-audit.test.ts`) target `Holo-11.29-`.
  - **Reconciliation Applied**: `vite.config.ts` `base` was updated from `'/Billion-app/'` to `'/Holo-11.29-/'` so GitHub Pages subpath assets align with `https://github.com/mehranbakhtarani-gif/Holo-11.29-` and `tests/enterprise-mesh-atomicity-audit.test.ts`. If integrating into a `Billion-app` subpath instead, update `vite.config.ts` `base` and `tests/enterprise-mesh-atomicity-audit.test.ts` accordingly.
- **Git Repository & Baseline Commit Status**:
  - There is **NO `.git` directory** in `/app/applet`.
  - Consequently, no local Git branches (`main`, `audit/deep-erp-hardening`, `audit/fix-holo-1.12`) exist in this workspace, no baseline commit SHA (including prior unverified references to `81faebf`) can be verified from Git history, and **no unified Git patch is generated or included** (none is fabricated without a verified baseline).

---

## 2. Summary of Hardening & Review Remediations Implemented

### 2.1 Cryptographic P2P Mesh Authentication (`src/lib/p2pMeshSync.ts`, `src/hooks/useLocalFirstMeshSync.ts`)
- Replaced legacy custom MAC (`computeMeshMessageMac` / `mmac2_`) and custom FNV-style tag (`computeMeshAuthTag` / `mtag_`) with WebCrypto HMAC-SHA256 (`htag2_` for quick verification tags, `hmac2_` for signed envelopes).
- `signMeshMessageEnvelope` and `verifyMeshMessageEnvelope` are now `async` (`Promise`-returning).
- Legacy weak tags (`mtag_`, `mmac2_`) are rejected unconditionally (no downgrade compatibility).

### 2.2 Fail-Closed Device Secret Keystore (`src/lib/deviceAuth.ts`)
- `getOrCreateProtectedTrustedDeviceSecret` now fails closed with `DeviceSecureKeystoreError` (`code: 'DEVICE_SECURE_KEYSTORE_UNAVAILABLE'`) whenever a browser lacks IndexedDB or WebCrypto AES-GCM key wrapping support.
- Removed silent production fallback to plaintext `localStorage` (`getOrCreateTrustedDeviceSecret`).
- Isolated `setTestOnlyDeviceSecretFallbackForTests` strictly to Node/headless test harnesses.
- Added client helper `issueHolooEnrollmentGrant` for `POST /api/supabase/auth/device/enrollment-grant`.

### 2.3 Consistent Safe-Integer IRR Monetary Boundary (`src/lib/moneyMath.ts`, `src/lib/accountingEngine.ts`)
- Standardized and documented one consistent boundary policy across `toExactIrr`, `addIrr`, `subIrr`, `sumIrr`, `mulQtyByIrr`, `mulDivRoundIrr`, `percentOfIrr`, `allocateProportionalIrr`, and ledger/voucher computations:
  - **Boundary**: Every monetary input, intermediate result exported as `number`, and aggregate must be a safe finite integer within `[-Number.MAX_SAFE_INTEGER, +Number.MAX_SAFE_INTEGER]` (`±9,007,199,254,740,991` IRR).
  - Fractional or out-of-range values fail explicitly with `IrrBoundaryError` (`code: 'ERR_IRR_SAFE_INTEGER_BOUNDARY'`) rather than clamping or converting silently.
  - Intermediate keystroke UI fields use `parseUiIrrDraftOrZero` safely before strict validation.

### 2.4 Unified Conflict Resolution & Non-Data-Loss `restore_remote` (`SyncConflictResolutionModal.tsx`, `syncConflictResolver.ts`, `useDualCloudSync.ts`, `useLocalFirstMeshSync.ts`, `operationalDb.ts`, `localFolderDexieDb.ts`, `App.tsx`)
- Extended the single existing `SyncConflictResolutionModal.tsx` (no duplicate modal) with:
  - **Snapshot Summary + Record-Level Field Diffs + Normalized Conflicts tabs** (`allConflicts`, `fieldDiffs`, `hasFinancialConflicts`).
  - **Deletion Conflict Metadata** (`DeletionConflictMetadata` distinguishing `deleted_vs_modified` vs `modified_vs_deleted`).
  - **Validated Manual Merge (`merge_safe`)** via `buildSafeManualMergedSnapshot`, keeping merged financial vouchers/invoices validated before persistence and disabling `rememberAsDefault` for manual merges (`rememberAsDefault` only persists after conflict resolution succeeds).
  - **Non-Data-Loss `restore_remote` Guard**: Before replacing local data on `restore_remote`, `executeSafeRemoteRestore` inspects unacknowledged local mutations (`inspectUnacknowledgedLocalMutations`), requires explicit user confirmation when unacked local changes exist, writes a safety snapshot (`pre_remote_restore_guard`), and archives (never deletes) pending outbox rows with status `'archived_before_remote_restore'` in both `operationalDb.ts` and `localFolderDexieDb.ts`.
  - **Durable Conflict Review**: `useDualCloudSync` hydrates and persists unresolved normalized conflicts (`state.conflicts`) across boots/sessions and exposes conflict review in the Cloud status UI.

### 2.5 Admin-Only Enrollment Grants & Express/Worker RBAC Parity (`supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql`, `worker/index.js`, `server.ts`)
- **Migration `0015`** (additive on top of `0014`, keeping `0001`–`0013` untouched):
  - Enforces a unique active trusted device per `(workspace_id, device_label)` via `idx_holoo_apex_trusted_devices_one_active_per_label`.
  - Adds `public.holoo_apex_enrollment_grants` (RLS enabled, client roles denied).
  - Adds atomic transactional RPC `public.holoo_enroll_trusted_device` protected by `pg_advisory_xact_lock`, preventing duplicate device IDs (`DEVICE_ALREADY_REGISTERED`), duplicate active labels (`DEVICE_LABEL_ALREADY_ACTIVE`), ungranted non-bootstrap enrollments (`ENROLLMENT_GRANT_REQUIRED`), and invalid/expired/reused grants (`INVALID_ENROLLMENT_GRANT`).
  - Only a single ungranted bootstrap enrollment is permitted when the workspace has **zero** trusted devices AND `device_label = 'مهران'`.
- **Worker & Express Auth API Changes**:
  - New endpoint `POST /api/supabase/auth/device/enrollment-grant`: requires authenticated `admin` (`مهران`) session + `X-Requested-With: HolooApex`; mints short-lived single-use `hgrant_...` grant token stored hashed (`SHA-256`) in `holoo_apex_enrollment_grants`.
  - `POST /api/supabase/auth/device/login`: enforces `enrollmentGrantToken` / admin grant checks via `rpc/holoo_enroll_trusted_device` for non-admin labels or post-bootstrap enrollments (blocking shared `DEVICE_ENROLLMENT_SECRET` privilege bypass).
  - Single-record Express routes (`PUT`/`DELETE /api/supabase/accounting/records/:collection/:recordId`) now enforce `ADMIN_ROLE_REQUIRED` on `rbacOperators` mutations and `IMMUTABLE_AUDIT_LOG` on `auditLogs` deletes, matching `/transactions` and Cloudflare Worker parity.

### 2.6 Tooling, ESLint & Lockfile Hygiene (`package.json`, `package-lock.json`, `eslint.config.mjs`, `.github/workflows/ci.yml`)
- Added `tests/autonomous-deep-erp-audit-regression.test.ts` to `npm test`.
- Added standalone ESLint v10 flat configuration (`/eslint.config.mjs`) and `"lint:eslint": "eslint worker/index.js eslint.config.mjs"` script (plus CI workflow integration), fixing 8 ESLint errors in `worker/index.js`.
- Generated deterministic `package-lock.json` containing zero Firebase packages.

---

## 3. Database Assumptions & Execution Prerequisites
1. **Unapplied Migrations**: Neither `supabase/migrations/202611300014_device_rbac_and_inventory_guards.sql` nor `supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql` has been executed against any live Supabase database in this offline environment.
2. **Required Execution Order**: Apply `202611300001` through `202611300015` sequentially on Supabase PostgreSQL before deploying the updated `worker/index.js` / `server.ts`.
3. **Bootstrap Assumption**: When onboarding a clean workspace, device `'مهران'` (`admin`) must enroll first; `'احسان'` (`accountant`) and `'مغازه'` (`store_clerk`) must enroll using single-use `hgrant_...` tokens issued by `'مهران'`. Existing already-active trusted devices in `holoo_apex_trusted_devices` continue authenticating with their existing `deviceSecret` hash (and trigger in `0014` preserves/aligns their roles safely without deleting rows).

---

## 4. Backward-Compatibility Risks & Unresolved Issues
1. **P2P Protocol Break**: Peers running older `mtag_`/`mmac2_` message authentication will fail WebCrypto HMAC verification (`htag2_`/`hmac2_`). Upgrade all 3 devices together.
2. **Legacy Browser Storage Deprecation**: Browsers/WebViews lacking IndexedDB or WebCrypto AES-GCM key wrapping will throw `DeviceSecureKeystoreError` instead of falling back to plaintext `localStorage`.
3. **Strict Safe-Integer Range (`MAX_SAFE_INTEGER`)**: Monetary totals exceeding `9,007,199,254,740,991` IRR or fractional Rial values throw `IrrBoundaryError` explicitly; multi-quadrillion IRR ledgers would require full end-to-end string/BigInt serialization across DB, API, IndexedDB, exports, and React state.
4. **IndexedDB Plaintext at Rest**: Client IndexedDB stores (`operationalDb.ts` and `localFolderDexieDb.ts`) still persist accounting records in plaintext on local disk (device secrets, offline backups, and P2P payloads are encrypted). Full-disk OS encryption or client-side IDB encryption remains a product security decision.
5. **Lockfile & Transitive Advisory Hygiene**: `bun.lock` still exists alongside `package-lock.json` (recommended to remove `bun.lock` if the repo standardizes purely on `npm ci`); transitive `vite-plugin-pwa`/`workbox-build` dependencies report pre-existing `npm audit` advisories (`glob`, `minimatch`, `cross-spawn`).
6. **Live Verification Pending**: Real Supabase SQL migration execution, Cloudflare Worker staging deployment, 3-device live TLS smoke testing, and real Chromium/Android PWA visual/hardware verification remain unexecuted in this container environment.
