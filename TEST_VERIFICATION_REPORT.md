# Test & Build Verification Report (`TEST_VERIFICATION_REPORT.md`)

- **Authoritative Repository**: `https://github.com/mehranbakhtarani-gif/Billion-app` (`mehranbakhtarani-gif/Billion-app`)
- **Latest independently CI-verified `main` commit before this documentation correction**: `ab448eef0a4332cd06c4773c6f9e95615d0c7435` (`2026-12-03T12:24:01Z`; CI Run `47105232063` and Pages Run `47105232010` both succeeded on this commit. This correction is documentation/manifest-only; its own workflow results must be assessed after the commit is created.)
- **Manifest Path-Inventory Baseline (`MANIFEST.json` `baseCommit`)**: `91071c17fc68f4bc1fd3e2dc563e813ac818e708` (`2026-12-03T11:48:39Z`; baseline for the original 294 tracked paths, not a claim that later file contents or Git blob IDs remained unchanged.)
- **Timestamp (Container Local)**: `2026-12-03`
- **Verification Runtimes (Explicitly Separated)**:
  - **GitHub Actions CI & Pages (`ubuntu-latest`)**: **Node.js `24.12.0` / npm `11.6.2`** — commit `ab448eef0a4332cd06c4773c6f9e95615d0c7435` passed CI Run [`47105232063`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47105232063) (TypeScript, ESLint, tests, production build, manifest/checksum verification all passed) and Pages Run [`47105232010`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47105232010) (`build` and `deploy` succeeded); prior verified commits: `97448a9` (CI `47102770235`, Pages `47102770311`) and `91071c17` (CI `47099502471`, Pages `47099502589`).
  - **Local Container (`/app/applet`)**: **Node.js `v22.23.5` / npm `10.9.9`** (emits `EBADENGINE` warning on `html2canvas-pro@2.6.6` requesting `node >=24.0.0` whenever `npm ci` runs locally).
  - **Separate Earlier Ephemeral Local Run (Node `v24.12.0` / npm `11.6.2`)**: Conducted strictly as an isolated prior step before commit `91071c17` to reproduce CI Run `47094009458`, regenerate `package-lock.json`, and run `npm ci` / `lint` / `lint:eslint` / `test` / `build` locally before removing the temporary `/tmp/node24` binary.
- **Workspace Git State**: No `.git` directory exists in the local `/app/applet` container (`git status` exits `128`); therefore local Git status/diff cannot establish workspace state. Repository history and `main` are checked independently through GitHub. No branch was created or switched. The current correction is committed directly to the existing `main` branch; no deployment or live migration is included.
- **Final Release Status**: **`NOT PRODUCTION READY`** *(CI and GitHub Pages success alone do NOT authorize Production readiness).*

---

## 1. Verified GitHub Actions Runs on `main` (pre-correction head `ab448eef`; earlier verified commits `97448a9` and `91071c17`)

| Commit (`main`) | Workflow | Run ID | Job(s) | Environment | Conclusion | Verified Steps |
|---|---|---|---|---|---|---|
| **`ab448eef0a4332cd06c4773c6f9e95615d0c7435`** *(Latest verified before this correction)* | **CI** (`.github/workflows/ci.yml`) | [`47105232063`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47105232063) | `verify` | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | **SUCCESS** (`12:24:04Z`–`12:24:48Z`) | Checkout, setup, install, TypeScript, ESLint, test suite, production build, manifest and SHA-256 verification — all functional checks passed |
| **`ab448eef0a4332cd06c4773c6f9e95615d0c7435`** *(Latest verified before this correction)* | **Deploy PWA to GitHub Pages** (`.github/workflows/pages.yml`) | [`47105232010`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47105232010) | `build`, `deploy` | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | **SUCCESS** (`12:24:04Z`–`12:24:52Z`) | PWA build, artifact upload, and GitHub Pages deployment succeeded |
| `97448a95142ff6327f3cbc01cdb889a49d400a64` *(Earlier verified)* | **CI** (`.github/workflows/ci.yml`) | [`47102770235`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47102770235) | `verify` | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | **SUCCESS** | All **9/9** steps passed |
| `97448a95142ff6327f3cbc01cdb889a49d400a64` *(Earlier verified)* | **Deploy PWA to GitHub Pages** (`.github/workflows/pages.yml`) | [`47102770311`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47102770311) | `build`, `deploy` | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | **SUCCESS** | Both jobs passed |
| `91071c17fc68f4bc1fd3e2dc563e813ac818e708` *(Prior Baseline)* | **CI** (`.github/workflows/ci.yml`) | [`47099502471`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47099502471) | `verify` (`144229216713`) | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | **SUCCESS** (`11:48:45Z`–`11:49:26Z`) | All **9/9** steps passed (initial green baseline after lockfile + manifest fixes) |
| `91071c17fc68f4bc1fd3e2dc563e813ac818e708` *(Prior Baseline)* | **Deploy PWA to GitHub Pages** (`.github/workflows/pages.yml`) | [`47099502589`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47099502589) | `build` (`144229217062`), `deploy` (`144229439994`) | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | **SUCCESS** (`11:48:45Z`–`11:49:23Z`) | `build` + `deploy` jobs passed |

### Prior CI Failure Trace (Resolved in `91071c17fc68f4bc1fd3e2dc563e813ac818e708`)
1. **Run `47094009458` (Commit `6f39f8694066ae42709de95836d522b99184577a`) — `Install dependencies` failed**: Prior `package-lock.json` (`177,028` bytes) lacked `resolved`/`integrity` entries and cross-platform `optionalDependencies`, causing `npm ci` under npm `11.6.2` (Node `24.12.0`) to exit `1` (`EUSAGE`). Resolved by regenerating `package-lock.json` (`361,289` bytes; `720` `registry.npmjs.org` entries with SHA-512 `integrity` + `6` `inBundle: true` entries + `134` optional entries) without altering `package.json`.
2. **Run `47098378586` (Commit `38dcdec6a441b0c44b8425e10d34b46180907cc0`) — `Verify delivery manifest` failed**: Step 9 failed because `MANIFEST.json` and `SHA256SUMS.txt` included 3 local-only/gitignored files (`bun.lock`, `dev-dist/sw.js`, `dev-dist/workbox-0791036e.js`). Resolved by hardening `scripts/verify-delivery-manifest.mjs` (`forbiddenPatterns`) and regenerating `MANIFEST.json`/`SHA256SUMS.txt` strictly from the Git-tracked tree — confirmed green in Run `47099502471`.

---

## 2. Manifest, SHA256SUMS & Git-Tracked Path Count Reconciliation (`91071c17` Baseline & `ab448eef` Current Pre-Correction Head)

A recursive Git Tree API comparison of `91071c17fc68f4bc1fd3e2dc563e813ac818e708` and `ab448eef0a4332cd06c4773c6f9e95615d0c7435` returned `truncated: false` for both trees:
- **Tracked path set**: both commits contain exactly `294` tracked file paths; there are no added or removed paths.
- **Content/blob changes**: six tracked paths have different Git blob IDs/content: the four documentation reports, `MANIFEST.json`, and `SHA256SUMS.txt`. Therefore, these commits do **not** have identical Git blobs; only their tracked path sets are identical.
- **Meaning of `"baseCommit"`**: `91071c17fc68f4bc1fd3e2dc563e813ac818e708` is retained as the original manifest path-inventory baseline, not as a claim that all current file contents match that commit. No script or test depends on this field.
- **Manifest membership cross-check**: the 290 paths listed in `MANIFEST.json` all exist in the current Git tree. The only four tracked paths omitted from the manifest are `MANIFEST.json`, `SHA256SUMS.txt`, `billion-app-erp-hardening-delivery.zip`, and `holo-erp-hardening-delivery-v3.zip`.
- **Verifier boundary**: `scripts/verify-delivery-manifest.mjs` validates manifest-listed files and checksums; it does not independently compare the complete manifest path list against the Git tree. The Git Tree API membership comparison above is a separate check.
- **Exact counts**: Git tree `294` paths; `MANIFEST.json` `290` entries; `SHA256SUMS.txt` `291` entries (`290` manifest files + `MANIFEST.json`).
- **Intentionally excluded from `MANIFEST.json` (`4` files)**:
  1. `MANIFEST.json` — cannot embed its own SHA-256 hash; hashed instead inside `SHA256SUMS.txt` (enforced by `scripts/verify-delivery-manifest.mjs` lines 156–158 and 166–170).
  2. `SHA256SUMS.txt` — outer checksum ledger itself (cannot self-hash).
  3. `billion-app-erp-hardening-delivery.zip` — explicitly forbidden by `forbiddenPatterns` (`/\.zip$/i`, line 75) to avoid nested archives.
  4. `holo-erp-hardening-delivery-v3.zip` — legacy `.zip` artifact still tracked in `main`, also forbidden by `/\.zip$/i`.
- **Resulting exact counts**:
  - `MANIFEST.json`: **`290`** files (`294 - 4 = 290`; `inManifestButNotGit: []`).
  - `SHA256SUMS.txt`: **`291`** entries (`290` manifest files + `MANIFEST.json` itself).
- **Local-only files excluded**: `bun.lock`, `dev-dist/sw.js`, `dev-dist/workbox-0791036e.js` exist only in `/app/applet`, are absent from Git commit `91071c17`, and are rejected by `scripts/verify-delivery-manifest.mjs`.

---

## 3. Verification Scopes & Exact Local Command Results

### 3.1 Local Container Runtime (`Node.js v22.23.5` / `npm 10.9.9`)

| # | Command | Scope | Exit Code | Observed Result |
|---|---|---|---|---|
| 1 | `npm ci --no-audit --no-fund` | Local `91071c17` baseline | `0` | `added 618 packages in 14s` (`EBADENGINE` warning on `html2canvas-pro@2.6.6` requesting `node >=24.0.0`) |
| 2 | `npm run lint` (`tsc --noEmit`) | Local `91071c17` baseline | `0` | `0` TypeScript errors |
| 3 | `npm run lint:eslint` | Local `91071c17` baseline | `0` | `0` errors, `0` warnings |
| 4 | `npm test` (37 test files) | Local `91071c17` baseline | `0` | **37/37** suites passed (`293` lines; includes `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts`) |
| 5 | `npm run build` (`vite build`) | Local `91071c17` baseline | `0` | Built in `2.08s`; PWA v2.0.0 (`113` precache entries, `11360.95 KiB`) |
| 6 | `node scripts/verify-delivery-manifest.mjs .` | Current Workspace (post report update) | `0` | Verified `290` manifest files & `291` `SHA256SUMS.txt` entries on disk after regenerating `MANIFEST.json` & `SHA256SUMS.txt` |
| 7 | `sha256sum -c SHA256SUMS.txt` | Current Workspace (post report update) | `0` | All `291` checksums matched on disk |

### 3.2 Distinction Between Workspace vs. Extracted ZIP vs. Standalone ZIP SHA-256
1. **Workspace Manifest & Checksum Verification (`EXECUTED`)**: `node scripts/verify-delivery-manifest.mjs .` and `sha256sum -c SHA256SUMS.txt` executed directly on `/app/applet` after regenerating `MANIFEST.json` and `SHA256SUMS.txt` for this documentation update.
2. **Extracted ZIP File Verification (`NOT RE-EXECUTED` for post-`91071c17` report edits)**: `billion-app-erp-hardening-delivery.zip` was intentionally **NOT modified** during this report-only pass (strictly outside the 4-report + manifest/checksums scope); therefore it still reflects the pre-update `91071c17` snapshot (whose extraction + `sha256sum -c` was verified only for commit `91071c17`).
3. **Standalone ZIP Archive SHA-256 (`SEPARATE FROM SHA256SUMS.txt`)**: `.zip` files are deliberately excluded from `MANIFEST.json` and `SHA256SUMS.txt` (`/\.zip$/i`). Any independent SHA-256 of `billion-app-erp-hardening-delivery.zip` applies only to the `91071c17` archive (`bca275af64e86b18f1dd829e6bf045f7abd24301957aaa0b0a82ca4141e73764`) until a new archive is explicitly requested.

---

## 4. Scope Boundary: Verified vs. `NOT EXECUTED`

### Verified
- **GitHub Actions CI (`47102770235` on latest `97448a9`; prior baseline `47099502471` on `91071c17`)** (`ubuntu-latest`, Node `24.12.0` / npm `11.6.2`): `npm ci --no-audit --no-fund`, TypeScript, ESLint, 37 automated test suites, Vite/PWA production build, and `verify-delivery-manifest.mjs`.
- **GitHub Actions Pages (`47102770311` on latest `97448a9`; prior baseline `47099502589` on `91071c17`)** (`ubuntu-latest`, Node `24.12.0` / npm `11.6.2`): `build` and `deploy` jobs succeeded.
- **Automated Unit / Contract / In-Process Harness Suites**: Real Node.js WebCrypto tests for P2P Mesh v3, pure unit tests for safe-integer IRR boundaries, in-process simulated Cloudflare Worker + PostgreSQL RPC RBAC/bootstrap tests, and mock IndexedDB/Dexie fail-closed outbox archival tests.

### `NOT EXECUTED` (Mandatory Staging & Operational Gates Before Production)
1. **Live Supabase PostgreSQL Migrations (`NOT EXECUTED`)**: `supabase/migrations/202611300001`–`202611300015` (especially `0014` and `0015`) have NOT been applied or tested on a live Supabase PostgreSQL instance.
2. **Live Out-of-Band First-Admin Bootstrap (`NOT EXECUTED`)**: `public.holoo_provision_workspace_bootstrap_grant(...)` and live device enrollment have NOT been tested against live Supabase Auth/RPCs.
3. **Live Cloudflare Worker Staging Deployment & Negative RBAC Tests (`NOT EXECUTED`)**: `worker/index.js` has NOT been deployed to Cloudflare Workers Staging or tested over real HTTPS requests.
4. **Real 3-Physical-Device E2E Testing (`NOT EXECUTED`)**: Concurrent offline/online sync, conflict resolution, safe remote restore, and P2P Mesh v3 sync across 3 physical devices (`مهران`, `احسان`, `مغازه`) have NOT been executed.
5. **Real Browser / Android PWA Visual & Accessibility QA (`NOT EXECUTED`)**: Live Chromium/Android rendering, RTL layout, and service-worker update lifecycle on real devices have NOT been executed.
