import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reconstructMigrations } from '../scripts/reconstruct-supabase-migrations.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const archive: { format_version: number; entry_count: number; entries: Array<{ version: string; name: string; statements: string[] }> } = JSON.parse(fs.readFileSync(
  path.join(root, 'supabase/migration-history/live-history-2026-12-07.json'),
  'utf8',
));
assert.equal(archive.format_version, 1);
assert.equal(archive.entry_count, 63);
assert.equal(archive.entries.length, 63);
assert.equal(new Set(archive.entries.map((entry) => entry.version)).size, 63);

const replayBaseline = fs.readFileSync(
  path.join(root, 'supabase/migration-history/prehistory-bootstrap.sql'),
  'utf8',
);
assert.ok(replayBaseline.includes('CREATE OR REPLACE FUNCTION public.rls_auto_enable()'));
assert.ok(replayBaseline.includes('RETURNS event_trigger'));
assert.ok(replayBaseline.includes('SECURITY DEFINER'));
assert.ok(replayBaseline.includes("SET search_path TO 'pg_catalog'"));
assert.ok(replayBaseline.includes('CREATE EVENT TRIGGER ensure_rls'));
assert.ok(replayBaseline.includes('ON ddl_command_end'));
assert.ok(replayBaseline.includes("WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')"));
assert.ok(replayBaseline.includes('CREATE TABLE IF NOT EXISTS public.holoo_apex_audit_log'));
assert.ok(replayBaseline.includes('CREATE INDEX IF NOT EXISTS idx_holoo_apex_audit_owner_time'));
assert.ok(replayBaseline.includes('ALTER TABLE public.holoo_apex_audit_log ENABLE ROW LEVEL SECURITY'));

assert.throws(
  () => reconstructMigrations(path.join(root, 'supabase/migrations')),
  /Refusing to overwrite the tracked production migration directory/,
);

const output = fs.mkdtempSync(path.join(os.tmpdir(), 'billion-live-migrations-'));
try {
  const result = reconstructMigrations(output);
  const sqlFiles = fs.readdirSync(output).filter((name) => name.endsWith('.sql')).sort();
  assert.equal(result.migrationCount, 64);
  assert.equal(result.liveMigrationCount, 63);
  assert.equal(sqlFiles.length, 64);
  assert.equal(result.firstVersion, '20261123001512');
  assert.equal(result.lastVersion, '20261207152712');

  const bootstrap = fs.readFileSync(path.join(root, 'supabase/migration-history/prehistory-bootstrap.sql'), 'utf8');
  assert.equal(fs.readFileSync(path.join(output, '20261123001512_legacy_rls_auto_enable_bootstrap.sql'), 'utf8'), bootstrap);

  const expected = archive.entries.find((entry) => entry.version === '20261207152712');
  assert.ok(expected, 'expected live FK index migration is present in the archive');
  const reconstructed = fs.readFileSync(
    path.join(output, '20261207152712_20261207153000_billion_validation_restore_event_fk_indexes.sql'),
    'utf8',
  );
  assert.equal(reconstructed, expected.statements.join('\n'));

  assert.throws(
    () => reconstructMigrations(output),
    /Output directory must be empty/,
  );
  console.log('Supabase live migration archive reconstruction tests passed.');
} finally {
  fs.rmSync(output, { recursive: true, force: true });
}
