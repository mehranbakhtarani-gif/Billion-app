# Test & Build Verification Report (`TEST_VERIFICATION_REPORT.md`)

- **Authoritative Repository**: `https://github.com/mehranbakhtarani-gif/Billion-app` (`mehranbakhtarani-gif/Billion-app`)
- **Latest Verified `main` Commit**: `97448a95142ff6327f3cbc01cdb889a49d400a64` (`2026-12-03T12:08:55Z` — documentation & manifest metadata update; identical 294-blob tracked tree to prior baseline `91071c17`)
- **Prior Verification & Manifest Baseline Commit (`MANIFEST.json` `baseCommit`)**: `91071c17fc68f4bc1fd3e2dc563e813ac818e708` (`2026-12-03T11:48:39Z` — source/code/lockfile/ZIP snapshot baseline whose 294-blob Git tree seeded `MANIFEST.json`)
- **Timestamp (Container Local)**: `2026-12-03`
- **Verification Runtimes (Explicitly Separated)**:
  - **GitHub Actions CI & Pages (`ubuntu-latest`)**: **Node.js `24.12.0` / npm `11.6.2`** — verified live on latest commit `97448a95142ff6327f3cbc01cdb889a49d400a64` via CI Run [`47102770235`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47102770235) and Pages Run [`47102770311`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47102770311) (and previously on baseline commit `91071c17fc68f4bc1fd3e2dc563e813ac818e708` via CI Run [`47099502471`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47099502471) and Pages Run [`47099502589`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47099502589)).
  - **Local Container (`/app/applet`)**: **Node.js `v22.23.5` / npm `10.9.9`** (emits `EBADENGINE` warning on `html2canvas-pro@2.6.6` requesting `node >=24.0.0` whenever `npm ci` runs locally).
  - **Separate Earlier Ephemeral Local Run (Node `v24.12.0` / npm `11.6.2`)**: Conducted strictly as an isolated prior step before commit `91071c17` to reproduce CI Run `47094009458`, regenerate `package-lock.json`, and run `npm ci` / `lint` / `lint:eslint` / `test` / `build` locally before removing the temporary `/tmp/node24` binary.
- **Workspace Git State**: No `.git` directory exists in `/app/applet` (`git status` exits `128: fatal: not a git repository`; see `PATCH_STATUS.txt`). No branch was created/switched and no commit, push, deploy, or live migration was performed from this container.
- **Final Release Status**: **`NOT PRODUCTION READY`** *(CI and GitHub Pages success alone do NOT authorize Production readiness).*

---

## 1. Verified GitHub Actions Runs on `main` (`97448a9` Latest & `91071c17` Prior Baseline)

| Commit (`main`) | Workflow | Run ID | Job(s) | Environment | Conclusion | Verified Steps |
|---|---|---|---|---|---|---|
| **`97448a95142ff6327f3cbc01cdb889a49d400a64`** *(Latest)* | **CI** (`.github/workflows/ci.yml`) | [`47102770235`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47102770235) | `verify` (`144240531333`) | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | **SUCCESS** (`12:09:02Z`–`12:09:45Z`) | Checkout, Setup Node.js, `npm ci --no-audit --no-fund`, TypeScript, ESLint, `npm test`, Production build, `verify-delivery-manifest.mjs` — all **9/9** steps passed |
| **`97448a95142ff6327f3cbc01cdb889a49d400a64`** *(Latest)* | **Deploy PWA to GitHub Pages** (`.github/workflows/pages.yml`) | [`47102770311`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47102770311) | `build` (`144240531557`), `deploy` (`144240767060`) | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | **SUCCESS** (`12:09:02Z`–`12:09:39Z`) | Checkout, Setup Node.js, `npm install`, Build PWA, Setup GitHub Pages, Upload artifact, Deploy to GitHub Pages — all steps passed |
| `91071c17fc68f4bc1fd3e2dc563e813ac818e708` *(Prior Baseline)* | **CI** (`.github/workflows/ci.yml`) | [`47099502471`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47099502471) | `verify` (`144229216713`) | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | **SUCCESS** (`11:48:45Z`–`11:49:26Z`) | All **9/9** steps passed (initial green baseline after lockfile + manifest fixes) |
| `91071c17fc68f4bc1fd3e2dc563e813ac818e708` *(Prior Baseline)* | **Deploy PWA to GitHub Pages** (`.github/workflows/pages.yml`) | [`47099502589`](https://github.com/mehranbakhtarani-gif/Billion-app/actions/runs/47099502589) | `build` (`144229217062`), `deploy` (`144229439994`) | `ubuntu-latest`, Node `24.12.0` / npm `11.6.2` | **SUCCESS** (`11:48:45Z`–`11:49:23Z`) | `build` + `deploy` jobs passed |

### Prior CI Failure Trace (Resolved in `91071c17fc68f4bc1fd3e2dc563e813ac818e708`)
1. **Run `47094009458` (Commit `6f39f8694066ae42709de95836d522b99184577a`) — `Install dependencies` failed**: Prior `package-lock.json` (`177,028` bytes) lacked `resolved`/`integrity` entries and cross-platform `optionalDependencies`, causing `npm ci` under npm `11.6.2` (Node `24.12.0`) to exit `1` (`EUSAGE`). Resolved by regenerating `package-lock.json` (`361,289` bytes; `720` `registry.npmjs.org` entries with SHA-512 `integrity` + `6` `inBundle: true` entries + `134` optional entries) without altering `package.json`.
2. **Run `47098378586` (Commit `38dcdec6a441b0c44b8425e10d34b46180907cc0`) — `Verify delivery manifest` failed**: Step 9 failed because `MANIFEST.json` and `SHA256SUMS.txt` included 3 local-only/gitignored files (`bun.lock`, `dev-dist/sw.js`, `dev-dist/workbox-0791036e.js`). Resolved by hardening `scripts/verify-delivery-manifest.mjs` (`forbiddenPatterns`) and regenerating `MANIFEST.json`/`SHA256SUMS.txt` strictly from the Git-tracked tree — confirmed green in Run `47099502471`.

---

## 2. Manifest, SHA256SUMS & Git-Tracked File Count Reconciliation (`91071c17` Baseline & `97448a9` Latest)

Verified directly from GitHub Git Tree API (`91071c17fc68f4bc1fd3e2dc563e813ac818e708` and `97448a95142ff6327f3cbc01cdb889a49d400a64`, both `truncated: false`) and `scripts/verify-delivery-manifest.mjs`:
- **Meaning of `"baseCommit"` in `MANIFEST.json`**: `"baseCommit": "91071c17fc68f4bc1fd3e2dc563e813ac818e708"` records the **manifest-inventory baseline commit** whose `294`-blob Git-tracked tree seeded `MANIFEST.json` (and is not checked by `scripts/verify-delivery-manifest.mjs` or any test). Commit `97448a95142ff6327f3cbc01cdb889a49d400a64` modified only the 4 documentation reports + `MANIFEST.json` + `SHA256SUMS.txt` while keeping the exact same `294`-blob tracked file set (`290` manifest files, `291` `SHA256SUMS.txt` entries).
- **Git-tracked blobs in `91071c17` & `97448a9`**: **`294`** files.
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
