\set ON_ERROR_STOP on

-- Standalone permanent voucher: a trusted normalized write emits one post event.
begin;
set local holoo.actor_id = 'fixture-actor';
set local holoo.transaction_id = '11111111-1111-4111-8111-111111111111';
insert into public.holoo_apex_records(
  workspace_id, collection_name, record_id, payload, updated_by_device
) values (
  'fixture-workspace', 'vouchers', 'opening-1',
  '{"status":"permanent","voucherType":"opening","lines":[]}'::jsonb,
  'fixture-device'
);
commit;

do $$
begin
  if (select count(*) from public.holoo_apex_events
      where workspace_id='fixture-workspace' and entity_type='vouchers'
        and entity_id='opening-1' and action='post' and actor_id='fixture-actor') <> 1 then
    raise exception 'standalone voucher event was not captured exactly once';
  end if;
end $$;

-- A permanent voucher cannot be rewritten, even with trusted actor context.
do $$
begin
  begin
    update public.holoo_apex_records
      set payload = payload || '{"description":"rewritten"}'::jsonb
      where workspace_id='fixture-workspace' and collection_name='vouchers' and record_id='opening-1';
    raise exception 'permanent voucher update unexpectedly succeeded';
  exception when sqlstate '55000' then
    null;
  end;
  if (select payload->>'description' from public.holoo_apex_records
      where workspace_id='fixture-workspace' and collection_name='vouchers' and record_id='opening-1') is not null then
    raise exception 'rejected permanent voucher update changed stored data';
  end if;
end $$;

-- Even privileged physical DELETE cannot erase a permanent voucher.
do $delete_guard$
begin
  begin
    delete from public.holoo_apex_records
      where workspace_id='fixture-workspace'
        and collection_name='vouchers'
        and record_id='opening-1';
    raise exception 'permanent voucher physical DELETE unexpectedly succeeded';
  exception when sqlstate '55000' then
    null;
  end;
  if not exists (
    select 1 from public.holoo_apex_records
    where workspace_id='fixture-workspace'
      and collection_name='vouchers'
      and record_id='opening-1'
  ) then
    raise exception 'permanent voucher was physically deleted despite guard';
  end if;
end $delete_guard$;

-- A permanent voucher without trusted actor/transaction context fails closed.
do $$
begin
  begin
    insert into public.holoo_apex_records(
      workspace_id, collection_name, record_id, payload, updated_by_device
    ) values (
      'fixture-workspace', 'vouchers', 'untrusted-1',
      '{"status":"permanent","voucherType":"opening"}'::jsonb, 'fixture-device'
    );
    raise exception 'permanent voucher insert without actor unexpectedly succeeded';
  exception when insufficient_privilege then
    null;
  end;
end $$;

-- A linked sales voucher and its invoice must be emitted in the same transaction.
begin;
set local holoo.actor_id = 'fixture-actor';
set local holoo.transaction_id = '22222222-2222-4222-8222-222222222222';
insert into public.holoo_apex_records(
  workspace_id, collection_name, record_id, payload, updated_by_device
) values
  ('fixture-workspace','invoices','invoice-1','{"invoiceType":"sales","items":[]}'::jsonb,'fixture-device'),
  ('fixture-workspace','vouchers','sales-voucher-1',
   '{"status":"permanent","voucherType":"sales","referenceId":"invoice-1","lines":[]}'::jsonb,
   'fixture-device');
commit;

do $$
begin
  if (select count(*) from public.holoo_apex_events
      where transaction_id='22222222-2222-4222-8222-222222222222'
        and entity_type in ('invoices','vouchers')) <> 2 then
    raise exception 'linked invoice/voucher event pair was not captured atomically';
  end if;
end $$;

-- A linked sales voucher without its invoice event is rejected when deferred
-- constraints are forced before the surrounding test transaction completes.
do $guard$
begin
  perform set_config('holoo.actor_id', 'fixture-actor', true);
  perform set_config('holoo.transaction_id', '33333333-3333-4333-8333-333333333333', true);
  begin
    insert into public.holoo_apex_records(
      workspace_id, collection_name, record_id, payload, updated_by_device
    ) values (
      'fixture-workspace','vouchers','sales-voucher-orphan',
      '{"status":"permanent","voucherType":"sales","referenceId":"missing-invoice","lines":[]}'::jsonb,
      'fixture-device'
    );
    set constraints all immediate;
    raise exception 'linked voucher without invoice event unexpectedly committed';
  exception when sqlstate '22023' then
    null;
  end;
  if exists (select 1 from public.holoo_apex_records
             where workspace_id='fixture-workspace'
               and collection_name='vouchers'
               and record_id='sales-voucher-orphan') then
    raise exception 'orphan linked voucher survived rejected transaction sub-block';
  end if;
end $guard$;
