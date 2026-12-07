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


## 7A. GDPR screening worksheet — conditional, not a compliance conclusion

This section is a legal-review checklist for a launch that falls within GDPR territorial scope. It does not determine that GDPR applies, that a DPIA is mandatory, or that any legal basis is available. The controller and qualified counsel must decide those questions against the actual product, customer contracts, territories and processing scale.

### Records of processing (Article 30)

- Create a controller-side record for each actual processing purpose: accounting/ledger, payroll, customer and supplier administration, device authentication/security, synchronization/recovery, support and diagnostics.
- Record controller/joint-controller/representative/DPO contacts where applicable; purposes; data-subject and personal-data categories; recipient categories; third-country transfers and safeguards; retention limits where possible; and a general description of technical/organizational security measures.
- Assess the Article 30(5) small-organization exception narrowly. It does not apply where processing is likely to create risk, is not occasional, or includes Article 9 special-category or Article 10 criminal-conviction data. Regular payroll and accounting operations are not safely treated as “occasional” merely because the customer is small; counsel must decide applicability.
- Maintain a separate processor-side record where the service provider acts as processor and Article 30(2) applies.

### DPIA screening (Article 35)

Before the relevant processing begins, document a screening decision for each materially different high-risk processing operation. A DPIA is required where processing is likely to result in a high risk to individuals' rights and freedoms; it is not automatically required merely because the product contains payroll functionality. Screening must consider at least:
- scale, duration, geographic reach and number of affected employees/customers;
- employee/payroll data, national identifiers and any special-category data actually collected;
- systematic monitoring or evaluation, profiling, automated decisions and their effects;
- data combination, vulnerable data subjects, innovative technology and cross-border access;
- consequences of unauthorized disclosure, alteration, loss or inability to restore payroll/accounting records.

If a DPIA is required, it must describe processing and purposes, necessity/proportionality, risks, and measures/safeguards. If residual high risk remains despite mitigation, obtain prior supervisory-authority consultation under Article 36. Record the screening rationale even when a DPIA is not required, and revisit it when scale, data types, purposes, integrations or risk change.

### Employment-data rules (Article 88)

Where employee data is processed in an EEA Member State, counsel must identify the applicable national employment/privacy provisions and any collective agreements under Article 88. Do not assume the GDPR alone resolves employee notice, monitoring, access, payroll retention or employee-representation requirements.

### Personal-data breach workflow (Articles 33–34)

- The processor must notify the controller without undue delay after becoming aware of a personal-data breach.
- The controller must notify the competent supervisory authority without undue delay and, where feasible, within 72 hours after becoming aware, unless the breach is unlikely to result in a risk to individuals' rights and freedoms. A late notification requires reasons.
- Where the breach is likely to result in a high risk to individuals, the controller must assess communication to affected individuals under Article 34, subject to the statutory exceptions.
- The incident register must capture awareness time, facts, affected categories/approximate numbers, likely consequences, containment, risk assessment, notification decision and rationale. The legal owner must determine the competent authority and applicable national procedure.

### Official references reviewed

- GDPR Articles 30, 32–36 and 88: https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/
- European Commission, obligations and DPIA overview: https://commission.europa.eu/law/law-topic/data-protection/information-business-and-organisations/obligations_en
- EDPB SME guide: records of processing and DPIA screening: https://www.edpb.europa.eu/sme/be-compliant/be-compliant_en

These references are a screening baseline only. They do not replace advice on territorial scope, national law, controller/processor allocation, or the specific service contracts.
