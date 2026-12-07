#!/usr/bin/env node
import { randomBytes, scryptSync } from 'node:crypto';

if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
  process.stderr.write('Run in an interactive terminal. Do not pass the PIN in argv or environment variables.\n');
  process.exit(1);
}

function readHidden(prompt) {
  return new Promise((resolve, reject) => {
    let value = '';
    process.stdout.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    const cleanup = () => {
      process.stdin.off('data', onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\u0003') { cleanup(); reject(new Error('Cancelled')); return; }
        if (ch === '\r' || ch === '\n') { cleanup(); process.stdout.write('\n'); resolve(value); return; }
        if (ch === '\u007f' || ch === '\b') { value = value.slice(0, -1); continue; }
        if (/^[0-9]$/.test(ch) && value.length < 6) value += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}

try {
  const pin = await readHidden('Enter shared six-digit PIN (hidden): ');
  const confirmation = await readHidden('Confirm shared six-digit PIN (hidden): ');
  if (!/^\d{6}$/.test(pin) || pin !== confirmation) {
    throw new Error('PIN must be six digits and both entries must match.');
  }
  const salt = randomBytes(16).toString('hex');
  const pepper = randomBytes(32).toString('hex');
  const hash = scryptSync(pin + ':' + pepper, salt, 32, {
    N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024,
  }).toString('hex');
  process.stdout.write('\nStore both values as server-side secrets only; never commit them.\n');
  process.stdout.write('SHARED_DEVICE_LOGIN_PIN_VERIFIER=scrypt$16384$8$1$' + salt + '$' + hash + '\n');
  process.stdout.write('SHARED_DEVICE_LOGIN_PIN_PEPPER=' + pepper + '\n');
} catch (error) {
  process.stderr.write(String(error?.message || 'PIN verifier generation failed') + '\n');
  process.exitCode = 1;
}
