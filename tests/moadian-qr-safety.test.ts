import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.join(process.cwd(), 'src/components/MoadianQrCode.tsx'), 'utf8');
assert.ok(source.includes('QR رسمی سامانه مودیان تولید نشده است'), 'The invoice must disclose that no official Moadian QR is generated.');
assert.ok(source.includes('Fail-closed placeholder'), 'The component must document its fail-closed behavior.');
assert.ok(!source.includes('<svg'), 'A fabricated SVG matrix must never be presented as a Moadian QR.');
assert.ok(!source.includes('drawFinder') && !source.includes('bitIdx'), 'Pseudo QR matrix generation must remain removed.');
console.log('Moadian QR fail-closed safety contract passed.');
