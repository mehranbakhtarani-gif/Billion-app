# Shared six-digit PIN — phase 2 implementation record

Date: 2026-12-07  
Repository: `mehranbakhtarani-gif/Billion-app`  
Branch: `main`

## Implemented in source

- Routine device login requires a selected enrolled device and exactly six numeric digits in a masked input. Persian and Arabic numerals are normalized before submission.
- The PIN is sent only in the HTTPS JSON request body. It is not persisted in browser storage, URL parameters, analytics or audit details. The UI clears the PIN after an attempt.
- Express and Cloudflare Worker use the same server-only verifier format: `scrypt$16384$8$1$<32-hex-salt>$<64-hex-verifier>`, plus an independent server-only pepper of at least 32 characters. Verification uses scrypt and constant-time comparison.
- Missing or malformed verifier configuration fails closed. Missing, malformed or incorrect PINs do not issue sessions.
- Both runtimes apply a persistent per-IP device-login bucket (10 attempts/180 seconds) and a shared-PIN bucket (5 attempts/900 seconds). The PIN key is `shared-pin:<trusted client IP>`, independent of workspace and device label. Limiter outage fails closed.
- Existing device-secret anti-spoofing, immutable device-label/role binding, signed HttpOnly session issuance, CSRF guard, revocation checks and single-use enrollment grants remain enforced. The PIN does not authorize device enrollment.
- Added an interactive terminal utility to generate the verifier and pepper without echoing the PIN or accepting it through argv/environment variables.

## Operational acceptance

The owner/operator staging and three-physical-device acceptance procedure is documented in [SHARED_SIX_DIGIT_PIN_PHASE2_ACCEPTANCE_RUNBOOK_2026-12-07.md](./SHARED_SIX_DIGIT_PIN_PHASE2_ACCEPTANCE_RUNBOOK_2026-12-07.md). It is a checklist only; none of its staging secret provisioning or physical-device checks are claimed complete.

## Owner-only secret setup

Run `node scripts/create-shared-device-pin-verifier.mjs` in a trusted interactive terminal and provision the generated pair only in the dedicated **staging** Express and Cloudflare Worker secret managers for Phase 2 acceptance. Do not put either value in Git, frontend configuration or chat. Production secrets must remain unchanged during this phase; configuring them belongs to a separately approved release procedure after staging and physical-device acceptance, not to the acceptance test itself. GitHub Pages deployment is gated by the repository variable `BILLION_PIN_ROLLOUT_APPROVED`; leave it unset. Do not deploy the Worker or change Production routing as part of this phase.

## Residual risk

The persistent PIN bucket is per trusted client IP; distributed attempts from many IPs remain a residual risk. The selected enrolled device's cryptographic secret and server-side role binding remain mandatory. A replacement device still needs an admin-authorized single-use enrollment grant.

## Verification

- CI run `47882586890` (run 1078) passed on code/documentation commit `861fe837c16590f6d4040995ae76e945b45ce531`: dependency security audit, TypeScript, ESLint, full test suite, production build, manifest refresh and checksum verification. The subsequent `bcbe81bfe863f14ae95da2d5d1f3701f7a6a0e8b` commit only refreshed `MANIFEST.json` and `SHA256SUMS.txt`; no workflow run is recorded for that manifest-only HEAD.
- Express and Worker both return a fail-closed 503 when either persistent login limiter is unavailable. A regression contract assertion protects Express parity.
- Pages build completed successfully for the same code/documentation commit, while the deploy job was intentionally skipped because the owner-controlled `BILLION_PIN_ROLLOUT_APPROVED` gate remains unset.

Phase 2 must not be marked operationally complete until the owner provisions the two secrets in isolated staging only, all staging runtime-parity tests pass, and the three physical-device acceptance checks pass. Production secret configuration and rollout require a separate explicit release approval.

## Production deployment containment

A Pages push workflow briefly published the PIN-enabled frontend before the server-side verifier secrets were provisioned. The previous known-good Pages artifact from commit `0182b1e062e61066c0b189c673cd87457da59ec7` was redeployed successfully (workflow run `47864454371`, attempt 2). The current Pages workflow now gates its deploy job on the repository variable `BILLION_PIN_ROLLOUT_APPROVED == 'true'`; the latest build completed but its deploy job was skipped. The Cloudflare production Worker and Express backend were not deployed or modified, no production PIN secrets were configured, and no production login/setup/sync/restore request or business-data mutation was run. Keep the rollout variable unset until secret provisioning and physical-device acceptance are complete.
