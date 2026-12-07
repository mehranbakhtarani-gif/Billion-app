# Privacy and data-flow map — 2026-12-07

**Document status:** internal engineering inventory. This is not a published privacy notice, legal opinion, or statement of GDPR compliance.

## Data categories identified

- Accounting and commercial records: chart of accounts, journal entries, vouchers, invoices, invoice lines, customers/suppliers, products, inventory, cheques, fixed assets, and cloud snapshots.
- Workforce data: employee names, personnel codes, national identifiers, salary, allowances, insurance base, tax amounts, and child-count/eligibility flags.
- Company identity: company name, national ID, economic code, fiscal year, contact and address fields.
- Device and access data: device identifiers/labels, trusted-device state, enrollment grants, session metadata, password hashes, role assignments, and audit events.
- Operational data: sync outbox entries, conflict metadata, backup metadata, request/error information, and application version.

## Storage and processors observed

| Location | Data / purpose | Current control or limitation |
|---|---|---|
| Browser localStorage | Local preferences, session/device metadata, parts of local audit and application state | Browser-profile storage; not encrypted by the application as a whole. |
| Browser IndexedDB | Local accounting state, outbox, local snapshots and recovery data | New rolling local snapshots and pre-update safety snapshots use AES-256-GCM envelopes with a non-extractable device-local key. Legacy snapshots remain plaintext until a verified migration path runs after restore. Primary operational accounting tables, outbox and other application state are not independently encrypted at the application layer. |
| Manual backup file | Full accounting/workspace backup | New exports use PBKDF2-HMAC-SHA-256 (600,000 iterations) and AES-256-GCM. Passphrase remains in memory for the current session only. |
| Legacy backup file | Older JSON backups | Still importable only after an explicit plaintext-data warning. Treat as sensitive unencrypted data. |
| Supabase | Workspace/accounting data, auth-related records, audit data and snapshots | Project region configured as `eu-west-1`. RLS is enabled on 42/42 previously audited public tables; the private synthetic validation schema is FORCE RLS and has no API-role grants. This does not replace a full access-control audit. |
| Cloudflare Worker | API, device/session workflows, synchronization and backup endpoints | HTTPS endpoint; Worker uses server-side secrets. Cloudflare may process IP, request and security metadata; actual log retention and access need contractual review. |

## Security controls added in this review

- New manual backup downloads are encrypted with authenticated AES-256-GCM.
- PBKDF2-HMAC-SHA-256 uses 600,000 iterations and a random 16-byte salt; AES-GCM uses a random 12-byte IV and a 128-bit authentication tag.
- Backup passphrases must be at least 12 characters and are not written to localStorage or the database.
- The system-reset flow now stops if the encrypted backup download did not complete.
- Legacy plaintext backup import requires explicit confirmation.
- No analytics/telemetry SDK dependency was found in the current package manifest. This is not proof that infrastructure logs or application-level operational events do not exist.

## Known privacy gaps

1. New rolling and pre-update safety backup artifacts are encrypted at the application layer, but legacy plaintext snapshots may remain until migrated. Primary operational IndexedDB tables, localStorage preferences/session metadata and other application state are not independently encrypted. The non-extractable device key protects backup artifacts at rest only against offline inspection of the data stores; it does not protect against active same-origin script execution, XSS, or a compromised browser profile. Secure the OS account and browser profile; do not treat the browser profile as an encrypted vault.
2. There is no published privacy policy, terms of service, data-processing agreement, subprocessor register, retention schedule, or documented deletion/subject-access workflow in the repository.
3. No public controller identity, legal address, privacy contact, DPO/contact route, or breach-notification channel is configured in the product documentation.
4. Supabase and Cloudflare log retention, support access, subprocessors, transfer mechanism, and deletion behavior have not been contractually verified.
5. The product does not yet expose a documented end-user data export/deletion request workflow separate from technical backup/reset features.
6. No cookie/consent assessment or privacy impact assessment has been approved.
7. A manual backup passphrase is unrecoverable by design. Losing it means losing access to that encrypted export.

## Release requirements

Before serving customers, the product owner must provide the real legal controller identity and jurisdiction, intended user/customer locations, purposes and legal bases, categories of data, recipients/processors, international transfer mechanism, retention/deletion periods, data-subject rights process, security/breach contact, and support contact. Have qualified privacy counsel review the final notice and processor agreements. If the service is offered to people in the EEA, complete the applicable GDPR assessment rather than assuming that EU-region hosting alone establishes compliance.

Never ask a customer to send passwords, MFA codes, session cookies, API keys, service-role keys, or a full unredacted backup through support. Use minimal redacted diagnostics.

## Local snapshot encryption update — 2026-12-07

- New rolling local snapshots are written as versioned AES-256-GCM envelopes in IndexedDB and in the localStorage close-slot cache. Sensitive payload fields, checksum, company name, device label and record counts are encrypted; only minimal inventory metadata remains outside the ciphertext.
- New pre-update safety snapshots encrypt snapshot JSON, SHA-256 and the metadata object in the same authenticated envelope. A post-write read-back must confirm encrypted status and exact snapshot/hash equality before the save function returns success.
- The per-browser-installation key is a non-extractable AES-256-GCM CryptoKey held in IndexedDB. If ciphertext exists but the key is unavailable, automatic key replacement is blocked. This means clearing browser site data, losing the profile, or moving to another device can make local snapshots unrecoverable; encrypted portable exports remain the cross-device recovery mechanism.
- Legacy plaintext local snapshots remain readable for recovery and are migrated only after successful restore plus verified encrypted persistence. Do not describe the migration as complete for every existing customer profile until it is measured on real devices.
- Primary operational IndexedDB accounting tables remain plaintext at the application layer. This remains a separate architecture/security workstream and is not solved by encrypting backup artifacts.


## Historical encrypted safety-record metadata caveat

Some intermediate encrypted safety-backup rows may still carry a legacy plaintext `metadata` property alongside the encrypted payload. The current reader preserves this field for backward compatibility when the decrypted payload does not contain metadata. No background migration is implemented. The explicit safety-restore flow only attempts migration for records labeled `legacy_plaintext`; it replaces the same ID before read-back verification and is not a recoverable dual-record process. It does not migrate intermediate encrypted rows that still contain plaintext `metadata`. Treat those rows as exposed until a dedicated dual-record migration is implemented. New safety-backup writes place metadata inside AES-GCM ciphertext and omit the plaintext field. This distinction applies to historical browser profiles and has not been measured across customer devices.
