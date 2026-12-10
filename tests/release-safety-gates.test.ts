import assert from 'node:assert/strict';
import fs from 'node:fs';

const pages = fs.readFileSync('.github/workflows/pages.yml', 'utf8');
const previewHealth = fs.readFileSync('.github/workflows/worker-preview-health.yml', 'utf8');
const validationSmoke = fs.readFileSync('.github/workflows/worker-validation-smoke.yml', 'utf8');

assert.doesNotMatch(
  pages,
  /deploy:\s+if:/,
  'GitHub Pages deployment follows the owner-directed automatic rollout policy'
);
assert.doesNotMatch(pages, /BILLION_PIN_ROLLOUT_APPROVED/, 'Removed Pages rollout variable must not remain in the workflow');
assert.match(pages, /needs:\s*build/, 'Pages deployment must depend on a successful build');

assert.match(previewHealth, /workflow_dispatch/, 'Preview health probe must remain manually invocable');
assert.match(previewHealth, /workers\.dev\/api\/health/, 'Preview probe must target the version-specific health endpoint');
assert.match(previewHealth, /curl --fail --silent --show-error --max-time 20 "\$url"/, 'Preview health probe must use a bounded GET request');
assert.doesNotMatch(previewHealth, /\bcurl\b[^\n]*\s-X\s*(POST|PUT|PATCH|DELETE)/i, 'Preview health probe must not issue mutations');
assert.doesNotMatch(previewHealth, /Authorization:|Cookie:|SUPABASE_SERVICE_ROLE_KEY/, 'Preview health probe must not transmit credentials');

assert.match(validationSmoke, /workflow_dispatch/, 'Isolated validation smoke must remain manually gated');
assert.match(validationSmoke, /VALIDATION_WORKER_URL/, 'Validation smoke must use the dedicated validation Worker');
assert.doesNotMatch(validationSmoke, /holoo-apex-api\.mehranbakhtarani\.workers\.dev/, 'Validation smoke must never target the Production Worker');

console.log('✓ Release safety gates: owner-directed automatic Pages deployment, read-only Preview health, isolated manual validation');


const operationsPlan = fs.readFileSync('docs/PRODUCTION_OPERATIONS_ACCEPTANCE_PLAN_2026-12-07.md', 'utf8');
const pinRunbook = fs.readFileSync('docs/SHARED_SIX_DIGIT_PIN_PHASE2_ACCEPTANCE_RUNBOOK_2026-12-07.md', 'utf8');
const performancePlan = fs.readFileSync('docs/PERFORMANCE_RELIABILITY_ACCEPTANCE_PLAN_2026-12-07.md', 'utf8');

assert.match(operationsPlan, /Status: NOT ACCEPTED FOR PRODUCTION/i, 'Operations plan must not imply Production acceptance');
assert.match(operationsPlan, /dedicated staging database/i, 'Restore drill must require isolated staging');
assert.match(operationsPlan, /Do not use the Production Worker Preview/i, 'Operations plan must prohibit unsafe Preview mutation tests');
assert.match(operationsPlan, /Production RPO\/RTO remain unset/i, 'Operations plan must not invent Production recovery objectives');
assert.match(operationsPlan, /Final acceptance record[\s\S]*?\| OPEN \| OPEN \|/, 'Final acceptance gates must remain explicitly open until evidence exists');

assert.match(pinRunbook, /Do not run these checks against Production/i, 'PIN acceptance must remain staging-only');
assert.match(pinRunbook, /Production secret stores unchanged/i, 'PIN acceptance must not modify Production secrets');
assert.match(pinRunbook, /shared PIN must not create or enroll a device/i, 'Shared PIN must never enroll a device');
assert.ok(pinRunbook.includes('The Pages workflow approval gate was removed') && pinRunbook.includes('PIN phase-2 acceptance remains incomplete'), 'PIN phase-2 operational acceptance remains separate from static Pages deployment');

assert.match(performancePlan, /dedicated staging Supabase project/i, 'Load acceptance must require isolated staging');
assert.match(performancePlan, /Never use Production for load, stress, fault-injection, restore/i, 'Load plan must prohibit Production stress and restore tests');
assert.match(performancePlan, /do not measure database latency/i, 'Synthetic CPU stress tests must not be misrepresented as infrastructure benchmarks');

console.log('✓ Release safety gates: automatic Pages deployment, read-only Preview, isolated validation, staging-only acceptance, and explicit open release gates');
