# گزارش تفصیلی اصلاحات اعمال‌شده (`FIX_LOG.md`)

**وضعیت مخزن در محیط تحویل:** بدون پوشه `.git` محلی (`PATCH_STATUS.txt`) — هیچ شاخه/کامیت/پچ ساختگی ادعا نشده است. جزئیات قراردادها و ریسک‌های سازگاری در `PROVENANCE_AND_CONTRACT_NOTES.md` و خروجی واقعی تست‌ها در `TEST_VERIFICATION_REPORT.md` ثبت شده است.

---

## ۱. تکمیل یکسان RBAC سه‌نقشی × ۱۶ کلکسیون در Worker، Express و PostgreSQL

### فایل‌های تغییریافته
- `worker/index.js`
- `server.ts`
- `supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql`

### شرح فنی اصلاح
- ماتریس کامل و یکسان `RBAC_COLLECTION_MATRIX` برای سه نقش `admin` (`مهران`)، `accountant` (`احسان`) و `store_clerk` (`مغازه`) روی تمامی ۱۶ مجموعه حسابداری و عملیات `read`، `upsert` و `delete` اعمال شد.
- مسیر `/api/supabase/accounting/transactions` و مسیرهای تک‌رکوردی (`GET`/`PUT`/`DELETE /api/supabase/accounting/records/:collection/:recordId`) و مسیرهای حساس (`/pull`, `/sync`, `/backups`, `/snapshots`, `/workspace-extensions`, `/reset`, `/migration/inventory`, `/auth/devices`, `/auth/device/revoke`, `/auth/device/enrollment-grant`) همگی در Worker و Express به شکل هم‌تراز محافظت شدند.
- فید تغییرات `/api/supabase/accounting/changes` رویدادهای کلکسیون‌های غیرمجاز هر نقش را فیلتر می‌کند در حالی که `nextCursor` را به‌طور یکنواخت پیش می‌برد.
- در مهاجرت `0015` توابع سطح پایگاه داده `holoo_assert_device_workspace_role` و `holoo_assert_device_collection_permission` به RPCهای حسابداری، افزونه‌های فضای کاری و اسنپ‌شات متصل شدند و خطای `42501` در Worker و Express به HTTP `403` نگاشت شد.

---

## ۲. حذف آسیب‌پذیری Bootstrap با رمز اشتراکی و پیاده‌سازی Out-of-Band First-Admin Bootstrap

### فایل‌های تغییریافته
- `supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql`
- `worker/index.js`
- `server.ts`

### شرح فنی اصلاح
- مسیر ناامن ثبت مدیر اول با رمز اشتراکی `DEVICE_ENROLLMENT_SECRET` و صرفاً برچسب `مهران` به‌طور کامل حذف شد. ارسال `DEVICE_ENROLLMENT_SECRET` با کد `403 SHARED_BOOTSTRAP_SECRET_DISABLED` مسدود می‌شود.
- جدول `holoo_apex_enrollment_grants` به ستون‌های `grant_kind` (`initial_admin_bootstrap` / `admin_issued`) و `expected_device_id` و ایندکس یکتای `idx_holoo_one_bootstrap_grant_per_workspace` مجهز شد.
- تابع مدیریتی `public.holoo_provision_workspace_bootstrap_grant` (صرفاً قابل فراخوانی با `service_role` / Out-of-Band) برای صدور یک توکن یک‌بارمصرف متصل به فضای کاری و شناسه دستگاه مدیر اضافه شد.
- تابع اتمیک `holoo_enroll_trusted_device` تحت `pg_advisory_xact_lock` وضعیت `BOOTSTRAP_DEVICE_MISMATCH` و `BOOTSTRAP_ALREADY_COMPLETED` و جلوگیری از race و replay را در سطح PostgreSQL تضمین می‌کند.

---

## ۳. ارتقای کامل امنیت رمزنگاری P2P Mesh به پروتکل v3

### فایل‌های تغییریافته
- `src/lib/p2pMeshSync.ts`
- `src/hooks/useLocalFirstMeshSync.ts`

### شرح فنی اصلاح
- حذف کامل الگوریتم‌های ضعیف و ارتقا به `htag3_` و `hmac3_` (پروتکل v3) با رد قطعی پیشوندهای قدیمی (`mtag_`, `mmac_`, `htag2_`, `hmac2_`).
- الزام قدرت گذرواژه (`MIN_MESH_PASSPHRASE_LENGTH = 12`، حداقل آنتروپی `40` بیت، خطای `MeshWeakPassphraseError`) و حذف گذرواژه پیش‌فرض ناامن از مسیر عملیاتی.
- اشتقاق کلید وابسته به فضای کاری (`workspaceId`) از طریق PBKDF2-SHA256 + HKDF-SHA256 با جداسازی کامل دامنه کلیدها (`auth-tag`, `envelope-mac`, `aes-gcm`, `direct-hmac`).
- استفاده از سریالایز Canonical JSON برای ورودی MAC جهت جلوگیری کامل از برخورد/تزریق جداکننده (`|`, `,`, `\u001f`).
- Fail-Closed در `generateSecureMeshPassphrase` بدون هرگونه fallback به `Math.random()`.

---

## ۴. یکپارچه‌سازی مرز عدد صحیح امن ریالی (`±MAX_SAFE_INTEGER`) در تمام موتورهای مالی

### فایل‌های تغییریافته
- `src/lib/moneyMath.ts`
- `src/lib/accountingEngine.ts`
- `src/lib/enterpriseAccounting.ts`
- `src/lib/inventoryCostingEngine.ts`
- `src/lib/sandboxEngine.ts`
- `src/lib/iranStatutoryParams.ts`

### شرح فنی اصلاح
- تمامی تجمیع‌های مالی (تراز آزمایشی، دفتر کل/معین/تفصیلی، مرور حساب‌ها، جریان نقد، سود و زیان مراکز هزینه، سودآوری کالا، گزارش فصلی ۱۶۹، ارزش افزوده، مرور سنی بدهکاران، پورسانت وصولی، حقوق و دستمزد و مالیات ماهانه، بهای تمام‌شده واردات و انبار، و شبیه‌ساز سندباکس) به جمع `BigInt` و بررسی مرزی `assertSafeIrrNumber` / `IrrBoundaryError` مجهز شدند تا هیچ سرریز یا اعشار ریالی به صورت خاموش رخ ندهد.

---

## ۵. راستی‌آزمایی Fail-Closed آرشیو Outbox و تضمین سلامت بازیابی از Remote Restore

### فایل‌های تغییریافته
- `src/lib/syncConflictResolver.ts`
- `src/lib/dualCloudSync.ts`
- `src/lib/operationalDb.ts`
- `src/lib/localFolderDexieDb.ts`
- `src/hooks/useDualCloudSync.ts`

### شرح فنی اصلاح
- تعریف `OutboxArchiveResult` و `combineOutboxArchiveResults` با کدهای خطای صریح (`OUTBOX_ARCHIVE_IDB_UNAVAILABLE`, `OUTBOX_ARCHIVE_TX_FAILED`, `OUTBOX_ARCHIVE_INCOMPLETE`).
- حذف بازگشت خاموش `0` هنگام در دسترس نبودن IndexedDB/Dexie (Fail-Closed در همه محیط‌ها).
- شمارش اولیه `expectedCount`، آرشیو اتمیک، و اجرای تراکنش راستی‌آزمایی جدید پس از commit (`verifiedRemainingPendingCount === 0`) پیش از اجازه اجرای `applyRemoteImport`.
- در صورت شکست یا استثنای `applyRemoteImport`، بازیابی با `blockedReason: 'REMOTE_IMPORT_FAILED'` و `recoverableBackupPreserved: true` گزارش می‌شود در حالی که بکاپ پیش از بازیابی و عملیات آرشیوشده Outbox کاملاً دست‌نخورده و قابل بازیابی باقی می‌مانند.

---

## ۶. تست‌های رگرسیون جدید و به‌روزرسانی مجموعه تست‌ها (۳۷ مجموعه تست)

### فایل‌های تغییریافته
- `tests/comprehensive-security-rbac-bootstrap-p2p-irr-outbox.test.ts` (جدید — ۵ بخش کامل)
- `package.json` (ثبت تست جدید در اسکریپت `test`)
- به‌روزرسانی تست‌های قدیمی قرارداد، Bootstrap و پروتکل P2P v3 (`accounting-supabase-api-contract.test.ts`, `device-auth-contract.test.ts`, `supabase-device-presence.test.ts`, `local-mesh-lww-outbox.test.ts`, `enterprise-mesh-atomicity-audit.test.ts`, `cloudflare-worker-accounting.test.ts`, `full-remediation-verification.test.ts`, `autonomous-deep-erp-audit-regression.test.ts`, `deep-audit-3device-bigint.test.ts`, `deep-erp-hardening-audit.test.ts`).

---

## ۷. اصلاحات پایه قبلی حفظ‌شده در کدبیس
- ارتقای سقف آرتیکل‌های سند (`MAX_VOUCHER_LINES = 5000`) و اتمیک‌سازی انبارگردانی گروهی (`planBulkStocktakingWithCostLayers`, `commitStockAdjustmentOperationalTx`).
- سنددار کردن و انتقال لایه‌های بهای تمام‌شده در انتقال بین انبارها (`planProductWarehouseTransferWithVoucher`).
- قفل تطابق جمع سربرگ سند با مجموع آرتیکل‌ها در کلاینت، سرور، ورکر و مهاجرت `0013`.
- حذف ۱۰۰٪ وابستگی‌های Firebase، تولید `package-lock.json` قطعی، و پیکربندی مستقل `eslint.config.mjs`.
