# گزارش تفصیلی اصلاحات اعمال‌شده (`FIX_LOG.md`)

- **مخزن مرجع پروژه:** `https://github.com/mehranbakhtarani-gif/Billion-app` (`mehranbakhtarani-gif/Billion-app`)
- **وضعیت مخزن در محیط تحویل:** بدون پوشه `.git` محلی (`PATCH_STATUS.txt`) — هیچ شاخه، کامیت، Push، Deploy، مهاجرت زنده یا پچ ساختگی تولید نشده است.
- **وضعیت نهایی:** **`NOT PRODUCTION READY`** (تا تکمیل تست Staging و ۳ دستگاه واقعی). جزئیات قراردادها و ریسک‌های سازگاری در `PROVENANCE_AND_CONTRACT_NOTES.md` و خروجی واقعی تست‌ها در `TEST_VERIFICATION_REPORT.md` ثبت شده است.

---

## ۱. تکمیل یکسان RBAC سه‌نقشی × ۱۶ کلکسیون در Worker، Express و PostgreSQL

### فایل‌های مربوطه
- `worker/index.js`
- `server.ts`
- `supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql`

### شرح فنی
- ماتریس کامل و یکسان `RBAC_COLLECTION_MATRIX` برای سه نقش `admin` (`مهران`)، `accountant` (`احسان`) و `store_clerk` (`مغازه`) روی تمامی ۱۶ مجموعه حسابداری و عملیات `read`، `upsert` و `delete` اعمال شده است.
- مسیر `/api/supabase/accounting/transactions` و مسیرهای تک‌رکوردی (`GET`/`PUT`/`DELETE /api/supabase/accounting/records/:collection/:recordId`) و مسیرهای حساس (`/pull`, `/sync`, `/backups`, `/snapshots`, `/workspace-extensions`, `/reset`, `/migration/inventory`, `/auth/devices`, `/auth/device/revoke`, `/auth/device/enrollment-grant`) همگی در Worker و Express به شکل هم‌تراز محافظت شده‌اند.
- فید تغییرات `/api/supabase/accounting/changes` رویدادهای کلکسیون‌های غیرمجاز هر نقش را فیلتر می‌کند در حالی که `nextCursor` را به‌طور یکنواخت پیش می‌برد.
- در مهاجرت `0015` توابع سطح پایگاه داده `holoo_assert_device_workspace_role` و `holoo_assert_device_collection_permission` به RPCهای حسابداری، افزونه‌های فضای کاری و اسنپ‌شات متصل شده و خطای `42501` در Worker و Express به HTTP `403` نگاشت شده است.

---

## ۲. حذف آسیب‌پذیری Bootstrap با رمز اشتراکی و پیاده‌سازی Out-of-Band First-Admin Bootstrap

### فایل‌های مربوطه
- `supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql`
- `worker/index.js`
- `server.ts`

### شرح فنی
- مسیر ناامن ثبت مدیر اول با رمز اشتراکی `DEVICE_ENROLLMENT_SECRET` و صرفاً برچسب `مهران` حذف شده است. ارسال `DEVICE_ENROLLMENT_SECRET` با کد `403 SHARED_BOOTSTRAP_SECRET_DISABLED` مسدود می‌شود.
- جدول `holoo_apex_enrollment_grants` دارای ستون‌های `grant_kind` (`initial_admin_bootstrap` / `admin_issued`) و `expected_device_id` و ایندکس یکتای `idx_holoo_one_bootstrap_grant_per_workspace` است.
- تابع مدیریتی `public.holoo_provision_workspace_bootstrap_grant` (صرفاً قابل فراخوانی با `service_role` / Out-of-Band) برای صدور توکن یک‌بارمصرف متصل به فضای کاری و شناسه دستگاه مدیر پیاده‌سازی شده است.
- تابع اتمیک `holoo_enroll_trusted_device` تحت `pg_advisory_xact_lock` وضعیت `BOOTSTRAP_DEVICE_MISMATCH` و `BOOTSTRAP_ALREADY_COMPLETED` و جلوگیری از race و replay را در سطح PostgreSQL تضمین می‌کند.

---

## ۳. ارتقای کامل امنیت رمزنگاری P2P Mesh به پروتکل v3

### فایل‌های مربوطه
- `src/lib/p2pMeshSync.ts`
- `src/hooks/useLocalFirstMeshSync.ts`

### شرح فنی
- ارتقا به `htag3_` و `hmac3_` (پروتکل v3) با رد قطعی پیشوندهای قدیمی (`mtag_`, `mmac_`, `htag2_`, `hmac2_`).
- الزام قدرت گذرواژه (`MIN_MESH_PASSPHRASE_LENGTH = 12`، حداقل آنتروپی `40` بیت، خطای `MeshWeakPassphraseError`) و حذف گذرواژه پیش‌فرض ناامن از مسیر عملیاتی.
- اشتقاق کلید وابسته به فضای کاری (`workspaceId`) از طریق PBKDF2-SHA256 + HKDF-SHA256 با جداسازی کامل دامنه کلیدها (`auth-tag`, `envelope-mac`, `aes-gcm`, `direct-hmac`).
- استفاده از سریالایز Canonical JSON برای ورودی MAC جهت جلوگیری کامل از برخورد/تزریق جداکننده (`|`, `,`, `\u001f`) و Fail-Closed در `generateSecureMeshPassphrase` بدون fallback به `Math.random()`.

---

## ۴. یکپارچه‌سازی مرز عدد صحیح امن ریالی (`±MAX_SAFE_INTEGER`) در تمام موتورهای مالی

### فایل‌های مربوطه
- `src/lib/moneyMath.ts`
- `src/lib/accountingEngine.ts`
- `src/lib/enterpriseAccounting.ts`
- `src/lib/inventoryCostingEngine.ts`
- `src/lib/sandboxEngine.ts`
- `src/lib/iranStatutoryParams.ts`

### شرح فنی
- تمامی تجمیع‌های مالی به جمع `BigInt` و بررسی مرزی `assertSafeIrrNumber` / `IrrBoundaryError` مجهز شده‌اند تا هیچ سرریز یا اعشار ریالی به صورت خاموش رخ ندهد.

---

## ۵. راستی‌آزمایی Fail-Closed آرشیو Outbox و تضمین سلامت بازیابی از Remote Restore

### فایل‌های مربوطه
- `src/lib/syncConflictResolver.ts`
- `src/lib/dualCloudSync.ts`
- `src/lib/operationalDb.ts`
- `src/lib/localFolderDexieDb.ts`
- `src/hooks/useDualCloudSync.ts`

### شرح فنی
- تعریف `OutboxArchiveResult` و `combineOutboxArchiveResults` با کدهای خطای صریح (`OUTBOX_ARCHIVE_IDB_UNAVAILABLE`, `OUTBOX_ARCHIVE_TX_FAILED`, `OUTBOX_ARCHIVE_INCOMPLETE`).
- حذف بازگشت خاموش `0` هنگام در دسترس نبودن IndexedDB/Dexie، شمارش اولیه `expectedCount`، آرشیو اتمیک، و اجرای تراکنش راستی‌آزمایی پس از commit (`verifiedRemainingPendingCount === 0`) پیش از اجرای `applyRemoteImport`.
- حفظ کامل بکاپ پیش از بازیابی و عملیات آرشیوشده در شکست `applyRemoteImport` (`blockedReason: 'REMOTE_IMPORT_FAILED'`, `recoverableBackupPreserved: true`).

---

## ۶. تست‌های رگرسیون (۳۷ مجموعه تست)، رفع شکست CI (`npm ci` روی Node `24.12.0`) و یکپارچگی تحویل

### فایل‌های مربوطه
- `package-lock.json` (بازتولید کامل و کراس‌پلتفرم با Node.js `v24.12.0` / npm `11.6.2` شامل `720` بسته با `resolved` روی `registry.npmjs.org` و هش `integrity` + `134` بسته `optionalDependencies` بدون تغییر در `package.json`)
- `.github/workflows/ci.yml` (افزودن مرحله اجرای `node scripts/verify-delivery-manifest.mjs .` در هر اجرای CI)
- `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (ثبت‌شده در اسکریپت `"test"` فایل `package.json`)
- `MANIFEST.json` و `SHA256SUMS.txt` (تولیدشده از فایل‌های واقعی پروژه بدون فایل موقت، فایل مخفی یا ZIP تودرتو)
- `scripts/verify-delivery-manifest.mjs` (اسکریپت مستقل راستی‌آزمایی Manifest، اندازه فایل‌ها و Hashهای SHA-256)
- هماهنگ‌سازی کامل هویت مخزن (`mehranbakhtarani-gif/Billion-app`) و نتایج واقعی Node `24.12.0` در تمام گزارش‌های تحویل.

---

## ۷. اصلاحات پایه قبلی حفظ‌شده در کدبیس
- ارتقای سقف آرتیکل‌های سند (`MAX_VOUCHER_LINES = 5000`) و اتمیک‌سازی انبارگردانی گروهی (`planBulkStocktakingWithCostLayers`, `commitStockAdjustmentOperationalTx`).
- سنددار کردن و انتقال لایه‌های بهای تمام‌شده در انتقال بین انبارها (`planProductWarehouseTransferWithVoucher`).
- قفل تطابق جمع سربرگ سند با مجموع آرتیکل‌ها در کلاینت، سرور، ورکر و مهاجرت `0013`.
- حذف ۱۰۰٪ وابستگی‌های Firebase، تولید `package-lock.json` قطعی، و پیکربندی مستقل `eslint.config.mjs`.
