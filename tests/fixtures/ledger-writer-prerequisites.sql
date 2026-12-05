-- Disposable PostgreSQL 17 fixture using the production ledger/FIFO trigger body.
-- This is a focused behavior harness, not a reconstruction of historical migrations.
\set ON_ERROR_STOP on

do $roles$
begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end
$roles$;

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create table public.holoo_apex_records (
  workspace_id text not null,
  collection_name text not null,
  record_id text not null,
  payload jsonb not null,
  record_version bigint not null default 1,
  fiscal_year text,
  sequence_no bigint,
  updated_by_device text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (workspace_id, collection_name, record_id)
);

create table public.holoo_apex_operation_ledger (
  workspace_id text not null,
  operation_id uuid not null,
  operation_type text not null,
  request_hash text not null,
  result jsonb,
  created_by_device text not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (workspace_id, operation_id)
);

create table public.holoo_apex_event_counters (
  workspace_id text primary key,
  last_sequence bigint not null default 0,
  updated_at timestamptz not null default now()
);

create table public.holoo_apex_event_entities (
  workspace_id text not null,
  entity_type text not null,
  entity_id text not null,
  revision bigint not null default 1,
  payload jsonb,
  is_deleted boolean not null default false,
  last_central_sequence bigint not null,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, entity_type, entity_id)
);

create table public.holoo_apex_events (
  operation_id uuid primary key default gen_random_uuid(),
  workspace_id text not null,
  central_sequence bigint not null,
  device_id text not null,
  device_sequence bigint not null,
  transaction_id uuid not null,
  entity_type text not null,
  entity_id text not null,
  action text not null check (action in ('create','update','delete','post','reverse','adjust')),
  schema_version integer not null default 1 check (schema_version > 0),
  base_revision bigint not null check (base_revision >= 0),
  payload jsonb,
  payload_hash text not null,
  actor_id text not null,
  client_created_at timestamptz not null,
  server_applied_at timestamptz not null default clock_timestamp(),
  unique (workspace_id, central_sequence),
  unique (workspace_id, device_id, device_sequence),
  check (device_sequence > 0)
);

create table public.holoo_apex_ledger_journals (
  workspace_id text not null,
  voucher_id text not null,
  source_event_id uuid not null unique references public.holoo_apex_events(operation_id),
  source_transaction_id uuid not null,
  voucher_number bigint not null,
  voucher_date text not null,
  voucher_type text not null,
  description text not null default '',
  reference_id text,
  currency_code text not null default 'IRR',
  exchange_rate numeric(24,8),
  total_debit numeric(24,4) not null check (total_debit >= 0),
  total_credit numeric(24,4) not null check (total_credit >= 0),
  actor_id text not null,
  device_id text not null,
  posted_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id, voucher_id),
  check (abs(total_debit-total_credit)<0.0001)
);

create table public.holoo_apex_ledger_lines (
  line_id uuid primary key default gen_random_uuid(),
  workspace_id text not null,
  voucher_id text not null,
  line_number integer not null check (line_number > 0),
  account_code text not null,
  account_title text not null,
  party_id text,
  party_name text,
  cost_center_id text,
  description text not null default '',
  debit numeric(24,4) not null default 0 check (debit >= 0),
  credit numeric(24,4) not null default 0 check (credit >= 0),
  foreign_debit numeric(24,4),
  foreign_credit numeric(24,4),
  fx_currency_code text,
  unique (workspace_id, voucher_id, line_number),
  foreign key (workspace_id, voucher_id)
    references public.holoo_apex_ledger_journals(workspace_id, voucher_id) on delete restrict,
  check (not (debit > 0 and credit > 0)),
  check (debit > 0 or credit > 0)
);

create function public.holoo_apply_accounting_batch(text,text,uuid,text,jsonb)
returns jsonb language sql as $$ select '{}'::jsonb $$;
create function public.holoo_apply_accounting_record_mutation(
  text,text,uuid,text,text,text,text,bigint,jsonb,text,bigint
)
returns jsonb language sql as $$ select '{}'::jsonb $$;

CREATE OR REPLACE FUNCTION public.holoo_apex_capture_posted_voucher_to_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_after jsonb;
  v_before jsonb;
  v_invoice_event public.holoo_apex_events%rowtype;
  v_product_event public.holoo_apex_events%rowtype;
  v_invoice jsonb;
  v_product_before jsonb;
  v_product_after jsonb;
  v_item_row record;
  v_layer jsonb;
  v_after_layer jsonb;
  v_source_layer jsonb;
  v_receipt_cost numeric(24,4);
  v_product_qty numeric(24,4);
  v_item jsonb;
  v_allocation jsonb;
  v_expected jsonb := '[]'::jsonb;
  v_invoice_type text;
  v_cogs numeric(24,4) := 0;
  v_allocated_qty numeric(24,4);
  v_item_qty numeric(24,4);
  v_item_index bigint;
  v_layer_remaining numeric(24,4);
  v_expected_take numeric(24,4);
  v_actual_take numeric(24,4);
  v_prior_take numeric(24,4);
  v_remaining_to_allocate numeric(24,4);
  v_product_total numeric(24,4);
  v_expected_stock numeric(24,4);
  v_before_layer_count integer;
  v_after_layer_count integer;
  v_opening_layer_id text;
  v_grand numeric(24,4);
  v_vat numeric(24,4);
  v_cash numeric(24,4);
  v_bank numeric(24,4);
  v_cheque numeric(24,4);
  v_credit numeric(24,4);
  v_net numeric(24,4);
  v_credit_part numeric(24,4);
  v_waste_cost numeric(24,4);
  v_line jsonb;
  v_line_number integer := 0;
  v_line_debit numeric(24,4);
  v_line_credit numeric(24,4);
  v_sum_debit numeric(24,4) := 0;
  v_sum_credit numeric(24,4) := 0;
  v_total_debit numeric(24,4);
  v_total_credit numeric(24,4);
begin
  if new.entity_type <> 'vouchers' then
    return new;
  end if;

  v_after := new.payload->'after';
  v_before := new.payload->'before';

  if jsonb_typeof(v_before) = 'object' and v_before->>'status' = 'permanent' then
    raise exception 'posted_voucher_is_immutable:%', new.entity_id using errcode = '55000';
  end if;

  if new.action = 'delete' or jsonb_typeof(v_after) <> 'object'
     or coalesce(v_after->>'status','') <> 'permanent' then
    return new;
  end if;

  if v_after->>'id' is distinct from new.entity_id
     or jsonb_typeof(v_after->'voucherNumber') <> 'number'
     or jsonb_typeof(v_after->'date') <> 'string'
     or jsonb_typeof(v_after->'voucherType') <> 'string'
     or jsonb_typeof(v_after->'lines') <> 'array'
     or jsonb_array_length(v_after->'lines') < 2
     or jsonb_typeof(v_after->'totalDebit') <> 'number'
     or jsonb_typeof(v_after->'totalCredit') <> 'number' then
    raise exception 'invalid_posted_voucher_envelope:%', new.entity_id using errcode = '22023';
  end if;

  v_total_debit := (v_after->>'totalDebit')::numeric;
  v_total_credit := (v_after->>'totalCredit')::numeric;
  if v_total_debit < 0 or v_total_credit < 0
     or abs(v_total_debit-v_total_credit) >= 0.0001 then
    raise exception 'posted_voucher_not_balanced:%', new.entity_id using errcode = '22023';
  end if;

  for v_line in select value from jsonb_array_elements(v_after->'lines') loop
    v_line_number := v_line_number + 1;
    if jsonb_typeof(v_line) <> 'object'
       or nullif(v_line->>'accountCode','') is null
       or nullif(v_line->>'accountTitle','') is null
       or jsonb_typeof(v_line->'debit') <> 'number'
       or jsonb_typeof(v_line->'credit') <> 'number' then
      raise exception 'invalid_posted_voucher_line:%:%', new.entity_id, v_line_number using errcode = '22023';
    end if;
    v_line_debit := (v_line->>'debit')::numeric;
    v_line_credit := (v_line->>'credit')::numeric;
    if v_line_debit < 0 or v_line_credit < 0
       or (v_line_debit > 0 and v_line_credit > 0)
       or (v_line_debit = 0 and v_line_credit = 0) then
      raise exception 'invalid_posted_voucher_line_amount:%:%', new.entity_id, v_line_number using errcode = '22023';
    end if;
    v_sum_debit := v_sum_debit + v_line_debit;
    v_sum_credit := v_sum_credit + v_line_credit;
  end loop;
  if abs(v_sum_debit-v_total_debit) >= 0.0001
     or abs(v_sum_credit-v_total_credit) >= 0.0001 then
    raise exception 'posted_voucher_line_totals_mismatch:%', new.entity_id using errcode = '22023';
  end if;

  -- If this event batch contains invoices, every permanent voucher in it must be
  -- linked to its invoice and match the server-recomputed posting for that invoice.
  if exists (
    select 1 from public.holoo_apex_events e
    where e.workspace_id=new.workspace_id and e.transaction_id=new.transaction_id
      and e.entity_type='invoices'
  ) then
    select * into v_invoice_event
    from public.holoo_apex_events e
    where e.workspace_id=new.workspace_id and e.transaction_id=new.transaction_id
      and e.entity_type='invoices' and e.entity_id=v_after->>'referenceId'
    limit 1;
    if not found then
      raise exception 'invoice_voucher_reference_mismatch:%',new.entity_id using errcode='22023';
    end if;
    v_invoice := v_invoice_event.payload->'after';
    if jsonb_typeof(v_invoice) <> 'object'
       or v_invoice->>'id' <> v_invoice_event.entity_id
       or v_invoice->>'voucherId' <> new.entity_id
       or v_after->>'date' <> v_invoice->>'date' then
      raise exception 'invoice_voucher_link_or_date_mismatch:%',new.entity_id using errcode='22023';
    end if;

    v_invoice_type := v_invoice->>'invoiceType';
    if v_invoice_type = 'proforma' then
      raise exception 'proforma_must_not_post_a_permanent_voucher:%',new.entity_id using errcode='22023';
    end if;
    if v_invoice_type not in ('sale','purchase','sale_return','purchase_return','waste') then
      raise exception 'unsupported_invoice_posting_type:%',v_invoice_type using errcode='22023';
    end if;
    if jsonb_typeof(v_invoice->'items') <> 'array'
       or jsonb_array_length(v_invoice->'items') < 1 then
      raise exception 'invoice_has_no_items:%',v_invoice_event.entity_id using errcode='22023';
    end if;

    v_grand := round((v_invoice->>'grandTotal')::numeric);
    v_vat := round(coalesce((v_invoice->>'vatAmount')::numeric,0));
    v_cash := round(coalesce((v_invoice->>'paidCash')::numeric,0));
    v_bank := round(coalesce((v_invoice->>'paidBank')::numeric,0));
    v_cheque := round(coalesce((v_invoice->>'paidCheque')::numeric,0));
    v_credit := round(coalesce((v_invoice->>'creditAmount')::numeric,0));
    if v_grand < 0 or v_vat < 0 or v_vat > v_grand
       or least(v_cash,v_bank,v_cheque,v_credit) < 0 then
      raise exception 'invalid_invoice_amounts:%',v_invoice_event.entity_id using errcode='22023';
    end if;

    -- Verify each outgoing item is fully represented by positive FIFO allocations.
    -- The allocation cost, not the client-supplied unitCostSnapshot, drives COGS.
    if v_invoice_type in ('sale','purchase_return','waste') then
      for v_item_row in
        select value, ordinality
        from jsonb_array_elements(v_invoice->'items') with ordinality as items(value, ordinality)
        order by ordinality
      loop
        v_item := v_item_row.value;
        v_item_index := v_item_row.ordinality;
        v_item_qty := (v_item->>'quantity')::numeric;
        if v_item_qty <= 0 or jsonb_typeof(v_item->'fifoAllocations') <> 'array'
           or jsonb_array_length(v_item->'fifoAllocations') < 1 then
          raise exception 'invoice_fifo_allocations_missing:%',v_invoice_event.entity_id using errcode='22023';
        end if;
        select coalesce(sum((a->>'quantity')::numeric),0),
               coalesce(sum(round((a->>'quantity')::numeric*(a->>'unitCost')::numeric)),0)
          into v_allocated_qty,v_net
        from jsonb_array_elements(v_item->'fifoAllocations') a
        where jsonb_typeof(a)='object'
          and jsonb_typeof(a->'quantity')='number'
          and jsonb_typeof(a->'unitCost')='number'
          and (a->>'quantity')::numeric > 0
          and (a->>'unitCost')::numeric >= 0
          and nullif(a->>'layerId','') is not null;
        if exists (
          select 1 from jsonb_array_elements(v_item->'fifoAllocations') a
          where jsonb_typeof(a)<>'object'
             or jsonb_typeof(a->'quantity')<>'number'
             or jsonb_typeof(a->'unitCost')<>'number'
             or nullif(a->>'layerId','') is null
             or (a->>'quantity')::numeric<=0
             or (a->>'unitCost')::numeric<0
        ) then
          raise exception 'invalid_invoice_fifo_allocation:%',v_invoice_event.entity_id using errcode='22023';
        end if;
        if abs(v_allocated_qty-v_item_qty) > 0.0001 then
          raise exception 'invoice_fifo_quantity_mismatch:%',v_invoice_event.entity_id using errcode='22023';
        end if;

        -- Bind every allocation to a real source layer in the product's pre-event state.
        -- Legacy products without layers may only use the deterministic opening layer at buyPrice.
        select * into v_product_event
        from public.holoo_apex_events pe
        where pe.workspace_id=new.workspace_id and pe.transaction_id=new.transaction_id
          and pe.entity_type='products' and pe.entity_id=v_item->>'productId'
        limit 1;
        if not found then
          raise exception 'invoice_fifo_product_event_missing:%',v_item->>'productId' using errcode='22023';
        end if;
        v_product_before:=v_product_event.payload->'before';
        if jsonb_typeof(v_product_before)<>'object'
           or jsonb_typeof(v_product_before->'stock')<>'number' then
          raise exception 'invoice_fifo_product_before_missing:%',v_item->>'productId' using errcode='22023';
        end if;

        for v_allocation in select value from jsonb_array_elements(v_item->'fifoAllocations') loop
          if jsonb_typeof(v_product_before->'fifoLayers')='array'
             and jsonb_array_length(v_product_before->'fifoLayers')>0 then
            select layer into v_source_layer
            from jsonb_array_elements(v_product_before->'fifoLayers') layer
            where layer->>'id'=v_allocation->>'layerId'
            limit 1;
            if v_source_layer is null
               or (v_source_layer->>'unitCost')::numeric<>(v_allocation->>'unitCost')::numeric
               or (v_source_layer->>'remainingQuantity')::numeric<=0
               or (
                 select coalesce(sum((a->>'quantity')::numeric),0)
                 from jsonb_array_elements(v_invoice->'items') item2
                 cross join lateral jsonb_array_elements(coalesce(item2->'fifoAllocations','[]'::jsonb)) a
                 where item2->>'productId'=v_item->>'productId'
                   and a->>'layerId'=v_allocation->>'layerId'
               ) > (v_source_layer->>'remainingQuantity')::numeric + 0.0001 then
              raise exception 'invoice_fifo_source_layer_mismatch:%:%',v_item->>'productId',v_allocation->>'layerId' using errcode='22023';
            end if;
          else
            if v_allocation->>'layerId' <> 'fifo_opening_'|| (v_item->>'productId')
               or (v_allocation->>'unitCost')::numeric <> coalesce((v_product_before->>'buyPrice')::numeric,0)
               or (
                 select coalesce(sum((a->>'quantity')::numeric),0)
                 from jsonb_array_elements(v_invoice->'items') item2
                 cross join lateral jsonb_array_elements(coalesce(item2->'fifoAllocations','[]'::jsonb)) a
                 where item2->>'productId'=v_item->>'productId'
                   and a->>'layerId'=v_allocation->>'layerId'
               ) > (v_product_before->>'stock')::numeric + 0.0001 then
              raise exception 'invoice_fifo_legacy_opening_layer_mismatch:%:%',v_item->>'productId',v_allocation->>'layerId' using errcode='22023';
            end if;
          end if;
        end loop;

        -- Independently replay FIFO against the pre-event layers. Earlier invoice
        -- lines for the same product are subtracted before validating this line.
        v_remaining_to_allocate := v_item_qty;
        if jsonb_typeof(v_product_before->'fifoLayers')='array'
           and jsonb_array_length(v_product_before->'fifoLayers')>0 then
          for v_layer in
            select value
            from jsonb_array_elements(v_product_before->'fifoLayers')
            order by value->>'receivedAt', value->>'id'
          loop
            select coalesce(sum((a->>'quantity')::numeric),0)
              into v_prior_take
            from jsonb_array_elements(v_invoice->'items') with ordinality as prior_item(value, ordinality)
            cross join lateral jsonb_array_elements(coalesce(prior_item.value->'fifoAllocations','[]'::jsonb)) a
            where prior_item.value->>'productId'=v_item->>'productId'
              and prior_item.ordinality < v_item_index
              and a->>'layerId'=v_layer->>'id';

            v_layer_remaining := greatest(0,(v_layer->>'remainingQuantity')::numeric-v_prior_take);
            if nullif(v_item->>'lotNumber','') is null
               or v_layer->>'lotNumber'=v_item->>'lotNumber' then
              v_expected_take := least(v_layer_remaining,v_remaining_to_allocate);
            else
              v_expected_take := 0;
            end if;

            select coalesce(sum((a->>'quantity')::numeric),0)
              into v_actual_take
            from jsonb_array_elements(v_item->'fifoAllocations') a
            where a->>'layerId'=v_layer->>'id';

            if abs(v_actual_take-v_expected_take)>0.0001 then
              raise exception 'invoice_fifo_oldest_layer_order_mismatch:%:%',v_item->>'productId',v_layer->>'id' using errcode='22023';
            end if;
            v_remaining_to_allocate := v_remaining_to_allocate-v_expected_take;
          end loop;
        else
          v_opening_layer_id := 'fifo_opening_'|| (v_item->>'productId');
          select coalesce(sum((a->>'quantity')::numeric),0)
            into v_prior_take
          from jsonb_array_elements(v_invoice->'items') with ordinality as prior_item(value, ordinality)
          cross join lateral jsonb_array_elements(coalesce(prior_item.value->'fifoAllocations','[]'::jsonb)) a
          where prior_item.value->>'productId'=v_item->>'productId'
            and prior_item.ordinality < v_item_index
            and a->>'layerId'=v_opening_layer_id;

          v_layer_remaining := greatest(0,(v_product_before->>'stock')::numeric-v_prior_take);
          v_expected_take := least(v_layer_remaining,v_remaining_to_allocate);
          select coalesce(sum((a->>'quantity')::numeric),0)
            into v_actual_take
          from jsonb_array_elements(v_item->'fifoAllocations') a
          where a->>'layerId'=v_opening_layer_id;
          if abs(v_actual_take-v_expected_take)>0.0001 then
            raise exception 'invoice_fifo_legacy_opening_order_mismatch:%',v_item->>'productId' using errcode='22023';
          end if;
          v_remaining_to_allocate := v_remaining_to_allocate-v_expected_take;
        end if;

        if v_remaining_to_allocate>0.0001 then
          raise exception 'invoice_fifo_replay_shortage:%:%',v_item->>'productId',v_remaining_to_allocate using errcode='22023';
        end if;

        if v_invoice_type in ('sale','waste','purchase_return') then
          v_cogs := v_cogs + v_net;
        end if;
      end loop;
      v_cogs := round(v_cogs);

      -- Reconcile each affected product's complete FIFO projection after the invoice.
      for v_product_event in
        select pe.*
        from public.holoo_apex_events pe
        where pe.workspace_id=new.workspace_id and pe.transaction_id=new.transaction_id
          and pe.entity_type='products'
          and exists (
            select 1 from jsonb_array_elements(v_invoice->'items') i
            where i->>'productId'=pe.entity_id
          )
      loop
        v_product_before:=v_product_event.payload->'before';
        v_product_after:=v_product_event.payload->'after';
        select coalesce(sum((i->>'quantity')::numeric),0)
          into v_product_total
        from jsonb_array_elements(v_invoice->'items') i
        where i->>'productId'=v_product_event.entity_id;
        v_expected_stock:=round((v_product_before->>'stock')::numeric-v_product_total,2);
        if abs((v_product_after->>'stock')::numeric-v_expected_stock)>0.01 then
          raise exception 'invoice_fifo_product_stock_after_mismatch:%',v_product_event.entity_id using errcode='22023';
        end if;

        if jsonb_typeof(v_product_before->'fifoLayers')='array'
           and jsonb_array_length(v_product_before->'fifoLayers')>0 then
          select count(*) into v_before_layer_count
          from jsonb_array_elements(v_product_before->'fifoLayers');
          select count(*) into v_after_layer_count
          from jsonb_array_elements(coalesce(v_product_after->'fifoLayers','[]'::jsonb));
          if v_before_layer_count<>v_after_layer_count then
            raise exception 'invoice_fifo_product_layer_count_mismatch:%',v_product_event.entity_id using errcode='22023';
          end if;

          for v_layer in select value from jsonb_array_elements(v_product_before->'fifoLayers') loop
            select coalesce(sum((a->>'quantity')::numeric),0)
              into v_allocated_qty
            from jsonb_array_elements(v_invoice->'items') i
            cross join lateral jsonb_array_elements(coalesce(i->'fifoAllocations','[]'::jsonb)) a
            where i->>'productId'=v_product_event.entity_id
              and a->>'layerId'=v_layer->>'id';

            select value into v_after_layer
            from jsonb_array_elements(coalesce(v_product_after->'fifoLayers','[]'::jsonb))
            where value->>'id'=v_layer->>'id'
            limit 1;
            if v_after_layer is null
               or abs((v_after_layer->>'remainingQuantity')::numeric-
                 greatest(0,(v_layer->>'remainingQuantity')::numeric-v_allocated_qty))>0.0001
               or v_after_layer->'receivedQuantity' is distinct from v_layer->'receivedQuantity'
               or v_after_layer->'unitCost' is distinct from v_layer->'unitCost'
               or v_after_layer->'receivedAt' is distinct from v_layer->'receivedAt'
               or v_after_layer->'sourceType' is distinct from v_layer->'sourceType'
               or v_after_layer->'lotNumber' is distinct from v_layer->'lotNumber'
               or v_after_layer->'sourceInvoiceId' is distinct from v_layer->'sourceInvoiceId' then
              raise exception 'invoice_fifo_product_layer_after_mismatch:%:%',v_product_event.entity_id,v_layer->>'id' using errcode='22023';
            end if;
          end loop;
        elsif (v_product_before->>'stock')::numeric>0 then
          v_opening_layer_id:='fifo_opening_'||v_product_event.entity_id;
          select count(*) into v_after_layer_count
          from jsonb_array_elements(coalesce(v_product_after->'fifoLayers','[]'::jsonb));
          select value into v_after_layer
          from jsonb_array_elements(coalesce(v_product_after->'fifoLayers','[]'::jsonb))
          where value->>'id'=v_opening_layer_id
          limit 1;
          if v_after_layer_count<>1 or v_after_layer is null
             or abs((v_after_layer->>'receivedQuantity')::numeric-(v_product_before->>'stock')::numeric)>0.01
             or abs((v_after_layer->>'remainingQuantity')::numeric-v_expected_stock)>0.01
             or abs((v_after_layer->>'unitCost')::numeric-coalesce((v_product_before->>'buyPrice')::numeric,0))>0.0001
             or v_after_layer->>'receivedAt'<>'0000/00/00'
             or v_after_layer->>'sourceType'<>'opening_balance' then
            raise exception 'invoice_fifo_legacy_opening_after_mismatch:%',v_product_event.entity_id using errcode='22023';
          end if;
        else
          select count(*) into v_after_layer_count
          from jsonb_array_elements(coalesce(v_product_after->'fifoLayers','[]'::jsonb));
          if v_after_layer_count<>0 then
            raise exception 'invoice_fifo_unexpected_new_layer:%',v_product_event.entity_id using errcode='22023';
          end if;
        end if;
      end loop;
    elsif v_invoice_type in ('purchase','sale_return') then
      for v_item in select value from jsonb_array_elements(v_invoice->'items') loop
        v_item_qty := (v_item->>'quantity')::numeric;
        if v_item_qty <= 0 or nullif(v_item->>'fifoReceiptLayerId','') is null then
          raise exception 'invoice_fifo_receipt_missing:%',v_invoice_event.entity_id using errcode='22023';
        end if;
        if v_invoice_type='sale_return' then
          if jsonb_typeof(v_item->'unitCostSnapshot')<>'number'
             or (v_item->>'unitCostSnapshot')::numeric<0 then
            raise exception 'sale_return_fifo_receipt_missing:%',v_invoice_event.entity_id using errcode='22023';
          end if;
          v_receipt_cost:=0;
        else
          v_receipt_cost:=case when v_item_qty>0 then
            round(greatest(0,round(v_item_qty*(v_item->>'unitPrice')::numeric)-coalesce((v_item->>'discount')::numeric,0))/v_item_qty)
            else 0 end;
        end if;

        select * into v_product_event
        from public.holoo_apex_events pe
        where pe.workspace_id=new.workspace_id and pe.transaction_id=new.transaction_id
          and pe.entity_type='products' and pe.entity_id=v_item->>'productId'
        limit 1;
        if not found then
          raise exception 'invoice_fifo_product_event_missing:%',v_item->>'productId' using errcode='22023';
        end if;
        v_product_before:=v_product_event.payload->'before';
        v_product_after:=v_product_event.payload->'after';
        if jsonb_typeof(v_product_before)<>'object' or jsonb_typeof(v_product_after)<>'object'
           or jsonb_typeof(v_product_before->'stock')<>'number'
           or jsonb_typeof(v_product_after->'stock')<>'number' then
          raise exception 'invoice_fifo_product_projection_missing:%',v_item->>'productId' using errcode='22023';
        end if;
        if v_invoice_type='sale_return' then
          v_receipt_cost:=greatest(0,round(coalesce(
            nullif((v_item->>'unitCostSnapshot')::numeric,0),
            (v_product_before->>'buyPrice')::numeric,0)));
          v_cogs:=v_cogs+round(v_item_qty*v_receipt_cost);
        end if;
        select layer into v_source_layer
        from jsonb_array_elements(coalesce(v_product_after->'fifoLayers','[]'::jsonb)) layer
        where layer->>'id'=v_item->>'fifoReceiptLayerId'
        limit 1;
        if v_source_layer is null
           or v_source_layer->>'sourceInvoiceId'<>v_invoice_event.entity_id
           or v_source_layer->>'sourceType' <> (case when v_invoice_type='purchase' then 'purchase' else 'sale_return' end)
           or abs((v_source_layer->>'receivedQuantity')::numeric-v_item_qty)>0.0001
           or abs((v_source_layer->>'remainingQuantity')::numeric-v_item_qty)>0.0001
           or abs((v_source_layer->>'unitCost')::numeric-v_receipt_cost)>0.0001 then
          raise exception 'invoice_fifo_receipt_layer_mismatch:%:%',v_item->>'productId',v_item->>'fifoReceiptLayerId' using errcode='22023';
        end if;
      end loop;
      v_cogs:=round(v_cogs);
    end if;

    if v_invoice_type in ('sale','purchase') and abs(v_cash+v_bank+v_cheque+v_credit-v_grand)>1 then
      raise exception 'invoice_settlement_total_mismatch:%',v_invoice_event.entity_id using errcode='22023';
    end if;

    if v_invoice_type='sale' then
      if v_after->>'voucherType' <> 'sales' then raise exception 'invoice_voucher_type_mismatch' using errcode='22023'; end if;
      if v_cash>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10101','debit',v_cash,'credit',0)); end if;
      if v_bank>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10201','debit',v_bank,'credit',0)); end if;
      if v_cheque>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10301','debit',v_cheque,'credit',0)); end if;
      if v_credit>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10401','debit',v_credit,'credit',0)); end if;
      v_net:=greatest(0,v_grand-v_vat);
      v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','60101','debit',0,'credit',v_net));
      if v_vat>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','30301','debit',0,'credit',v_vat)); end if;
      if v_cogs>0 then
        v_expected:=v_expected||jsonb_build_array(
          jsonb_build_object('accountCode','70101','debit',v_cogs,'credit',0),
          jsonb_build_object('accountCode','10501','debit',0,'credit',v_cogs));
      end if;
    elsif v_invoice_type='purchase' then
      if v_after->>'voucherType' <> 'purchase' then raise exception 'invoice_voucher_type_mismatch' using errcode='22023'; end if;
      v_net:=greatest(0,v_grand-v_vat);
      v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10501','debit',v_net,'credit',0));
      if v_vat>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','30302','debit',v_vat,'credit',0)); end if;
      if v_cash>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10101','debit',0,'credit',v_cash)); end if;
      if v_bank>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10201','debit',0,'credit',v_bank)); end if;
      if v_cheque>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','30201','debit',0,'credit',v_cheque)); end if;
      if v_credit>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','30101','debit',0,'credit',v_credit)); end if;
    elsif v_invoice_type='sale_return' then
      if v_after->>'voucherType' <> 'sales' then raise exception 'invoice_voucher_type_mismatch' using errcode='22023'; end if;
      v_net:=greatest(0,v_grand-v_vat);
      v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','60201','debit',v_net,'credit',0));
      if v_vat>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','30301','debit',v_vat,'credit',0)); end if;
      if v_cash>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10101','debit',0,'credit',v_cash)); end if;
      if v_bank>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10201','debit',0,'credit',v_bank)); end if;
      if v_cheque>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','30201','debit',0,'credit',v_cheque)); end if;
      v_credit_part:=greatest(0,round(v_grand-v_cash-v_bank-v_cheque));
      if v_credit_part>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10401','debit',0,'credit',v_credit_part)); end if;
      if v_cogs>0 then
        v_expected:=v_expected||jsonb_build_array(
          jsonb_build_object('accountCode','10501','debit',v_cogs,'credit',0),
          jsonb_build_object('accountCode','70101','debit',0,'credit',v_cogs));
      end if;
    elsif v_invoice_type='purchase_return' then
      if v_after->>'voucherType' <> 'purchase' then raise exception 'invoice_voucher_type_mismatch' using errcode='22023'; end if;
      v_net:=greatest(0,v_grand-v_vat);
      if abs(v_net-v_cogs)>1 then
        raise exception 'purchase_return_fifo_carrying_value_mismatch:%',v_invoice_event.entity_id using errcode='22023';
      end if;
      if v_cash>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10101','debit',v_cash,'credit',0)); end if;
      if v_bank>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10201','debit',v_bank,'credit',0)); end if;
      if v_cheque>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10301','debit',v_cheque,'credit',0)); end if;
      v_credit_part:=greatest(0,round(v_grand-v_cash-v_bank-v_cheque));
      if v_credit_part>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','30101','debit',v_credit_part,'credit',0)); end if;
      v_net:=greatest(0,v_grand-v_vat);
      v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','10501','debit',0,'credit',v_net));
      if v_vat>0 then v_expected:=v_expected||jsonb_build_array(jsonb_build_object('accountCode','30302','debit',0,'credit',v_vat)); end if;
    elsif v_invoice_type='waste' then
      if v_after->>'voucherType' <> 'general' then raise exception 'invoice_voucher_type_mismatch' using errcode='22023'; end if;
      v_waste_cost:=case when v_cogs>0 then v_cogs else greatest(0,round(coalesce((v_invoice->>'subtotal')::numeric,0)-coalesce((v_invoice->>'discount')::numeric,0))) end;
      if v_waste_cost>0 then
        v_expected:=v_expected||jsonb_build_array(
          jsonb_build_object('accountCode','80401','debit',v_waste_cost,'credit',0),
          jsonb_build_object('accountCode','10501','debit',0,'credit',v_waste_cost));
      end if;
    end if;

    if jsonb_array_length(v_expected)<2 then
      raise exception 'invoice_generated_voucher_has_no_postings:%',v_invoice_event.entity_id using errcode='22023';
    end if;

    if exists (
      with expected as (
        select x."accountCode" as account_code,sum(x.debit) as debit,sum(x.credit) as credit
        from jsonb_to_recordset(v_expected) as x("accountCode" text,debit numeric,credit numeric)
        group by x."accountCode"
      ), actual as (
        select l->>'accountCode' as account_code,
          sum((l->>'debit')::numeric) as debit,
          sum((l->>'credit')::numeric) as credit
        from jsonb_array_elements(v_after->'lines') l
        group by l->>'accountCode'
      )
      select 1 from expected e full join actual a using(account_code)
      where abs(coalesce(e.debit,0)-coalesce(a.debit,0))>0.0001
         or abs(coalesce(e.credit,0)-coalesce(a.credit,0))>0.0001
    ) then
      raise exception 'invoice_voucher_does_not_match_server_calculation:%',v_invoice_event.entity_id using errcode='22023';
    end if;
  end if;

  insert into public.holoo_apex_ledger_journals (
    workspace_id, voucher_id, source_event_id, source_transaction_id,
    voucher_number, voucher_date, voucher_type, description, reference_id,
    currency_code, exchange_rate, total_debit, total_credit, actor_id, device_id
  ) values (
    new.workspace_id, new.entity_id, new.operation_id, new.transaction_id,
    (v_after->>'voucherNumber')::bigint, v_after->>'date', v_after->>'voucherType',
    coalesce(v_after->>'description',''), nullif(v_after->>'referenceId',''),
    coalesce(nullif(v_after->>'currencyCode',''),'IRR'),
    nullif(v_after->>'exchangeRate','')::numeric,
    v_total_debit, v_total_credit, new.actor_id, new.device_id
  );

  v_line_number := 0;
  for v_line in select value from jsonb_array_elements(v_after->'lines') loop
    v_line_number := v_line_number + 1;
    insert into public.holoo_apex_ledger_lines (
      workspace_id, voucher_id, line_number, account_code, account_title,
      party_id, party_name, cost_center_id, description, debit, credit,
      foreign_debit, foreign_credit, fx_currency_code
    ) values (
      new.workspace_id, new.entity_id, v_line_number,
      v_line->>'accountCode', v_line->>'accountTitle',
      nullif(v_line->>'partyId',''), nullif(v_line->>'partyName',''),
      nullif(v_line->>'costCenterId',''), coalesce(v_line->>'description',''),
      (v_line->>'debit')::numeric, (v_line->>'credit')::numeric,
      nullif(v_line->>'foreignDebit','')::numeric,
      nullif(v_line->>'foreignCredit','')::numeric,
      nullif(v_line->>'fxCurrencyCode','')
    );
  end loop;
  return new;
end;
$function$
;

create constraint trigger holoo_apex_capture_posted_voucher_to_ledger
after insert on public.holoo_apex_events
deferrable initially deferred
for each row
execute function public.holoo_apex_capture_posted_voucher_to_ledger();
