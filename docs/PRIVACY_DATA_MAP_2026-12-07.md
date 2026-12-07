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
| Browser IndexedDB | Local accounting state, outbox, local snapshots and recovery data | Local snapshots are stored as JSON and are not application-level encrypted at rest. |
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

1. Local IndexedDB/localStorage snapshots remain unencrypted at the application layer. Secure the OS account and browser profile; do not treat these stores as encrypted vaults.
2. There is no published privacy policy, terms of service, data-processing agreement, subprocessor register, retention schedule, or documented deletion/subject-access workflow in the repository.
3. No public controller identity, legal address, privacy contact, DPO/contact route, or breach-notification channel is configured in the product documentation.
4. Supabase and Cloudflare log retention, support access, subprocessors, transfer mechanism, and deletion behavior have not been contractually verified.
5. The product does not yet expose a documented end-user data export/deletion request workflow separate from technical backup/reset features.
6. No cookie/consent assessment or privacy impact assessment has been approved.
7. A manual backup passphrase is unrecoverable by design. Losing it means losing access to that encrypted export.

## Release requirements

Before serving customers, the product owner must provide the real legal controller identity and jurisdiction, intended user/customer locations, purposes and legal bases, categories of data, recipients/processors, international transfer mechanism, retention/deletion periods, data-subject rights process, security/breach contact, and support contact. Have qualified privacy counsel review the final notice and processor agreements. If the service is offered to people in the EEA, complete the applicable GDPR assessment rather than assuming that EU-region hosting alone establishes compliance.

Never ask a customer to send passwords, MFA codes, session cookies, API keys, service-role keys, or a full unredacted backup through support. Use minimal redacted diagnostics.
