# Test & Build Verification Report (`TEST_VERIFICATION_REPORT.md`)

- **Timestamp (Container Local)**: `2026-12-02`
- **Container Runtime**: Linux x86_64 — **Node.js `v22.23.5`**, **npm `10.9.9`**
  - *Explicit Disclosure*: Node.js `24.12.0` is **not installed** in this container environment. Running `npm ci` on `v22.23.5` emits an `EBADENGINE` warning for `html2canvas-pro@2.6.6` (`required: { node: '>=24.0.0' }`), while completing cleanly with exit code `0`.
- **Workspace Git State**: No `.git` directory exists in `/app/applet` (see `PATCH_STATUS.txt`).

---

## 1. Exact Commands Executed & Observed Exit Codes

| # | Command | Exit Code | Key Output Summary |
|---|---|---|---|
| 1 | `node -v && npm -v` | `0` | `v22.23.5`, `10.9.9` |
| 2 | `npm ci` | `0` | `added 613 packages, and audited 620 packages in 17s` (`5 vulnerabilities: 4 moderate, 1 high`; `EBADENGINE` warning on `html2canvas-pro@2.6.6`) |
| 3 | `npm run lint` (`tsc --noEmit`) | `0` | `0` TypeScript errors across all `src/`, `server.ts`, and `tests/` files |
| 4 | `npm run lint:eslint` (`eslint worker/index.js eslint.config.mjs`) | `0` | `0` errors, `0` warnings |
| 5 | `npm test` (37 test files) | `0` | **37/37 test suites PASSED** (including new `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` Parts 1–5) |
| 6 | `npm run build` (`vite build`) | `0` | Built in `1.99s`; PWA v2.0.0 generated `dist/sw.js` + `dist/workbox-0791036e.js` (`113` precache entries, `11360.49 KiB`) |

---

## 2. Scope Boundary: What Was Verified vs. NOT Executed

### Verified in This Environment (Real Local Execution)
- Static TypeScript compilation (`tsc --noEmit`) across the full codebase + all 37 test suites.
- ESLint flat-config validation of `worker/index.js` and `eslint.config.mjs`.
- Production Vite + Workbox PWA bundle generation (`dist/`).
- Real Node.js WebCrypto (`crypto.subtle` / `crypto.getRandomValues`) tests for P2P Mesh v3 (`htag3_` / `hmac3_`, PBKDF2-SHA256 + HKDF-SHA256, AES-256-GCM workspace isolation, weak passphrase rejection, delimiter collision resistance, fail-closed missing WebCrypto).
- Pure unit tests for safe-integer IRR boundary enforcement across `moneyMath`, `accountingEngine`, `enterpriseAccounting`, `inventoryCostingEngine`, `sandboxEngine`, and `iranStatutoryParams`.
- In-process simulated Cloudflare Worker + PostgreSQL RPC harness tests verifying:
  - Exhaustive 3-role × 16-collection RBAC matrix (`read`, `upsert`, `delete`, single-record `GET`/`PUT`/`DELETE`), 13 sensitive endpoints, and `/changes` role filtering.
  - Out-of-band `initial_admin_bootstrap` enrollment, `SHARED_BOOTSTRAP_SECRET_DISABLED`, `BOOTSTRAP_DEVICE_MISMATCH`, expiry, concurrent bootstrap anti-race, and token replay rejection.
  - 3-device Scenarios A–J, optimistic concurrency (`409 VERSION_CONFLICT`), voucher sequence resequencing (`409 VOUCHER_SEQUENCE_CONFLICT`), and idempotent retries.
- In-process mock IndexedDB & Dexie tests verifying fail-closed outbox archival (`OUTBOX_ARCHIVE_IDB_UNAVAILABLE`, `OUTBOX_ARCHIVE_TX_FAILED`, `OUTBOX_ARCHIVE_INCOMPLETE`) and backup/archive preservation on `REMOTE_IMPORT_FAILED`.

### NOT Executed in This Environment (Mandatory Staging Gates)
1. **Live Supabase PostgreSQL Migration Execution**: `supabase/migrations/202611300014_*.sql` and `202611300015_*.sql` were verified syntactically/contractually, NOT executed against a live PostgreSQL instance.
2. **Live Cloudflare Worker Deployment & Staging Network Tests**: Not deployed; no live Cloudflare secrets or endpoints were touched.
3. **Real 3-Physical-Device E2E Testing**: Not executed (requires 3 physical devices / browsers against staging Supabase + Worker + WebRTC P2P).
4. **Real Browser / Playwright Visual & Accessibility QA**: No Chromium/Playwright binary exists in this container.
5. **Node.js `24.12.0` Verification**: Must be executed in the target GitHub Actions CI runner.
