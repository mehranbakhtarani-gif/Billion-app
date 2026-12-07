# Shared six-digit PIN — phase 1 security and architecture audit

Date: 2026-12-07  
Repository: `mehranbakhtarani-gif/Billion-app`  
Audited branch: `main`  
Audited commit: `35c4bea2014e7211bf0be28280d8da7409528303`  
Scope: read-only design/security audit for the owner-requested login UX: select a device, then enter one shared six-digit PIN. This phase does not implement the PIN and does not change Production.

## Phase 1 result

**Architecture review completed. Implementation is not yet approved for Production.**

The current application already has a trusted-device authentication model. Registered devices normally log in by selecting one of three labels (admin: مهران, accountant: احسان, store clerk: مغازه). The browser sends a high-entropy device secret held in protected local device storage; the server verifies its hash and issues an HMAC-signed HttpOnly session cookie. New physical devices are not silently trusted: they require a single-use bootstrap/enrollment grant. The current daily login UI does not ask for a shared six-digit PIN. Its optional enrollment-code field is a different credential and must not be relabelled as the shared PIN.

## Verified current controls

- UI: `src/App.tsx` presents the three device choices and an enrollment-code input for first-time device registration.
- Client: `src/lib/deviceAuth.ts` sends the selected label, stable device instance ID and protected device secret to `/api/supabase/auth/device/login`. It recovers existing protected credentials read-only and fails closed rather than silently replacing them.
- Application hook: `src/hooks/useDualCloudSync.ts` commits the signed device session, resets the sync bootstrap actor state and lets the normalized pull-then-push bootstrap run after auth state commits.
- Cloudflare Worker: `worker/index.js` validates the request, checks a persistent rate-limit RPC, verifies the device secret, preserves the enrolled role, requires a single-use grant for a new device, and issues a signed session.
- Express server: `server.ts` implements a parallel device-login path and the same trusted-device/enrollment model.
- Regression contract: `tests/device-auth-contract.test.ts` asserts signed-session enforcement, device-secret anti-spoofing, persistent rate limiting, protected credential recovery, enrollment grants and RBAC parity.
- Current limiter configuration: 10 attempts per 180 seconds. Worker buckets by edge client IP across workspaces/labels; Express currently includes IP, workspace and device label in the key.

## Findings and design decisions

### F1 — A shared PIN is not a device identity or role identity (High)

A single PIN proves only that the caller knows the shared code. It cannot establish whether the person is the admin, accountant or store clerk. The selected device label must therefore remain bound to an already enrolled server-side device record and its existing RBAC role. The implementation must not derive or elevate a role from the PIN or from a client-supplied label alone.

**Required control:** retain device-secret verification, trusted-device status checks, immutable label/role binding, and the existing signed HttpOnly session. The PIN is an additional shared access gate in the login flow, not a replacement for the trusted-device identity record.

### F2 — Do not replace single-use enrollment grants with the shared PIN (High)

The current single-use grant protects initial enrollment and replacement of a physical device. Reusing the shared PIN to enroll arbitrary devices would let anyone who learns the common PIN add a new device and potentially claim a selected role.

**Required control:** an unknown/new device must still require the existing admin-authorized, single-use enrollment grant (or the explicitly constrained first-admin bootstrap). The shared PIN must never be accepted as an enrollment grant.

### F3 — Six-digit shared code has low entropy and a workspace-wide blast radius (High)

A numeric six-digit PIN has only one million possible values. Because it is shared, compromise or disclosure affects every device and role until the PIN is rotated. It also removes person-level attribution: audit logs can identify the enrolled device/role, not which individual typed the PIN.

**Required controls:** verify only on the server; store only a salted, memory-hard password-KDF verifier plus a server-only pepper (never the raw PIN or a plain SHA-256 digest); compare in constant time; enforce online rate limits and fail closed if the limiter is unavailable; support explicit rotation and invalidate existing sessions when the owner chooses that policy. Never place the PIN in source code, frontend bundles, URLs, localStorage, analytics, crash reports or audit details.

### F4 — Rate-limit parity must be fixed before release (High)

The Worker uses a rate-limit key scoped to client IP across workspaces and labels. Express currently scopes the key by IP + workspace + label, which allows attempts to be spread across labels/workspaces. A shared PIN needs consistent protection across both entry points.

**Required control:** introduce a common PIN-specific limiter key that cannot be varied by device label or workspace, in addition to sensible per-IP throttling. Evaluate distributed/IP-rotation exposure; a per-IP limit alone does not stop a determined attacker with many IPs. Keep fail-closed behavior when the persistent limiter is unavailable.

### F5 — UX and credential lifecycle are not yet aligned (Medium)

The existing enrollment-code field is not the shared PIN. The UI needs a clear two-step state: choose one of the registered device labels, then show a numeric six-digit PIN input. The field must use password masking, numeric input constraints, no persistence, clear on success and failure, and prevent duplicate submissions. Enrollment/replacement remains a separate controlled admin workflow, not part of routine login.

### F6 — Both authentication servers must enforce the same policy (High)

The repository has both Cloudflare Worker and Express login implementations. Enforcing the PIN in only one would leave an alternate path. Both must validate the same server-side verifier format, reject missing/malformed/wrong PINs, use compatible rate-limit semantics, avoid logging the submitted PIN and preserve identical device/RBAC checks.

## Implementation acceptance criteria for phase 2

1. The ordinary flow is exactly: select enrolled device → enter six digits → server verifies PIN and enrolled device → signed session.
2. PIN is sent only in the HTTPS request body; it is never stored persistently by the client.
3. PIN verifier is server-only, salted and memory-hard; raw PIN and unsalted fast hashes are prohibited.
4. Both Worker and Express require the PIN and fail closed if verifier configuration is missing.
5. Rate limiting is persistent, shared across device labels/workspaces for the shared PIN, and fail closed when unavailable.
6. Wrong PIN, malformed PIN, missing verifier, rate-limited request and database/limiter outage return safe generic errors without revealing which part matched.
7. Existing device anti-spoofing, role binding, revocation, session signing, CSRF protections and single-use enrollment grants remain enforced.
8. New-device enrollment cannot be completed with the shared PIN alone.
9. Regression tests cover Worker and Express parity, PIN success/failure, rate-limit bypass attempts, no PIN leakage in logs, and unchanged role/session behavior.
10. No Production deployment or live login/mutation test is used as a substitute for isolated tests. Physical-device acceptance is a later release gate.

## Phase 1 recommendation

Proceed to phase 2 implementation only with the following interpretation of the owner-approved UX:

- One common six-digit PIN is used for routine login on all devices.
- The PIN is not a replacement for the enrolled device's protected cryptographic secret, server-side role binding, or admin-authorized enrollment.
- No MFA, SMS, username or separate password is introduced into the routine login UI.
- New/replacement device enrollment remains an explicit admin-controlled process.

The owner has not supplied the actual PIN, and it must not be requested in chat or committed to the repository. The implementation should be completed using a documented server-secret setup procedure, with the owner setting the real value directly in the hosting secret manager.

## Scope and safety

This phase was read-only against application/runtime systems. No Supabase data, schema, grants, functions or migration history were changed. No Cloudflare Production secret, binding, route, deployment or traffic allocation was changed. No Production login, setup, sync, restore or destructive test was run.

**Phase 1 status: COMPLETE — design/security findings documented.**  
**Phase 2 status: NOT STARTED — implementation and isolated regression tests remain.**  
**Production readiness: NOT APPROVED.**
