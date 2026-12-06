import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/202612060001_permanent_voucher_immutability.sql',
  'utf8'
);

assert.match(migration, /holoo_guard_permanent_voucher_mutation/);
assert.match(migration, /PERMANENT_VOUCHER_IMMUTABLE_USE_REVERSAL/);
assert.match(migration, /PERMANENT_VOUCHER_FINANCIAL_CONTENT_IMMUTABLE/);
assert.match(migration, /holoo_guard_posted_invoice_mutation/);
assert.match(migration, /POSTED_INVOICE_COMMERCIAL_CONTENT_IMMUTABLE/);
assert.match(migration, /holoo_validate_posted_invoice_links/);
assert.match(migration, /INVOICE_SETTLEMENT_VOUCHER_DOES_NOT_MATCH_PAYMENT_DELTA/);
assert.match(migration, /CANCELLED_INVOICE_REQUIRES_PERMANENT_REVERSAL_VOUCHER/);
assert.match(migration, /9007199254740991/);
assert.match(migration, /vseal3_/);
assert.match(migration, /iseal1_/);
assert.match(migration, /holoo\.allow_permanent_voucher_reset/);
assert.match(migration, /deferrable initially deferred/i);
assert.doesNotMatch(migration, /as \$\s*declare/i, 'PL/pgSQL function bodies must use paired dollar delimiters');
assert.doesNotMatch(migration, /when \(old\.collection_name/i, 'INSERT triggers must not reference OLD in WHEN clauses');

process.stdout.write('✓ Phase 1 SQL contract: permanent vouchers and posted invoices are protected.\n');
