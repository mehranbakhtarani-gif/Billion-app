\set ON_ERROR_STOP on

create sequence public.fixture_event_sequence start 1;

create function pg_temp.add_event(
  p_transaction uuid,
  p_entity_type text,
  p_entity_id text,
  p_action text,
  p_payload jsonb
) returns void
language plpgsql
as $helper$
declare
  v_seq bigint := nextval('public.fixture_event_sequence');
begin
  insert into public.holoo_apex_events(
    workspace_id,central_sequence,device_id,device_sequence,transaction_id,
    entity_type,entity_id,action,base_revision,payload,payload_hash,actor_id,client_created_at
  ) values (
    'ledger-fixture',v_seq,'normalized:fixture-device',v_seq,p_transaction,
    p_entity_type,p_entity_id,p_action,0,p_payload,repeat('a',64),'fixture-actor',clock_timestamp()
  );
end
$helper$;

-- Standalone opening voucher: the immutable writer posts the journal and lines.
begin;
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000001','vouchers','opening-voucher','post',
 '{"before":null,"after":{"id":"opening-voucher","status":"permanent","voucherNumber":1,"date":"1405/09/14","voucherType":"opening","description":"Opening balance","currencyCode":"IRR","totalDebit":1000,"totalCredit":1000,"lines":[{"accountCode":"10101","accountTitle":"Cash","debit":1000,"credit":0},{"accountCode":"30101","accountTitle":"Opening equity","debit":0,"credit":1000}]}}'
);
commit;

-- Sale: two FIFO layers are consumed oldest-first (5 units @ 100, then 1 @ 200).
begin;
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000002','invoices','sale-invoice','update',
 '{"before":null,"after":{"id":"sale-invoice","voucherId":"sale-voucher","date":"1405/09/14","invoiceType":"sale","grandTotal":1000,"vatAmount":0,"paidCash":1000,"paidBank":0,"paidCheque":0,"creditAmount":0,"items":[{"productId":"product-1","quantity":6,"fifoAllocations":[{"layerId":"lot-a","quantity":5,"unitCost":100},{"layerId":"lot-b","quantity":1,"unitCost":200}]}]}}'
);
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000002','products','product-1','update',
 '{"before":{"stock":10,"buyPrice":100,"fifoLayers":[{"id":"lot-a","receivedQuantity":5,"remainingQuantity":5,"unitCost":100,"receivedAt":"1405/09/01","sourceType":"purchase","lotNumber":"A","sourceInvoiceId":"seed-a"},{"id":"lot-b","receivedQuantity":5,"remainingQuantity":5,"unitCost":200,"receivedAt":"1405/09/02","sourceType":"purchase","lotNumber":"B","sourceInvoiceId":"seed-b"}]},"after":{"stock":4,"buyPrice":100,"fifoLayers":[{"id":"lot-a","receivedQuantity":5,"remainingQuantity":0,"unitCost":100,"receivedAt":"1405/09/01","sourceType":"purchase","lotNumber":"A","sourceInvoiceId":"seed-a"},{"id":"lot-b","receivedQuantity":5,"remainingQuantity":4,"unitCost":200,"receivedAt":"1405/09/02","sourceType":"purchase","lotNumber":"B","sourceInvoiceId":"seed-b"}]}}'
);
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000002','vouchers','sale-voucher','post',
 '{"before":null,"after":{"id":"sale-voucher","status":"permanent","voucherNumber":2,"date":"1405/09/14","voucherType":"sales","referenceId":"sale-invoice","description":"Sale FIFO","currencyCode":"IRR","totalDebit":1700,"totalCredit":1700,"lines":[{"accountCode":"10101","accountTitle":"Cash","debit":1000,"credit":0},{"accountCode":"60101","accountTitle":"Sales revenue","debit":0,"credit":1000},{"accountCode":"70101","accountTitle":"Cost of goods sold","debit":700,"credit":0},{"accountCode":"10501","accountTitle":"Inventory","debit":0,"credit":700}]}}'
);
commit;

-- Purchase receipt: the server validates the receipt layer against invoice quantity/cost.
begin;
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000003','invoices','purchase-invoice','update',
 '{"before":null,"after":{"id":"purchase-invoice","voucherId":"purchase-voucher","date":"1405/09/14","invoiceType":"purchase","grandTotal":300,"vatAmount":0,"paidCash":300,"paidBank":0,"paidCheque":0,"creditAmount":0,"items":[{"productId":"product-1","quantity":3,"unitPrice":100,"discount":0,"fifoReceiptLayerId":"purchase-receipt-1"}]}}'
);
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000003','products','product-1','update',
 '{"before":{"stock":4,"buyPrice":100,"fifoLayers":[]},"after":{"stock":7,"buyPrice":100,"fifoLayers":[{"id":"purchase-receipt-1","receivedQuantity":3,"remainingQuantity":3,"unitCost":100,"receivedAt":"1405/09/14","sourceType":"purchase","lotNumber":"P","sourceInvoiceId":"purchase-invoice"}]}}'
);
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000003','vouchers','purchase-voucher','post',
 '{"before":null,"after":{"id":"purchase-voucher","status":"permanent","voucherNumber":3,"date":"1405/09/14","voucherType":"purchase","referenceId":"purchase-invoice","description":"Purchase receipt","currencyCode":"IRR","totalDebit":300,"totalCredit":300,"lines":[{"accountCode":"10501","accountTitle":"Inventory","debit":300,"credit":0},{"accountCode":"10101","accountTitle":"Cash","debit":0,"credit":300}]}}'
);
commit;

-- Sale return: returned inventory is received at the cost snapshot, not sale price.
begin;
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000004','invoices','sale-return-invoice','update',
 '{"before":null,"after":{"id":"sale-return-invoice","voucherId":"sale-return-voucher","date":"1405/09/14","invoiceType":"sale_return","grandTotal":100,"vatAmount":0,"paidCash":100,"paidBank":0,"paidCheque":0,"creditAmount":0,"items":[{"productId":"product-1","quantity":1,"unitCostSnapshot":100,"fifoReceiptLayerId":"sale-return-receipt-1"}]}}'
);
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000004','products','product-1','update',
 '{"before":{"stock":7,"buyPrice":100},"after":{"stock":8,"buyPrice":100,"fifoLayers":[{"id":"sale-return-receipt-1","receivedQuantity":1,"remainingQuantity":1,"unitCost":100,"receivedAt":"1405/09/14","sourceType":"sale_return","lotNumber":"R","sourceInvoiceId":"sale-return-invoice"}]}}'
);
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000004','vouchers','sale-return-voucher','post',
 '{"before":null,"after":{"id":"sale-return-voucher","status":"permanent","voucherNumber":4,"date":"1405/09/14","voucherType":"sales","referenceId":"sale-return-invoice","description":"Sale return","currencyCode":"IRR","totalDebit":200,"totalCredit":200,"lines":[{"accountCode":"60201","accountTitle":"Sales returns","debit":100,"credit":0},{"accountCode":"10101","accountTitle":"Cash","debit":0,"credit":100},{"accountCode":"10501","accountTitle":"Inventory","debit":100,"credit":0},{"accountCode":"70101","accountTitle":"Cost of goods sold","debit":0,"credit":100}]}}'
);
commit;

-- Purchase return: return is constrained to its named lot and carrying value.
begin;
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000005','invoices','purchase-return-invoice','update',
 '{"before":null,"after":{"id":"purchase-return-invoice","voucherId":"purchase-return-voucher","date":"1405/09/14","invoiceType":"purchase_return","grandTotal":300,"vatAmount":0,"paidCash":300,"paidBank":0,"paidCheque":0,"creditAmount":0,"items":[{"productId":"product-1","quantity":3,"lotNumber":"P","fifoAllocations":[{"layerId":"purchase-receipt-1","quantity":3,"unitCost":100}]}]}}'
);
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000005','products','product-1','update',
 '{"before":{"stock":8,"buyPrice":100,"fifoLayers":[{"id":"purchase-receipt-1","receivedQuantity":3,"remainingQuantity":3,"unitCost":100,"receivedAt":"1405/09/14","sourceType":"purchase","lotNumber":"P","sourceInvoiceId":"purchase-invoice"}]},"after":{"stock":5,"buyPrice":100,"fifoLayers":[{"id":"purchase-receipt-1","receivedQuantity":3,"remainingQuantity":0,"unitCost":100,"receivedAt":"1405/09/14","sourceType":"purchase","lotNumber":"P","sourceInvoiceId":"purchase-invoice"}]}}'
);
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000005','vouchers','purchase-return-voucher','post',
 '{"before":null,"after":{"id":"purchase-return-voucher","status":"permanent","voucherNumber":5,"date":"1405/09/14","voucherType":"purchase","referenceId":"purchase-return-invoice","description":"Purchase return","currencyCode":"IRR","totalDebit":300,"totalCredit":300,"lines":[{"accountCode":"10101","accountTitle":"Cash","debit":300,"credit":0},{"accountCode":"10501","accountTitle":"Inventory","debit":0,"credit":300}]}}'
);
commit;

-- Waste: FIFO valuation is posted to the waste expense account.
begin;
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000006','invoices','waste-invoice','update',
 '{"before":null,"after":{"id":"waste-invoice","voucherId":"waste-voucher","date":"1405/09/14","invoiceType":"waste","grandTotal":0,"subtotal":400,"discount":0,"vatAmount":0,"paidCash":0,"paidBank":0,"paidCheque":0,"creditAmount":0,"items":[{"productId":"product-1","quantity":2,"lotNumber":"B","fifoAllocations":[{"layerId":"lot-b","quantity":2,"unitCost":200}]}]}}'
);
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000006','products','product-1','update',
 '{"before":{"stock":5,"buyPrice":100,"fifoLayers":[{"id":"lot-a","receivedQuantity":5,"remainingQuantity":0,"unitCost":100,"receivedAt":"1405/09/01","sourceType":"purchase","lotNumber":"A","sourceInvoiceId":"seed-a"},{"id":"lot-b","receivedQuantity":5,"remainingQuantity":4,"unitCost":200,"receivedAt":"1405/09/02","sourceType":"purchase","lotNumber":"B","sourceInvoiceId":"seed-b"},{"id":"purchase-receipt-1","receivedQuantity":3,"remainingQuantity":0,"unitCost":100,"receivedAt":"1405/09/14","sourceType":"purchase","lotNumber":"P","sourceInvoiceId":"purchase-invoice"},{"id":"sale-return-receipt-1","receivedQuantity":1,"remainingQuantity":1,"unitCost":100,"receivedAt":"1405/09/14","sourceType":"sale_return","lotNumber":"R","sourceInvoiceId":"sale-return-invoice"}]},"after":{"stock":3,"buyPrice":100,"fifoLayers":[{"id":"lot-a","receivedQuantity":5,"remainingQuantity":0,"unitCost":100,"receivedAt":"1405/09/01","sourceType":"purchase","lotNumber":"A","sourceInvoiceId":"seed-a"},{"id":"lot-b","receivedQuantity":5,"remainingQuantity":2,"unitCost":200,"receivedAt":"1405/09/02","sourceType":"purchase","lotNumber":"B","sourceInvoiceId":"seed-b"},{"id":"purchase-receipt-1","receivedQuantity":3,"remainingQuantity":0,"unitCost":100,"receivedAt":"1405/09/14","sourceType":"purchase","lotNumber":"P","sourceInvoiceId":"purchase-invoice"},{"id":"sale-return-receipt-1","receivedQuantity":1,"remainingQuantity":1,"unitCost":100,"receivedAt":"1405/09/14","sourceType":"sale_return","lotNumber":"R","sourceInvoiceId":"sale-return-invoice"}]}}'
);
select pg_temp.add_event(
 '10000000-0000-4000-8000-000000000006','vouchers','waste-voucher','post',
 '{"before":null,"after":{"id":"waste-voucher","status":"permanent","voucherNumber":6,"date":"1405/09/14","voucherType":"general","referenceId":"waste-invoice","description":"Inventory waste","currencyCode":"IRR","totalDebit":400,"totalCredit":400,"lines":[{"accountCode":"80401","accountTitle":"Waste expense","debit":400,"credit":0},{"accountCode":"10501","accountTitle":"Inventory","debit":0,"credit":400}]}}'
);
commit;

-- End-to-end normalized-record -> event-envelope -> production ledger writer path.
-- Seed the product's pre-state without actor context, then update it in the posting transaction.
insert into public.holoo_apex_records(
  workspace_id,collection_name,record_id,payload,updated_by_device
) values (
  'bridge-fixture','products','bridge-product',
  '{"id":"bridge-product","stock":10,"buyPrice":100,"fifoLayers":[{"id":"bridge-lot-a","receivedQuantity":5,"remainingQuantity":5,"unitCost":100,"receivedAt":"1405/09/01","sourceType":"purchase","lotNumber":"A","sourceInvoiceId":"seed-a"},{"id":"bridge-lot-b","receivedQuantity":5,"remainingQuantity":5,"unitCost":200,"receivedAt":"1405/09/02","sourceType":"purchase","lotNumber":"B","sourceInvoiceId":"seed-b"}]}'::jsonb,
  'bridge-device'
);

begin;
set local holoo.actor_id = 'bridge-actor';
set local holoo.transaction_id = '20000000-0000-4000-8000-000000000001';

insert into public.holoo_apex_records(
  workspace_id,collection_name,record_id,payload,updated_by_device
) values (
  'bridge-fixture','invoices','bridge-invoice',
  '{"id":"bridge-invoice","voucherId":"bridge-voucher","date":"1405/09/14","invoiceType":"sale","grandTotal":1000,"vatAmount":0,"paidCash":1000,"paidBank":0,"paidCheque":0,"creditAmount":0,"items":[{"productId":"bridge-product","quantity":6,"fifoAllocations":[{"layerId":"bridge-lot-a","quantity":5,"unitCost":100},{"layerId":"bridge-lot-b","quantity":1,"unitCost":200}]}]}'::jsonb,
  'bridge-device'
);

update public.holoo_apex_records
set payload = '{"id":"bridge-product","stock":4,"buyPrice":100,"fifoLayers":[{"id":"bridge-lot-a","receivedQuantity":5,"remainingQuantity":0,"unitCost":100,"receivedAt":"1405/09/01","sourceType":"purchase","lotNumber":"A","sourceInvoiceId":"seed-a"},{"id":"bridge-lot-b","receivedQuantity":5,"remainingQuantity":4,"unitCost":200,"receivedAt":"1405/09/02","sourceType":"purchase","lotNumber":"B","sourceInvoiceId":"seed-b"}]}'::jsonb
where workspace_id='bridge-fixture' and collection_name='products' and record_id='bridge-product';

insert into public.holoo_apex_records(
  workspace_id,collection_name,record_id,payload,updated_by_device
) values (
  'bridge-fixture','vouchers','bridge-voucher',
  '{"id":"bridge-voucher","status":"permanent","voucherNumber":99,"date":"1405/09/14","voucherType":"sales","referenceId":"bridge-invoice","description":"Normalized bridge sale","currencyCode":"IRR","totalDebit":1700,"totalCredit":1700,"lines":[{"accountCode":"10101","accountTitle":"Cash","debit":1000,"credit":0},{"accountCode":"60101","accountTitle":"Sales revenue","debit":0,"credit":1000},{"accountCode":"70101","accountTitle":"Cost of goods sold","debit":700,"credit":0},{"accountCode":"10501","accountTitle":"Inventory","debit":0,"credit":700}]}'::jsonb,
  'bridge-device'
);
commit;

do $bridge_assert$
begin
  if (select count(*) from public.holoo_apex_events
      where workspace_id='bridge-fixture'
        and transaction_id='20000000-0000-4000-8000-000000000001'
        and actor_id='bridge-actor'
        and entity_type in ('invoices','products','vouchers')) <> 3 then
    raise exception 'normalized records did not emit all three trusted actor events';
  end if;
  if (select count(*) from public.holoo_apex_ledger_journals
      where workspace_id='bridge-fixture' and voucher_id='bridge-voucher') <> 1 then
    raise exception 'normalized permanent voucher did not reach the production ledger writer';
  end if;
  if (select sum(debit) from public.holoo_apex_ledger_lines
      where workspace_id='bridge-fixture' and voucher_id='bridge-voucher'
        and account_code='70101') <> 700 then
    raise exception 'normalized bridge sale did not preserve FIFO-derived COGS';
  end if;
end
$bridge_assert$;

-- An otherwise balanced sale with no product snapshot must abort the complete event batch.
do $rollback$
begin
  begin
    perform pg_temp.add_event(
      '10000000-0000-4000-8000-000000000007','invoices','orphan-sale-invoice','update',
      '{"before":null,"after":{"id":"orphan-sale-invoice","voucherId":"orphan-sale-voucher","date":"1405/09/14","invoiceType":"sale","grandTotal":100,"vatAmount":0,"paidCash":100,"paidBank":0,"paidCheque":0,"creditAmount":0,"items":[{"productId":"missing-product","quantity":1,"fifoAllocations":[{"layerId":"missing-layer","quantity":1,"unitCost":100}]}]}}'
    );
    perform pg_temp.add_event(
      '10000000-0000-4000-8000-000000000007','vouchers','orphan-sale-voucher','post',
      '{"before":null,"after":{"id":"orphan-sale-voucher","status":"permanent","voucherNumber":7,"date":"1405/09/14","voucherType":"sales","referenceId":"orphan-sale-invoice","totalDebit":200,"totalCredit":200,"lines":[{"accountCode":"10101","accountTitle":"Cash","debit":100,"credit":0},{"accountCode":"60101","accountTitle":"Sales","debit":0,"credit":100},{"accountCode":"70101","accountTitle":"COGS","debit":100,"credit":0},{"accountCode":"10501","accountTitle":"Inventory","debit":0,"credit":100}]}}'
    );
    set constraints all immediate;
    raise exception 'missing FIFO product event unexpectedly committed';
  exception when sqlstate '22023' then
    null;
  end;
  if exists (select 1 from public.holoo_apex_events where transaction_id='10000000-0000-4000-8000-000000000007') then
    raise exception 'failed FIFO batch left event rows behind';
  end if;
  if exists (select 1 from public.holoo_apex_ledger_journals where voucher_id='orphan-sale-voucher') then
    raise exception 'failed FIFO batch left a ledger journal behind';
  end if;
end
$rollback$;

do $assert$
begin
  if (select count(*) from public.holoo_apex_ledger_journals) <> 7 then
    raise exception 'expected 7 posted journals, got %',(select count(*) from public.holoo_apex_ledger_journals);
  end if;
  if (select count(*) from public.holoo_apex_ledger_lines) <> 20 then
    raise exception 'expected 20 ledger lines, got %',(select count(*) from public.holoo_apex_ledger_lines);
  end if;
  if exists (select 1 from public.holoo_apex_ledger_journals where abs(total_debit-total_credit)>=0.0001) then
    raise exception 'unbalanced ledger journal detected';
  end if;
  if (select sum(debit) from public.holoo_apex_ledger_lines where voucher_id='sale-voucher' and account_code='70101') <> 700 then
    raise exception 'sale COGS does not match FIFO allocation cost';
  end if;
  if (select sum(debit) from public.holoo_apex_ledger_lines where voucher_id='purchase-voucher' and account_code='10501') <> 300 then
    raise exception 'purchase receipt value mismatch';
  end if;
  if (select sum(debit) from public.holoo_apex_ledger_lines where voucher_id='sale-return-voucher' and account_code='10501') <> 100 then
    raise exception 'sale return receipt value mismatch';
  end if;
  if (select sum(credit) from public.holoo_apex_ledger_lines where voucher_id='purchase-return-voucher' and account_code='10501') <> 300 then
    raise exception 'purchase return carrying value mismatch';
  end if;
  if (select sum(debit) from public.holoo_apex_ledger_lines where voucher_id='waste-voucher' and account_code='80401') <> 400 then
    raise exception 'waste FIFO expense mismatch';
  end if;
end
$assert$;

select 'PASS: normalized bridge, standalone, sale FIFO, purchase receipt, sale return, purchase return, waste and atomic rollback' as result;
