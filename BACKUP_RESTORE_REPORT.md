# گزارش ممیزی و تست پشتیبان‌گیری و بازیابی (`BACKUP_RESTORE_REPORT.md`)

**مخزن پروژه:** `mehranbakhtarani-gif/Billion-app` (`https://github.com/mehranbakhtarani-gif/Billion-app`) — جزئیات اصالت در `PROVENANCE_AND_CONTRACT_NOTES.md`
**تست‌های خودکار مرتبط:** `tests/backup-restore-roundtrip.test.ts`، `tests/full-remediation-verification.test.ts`

---

## ۱. لایه‌های سه‌گانه پشتیبان‌گیری در Holo-1.12

1. **پشتیبان‌گیری خودکار محلی در IndexedDB و هنگام بستن برنامه (`src/lib/localBackup.ts`):**
   - ذخیره خودکار اسنپ‌شات‌های چرخشی در IndexedDB پس از تغییرات و هنگام رویدادهای `beforeunload`، `pagehide` و `visibilitychange`.
   - قابلیت دانلود مستقیم فایل پشتیبان استاندارد JSON (`downloadBackupFileToDevice`) روی حافظه دستگاه کاربر.
2. **پشتیبان‌گیری ابری چرخشی در Supabase (`listAndPruneSupabaseBackups`):**
   - در هر همگام‌سازی اسنپ‌شات، یک نسخه پشتیبان با پیشوند `<owner_id>__bak__<timestamp>_<revision>` در Supabase ایجاد شده و به‌طور خودکار ۳ نسخه آخر حفظ و نسخه‌های قدیمی‌تر هرس می‌شوند.
3. **خروجی و ورودی کامل فضای کاری (`exportBackupJson` و `importBackupJson`):**
   - پشتیبانی از هر دو فرمت **بسته پشتیبان محلی (`holoo_apex_full_backup_v2`)** و **اسنپ‌شات ابری Supabase (`snapshot_payload` / `records`)**.

---

## ۲. پوشش کامل موجودیت‌ها در پشتیبان‌گیری و بازیابی (Round-Trip Fidelity)

تمامی موجودیت‌های زیر در فایل پشتیبان ذخیره و در بازیابی با حفظ کامل ارتباطات (Foreign Keys / Reference IDs) بازگردانی می‌شوند:
- مشخصات شرکت، تنظیمات روش قیمت‌گذاری انبار و سال‌های مالی بسته‌شده (`profile`)
- درختواره کدینگ حساب‌ها (`accounts`)
- طرف‌حساب‌ها (`parties`)
- کالاها، موجودی‌ها، ارزش ریالی و تمام لایه‌های بهای تمام‌شده (`products` + `costLayers`)
- اسناد حسابداری، آرتیکل‌ها و مهرهای اصالت (`vouchers` + `lines` + `integrityHash`)
- فاکتورهای فروش، خرید، برگشتی، ضایعات و پیش‌فاکتورها (`invoices`)
- چک‌های صیادی دریافتنی و پرداختنی و تاریخچه وضعیت آن‌ها (`cheques`)
- پرسنل، دارایی‌های ثابت و مراکز هزینه (`employees`، `assets`، `costCenters`)
- ارزها و تاریخچه نرخ ارز (`currencies`، `exchangeRates`)
- پرونده‌های واردات، سفارش‌های فروش و پیمانکاری (`importDossiers`، `salesOrders`، `subcontractJobs`)
- اپراتورهای RBAC، لاگ‌های ممیزی، جلسات مغایرت‌گیری بانکی و افزونه‌های فضای کاری (`rbacOperators`، `auditLogs`، `bankReconciliationSessions`، `workspaceExtensions`)

---

## ۳. کنترل‌های امنیتی و صحت حسابداری هنگام بازیابی (`importBackupJson`)

1. **محافظت در برابر فایل‌های خراب یا دستکاری‌شده:**
   - اگر فایل JSON نامعتبر باشد، فاقد آرایه `accounts` یا `vouchers` باشد، یا کدینگ حساب‌ها خالی باشد، بازیابی پیش از اعمال هرگونه تغییر متوقف شده و داده‌های فعلی کاربر دست‌نخورده باقی می‌مانند.
2. **اعتبارسنجی توازن و ساختار اسناد هنگام بازیابی:**
   - تنها اسنادی پذیرفته می‌شوند که دارای حداقل ۲ آرتیکل معتبر با مبالغ غیرمنفی و کد حساب معتبر باشند.
3. **تست خودکار بازگشت به نقطه قبل (Round-Trip Verification):**
   - در `tests/backup-restore-roundtrip.test.ts` اثبات شده است که پس از خروجی گرفتن از کل فضای کاری، تغییر یا پاک شدن داده‌ها، و بازیابی مجدد فایل پشتیبان:
     - تراز آزمایشی (`Trial Balance`)، سود و زیان (`Income Statement`)، ترازنامه (`Balance Sheet`)، مانده طرف‌حساب‌ها و ارزش لایه‌های انبار با اختلاف **۰ ریال** دقیقاً به حالت پیش از تغییر بازمی‌گردند.
