# Shared six-digit PIN — phase 2 operational acceptance runbook

Date: 2026-12-07  
Repository: `mehranbakhtarani-gif/Billion-app`  
Target branch: `main`

## Purpose and release boundary

This runbook closes the operational gaps left after source implementation and automated CI. It is an owner/operator checklist, not evidence that the checks have already been performed.

**Do not run these checks against Production.** Use a dedicated staging Express deployment, a dedicated non-production Cloudflare Worker, and an isolated Supabase project/database with synthetic device records and no copied business data. Do not use the Production Worker Preview: its service-role binding is not isolated. Do not change the Production Worker, its bindings/secrets/routes/deployments, or the Production traffic split while preparing staging. The owner has separately directed removal of the GitHub Pages workflow approval gate; this static-site deployment decision does not constitute PIN phase-2 acceptance or authorize Production secret changes.

The Pages workflow approval gate was removed at the owner's explicit direction. PIN phase-2 acceptance remains incomplete until all items in this runbook pass; deployment of the static PWA must not be interpreted as approval to provision or change Production PIN secrets.

## A. Secret provisioning (owner only)

1. On a trusted operator workstation, in a private interactive terminal, run:
   `node scripts/create-shared-device-pin-verifier.mjs`
2. Enter a newly selected six-digit test PIN twice. Do not pass it in command arguments or environment variables. Do not paste it into chat, tickets, shell history, CI variables, source files, browser storage, or logs.
3. Store the generated `SHARED_DEVICE_LOGIN_PIN_VERIFIER` and `SHARED_DEVICE_LOGIN_PIN_PEPPER` directly in the **staging** Express secret manager and the **staging** Cloudflare Worker secret store. Use the same verifier/pepper pair for the two staging runtimes.
4. Confirm only secret *names and presence* in each provider console. Never print, retrieve, echo, or attach secret values to a diagnostic report.
5. Keep Production secret stores unchanged until a separately approved release window.

The generator prints secret values once. Capture them directly into the secret managers using the provider's secure input path; do not save them in a repository file. If the values are exposed, discard them and generate a new pair.

## B. Staging environment prerequisites

- [ ] Dedicated staging Express deployment with the exact candidate commit.
- [ ] Dedicated staging Worker with the exact candidate commit; distinct Worker name and bindings from `holoo-apex-api`.
- [ ] Dedicated Supabase staging project or isolated database and service credentials; no Production service-role key.
- [ ] Staging persistent rate-limit table/function available and verified.
- [ ] Staging device registry seeded with synthetic enrolled device records for each supported role; each record has its own cryptographic device secret and immutable role binding.
- [ ] A separate, single-use admin-authorized enrollment grant is available for testing a replacement/new device. The shared PIN must not create or enroll a device.
- [ ] Test clients point only to staging URLs. Confirm hostnames and project IDs before sending any request.
- [ ] Both staging runtimes report the PIN secret names as configured without exposing values.

## C. Runtime parity tests

Run each applicable case against **both** staging Express and staging Worker. Record HTTP status, response code, runtime, commit SHA, timestamp, and pass/fail only. Never record the PIN, verifier, pepper, device secret, session cookie, or enrollment token.

| Case | Expected result |
|---|---|
| Correct PIN + valid enrolled device secret + matching device label/role | Session issued; cookie is signed, HttpOnly and scoped securely |
| Correct PIN + unknown/unregistered device | Denied; PIN does not enroll device |
| Correct PIN + mismatched device secret | Denied; anti-spoofing remains enforced |
| Correct PIN + altered device label or role | Denied; role binding cannot be changed by client |
| Incorrect PIN | Generic authentication denial; no session |
| Missing, short, long, non-numeric or malformed PIN | Denied; no session |
| Missing/malformed verifier or missing pepper in staging | Fail closed with service-unavailable response; no session |
| Persistent limiter unavailable | Fail closed with `503 AUTH_RATE_LIMIT_STORE_UNAVAILABLE`; no session |
| Repeated attempts beyond the configured PIN bucket | Rate limited; attempts across labels/workspaces share the same per-IP PIN bucket |
| Same attempt pattern through Express and Worker | Equivalent security outcome and compatible error contract |
| Missing/invalid CSRF/request-origin guard | Denied; no session |
| Expired or revoked enrolled device/session | Denied; no renewed session |
| Reuse an enrollment grant | Second use denied; grant remains single-use |
| Logout, then reuse the old session | Old session denied |

The current configured limits are a general device-login bucket of 10 attempts per 180 seconds and a shared-PIN bucket of 5 attempts per 900 seconds, keyed by trusted client IP and independent of workspace/device label. Validate these settings in staging rather than changing them during this acceptance pass.

## D. Physical-device acceptance

Use three actual devices, not three browser tabs or Playwright contexts. Assign one enrolled device per existing role. Keep device labels and role assignments fixed throughout the test.

- [ ] Device A (admin): select its registered label, enter the shared PIN, confirm successful login and admin-only authorization.
- [ ] Device B (accountant): confirm successful login and accountant permissions; verify admin-only actions are denied.
- [ ] Device C (store clerk): confirm successful login and restricted store permissions; verify accounting/admin actions are denied.
- [ ] On each device, verify PIN masking, Persian/Arabic digit normalization, no PIN persistence after reload, and clearing after success/failure.
- [ ] Verify a wrong PIN does not disclose whether the selected device exists.
- [ ] Verify logout, session expiry, and server-side revocation on each device.
- [ ] Verify a replacement device cannot log in using only the shared PIN; it requires a fresh admin-authorized single-use enrollment grant and its own device secret.
- [ ] Verify no PIN appears in browser storage, URLs, analytics, application logs, security audit details, crash reports, or support diagnostics.

Capture only redacted screenshots and outcome records. Do not photograph or record the PIN entry itself.

## E. Sign-off and close criteria

Phase 2 may be marked operationally complete only when all of the following are true:

1. CI is green on the exact current `main` code commit, and the final manifest/checksum-only commit is identified separately if the workflow regenerates those files afterward.
2. Both staging secret stores contain the two required secret names; the owner confirms presence without sharing values.
3. Every runtime parity test passes on both staging runtimes.
4. Three physical devices pass role, enrollment, logout, expiry, revocation, and PIN non-persistence checks.
5. No Production Worker, Production Express deployment, Production secret, route, binding, deployment, traffic split, Production login/setup/sync/restore endpoint, or business data was changed or tested during this phase.
6. The owner records explicit approval for Production PIN secret provisioning and PIN phase-2 activation. The static GitHub Pages deployment is independent of this sign-off.

## F. Residual risk to acknowledge

The current shared-PIN limiter is per trusted client IP. An attacker distributing attempts across many IP addresses can evade a single-IP bucket. The six-digit PIN has only one million possible values; scrypt, a server-only pepper, constant-time comparison, and rate limiting reduce exposure but do not make the PIN high entropy. The device cryptographic secret, immutable role binding, signed session, CSRF protections, revocation, and admin-authorized enrollment grant are mandatory independent controls. Do not treat possession of the shared PIN as proof of personal identity or authorization to register a device.

## Evidence record template

- Candidate code commit:
- CI run and conclusion:
- Pages build and deploy conclusions (static PWA):
- Staging Express URL identifier (no credentials):
- Staging Worker name:
- Staging Supabase project identifier:
- Secret names present in Express: yes/no (never values)
- Secret names present in Worker: yes/no (never values)
- Runtime parity matrix: pass/fail with redacted evidence
- Physical devices tested: 0/3, 1/3, 2/3, 3/3
- Role/session/enrollment checks: pass/fail
- Production containment check: unchanged / exception escalated
- Owner approval and timestamp:
- Outstanding defects:
