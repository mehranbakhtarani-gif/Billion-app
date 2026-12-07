import assert from 'node:assert/strict';
import {
  decryptBackupJson,
  encryptBackupJson,
  isEncryptedBackupEnvelope,
} from '../src/lib/backupEncryption';
import {
  isBackupSessionUnlocked,
  lockBackupSession,
  unlockBackupSession,
} from '../src/lib/backupSession';

const run = async () => {
  const passphrase = 'StrongBackupPassphrase#2026';
  const plaintext = JSON.stringify({
    companyName: 'Synthetic Confidential Company',
    invoices: [{ number: 'SYN-001', total: 123456 }],
    parties: [{ name: 'Synthetic Party', nationalId: '00000000000' }],
  });

  unlockBackupSession(passphrase);
  assert.equal(isBackupSessionUnlocked(), true);

  const encrypted = await encryptBackupJson(plaintext);
  assert.equal(isEncryptedBackupEnvelope(encrypted), true);
  assert.equal(JSON.parse(encrypted).iterations, 600_000);
  assert.equal(encrypted.includes('Synthetic Confidential Company'), false);
  assert.equal(await decryptBackupJson(encrypted, passphrase), plaintext);

  await assert.rejects(
    () => decryptBackupJson(encrypted, 'WrongBackupPassphrase#2026'),
    /رمز اشتباه است یا فایل دستکاری شده است/,
  );

  const tampered = JSON.parse(encrypted);
  tampered.ciphertext = `${tampered.ciphertext.slice(0, -4)}AAAA`;
  await assert.rejects(
    () => decryptBackupJson(JSON.stringify(tampered), passphrase),
    /رمز اشتباه است یا فایل دستکاری شده است/,
  );

  lockBackupSession();
  assert.equal(isBackupSessionUnlocked(), false);
  console.log('AES-256-GCM encrypted backup round-trip and tamper tests passed.');
};

void run();
