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

console.log('Accounting migration SQL contract tests passed.');
