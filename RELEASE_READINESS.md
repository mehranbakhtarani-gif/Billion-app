# Six-workstream audit update — 2026-12-07

The consolidated six-workstream status, current evidence and remaining release gates are maintained in [docs/SIX_WORKSTREAM_AUDIT_STATUS_2026-12-07.md](docs/SIX_WORKSTREAM_AUDIT_STATUS_2026-12-07.md).

- The private synthetic validation schema's two restore-event foreign keys are now covered by `billion_validation.restore_events(workspace_id, snapshot_id)`; the Supabase Performance Advisor reports zero unindexed-FK findings. The migration is `20261207152712_billion_validation_restore_event_fk_indexes`.
- Current live migration history has 63 entries versus 26 tracked SQL migration files. Exact version identifiers do not reconcile except for the newly added synthetic index migration. This is not safe to auto-repair; a per-migration SQL/source lineage review is required.
- The Security Advisor's single authenticated SECURITY DEFINER RPC warning remains open for manual authorization review.
- Draft PR #51 remains unmerged; its stated validation does not include real-browser QA.
- Production remains **NOT PRODUCTION READY**. The Worker canary remains v35 1% / v30 99%; no production accounting data was mutated.

---

# Latest isolated Worker verification — 2026-12-07

- The isolated validation path was completed end-to-end using the dedicated `billion_validation_executor` database role (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`), a narrowly scoped `SECURITY DEFINER` RPC, a token-gated Supabase Edge Function, and a separate Cloudflare Worker named `billion-validation-worker`. No direct database login, Hyperdrive connection, or Production Worker binding was created; the existing `service_role` key remained inside the Supabase Edge Function environment.
- GitHub Actions smoke run **47852765892** passed from an external hosted runner: Worker health returned HTTP 200; the one-time synthetic validation returned HTTP 200; all six checks passed (workspace/device insert, duplicate operation rejection, same-workspace restore acceptance, cross-workspace restore rejection, fixture cleanup, and one-time token consumption); fixture rows remaining: **0**.
- The Worker `scryptSync` compatibility probe matched the known reference digest. The reported duration was 0 ms at the timer's resolution; this does not establish an exact CPU cost or prove the Cloudflare plan's CPU allowance.
- The sequential replay request was rejected with HTTP 502, confirming that the one-time token could not be reused. Post-check confirmed **zero** synthetic fixture rows and **zero** token rows.
- After the successful test, the temporary Cloudflare secret binding was deleted, the validation Worker `workers.dev` subdomain was disabled, and Supabase Edge Function JWT verification was restored to `true`. The validation Worker script remains deployed but is not publicly routable. The temporary smoke workflow was removed after use; regression tests remain in the standard test suite.
- CI run **47852766136** passed, including TypeScript, ESLint, all tests, production build, and manifest/checksum verification. GitHub Pages build/deploy run **47852766056** passed. CI's manifest refresh produced follow-up main commit `d8a0c7975d3d8ae642fc7b48ea6743f3253cabe4`.
- The Production Worker `holoo-apex-api` was not modified; the canary remains v35 **1%** / v30 **99%**.

**Release status remains `NOT PRODUCTION READY`.** The isolated synthetic integration does not replace live Production setup/login/sync/restore acceptance. The five-argument `billion_apply_record_batch` Security Advisor warning, migration-history drift, physical three-device/browser acceptance, statutory-accounting review, legal/privacy/support decisions, Cloudflare MFA enforcement, and final release approval remain open. No Production POST workflow or business-data mutation was run.

---

> **Cloudflare Preview checkpoint — 2026-12-07 (historical):** The isolated Preview `main-readonly-validation` returned HTTP 200 on `/api/health`; it had no production Supabase binding. Preview URLs are public; do not submit credentials or real business data. This checkpoint predates the controlled Production canary below.

> **Earlier controlled verification — 2026-12-07:** The approved safe audit scope is complete (**100%**); all source changes were applied directly on `main`. CI run **47850472774** and GitHub Pages build/deploy run **47850472924** passed on source commit `8d473ff229936d5f039b44890517cd5be7f6d984`. CI refreshed `MANIFEST.json` and `SHA256SUMS.txt`, producing follow-up commit `7a7dfedbdfbba93ecda048572708667f7b1f56d0`. The synthetic Worker integration now uses a dedicated `billion_validation_executor` database role (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, no database/role creation privileges), a pinned-search-path `SECURITY DEFINER` RPC executable only by `service_role`, a token-gated Supabase Edge Function, and a separate Cloudflare validation Worker. A one-time HTTP POST completed end-to-end through the Worker → Edge Function → PostgREST RPC → private synthetic schema and returned HTTP 200. All six synthetic checks passed: workspace/device insertion, duplicate operation rejection, same-workspace restore acceptance, cross-workspace restore rejection, fixture cleanup, and one-time token consumption. Every fixture table and the token table ended with **zero rows**. Three `scryptSync` derivations completed on the validation Worker and matched the known reference output; the Worker timer reported 0 ms, below its measurable resolution, so exact CPU duration and account plan tier remain unproven. The temporary `pg_net` extension was removed; the one-time Cloudflare secret was deleted, the validation Worker subdomain disabled, and Edge Function JWT verification re-enabled. The Production Worker was not modified; the canary remains v35 **1%** / v30 **99%**.
>
> **Release status remains `NOT PRODUCTION READY`.** The isolated synthetic RPC path is not a direct Postgres socket connection and does not replace live Production setup/login/sync/restore acceptance. The existing Security Advisor warning for the five-argument `billion_apply_record_batch` remains. Migration-history drift, physical three-device/browser acceptance, statutory-accounting review, legal/privacy/support decisions, Cloudflare MFA enforcement, and final release approval remain open. No Production POST workflow or business-data mutation was run.

---

> **Current audit update — 2026-12-06:** This document's earlier commit references, branch statements, and migration/device notes are historical. The current state is recorded in `MIGRATION_FIREBASE_TO_SUPABASE.md` under **Current verified state — 2026-12-06**. The project remains **NOT PRODUCTION READY**: the audit PR is draft, the deployed Worker still has the old local rate-limit fallback, only one active admin device is enrolled, and physical three-device E2E plus live Worker/RBAC/offline-restore tests remain outstanding. No production code, database migration, or deployment was changed by this audit.

# گواهی وضعیت آمادگی انتشار (`RELEASE_READINESS.md`)

- **مخزن مرجع پروژه:** `https://github.com/mehranbakhtarani-gif/Billion-app` (`mehranbakhtarani-gif/Billion-app`)
- **آخرین کامیت `main` که پیش از این اصلاح مستندات، CI و Pages روی آن موفق بودند:** `ab448eef0a4332cd06c4773c6f9e95615d0c7435` (`2026-12-03T12:24:01Z`؛ CI Run `47105232063` و Pages Run `47105232010` هر دو موفق). این اصلاح فقط مستندات و فایل‌های Manifest/Checksum را تغییر می‌دهد و باید جداگانه در Actions اعتبارسنجی شود.
- **کامیت مبنای اولیه فهرست مسیرهای Manifest (`baseCommit`):** `91071c17fc68f4bc1fd3e2dc563e813ac818e708`؛ این فیلد فقط مبنای تاریخی فهرست مسیرهاست، نه ادعای یکسان‌بودن محتوای فایل‌ها یا Git Blob IDها.
- **وضعیت مخزن Git محلی:** پوشه `.git` در `/app/applet` وجود ندارد و بنابراین وضعیت/تغییرات محلی از آن کانتینر قابل اثبات نیست. وضعیت واقعی شاخه `main` از GitHub بررسی می‌شود؛ هیچ شاخه جدیدی ساخته یا انتخاب نشده است. استقرار و مهاجرت زنده خارج از محدوده این اصلاح‌اند.
- **تفکیک دقیق محیط‌های Node.js / npm:**
  - **GitHub Actions CI و Pages (`ubuntu-latest`):** اجرای زنده روی **Node.js `24.12.0` / npm `11.6.2`**:
    - آخرین کامیت تأییدشده پیش از این اصلاح (`ab448eef`): CI شماره **`47105232063`** (TypeScript، ESLint، تست‌ها، Build و Manifest/SHA-256 همگی موفق) و GitHub Pages شماره **`47105232010`** (`build` و `deploy` موفق).
    - کامیت قبلی (`97448a9`): CI شماره **`47102770235`** و Pages شماره **`47102770311`** (هر دو موفق).
    - مبنای اولیه (`91071c17`): CI شماره **`47099502471`** و Pages شماره **`47099502589`** (هر دو موفق).
  - **کانتینر محلی (`/app/applet`):** **Node.js `v22.23.5` / npm `10.9.9`** (هنگام اجرای `npm ci` هشدار `EBADENGINE` برای `html2canvas-pro@2.6.6` با شرط `node >=24.0.0` صادر می‌شود).
  - **اجرای جداگانه پیشین با Node `v24.12.0` / npm `11.6.2`:** صرفاً یک اجرای موقت جداگانه پیش از کامیت `91071c17` برای بازتولید `package-lock.json` و بررسی پیش از Push بود.
- **یکپارچگی تحویل:** `MANIFEST.json` شامل ۲۹۰ مسیر و `SHA256SUMS.txt` شامل ۲۹۱ ورودی است. بررسی مستقل Git Tree API تأیید کرد هر ۲۹۰ مسیر Manifest در Git وجود دارند و فقط چهار مسیر `MANIFEST.json`، `SHA256SUMS.txt` و دو ZIP از Manifest مستثنا هستند. اسکریپت verifier به‌تنهایی عضویت تمام مسیرها در Git Tree را بررسی نمی‌کند؛ این تطبیق مسیرها جداگانه انجام شده است. فیلد `baseCommit` همچنان `91071c17` و صرفاً مبنای اولیه فهرست مسیرهاست. ZIP اصلی بازسازی یا دست‌کاری نشده و همچنان Snapshot قدیمی `91071c17` است.
- **وضعیت رسمی فعلی:** **`NOT PRODUCTION READY`** *(موفقیت CI و GitHub Pages به‌تنهایی مجوز اعلام آمادگی Production نیست).*

> **تأکید صریح:** CI (`47105232063`) و GitHub Pages (`47105232010`) روی کامیت پیشین `ab448eef` موفق بوده‌اند؛ با این حال این پروژه همچنان **`NOT PRODUCTION READY`** است تا مهاجرت‌های زنده Supabase (`0001` تا `0015`)، Bootstrap واقعی، استقرار Worker در Staging، E2E سه دستگاه فیزیکی و QA مرورگر واقعی انجام و مستند شوند. موفقیت CI/Pages جایگزین این گیت‌های عملیاتی نیست.

---

## ۱. ماتریس کنترل‌های راستی‌آزمایی‌شده

| ردیف | معیار فنی | وضعیت | محیط اجرا و دامنه شواهد |
| :---: | :--- | :---: | :--- |
| ۱ | اجرای زنده GitHub Actions CI (`47105232063` روی `ab448eef`؛ قبلی `47102770235` روی `97448a9` و `47099502471` روی `91071c17`) | **PASS** | GitHub Actions: job `verify` موفق؛ TypeScript، ESLint، تست‌ها، Production Build و Manifest/SHA-256 verification همگی passed |
| ۲ | اجرای زنده Build و Deploy در GitHub Pages (`47105232010` روی `ab448eef`؛ قبلی `47102770311` روی `97448a9` و `47099502589` روی `91071c17`) | **PASS** | GitHub Actions: هر دو job `build` و `deploy` موفق |
| ۳ | اجرای محلی (`npm ci --no-audit --no-fund`, `lint`, `lint:eslint`, `test`, `build`) | **PASS (Exit 0)** | کانتینر محلی (Node `v22.23.5` / npm `10.9.9` با هشدار `EBADENGINE` روی `html2canvas-pro`) — ۳۷/۳۷ مجموعه تست |
| ۴ | یکپارچگی Manifest و SHA-256 و تطبیق مسیرهای Git | **PASS (شواهد مجزا)** | ۲۹۰ مسیر Manifest و ۲۹۱ ورودی SHA-256؛ Git Tree API جداگانه تأیید کرده هر ۲۹۰ مسیر Track‌شده‌اند و چهار مسیر خارج از Manifest دقیقاً همان دو فایل کنترلی و دو ZIP هستند. ZIP بازسازی نشده است. |
| ۵ | یکسانی کامل RBAC سه‌نقشی × ۱۶ مجموعه (`worker/index.js`, `server.ts`, Migration `0015`) | **PASS (شبیه‌ساز + SQL)** | `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (Part 1) — تست زنده Staging هنوز **`NOT EXECUTED`** |
| ۶ | حذف کامل Bootstrap با رمز اشتراکی و Out-of-Band Bootstrap یک‌بارمصرف | **PASS (شبیه‌ساز + SQL)** | رد `SHARED_BOOTSTRAP_SECRET_DISABLED`، قفل `expected_device_id` و anti-race (Part 2) — تست زنده Supabase هنوز **`NOT EXECUTED`** |
| ۷ | امنیت رمزنگاری P2P Mesh v3 (`htag3_` / `hmac3_`, PBKDF2+HKDF, Workspace KDF, Canonical JSON) | **PASS (WebCrypto Node)** | رد رمز ضعیف، جداسازی فضای کاری/کلید و Fail-Closed (Part 3) — تست روی ۳ دستگاه فیزیکی هنوز **`NOT EXECUTED`** |
| ۸ | قفل عدد صحیح امن ریالی (`±MAX_SAFE_INTEGER`) در تمام موتورهای مالی | **PASS (تست واحد)** | `moneyMath`, `accountingEngine`, `enterpriseAccounting`, `inventoryCostingEngine`, `sandboxEngine`, `iranStatutoryParams` (Part 4) |
| ۹ | راستی‌آزمایی Fail-Closed آرشیو Outbox و بازیابی ایمن از Remote Restore | **PASS (mock IDB/Dexie)** | رد IDB ناموجود، خطای تراکنش، آرشیو ناقص و حفظ بکاپ+آرشیو در شکست `applyRemoteImport` (Part 5) |
| ۱۰ | اجرای زنده مهاجرت‌های SQL `0001` تا `0015` روی PostgreSQL واقعی Supabase | **NOT EXECUTED** | هیچ اتصالی به Supabase زنده برقرار نشده است |
| ۱۱ | استقرار Cloudflare Worker Staging و اجرای تست زنده منفی RBAC و Bootstrap واقعی | **NOT EXECUTED** | هیچ تغییری در Cloudflare زنده انجام نشده است |
| ۱۲ | آزمایش E2E زنده روی ۳ دستگاه فیزیکی (`مهران`، `احسان`، `مغازه`) و QA مرورگر واقعی | **NOT EXECUTED** | دستگاه‌های فیزیکی و مرورگر واقعی خارج از محدوده CI و کانتینر است |

---

## ۲. پیش‌نیازهای الزامی پیش از هرگونه استقرار پروداکشن

1. **اجرای ترتیبی مهاجرت‌ها در Supabase Staging SQL Editor:**
   - اجرای `supabase/migrations/202611300001` تا `202611300015` (به‌ویژه `0014` و `0015` برای ماتریس RBAC سطح دیتابیس و جدول `holoo_apex_enrollment_grants` با `grant_kind` و `expected_device_id`).
2. **راه‌اندازی امن اولیه مدیر (Out-of-Band First-Admin Bootstrap) در Staging:**
   - فراخوانی `public.holoo_provision_workspace_bootstrap_grant(...)` از طریق کانال امن `service_role` / SQL Editor برای صدور توکن یک‌بارمصرف متصل به `expected_device_id` دستگاه مدیر (`مهران`).
3. **استقرار Staging برای Cloudflare Worker و اجرای تست زنده منفی RBAC:**
   - بررسی واقعی HTTP 403 برای درخواست‌های غیرمجاز `store_clerk` و `accountant` روی کلکسیون‌ها و مسیرهای حساس، و بررسی خطای `403 SHARED_BOOTSTRAP_SECRET_DISABLED`.
4. **اجرای تست زنده ۳ دستگاه فیزیکی و QA بصری واقعی:**
   - ارتقای هم‌زمان هر ۳ دستگاه به پروتکل P2P Mesh v3، تست کامل آفلاین/آنلاین/تعارض/بازیابی، تصمیم‌گیری درباره مسیر پایه `vite.config.ts` (`base: '/Holo-11.29-/'`) و QA بصری RTL/موبایل/دسکتاپ در مرورگر واقعی.


## Cloudflare connection and canary telemetry re-check — 2026-12-07

- Cloudflare management API authentication is active: `whoami` succeeded, and read-only GET requests for Worker deployments, settings, workers.dev subdomain, and Observability issue summary succeeded. This confirms the management connector is not disconnected.
- Worker `holoo-apex-api` remains enabled on the account workers.dev subdomain (`mehranbakhtarani`); Preview URLs are also enabled. The current Production deployment remains `35eef6bc-71f2-4cad-97ca-f827de5c07fa`: v35 (`e9765b6d-cd24-461b-94c9-b70804935840`) at 1%, v30 (`fb4035b1-ca70-4dfb-bd26-d47144eef0ad`) at 99%. No deployment, binding, route, or traffic change was made.
- A 24-hour Observability query filtered to service `holoo-apex-api`, grouped by exact script-version ID and HTTP response status, resolved the earlier ambiguity around the 63-event count. All 63 events belong to Preview version `dae283f1-3b21-4b15-a4ad-c9cb348b6286`, slug `main-readonly-validation`: 61 responses were HTTP 404 and 2 were HTTP 200. The query returned zero events for Production v35 and v30. Therefore these events do not evidence Production traffic or successful v35 execution. The 404 paths observed were `/api/health`, `/`, `/api/supabase/status`, and `/favicon.ico`.
- Observability currently reports zero detected Worker issues and zero active occurrences. This is not a substitute for authenticated route testing. The 404 Preview responses also mean that Preview routing is not yet a validated test surface.
- An outbound `fetch()` attempted from the Cloudflare API execution environment was rejected by that environment's API-base-URL restriction before reaching the Worker; this is not a Worker HTTP response and must not be interpreted as a production outage. Direct external endpoint/browser execution remains unverified in this environment.
- No production credentials were read, no auth/setup/login route was invoked, and no Supabase business/authentication rows were changed. Keep the 1%/99% canary unchanged until a valid isolated endpoint test and version-specific telemetry are available.


## Version-specific v35 Preview health smoke test — 2026-12-07

- Added `.github/workflows/worker-preview-health.yml`, a GET-only public health check against the version-specific v35 Preview URL. This is a version-specific preview endpoint, not an isolated environment: v35 inherits the production service-role binding. The workflow sends no credentials, cookies, workspace IDs, or business data.
- GitHub Actions run **47843378482** completed successfully. The exact v35 Preview URL returned HTTP 200 with `{"status":"ok","service":"holoo-apex-cloudflare-worker",...}`; the workflow validated both JSON fields. This confirms v35 Preview routing and the Worker health handler are reachable from an external GitHub-hosted runner.
- Scope is deliberately narrow: this does **not** test scrypt CPU cost, Supabase connectivity, setup/login, backup/sync, RBAC, or Production traffic allocation. The Preview version inherits the production service-role binding, so no authenticated or data-bearing route was invoked.
- The version-specific health test is now repeatable through GitHub Actions. Keep Production at v35 1% / v30 99% until isolated synthetic auth tests and version-specific Production telemetry are available.


## Snapshot sync and restore regression update — 2026-12-07

- Added regression coverage for legacy snapshot sync idempotency and backup restore in commit `2821705653b1f9fbcdc4205c875f800ba84a9fd7` (`test: cover legacy snapshot idempotency and backup restore`).
- Follow-up commit `b18118624982d6de1469f2a0e7ead088041646ec` makes the restored snapshot payload assertion independent from sync metadata, preventing the test from passing on metadata-only equality.
- GitHub Actions CI run **47844194468** completed successfully; its `verify` job passed. GitHub Pages run **47844194311** completed successfully; both `build` and `deploy` jobs passed. The delivery manifest was refreshed afterward on main at `2472b62cf1a0a50c334ac136dde0c66e9309b2f1`.
- These are automated regression results against the test harness. They do not establish live Supabase restore correctness, production data isolation, or physical-device acceptance.

## Isolated Supabase environment gate — 2026-12-07

- A fresh Supabase branch inventory returned only the existing default `main` branch; no separate isolated validation branch is currently available. The project is healthy, but that is not evidence of a separate staging database.
- Creation of a new Supabase development branch was attempted and correctly stopped at the provider's mandatory cost-confirmation gate. No branch was created and no additional usage charge was incurred.
- Do not run setup/login, sync, restore, or other mutating integration tests against the production project or against the version-specific Worker Preview: that Preview inherits the production `SUPABASE_SERVICE_ROLE_KEY` binding.
- The isolated live auth/scrypt and restore gate remains **BLOCKED** until a separately isolated Supabase environment is provisioned and its cost is explicitly approved. Production canary remains v35 1% / v30 99%; no traffic or deployment change was made.


## Private synthetic validation schema — 2026-12-07

- Added `billion_validation` as a private, non-PostgREST schema inside the existing Supabase project. No new project or branch was provisioned.
- The schema has no USAGE grant for `anon`, `authenticated`, or `service_role`; its five fixture tables have FORCE ROW LEVEL SECURITY and no API-role table grants or policies.
- Database-level synthetic checks passed: unique operation id rejects duplicates; composite workspace/snapshot foreign key rejects cross-workspace restore; valid same-workspace restore event is accepted.
- All test fixtures were run in a transaction and rolled back. Post-check confirmed zero rows in all five fixture tables.
- This is a private database constraint/isolation harness only. The Worker still targets the production `public` schema; these tests do not validate live Worker setup/login/scrypt, Supabase Auth, production RPC behavior, or restore handler integration. Do not grant the Worker service role access to this schema or route production traffic to it.


### Follow-up: CI contract and Worker isolation boundary — 2026-12-07

- Added `tests/billion-validation-schema.test.ts` to the standard `npm test` chain. It checks that the private schema remains revoked from all API roles, all five fixture tables retain RLS + FORCE RLS, SQL negative-test coverage remains present, and the Production Worker contains no reference or runtime schema override for `billion_validation`.
- Source inspection confirms the current Worker uses PostgREST endpoints under the default exposed schema and the existing `SUPABASE_SERVICE_ROLE_KEY`; it does not support a dedicated database role or a separately scoped connection. The private schema deliberately grants no USAGE to `service_role`. Therefore pointing the existing Worker at this schema is not currently possible and granting its broad service role access would weaken the isolation guarantee.
- The private schema is therefore retained as a database-level synthetic constraint harness, not represented as a live Worker staging environment. Auth/scrypt, trusted-device login, sync and restore HTTP integration remain mocked in CI only.
- Safe next implementation gate: provision a separately scoped database connection identity for the validation schema (or an independently isolated Supabase branch). This requires a dedicated credential and Cloudflare binding; no such credential was created and no Production Worker binding or traffic was changed.


### Private schema privilege regression checks — 2026-12-07

- Extended `supabase/tests/billion_validation_isolation.sql` to assert that `anon`, `authenticated`, and `service_role` have neither schema `USAGE/CREATE` nor table-level `SELECT/INSERT/UPDATE/DELETE/TRUNCATE` privileges across all five synthetic fixture tables.
- Re-ran the complete SQL fixture against the existing Supabase project. The privilege assertions and synthetic unique-key / cross-workspace foreign-key checks completed successfully; the script ended with `ROLLBACK`, leaving no fixture rows behind.
- Added static CI assertions so the API-role privilege checks cannot silently disappear from the SQL test. This remains a database-only isolation test and does not imply live Worker integration.


## Worker backup deletion hardening — 2026-12-07

- Added explicit handling for malformed percent-encoding in backup deletion path identifiers. Invalid encodings now return HTTP 400 with `BACKUP_ID_INVALID` instead of allowing URI decoding to throw out of the request handler.
- Regression coverage also asserts CSRF-less deletion and cross-workspace backup deletion are rejected before any Supabase DELETE request is issued.
- Commit `dcaa7063875b116bbf1a19a27aa46055a49d2275` added the CSRF and cross-workspace negative tests; CI run **47846782833** passed and Pages build/deploy run **47846782916** passed.
- Commit `df536adc88e73e5882687823156ced25006114da` implemented malformed-encoding handling. Commit `cf3cfb22456a6ef86dc2e05bcb1264f47c506ddb` added its regression test.
- Latest CI run **47847086233** passed; latest Pages build and deploy run **47847086440** passed.
- These results establish code-level regression coverage only. They do not establish isolated live Worker-to-Supabase integration or Production restore/delete acceptance.

## Remaining release blockers — 2026-12-07

- **Isolated Worker integration:** blocked until an explicitly approved, separately scoped database identity/credential and dedicated Cloudflare binding are provisioned. Do not reuse the broad Production service-role key for the private synthetic schema.
- **Live auth/scrypt and restore acceptance:** remains unverified until the isolated Worker integration environment is available.
- **Production canary:** keep v35 at 1% / v30 at 99%; no rollout adjustment is authorized by this audit.
- **Release status:** NOT PRODUCTION READY while the isolation and live integration gates remain open.
