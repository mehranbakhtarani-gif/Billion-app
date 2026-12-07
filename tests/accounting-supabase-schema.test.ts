import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const sql = fs.readFileSync(
  path.join(root, 'supabase/migrations/202611300001_accounting_records_and_voucher_counters.sql'),
  'utf8'
);
const accounting = fs.readFileSync(path.join(root, 'src/context/AccountingContext.tsx'), 'utf8');
const operationalDb = fs.readFileSync(path.join(root, 'src/lib/operationalDb.ts'), 'utf8');

assert.ok(sql.includes('create table if not exists public.holoo_apex_records'), 'Normalized accounting record table is required');
assert.ok(sql.includes('record_version bigint not null default 1'), 'Remote records must support optimistic concurrency versions');
assert.ok(sql.includes('deleted_at timestamptz'), 'Deletes must be represented as tombstones');
assert.ok(sql.includes('idx_holoo_apex_records_voucher_sequence'), 'Voucher sequence must have a unique database constraint');
assert.ok(sql.includes('create table if not exists public.holoo_apex_voucher_counters'), 'Voucher counters must be workspace/fiscal-year scoped');
assert.ok(sql.includes('create or replace function public.holoo_reserve_voucher_number'), 'Atomic voucher reservation RPC is required');
assert.ok(sql.includes('on conflict (workspace_id, fiscal_year)'), 'Voucher reservations must serialize concurrent upserts');
assert.ok(sql.includes('revoke all on table public.holoo_apex_records from anon, authenticated'), 'Browser roles must not access accounting records directly');
assert.ok(sql.includes('grant all on table public.holoo_apex_records to service_role'), 'Trusted server role must access accounting records');
assert.ok(sql.includes('revoke all on function public.holoo_reserve_voucher_number'), 'Voucher RPC must not be executable by public roles');
assert.ok(!accounting.includes('onAuthStateChanged('), 'Firebase auth listener must be disabled during the Supabase-only cutover');
assert.ok(!accounting.includes('getAuth(') && !accounting.includes('signInWith'), 'Local-first startup must not include any Firebase authentication calls');
assert.ok(!accounting.includes('runTransaction(db'), 'Firestore transactions must be removed from the accounting context');
assert.ok(!accounting.includes("from 'firebase/firestore'") && !accounting.includes("from 'firebase/auth'"), 'Accounting context must not import Firebase SDK modules');
for (const operation of ['setDoc(', 'updateDoc(', 'deleteDoc(', 'onSnapshot(', 'writeBatch(', 'getDocs(', 'getDoc(']) {
  assert.ok(!accounting.includes(operation), `Accounting context must not issue ${operation} Firestore operations`);
}
assert.ok(operationalDb.includes("'syncOutbox'") && operationalDb.includes("'syncInbox'"), 'Existing offline outbox/inbox stores must be preserved');

const tenantSecurity = fs.readFileSync(
  path.join(root, 'supabase/migrations/202611300010_enterprise_tenant_rls_and_balance_guards.sql'),
  'utf8'
);
const deviceSecurity = fs.readFileSync(
  path.join(root, 'supabase/migrations/202611300015_secure_enrollment_grants_and_admin_guard.sql'),
  'utf8'
);
const triggerAcl = fs.readFileSync(
  path.join(root, 'supabase/migrations/202612050003_harden_service_only_enrollment_and_trigger_function_acl.sql'),
  'utf8'
);
const definerHardening = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261207000200_holoo_apex_ledger_truncate_guard.sql'),
  'utf8'
);
for (const rpc of [
  'holoo_enroll_trusted_device',
  'holoo_assert_device_workspace_role',
  'holoo_assert_device_collection_permission',
  'holoo_apply_accounting_record_mutation',
  'holoo_apply_accounting_batch',
  'holoo_save_workspace_extensions',
  'holoo_create_workspace_snapshot',
  'holoo_provision_workspace_bootstrap_grant',
]) {
  assert.ok(deviceSecurity.includes(`revoke all on function public.${rpc}`), `Client roles must be revoked from ${rpc}`);
  assert.ok(deviceSecurity.includes(`grant execute on function public.${rpc}`), `${rpc} must have an explicit trusted-server grant`);
}
assert.ok(tenantSecurity.includes('revoke all on function public.holoo_safe_reset_workspace(text, text, text)'));
assert.ok(tenantSecurity.includes('grant execute on function public.holoo_safe_reset_workspace(text, text, text)'));
assert.ok(tenantSecurity.includes('grant execute on function public.holoo_is_tenant_member(text) to authenticated, service_role'));
assert.ok(triggerAcl.includes('REVOKE EXECUTE ON FUNCTION public.holoo_enforce_balanced_voucher_record() FROM PUBLIC, anon, authenticated'));
assert.ok(triggerAcl.includes('REVOKE EXECUTE ON FUNCTION public.holoo_guard_trusted_device_label_immutable() FROM PUBLIC, anon, authenticated'));
assert.ok(definerHardening.includes("ALTER FUNCTION public.holoo_is_tenant_member(text)\n  SET search_path TO 'pg_catalog', 'public', 'pg_temp'"));

for (const signature of [
  'holoo_safe_reset_workspace(text, text, text)',
  'holoo_apply_accounting_batch(text, text, uuid, text, jsonb)',
  'holoo_apply_accounting_record_mutation(text, text, uuid, text, text, text, text, bigint, jsonb, text, bigint)',
  'holoo_assert_device_collection_permission(text, text, text, text)',
  'holoo_assert_device_workspace_role(text, text, text[])',
  'holoo_check_and_increment_rate_limit(text, integer, integer)',
  'holoo_create_workspace_snapshot(text, text, text, jsonb, text, integer, integer, integer, integer, integer)',
  'holoo_enroll_trusted_device(text, text, text, text, text, text, text)',
  'holoo_provision_workspace_bootstrap_grant(text, text, text, integer)',
  'holoo_reserve_voucher_number(text, text, bigint, text, uuid, text)',
  'holoo_reserve_voucher_number(text, text, bigint, text)',
  'holoo_save_workspace_extensions(text, text, jsonb)',
  'holoo_save_workspace_extensions(text, text, jsonb, bigint)',
]) {
  assert.ok(
    definerHardening.includes(`ALTER FUNCTION public.${signature}\n  SET search_path TO 'pg_catalog', 'public', 'pg_temp'`),
    `SECURITY DEFINER RPC must pin pg_catalog, public, pg_temp search_path: ${signature}`
  );
}


console.log('PASS  Supabase accounting schema contract and Firebase auth cutover guards');
