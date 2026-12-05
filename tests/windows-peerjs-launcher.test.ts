import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const launcher = fs.readFileSync(path.join(root, 'deploy/mesh-signaling/start-windows.ps1'), 'utf8');
const readme = fs.readFileSync(path.join(root, 'deploy/mesh-signaling/README.md'), 'utf8');

assert.ok(launcher.includes('[System.Security.Cryptography.RandomNumberGenerator]::Create()'));
assert.ok(launcher.includes('$Rng.GetBytes($Bytes)'));
assert.ok(launcher.includes('[System.BitConverter]::ToString($Bytes)'));
assert.ok(!launcher.includes('RandomNumberGenerator]::Fill('), 'Avoid .NET Core-only RNG API on Windows PowerShell 5.1');
assert.ok(!launcher.includes('[Convert]::ToHexString'), 'Avoid .NET 5-only hex conversion API on Windows PowerShell 5.1');
assert.ok(launcher.includes('npm config get prefix'));
assert.ok(launcher.includes('Get-Command peerjs'));
assert.ok(launcher.includes('--sslkey $KeyFile --sslcert $CertFile'));
assert.ok(launcher.includes('--path /peerjs'));
assert.ok(readme.includes('Windows PowerShell 5.1'));

console.log('PASS  Windows PeerJS launcher compatibility and TLS contract');
