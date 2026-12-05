-- Bridge normalized accounting record writes into the immutable event-backed ledger.
-- The pre-existing deferred trigger holoo_apex_capture_posted_voucher_to_ledger
-- remains the sole writer of immutable journal headers and lines.
-- This migration is forward-only. It does not backfill or rewrite existing financial records.
begin;

create table if not exists public.holoo_apex_normalized_device_counters (
  workspace_id text not null,
  device_id text not null,
  last_sequence bigint not null default 0 check (last_sequence >= 0),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id, device_id)
);
alter table public.holoo_apex_normalized_device_counters enable row level security;
revoke all on table public.holoo_apex_normalized_device_counters from public, anon, authenticated;
grant all on table public.holoo_apex_normalized_device_counters to service_role;

CREATE OR REPLACE FUNCTION public.holoo_apply_accounting_batch(p_workspace_id text, p_device_id text, p_actor_id text, p_operation_id uuid, p_request_hash text, p_mutations jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_existing public.holoo_apex_operation_ledger%rowtype;
  v_item jsonb;
  v_record public.holoo_apex_records%rowtype;
  v_collection text;
  v_record_id text;
  v_action text;
  v_expected_version bigint;
  v_payload jsonb;
  v_fiscal_year text;
  v_sequence_no bigint;
  v_results jsonb := '[]'::jsonb;
  v_result jsonb;
  v_now timestamptz := now();
  v_duplicate_count integer;
  v_source_record public.holoo_apex_records%rowtype;
  v_source_invoice_id text;
  v_expected_source_type text;
  v_invoice_type text;
  v_product_id text;
  v_source_qty numeric;
  v_returned_qty numeric;
  v_requested_qty numeric;
  v_active_return_count integer;
  v_item_json jsonb;
begin
  if p_workspace_id is null or length(trim(p_workspace_id)) = 0
     or p_device_id is null or length(trim(p_device_id)) = 0
     or p_actor_id is null or length(trim(p_actor_id)) = 0
     or p_operation_id is null
     or p_request_hash is null or p_request_hash !~ '^[a-f0-9]{64}$'
     or p_mutations is null or jsonb_typeof(p_mutations) <> 'array'
     or jsonb_array_length(p_mutations) < 1
     or jsonb_array_length(p_mutations) > 1000 then
    raise exception 'Invalid accounting batch arguments' using errcode = '22023';
  end if;

  select count(*) into v_duplicate_count
  from (
    select value->>'collectionName', value->>'recordId'
    from jsonb_array_elements(p_mutations)
    group by value->>'collectionName', value->>'recordId'
    having count(*) > 1
  ) duplicates;

  if v_duplicate_count > 0 then
    raise exception 'Duplicate record in accounting batch' using errcode = '22023';
  end if;

  -- Database-level RBAC preflight: authorize every mutation before acquiring locks
  -- or writing the idempotency ledger. Keep this block when reconciling live parity.
  for v_item in
    select value
    from jsonb_array_elements(p_mutations)
  loop
    v_collection := v_item->>'collectionName';
    v_action := coalesce(v_item->>'action', 'upsert');
    if v_collection is null or v_collection not in (
         'accounts', 'parties', 'products', 'vouchers', 'invoices', 'cheques',
         'employees', 'assets', 'costCenters', 'currencies', 'exchangeRates',
         'importDossiers', 'salesOrders', 'subcontractJobs', 'rbacOperators', 'auditLogs'
       ) or v_action not in ('upsert', 'delete') then
      raise exception 'Invalid accounting batch mutation' using errcode = '22023';
    end if;
    perform public.holoo_assert_device_collection_permission(
      p_workspace_id,
      p_device_id,
      v_collection,
      v_action
    );
  end loop;

  -- Lock every existing target and referenced source invoice in one stable order.
  -- This serializes concurrent returns against the same source invoice across devices.
  perform 1
  from public.holoo_apex_records locked_record
  join (
    select value->>'collectionName' as collection_name, value->>'recordId' as record_id
    from jsonb_array_elements(p_mutations)
    union
    select 'invoices', nullif(value->'payload'->>'sourceInvoiceId', '')
    from jsonb_array_elements(p_mutations)
    where value->>'collectionName' = 'invoices'
      and coalesce(value->>'action', 'upsert') = 'upsert'
      and coalesce(value->'payload'->>'invoiceType', '') in ('sale_return', 'purchase_return')
      and nullif(value->'payload'->>'sourceInvoiceId', '') is not null
  ) targets
    on targets.collection_name = locked_record.collection_name
   and targets.record_id = locked_record.record_id
  where locked_record.workspace_id = p_workspace_id
  order by locked_record.collection_name, locked_record.record_id
  for update of locked_record;

  insert into public.holoo_apex_operation_ledger (
    workspace_id, operation_id, operation_type, request_hash, created_by_device
  ) values (
    p_workspace_id, p_operation_id, 'accounting_business_batch',
    p_request_hash, left(p_device_id, 64)
  ) on conflict (workspace_id, operation_id) do nothing;

  select * into v_existing
  from public.holoo_apex_operation_ledger
  where workspace_id = p_workspace_id and operation_id = p_operation_id
  for update;

  if v_existing.request_hash <> p_request_hash
     or v_existing.operation_type <> 'accounting_business_batch' then
    raise exception 'Idempotency key reused with different request' using errcode = '22023';
  end if;

  if v_existing.result is not null then
    return v_existing.result;
  end if;

  perform set_config('holoo.actor_id', p_actor_id, true);
  perform set_config('holoo.transaction_id', p_operation_id::text, true);

  -- Stable lock order reduces deadlock risk when concurrent batches overlap.
  for v_item in
    select value
    from jsonb_array_elements(p_mutations)
    order by value->>'collectionName', value->>'recordId'
  loop
    v_collection := v_item->>'collectionName';
    v_record_id := v_item->>'recordId';
    v_action := coalesce(v_item->>'action', 'upsert');
    v_payload := nullif(v_item->'payload', 'null'::jsonb);
    v_fiscal_year := nullif(v_item->>'fiscalYear', '');
    v_sequence_no := null;

    if coalesce(v_item->>'sequenceNo', '') <> '' then
      if (v_item->>'sequenceNo') !~ '^[0-9]{1,18}$' then
        raise exception 'Invalid accounting sequence number' using errcode = '22023';
      end if;
      v_sequence_no := (v_item->>'sequenceNo')::bigint;
    end if;

    if v_collection is null or v_collection not in (
         'accounts', 'parties', 'products', 'vouchers', 'invoices', 'cheques',
         'employees', 'assets', 'costCenters', 'currencies', 'exchangeRates',
         'importDossiers', 'salesOrders', 'subcontractJobs', 'rbacOperators', 'auditLogs'
       )
       or v_record_id is null or length(v_record_id) < 1 or length(v_record_id) > 160
       or v_record_id !~ '^[A-Za-z0-9_:.@-]+$'
       or v_action not in ('upsert', 'delete')
       or coalesce(v_item->>'expectedVersion', '') !~ '^[0-9]{1,18}$' then
      raise exception 'Invalid accounting batch mutation' using errcode = '22023';
    end if;

    v_expected_version := (v_item->>'expectedVersion')::bigint;
    if v_expected_version < 0 then
      raise exception 'Invalid expected record version' using errcode = '22023';
    end if;

    if v_action = 'upsert' then
      if v_payload is null or jsonb_typeof(v_payload) <> 'object'
         or (v_collection = 'vouchers' and
             (v_fiscal_year is null or v_fiscal_year !~ '^[0-9]{2,8}$'
              or v_sequence_no is null or v_sequence_no <= 0))
         or (v_collection <> 'vouchers' and v_sequence_no is not null) then
        raise exception 'Invalid accounting batch payload' using errcode = '22023';
      end if;

      if v_collection = 'invoices' then
        v_invoice_type := v_payload->>'invoiceType';

        -- Do not mutate the identity of a source invoice while linked returns exist.
        if v_invoice_type in ('sale', 'purchase') then
          select * into v_source_record
          from public.holoo_apex_records
          where workspace_id = p_workspace_id
            and collection_name = 'invoices'
            and record_id = v_record_id
            and deleted_at is null;
          if found
             and v_source_record.payload->>'invoiceType' in ('sale', 'purchase')
             and (
               v_source_record.payload->>'invoiceType' is distinct from v_invoice_type
               or v_source_record.payload->>'partyId' is distinct from v_payload->>'partyId'
               or v_source_record.payload->>'ownerId' is distinct from v_payload->>'ownerId'
             ) then
            select count(*) into v_active_return_count
            from public.holoo_apex_records r
            where r.workspace_id = p_workspace_id
              and r.collection_name = 'invoices'
              and r.deleted_at is null
              and r.record_id <> v_record_id
              and r.payload->>'sourceInvoiceId' = v_record_id
              and r.payload->>'invoiceType' in ('sale_return', 'purchase_return')
              and coalesce(r.payload->>'status', 'issued') <> 'cancelled';
            if v_active_return_count > 0 then
              raise exception 'Cannot change source invoice type, owner, or party while active returns exist'
                using errcode = '22023';
            end if;
          end if;
        end if;

        -- A source sale/purchase cannot be cancelled while active returns still reference it.
        if v_invoice_type in ('sale', 'purchase')
           and coalesce(v_payload->>'status', 'issued') = 'cancelled' then
          select count(*) into v_active_return_count
          from public.holoo_apex_records r
          where r.workspace_id = p_workspace_id
            and r.collection_name = 'invoices'
            and r.deleted_at is null
            and r.record_id <> v_record_id
            and r.payload->>'sourceInvoiceId' = v_record_id
            and r.payload->>'invoiceType' in ('sale_return', 'purchase_return')
            and coalesce(r.payload->>'status', 'issued') <> 'cancelled';
          if v_active_return_count > 0 then
            raise exception 'Cannot cancel source invoice while active returns exist'
              using errcode = '22023';
          end if;
        end if;

        -- A return is accepted only against a live source invoice and only for the
        -- unreturned quantity of each product. The source row is already locked above.
        if v_invoice_type in ('sale_return', 'purchase_return')
           and coalesce(v_payload->>'status', 'issued') <> 'cancelled' then
          v_source_invoice_id := nullif(btrim(v_payload->>'sourceInvoiceId'), '');
          v_expected_source_type := case
            when v_invoice_type = 'sale_return' then 'sale'
            else 'purchase'
          end;

          if v_source_invoice_id is null
             or jsonb_typeof(v_payload->'items') <> 'array' then
            raise exception 'Return invoice requires a source invoice and item lines'
              using errcode = '22023';
          end if;
          if jsonb_array_length(v_payload->'items') = 0 then
            raise exception 'Return invoice requires at least one item line'
              using errcode = '22023';
          end if;

          select * into v_source_record
          from public.holoo_apex_records
          where workspace_id = p_workspace_id
            and collection_name = 'invoices'
            and record_id = v_source_invoice_id
            and deleted_at is null;

          if not found
             or v_source_record.payload->>'invoiceType' <> v_expected_source_type
             or coalesce(v_source_record.payload->>'status', 'issued') = 'cancelled'
             or v_source_record.payload->>'partyId' is distinct from v_payload->>'partyId'
             or v_source_record.payload->>'ownerId' is distinct from v_payload->>'ownerId'
             or jsonb_typeof(v_source_record.payload->'items') <> 'array' then
            raise exception 'Return source invoice is missing, cancelled, or does not match the return'
              using errcode = '22023';
          end if;

          for v_item_json in select value from jsonb_array_elements(v_payload->'items')
          loop
            if nullif(btrim(v_item_json->>'productId'), '') is null
               or coalesce(v_item_json->>'quantity', '') !~ '^[0-9]+([.][0-9]+)?$'
               or (v_item_json->>'quantity')::numeric <= 0 then
              raise exception 'Invalid return item quantity or product'
                using errcode = '22023';
            end if;
          end loop;

          for v_product_id in
            select distinct value->>'productId'
            from jsonb_array_elements(v_payload->'items')
          loop
            select coalesce(sum((item->>'quantity')::numeric), 0)
              into v_source_qty
            from jsonb_array_elements(v_source_record.payload->'items') item
            where item->>'productId' = v_product_id;

            select coalesce(sum((item->>'quantity')::numeric), 0)
              into v_returned_qty
            from public.holoo_apex_records prior
            cross join lateral jsonb_array_elements(prior.payload->'items') item
            where prior.workspace_id = p_workspace_id
              and prior.collection_name = 'invoices'
              and prior.deleted_at is null
              and prior.record_id <> v_record_id
              and prior.payload->>'invoiceType' = v_invoice_type
              and prior.payload->>'sourceInvoiceId' = v_source_invoice_id
              and coalesce(prior.payload->>'status', 'issued') <> 'cancelled'
              and item->>'productId' = v_product_id;

            select coalesce(sum((item->>'quantity')::numeric), 0)
              into v_requested_qty
            from jsonb_array_elements(v_payload->'items') item
            where item->>'productId' = v_product_id;

            if v_source_qty <= 0
               or v_requested_qty <= 0
               or v_returned_qty + v_requested_qty > v_source_qty + 0.00005 then
              raise exception 'Return quantity exceeds source invoice balance for product % (available %, requested %)',
                v_product_id, greatest(0, v_source_qty - v_returned_qty), v_requested_qty
                using errcode = '22023';
            end if;
          end loop;
        end if;

        -- Editing a source invoice may not reduce a product below quantities already returned.
        if v_invoice_type in ('sale', 'purchase')
           and coalesce(v_payload->>'status', 'issued') <> 'cancelled' then
          for v_product_id in
            select distinct item->>'productId'
            from public.holoo_apex_records prior
            cross join lateral jsonb_array_elements(prior.payload->'items') item
            where prior.workspace_id = p_workspace_id
              and prior.collection_name = 'invoices'
              and prior.deleted_at is null
              and prior.record_id <> v_record_id
              and prior.payload->>'sourceInvoiceId' = v_record_id
              and prior.payload->>'invoiceType' = case
                when v_invoice_type = 'sale' then 'sale_return'
                else 'purchase_return'
              end
              and coalesce(prior.payload->>'status', 'issued') <> 'cancelled'
          loop
            select coalesce(sum((item->>'quantity')::numeric), 0)
              into v_source_qty
            from jsonb_array_elements(v_payload->'items') item
            where item->>'productId' = v_product_id;

            select coalesce(sum((item->>'quantity')::numeric), 0)
              into v_returned_qty
            from public.holoo_apex_records prior
            cross join lateral jsonb_array_elements(prior.payload->'items') item
            where prior.workspace_id = p_workspace_id
              and prior.collection_name = 'invoices'
              and prior.deleted_at is null
              and prior.record_id <> v_record_id
              and prior.payload->>'sourceInvoiceId' = v_record_id
              and prior.payload->>'invoiceType' = case
                when v_invoice_type = 'sale' then 'sale_return'
                else 'purchase_return'
              end
              and coalesce(prior.payload->>'status', 'issued') <> 'cancelled'
              and item->>'productId' = v_product_id;

            if v_returned_qty > v_source_qty + 0.00005 then
              raise exception 'Source invoice quantity cannot be reduced below its active returns for product %',
                v_product_id
                using errcode = '22023';
            end if;
          end loop;
        end if;
      end if;

      if v_expected_version = 0 then
        insert into public.holoo_apex_records (
          workspace_id, collection_name, record_id, payload, record_version,
          fiscal_year, sequence_no, updated_by_device, created_at, updated_at, deleted_at
        ) values (
          p_workspace_id, v_collection, v_record_id, v_payload, 1,
          v_fiscal_year, v_sequence_no, left(p_device_id, 64), v_now, v_now, null
        ) returning * into v_record;
      else
        update public.holoo_apex_records
        set payload = v_payload,
            record_version = v_expected_version + 1,
            fiscal_year = v_fiscal_year,
            sequence_no = v_sequence_no,
            updated_by_device = left(p_device_id, 64),
            updated_at = v_now,
            deleted_at = null
        where workspace_id = p_workspace_id
          and collection_name = v_collection
          and record_id = v_record_id
          and record_version = v_expected_version
          and deleted_at is null
        returning * into v_record;

        if not found then
          raise exception 'Accounting batch version conflict' using errcode = '40001';
        end if;
      end if;
    else
      if v_expected_version = 0 or v_payload is not null then
        raise exception 'Invalid accounting batch delete' using errcode = '22023';
      end if;

      if v_collection = 'invoices' then
        select count(*) into v_active_return_count
        from public.holoo_apex_records r
        where r.workspace_id = p_workspace_id
          and r.collection_name = 'invoices'
          and r.deleted_at is null
          and r.record_id <> v_record_id
          and r.payload->>'sourceInvoiceId' = v_record_id
          and r.payload->>'invoiceType' in ('sale_return', 'purchase_return')
          and coalesce(r.payload->>'status', 'issued') <> 'cancelled';
        if v_active_return_count > 0 then
          raise exception 'Cannot delete source invoice while active returns exist'
            using errcode = '22023';
        end if;
      end if;

      update public.holoo_apex_records
      set record_version = v_expected_version + 1,
          updated_by_device = left(p_device_id, 64),
          updated_at = v_now,
          deleted_at = v_now
      where workspace_id = p_workspace_id
        and collection_name = v_collection
        and record_id = v_record_id
        and record_version = v_expected_version
        and deleted_at is null
      returning * into v_record;

      if not found then
        raise exception 'Accounting batch version conflict' using errcode = '40001';
      end if;
    end if;

    v_results := v_results || jsonb_build_array(to_jsonb(v_record));
  end loop;

  v_result := jsonb_build_object(
    'ok', true,
    'operationId', p_operation_id,
    'records', v_results
  );

  update public.holoo_apex_operation_ledger
  set result = v_result, completed_at = v_now
  where workspace_id = p_workspace_id and operation_id = p_operation_id;

  return v_result;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.holoo_apply_accounting_record_mutation(p_workspace_id text, p_device_id text, p_actor_id text, p_operation_id uuid, p_operation_type text, p_request_hash text, p_collection_name text, p_record_id text, p_expected_version bigint, p_payload jsonb DEFAULT NULL::jsonb, p_fiscal_year text DEFAULT NULL::text, p_sequence_no bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_existing public.holoo_apex_operation_ledger%rowtype;
  v_record public.holoo_apex_records%rowtype;
  v_result jsonb;
  v_now timestamptz := now();
  v_rbac_action text;
begin
  if p_workspace_id is null or length(trim(p_workspace_id)) = 0
     or p_device_id is null or length(trim(p_device_id)) = 0
     or p_actor_id is null or length(trim(p_actor_id)) = 0
     or p_operation_id is null
     or p_operation_type not in ('accounting_record_upsert', 'accounting_record_delete')
     or p_request_hash is null or p_request_hash !~ '^[a-f0-9]{64}$'
     or p_collection_name not in (
       'accounts', 'parties', 'products', 'vouchers', 'invoices', 'cheques',
       'employees', 'assets', 'costCenters', 'currencies', 'exchangeRates',
       'importDossiers', 'salesOrders', 'subcontractJobs', 'rbacOperators', 'auditLogs'
     )
     or p_record_id is null or length(p_record_id) < 1 or length(p_record_id) > 160
     or p_record_id !~ '^[A-Za-z0-9_:.@-]+$'
     or p_expected_version is null or p_expected_version < 0 then
    raise exception 'Invalid accounting mutation arguments' using errcode = '22023';
  end if;

  v_rbac_action := case
    when p_operation_type = 'accounting_record_delete' then 'delete'
    else 'upsert'
  end;

  -- Enforce PostgreSQL-layer RBAC prior to ledger/record mutation
  perform public.holoo_assert_device_collection_permission(
    p_workspace_id,
    p_device_id,
    p_collection_name,
    v_rbac_action
  );

  if p_operation_type = 'accounting_record_upsert' then
    if p_payload is null or jsonb_typeof(p_payload) <> 'object'
       or (p_collection_name = 'vouchers' and
           (p_fiscal_year is null or p_fiscal_year !~ '^[0-9]{2,8}$'
            or p_sequence_no is null or p_sequence_no <= 0))
       or (p_collection_name <> 'vouchers' and p_sequence_no is not null) then
      raise exception 'Invalid accounting record payload' using errcode = '22023';
    end if;
  elsif p_expected_version = 0 or p_payload is not null then
    raise exception 'Invalid delete mutation arguments' using errcode = '22023';
  end if;

  insert into public.holoo_apex_operation_ledger (
    workspace_id, operation_id, operation_type, request_hash, created_by_device
  ) values (
    p_workspace_id, p_operation_id, p_operation_type, p_request_hash, left(p_device_id, 64)
  ) on conflict (workspace_id, operation_id) do nothing;

  select * into v_existing
  from public.holoo_apex_operation_ledger
  where workspace_id = p_workspace_id and operation_id = p_operation_id
  for update;

  if v_existing.request_hash <> p_request_hash
     or v_existing.operation_type <> p_operation_type then
    raise exception 'Idempotency key reused with different request' using errcode = '22023';
  end if;

  if v_existing.result is not null then
    return v_existing.result;
  end if;

  perform set_config('holoo.actor_id', p_actor_id, true);
  perform set_config('holoo.transaction_id', p_operation_id::text, true);

  if p_operation_type = 'accounting_record_upsert' and p_expected_version = 0 then
    insert into public.holoo_apex_records (
      workspace_id, collection_name, record_id, payload, record_version,
      fiscal_year, sequence_no, updated_by_device, created_at, updated_at, deleted_at
    ) values (
      p_workspace_id, p_collection_name, p_record_id, p_payload, 1,
      p_fiscal_year, p_sequence_no, left(p_device_id, 64), v_now, v_now, null
    ) returning * into v_record;
  elsif p_operation_type = 'accounting_record_upsert' then
    update public.holoo_apex_records
    set payload = p_payload,
        record_version = p_expected_version + 1,
        fiscal_year = p_fiscal_year,
        sequence_no = p_sequence_no,
        updated_by_device = left(p_device_id, 64),
        updated_at = v_now,
        deleted_at = null
    where workspace_id = p_workspace_id
      and collection_name = p_collection_name
      and record_id = p_record_id
      and record_version = p_expected_version
      and deleted_at is null
    returning * into v_record;
    if not found then
      raise exception 'Accounting record version conflict' using errcode = '40001';
    end if;
  else
    update public.holoo_apex_records
    set record_version = p_expected_version + 1,
        updated_by_device = left(p_device_id, 64),
        updated_at = v_now,
        deleted_at = v_now
    where workspace_id = p_workspace_id
      and collection_name = p_collection_name
      and record_id = p_record_id
      and record_version = p_expected_version
      and deleted_at is null
    returning * into v_record;
    if not found then
      raise exception 'Accounting record version conflict' using errcode = '40001';
    end if;
  end if;

  v_result := jsonb_build_object('ok', true, 'record', to_jsonb(v_record), 'operationId', p_operation_id);
  update public.holoo_apex_operation_ledger
  set result = v_result, completed_at = v_now
  where workspace_id = p_workspace_id and operation_id = p_operation_id;

  return v_result;
end;
$function$
;

-- Disable the old signatures: they cannot provide a trustworthy actor identity.
revoke all on function public.holoo_apply_accounting_batch(text, text, uuid, text, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.holoo_apply_accounting_record_mutation(
  text, text, uuid, text, text, text, text, bigint, jsonb, text, bigint
) from public, anon, authenticated, service_role;

revoke all on function public.holoo_apply_accounting_batch(text, text, text, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.holoo_apply_accounting_batch(text, text, text, uuid, text, jsonb)
  to service_role;
revoke all on function public.holoo_apply_accounting_record_mutation(
  text, text, text, uuid, text, text, text, text, bigint, jsonb, text, bigint
) from public, anon, authenticated;
grant execute on function public.holoo_apply_accounting_record_mutation(
  text, text, text, uuid, text, text, text, text, bigint, jsonb, text, bigint
) to service_role;

create or replace function public.holoo_capture_normalized_accounting_record_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor_id text;
  v_transaction_id uuid;
  v_device_id text;
  v_device_sequence bigint;
  v_central_sequence bigint;
  v_base_revision bigint;
  v_action text;
  v_before jsonb;
  v_after jsonb;
  v_event_payload jsonb;
begin
  if tg_op = 'UPDATE'
     and old.payload is not distinct from new.payload
     and old.deleted_at is not distinct from new.deleted_at then
    return new;
  end if;

  -- A permanent voucher is an immutable accounting source. Corrections must be
  -- represented by a separate reversal/correction voucher, never by rewriting it.
  if tg_op = 'UPDATE'
     and old.collection_name = 'vouchers'
     and old.payload->>'status' = 'permanent' then
    raise exception 'permanent_voucher_is_immutable:%', old.record_id
      using errcode = '55000';
  end if;

  v_actor_id := nullif(current_setting('holoo.actor_id', true), '');
  v_transaction_id := nullif(current_setting('holoo.transaction_id', true), '')::uuid;
  if v_actor_id is null or v_transaction_id is null then
    -- Read-only and unrelated administrative record maintenance must not break.
    -- A permanent voucher is different: never allow it to bypass the ledger bridge
    -- or mutate an already-posted document without a trusted transaction context.
    if new.collection_name = 'vouchers'
       and (
         new.payload->>'status' = 'permanent'
         or (tg_op = 'UPDATE' and old.payload->>'status' = 'permanent')
       ) then
      raise exception 'normalized_accounting_actor_context_missing' using errcode = '42501';
    end if;
    return new;
  end if;

  v_device_id := 'normalized:' || coalesce(nullif(new.updated_by_device, ''), 'unknown');
  v_before := case when tg_op = 'INSERT' then null else old.payload end;
  v_after := case when new.deleted_at is not null then null else new.payload end;

  if new.deleted_at is not null
     and (tg_op = 'INSERT' or old.deleted_at is null) then
    v_action := 'delete';
  elsif new.collection_name = 'vouchers'
     and new.payload->>'status' = 'permanent'
     and (tg_op = 'INSERT' or old.payload->>'status' is distinct from 'permanent') then
    v_action := 'post';
  elsif tg_op = 'INSERT' then
    v_action := 'create';
  else
    v_action := 'update';
  end if;

  v_event_payload := jsonb_build_object('before', v_before, 'after', v_after);

  insert into public.holoo_apex_event_counters(workspace_id, last_sequence)
  values (new.workspace_id, 1)
  on conflict (workspace_id) do update
    set last_sequence = public.holoo_apex_event_counters.last_sequence + 1,
        updated_at = clock_timestamp()
  returning last_sequence into v_central_sequence;

  insert into public.holoo_apex_normalized_device_counters(workspace_id, device_id, last_sequence)
  values (new.workspace_id, v_device_id, 1)
  on conflict (workspace_id, device_id) do update
    set last_sequence = public.holoo_apex_normalized_device_counters.last_sequence + 1,
        updated_at = clock_timestamp()
  returning last_sequence into v_device_sequence;

  select coalesce(e.revision, 0)
    into v_base_revision
  from public.holoo_apex_event_entities e
  where e.workspace_id = new.workspace_id
    and e.entity_type = new.collection_name
    and e.entity_id = new.record_id
  for update;
  if not found then
    v_base_revision := 0;
  end if;

  insert into public.holoo_apex_events(
    operation_id, workspace_id, central_sequence, device_id, device_sequence,
    transaction_id, entity_type, entity_id, action, schema_version, base_revision,
    payload, payload_hash, actor_id, client_created_at
  ) values (
    gen_random_uuid(), new.workspace_id, v_central_sequence, v_device_id, v_device_sequence,
    v_transaction_id, new.collection_name, new.record_id, v_action, 1, v_base_revision,
    v_event_payload, encode(extensions.digest(v_event_payload::text, 'sha256'), 'hex'), v_actor_id, clock_timestamp()
  );

  insert into public.holoo_apex_event_entities(
    workspace_id, entity_type, entity_id, revision, payload, is_deleted,
    last_central_sequence, updated_at
  ) values (
    new.workspace_id, new.collection_name, new.record_id, 1,
    case when v_action = 'delete' then null else v_event_payload end,
    v_action = 'delete', v_central_sequence, clock_timestamp()
  )
  on conflict (workspace_id, entity_type, entity_id) do update set
    revision = public.holoo_apex_event_entities.revision + 1,
    payload = case when excluded.is_deleted then null else excluded.payload end,
    is_deleted = excluded.is_deleted,
    last_central_sequence = excluded.last_central_sequence,
    updated_at = clock_timestamp();

  return new;
end;
$function$;

revoke all on function public.holoo_capture_normalized_accounting_record_event()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_holoo_capture_normalized_accounting_record_event
  on public.holoo_apex_records;
create trigger trg_holoo_capture_normalized_accounting_record_event
  after insert or update of payload, deleted_at
  on public.holoo_apex_records
  for each row
  execute function public.holoo_capture_normalized_accounting_record_event();

-- Prevent privileged physical DELETE from bypassing the soft-delete/event path
-- for already-posted financial vouchers.
create or replace function public.holoo_guard_permanent_voucher_physical_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if old.collection_name = 'vouchers'
     and old.payload->>'status' = 'permanent' then
    raise exception 'permanent_voucher_is_immutable:%', old.record_id
      using errcode = '55000';
  end if;
  return old;
end;
$function$;

revoke all on function public.holoo_guard_permanent_voucher_physical_delete()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_holoo_guard_permanent_voucher_physical_delete
  on public.holoo_apex_records;
create trigger trg_holoo_guard_permanent_voucher_physical_delete
  before delete on public.holoo_apex_records
  for each row
  execute function public.holoo_guard_permanent_voucher_physical_delete();

-- Linked invoice vouchers must carry the invoice event in the same atomic batch.
-- The existing deferred ledger writer then validates invoice settlement and FIFO
-- against the corresponding invoice/product before-and-after event snapshots.
create or replace function public.holoo_guard_normalized_linked_voucher_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_after jsonb;
begin
  if new.device_id not like 'normalized:%' or new.entity_type <> 'vouchers' then
    return new;
  end if;
  v_after := new.payload->'after';
  if jsonb_typeof(v_after) = 'object'
     and v_after->>'status' = 'permanent'
     and nullif(v_after->>'referenceId', '') is not null
     and (
       v_after->>'voucherType' in ('sales', 'purchase')
       or exists (
         select 1
         from public.holoo_apex_records invoice_record
         where invoice_record.workspace_id = new.workspace_id
           and invoice_record.collection_name = 'invoices'
           and invoice_record.record_id = v_after->>'referenceId'
           and invoice_record.deleted_at is null
       )
     )
     and not exists (
       select 1
       from public.holoo_apex_events invoice_event
       where invoice_event.workspace_id = new.workspace_id
         and invoice_event.transaction_id = new.transaction_id
         and invoice_event.entity_type = 'invoices'
         and invoice_event.entity_id = v_after->>'referenceId'
     ) then
    raise exception 'normalized_linked_voucher_requires_invoice_in_same_batch:%', new.entity_id
      using errcode = '22023';
  end if;
  return new;
end;
$function$;

revoke all on function public.holoo_guard_normalized_linked_voucher_event()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_holoo_guard_normalized_linked_voucher_event
  on public.holoo_apex_events;
create constraint trigger trg_holoo_guard_normalized_linked_voucher_event
  after insert on public.holoo_apex_events
  deferrable initially deferred
  for each row
  execute function public.holoo_guard_normalized_linked_voucher_event();

notify pgrst, 'reload schema';
commit;
