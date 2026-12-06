> **یادداشت اعتبار سند — 2026-12-06:** این فایل گزارش تاریخی ممیزی اولیه است و وضعیت فعلی دیتابیس، نقش‌ها، مجوزها یا تعداد مهاجرت‌های اعمال‌شده را توصیف نمی‌کند. برای وضعیت جاری، بخش «Current verified state — 2026-12-06» در `MIGRATION_FIREBASE_TO_SUPABASE.md` را ببینید. ساختار واقعی فعلی از مهاجرت‌های مرتب‌شده `supabase/migrations/` و بررسی read-only محیط Supabase استخراج شده است. `supabase/schema.sql` فقط سازگاری Legacy V1 است و جایگزین مهاجرت‌های فعلی نیست.

# گزارش ممیزی معماری پایگاه داده و مهاجرت‌های Supabase (`DATABASE_AUDIT.md`)

**پروژه:** Holo-1.12
**موتور پایگاه داده ابری:** PostgreSQL (Supabase) + پایگاه داده عملیاتی محلی IndexedDB (`holoo_apex_operational_db_v1`)
**تعداد مهاجرت‌های نسخه‌دار بررسی‌شده:** ۱۳ فایل (`202611300001` تا `202611300013`)

---

## ۱. فهرست کامل ۱۵ جدول PostgreSQL، کلیدها، ایندکس‌ها و سیاست‌های RLS

| ردیف | نام جدول | کلید اصلی (Primary Key) | کلیدهای خارجی و محدودیت‌های یکتا (FK / Unique) | وضعیت RLS و دسترسی نقش‌ها |
| :--- | :--- | :--- | :--- | :--- |
| ۱ | `public.holoo_apex_records` | `(workspace_id, collection_name, record_id)` | ایندکس یکتای شماره سند در سال مالی: `idx_holoo_apex_records_voucher_sequence` روی `(workspace_id, fiscal_year, sequence_no) WHERE collection_name = 'vouchers' AND deleted_at IS NULL` | **RLS فعال**؛ مسدود برای `anon`، مجاز برای `authenticated` فقط در صورت عضویت فعال در `holoo_tenant_memberships`، دسترسی کامل برای `service_role` |
| ۲ | `public.holoo_apex_voucher_counters` | `(workspace_id, fiscal_year)` | `CHECK (last_voucher_number >= 0)` | **RLS فعال** (`holoo_deny_client_holoo_apex_voucher_counters`)؛ فقط `service_role` از طریق RPC |
| ۳ | `public.holoo_apex_operation_ledger` | `(workspace_id, operation_id)` | ثبت هش درخواست (`request_hash`) برای Idempotency قطعی | **RLS فعال** (`holoo_deny_client_holoo_apex_operation_ledger`)؛ فقط `service_role` |
| ۴ | `public.holoo_apex_change_counters` | `workspace_id` | `CHECK (last_change_id >= 0)` | **RLS فعال** (`holoo_deny_client_holoo_apex_change_counters`)؛ فقط `service_role` |
| ۵ | `public.holoo_apex_change_events` | `(workspace_id, change_id)` | ایندکس‌های `(workspace_id, collection_name, change_id)` و `(workspace_id, record_id, change_id DESC)` | **RLS فعال** (`holoo_deny_client_holoo_apex_change_events`)؛ فقط `service_role` |
| ۶ | `public.holoo_apex_workspace_extensions` | `workspace_id` | ستون `version bigint` برای کنترل هم‌زمانی خوش‌بینانه (OCC) | **RLS فعال** (`holoo_deny_client_holoo_apex_workspace_extensions`)؛ فقط `service_role` |
| ۷ | `public.holoo_apex_device_presence` | `(workspace_id, device_id)` | ایندکس `(workspace_id, last_seen_at DESC)` | **RLS فعال** (`holoo_deny_client_holoo_apex_device_presence`)؛ فقط `service_role` |
| ۸ | `public.holoo_apex_workspace_snapshots` | `id (uuid)` | ایندکس `(workspace_id, created_at DESC)` | **RLS فعال**؛ سیاست عضویت تِننت برای `authenticated` و مسدود برای `anon` |
| ۹ | `public.holoo_apex_workspaces` | `owner_id` | `CHECK (conflict_policy IN ('last_write_wins', 'first_write_wins'))` | **RLS فعال**؛ ایزولاسیون بر اساس `auth.uid()` یا عضویت تِننت |
| ۱۰ | `public.holoo_apex_audit_log` | `id (bigint identity)` | ایندکس `(owner_id, created_at DESC)`، غیرقابل حذف در Reset (`immutable_audit`) | **RLS فعال**؛ ایزولاسیون بر اساس `owner_id` |
| ۱۱ | `public.holoo_tenant_memberships` | `(workspace_id, user_uid)` | `CHECK (role IN ('owner', 'admin', 'accountant', 'viewer'))` | **RLS فعال**؛ کاربر فقط عضویت‌های خود را می‌بیند (`user_uid = auth.uid()::text`) |
| ۱۲ | `public.holoo_apex_fiscal_periods` | `(workspace_id, fiscal_year)` | `CHECK (status IN ('open', 'closed'))` | **RLS فعال** (`holoo_deny_client_holoo_apex_fiscal_periods`)؛ فقط `service_role` |
| ۱۳ | `public.holoo_apex_trusted_devices` | `(workspace_id, device_id)` | `CHECK (device_label IN ('مهران', 'احسان', 'مغازه'))`، `CHECK (status IN ('active', 'revoked'))` | **RLS فعال** (`holoo_deny_client_holoo_apex_trusted_devices`)؛ فقط `service_role` |
| ۱۴ | `public.holoo_apex_device_sessions` | `session_id (uuid)` | کلید خارجی `fk_holoo_device_session_trusted` به `holoo_apex_trusted_devices(workspace_id, device_id) ON DELETE CASCADE` + ایندکس پوششی `idx_holoo_apex_device_sessions_trusted_fk` | **RLS فعال** (`holoo_deny_client_holoo_apex_device_sessions`)؛ فقط `service_role` |
| ۱۵ | `public.holoo_apex_auth_rate_limits` | `rate_key` | ایندکس `(reset_at)` برای پاکسازی پنجره‌های زمانی | **RLS فعال** (`holoo_deny_client_holoo_apex_auth_rate_limits`)؛ فقط `service_role` |

---

## ۲. توابع RPC اتمیک و تریگرهای محافظ یکپارچگی مالی در PostgreSQL

1. **`public.holoo_reserve_voucher_number(p_workspace_id, p_fiscal_year, p_operation_id, p_request_hash, p_device_id)`:**
   - رزرو اتمیک و بدون تداخل شماره سند در هر سال مالی با ثبت هم‌زمان در `holoo_apex_operation_ledger` برای جلوگیری از مصرف شماره تکراری در تلاش‌های مجدد شبکه.
2. **`public.holoo_apply_accounting_mutation(...)` و `public.holoo_apply_accounting_batch(...)`:**
   - اجرای اتمیک تا ۱۰۰۰ تغییر هم‌زمان در یک تراکنش ACID با مرتب‌سازی قطعی قفل‌ها (`ORDER BY collectionName, recordId`) جهت پیشگیری از Deadlock، کنترل نسخه خوش‌بینانه (`record_version = v_expected_version` با کد خطای `40001` در تعارض)، و ثبت خودکار رویداد در `holoo_apex_change_events`.
3. **`public.holoo_enforce_balanced_voucher_record()` (ارتقایافته در مهاجرت `0012` و `0013`):**
   - تریگر `BEFORE INSERT OR UPDATE` روی `holoo_apex_records` که تضمین می‌کند:
     - هر سند حداقل ۲ و حداکثر ۵۰۰۰ آرتیکل دارد.
     - هیچ مبلغ منفی، صفر، اعشاری (`v_debit <> trunc(v_debit)`) یا دوطرفه (بدهکار و بستانکار هم‌زمان) پذیرفته نمی‌شود.
     - مجموع بدهکار آرتیکل‌ها با مجموع بستانکار آرتیکل‌ها دقیقاً برابر و بزرگ‌تر از صفر است.
     - مقادیر `totalDebit` و `totalCredit` سربرگ سند دقیقاً با مجموع عدد صحیح آرتیکل‌ها برابر است.

---

## ۳. ترتیب اجرای مهاجرت‌ها و مسیر بازگشت (Rollback)

تمامی ۱۳ فایل موجود در `supabase/migrations/` به‌صورت افزایشی (`CREATE TABLE IF NOT EXISTS`، `CREATE OR REPLACE FUNCTION`، `DROP TRIGGER IF EXISTS`) طراحی شده‌اند و به ترتیب شماره‌گذاری `202611300001` تا `202611300013` قابل اجرا هستند. در انتهای مهاجرت جدید `202611300013_voucher_header_sum_and_audit_hardening.sql` دستورالعمل صریح بازگشت به نسخه `0012` بدون از دست رفتن داده‌ها مستند شده است.
