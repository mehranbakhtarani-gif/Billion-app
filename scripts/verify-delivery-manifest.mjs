#!/usr/bin/env node
/**
 * Standalone Delivery Manifest & SHA-256 Integrity Verifier
 * Repository: https://github.com/mehranbakhtarani-gif/Billion-app
 *
 * Verifies:
 * 1. MANIFEST.json and SHA256SUMS.txt exist and are well-formed.
 * 2. Every file listed in MANIFEST.json exists on disk, matches byte size, and matches SHA-256.
 * 3. Every entry in SHA256SUMS.txt exists on disk and matches SHA-256 (including MANIFEST.json itself).
 * 4. Exact 1:1 parity between MANIFEST.json file list and SHA256SUMS.txt entries (minus MANIFEST.json).
 * 5. No nested .zip archives, temporary files, or .env secret files are included in the manifest.
 *
 * Usage:
 *   node scripts/verify-delivery-manifest.mjs [targetDir]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const targetDir = path.resolve(process.argv[2] || process.cwd());
const manifestPath = path.join(targetDir, 'MANIFEST.json');
const shaPath = path.join(targetDir, 'SHA256SUMS.txt');

const errors = [];

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

function assertSafeRelativePath(rel) {
  if (!rel || typeof rel !== 'string') return false;
  if (path.isAbsolute(rel)) return false;
  const norm = path.posix.normalize(rel);
  if (norm === '..' || norm.startsWith('../') || norm.includes('/../')) return false;
  return true;
}

if (!fs.existsSync(manifestPath)) {
  errors.push(`Missing MANIFEST.json at ${manifestPath}`);
}
if (!fs.existsSync(shaPath)) {
  errors.push(`Missing SHA256SUMS.txt at ${shaPath}`);
}

if (errors.length > 0) {
  console.error('DELIVERY VERIFICATION FAILED:');
  for (const e of errors) console.error('  -', e);
  process.exit(1);
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (err) {
  console.error('DELIVERY VERIFICATION FAILED: Invalid JSON in MANIFEST.json:', err.message);
  process.exit(1);
}

if (manifest.repository !== 'https://github.com/mehranbakhtarani-gif/Billion-app') {
  errors.push(`Unexpected manifest.repository: ${manifest.repository}`);
}
if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
  errors.push('MANIFEST.json contains no files');
}
if (manifest.fileCount !== manifest.files.length) {
  errors.push(`MANIFEST.json fileCount (${manifest.fileCount}) !== files.length (${manifest.files.length})`);
}

const forbiddenPatterns = [
  /\.zip$/i,
  /(^|\/)\.env($|\.(?!example$))/i,
  /(^|\/)(tmp|dev-dist|dist|build|coverage|node_modules|\.git|\.aistudio)\//i,
  /(^|\/)bun\.lock$/i,
  /\.(bak|swp|tmp|log)$/i,
  /(^|\/)\.DS_Store$/,
];

const manifestMap = new Map();
for (const entry of manifest.files) {
  const rel = entry.path;
  if (!assertSafeRelativePath(rel)) {
    errors.push(`Unsafe relative path in MANIFEST.json: ${rel}`);
    continue;
  }
  for (const pat of forbiddenPatterns) {
    if (pat.test(rel)) {
      errors.push(`Forbidden artifact listed in MANIFEST.json: ${rel}`);
    }
  }
  if (manifestMap.has(rel)) {
    errors.push(`Duplicate path in MANIFEST.json: ${rel}`);
    continue;
  }
  const fullPath = path.resolve(targetDir, rel);
  if (!fullPath.startsWith(targetDir + path.sep)) {
    errors.push(`Path escapes target directory: ${rel}`);
    continue;
  }
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    errors.push(`Missing file listed in MANIFEST.json: ${rel}`);
    continue;
  }
  const actual = sha256File(fullPath);
  if (actual.bytes !== entry.bytes) {
    errors.push(`Byte size mismatch for ${rel}: expected ${entry.bytes}, actual ${actual.bytes}`);
  }
  if (actual.sha256 !== entry.sha256) {
    errors.push(`SHA-256 mismatch in MANIFEST.json for ${rel}: expected ${entry.sha256}, actual ${actual.sha256}`);
  }
  manifestMap.set(rel, entry.sha256);
}

const shaLines = fs
  .readFileSync(shaPath, 'utf8')
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter(Boolean);

const shaMap = new Map();
for (const line of shaLines) {
  const match = line.match(/^([0-9a-f]{64})  (.+)$/);
  if (!match) {
    errors.push(`Malformed line in SHA256SUMS.txt: ${line}`);
    continue;
  }
  const [, expectedHash, rel] = match;
  if (!assertSafeRelativePath(rel)) {
    errors.push(`Unsafe relative path in SHA256SUMS.txt: ${rel}`);
    continue;
  }
  if (shaMap.has(rel)) {
    errors.push(`Duplicate path in SHA256SUMS.txt: ${rel}`);
    continue;
  }
  const fullPath = path.resolve(targetDir, rel);
  if (!fullPath.startsWith(targetDir + path.sep)) {
    errors.push(`SHA256SUMS path escapes target directory: ${rel}`);
    continue;
  }
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    errors.push(`Missing file listed in SHA256SUMS.txt: ${rel}`);
    continue;
  }
  const actual = sha256File(fullPath);
  if (actual.sha256 !== expectedHash) {
    errors.push(`SHA-256 mismatch in SHA256SUMS.txt for ${rel}: expected ${expectedHash}, actual ${actual.sha256}`);
  }
  shaMap.set(rel, expectedHash);
}

if (!shaMap.has('MANIFEST.json')) {
  errors.push('SHA256SUMS.txt must include MANIFEST.json');
}
for (const [rel, hash] of manifestMap.entries()) {
  if (!shaMap.has(rel)) {
    errors.push(`File in MANIFEST.json missing from SHA256SUMS.txt: ${rel}`);
  } else if (shaMap.get(rel) !== hash) {
    errors.push(`Hash mismatch between MANIFEST.json and SHA256SUMS.txt for ${rel}`);
  }
}
for (const rel of shaMap.keys()) {
  if (rel !== 'MANIFEST.json' && !manifestMap.has(rel)) {
    errors.push(`Extra file in SHA256SUMS.txt not listed in MANIFEST.json: ${rel}`);
  }
}

if (errors.length > 0) {
  console.error(`DELIVERY VERIFICATION FAILED (${errors.length} error(s)):`);
  for (const e of errors) console.error('  -', e);
  process.exit(1);
}

console.log(
  JSON.stringify(
    {
      ok: true,
      targetDir,
      repository: manifest.repository,
      verifiedManifestFiles: manifestMap.size,
      verifiedSha256Entries: shaMap.size,
      manifestSha256: shaMap.get('MANIFEST.json'),
      runtimeNode: process.version,
    },
    null,
    2
  )
);
