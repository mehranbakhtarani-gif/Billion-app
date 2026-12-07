# Privacy and Legal Launch Input Register — 2026-12-07

**Status: INTERNAL OWNER-INPUT WORKSHEET — NOT A PRIVACY NOTICE OR LEGAL OPINION**

This register converts the privacy gaps in the engineering data map into decisions and evidence required before public launch. Blank fields are intentional. Do not publish this worksheet or infer answers from hosting region, product architecture, or an assumed company identity.

## 1. Controller and service identity — owner completion required

| Required fact | Owner-provided value | Evidence / reviewer |
|---|---|---|
| Legal entity name and registration jurisdiction | **OPEN** | Registration record |
| Registered address and service address | **OPEN** | Official record |
| Data controller identity for each product/customer relationship | **OPEN** | Counsel-approved role analysis |
| Privacy contact and request channel | **OPEN** | Tested mailbox/portal and accountable owner |
| DPO appointment or reason no DPO is required | **OPEN** | Jurisdiction-specific counsel assessment |
| Service operator and contracting entity | **OPEN** | Customer contract |
| Intended customer/user countries and launch territories | **OPEN** | Commercial launch decision |
| Governing law, dispute forum and consumer status | **OPEN** | Counsel-approved terms |

## 2. Processing activity register

For every purpose, document the purpose, data subjects, exact data fields, source, legal basis (where applicable), recipients, storage location, retention trigger, deletion behavior, and access roles. Do not use a generic “service delivery” purpose to cover unrelated processing.

| Activity | Data subjects / categories already identified | Purpose and legal basis | Recipients / location | Retention and deletion |
|---|---|---|---|---|
| Accounting and ledger operations | Customer contacts, suppliers, employees, financial records | **OWNER + COUNSEL REQUIRED** | Supabase; verify region, support access and transfers | **OPEN** |
| Payroll and statutory exports | Employee identifiers, salary, allowances, insurance/tax values | **OWNER + COUNSEL REQUIRED** | Supabase, authorized customer exports; verify all onward recipients | **OPEN** |
| Device authentication and security | Device IDs/labels, role, session and audit metadata, IP/request metadata where processed | **OWNER + COUNSEL REQUIRED** | Cloudflare, Supabase; verify logs and subprocessors | **OPEN** |
| Synchronization and recovery | Accounting payloads, outbox, conflicts, snapshots and backup metadata | **OWNER + COUNSEL REQUIRED** | Browser profile, Supabase, Cloudflare | **OPEN** |
| Customer support and incident response | Version, device/browser, timestamps, redacted diagnostics and ticket content | **OWNER + COUNSEL REQUIRED** | Support provider/channel not yet selected | **OPEN** |

## 3. Retention and deletion schedule — no periods assumed

For each category below, owner and counsel must set (a) retention start event, (b) duration, (c) legal/accounting hold rules, (d) deletion method, (e) backup expiry behavior, and (f) evidence of completion.

| Category | Retention trigger | Approved period | Deletion / expiry proof |
|---|---|---|---|
| Statutory accounting and payroll records | **OPEN** | **OPEN** | **OPEN** |
| Customer/workspace profile | **OPEN** | **OPEN** | **OPEN** |
| Authentication, security and audit events | **OPEN** | **OPEN** | **OPEN** |
| Local browser data and device backups | **OPEN** | **OPEN** | **OPEN** |
| Cloud snapshots and disaster-recovery copies | **OPEN** | **OPEN** | **OPEN** |
| Support tickets and attachments | **OPEN** | **OPEN** | **OPEN** |
| Infrastructure logs and diagnostics | **OPEN** | **OPEN** | **OPEN** |

Deletion must distinguish active records, replicas, immutable audit records, snapshots, local browser copies, provider logs and legally retained records. A user-facing delete action must not promise immediate erasure from backups unless that behavior is implemented and verified.

## 4. Processor and subprocessor due diligence

The engineering inventory identifies Cloudflare and Supabase. Their exact legal entities, service roles, applicable contractual terms, support access, subprocessors, retention, transfer mechanisms and deletion behavior must be checked against the contracts and current provider documentation before publication.

| Provider / service | Role and data | Contract/DPA checked | Processing region and transfers | Subprocessors / retention | Owner sign-off |
|---|---|---|---|---|---|
| Cloudflare (Worker, delivery, security/logging) | **VERIFY** | **OPEN** | **OPEN** | **OPEN** | **OPEN** |
| Supabase (database/auth/storage if enabled) | **VERIFY** | **OPEN** | Project configured in eu-west-1; confirm all service processing and support access | **OPEN** | **OPEN** |
| GitHub Pages / GitHub Actions | Source delivery and CI metadata; verify whether any personal data enters artifacts/logs | **OPEN** | **OPEN** | **OPEN** | **OPEN** |
| Other providers introduced before launch | **DISCOVER** | **OPEN** | **OPEN** | **OPEN** | **OPEN** |

Do not treat EU-region database hosting alone as proof that all processing occurs in the EEA or that a transfer mechanism is unnecessary.

## 5. Data-subject request and incident workflows

Before launch, implement and test an accountable route for:
- Access, correction, export, objection/restriction and deletion requests, as applicable to the governing law.
- Identity and authority verification that does not require customers to send passwords, session cookies, backup passphrases or government IDs through ordinary support channels.
- Legal holds and statutory accounting retention, including a documented response when deletion cannot lawfully be completed.
- Security incident triage, evidence preservation, controller/processor escalation, and jurisdiction-specific notification decisions and deadlines.
- Customer communications and request/incident audit records with access controls and defined retention.

**Request channel, responsible owner, backup owner, verification procedure and deadline matrix: OPEN.**

## 6. Product and technical verification

The existing engineering data map records that primary operational IndexedDB tables and some browser state are not independently encrypted at the application layer; new backup artifacts use AES-256-GCM, but legacy snapshots may remain plaintext until verified migration. These facts must be reflected accurately in the final security/privacy disclosures.

Before release, verify:
- Cookie/local-storage/session behavior and whether consent is legally required for any non-essential storage or telemetry.
- Actual analytics, diagnostics, crash reporting, infrastructure logs and access by support personnel.
- Data export and deletion behavior across active database rows, snapshots, local browser stores and provider systems.
- Whether customer data is used for model training, product analytics or any secondary purpose; do not make a “never” claim without provider and contract verification.
- Privacy/security impact assessment need, especially employee/payroll and national identifier processing.
- Encryption/key-loss limitations, backup recovery, access logging and breach response.

## 7. EEA/GDPR applicability gate

If the service is offered to or monitors people in the EEA, obtain a jurisdiction-specific assessment of GDPR territorial scope, controller/processor roles, lawful bases, transparency, data-subject rights, records of processing, DPIA screening, processor contracts, international transfers and breach obligations. Employee and payroll data, national identifiers and financial records require particular care. Do not claim GDPR compliance based solely on an EU database region.

Other launch territories require their own local privacy, consumer, accounting and employment-law assessment.

## 8. Sign-off record

| Approval | Named accountable person | Decision / date | Evidence |
|---|---|---|---|
| Business owner: purposes, territories and commercial model | **OPEN** | **OPEN** | **OPEN** |
| Privacy/legal counsel: notices, contracts, rights and transfers | **OPEN** | **OPEN** | **OPEN** |
| Security owner: technical disclosures and incident process | **OPEN** | **OPEN** | **OPEN** |
| Support owner: channel, coverage and escalation | **OPEN** | **OPEN** | **OPEN** |
| Release owner: final launch gate | **OPEN** | **OPEN** | **OPEN** |

**Release rule:** this register is not complete until each applicable item has a real owner, evidence and approval. Do not replace OPEN fields with estimates or generated legal boilerplate.
