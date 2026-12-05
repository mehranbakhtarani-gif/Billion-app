import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
  .split(String.fromCharCode(0))
  .filter(Boolean);

const excludedDirectories = new Set([
  'tmp', 'dev-dist', 'dist', 'build', 'coverage',
  'node_modules', '.git', '.aistudio',
]);

const shouldExclude = (filePath) => {
  const segments = filePath.split('/');
  const basename = segments.at(-1) ?? '';
  const lower = basename.toLowerCase();
  return (
    lower.endsWith('.zip') ||
    (lower.startsWith('.env.') && lower !== '.env.example') ||
    lower === '.env' ||
    segments.some((segment) => excludedDirectories.has(segment)) ||
    lower === 'bun.lock' ||
    /[.](bak|swp|tmp|log)$/i.test(basename) ||
    basename === '.DS_Store'
  );
};

const included = tracked
  .filter((p) => p !== 'MANIFEST.json' && p !== 'SHA256SUMS.txt' && !shouldExclude(p))
  .sort();

const files = included.map((filePath) => {
  const bytes = fs.readFileSync(filePath);
  return {
    path: filePath,
    bytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
});

const manifest = JSON.parse(fs.readFileSync('MANIFEST.json', 'utf8'));
const changed =
  manifest.fileCount !== files.length ||
  JSON.stringify(manifest.files) !== JSON.stringify(files);
if (changed) manifest.generatedAt = new Date().toISOString();
manifest.files = files;
manifest.fileCount = files.length;

const newline = String.fromCharCode(10);
fs.writeFileSync('MANIFEST.json', JSON.stringify(manifest, null, 2) + newline);

const sumPaths = [...included, 'MANIFEST.json'].sort();
const sums = sumPaths.map((filePath) => {
  const bytes = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(bytes).digest('hex') + '  ' + filePath;
});
fs.writeFileSync('SHA256SUMS.txt', sums.join(newline) + newline);
console.log(`Refreshed delivery manifest for ${files.length} tracked files.`);
