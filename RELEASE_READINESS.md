# گواهی وضعیت آمادگی انتشار (`RELEASE_READINESS.md`)

- **مخزن مرجع پروژه:** `https://github.com/mehranbakhtarani-gif/Billion-app` (`mehranbakhtarani-gif/Billion-app`)
- **آخرین کامیت تأییدشده در `main`:** `97448a95142ff6327f3cbc01cdb889a49d400a64` (`2026-12-03T12:08:55Z` — صرفاً به‌روزرسانی ۴ گزارش، `MANIFEST.json` و `SHA256SUMS.txt` بدون تغییر کد یا تعداد ۲۹۴ فایل Track‌شده)
- **کامیت مبنای اعتبارسنجی قبلی و تولید فهرست Manifest (`baseCommit` در `MANIFEST.json`):** `91071c17fc68f4bc1fd3e2dc563e813ac818e708` (`2026-12-03T11:48:39Z` — مبنای فهرست ۲۹۰ فایل Manifest و اسنپ‌شات فایل ZIP)
- **وضعیت مخزن Git محلی:** پوشه `.git` در `/app/applet` وجود ندارد (`git status` با خطای `not a git repository` و Exit `128` مواجه می‌شود)؛ هیچ شاخه، کامیت، Push، Deploy یا مهاجرت زنده از این کانتینر انجام نشده است (`PATCH_STATUS.txt`).
- **تفکیک دقیق محیط‌های Node.js / npm:**
  - **GitHub Actions CI و Pages (`ubuntu-latest`):** اجرای زنده روی **Node.js `24.12.0` / npm `11.6.2`**:
    - آخرین کامیت (`97448a9`): اجرای CI شماره **`47102770235`** (همه ۹ مرحله موفق) و اجرای GitHub Pages شماره **`47102770311`** (`build` و `deploy` موفق).
    - کامیت مبنای قبلی (`91071c17`): اجرای CI شماره **`47099502471`** و GitHub Pages شماره **`47099502589`** (هر دو موفق).
  - **کانتینر محلی (`/app/applet`):** **Node.js `v22.23.5` / npm `10.9.9`** (هنگام اجرای `npm ci` هشدار `EBADENGINE` برای `html2canvas-pro@2.6.6` با شرط `node >=24.0.0` صادر می‌شود).
  - **اجرای جداگانه پیشین با Node `v24.12.0` / npm `11.6.2`:** صرفاً یک اجرای موقت جداگانه پیش از کامیت `91071c17` برای بازتولید `package-lock.json` و بررسی پیش از Push بود.
- **یکپارچگی تحویل (Workspace):** `MANIFEST.json` (۲۹۰ فایل از ۲۹۴ فایل Track‌شده در Git؛ فیلد `"baseCommit"` نشانگر کامیت مبنای `91071c17` برای فهرست Manifest است و تغییر داده نشده) و `SHA256SUMS.txt` (۲۹۱ ورودی) با `node scripts/verify-delivery-manifest.mjs .` و `sha256sum -c SHA256SUMS.txt` در Workspace راستی‌آزمایی شده‌اند. *(تأکید صریح: فایل `billion-app-erp-hardening-delivery.zip` بازسازی یا دست‌کاری نشده و همچنان متعلق به Snapshot قبلی یعنی `91071c17` است.)*
- **وضعیت رسمی فعلی:** **`NOT PRODUCTION READY`** *(موفقیت CI و GitHub Pages به‌تنهایی مجوز اعلام آمادگی Production نیست).*

> **تأکید صریح:** با وجود سبز شدن کامل CI (`47102770235`) و GitHub Pages (`47102770311`) روی آخرین کامیت `97448a95142ff6327f3cbc01cdb889a49d400a64` (و نیز `47099502471` / `47099502589` روی `91071c17`)، این پروژه **آماده پروداکشن (`NOT PRODUCTION READY`) نیست** تا زمانی که مهاجرت‌های زنده Supabase (`0001` تا `0015`) اجرا شوند، `worker/index.js` روی Cloudflare Worker Staging مستقر گردد، راه‌اندازی امن اولیه مدیر (Out-of-Band Bootstrap) در محیط واقعی تست شود و آزمایش E2E زنده روی ۳ دستگاه فیزیکی و مرورگر واقعی تکمیل گردد.

---

## ۱. ماتریس کنترل‌های راستی‌آزمایی‌شده

| ردیف | معیار فنی | وضعیت | محیط اجرا و دامنه شواهد |
| :---: | :--- | :---: | :--- |
| ۱ | اجرای زنده GitHub Actions CI (`47102770235` روی `97448a9`؛ قبلی `47099502471` روی `91071c17`) | **PASS** | GitHub Actions (`ubuntu-latest`, Node `24.12.0` / npm `11.6.2`): همه ۹ مرحله (`npm ci --no-audit --no-fund`, TypeScript, ESLint, `npm test`, Production Build, `verify-delivery-manifest.mjs`) موفق |
| ۲ | اجرای زنده Build و Deploy در GitHub Pages (`47102770311` روی `97448a9`؛ قبلی `47099502589` روی `91071c17`) | **PASS** | GitHub Actions (`ubuntu-latest`, Node `24.12.0` / npm `11.6.2`): `build` (`144240531557`) و `deploy` (`144240767060`) هر دو `success` |
| ۳ | اجرای محلی (`npm ci --no-audit --no-fund`, `lint`, `lint:eslint`, `test`, `build`) | **PASS (Exit 0)** | کانتینر محلی (Node `v22.23.5` / npm `10.9.9` با هشدار `EBADENGINE` روی `html2canvas-pro`) — ۳۷/۳۷ مجموعه تست |
| ۴ | یکپارچگی Manifest و SHA-256 در Workspace (`verify-delivery-manifest.mjs` و `sha256sum -c`) | **PASS (Exit 0)** | ۲۹۰ فایل در `MANIFEST.json` و ۲۹۱ ورودی در `SHA256SUMS.txt` منطبق با درخت Track‌شده Git (فایل ZIP همچنان متعلق به Snapshot قبلی `91071c17` است و بازسازی نشده) |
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
