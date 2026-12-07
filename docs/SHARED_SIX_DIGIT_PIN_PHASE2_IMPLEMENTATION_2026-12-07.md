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

Run `node scripts/create-shared-device-pin-verifier.mjs` in a trusted interactive terminal. Store both printed outputs as server-side secrets in the Express host and Cloudflare Worker secret manager. Do not put either value in Git, frontend configuration or chat. GitHub Pages deployment is gated by the repository variable `BILLION_PIN_ROLLOUT_APPROVED`; leave it unset until both server secret stores are configured and physical-device acceptance is approved. Do not deploy the Worker or change Production routing as part of this phase.

## Residual risk

The persistent PIN bucket is per trusted client IP; distributed attempts from many IPs remain a residual risk. The selected enrolled device's cryptographic secret and server-side role binding remain mandatory. A replacement device still needs an admin-authorized single-use enrollment grant.

## Verification

- CI run `47881757858` (run 1075) passed on commit `eccfe9e3d02aa7105525fc1a16a1a424b5f359a4`: dependency security audit, TypeScript, ESLint, full test suite, production build and SHA-256 delivery-manifest verification.
- Express and Worker both return a fail-closed 503 when either persistent login limiter is unavailable. A regression contract assertion now protects Express parity; before this correction, an unavailable PIN-specific limiter was incorrectly classified as an ordinary 429 rate-limit response (still blocked, but operationally inconsistent).
- Pages build completed successfully for the same commit, while the deploy job was intentionally skipped because the owner-controlled `BILLION_PIN_ROLLOUT_APPROVED` gate remains unset.

Phase 2 must not be marked complete until CI reports success on the final documentation commit and the owner has configured the production secrets directly in the hosting secret managers, followed by physical-device acceptance.

## Production deployment containment

A Pages push workflow briefly published the PIN-enabled frontend before the server-side verifier secrets were provisioned. The previous known-good Pages artifact from commit `0182b1e062e61066c0b189c673cd87457da59ec7` was redeployed successfully (workflow run `47864454371`, attempt 2). The current Pages workflow now gates its deploy job on the repository variable `BILLION_PIN_ROLLOUT_APPROVED == 'true'`; the latest build completed but its deploy job was skipped. The Cloudflare production Worker and Express backend were not deployed or modified, no production PIN secrets were configured, and no production login/setup/sync/restore request or business-data mutation was run. Keep the rollout variable unset until secret provisioning and physical-device acceptance are complete.
