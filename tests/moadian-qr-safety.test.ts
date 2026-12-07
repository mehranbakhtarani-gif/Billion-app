import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateMoadianTaxId22 } from '../src/lib/apexExtensions';

const qrSource = fs.readFileSync(path.join(process.cwd(), 'src/components/MoadianQrCode.tsx'), 'utf8');
const invoiceSource = fs.readFileSync(path.join(process.cwd(), 'src/components/InvoicesView.tsx'), 'utf8');
assert.ok(qrSource.includes('QR رسمی سامانه مودیان تولید نشده است'), 'The invoice must disclose that no official Moadian QR is generated.');
assert.ok(qrSource.includes('Fail-closed placeholder'), 'The component must document its fail-closed behavior.');
assert.ok(!qrSource.includes('<svg'), 'A fabricated SVG matrix must never be presented as a Moadian QR.');
assert.ok(!qrSource.includes('drawFinder') && !qrSource.includes('bitIdx'), 'Pseudo QR matrix generation must remain removed.');
assert.equal(generateMoadianTaxId22('INV-1', '1405/01/01', '123456789012'), '', 'An official Moadian tax ID must never be synthesized locally.');
assert.ok(!invoiceSource.includes('generateMoadianTaxId22('), 'Invoice creation, cancellation and printing must not synthesize tax IDs.');
assert.ok(invoiceSource.includes("const taxId22 = '';"), 'New invoices must remain without an official tax ID until the platform issues one.');
assert.ok(invoiceSource.includes('هنوز از سامانه مودیان دریافت نشده'), 'Printed invoices must disclose a missing official tax ID.');
console.log('Moadian tax ID and QR fail-closed safety contracts passed.');
