# Local Backup Encryption Design — 2026-12-07

## Status

Design review completed; implementation is intentionally not enabled yet. This document records the current storage contracts and the required safe migration path. No production or application runtime behavior is changed by this document.

## Scope and security boundary

This workstream covers only local backup artifacts:
- rolling local snapshots in `holoo_apex_local_backups_v1` IndexedDB;
- the synchronous latest-snapshot slot currently stored under `holoo_apex_last_close_snapshot_v1` in localStorage;
- pre-update safety snapshots in the operational database's `preUpdateBackups` object store.

It does **not** encrypt the primary operational stores (accounts, vouchers, invoices, inventory, outbox, etc.) in `holoo_apex_operational_db_v1`. Those stores currently contain application data in the browser's same-origin storage and require a separate, much broader architecture decision. Do not describe this backup work as full local-database encryption.

The existing passphrase-based portable backup format in `src/lib/backupEncryption.ts` remains the cross-device / offline-file protection mechanism. Its passphrase is held in module memory by `src/lib/backupSession.ts`; it is not suitable as an unattended auto-backup key because auto backups and close events cannot prompt the user.

## Verified current behavior and constraints

1. `src/lib/localBackup.ts` stores `payloadJson` in plaintext in IndexedDB and in localStorage.
2. `AccountingContext.tsx` currently writes a synchronous localStorage snapshot on state changes after a 1.2-second timer, then schedules an IndexedDB rolling backup after 4.2 seconds.
3. `beforeunload`, `pagehide`, and `visibilitychange` handlers synchronously write a plaintext close snapshot and start a best-effort asynchronous IndexedDB write. An asynchronous Web Crypto operation cannot be relied on to finish after a page is being unloaded.
4. Startup hydration reads the synchronous localStorage slot synchronously today. Changing its representation requires an asynchronous hydration path and careful ordering against normal workspace hydration.
5. The pre-update safety snapshots are a separate record type in `operationalDb.ts`; their `snapshotJson` is plaintext and their current integrity field is an unkeyed SHA-256 digest.
6. Existing restore and migration flows compare plaintext JSON byte-for-byte after saving and read it back before allowing an import. These guards must remain effective after encryption; they should compare authenticated decrypted plaintext, not ciphertext.
7. Existing local snapshots predate any encryption scheme. They must remain recoverable during and after migration.
8. The primary operational IndexedDB stores remain plaintext. Encrypting backup records does not remove that separate at-rest exposure.

## Proposed format

Use AES-256-GCM with a random 96-bit IV for each encryption and authenticated additional data (AAD) binding at least:
- format identifier and format version;
- record ID;
- record category (rolling snapshot or safety snapshot);
- schema version and creation timestamp.

Store a versioned envelope containing algorithm, key identifier, IV, ciphertext, and non-sensitive metadata. Do not store plaintext payloads, passphrases, raw key bytes, or plaintext hashes alongside a newly encrypted record. The current SHA-256 value may remain as a post-decryption corruption check during compatibility migration, but it is not an authenticity mechanism.

A per-install device key may be generated with Web Crypto as a non-extractable AES-GCM CryptoKey and stored as a structured-cloned CryptoKey in a dedicated IndexedDB key store. This is a local at-rest obfuscation/encryption boundary, not a defense against active same-origin script execution, XSS, malicious extensions, or an already compromised browser profile: code running in the origin can request decryption while the app is available. The UI and security documentation must state this limitation.

Portable backups continue to use the user's passphrase-based encrypted export format. Device-local keys are not exportable and do not provide cross-device recovery. If the device key is lost, device-local encrypted snapshots may become unrecoverable; this must be explicit in operational diagnostics and migration behavior.

## Close-event design

Never perform AES/PBKDF2/Web Crypto encryption in `beforeunload` or `pagehide`.

Instead:
1. Prepare a complete encrypted fallback cache asynchronously during normal app operation, after a stable workspace state is available. Keep a monotonically increasing generation/revision so an older encryption task cannot overwrite a newer completed cache.
2. Persist the encrypted cache to the local snapshot store and, if a synchronous close fallback is still required, to the localStorage close slot as ciphertext-only envelope plus non-sensitive metadata.
3. At close, synchronously write or retain only the last fully encrypted cache. Do not serialize the live workspace or write plaintext at close.
4. The fallback's timestamp and generation must make staleness visible. If a change occurs after the last completed encryption, report the exact last successfully encrypted snapshot time; do not claim the close snapshot includes the very last keystroke.
5. The ordinary asynchronous IndexedDB rolling save remains the primary snapshot persistence path. It must complete and be read-back verified before the UI reports a successful durable snapshot.

If the encrypted cache is missing, stale beyond the declared threshold, or cannot be verified, do not silently fall back to writing plaintext. Surface a recoverable warning and rely on the already committed operational data / previous verified snapshots.

## Legacy migration

Migration must be non-destructive and restartable:
1. Detect legacy plaintext records by their current schema/format.
2. Validate the existing checksum and structural invariants before encrypting.
3. Encrypt into a new versioned record (or new envelope field) without overwriting the only legacy copy.
4. Read the encrypted record back, decrypt it, and compare the exact plaintext bytes plus existing structural validation.
5. Only after successful read-back may the legacy plaintext copy be removed.
6. If any stage fails (quota, unavailable Web Crypto, missing key, abort, tab race, browser shutdown), keep the legacy copy and expose that it remains unencrypted. Never delete or overwrite the last known-good copy.
7. Migration must be serialized across tabs and safe to retry after an interrupted transaction.
8. Existing encrypted portable files and all older supported backup schemas remain readable.

The localStorage close slot requires special care: write the ciphertext envelope to a new key, verify it, and only then remove the legacy plaintext key. Startup must support both keys during the transition. A partially completed migration must never produce an empty fallback while a legacy copy still exists.

## Safety snapshots

Apply the same envelope and read-back rules to `preUpdateBackups`, but preserve its current restore contract:
- list metadata without exposing plaintext payloads;
- decrypt only the selected snapshot at restore time;
- verify the decrypted bytes against the recorded digest and validate required collections before importing;
- create and verify the current-state guard snapshot before replacing any workspace state;
- preserve the selected source record during retention pruning;
- keep legacy safety records readable until a verified encrypted replacement exists.

## Required tests before implementation can be enabled

- AES-GCM round-trip, wrong-key failure, IV uniqueness, AAD record-ID/category mismatch, ciphertext tamper rejection, malformed envelope rejection, and no plaintext in serialized storage.
- Key generation is non-extractable; key-store failure and unavailable Web Crypto fail closed for new encrypted writes without deleting legacy records.
- Two tabs racing to generate/read the device key converge on one valid key or fail safely; no split-key writes.
- Stale encryption jobs cannot overwrite newer generation/revision caches.
- Close/pagehide path performs no asynchronous crypto and writes no plaintext.
- Legacy rolling and safety backups remain restorable; interrupted migration resumes safely; source is retained until encrypted read-back succeeds.
- Read-back verifies exact decrypted bytes and structural integrity before any restore or migration commit.
- Quota errors, IDB blocked/abort/error, localStorage denial, key loss, and browser shutdown preserve the last known-good copy.
- Chromium, Firefox, WebKit, mobile and tablet browser smoke tests; physical-device acceptance remains separate.
- Regression tests confirm portable passphrase backups still decrypt and existing 600,000-iteration export policy is unchanged.

## Release gates

- Keep production rollout disabled by the existing owner-approval deployment gate until legacy migration, restore, and cross-browser tests pass; the code may be present on main, but no Production deployment is authorized by this design.
- Do not use the Production Cloudflare Worker Preview for any auth, setup, sync, restore, or mutation validation.
- Do not deploy to Production, change traffic splits, or modify Production secrets/bindings as part of this workstream.
- Do not remove the plaintext warning until all eligible local backup and safety records are either encrypted and verified or clearly retained as legacy plaintext with a visible warning.
- Do not claim full local data-at-rest encryption while the primary operational stores remain plaintext.
