import assert from 'node:assert/strict';
import fs from 'node:fs';

const pages = fs.readFileSync('.github/workflows/pages.yml', 'utf8');
const previewHealth = fs.readFileSync('.github/workflows/worker-preview-health.yml', 'utf8');
const validationSmoke = fs.readFileSync('.github/workflows/worker-validation-smoke.yml', 'utf8');

assert.match(
  pages,
  /deploy:\s+if:\s+\$\{\{\s*vars\.BILLION_PIN_ROLLOUT_APPROVED\s*==\s*'true'\s*\}\}/,
  'GitHub Pages production deployment must remain owner-gated'
);
assert.match(pages, /needs:\s*build/, 'Pages deployment must depend on a successful build');

assert.match(previewHealth, /workflow_dispatch/, 'Preview health probe must remain manually invocable');
assert.match(previewHealth, /workers\.dev\/api\/health/, 'Preview probe must target the version-specific health endpoint');
assert.match(previewHealth, /curl --fail --silent --show-error --max-time 20 "\$url"/, 'Preview health probe must use a bounded GET request');
assert.doesNotMatch(previewHealth, /\bcurl\b[^\n]*\s-X\s*(POST|PUT|PATCH|DELETE)/i, 'Preview health probe must not issue mutations');
assert.doesNotMatch(previewHealth, /Authorization:|Cookie:|SUPABASE_SERVICE_ROLE_KEY/, 'Preview health probe must not transmit credentials');

assert.match(validationSmoke, /workflow_dispatch/, 'Isolated validation smoke must remain manually gated');
assert.match(validationSmoke, /VALIDATION_WORKER_URL/, 'Validation smoke must use the dedicated validation Worker');
assert.doesNotMatch(validationSmoke, /holoo-apex-api\.mehranbakhtarani\.workers\.dev/, 'Validation smoke must never target the Production Worker');

console.log('✓ Release safety gates: owner-approved Pages deployment, read-only Preview health, isolated manual validation');
