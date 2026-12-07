import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARCHIVE = path.join(ROOT, 'supabase/migration-history/live-history-2026-12-07.json');
const ACTIVE_MIGRATIONS = path.resolve(ROOT, 'supabase/migrations');
const BOOTSTRAP_FILE = path.join(ROOT, 'supabase/migration-history/prehistory-bootstrap.sql');
const BOOTSTRAP_VERSION = '20261123001512';
const BOOTSTRAP_NAME = 'legacy_rls_auto_enable_bootstrap';

function validateArchive(archive) {
  if (archive?.format_version !== 1 || !Array.isArray(archive.entries)) {
    throw new Error('Unsupported or malformed Supabase migration archive.');
  }

  const versions = new Set();
  for (const entry of archive.entries) {
    if (!/^[0-9]{14}$/.test(entry.version) || !/^[A-Za-z0-9_]+$/.test(entry.name)) {
      throw new Error('Invalid migration version or name in archive.');
    }
    if (versions.has(entry.version)) {
      throw new Error(`Duplicate migration version in archive: ${entry.version}`);
    }
    versions.add(entry.version);
    if (!Array.isArray(entry.statements) || entry.statements.length === 0
      || entry.statements.some((statement) => typeof statement !== 'string' || !statement.trim())) {
      throw new Error(`Migration ${entry.version} has no valid SQL statements.`);
    }
  }

  return [...archive.entries].sort((a, b) => a.version.localeCompare(b.version));
}

export function reconstructMigrations(outputDirectory) {
  const output = path.resolve(outputDirectory);
  const relativeToActive = path.relative(ACTIVE_MIGRATIONS, output);
  const relativeFromActive = path.relative(output, ACTIVE_MIGRATIONS);
  if (output === ACTIVE_MIGRATIONS || (!relativeToActive.startsWith('..') && !path.isAbsolute(relativeToActive))) {
    throw new Error('Refusing to overwrite the tracked production migration directory.');
  }
  if (relativeFromActive === '' || (!relativeFromActive.startsWith('..') && !path.isAbsolute(relativeFromActive))) {
    throw new Error('Refusing to write an output directory that contains the tracked production migrations.');
  }

  const archive = JSON.parse(fs.readFileSync(ARCHIVE, 'utf8'));
  const entries = validateArchive(archive);
  fs.mkdirSync(output, { recursive: true });
  if (fs.readdirSync(output).length > 0) {
    throw new Error('Output directory must be empty; refusing to overwrite existing files.');
  }

  if (entries[0].version <= BOOTSTRAP_VERSION) {
    throw new Error('Bootstrap migration must sort before the first live migration.');
  }
  const bootstrapSql = fs.readFileSync(BOOTSTRAP_FILE, 'utf8');
  const bootstrapName = `${BOOTSTRAP_VERSION}_${BOOTSTRAP_NAME}.sql`;
  fs.writeFileSync(path.join(output, bootstrapName), bootstrapSql, { encoding: 'utf8', flag: 'wx' });

  for (const entry of entries) {
    const fileName = `${entry.version}_${entry.name}.sql`;
    const sql = entry.statements.join('\n');
    fs.writeFileSync(path.join(output, fileName), sql, { encoding: 'utf8', flag: 'wx' });
  }

  return {
    outputDirectory: output,
    migrationCount: entries.length + 1,
    liveMigrationCount: entries.length,
    sqlBytes: bootstrapSql.length + entries.reduce((sum, entry) => sum + entry.statements.join('\n').length, 0),
    firstVersion: BOOTSTRAP_VERSION,
    lastVersion: entries.at(-1)?.version ?? null,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(ROOT, 'supabase/replay/supabase/migrations');
  const result = reconstructMigrations(output);
  process.stdout.write(`Reconstructed 1 bootstrap + ${result.liveMigrationCount} exact live migrations (${result.migrationCount} total; ${result.sqlBytes} SQL characters) into ${result.outputDirectory}\n`);
}
