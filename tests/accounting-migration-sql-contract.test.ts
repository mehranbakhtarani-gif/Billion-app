import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/migrations/202611300004_atomic_accounting_business_batches.sql', import.meta.url),
  'utf8',
);

assert.equal((migration.match(/create or replace function/gi) || []).length, 1);
assert.equal((migration.match(/\$\$/g) || []).length, 2);
assert.match(migration, /if coalesce\(v_item->>'sequenceNo', ''\) <> '' then[\s\S]*?!~ '\^\[0-9\]\{1,18\}\$' then[\s\S]*?end if;/);
assert.match(migration, /v_sequence_no := null;/);
assert.match(migration, /order by value->>'collectionName', value->>'recordId'/);
assert.match(migration, /grant execute on function public\.holoo_apply_accounting_batch\(text, text, uuid, text, jsonb\)\s+to service_role;/);
assert.doesNotMatch(migration, /\n then\s+raise exception 'Invalid accounting sequence number'/);
assert.match(migration.trimEnd(), /to service_role;$/);


const liveParityMigration = readFileSync(
  new URL('../supabase/migrations/202612030001_sync_atomic_accounting_batch_with_live_definition.sql', import.meta.url),
  'utf8',
);
assert.equal((liveParityMigration.match(/create or replace function/gi) || []).length, 1);
assert.equal((liveParityMigration.match(/\$function\$/g) || []).length, 2);
assert.match(liveParityMigration, /jsonb_array_length\(p_mutations\) > 1000/);
assert.match(liveParityMigration, /v_source_invoice_id/);
assert.match(liveParityMigration, /Return quantity exceeds source invoice balance/);
assert.match(liveParityMigration, /Cannot delete source invoice while active returns exist/);
assert.match(liveParityMigration, /security definer/i);
assert.match(liveParityMigration, /set search_path to 'public'/i);
assert.ok(liveParityMigration.includes('revoke all on function public.holoo_apply_accounting_batch(text, text, uuid, text, jsonb)'));
assert.ok(liveParityMigration.includes('from public, anon, authenticated;'));
assert.ok(liveParityMigration.includes('grant execute on function public.holoo_apply_accounting_batch(text, text, uuid, text, jsonb)'));
assert.ok(liveParityMigration.includes('to service_role;'));


const reconciliationMigration = readFileSync(
  new URL('../supabase/migrations/202612050001_device_rbac_enrollment_reconciliation.sql', import.meta.url),
  'utf8',
);
assert.equal((reconciliationMigration.match(/create or replace function public\.holoo_apply_accounting_batch/gi) || []).length, 1);
assert.match(reconciliationMigration, /create table if not exists public\.holoo_apex_enrollment_grants/i);
assert.match(reconciliationMigration, /create or replace function public\.holoo_enroll_trusted_device/i);
assert.match(reconciliationMigration, /create or replace function public\.holoo_provision_workspace_bootstrap_grant/i);
assert.match(reconciliationMigration, /holoo_assert_device_collection_permission/i);
assert.match(reconciliationMigration, /update public\.holoo_apex_device_sessions/i);
assert.match(reconciliationMigration, /holoo_apex_trusted_devices_role_check/);
assert.match(reconciliationMigration, /holoo_apex_device_sessions_role_check/);
assert.match(reconciliationMigration, /Return quantity exceeds source invoice balance/);
assert.match(reconciliationMigration, /Cannot delete source invoice while active returns exist/);
const reconciledBatchStart = reconciliationMigration.search(/create or replace function public\.holoo_apply_accounting_batch/i);
const reconciledBatch = reconciliationMigration.slice(reconciledBatchStart);
assert.ok(reconciledBatch.indexOf('holoo_assert_device_collection_permission') < reconciledBatch.indexOf('insert into public.holoo_apex_operation_ledger'));

console.log('Accounting migration SQL contract tests passed.');


const triggerSearchPathMigration = readFileSync(
  new URL('../supabase/migrations/202612050002_fix_trusted_device_trigger_search_path.sql', import.meta.url),
  'utf8',
);
assert.match(triggerSearchPathMigration, /alter function public\\.holoo_guard_trusted_device_label_immutable\\(\\)\\s+set search_path = '';/i);
assert.match(triggerSearchPathMigration.trimEnd(), /commit;$/i);
