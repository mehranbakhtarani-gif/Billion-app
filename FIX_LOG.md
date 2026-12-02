# گزارش تفصیلی اصلاحات اعمال‌شده (`FIX_LOG.md`)

**وضعیت مخزن در محیط تحویل:** بدون پوشه `.git` محلی — تاریخچه شاخه/کامیت گیت در این فضای کاری موجود نیست و جزئیات کامل قراردادها، مهاجرت `0014`/`0015` و سازگاری در `PROVENANCE_AND_CONTRACT_NOTES.md` مستند شده است.

---

## ۱. رفع محدودیت ۱۰۰ آرتیکل و اتمیک‌سازی انبارگردانی گروهی (Stage 8)

### فایل‌های تغییریافته
- `src/lib/accountingEngine.ts`
- `src/lib/operationalDb.ts`
- `src/context/AccountingContext.tsx`

### شرح فنی اصلاح
1. **ارتقای سقف آرتیکل‌های سند (`MAX_VOUCHER_LINES = 5000`):**
   - در `src/lib/accountingEngine.ts` ثابت `MAX_VOUCHER_LINES = 5000` تعریف و در `validateVoucherPayload` بررسی صریح `payload.lines.length > MAX_VOUCHER_LINES` اضافه شد.
   - تمامی برش‌های `.slice(0, 100)` در `src/context/AccountingContext.tsx` (در توابع `createVoucher`، `updateVoucher`، `cancelInvoice` و `convertProformaToSale`) به `.slice(0, MAX_VOUCHER_LINES)` تبدیل شدند.
2. **موتور برنامه‌ریزی اتمیک انبارگردانی گروهی (`planBulkStocktakingWithCostLayers`):**
   - پیش از هرگونه تغییر در حافظه یا IndexedDB، تمام اقلام شمارش‌شده اعتبارسنجی می‌شوند (جلوگیری از ثبت در سال مالی بسته‌شده، جلوگیری از مقدار منفی یا غیرعددی، تجمیع شناسه‌های تکراری، و محاسبه لایه‌های FIFO / میانگین موزون).
   - سند تجمیعی دائم با آرتیکل‌های کامل (`10501` موجودی انبار در برابر `80401` کسری انبارگردانی یا `40201` اضافات انبارگردانی) تولید و با `computeVoucherIntegrityHash` مهروموم می‌شود.
3. **تراکنش اتمیک IndexedDB (`commitStockAdjustmentOperationalTx`):**
   - در `src/lib/operationalDb.ts` تراکنش واحد `readwrite` روی دو جدول `products` و `vouchers` اعتبارسنجی توازن سند و صحت رکوردهای کالا را پیش از `put` انجام می‌دهد و در صورت هرگونه خطا کل تراکنش را `abort()` می‌کند تا هیچ تغییر ناقصی ذخیره نشود.

---

## ۲. سنددار کردن و انتقال لایه‌های بهای تمام‌شده در حواله انتقال بین انبارها (Stage 8)

### فایل‌های تغییریافته
- `src/lib/accountingEngine.ts`
- `src/context/AccountingContext.tsx`

### شرح فنی اصلاح
- تابع `planProductWarehouseTransferWithVoucher` در `src/lib/accountingEngine.ts` پیاده‌سازی شد.
- هنگام انتقال کالا از انبار مبدأ به انبار مقصد:
  1. فیلد `warehouse` در تمام لایه‌های فعال `costLayers` کالا به انبار مقصد منتقل می‌شود تا ردیابی FIFO/MWA در انبار جدید دقیق بماند.
  2. اثر سود و زیانی انتقال برابر صفر (`pnlImpactIrr === 0`) حفظ می‌شود.
  3. یک سند حسابداری قطعی و مهروموم‌شده (`status: 'permanent'`) روی حساب `10501` (بدهکار: انبار مقصد / بستانکار: انبار مبدأ) به ارزش ریالی دقیق لایه‌های منتقل‌شده صادر می‌گردد.
  4. تغییرات کالا و سند انتقال در یک تراکنش واحد `commitStockAdjustmentOperationalTx` در IndexedDB ثبت شده و در `auditLogs` با شناسه سند و نام انبار قدیم/جدید لاگ می‌شود.

---

## ۳. قفل تطابق جمع سربرگ سند با مجموع آرتیکل‌ها در سرور، ورکر و PostgreSQL (Stage 4 & Stage 7)

### فایل‌های تغییریافته
- `server.ts`
- `worker/index.js`
- `supabase/migrations/202611300013_voucher_header_sum_and_audit_hardening.sql`

### شرح فنی اصلاح
- در `validateSnapshotVouchersBalanced` (`server.ts`) و `validateVoucherLinesCheck` (`worker/index.js`) بررسی شد که:
  1. تعداد آرتیکل‌ها بین ۲ تا ۵۰۰۰ ردیف باشد.
  2. تمامی مبالغ بدهکار و بستانکار عدد صحیح ریالی (`Number.isSafeInteger` و `BigInt`) باشند.
  3. در صورت وجود `totalDebit` یا `totalCredit` در سربرگ سند، مقدار آن‌ها دقیقاً با مجموع `BigInt` بدهکار و بستانکار آرتیکل‌ها برابر باشد؛ در غیر این صورت درخواست با کد `422 UNBALANCED_VOUCHER_REJECTED` رد می‌شود.
- مهاجرت `202611300013_voucher_header_sum_and_audit_hardening.sql` همین قانون را در تریگر PostgreSQL (`holoo_enforce_balanced_voucher_record`) به همراه دستورالعمل بازگشت (`ROLLBACK PATH`) اعمال می‌کند.

---

## ۴. همگام‌سازی Lockfile و استانداردسازی CI/CD (Stage 3)

### فایل‌های تغییریافته
- `package-lock.json`
- `.github/workflows/ci.yml`
- `.github/workflows/migration-ci.yml`

### شرح فنی اصلاح
- فایل `package-lock.json` منطبق با `package.json` و عاری از هرگونه پکیج Firebase تولید و قفل شد.
- گردش‌کار `.github/workflows/migration-ci.yml` از `bun install --no-save` به Node.js `24.12.0` و `npm ci --no-audit --no-fund` تغییر یافت و شاخه `audit/fix-holo-1.12` به `.github/workflows/ci.yml` افزوده شد.
