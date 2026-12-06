-- Keep PostgreSQL's numeric range aligned with the JavaScript safe-integer Rial contract.
-- The prior bigint-only guard accepted values that JavaScript cannot represent exactly.
create or replace function public.holoo_enforce_balanced_voucher_record()
returns trigger
language plpgsql
set search_path = public
as $fn$
declare
  v_lines jsonb;
  v_line jsonb;
  v_debit numeric;
  v_credit numeric;
  v_total_debit numeric := 0;
  v_total_credit numeric := 0;
  v_header_debit numeric;
  v_header_credit numeric;
  v_line_count integer := 0;
  v_max_safe_rial constant numeric := 9007199254740991;
begin
  if new.collection_name <> 'vouchers' or new.deleted_at is not null then
    return new;
  end if;

  v_lines := new.payload -> 'lines';
  if v_lines is null or jsonb_typeof(v_lines) <> 'array' or jsonb_array_length(v_lines) < 2 then
    raise exception 'Double-entry balance lock: voucher must contain at least 2 lines'
      using errcode = '22023';
  end if;

  v_header_debit := coalesce((new.payload ->> 'totalDebit')::numeric, 0);
  v_header_credit := coalesce((new.payload ->> 'totalCredit')::numeric, 0);
  if v_header_debit < 0 or v_header_credit < 0
     or v_header_debit <> trunc(v_header_debit)
     or v_header_credit <> trunc(v_header_credit)
     or v_header_debit > v_max_safe_rial
     or v_header_credit > v_max_safe_rial then
    raise exception 'Double-entry balance lock: voucher header outside safe integer Rial range'
      using errcode = '22023';
  end if;

  for v_line in select value from jsonb_array_elements(v_lines)
  loop
    v_line_count := v_line_count + 1;
    v_debit := coalesce((v_line ->> 'debit')::numeric, 0);
    v_credit := coalesce((v_line ->> 'credit')::numeric, 0);

    if v_debit::text in ('NaN', 'Infinity', '-Infinity')
       or v_credit::text in ('NaN', 'Infinity', '-Infinity')
       or v_debit < 0 or v_credit < 0 then
      raise exception 'Double-entry balance lock: invalid or negative debit/credit'
        using errcode = '22023';
    end if;

    if v_debit <> trunc(v_debit) or v_credit <> trunc(v_credit) then
      raise exception 'Double-entry balance lock: non-integer Rial debit/credit not allowed'
        using errcode = '22023';
    end if;

    if v_debit > v_max_safe_rial or v_credit > v_max_safe_rial then
      raise exception 'Double-entry balance lock: line outside safe integer Rial range'
        using errcode = '22003';
    end if;

    if v_debit = 0 and v_credit = 0 then
      raise exception 'Double-entry balance lock: zero-amount voucher line not allowed'
        using errcode = '22023';
    end if;

    if v_debit > 0 and v_credit > 0 then
      raise exception 'Double-entry balance lock: dual-sided debit and credit line not allowed'
        using errcode = '22023';
    end if;

    v_total_debit := v_total_debit + v_debit;
    v_total_credit := v_total_credit + v_credit;
    if v_total_debit > v_max_safe_rial or v_total_credit > v_max_safe_rial then
      raise exception 'Double-entry balance lock: voucher total outside safe integer Rial range'
        using errcode = '22003';
    end if;
  end loop;

  if v_line_count < 2
     or v_total_debit <= 0
     or v_total_debit <> v_total_credit
     or v_header_debit <> v_total_debit
     or v_header_credit <> v_total_credit then
    raise exception 'Double-entry balance lock: header/line totals are not exactly balanced (debit=% vs credit=%)',
      v_total_debit, v_total_credit
      using errcode = '22023';
  end if;

  return new;
end;
$fn$;
-- ============================================================================
-- Migration 0017: Database-enforced immutability for permanent vouchers.
-- Draft vouchers remain editable/deletable. A permanent voucher may only be
-- renumbered (with its matching sequence_no) and have transport metadata updated.
-- Financial payload, FX metadata, references, reversal lineage and audit fields
-- are immutable after posting. Workspace reset remains available only through
-- the service_role-only audited reset RPC below.
-- ============================================================================

create or replace function public.holoo_guard_permanent_voucher_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_old_number bigint;
  v_new_number bigint;
  v_allowed_payload_keys text[] := array['voucherNumber', 'integrityHash', '_version', 'updatedByDevice'];
begin
  if tg_op = 'INSERT' then
    if new.collection_name = 'vouchers'
       and new.deleted_at is null
       and new.payload ->> 'status' = 'permanent'
       and left(coalesce(new.payload ->> 'integrityHash', ''), 7) <> 'vseal3_' then
      raise exception 'PERMANENT_VOUCHER_REQUIRES_INTEGRITY_SEAL'
        using errcode = '23514';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.collection_name = 'vouchers'
       and old.payload ->> 'status' = 'permanent'
       and current_setting('holoo.allow_permanent_voucher_reset', true) is distinct from 'on' then
      raise exception 'PERMANENT_VOUCHER_IMMUTABLE_USE_REVERSAL'
        using errcode = '42501';
    end if;
    return old;
  end if;

  if old.collection_name = 'vouchers'
     and old.payload ->> 'status' = 'permanent'
     and current_setting('holoo.allow_permanent_voucher_reset', true) is distinct from 'on' then

    if new.workspace_id is distinct from old.workspace_id
       or new.collection_name is distinct from old.collection_name
       or new.record_id is distinct from old.record_id
       or new.fiscal_year is distinct from old.fiscal_year
       or new.deleted_at is distinct from old.deleted_at
       or new.created_at is distinct from old.created_at
       or new.record_version <> old.record_version + 1
       or new.payload ->> 'status' is distinct from 'permanent'
       or (old.payload - v_allowed_payload_keys) is distinct from (new.payload - v_allowed_payload_keys) then
      raise exception 'PERMANENT_VOUCHER_FINANCIAL_CONTENT_IMMUTABLE'
        using errcode = '42501';
    end if;

    v_old_number := nullif(old.payload ->> 'voucherNumber', '')::bigint;
    v_new_number := nullif(new.payload ->> 'voucherNumber', '')::bigint;
    if v_new_number is null or v_new_number <= 0 then
      raise exception 'PERMANENT_VOUCHER_NUMBER_INVALID'
        using errcode = '22023';
    end if;

    if v_new_number is distinct from v_old_number then
      if new.sequence_no is distinct from v_new_number then
        raise exception 'PERMANENT_VOUCHER_RENUMBER_SEQUENCE_MISMATCH'
          using errcode = '22023';
      end if;
    elsif new.sequence_no is distinct from old.sequence_no then
      raise exception 'PERMANENT_VOUCHER_SEQUENCE_IMMUTABLE'
        using errcode = '42501';
    elsif new.payload ->> 'integrityHash' is distinct from old.payload ->> 'integrityHash' then
      raise exception 'PERMANENT_VOUCHER_SEAL_IMMUTABLE'
        using errcode = '42501';
    end if;
  end if;

  if new.collection_name = 'vouchers'
     and new.deleted_at is null
     and new.payload ->> 'status' = 'permanent'
     and (coalesce(new.payload ->> 'integrityHash', '') = '' or (tg_op = 'UPDATE' and old.payload ->> 'status' is distinct from 'permanent' and left(coalesce(new.payload ->> 'integrityHash', ''), 7) <> 'vseal3_')) then
    raise exception 'PERMANENT_VOUCHER_REQUIRES_INTEGRITY_SEAL'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke all on function public.holoo_guard_permanent_voucher_mutation()
  from public, anon, authenticated, service_role;

drop trigger if exists holoo_apex_records_permanent_voucher_immutable
  on public.holoo_apex_records;

create trigger holoo_apex_records_permanent_voucher_immutable
  before insert or update or delete on public.holoo_apex_records
  for each row
  execute function public.holoo_guard_permanent_voucher_mutation();

-- Posted invoices are also accounting records. Their commercial/tax payload is immutable;
-- settlement is represented by a separate permanent treasury voucher, and cancellation
-- is represented by a permanent reversal voucher. Proformas remain editable until conversion.
create or replace function public.holoo_guard_posted_invoice_mutation()
returns trigger
language plpgsql
set search_path = public
as $fn$
declare
  v_paid_delta numeric;
  v_credit_delta numeric;
  v_mutable_keys text[] := array[
    'status', 'paidCash', 'paidBank', 'paidCheque', 'creditAmount',
    'lastSettlementVoucherId', '_version', 'updatedByDevice'
  ];
begin
  if tg_op = 'DELETE' then
    if old.collection_name <> 'invoices' then
      return old;
    end if;
    if current_setting('holoo.allow_permanent_voucher_reset', true) = 'on' then
      return old;
    end if;
    raise exception 'INVOICE_RECORDS_ARE_IMMUTABLE_USE_CANCELLATION'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if new.collection_name <> 'invoices' then
      return new;
    end if;
    if current_setting('holoo.allow_permanent_voucher_reset', true) = 'on' then
      return new;
    end if;
    if coalesce(new.payload ->> 'invoiceType', '') <> 'proforma'
       and (left(coalesce(new.payload ->> 'integrityHash', ''), 7) <> 'iseal1_'
            or coalesce(new.payload ->> 'voucherId', '') = ''
            or coalesce(new.payload ->> 'status', '') not in ('issued', 'settled')) then
      raise exception 'POSTED_INVOICE_REQUIRES_INTEGRITY_SEAL_AND_VOUCHER'
        using errcode = '23514';
    end if;
    return new;
  end if;

  if old.collection_name <> 'invoices' and new.collection_name = 'invoices' then
    raise exception 'RECORD_CANNOT_BE_MOVED_INTO_INVOICE_COLLECTION'
      using errcode = '42501';
  end if;
  if old.collection_name = 'invoices' and new.collection_name <> 'invoices' then
    raise exception 'INVOICE_COLLECTION_CANNOT_BE_CHANGED'
      using errcode = '42501';
  end if;
  if new.collection_name <> 'invoices' then
    return new;
  end if;

  if new.deleted_at is distinct from old.deleted_at
     or new.created_at is distinct from old.created_at then
    raise exception 'INVOICE_RECORD_CANNOT_BE_DELETED_OR_RESTORED'
      using errcode = '42501';
  end if;

  -- Draft/proforma documents may be edited until they are converted into a posted invoice.
  if old.payload ->> 'invoiceType' = 'proforma' then
    if coalesce(new.payload ->> 'invoiceType', '') <> 'proforma'
       and (left(coalesce(new.payload ->> 'integrityHash', ''), 7) <> 'iseal1_'
            or coalesce(new.payload ->> 'voucherId', '') = ''
            or coalesce(new.payload ->> 'status', '') not in ('issued', 'settled')) then
      raise exception 'PROFORMA_CONVERSION_REQUIRES_SEALED_INVOICE_AND_VOUCHER'
        using errcode = '23514';
    end if;
    return new;
  end if;

  if old.payload ->> 'status' = 'cancelled' then
    raise exception 'CANCELLED_INVOICE_IS_IMMUTABLE'
      using errcode = '42501';
  end if;

  if new.record_version <> old.record_version + 1
     or new.payload ->> 'invoiceType' is distinct from old.payload ->> 'invoiceType'
     or new.payload ->> 'integrityHash' is distinct from old.payload ->> 'integrityHash'
     or (old.payload - v_mutable_keys) is distinct from (new.payload - v_mutable_keys) then
    raise exception 'POSTED_INVOICE_COMMERCIAL_CONTENT_IMMUTABLE'
      using errcode = '42501';
  end if;

  v_paid_delta :=
    coalesce((new.payload ->> 'paidCash')::numeric, 0)
    + coalesce((new.payload ->> 'paidBank')::numeric, 0)
    + coalesce((new.payload ->> 'paidCheque')::numeric, 0)
    - coalesce((old.payload ->> 'paidCash')::numeric, 0)
    - coalesce((old.payload ->> 'paidBank')::numeric, 0)
    - coalesce((old.payload ->> 'paidCheque')::numeric, 0);
  v_credit_delta :=
    coalesce((old.payload ->> 'creditAmount')::numeric, 0)
    - coalesce((new.payload ->> 'creditAmount')::numeric, 0);

  if v_paid_delta <> 0 or v_credit_delta <> 0 then
    if v_paid_delta <= 0
       or v_paid_delta <> v_credit_delta
       or coalesce(new.payload ->> 'lastSettlementVoucherId', '') = ''
       or new.payload ->> 'lastSettlementVoucherId' is not distinct from old.payload ->> 'lastSettlementVoucherId' then
      raise exception 'INVOICE_SETTLEMENT_REQUIRES_MATCHING_TREASURY_VOUCHER'
        using errcode = '23514';
    end if;
  elsif new.payload ->> 'lastSettlementVoucherId' is distinct from old.payload ->> 'lastSettlementVoucherId' then
    raise exception 'INVOICE_SETTLEMENT_LINK_WITHOUT_PAYMENT_DELTA'
      using errcode = '23514';
  end if;

  if coalesce(new.payload ->> 'status', '') not in ('issued', 'settled', 'cancelled')
     or (new.payload ->> 'status' = 'settled' and coalesce((new.payload ->> 'creditAmount')::numeric, 0) <> 0)
     or (old.payload ->> 'status' = 'settled' and new.payload ->> 'status' = 'issued')
     or (old.payload ->> 'status' = 'issued' and new.payload ->> 'status' = 'settled' and v_paid_delta <= 0)
     or (new.payload ->> 'status' = 'issued' and coalesce((new.payload ->> 'creditAmount')::numeric, 0) <= 0)
     or (new.payload ->> 'status' = 'cancelled' and v_paid_delta <> 0) then
    raise exception 'INVALID_POSTED_INVOICE_STATUS_TRANSITION'
      using errcode = '23514';
  end if;

  return new;
end;
$fn$;
revoke all on function public.holoo_guard_posted_invoice_mutation()
  from public, anon, authenticated, service_role;

drop trigger if exists holoo_apex_records_posted_invoice_immutable
  on public.holoo_apex_records;

create trigger holoo_apex_records_posted_invoice_immutable
  before insert or update or delete on public.holoo_apex_records
  for each row
  execute function public.holoo_guard_posted_invoice_mutation();

create or replace function public.holoo_validate_posted_invoice_links()
returns trigger
language plpgsql
set search_path = public
as $fn$
declare
  v_invoice_type text;
  v_invoice_status text;
  v_voucher_id text;
  v_voucher_payload jsonb;
  v_reversal_found boolean;
  v_paid_delta numeric;
  v_settlement_payload jsonb;
  v_settlement_id text;
  v_reference_prefix text;
begin
  if new.collection_name <> 'invoices' or new.deleted_at is not null then
    return new;
  end if;

  v_invoice_type := new.payload ->> 'invoiceType';
  v_invoice_status := new.payload ->> 'status';
  if v_invoice_type = 'proforma' then
    return new;
  end if;

  v_voucher_id := new.payload ->> 'voucherId';
  if v_voucher_id is null or left(coalesce(new.payload ->> 'integrityHash', ''), 7) <> 'iseal1_' then
    raise exception 'POSTED_INVOICE_MISSING_VOUCHER_OR_SEAL'
      using errcode = '23514';
  end if;

  select payload into v_voucher_payload
  from public.holoo_apex_records
  where workspace_id = new.workspace_id
    and collection_name = 'vouchers'
    and record_id = v_voucher_id
    and deleted_at is null;

  if not found
     or v_voucher_payload ->> 'status' is distinct from 'permanent'
     or left(coalesce(v_voucher_payload ->> 'integrityHash', ''), 7) <> 'vseal3_'
     or v_voucher_payload ->> 'referenceId' is distinct from new.record_id then
    raise exception 'POSTED_INVOICE_VOUCHER_LINK_INVALID'
      using errcode = '23514';
  end if;

  if v_invoice_status = 'cancelled' then
    v_reference_prefix := 'settle_' || new.record_id || '_';
    select exists (
      select 1
      from public.holoo_apex_records reversal
      where reversal.workspace_id = new.workspace_id
        and reversal.collection_name = 'vouchers'
        and reversal.deleted_at is null
        and reversal.payload ->> 'status' = 'permanent'
        and left(coalesce(reversal.payload ->> 'integrityHash', ''), 7) = 'vseal3_'
        and reversal.payload ->> 'referenceId' = new.record_id
        and reversal.payload ->> 'reversalOfVoucherId' = v_voucher_id
        and coalesce(reversal.payload -> 'reversesVoucherIds', '[]'::jsonb) ? v_voucher_id
        and not exists (
          select 1
          from public.holoo_apex_records settlement
          where settlement.workspace_id = new.workspace_id
            and settlement.collection_name = 'vouchers'
            and settlement.deleted_at is null
            and left(coalesce(settlement.payload ->> 'referenceId', ''), length(v_reference_prefix)) = v_reference_prefix
            and not (coalesce(reversal.payload -> 'reversesVoucherIds', '[]'::jsonb) ? settlement.record_id)
        )
    ) into v_reversal_found;

    if not v_reversal_found then
      raise exception 'CANCELLED_INVOICE_REQUIRES_REVERSAL_OF_ORIGINAL_AND_ALL_SETTLEMENTS'
        using errcode = '23514';
    end if;
  end if;

  if tg_op = 'UPDATE'
     and new.payload ->> 'lastSettlementVoucherId' is distinct from old.payload ->> 'lastSettlementVoucherId' then
    v_paid_delta :=
      coalesce((new.payload ->> 'paidCash')::numeric, 0)
      + coalesce((new.payload ->> 'paidBank')::numeric, 0)
      + coalesce((new.payload ->> 'paidCheque')::numeric, 0)
      - coalesce((old.payload ->> 'paidCash')::numeric, 0)
      - coalesce((old.payload ->> 'paidBank')::numeric, 0)
      - coalesce((old.payload ->> 'paidCheque')::numeric, 0);
    v_settlement_id := new.payload ->> 'lastSettlementVoucherId';
    v_reference_prefix := 'settle_' || new.record_id || '_';

    select payload into v_settlement_payload
    from public.holoo_apex_records
    where workspace_id = new.workspace_id
      and collection_name = 'vouchers'
      and record_id = v_settlement_id
      and deleted_at is null;

    if not found
       or v_settlement_payload ->> 'status' is distinct from 'permanent'
       or left(coalesce(v_settlement_payload ->> 'integrityHash', ''), 7) <> 'vseal3_'
       or left(coalesce(v_settlement_payload ->> 'referenceId', ''), length(v_reference_prefix)) <> v_reference_prefix
       or coalesce((v_settlement_payload ->> 'totalDebit')::numeric, 0) <> v_paid_delta
       or coalesce((v_settlement_payload ->> 'totalCredit')::numeric, 0) <> v_paid_delta then
      raise exception 'INVOICE_SETTLEMENT_VOUCHER_DOES_NOT_MATCH_PAYMENT_DELTA'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$fn$;
revoke all on function public.holoo_validate_posted_invoice_links()
  from public, anon, authenticated, service_role;

drop trigger if exists holoo_apex_records_posted_invoice_links
  on public.holoo_apex_records;

create constraint trigger holoo_apex_records_posted_invoice_links
  after insert or update on public.holoo_apex_records
  deferrable initially deferred
  for each row
  when (new.collection_name = 'invoices')
  execute function public.holoo_validate_posted_invoice_links();

-- Safe reset is intentionally retained, but only its service_role-only RPC can
-- activate the transaction-local bypass; ordinary record mutations cannot.
create or replace function public.holoo_safe_reset_workspace(
  p_workspace_id text,
  p_device_id text,
  p_reason text default 'fiscal_reset'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted_records integer := 0;
  v_deleted_snapshots integer := 0;
  v_now timestamptz := now();
begin
  if p_workspace_id is null or p_workspace_id !~ '^[A-Za-z0-9_-]{3,64}$'
     or p_device_id is null or length(trim(p_device_id)) < 1 or length(p_device_id) > 64 then
    raise exception 'Invalid safe workspace reset arguments' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('reset:' || p_workspace_id, 0));
  perform set_config('holoo.allow_permanent_voucher_reset', 'on', true);

  if to_regclass('public.holoo_apex_records') is not null then
    delete from public.holoo_apex_records
    where workspace_id = p_workspace_id
      and collection_name <> 'auditLogs';
    get diagnostics v_deleted_records = row_count;
  end if;

  if to_regclass('public.holoo_apex_workspace_snapshots') is not null then
    delete from public.holoo_apex_workspace_snapshots
    where workspace_id = p_workspace_id;
    get diagnostics v_deleted_snapshots = row_count;
  end if;

  if to_regclass('public.holoo_apex_audit_log') is not null then
    insert into public.holoo_apex_audit_log (
      owner_id, device_id, device_label, action, conflict_policy,
      client_revision, server_revision, outcome, details, created_at
    ) values (
      p_workspace_id,
      left(p_device_id, 64),
      'Atomic Safe Reset RPC',
      'workspace_safe_reset',
      'immutable_audit',
      0,
      0,
      'ok',
      left(coalesce(p_reason, 'fiscal_reset') || ' (records=' || v_deleted_records || ', snapshots=' || v_deleted_snapshots || ')', 280),
      v_now
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'workspaceId', p_workspace_id,
    'deletedRecords', v_deleted_records,
    'deletedSnapshots', v_deleted_snapshots,
    'auditTrailPreserved', true,
    'resetAt', v_now
  );
end;
$$;

revoke all on function public.holoo_safe_reset_workspace(text, text, text)
  from public, anon, authenticated;
grant execute on function public.holoo_safe_reset_workspace(text, text, text)
  to service_role;
