import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reconstructMigrations } from '../scripts/reconstruct-supabase-migrations.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const archive = JSON.parse(fs.readFileSync(
  path.join(root, 'supabase/migration-history/live-history-2026-12-07.json'),
  'utf8',
));
assert.equal(archive.format_version, 1);
assert.equal(archive.entry_count, 63);
assert.equal(archive.entries.length, 63);
assert.equal(new Set(archive.entries.map((entry) => entry.version)).size, 63);

const replayBaseline = fs.readFileSync(
  path.join(root, 'supabase/replay/bootstrap/00000000000000_live_rls_auto_enable_baseline.sql'),
  'utf8',
);
assert.match(replayBaseline, /create or replace function public\\.rls_auto_enable\\(\\)/i);
assert.match(replayBaseline, /returns event_trigger/i);
assert.match(replayBaseline, /security definer/i);
assert.match(replayBaseline, /set search_path to 'pg_catalog'/i);
assert.match(replayBaseline, /create event trigger ensure_rls/i);
assert.match(replayBaseline, /on ddl_command_end/i);
assert.match(replayBaseline, /when tag in \\('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO'\\)/i);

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
