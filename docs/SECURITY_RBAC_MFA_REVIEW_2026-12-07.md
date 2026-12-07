# Security, RBAC, bootstrap and MFA review — 2026-12-07

## Current device-auth architecture

The current Worker path is device/session based. The following RPCs are `SECURITY DEFINER`, have a pinned `search_path = pg_catalog, public, pg_temp`, and are executable by `service_role` only (not `anon` or `authenticated`):

- `holoo_apply_accounting_batch(text,text,uuid,text,jsonb)`
- `holoo_assert_device_collection_permission(text,text,text,text)`
- `holoo_enroll_trusted_device(text,text,text,text,text,text,text)`
- `holoo_provision_workspace_bootstrap_grant(text,text,text,integer)`

The accounting batch RPC validates the complete mutation list before locks or writes, checks every mutation against device RBAC, enforces optimistic record versions and idempotency, and applies source-invoice/return quantity guards.

## Bootstrap controls verified from the live function definitions

- First admin provisioning is restricted to `service_role`.
- Initial bootstrap grant has a bounded expiry (default 30 minutes), is bound to the expected device ID, and is refused once any trusted device exists in the workspace.
- Enrollment requires a single-use grant hash; missing, expired, consumed or mismatched grants fail closed.
- Only three configured labels and roles are accepted: admin (`مهران`), accountant (`احسان`), and store clerk (`مغازه`).
- Duplicate device IDs and already-active labels are rejected.
- Enrollment consumes the grant and inserts the trusted device atomically.

## RBAC matrix

The database permission function enforces:
- Admin: full access to permitted collections, including operator/RBAC administration.
- Accountant: accounting read/write, but no RBAC operator administration and no deletion of protected account records.
- Store clerk: operational read/write for permitted sales/inventory collections; cannot write accounts, manage RBAC, delete invoices, or delete audit history.
- Audit logs are append-only; delete is rejected for every device role.

The new local-only integration test creates synthetic admin/accountant/store-clerk devices, exercises the bootstrap grant, permission allow/deny cases, a real accounting batch, idempotent retry, and request-hash mismatch. All test rows are rolled back. It is run only against a disposable Supabase local stack.

## Isolated Worker-to-database integration

A separate `billion-validation-worker` was configured and exercised through GitHub Actions run `47862909599` (PASS). It called the dedicated `billion-validation` Supabase Edge Function using a 64-character, single-use token; the function calls `public.billion_validation_run(text)`, owned by the restricted `billion_validation_executor` role.

The executor role is NOLOGIN, NOINHERIT, NOSUPERUSER and NOBYPASSRLS. It has only the required private-schema/table privileges and no CREATE privilege on `public`. The Cloudflare Worker never received the Supabase service-role key. The function's JWT gateway verification is disabled because its body performs strict one-time token validation; this configuration is tracked in `supabase/config.toml`.

The Worker integration verified the scrypt reference digest and these database checks: workspace/device insert, duplicate operation rejection, same-workspace restore acceptance, cross-workspace restore rejection, fixture cleanup, and one-time-token consumption. All six validation tables were empty after the run. The temporary Cloudflare token secret was deleted and the workers.dev subdomain disabled after the test.

This is a successful isolated scrypt-runtime/database-restore integration, not proof of the complete Production login/session-cookie flow or physical multi-device behavior.

## MFA status

- The live `auth.mfa_factors` table currently contains zero enrolled factors.
- No `supabase.auth.mfa`, TOTP, challenge/verify, or `aal2` enforcement flow was found in the inspected application authentication path.
- Current device authentication is not equivalent to MFA. MFA must be treated as **not implemented / not verified**, not as enabled.

Before Production approval, the product owner must decide whether MFA is mandatory for admin/accountant roles. If required, implement and test enrollment, recovery, challenge enforcement, session assurance, device replacement and recovery codes. Do not mark MFA enabled solely by changing a dashboard toggle.

## Remaining Supabase Security Advisor warning

One warning remains for the legacy five-argument `billion_apply_record_batch(uuid,jsonb,text,uuid,timestamptz)` SECURITY DEFINER RPC: `authenticated` still has EXECUTE permission. Its search path is pinned and its body checks `auth.uid()`, company membership, active device enrollment, operation identity, version conflicts and `billion_can_write_record` RBAC.

The current repository's Worker and sync path call `holoo_apply_accounting_batch`, not this legacy RPC. The authenticated grant has deliberately not been revoked or hidden in this pass because doing so without a complete legacy-client compatibility check could break older clients. Keep the warning visible and obtain an explicit compatibility decision before revoking or retaining the old path. The current Security Advisor state is one warning. Its official remediation guidance is [Supabase database linter 0029](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable). The Performance Advisor currently reports 15 unused-index notices (INFO), including the newly added private validation restore index; do not drop indexes without workload evidence. See [Supabase database linter 0005](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index).

## Release gate

RBAC/bootstrap logic has local database integration coverage, but MFA is absent and the legacy RPC warning remains. Production authorization is therefore still denied pending the MFA decision, legacy-client compatibility decision, physical device acceptance, and the other release gates.


## Independent live read-only recheck — 2026-12-07 16:43 UTC

A fresh read-only SQL verification against the primary Supabase project confirmed:

- `billion_validation_executor` exists and remains `NOLOGIN`, `NOINHERIT`, `NOSUPERUSER`, and `NOBYPASSRLS`.
- Only the executor role has `USAGE` on `billion_validation`; `anon`, `authenticated`, and `service_role` do not.
- All six validation tables have both RLS and FORCE RLS enabled. The six tables (`workspaces`, `devices`, `operations`, `snapshots`, `restore_events`, and `access_tokens`) each contain zero rows after the isolated test cleanup.
- The legacy five-argument `public.billion_apply_record_batch` remains executable by `authenticated` and `service_role`, but not `anon`. This confirms the existing Security Advisor warning; no ACL was changed.
- `auth.mfa_factors` still contains zero rows.

The current Security Advisor reports exactly one warning for the legacy authenticated SECURITY DEFINER RPC. The current Performance Advisor reports 15 unused-index INFO notices. No index was dropped: usage counters alone are insufficient evidence to remove potentially workload-critical indexes.

This recheck was read-only. No production business rows, grants, functions, schema objects, Worker bindings, secrets, routes, deployments, or traffic allocations were modified.


A second catalog-level read-only check of the validation RPC confirmed that `public.billion_validation_run(text)` is SECURITY DEFINER, owned by `billion_validation_executor`, and pins `search_path=pg_catalog, billion_validation`. `anon` and `authenticated` cannot execute it; `billion_validation_executor` and `service_role` can. The executor has SELECT/INSERT/DELETE on the six synthetic validation tables as required by fixture creation and cleanup, but no UPDATE or TRUNCATE privileges. It has no CREATE privilege on `public`. No grants or function definitions were changed.

## Follow-up — signed-session regression coverage and CI verification

- Added source-level regression assertions in `tests/device-auth-contract.test.ts` for both Worker and Express signed-device authentication paths. The assertions cover persisted session lookup, revoked-session rejection, database expiry enforcement, exact signed-token hash binding, active-device status, and role resolution from the current trusted-device row. These are source-contract tests; they do not replace runtime integration tests or a live Production authentication test.
- The full CI workflow passed on source commit `c56dc18c63b1b21989ba6647c1ba68b523c28cbd`: npm dependency audit, TypeScript, ESLint, full test suite, Production build, and delivery manifest/checksum verification. CI run: `47907091471`.
- GitHub Pages build and artifact upload passed on the same commit in run `47907091480`; the deploy job was skipped by the existing release gate. The current main HEAD subsequently advanced to `628ef326d0b83a876f4d383cfcf678b1a0cc7151` through the automated delivery-manifest/checksum refresh only.
- No Production database ACL, MFA setting, Worker secret/binding, route, deployment, or traffic allocation was changed. The legacy authenticated SECURITY DEFINER RPC warning and MFA decision remain release blockers.


## Worker rate-limit source and rollout recheck — 2026-12-08

A read-only Cloudflare API inventory confirms the active deployment split remains **Worker v35: 1%; Worker v30: 99%**. No traffic allocation was changed.

The repository source snapshot at commit `68d5a1c3c6c2fdd48c6c2aa1a3b2d7817e0c6eda` (2026-12-05 23:06:40 UTC), immediately preceding the v30 upload timestamp (2026-12-05 23:07:44 UTC), contains an isolate-local `authAttempts` Map and falls back to `checkAuthRateLimit(key)` whenever the Supabase persistent limiter is unavailable. The v30 Cloudflare version metadata has no source commit SHA annotation, so the timestamp association is strong provenance evidence but not a cryptographic source-to-version proof. Do not treat it as a byte-for-byte verified mapping.

A read-only fetch of the currently uploaded Worker source (v35 candidate source) confirms the newer implementation returns `null` on persistent limiter failure and explicitly returns HTTP 503 `AUTH_RATE_LIMIT_STORE_UNAVAILABLE` for workspace setup, password login and device login. The current `main` source has the same fail-closed behavior and no local `authAttempts` fallback. The v35 version metadata confirms it has the same Supabase secret binding name as the deployed service; this does not establish that its Preview environment is isolated. The previously documented Preview inheritance risk remains; do not run auth/mutation/restore smoke tests against that Preview.

Added regression assertions in `tests/device-auth-contract.test.ts` to prevent reintroduction of Worker-local auth counters and require explicit fail-closed handling. Commit: `662339fc2dcaf41a85e08fecc233e346c7e61af7`. CI for this new test commit has not yet been verified at the time of this note.

**Release implication:** the known weak fallback is still served by the 99% v30 allocation unless and until the owner approves a safe rollout of a fully validated fail-closed version. This is not authorization to change traffic. Required before rollout: isolated staging verification of limiter outage behavior, full device/auth compatibility, Preview isolation or a separate staging Worker, monitoring, rollback readiness and explicit owner approval. No Production Worker, secret, route, binding, deployment, traffic split, Supabase ACL or business data was modified in this review.


## Follow-up verification and staging inventory — 2026-12-08

The regression contract in `tests/device-auth-contract.test.ts` was verified by CI run `47915308990` on commit `a141fd1686d05a5ffd2e939a090e8b69216626af`. The stronger runtime integration assertions in `tests/cloudflare-worker-accounting.test.ts` were then added in commit `678b09480529a84274ac5a2416507e3035d798b9`; CI run `47915760201` passed the dependency audit, TypeScript, ESLint, full test suite, Production build, manifest refresh and SHA-256 verification. The tests inject HTTP, network, malformed JSON and invalid limiter responses and assert 503, no `Set-Cookie`, and no subsequent trusted-device/session reads or writes. Pages run `47915760331` built and uploaded its artifact; deployment remained skipped by the existing approval gate. The CI manifest refresh advanced `main` to `07134ce595dc3654f50d42384b53096382631db3` (manifest/checksum files only).

A read-only inventory of connected infrastructure found one Supabase project (the Billion Production project), its existing Supabase preview branch, and two Cloudflare Worker scripts: `holoo-apex-api` and the narrow `billion-validation-worker`. There is no dedicated isolated staging Supabase project or staging device-auth Worker. The validation Worker is not an auth staging environment and must not be used as a substitute. Creating a Supabase staging project or branch can incur cost and requires owner/org cost approval; no such approval has been provided. A separate staging Worker and staging-only secrets/credentials are also required. Accordingly, the real staging acceptance matrix remains blocked and has not been claimed complete.

Read-only Production catalog inspection of `public.holoo_check_and_increment_rate_limit(text,integer,integer)` confirms SECURITY DEFINER, pinned `search_path=pg_catalog, public, pg_temp`, EXECUTE denied to `anon` and `authenticated`, EXECUTE granted to `service_role`, input validation, bounded parameters and row-level locking with `SELECT ... FOR UPDATE`. This is a catalog review only; no Production SQL mutation or synthetic rate-limit attempt was performed. The IP-keyed limiter's distributed-IP evasion limitation remains.

No Production Worker, secret, route, binding, deployment, traffic allocation, Supabase ACL, schema or business data was changed. Do not run auth/mutation/restore checks against Production Worker Preview; it is still not proven isolated.


## Production RLS and table-ACL reconciliation — 2026-12-08 (read-only)

Fresh catalog queries show 42/42 public base tables have RLS enabled (zero public base tables with RLS disabled). There are 47 public RLS policies: five SELECT policies on the five Billion company/member/device/operation-log/records tables, plus write/deny policies. The policy catalog includes member-scoped SELECT predicates, role-aware `billion_can_write_record(...)` predicates, device-self update and operation-log insert policies, and explicit false-deny policies for the Holoo server-owned tables.

Crucially, the live `authenticated` table ACL is still SELECT-only on exactly those five Billion tables: `billion_companies`, `billion_company_devices`, `billion_company_members`, `billion_operation_log`, and `billion_records`. No direct INSERT/UPDATE/DELETE/TRUNCATE table privilege is granted to `authenticated`. Therefore the corresponding write RLS policies do not independently authorize browser-role DML without a table grant; they are not evidence of direct client write access. Current supported write paths remain the service-role Worker RPCs. The legacy five-argument `billion_apply_record_batch(uuid,jsonb,text,uuid,timestamptz)` remains the single SECURITY DEFINER public function with `authenticated` EXECUTE in the current inventory; its compatibility status is still unresolved and must not be revoked without owner approval. Fresh count: 35 public SECURITY DEFINER functions, all 35 have pinned search_path; zero unpinned; zero anon-executable; one authenticated-executable.

This refines the earlier ACL summary and is not a new finding of direct client table writes. No ACL, policy, RLS setting, function grant, schema or data was changed. The live catalog is consistent with the previously documented least-privilege model apart from the legacy RPC exception.


## Table-trigger and DDL event-trigger inventory — 2026-12-08 (read-only)

- Live public schema: 17 non-internal table triggers backed by 12 distinct trigger functions. All 12 have an explicit function-level search_path; one trigger function is SECURITY DEFINER with `pg_catalog, public, pg_temp` pinned, and the other 11 are SECURITY INVOKER. Four invoker trigger functions use `search_path=public`; schema CREATE is denied to anon, authenticated and PUBLIC, so untrusted clients cannot shadow objects there through schema creation.
- Seven enabled DDL event triggers exist. The Billion-specific `ensure_rls` event trigger invokes SECURITY DEFINER `public.rls_auto_enable()`, pinned to `pg_catalog`; it enables RLS for new public tables. The six other enabled event triggers are Supabase-managed extension/PostgREST hooks with empty search_path configurations.
- Read-only definitions were checked for the app-owned balanced-voucher guard, inventory validator, immutable audit/ledger guards, trusted-device-label guard, accounting change-feed capture and posted-voucher-to-ledger capture. The corresponding app-owned migration sources are present in the repository. This is a bounded trigger inventory, not a complete schema dump/diff.
- The current evidence does not justify a Production DDL change. No trigger, function, event trigger, schema, ACL or data was changed.
