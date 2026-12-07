import assert from 'node:assert/strict';
import fs from 'node:fs';

const migration = fs.readFileSync(
  new URL('../supabase/migrations/20261207144208_billion_private_synthetic_validation_schema.sql', import.meta.url),
  'utf8',
);
const sqlChecks = fs.readFileSync(
  new URL('../supabase/tests/billion_validation_isolation.sql', import.meta.url),
  'utf8',
);
const worker = fs.readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
const restoreEventIndexes = fs.readFileSync(
  new URL('../supabase/migrations/20261207152712_billion_validation_restore_event_fk_indexes.sql', import.meta.url),
  'utf8',
);

assert.match(migration, /create schema if not exists billion_validation/i);
assert.match(migration, /revoke all on schema billion_validation from public, anon, authenticated, service_role/i);
assert.match(migration, /alter table billion_validation\.workspaces enable row level security/i);
assert.match(migration, /alter table billion_validation\.workspaces force row level security/i);
for (const table of ['workspaces', 'devices', 'operations', 'snapshots', 'restore_events']) {
  assert.match(migration, new RegExp('create table if not exists billion_validation\\.' + table, 'i'));
  assert.match(migration, new RegExp('alter table billion_validation\\.' + table + ' enable row level security', 'i'));
  assert.match(migration, new RegExp('alter table billion_validation\\.' + table + ' force row level security', 'i'));
}
assert.match(migration, /revoke all on all tables in schema billion_validation from public, anon, authenticated, service_role/i);
assert.match(sqlChecks, /has_schema_privilege\(role_name, 'billion_validation', 'USAGE'\)/i);
assert.match(sqlChecks, /has_table_privilege\(role_name, 'billion_validation\.' \|\| table_name, 'SELECT'\)/i);
assert.match(sqlChecks, /API role % has table access/i);
assert.match(sqlChecks, /unique_violation/i);
assert.match(sqlChecks, /foreign_key_violation/i);
assert.match(sqlChecks, /rollback;/i);
assert.doesNotMatch(worker, /billion_validation/, 'Production Worker must not target the private synthetic schema');
assert.doesNotMatch(worker, /SUPABASE_SCHEMA/, 'No unreviewed runtime schema override may be enabled');
console.log('Billion private validation schema contract: PASS');

assert.match(restoreEventIndexes, /on billion_validation\\.restore_events \\(workspace_id, snapshot_id\\)/i);
console.log('Billion private validation restore-event FK index contract: PASS');
