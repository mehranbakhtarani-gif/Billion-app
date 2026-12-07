# Supabase migration lineage reconciliation — 2026-12-07

## Result

The primary Supabase project's `supabase_migrations.schema_migrations` table contains 63 ordered migration records and 63 stored SQL statements (503,157 SQL characters). A read-only export of those exact statements is preserved in [`supabase/migration-history/live-history-2026-12-07.json`](../supabase/migration-history/live-history-2026-12-07.json).

The current repository has 27 SQL files in `supabase/migrations/`. Normalized SQL comparison (comments and formatting ignored) found 18 exact matches and 9 current files that are changed, consolidated, or superseded. The other 45 live history entries do not have a one-to-one exact source file in the current migration directory.

A clean-room replay exposed one additional pre-history dependency: the first live migration revokes access to `public.rls_auto_enable()`, and Production has an enabled `ensure_rls` DDL event trigger bound to that function. Neither object is present in the 63-row migration history. Their live function definition, pinned `pg_catalog` search path, owner, ACL, and enabled event-trigger behavior were inspected read-only. The replay therefore includes one explicit bootstrap migration, version `20261123001512`, before the 63 recorded migrations.

No production migration history was edited, no migration was marked as applied, and no production DDL was run for this reconciliation.

## Exact source matches

| Current repository file | Live migration version |
|---|---:|
| `202611300001_accounting_records_and_voucher_counters.sql` | `20261129222523` |
| `202611300002_accounting_operation_idempotency.sql` | `20261129222525` |
| `202611300003_idempotent_accounting_record_mutations.sql` | `20261129222527` |
| `202611300004_atomic_accounting_business_batches.sql` | `20261129222529` |
| `202611300005_durable_accounting_change_feed.sql` | `20261129222645` |
| `202611300008_workspace_device_presence.sql` | `20261130083258` |
| `202611300009_workspace_snapshots.sql` | `20261130084514` |
| `202611300011_secure_device_auth_sessions_and_ratelimit.sql` | `20261201060307` |
| `202611300016_immutable_audit_logs.sql` | `20261203131214` |
| `202612050001_device_rbac_enrollment_reconciliation.sql` | `20261205153739` |
| `202612050002_fix_trusted_device_trigger_search_path.sql` | `20261205160055` |
| `202612050003_harden_service_only_enrollment_and_trigger_function_acl.sql` | `20261205181103` |
| `20261205203000_atomic_cloud_snapshots.sql` | `20261205203000` |
| `20261205221804_verify_cloud_snapshot_integrity.sql` | `20261205221804` |
| `20261207000200_holoo_apex_ledger_truncate_guard.sql` | `20261207120214` |
| `20261207144208_billion_private_synthetic_validation_schema.sql` | `20261207144208` |
| `20261207152712_billion_validation_restore_event_fk_indexes.sql` | `20261207152712` |
| `20261207180000_billion_validation_one_time_token.sql` | `20261207150422` |

The repository filename is not the authoritative migration version. For replay, use the 14-digit version recorded by Supabase.

## Non-exact or overlapping current files

| Current file | Live history candidate | Finding |
|---|---|---|
| `202611300006_workspace_extensions.sql` | `20261129232726` — `holoo_apex_workspace_extensions` | Same migration family; SQL differs slightly. |
| `202611300007_workspace_extensions_optimistic_concurrency.sql` | `20261129233139` — `workspace_extensions_optimistic_concurrency` | Same migration family; SQL differs slightly. |
| `202611300010_enterprise_tenant_rls_and_balance_guards.sql` | `20261201060302` | Same recorded name; current SQL differs materially. |
| `202611300012_hardening_rls_fk_indexes_and_integer_balance.sql` | `20261201060312` | Same recorded name; current SQL differs materially. |
| `202611300013_voucher_header_sum_and_audit_hardening.sql` | No exact one-to-one match | Must not be replayed as a new migration without mapping its effects to the live chain. |
| `202611300014_device_rbac_and_inventory_guards.sql` | Overlaps `20261205153739` and later RBAC history | Older/partial source; not a separate exact live migration. |
| `202611300015_secure_enrollment_grants_and_admin_guard.sql` | Consolidated into `20261205153739` | Do not replay in addition to the authoritative reconciliation migration. |
| `202612030001_sync_atomic_accounting_batch_with_live_definition.sql` | Consolidated into `20261205153739` | Earlier parity draft; the live history contains the later combined function definition. |
| `20261207170000_billion_validation_worker_rpc.sql` | `20261207150054` — `billion_validation_worker_rpc` | Same migration name, but current file is not byte/normalized-SQL identical to the applied statement. |

These files remain untouched in the tracked working directory. Do not copy them into a replay set alongside the 63 authoritative statements: doing so could duplicate DDL, triggers, policies, or function replacements.

## Reconstructing the authoritative replay set

Run:

```bash
node scripts/reconstruct-supabase-migrations.mjs
```

The script writes 64 files under `supabase/replay/supabase/migrations/`: one pre-history RLS event-trigger bootstrap followed by the 63 exact live version/name/SQL entries. It refuses to overwrite the tracked `supabase/migrations/` directory and refuses to write into a non-empty output directory.

The reconstruction test is part of `npm test`. A separate local-only GitHub Actions workflow runs all 64 migrations against a disposable Supabase local stack, verifies the migration list, and runs private-schema isolation plus synthetic Worker bootstrap/RBAC integration SQL. It does not link to, authenticate against, or mutate the Production project.

## Additional pre-history dependency found by replay

The first clean-room replay passed the first 62 archived migrations, then stopped at `20261207120214_holoo_apex_ledger_truncate_guard` because `public.holoo_apex_audit_log` was absent. The table is present in the legacy `supabase/schema.sql`, but its `CREATE TABLE` statement is not in the 63-row migration archive. The preceding `20261201060312` migration explicitly applies service-role-only RLS to this table when it exists, and the forward-only ledger guard migration requires it.

The replay-only pre-history bootstrap includes the exact table shape and index from `supabase/schema.sql`, in addition to the live `ensure_rls` event-trigger dependency. This does not apply the entire legacy V1 schema and does not change Production. The complete chain has since passed: GitHub Actions run `47860613100` completed successfully on 2026-12-07, applying and verifying one bootstrap plus all 63 archived migrations.

## Remaining qualification

The archive is an exact snapshot of the SQL recorded in the live migration-history table. The successful clean-room replay proves that this reconstructed chain installs in a disposable local Supabase stack; it does not prove that every out-of-band Production schema change is represented in migration history. A final Production catalog-to-source comparison and explicit reconciliation of remaining out-of-band objects are still required before certifying a complete clean-room recovery. The legacy `supabase/schema.sql` is explicitly V1 compatibility SQL and is not a substitute for this migration chain.


## Production trigger and event-trigger catalog reconciliation — 2026-12-08 (read-only)

A follow-up read-only catalog pass enumerated the live trigger layer rather than relying only on migration filenames:

- 17 non-internal table triggers are attached to public tables and resolve to 12 distinct trigger functions. All 12 functions have an explicit function-level `search_path` configuration; none has a null/unpinned configuration. One is SECURITY DEFINER and its path is pinned to `pg_catalog, public, pg_temp`; the remaining trigger functions are SECURITY INVOKER. Four invoker trigger functions use `search_path=public`; this is not an untrusted-schema-write exposure in the current ACL because `anon`, `authenticated`, and the PUBLIC pseudo-role do not have CREATE on schema public.
- Seven enabled database event triggers are present. The Billion-specific `ensure_rls` event trigger calls `public.rls_auto_enable()`, a SECURITY DEFINER function pinned to `pg_catalog`; it enables RLS for newly created public tables. The other six are Supabase-managed extension/PostgREST event triggers using empty search_path configurations.
- The current trigger inventory includes the balanced-voucher guard, inventory validator, immutable audit/ledger guards, trusted-device label guard, accounting change-feed capture and posted-voucher-to-ledger capture. Their current function definitions were inspected read-only and the repository contains corresponding migration source for the app-owned trigger families.

This is a live catalog inventory and source-presence reconciliation, not a byte-for-byte pg_dump diff of every trigger function, table, index, policy and extension object. The previously documented remaining Production catalog-to-source comparison is still open; do not certify out-of-band schema parity from this sample. No Production DDL, trigger, function, grant, event-trigger or data was changed.
