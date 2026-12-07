# Isolated validation Worker result — 2026-12-07

**Result: PASS.** This run exercised a separate validation Worker and a synthetic-only Supabase schema. It did not invoke the Production `holoo-apex-api` Worker or mutate accounting/business tables.

## Architecture

- Cloudflare Worker: `billion-validation-worker` (separate script from `holoo-apex-api`).
- Worker binding: `SUPABASE_VALIDATION_FUNCTION_URL` points to the dedicated Supabase Edge Function.
- Supabase Edge Function: `billion-validation`, version 6, `verify_jwt = false` because it validates its own fixed-length, 64-character, single-use token.
- Database execution identity: `billion_validation_executor` is a NOLOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS role. It owns `public.billion_validation_run(text)`, has access only to the private `billion_validation` schema, and has no CREATE privilege on `public`.
- The Worker never receives `SUPABASE_SERVICE_ROLE_KEY`. The Edge Function keeps that key server-side; its reviewed code path calls only the restricted validation RPC.
- The token is stored in the database as a SHA-256 hash in `billion_validation.access_tokens`; the RPC consumes it once.

This avoids creating a direct database login/password for the Worker. A restricted function-owner identity plus a one-time capability token is narrower than a reusable database connection credential.

## Successful GitHub Actions run

- Workflow: `Isolated validation Worker smoke`
- Run ID: `47862909599`
- Commit: `49672e827d8ddca069d486e04bcd2a636997cf1a`
- Result: success.
- Health endpoint: PASS.
- Validation endpoint: PASS.
- scrypt reference: matched expected 32-byte digest.
- The runtime timer reported 0 ms at its available resolution; this is a compatibility probe, not a latency benchmark.

Checks returned by the synthetic database suite:

1. `workspace_and_device_insert`
2. `operation_id_duplicate_rejected`
3. `same_workspace_restore_accepted`
4. `cross_workspace_restore_rejected`
5. `fixture_cleanup_confirmed`
6. `one_time_token_consumed`

## Post-run cleanup verified

- All six tables in `billion_validation` contain zero rows: workspaces, devices, operations, snapshots, restore_events and access_tokens.
- The one-time Cloudflare secret `BILLION_VALIDATION_TOKEN` was deleted.
- The validation Worker workers.dev subdomain was disabled; preview subdomain exposure is disabled.
- No secret values are recorded in the repository or this report.
- The plain-text `SUPABASE_VALIDATION_FUNCTION_URL` binding remains; it is a non-secret endpoint reference.
- The restricted database execution role and Edge Function remain available for a future explicitly authorized validation run.

## Scope limitation

This proves Cloudflare Workers can execute the scrypt reference operation and reach the isolated database validation path, including synthetic same-workspace restore and cross-workspace rejection. It does **not** prove the complete Production login/session-cookie flow, a real user password reset, physical multi-device sync, or full application backup restore. Those remain separate acceptance gates. The Production Worker was deliberately not sent setup/login/sync/restore POST requests because its Preview binding still points at Production credentials.

## Re-run procedure

The workflow `.github/workflows/worker-validation-smoke.yml` is manual-only. A new run requires a fresh 64-character random token, its SHA-256 hash inserted into `billion_validation.access_tokens` with a short expiry, a temporary Cloudflare `BILLION_VALIDATION_TOKEN` secret, and temporary workers.dev enablement. After the run, consume/verify the token, remove the secret and disable the subdomain again. Never put the token in GitHub files, logs or chat.
