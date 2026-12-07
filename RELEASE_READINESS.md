> **Cloudflare Preview status — 2026-12-07:** A user-approved Preview of the current Worker source from `main` is deployed at [main-readonly-validation](https://main-readonly-validation-holoo-apex-api.mehranbakhtarani.workers.dev) (immutable deployment [dae283f1](https://dae283f1-holoo-apex-api.mehranbakhtarani.workers.dev)). `GET /api/health` returned HTTP 200. The Preview was created with base config inheritance disabled and contains no production Supabase URL/key, secrets, service bindings, Cron Triggers, or Production routes. Preview URLs are public by default; do not submit credentials or real business data. The Production Worker remains v30 at 100% traffic and was not changed. This is a health smoke test, not release approval.

> **Current verified status — 2026-12-07 (supersedes historical status below):** The repository remains **NOT PRODUCTION READY**. Direct changes are being made on `main`; no separate Git branch is used. The production Supabase project has had the approved ledger immutability/TRUNCATE-guard migration applied and verified (migration version `20261207120214`); 42/42 public tables have RLS enabled, and 14 targeted SECURITY DEFINER functions have pinned search paths. The current Worker source on `main` now uses IP-wide persistent login throttling, fails closed when the limiter is unavailable, and schedules 48-hour rate-limit retention cleanup. CI run `47820436478` and Pages run `47820436568` passed for the retention change. **The Cloudflare Production Worker is still on the older v30 bundle and has not been updated**; a separately approved isolated Preview-only upload has been performed and its `/api/health` endpoint returned HTTP 200. No Production traffic, route, secret, configuration, or Worker version was changed, and no production Worker rollout is approved. Remaining gates include controlled Preview validation, review of the live SECURITY DEFINER warning, physical three-device and real-browser acceptance, restore/reconciliation drills, accountant confirmation of statutory parameters, commercial/legal decisions (including open-source vs proprietary licensing), operational support/RPO/RTO, Cloudflare account MFA, and explicit production release approval. The older report below is historical evidence and must not be read as the current status.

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
