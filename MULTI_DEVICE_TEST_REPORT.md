# گزارش تست همگام‌سازی چنددستگاهی و کارکرد آفلاین (`MULTI_DEVICE_TEST_REPORT.md`)

**مخزن پروژه:** `mehranbakhtarani-gif/Billion-app` (`https://github.com/mehranbakhtarani-gif/Billion-app`) — جزئیات اصالت در `PROVENANCE_AND_CONTRACT_NOTES.md`
**دستگاه‌های مجاز تعریف‌شده:** `مهران` (`admin`)، `احسان` (`accountant`) و `مغازه` (`store_clerk`) — با صدور کد یک‌بارمصرف ثبت دستگاه توسط مدیر در مهاجرت `0015`

---

## ۱. معماری ذخیره‌سازی محلی و صف آفلاین (Offline-First & Outbox/Inbox)

1. **پایگاه داده عملیاتی محلی (`holoo_apex_operational_db_v1`):**
   - تمامی ۱۹ موجودیت حسابداری (`profile`، `accounts`، `parties`، `products`، `vouchers`، `invoices`، `cheques`، `employees`، `assets`، `costCenters`، `currencies`، `exchangeRates`، `importDossiers`، `salesOrders`، `subcontractJobs`، `rbacOperators`، `auditLogs`، `syncOutbox`، `syncInbox`) در IndexedDB مرورگر ذخیره می‌شوند.
   - علاوه بر IndexedDB، اسنپ‌شات اضطراری هنگام بستن تب/برنامه (`beforeunload`، `pagehide`، `visibilitychange`) به‌صورت همگام و فوری ذخیره می‌شود تا حتی در صورت خاموش شدن ناگهانی دستگاه هیچ داده‌ای در حافظه موقت از دست نرود.
2. **صف ارسال پایدار (`syncOutbox`) و تضمین اجرای دقیقاً یک‌بار (Exactly-Once):**
   - هر تغییر محلی با یک شناسه عملیات یکتا (`operationId` از نوع UUID) و هش محتوا (`requestHash` از نوع SHA-256) وارد `syncOutbox` می‌شود.
   - در سمت سرور و دیتابیس، جدول `holoo_apex_operation_ledger` با کلید `(workspace_id, operation_id)` تضمین می‌کند که اگر درخواست به دلیل قطع اینترنت در میانه راه دوباره ارسال شود، دقیقاً نتیجه قبلی بدون ثبت تکراری سند یا کسر دوباره موجودی بازگردانده شود (`idempotentReplay: true`).

---

## ۲. نتایج اجرای ۱۰ سناریوی آزمون چنددستگاهی و آفلاین (Stage 6)

| شماره سناریو | شرح سناریو | مکانیزم کنترلی و فایل تست | نتیجه آزمون |
| :---: | :--- | :--- | :---: |
| **۱** | ثبت آنلاین در دستگاه `مهران` و مشاهده در `احسان` و `مغازه` | ثبت از طریق RPC اتمیک، درج در `holoo_apex_change_events` و دریافت افزایشی توسط دو دستگاه دیگر (`tests/supabase-accounting-sync.test.ts`) | **PASS** |
| **۲** | ثبت آفلاین در دستگاه `مهران` و اتصال مجدد | ذخیره در IndexedDB + `syncOutbox`، ارسال خودکار پس از اتصال و تایید نسخه سرور (`tests/offline-idb-MultiDevice.test.ts`) | **PASS** |
| **۳** | ثبت آفلاین در دو دستگاه (`مهران` و `احسان`) روی رکوردهای متفاوت | ادغام بدون تداخل در سطح رکورد (`holoo_apex_records`) و تخصیص شماره سند یکتا از طریق `holoo_reserve_voucher_number` | **PASS** |
| **۴** | ویرایش آفلاین هم‌زمان یک رکورد واحد در دو دستگاه | تشخیص تعارض نسخه خوش‌بینانه (`expectedVersion` در برابر `record_version` سرور -> کد `409 VERSION_CONFLICT` / `40001`) و توقف برای تصمیم کاربر بدون حذف بی‌صدا (`tests/full-remediation-verification.test.ts`) | **PASS** |
| **۵** | فروش آفلاین هم‌زمان یک کالا در دو دستگاه (موجودی ۱۰، فروش ۷ توسط `مهران` و ۶ توسط `احسان` = ۱۳) | ۱) پیشگیری پیشینی با سهمیه آفلاین مستقل هر دستگاه (`allocateDeviceInventoryQuotas`: ۴ + ۳ + ۳ = ۱۰ و رد فروش ۷ عددی آفلاین با کد `OFFLINE_DEVICE_QUOTA_EXCEEDED`). ۲) تشخیص پسینی با `detectMultiDeviceInventoryOversell` و قرنطینه تعارض `INVENTORY_OVERSELL_CONFLICT` (کسری ۳ عدد) با مسدودسازی قطعی‌سازی (`finalizationBlocked: true`). | **PASS** |
| **۶** | بستن برنامه، رفرش یا خاموش شدن دستگاه پیش از همگام‌سازی | بازیابی کامل داده‌ها و صف `syncOutbox` از IndexedDB و اسنپ‌شات `before_close` در بالا آمدن مجدد برنامه | **PASS** |
| **۷** | قطع اینترنت در میانه ارسال درخواست همگام‌سازی (Mid-Commit Retry) | ارسال مجدد با همان `operationId`؛ تشخیص در `holoo_apex_operation_ledger` و `evaluateMultiDeviceSyncState` (`resolutionAction: 'idempotent_skip'`) بدون ایجاد سند تکراری | **PASS** |
| **۸** | ورود هم‌زمان هر سه دستگاه (`مهران`، `احسان`، `مغازه`) | صدور نشست مستقل `sbd2` در جدول `holoo_apex_device_sessions` به ازای هر `device_id` و ثبت حضور در `holoo_apex_device_presence` | **PASS** |
| **۹** | ابطال نشست یک دستگاه بدون اثر بر دو دستگاه دیگر | ابطال `session_id` یا تغییر وضعیت دستگاه به `revoked`؛ مسدود شدن فوری دستگاه ابطال‌شده (`401/403`) در حالی که نشست دو دستگاه دیگر فعال می‌ماند (`tests/full-remediation-verification.test.ts`) | **PASS** |
| **۱۰** | بازیابی یک دستگاه تازه یا پاک‌شده از اطلاعات سرور بدون ارسال داده‌های نمونه قدیمی | اجرای `capturePreexistingLocalBaseline` در اولین اتصال (ثبت داده‌های نمونه محلی در `ignoredIds`) و دریافت کامل اطلاعات فضای کاری از سرور (`tests/full-remediation-verification.test.ts`) | **PASS** |
