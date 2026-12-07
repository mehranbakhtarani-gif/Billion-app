# Customer support and incident runbook — 2026-12-07

**Document status:** internal operational draft. A public support channel, contact address, coverage hours and response-time SLA have not been supplied; do not publish invented contact details.

## Support intake

Collect only:
- Product version and Git commit (if available).
- Browser, OS and device class.
- Affected workspace/module and approximate timestamp with timezone.
- Error code/request ID and concise reproduction steps.
- Device label only when relevant; do not request device secrets or authentication material.

Do not request passwords, backup passphrases, MFA codes, cookies, JWTs, API keys, Supabase service-role keys, Cloudflare tokens, or unredacted accounting exports.

## Severity classification

| Severity | Examples | Initial handling |
|---|---|---|
| SEV-1 | Cross-workspace data exposure, confirmed unauthorized access, corrupted/deleted accounting records, compromised credentials | Stop risky writes/restore attempts, preserve evidence and encrypted backups, escalate immediately to the security owner. Do not run destructive tests on Production. |
| SEV-2 | Sync outage affecting multiple devices, backup restore failure, payroll/tax export discrepancy | Preserve local state, capture redacted error details, reproduce in isolated validation environment, escalate to engineering/accounting owner. |
| SEV-3 | Single-device UI defect, report formatting issue, non-critical performance regression | Capture version/browser/steps and add to the issue queue. |
| SEV-4 | Usage question or feature request | Respond with approved help material; do not promise an unsupported capability. |

## Standard workflows

### Sync conflict or offline recovery
1. Ask the user to stop repeated restore/reset attempts.
2. Preserve each affected device's local state; do not clear browser storage.
3. Create encrypted manual backups from each affected device when possible.
4. Record the operation/conflict IDs and timestamps, redacting customer names and financial payloads.
5. Reproduce in a disposable environment. Do not use the Production database for destructive conflict tests.
6. Resolve the conflict using the documented merge/recovery workflow and obtain customer confirmation before any irreversible action.

### Suspected account or device compromise
1. Treat the event as SEV-1.
2. Preserve request IDs, timestamps and non-secret device labels.
3. Use the approved administrative device-revocation procedure.
4. Rotate credentials only through the authorized secret-management process; never paste secret values into support tickets.
5. Review audit events and affected workspace scope; document the result.

### Backup restore
1. Confirm the source file is an encrypted Billion backup or a legacy plaintext backup.
2. For encrypted files, the customer must enter the passphrase locally; support must never receive it.
3. Validate the backup in an isolated environment before Production restore.
4. Confirm target workspace, snapshot date and expected record counts with the customer.
5. Obtain explicit authorization before Production restore or reset.

## Escalation and service ownership

The following must be assigned before launch:
- Primary support email/portal and backup contact.
- Security incident owner and after-hours escalation.
- Accounting/payroll compliance reviewer.
- Cloudflare and Supabase account administrators.
- Service hours, SEV response targets, maintenance window and status-page URL.
- Customer data retention and ticket-redaction policy.

## Operational prohibitions

- No Production destructive testing.
- No unapproved change to Worker traffic percentages or Production secrets.
- No sharing raw logs containing customer data or session material.
- No promise of tax, legal, privacy or availability compliance without signed review and evidence.
