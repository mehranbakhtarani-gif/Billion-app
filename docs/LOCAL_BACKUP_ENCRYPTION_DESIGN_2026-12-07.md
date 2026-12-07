# Local Backup Encryption Design — 2026-12-07

## Status

Design review and current implementation are integrated on main. New rolling local snapshots, the encrypted close-slot cache, and new pre-update safety snapshots use AES-256-GCM envelopes with a shared non-extractable device key. Legacy plaintext records remain readable and are migrated only after verified persistence/read-back or successful restore. CI run `47912091032` passed on source/test commit `c65ae121dd9599750835cbe202c8ddfdf6388eb5`, including the full test suite, TypeScript, ESLint, production build and delivery-manifest/SHA-256 verification. The Pages build and artifact upload also passed; Production deployment remains blocked by the existing owner-approval gate. These checks do not prove physical-device recovery or encrypt primary operational IndexedDB/outbox data.

## Scope and security boundary

This workstream covers only local backup artifacts:
- rolling local snapshots in `holoo_apex_local_backups_v1` IndexedDB;
- the synchronous latest-snapshot slot currently stored under `holoo_apex_last_close_snapshot_v1` in localStorage;
- pre-update safety snapshots in the operational database's `preUpdateBackups` object store.

It does **not** encrypt the primary operational stores (accounts, vouchers, invoices, inventory, outbox, etc.) in `holoo_apex_operational_db_v1`. Those stores currently contain application data in the browser's same-origin storage and require a separate, much broader architecture decision. Do not describe this backup work as full local-database encryption.

The existing passphrase-based portable backup format in `src/lib/backupEncryption.ts` remains the cross-device / offline-file protection mechanism. Its passphrase is held in module memory by `src/lib/backupSession.ts`; it is not suitable as an unattended auto-backup key because auto backups and close events cannot prompt the user.

## Initial behavior observed during design review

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

## Implementation status on main

- New rolling local snapshots are written as AES-256-GCM envelopes in both IndexedDB and the localStorage close-slot cache. Sensitive fields (payload, checksum, company name, device label, and counts) are inside the authenticated ciphertext; only record identity, timestamps, schema version, and backup reason remain as plaintext metadata.
- New pre-update safety snapshots use the same device key and authenticated envelope. Their SHA-256 integrity value is also encrypted inside the payload.
- Key creation scans the close-slot cache and both IndexedDB stores before generating a key. If any encrypted record exists while the key is unavailable, automatic key replacement is blocked. The rolling store is initialized safely even when the key-inventory scan opens it first.
- Asynchronous encryption jobs use a generation counter so older completions cannot overwrite a newer close cache. The page-close handler never attempts synchronous Web Crypto; it makes a best-effort asynchronous save while retaining the last completed ciphertext cache.
- A legacy localStorage close-slot record is promoted to IndexedDB only after encrypted read-back verification. Legacy rolling and safety records in IndexedDB are migrated after successful restore, with exact plaintext and integrity-value comparison. Failed migration leaves the legacy source intact and visible as plaintext.
- This is still only backup-artifact encryption. Primary operational IndexedDB tables remain plaintext. The device key is non-extractable but same-origin code can request decryption while the app is active; this is not an XSS defense or cross-device recovery.
- Latest integrated code is on main at SHA c32e33faed24cc2cb03d2db20b843ca5f3c4cd2b. CI run 1155 (on the preceding integrated code commit) remains queued; subsequent source changes have not yet received a completed CI run. Browser QA attempts 57 and 58 ended with runner-level startup_failure; they do not represent test failures or passes. Production Pages deployment has not occurred.

- Validation update: CI run 1156 on commit c523fe4fe6438603010ff6888d42c0bc90b78ca4, Browser QA run 58 on 5d2f00f14fd8ea3c8588e01174b61b5b720b424c, and Pages run 649 on c523fe4fe6438603010ff6888d42c0bc90b78ca4 ended with runner-level `startup_failure` before jobs could execute. CI run 1155 on 3807b369e81891e78c15acfdd3ff2d525cffd757 remains queued. No current-code test pass is claimed.

- Follow-up hardening: safety-backup metadata is now serialized inside the AES-GCM plaintext payload instead of being written as a plaintext IndexedDB field. Legacy records retain compatibility through their existing metadata field until rewritten.
- Cross-tab close-cache ordering: localStorage close-slot writes now compare the incoming ISO timestamp and record ID with the current slot and perform the comparison plus write synchronously. This supplements the per-tab async generation counter and prevents a slower, older tab from replacing a newer cache entry.
- Current code HEAD after these changes: 42ebbddcb6a73322d722435bbe1b6bb5024a7be7. These latest code changes do not yet have a completed CI or browser QA result. GitHub Actions attempts in the preceding validation window repeatedly ended in runner-level startup_failure or remained queued; no successful result is claimed for this HEAD.

- Safety-backup persistence now has a mandatory read-back verification after the IndexedDB transaction. `savePreUpdateSafetyBackup` returns true only when the inventory/decryption path returns an encrypted record whose snapshot JSON and SHA-256 exactly match the requested record.
- Latest source/test HEAD before this documentation update: d449c55d99cf87ef8b17619a6483ecb4fe7aa60b. CI/browser validation remains outstanding.


## Follow-up validation and documentation status

- Functional test coverage now also checks authenticated context binding for record type, schema version, timestamp and record ID, and verifies that the UTF-8 byte-size guard rejects oversized payloads.
- The privacy data map was corrected to distinguish encrypted new backup artifacts from legacy plaintext snapshots awaiting verified migration and primary operational IndexedDB data that remains plaintext.
- Latest main HEAD: 97b18d641a56d24db70c21fb12ac2827a300ddf4. Current HEAD has no visible completed CI/browser QA run. Latest visible CI run 1157 and Pages run 650 ended in runner-level startup_failure; CI run 1155 remains queued on an earlier commit. Do not treat these as test passes or code failures.


## Compatibility caveat — legacy safety metadata

New safety-backup records store the metadata object inside the AES-GCM ciphertext and omit the plaintext `metadata` property. However, encrypted safety rows written by an earlier intermediate build may still contain a plaintext `metadata` property. For backward compatibility, the current reader preserves that property when the decrypted payload does not contain metadata. There is no background migration. The explicit safety-restore flow migrates both `legacy_plaintext` rows and intermediate `encrypted` rows with a plaintext `metadata` property through a dual-record process. It writes a distinct encrypted candidate, verifies exact decrypted snapshot, digest and metadata, then deletes the source. On verification or deletion failure, the source is retained. A successful migration changes the record ID. Do not infer metadata confidentiality for every historical encrypted row from the current write path.
