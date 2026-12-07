import assert from 'node:assert/strict';
import {
  decryptLocalBackupPayload,
  encryptLocalBackupPayload,
  isEncryptedLocalBackupEnvelope,
} from '../src/lib/localBackupCrypto';

const run = async () => {
  assert.ok(globalThis.crypto?.subtle, 'Web Crypto must be available in the CI runtime');
  const key = await globalThis.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  assert.equal(key.extractable, false);

  const deviceKey = { keyId: 'synthetic-device-key-id-2026', key };
  const context = {
    recordId: 'synthetic-backup-001',
    recordType: 'rolling_snapshot' as const,
    schemaVersion: 2,
    createdAt: '2026-12-07T12:00:00.000Z',
  };
  const plaintext = JSON.stringify({
    companyName: 'Synthetic Confidential Company',
    vouchers: [{ id: 'SYN-001', debit: 100, credit: 100 }],
  });

  const first = await encryptLocalBackupPayload(plaintext, context, deviceKey);
  const second = await encryptLocalBackupPayload(plaintext, context, deviceKey);
  assert.equal(isEncryptedLocalBackupEnvelope(first), true);
  assert.notEqual(JSON.parse(first).iv, JSON.parse(second).iv, 'each encryption must use a fresh IV');
  assert.equal(first.includes('Synthetic Confidential Company'), false);
  assert.equal(first.includes('SYN-001'), false);
  assert.equal(await decryptLocalBackupPayload(first, context, deviceKey), plaintext);

  await assert.rejects(
    () => decryptLocalBackupPayload(first, { ...context, recordId: 'different-record' }, deviceKey),
    /رمزگشایی پشتیبان محلی ناموفق بود/,
  );
  await assert.rejects(
    () => decryptLocalBackupPayload(first, { ...context, recordType: 'safety_snapshot' }, deviceKey),
    /رمزگشایی پشتیبان محلی ناموفق بود/,
  );
  await assert.rejects(
    () => decryptLocalBackupPayload(first, { ...context, schemaVersion: context.schemaVersion + 1 }, deviceKey),
    /رمزگشایی پشتیبان محلی ناموفق بود/,
  );
  await assert.rejects(
    () => decryptLocalBackupPayload(first, { ...context, createdAt: '2026-12-07T12:00:01.000Z' }, deviceKey),
    /رمزگشایی پشتیبان محلی ناموفق بود/,
  );
  await assert.rejects(
    () => encryptLocalBackupPayload('é'.repeat(9_000_001), context, deviceKey),
    /محتوای پشتیبان محلی خالی یا بیش از حد بزرگ است/,
  );
  await assert.rejects(
    () => decryptLocalBackupPayload(first, context, { keyId: 'different-key-id-2026', key }),
    /رمزگشایی پشتیبان محلی ناموفق بود/,
  );

  const tampered = JSON.parse(first);
  tampered.ciphertext = `${tampered.ciphertext.slice(0, -4)}AAAA`;
  await assert.rejects(
    () => decryptLocalBackupPayload(JSON.stringify(tampered), context, deviceKey),
    /رمزگشایی پشتیبان محلی ناموفق بود/,
  );
  assert.equal(isEncryptedLocalBackupEnvelope('{"format":"wrong","version":1}'), false);
  console.log('Local backup AES-256-GCM envelope, AAD binding, IV uniqueness and tamper tests passed.');
};

void run();
