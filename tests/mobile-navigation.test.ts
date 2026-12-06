import assert from 'node:assert/strict';
import { getMobileTabDestination, getMobileTabValue } from '../src/lib/mobileNavigation';

const cases = [
  { module: 'dashboard', tab: 'dashboard' },
  { module: 'invoices', tab: 'invoices' },
  { module: 'vouchers', tab: 'invoices' },
  { module: 'inventory', tab: 'inventory' },
  { module: 'treasury', tab: 'treasury' },
  { module: 'accounts', tab: null },
  { module: 'settings', tab: null },
] as const;

for (const { module, tab } of cases) {
  assert.equal(getMobileTabValue(module), tab, `mobile tab mapping for ${module}`);
}

assert.deepEqual(getMobileTabDestination('dashboard'), {
  module: 'dashboard',
  subKey: 'dashboard',
});
assert.deepEqual(getMobileTabDestination('invoices'), {
  module: 'invoices',
  intent: 'new-sale',
  subKey: 'inv-sale',
});
assert.deepEqual(getMobileTabDestination('inventory'), {
  module: 'inventory',
  subKey: 'inv-products',
});
assert.deepEqual(getMobileTabDestination('treasury'), {
  module: 'treasury',
  intent: 'cheques',
  subKey: 'tr-cheques',
});

console.log('All mobile Liquid Glass navigation contract tests passed.');
