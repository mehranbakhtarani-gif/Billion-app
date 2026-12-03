# گواهی وضعیت آمادگی انتشار (`RELEASE_READINESS.md`)

- **مخزن مرجع پروژه:** `https://github.com/mehranbakhtarani-gif/Billion-app` (`mehranbakhtarani-gif/Billion-app`)
- **وضعیت مخزن Git محلی:** پوشه `.git` در `/app/applet` وجود ندارد؛ هیچ شاخه، کامیت، Push، Deploy، مهاجرت زنده یا پچ ساختگی تولید نشده است (`PATCH_STATUS.txt`).
- **محیط اجرای راستی‌آزمایی:** Linux Container با **Node.js `v24.12.0`** و **npm `11.6.2`** *(نسخه رسمی تأییدشده با SHA-256 منطبق با `.github/workflows/ci.yml`؛ نسخه پیش‌فرض کانتینر Node `v22.23.5` است)*.
- **رفع شکست CI (`run 47094009458`):** فایل `package-lock.json` بدون تغییر در `package.json` با Node `v24.12.0` (`npm 11.6.2`) به‌طور کامل و کراس‌پلتفرم (با `resolved` روی `registry.npmjs.org`، هش‌های `integrity` و تمامی `optionalDependencies`) بازتولید شد و اجرای `scripts/verify-delivery-manifest.mjs` به `.github/workflows/ci.yml` اضافه گردید.
- **یکپارچگی تحویل:** فایل‌های `MANIFEST.json`، `SHA256SUMS.txt` و اسکریپت اعتبارسنجی مستقل `scripts/verify-delivery-manifest.mjs` مستقیماً از فایل‌های واقعی Workspace تولید و بررسی شده‌اند.
- **وضعیت رسمی فعلی:** **`NOT PRODUCTION READY`** *(صرفاً آماده ارزیابی در محیط Staging کنترل‌شده)*

> **تأکید صریح:** این پروژه **آماده پروداکشن (`NOT PRODUCTION READY`) نیست** تا زمانی که تغییرات روی `main` پوش و در GitHub Actions تأیید شوند، مهاجرت‌های `0014` و `0015` روی Supabase Staging اجرا شوند، `worker/index.js` روی Staging مستقر گردد، راه‌اندازی امن اولیه مدیر (Out-of-Band Bootstrap) تست شود و آزمایش E2E زنده روی ۳ دستگاه فیزیکی و مرورگر واقعی تکمیل گردد.

---

## ۱. ماتریس کنترل‌های راستی‌آزمایی‌شده در این تحویل

| ردیف | معیار فنی | وضعیت در محیط کانتینر | نوع شواهد |
| :---: | :--- | :---: | :--- |
| ۱ | نصب قطعی وابستگی‌ها روی Node `v24.12.0` (`npm ci --no-audit --no-fund` و `npm ci`) | **PASS (Exit 0)** | واقعی — Node `v24.12.0` / npm `11.6.2` (`added 618 packages in 11s`، صفر هشدار `EBADENGINE`) |
| ۲ | بررسی نوع TypeScript (`npm run lint`) | **PASS (Exit 0)** | واقعی — `tsc --noEmit` با ۰ خطا در کل سورس و تست‌ها |
| ۳ | بررسی ESLint روی Worker و کانفیگ (`npm run lint:eslint`) | **PASS (Exit 0)** | واقعی — `eslint worker/index.js eslint.config.mjs` با ۰ خطا و ۰ هشدار |
| ۴ | اجرای تمام مجموعه تست‌ها (`npm test`) | **PASS (Exit 0 — 37/37 suites)** | واقعی — شامل `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` در اسکریپت `npm test` (تست‌های Worker/Supabase/IDB در شبیه‌ساز درون‌پروسس) |
| ۵ | ساخت نسخه تولیدی و PWA (`npm run build`) | **PASS (Exit 0)** | واقعی — Vite (`2.15s`) + Workbox PWA v2.0.0 (`dist/sw.js`, `113` precache entries, `11360.95 KiB`) |
| ۶ | یکپارچگی Manifest و SHA-256 (`node scripts/verify-delivery-manifest.mjs`) و ثبت در `.github/workflows/ci.yml` | **PASS (Exit 0)** | واقعی — بررسی تطابق ۱:۱ همه مسیرها، اندازه بایت و Hash SHA-256 روی Workspace و ZIP استخراج‌شده |
| ۷ | یکسانی کامل RBAC سه‌نقشی × ۱۶ مجموعه (`worker/index.js`, `server.ts`, Migration `0015`) | **PASS (تست‌شده در شبیه‌ساز + بررسی SQL)** | `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (Part 1) |
| ۸ | حذف کامل Bootstrap با رمز اشتراکی و اعمال Out-of-Band Bootstrap یک‌بارمصرف | **PASS (تست‌شده در شبیه‌ساز + بررسی SQL)** | رد `SHARED_BOOTSTRAP_SECRET_DISABLED`، قفل `expected_device_id` و anti-race (Part 2) |
| ۹ | امنیت رمزنگاری P2P Mesh v3 (`htag3_` / `hmac3_`, PBKDF2+HKDF, Workspace KDF, Canonical JSON) | **PASS (تست واقعی WebCrypto Node)** | رد رمز ضعیف، جداسازی فضای کاری/کلید، مقاومت در برابر Delimiter Injection و Fail-Closed (Part 3) |
| ۱۰ | قفل عدد صحیح امن ریالی (`±MAX_SAFE_INTEGER`) در تمام موتورهای مالی | **PASS (تست واحد روی تمام موتورها)** | `moneyMath`, `accountingEngine`, `enterpriseAccounting`, `inventoryCostingEngine`, `sandboxEngine`, `iranStatutoryParams` (Part 4) |
| ۱۱ | راستی‌آزمایی Fail-Closed آرشیو Outbox و بازیابی ایمن از Remote Restore | **PASS (تست با mock IDB/Dexie + خطاهای تزریقی)** | رد IDB ناموجود، خطای تراکنش، آرشیو ناقص و حفظ بکاپ+آرشیو در شکست `applyRemoteImport` (Part 5) |
| ۱۲ | اجرای زنده GitHub Actions CI روی Commit جدید در `main` | **NOT EXECUTED (پیش‌نیاز پس از Push)** | هیچ Commit یا Push انجام نشده است |
| ۱۳ | اجرای زنده مهاجرت‌های SQL `0001` تا `0015` روی PostgreSQL واقعی Supabase | **NOT EXECUTED (پیش‌نیاز Staging)** | هیچ تغییری در Supabase زنده اعمال نشده است |
| ۱۴ | آزمایش E2E زنده روی ۳ دستگاه فیزیکی (`مهران`، `احسان`، `مغازه`) و QA بصری Chromium/Android | **NOT EXECUTED (پیش‌نیاز Staging)** | مرورگر واقعی و Cloudflare/Supabase زنده در کانتینر موجود نیست |

---

## ۲. پیش‌نیازهای الزامی پیش از هرگونه استقرار پروداکشن

1. **تأیید GitHub Actions CI روی `main` پس از انتقال تغییرات توسط مالک مخزن:**
   - بررسی سبز شدن تمامی مراحل `.github/workflows/ci.yml` شامل `npm ci --no-audit --no-fund`، `lint`، `lint:eslint`، `test`، `build` و `verify-delivery-manifest.mjs` روی Node `24.12.0`.
2. **اجرای ترتیبی مهاجرت‌ها در Supabase Staging SQL Editor:**
   - اجرای `supabase/migrations/202611300001` تا `202611300015` (به‌ویژه `0014` و `0015` برای ماتریس RBAC سطح دیتابیس و جدول `holoo_apex_enrollment_grants` با `grant_kind` و `expected_device_id`).
3. **راه‌اندازی امن اولیه مدیر (Out-of-Band First-Admin Bootstrap):**
   - فراخوانی `public.holoo_provision_workspace_bootstrap_grant(...)` از طریق کانال امن مدیریت پایگاه داده (`service_role` / SQL Editor) برای ایجاد یک توکن یک‌بارمصرف متصل به `expected_device_id` دستگاه واقعی مدیر (`مهران`).
4. **استقرار Staging برای Cloudflare Worker و اجرای تست زنده ۳ دستگاه فیزیکی و QA بصری واقعی:**
   - بررسی واقعی HTTP 403 برای تلاش‌های غیرمجاز نقش‌های `store_clerk` و `accountant` روی کلکسیون‌ها و مسیرهای حساس، و بررسی واقعی E2E آفلاین/آنلاین و همگام‌سازی P2P v3 (هر ۳ دستگاه باید هم‌زمان به پروتکل v3 ارتقا یابند) همراه با QA بصری RTL/موبایل/دسکتاپ در مرورگر واقعی.
