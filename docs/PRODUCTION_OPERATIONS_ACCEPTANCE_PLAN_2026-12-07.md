# Production Operations Acceptance Plan — 2026-12-07

**Status: NOT ACCEPTED FOR PRODUCTION.** Internal execution plan only. No Production action is authorized by this document.

## 1. Scope and hard safety boundaries

This plan covers release control, observability, incident response, backup recovery, operational ownership and final acceptance evidence.

Mandatory boundaries:
- Use a dedicated staging Supabase project, isolated staging Worker and synthetic tenant/device identities for all write, load, fault-injection and restore exercises.
- Do not use the Production Worker Preview for mutation/auth/setup/login/sync/restore tests while it inherits Production service-role credentials.
- Do not change Production Worker routes, bindings, secrets, deployments or traffic percentages as part of this plan.
- Do not run destructive SQL, restore, reset, synthetic setup or load tests against Production.
- Never put secret values, session tokens, customer accounting payloads or personal data in workflow artifacts, issues or runbooks.
- A successful CI run, a Preview health response or a Pages artifact upload is not evidence of Production service health.

## 2. Release gate — evidence required for each candidate

A release candidate must have one immutable commit SHA and evidence linked to that exact SHA.

| Gate | Required evidence | Pass condition |
|---|---|---|
| Source integrity | Main branch SHA, reviewed diff, migration inventory | Exact source and migration set identified; no unexplained generated changes |
| CI | Dependency audit, TypeScript, lint, full tests, production build, manifest/checksum | All required jobs pass on candidate SHA |
| Browser QA | Chromium, Firefox, WebKit and responsive smoke | All required automated suites pass; failures triaged |
| Pages delivery | Build and artifact; deploy status separately recorded | Artifact verified; deployment only after explicit owner approval |
| Worker candidate | Version ID, binding names only, deployment metadata | Candidate and rollback version identified; no secret values exposed |
| Staging integration | Auth, device role, sync, conflict and restore results | All critical flows pass with synthetic identities |
| Security review | RLS/RPC grants, device/session controls, incident checklist | No unreviewed critical/high finding; documented exceptions accepted by owner |
| Business acceptance | Accounting, payroll/tax and legal sign-offs | Relevant qualified reviewers sign off |
| Physical acceptance | Android, iOS, Windows and supported browsers/devices | Named test matrix completed with evidence |
| Owner approval | Named approver, date, exact SHA and rollout decision | Explicit approval recorded before any Production rollout |

The existing Pages deployment gate BILLION_PIN_ROLLOUT_APPROVED must remain closed until the owner explicitly approves the candidate. A CI pass must never be treated as implicit approval.

## 3. Staging restore drill — execution protocol

### Preconditions
1. Provision a dedicated staging database and isolated staging API/Worker with no Production credentials, routes or data.
2. Generate synthetic workspaces, devices and accounting records. Use no customer exports or copied Production data.
3. Record the source commit, schema/migration version, environment identifiers (non-secret), operator and UTC start time.
4. Agree provisional test objectives for recovery point and recovery time before running the drill. Do not claim an SLA from a single unmeasured run.
5. Create a known-good encrypted snapshot and record its expected workspace, record counts, voucher totals, revision and integrity metadata.

### Drill
1. Create a synthetic baseline with balanced vouchers, invoices, parties, products and audit events.
2. Apply a known sequence of mutations and record the last acknowledged operation ID and timestamp.
3. Simulate a recoverable staging failure using the approved staging-only mechanism.
4. Restore the selected snapshot into a separate isolated staging workspace; never overwrite the only baseline.
5. Verify integrity before making restored data available to test clients.
6. Compare expected and restored record counts, voucher debit/credit totals, ledger balances, fiscal year, revision, audit trail and operation replay behavior.
7. Test a client reconnect and idempotent replay after restore. Confirm no acknowledged operation is duplicated and no unacknowledged mutation is silently represented as committed.
8. Record elapsed time, recovered timestamp, data gap, operator actions, errors and resource metrics.
9. Preserve the original baseline and drill evidence until the result is reviewed.

### Pass criteria
- Restore completes without writing to Production or overwriting the only valid copy.
- Integrity verification succeeds before restored data is used.
- All agreed financial invariants and record-count checks match.
- Replay behavior is deterministic and does not duplicate acknowledged operations.
- Measured RPO/RTO are calculated from recorded timestamps and meet the owner-approved staging objectives.
- Any discrepancy is resolved and the drill is repeated successfully.

A staging pass is evidence for the tested topology and dataset only; it is not proof of Production recovery capacity. Production RPO/RTO remain unset until separately approved and supported by operational evidence.

## 4. Monitoring and alerting acceptance

Before launch, configure and test provider-native alerts for the following signals. Thresholds must be agreed from baseline measurements rather than invented in this plan.

| Signal | Minimum alert coverage | Required validation |
|---|---|---|
| Worker availability | Elevated 5xx, uncaught exceptions, request failure rate | Trigger a controlled staging failure and verify alert delivery |
| Authentication abuse | Rate-limit events, limiter unavailable/fail-closed responses, unusual auth volume | Controlled staging test; ensure no secrets in alert payload |
| Database health | Connection failures, elevated query latency, resource exhaustion, backup failure | Provider metrics and synthetic staging query |
| Sync reliability | Conflict rate, failed/lagging sync, repeated operation IDs, queue backlog | Multi-device staging scenario |
| Backup/recovery | Snapshot creation failure, integrity failure, restore failure and age of last verified snapshot | Staging drill and alert delivery test |
| Delivery/release | Failed CI, failed Pages build, unexpected deployment or rollout change | Workflow failure simulation and deployment audit |
| Security | Unexpected privilege changes, suspicious access, device/session revocation anomalies | Reviewed provider audit capabilities and safe staging validation |

For each alert, record severity, threshold, evaluation window, notification destination, primary responder, backup responder, acknowledgement target and escalation route. Do not enable alerts that send customer payloads or secret values to third-party channels.

The runbook must identify which telemetry is Production and which is Preview/staging. Preview success must not be used as Production health evidence.

## 5. Incident response exercise

Run tabletop exercises before launch for:
- SEV-1 suspected cross-tenant exposure or compromised device.
- SEV-1 corrupted/deleted accounting records or failed restore.
- SEV-2 multi-device sync outage or persistent rate limiter unavailable.
- SEV-2 payroll/tax export discrepancy near a statutory deadline.

Each exercise must identify the incident commander, security owner, engineering responder, accounting reviewer, communications approver and legal/privacy escalation contact. Capture decision timestamps, evidence handling, customer-impact assessment, containment decision and follow-up owner.

Do not conduct credential compromise, destructive restore or data-exfiltration simulations against Production.

## 6. Operational ownership register

| Responsibility | Primary owner | Backup | Contact / coverage | Approval evidence |
|---|---|---|---|---|
| Production release approver | OPEN | OPEN | OPEN | OPEN |
| Worker/platform operations | OPEN | OPEN | OPEN | OPEN |
| Database operations and restore | OPEN | OPEN | OPEN | OPEN |
| Security incident commander | OPEN | OPEN | OPEN | OPEN |
| Customer support and escalation | OPEN | OPEN | OPEN | OPEN |
| Accounting/payroll compliance | OPEN | OPEN | OPEN | OPEN |
| Privacy/legal requests and breach review | OPEN | OPEN | OPEN | OPEN |

No individual, email address, service hours or contractual response target is assumed. The business owner must fill these fields and verify that contacts are monitored.

## 7. Final acceptance record

| Acceptance item | Status | Evidence / owner |
|---|---|---|
| CI and browser QA on exact release SHA | OPEN | OPEN |
| Staging three-device and tenant-isolation suite | OPEN | OPEN |
| Staging restore drill and financial invariant checks | OPEN | OPEN |
| Measured and approved RPO/RTO | OPEN | OPEN |
| Production/Preview telemetry separation | OPEN | OPEN |
| Alert delivery and on-call escalation test | OPEN | OPEN |
| Incident tabletop exercises | OPEN | OPEN |
| Physical Android/iOS/Windows acceptance | OPEN | OPEN |
| Accounting/tax/payroll sign-off | OPEN | OPEN |
| Privacy/legal documents and retention approval | OPEN | OPEN |
| Security exception review and owner acceptance | OPEN | OPEN |
| Final named owner approval for exact SHA | OPEN | OPEN |

**Release decision:** remain NOT PRODUCTION READY while any critical acceptance item is OPEN or failed. The owner must explicitly approve the exact commit and rollout plan. No traffic change is implied by completion of this checklist.
