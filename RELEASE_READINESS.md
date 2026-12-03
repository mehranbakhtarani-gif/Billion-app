# گواهی وضعیت آمادگی انتشار (`RELEASE_READINESS.md`)

- **پروژه:** `Holo-11.29-` (فضای کاری با ردپای اولیه `Billion-app` Remix — شرح کامل در `PROVENANCE_AND_CONTRACT_NOTES.md`)
- **وضعیت مخزن Git محلی:** پوشه `.git` در این فضای کاری وجود ندارد؛ هیچ شاخه، کامیت، Push، Deploy یا پچ ساختگی تولید نشده است (`PATCH_STATUS.txt`).
- **محیط اجرای راستی‌آزمایی:** Linux Container با **Node.js `v22.23.5`** و **npm `10.9.9`** *(نسخه `24.12.0` در این کانتینر نصب نیست؛ پکیج `html2canvas-pro@2.6.6` هشدار `EBADENGINE >=24.0.0` می‌دهد)*.
- **وضعیت رسمی فعلی:** **`NOT PRODUCTION READY — READY FOR CONTROLLED STAGING ONLY`**

> **تأکید صریح:** این کد **آماده بهره‌برداری مستقیم پروداکشن (Production Ready) نیست** تا زمانی که مهاجرت‌های `0014` و `0015` روی Supabase Staging اجرا شوند، `worker/index.js` مستقر شود، راه‌اندازی امن اولیه (Out-of-Band Bootstrap) تست گردد و آزمایش زنده روی ۳ دستگاه فیزیکی و مرورگر واقعی انجام شود.

---

## ۱. ماتریس کنترل‌های راستی‌آزمایی‌شده در این تحویل

| ردیف | معیار فنی | وضعیت در محیط کانتینر | نوع شواهد |
| :---: | :--- | :---: | :--- |
| ۱ | نصب قطعی وابستگی‌ها (`npm ci`) | **PASS (Exit 0)** | واقعی — Node `v22.23.5` (با هشدار `EBADENGINE` برای `html2canvas-pro`) |
| ۲ | بررسی نوع TypeScript (`npm run lint`) | **PASS (Exit 0)** | واقعی — `tsc --noEmit` با ۰ خطا در کل سورس و تست‌ها |
| ۳ | بررسی ESLint روی Worker و کانفیگ (`npm run lint:eslint`) | **PASS (Exit 0)** | واقعی — `eslint worker/index.js eslint.config.mjs` با ۰ خطا و ۰ هشدار |
| ۴ | اجرای تمام مجموعه تست‌ها (`npm test`) | **PASS (Exit 0 — 37/37 suites)** | ترکیبی از تست‌های واحد، قرارداد، و شبیه‌ساز وفادار Worker + PostgreSQL + IDB/Dexie |
| ۵ | ساخت نسخه تولیدی و PWA (`npm run build`) | **PASS (Exit 0)** | واقعی — Vite + Workbox (`dist/sw.js`, `113` precache entries) |
| ۶ | یکسانی کامل RBAC سه‌نقشی × ۱۶ مجموعه (`worker/index.js`, `server.ts`, Migration `0015`) | **PASS (تست‌شده در شبیه‌ساز + بررسی SQL)** | `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (Part 1) |
| ۷ | حذف کامل Bootstrap با رمز اشتراکی و اعمال Out-of-Band Bootstrap یک‌بارمصرف | **PASS (تست‌شده در شبیه‌ساز + بررسی SQL)** | رد `SHARED_BOOTSTRAP_SECRET_DISABLED`، قفل `expected_device_id` و anti-race (Part 2) |
| ۸ | امنیت رمزنگاری P2P Mesh v3 (`htag3_` / `hmac3_`, PBKDF2+HKDF, Workspace KDF, Canonical JSON) | **PASS (تست واقعی WebCrypto Node)** | رد رمز ضعیف، جداسازی فضای کاری/کلید، مقاومت در برابر Delimiter Injection و Fail-Closed (Part 3) |
| ۹ | قفل عدد صحیح امن ریالی (`±MAX_SAFE_INTEGER`) در تمام موتورهای مالی | **PASS (تست واحد روی تمام موتورها)** | `moneyMath`, `accountingEngine`, `enterpriseAccounting`, `inventoryCostingEngine`, `sandboxEngine`, `iranStatutoryParams` (Part 4) |
| ۱۰ | راستی‌آزمایی Fail-Closed آرشیو Outbox و بازیابی ایمن از Remote Restore | **PASS (تست با mock IDB/Dexie + خطاهای تزریقی)** | رد IDB ناموجود، خطای تراکنش، آرشیو ناقص و حفظ بکاپ+آرشیو در شکست `applyRemoteImport` (Part 5) |
| ۱۱ | اجرای زنده مهاجرت‌های SQL `0001` تا `0015` روی PostgreSQL واقعی Supabase | **NOT EXECUTED (پیش‌نیاز Staging)** | دسترسی دیتابیس زنده خارج از محدوده این محیط است |
| ۱۲ | آزمایش E2E زنده روی ۳ دستگاه فیزیکی (`مهران`، `احسان`، `مغازه`) و QA بصری Chromium/Android | **NOT EXECUTED (پیش‌نیاز Staging)** | مرورگر واقعی و Cloudflare/Supabase زنده در کانتینر موجود نیست |

---

## ۲. پیش‌نیازهای الزامی پیش از هرگونه استقرار پروداکشن

1. **اجرای ترتیبی مهاجرت‌ها در Supabase Staging SQL Editor:**
   - اجرای `supabase/migrations/202611300001` تا `202611300015` (به‌ویژه `0014` و `0015` برای ماتریس RBAC سطح دیتابیس و جدول `holoo_apex_enrollment_grants` با `grant_kind` و `expected_device_id`).
2. **راه‌اندازی امن اولیه مدیر (Out-of-Band First-Admin Bootstrap):**
   - فراخوانی `public.holoo_provision_workspace_bootstrap_grant(...)` از طریق کانال امن مدیریت پایگاه داده (`service_role` / SQL Editor) برای ایجاد یک توکن یک‌بارمصرف متصل به `expected_device_id` دستگاه واقعی مدیر (`مهران`).
   - دیگر از `DEVICE_ENROLLMENT_SECRET` به‌عنوان کلید ثبت‌نام استفاده نمی‌شود (در صورت ارسال با کد `403 SHARED_BOOTSTRAP_SECRET_DISABLED` رد می‌شود).
3. **استقرار Staging برای Cloudflare Worker و اجرای تست زنده ۳ دستگاه فیزیکی:**
   - بررسی واقعی HTTP 403 برای تلاش‌های غیرمجاز نقش‌های `store_clerk` و `accountant` روی کلکسیون‌ها و مسیرهای حساس، و بررسی واقعی E2E آفلاین/آنلاین و همگام‌سازی P2P v3 (هر ۳ دستگاه باید هم‌زمان به پروتکل v3 ارتقا یابند).
4. **اجرای QA بصری و بررسی نهایی روی Node.js `24.12.0` در CI واقعی:**
   - بررسی کامل CI روی Node `24.12.0` (برای رفع هشدار `html2canvas-pro`) و QA بصری RTL/موبایل/دسکتاپ در مرورگر واقعی.
