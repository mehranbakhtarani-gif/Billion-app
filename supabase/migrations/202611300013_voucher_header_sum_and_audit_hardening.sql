-- ============================================================================
-- Migration 0013: Voucher Header-vs-Lines Sum Integrity & 5,000-Line Bulk
-- Stocktaking Ceiling
-- ============================================================================
-- Additive, idempotent migration built on top of Migrations 0001-0012.
-- 1. Enforces max 5,000 voucher lines per record (supporting bulk stocktaking
--    batches up to 2,500 adjusted SKUs in a single consolidated voucher).
-- 2. Enforces that top-level payload.totalDebit and payload.totalCredit (when
--    present) are exact integer Rials matching SUM(lines.debit) and
--    SUM(lines.credit), preventing any line-truncation vs header-sum mismatch.
-- ============================================================================

create or replace function public.holoo_enforce_balanced_voucher_record()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_lines jsonb;
  v_line jsonb;
  v_debit numeric;
  v_credit numeric;
  v_header_debit numeric;
  v_header_credit numeric;
  v_total_debit bigint := 0;
  v_total_credit bigint := 0;
  v_line_count integer := 0;
begin
  if new.collection_name <> 'vouchers' or new.deleted_at is not null then
    return new;
  end if;

  v_lines := new.payload -> 'lines';
  if v_lines is null or jsonb_typeof(v_lines) <> 'array' or jsonb_array_length(v_lines) < 2 then
    raise exception 'Double-entry balance lock: voucher must contain at least 2 lines'
      using errcode = '22023';
  end if;

  if jsonb_array_length(v_lines) > 5000 then
    raise exception 'Double-entry balance lock: voucher line count (%) exceeds maximum allowed (5000)',
      jsonb_array_length(v_lines)
      using errcode = '22023';
  end if;

  for v_line in select value from jsonb_array_elements(v_lines)
  loop
    v_line_count := v_line_count + 1;
    v_debit := coalesce((v_line ->> 'debit')::numeric, 0);
    v_credit := coalesce((v_line ->> 'credit')::numeric, 0);

    if v_debit < 0 or v_credit < 0 then
      raise exception 'Double-entry balance lock: negative debit/credit not allowed'
        using errcode = '22023';
    end if;

    if v_debit <> trunc(v_debit) or v_credit <> trunc(v_credit) then
      raise exception 'Double-entry balance lock: non-integer Rial debit/credit not allowed'
        using errcode = '22023';
    end if;

    if v_debit = 0 and v_credit = 0 then
      raise exception 'Double-entry balance lock: zero-amount voucher line not allowed'
        using errcode = '22023';
    end if;

    if v_debit > 0 and v_credit > 0 then
      raise exception 'Double-entry balance lock: dual-sided debit and credit line not allowed'
        using errcode = '22023';
    end if;

    v_total_debit := v_total_debit + v_debit::bigint;
    v_total_credit := v_total_credit + v_credit::bigint;
  end loop;

  if v_line_count < 2 or v_total_debit <= 0 or v_total_debit <> v_total_credit then
    raise exception 'Double-entry balance lock: unbalanced voucher (debit=% vs credit=%)',
      v_total_debit, v_total_credit
      using errcode = '22023';
  end if;

  if (new.payload ? 'totalDebit') and jsonb_typeof(new.payload -> 'totalDebit') <> 'null' then
    v_header_debit := (new.payload ->> 'totalDebit')::numeric;
    if v_header_debit <> trunc(v_header_debit) or v_header_debit::bigint <> v_total_debit then
      raise exception 'Double-entry balance lock: header totalDebit (%) does not equal sum of line debits (%)',
        v_header_debit, v_total_debit
        using errcode = '22023';
    end if;
  end if;

  if (new.payload ? 'totalCredit') and jsonb_typeof(new.payload -> 'totalCredit') <> 'null' then
    v_header_credit := (new.payload ->> 'totalCredit')::numeric;
    if v_header_credit <> trunc(v_header_credit) or v_header_credit::bigint <> v_total_credit then
      raise exception 'Double-entry balance lock: header totalCredit (%) does not equal sum of line credits (%)',
        v_header_credit, v_total_credit
        using errcode = '22023';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_holoo_enforce_balanced_voucher on public.holoo_apex_records;
create trigger trg_holoo_enforce_balanced_voucher
  before insert or update on public.holoo_apex_records
  for each row
  execute function public.holoo_enforce_balanced_voucher_record();

-- ============================================================================
-- ROLLBACK PATH (for reverting Migration 0013 back to Migration 0012 state):
-- ============================================================================
-- To roll back Migration 0013 without data loss, re-apply the function
-- definition from 202611300012_hardening_rls_fk_indexes_and_integer_balance.sql
-- (lines 10-72), which preserves the integer-Rial line balance trigger.
-- ============================================================================
