# Permanent voucher ledger integration — implementation and verification plan

Status: source implementation prepared on an isolated branch; not merged and not applied to live Supabase.

## Confirmed live-state findings

- The normalized accounting write path is `holoo_apply_accounting_batch` / `holoo_apply_accounting_record_mutation`. These functions write `holoo_apex_records`; the AFTER trigger on that table writes only to `holoo_apex_change_events`.
- The immutable ledger writer is driven by the deferred constraint trigger `holoo_apex_capture_posted_voucher_to_ledger` on `holoo_apex_events`.
- The normalized record/batch RPC path did not create rows in `holoo_apex_events`, so it never invoked the deferred ledger writer.
- Current live audit: 6 permanent vouchers are balanced at both header and line level; 4 are linked bidirectionally to invoices (1 purchase and 3 sales); 1 opening and 1 payroll voucher are standalone. Aggregate debit and credit are each 242,347,600,000 IRR. Normalized ledger journal and line tables are both empty.
- `holoo_apex_records` does not persist an actor/user column; it stores `updated_by_device`. The current authenticated API context does expose the trusted actor UID.
- No live data was changed during this investigation.

## Source implementation prepared on this branch

1. Added `supabase/migrations/202612050003_normalized_record_ledger_capture.sql`.
2. Added an AFTER trigger on normalized record writes. It emits before/after event envelopes for each changed record into `holoo_apex_events` within the same database transaction.
3. Event envelopes for a batch share the batch operation UUID as their transaction ID. Event operation IDs and per-normalized-device sequences are generated server-side; the central event counter remains the workspace-wide sequence allocator.
4. Added a private normalized-device counter table with RLS enabled and no client policies.
5. Added a trusted actor UID parameter to both normalized RPCs. The Express server and Cloudflare Worker pass the UID from their verified device-auth context; the database stores it in the event actor field.
6. Added a deferred guard requiring a linked invoice event in the same transaction whenever a normalized permanent voucher has a non-empty invoice reference. The existing deferred ledger writer remains the only component that inserts immutable journal headers and lines.
7. Revoked the old RPC overloads that do not carry trusted actor identity. The new overloads are service_role-only.
8. Added static API-contract tests for the event bridge and actor propagation.
9. No backfill is included. Existing vouchers, invoices, audit history, and ledger rows are not rewritten or deleted.

## Important verification blockers

- The live Supabase migration ledger confirms these foundational migrations were applied, but no matching SQL files are present in the repository's tracked `supabase/migrations` directory: `20261123194915 holoo_apex_event_engine_foundation`, `20261123200919 holoo_apex_pull_complete_transactions`, `20261123202540 holoo_apex_sequence_conflict_resolution`, `20261123202731 holoo_apex_sequence_resolution_retry_safety`, `20261123202959` and `20261123203020 holoo_apex_keep_local_conflict_audit`, `20261123205907` and `20261123205927 holoo_apex_normalized_ledger`, `20261123205958 holoo_apex_ledger_read_api`, `20261123210620 holoo_apex_server_invoice_posting_validation`, `20261123210712 holoo_apex_fifo_source_cost_verification`, `20261123210927 holoo_apex_fifo_receipt_layer_verification`, `20261123211613 holoo_apex_purchase_return_fifo_carrying_value_guard`, `20261123212308 holoo_apex_fifo_full_replay_validation`, and `20261123225756 holoo_apex_event_idempotency_identity`. The migration ledger contains names and versions, not the original SQL bodies. The new migration depends on objects present in the current live database but not reproducibly provisioned by the tracked migration history.
- The normal GitHub CI workflow checks TypeScript, ESLint, tests, build, and delivery checksums; it does not apply migrations to a disposable PostgreSQL/Supabase instance. Static SQL string checks are not a substitute for executing this migration.
- Before merge or live application, restore/reconcile the missing legacy schema migrations, then run the new migration against a disposable database seeded with standalone opening/payroll vouchers and linked sale/purchase invoices with FIFO product snapshots.
- Verify that a linked voucher batch containing its invoice and affected product records passes, while a linked voucher without its invoice event fails and rolls back all normalized writes.
- Verify idempotent replay, concurrent sequence allocation, actor attribution, and rollback on invalid postings.
- After forward posting is verified, prepare a separate read-only reconciliation and explicit idempotent backfill plan for the six existing permanent vouchers. Do not backfill until the user separately approves the exact SQL and expected row counts/totals.

## Safety boundary

This branch is source preparation only. No live Supabase DDL, DML, backfill, or ledger posting has been executed. Do not apply the migration until its exact SQL, prerequisites, test evidence, expected effects, and rollback/disable procedure have been reviewed and the user explicitly approves the live database change.


### Physical deletion protection

The bridge migration also installs a BEFORE DELETE guard on normalized records. It rejects physical deletion of any voucher whose stored status is permanent, including privileged SQL paths that bypass the application's soft-delete RPC. The PostgreSQL smoke fixture verifies the row remains present after a rejected physical DELETE. This complements the UPDATE/soft-delete immutability guard; corrections must use a separate reversal/correction voucher.

## Migration-history reconciliation — read-only inventory

Inventory source: the connected live Supabase migration ledger, PostgreSQL catalogs, and the tracked migration directory on this branch. No catalog writes or migration operations were performed.

### Applied migration ledger versus tracked SQL

The live ledger reports 44 applied versions. The tracked directory contains 20 SQL files. A matching timestamp/name pattern is not proof that the SQL bodies are identical; therefore this mapping distinguishes likely lineage from verified historical equivalence.

| Applied live version / migration | Tracked counterpart | Assessment |
|---|---|---|
| 20261123001513 `billion_core_schema_secure_enrollment` | none | Original SQL absent; foundational schema and enrollment provenance need recovery |
| 20261123001517 `billion_inventory_lots_fifo_records` | none | Original FIFO-lot schema migration absent |
| 20261123001518 `billion_device_aware_operation_log` | none | Original operation-log migration absent |
| 20261123001546 `billion_harden_enrollment_rpc` | none | Original enrollment RPC hardening migration absent |
| 20261123001607 `billion_invoker_rls_accounting_writes` | none | Original invoker/RLS migration absent |
| 20261123021751 `add_holoo_apex_device_pairing` | none | Original pairing migration absent |
| 20261123194915 `holoo_apex_event_engine_foundation` | none | Original event-engine foundation absent |
| 20261123200919 `holoo_apex_pull_complete_transactions` | none | Original transaction-pull migration absent |
| 20261123202540 `holoo_apex_sequence_conflict_resolution` | none | Original conflict-resolution migration absent |
| 20261123202731 `holoo_apex_sequence_resolution_retry_safety` | none | Original retry-safety migration absent |
| 20261123202959 `holoo_apex_keep_local_conflict_audit` | none | Original conflict-audit migration absent |
| 20261123203020 `holoo_apex_keep_local_conflict_audit` | none | Second applied version has no tracked SQL counterpart |
| 20261123203737 `holoo_apex_document_number_leases` | none | Original document-lease migration absent |
| 20261123205318 `holoo_apex_fifo_layer_validation` | none | Original FIFO validation migration absent |
| 20261123205907 `holoo_apex_normalized_ledger` | none | Original normalized-ledger migration absent |
| 20261123205927 `holoo_apex_normalized_ledger` | none | Second applied normalized-ledger version absent |
| 20261123205958 `holoo_apex_ledger_read_api` | none | Original ledger read API migration absent |
| 20261123210620 `holoo_apex_server_invoice_posting_validation` | none | Original server-side posting validation absent |
| 20261123210712 `holoo_apex_fifo_source_cost_verification` | none | Original FIFO source-cost verification absent |
| 20261123210927 `holoo_apex_fifo_receipt_layer_verification` | none | Original receipt-layer verification absent |
| 20261123211613 `holoo_apex_purchase_return_fifo_carrying_value_guard` | none | Original purchase-return carrying-value guard absent |
| 20261123212308 `holoo_apex_fifo_full_replay_validation` | none | Original full FIFO replay validation absent |
| 20261123223813 `holoo_apex_device_pairing_registry` | none | Original pairing-registry migration absent |
| 20261123225756 `holoo_apex_event_idempotency_identity` | none | Original event-idempotency migration absent |
| 20261129214027 `device_bound_authentication` | candidate: `202611300011_secure_device_auth_sessions_and_ratelimit.sql` | Later tracked security migration may contain overlapping final state; historical equivalence unproven |
| 20261129222523 `holoo_apex_accounting_records_and_voucher_counters` | `202611300001_accounting_records_and_voucher_counters.sql` | Strong lineage/name match; not byte-verified against original |
| 20261129222525 `holoo_apex_accounting_operation_idempotency` | `202611300002_accounting_operation_idempotency.sql` | Strong lineage/name match; not byte-verified |
| 20261129222527 `holoo_apex_idempotent_accounting_record_mutations` | `202611300003_idempotent_accounting_record_mutations.sql` | Strong lineage/name match; not byte-verified |
| 20261129222529 `holoo_apex_atomic_accounting_business_batches` | `202611300004_atomic_accounting_business_batches.sql` | Strong lineage/name match; not byte-verified |
| 20261129222645 `holoo_apex_durable_accounting_change_feed` | `202611300005_durable_accounting_change_feed.sql` | Strong lineage/name match; not byte-verified |
| 20261129232726 `holoo_apex_workspace_extensions` | `202611300006_workspace_extensions.sql` | Strong lineage/name match; not byte-verified |
| 20261129233139 `workspace_extensions_optimistic_concurrency` | `202611300007_workspace_extensions_optimistic_concurrency.sql` | Strong lineage/name match; not byte-verified |
| 20261130083258 `workspace_device_presence` | `202611300008_workspace_device_presence.sql` | Strong lineage/name match; not byte-verified |
| 20261130084514 `workspace_snapshots` | `202611300009_workspace_snapshots.sql` | Strong lineage/name match; not byte-verified |
| 20261201060302 `202611300010_enterprise_tenant_rls_and_balance_guards` | `202611300010_enterprise_tenant_rls_and_balance_guards.sql` | Strong lineage/name match; not byte-verified |
| 20261201060307 `202611300011_secure_device_auth_sessions_and_ratelimit` | `202611300011_secure_device_auth_sessions_and_ratelimit.sql` | Strong lineage/name match; not byte-verified |
| 20261201060312 `202611300012_hardening_rls_fk_indexes_and_integer_balance` | `202611300012_hardening_rls_fk_indexes_and_integer_balance.sql` | Strong lineage/name match; not byte-verified |
| 20261201060651 `202612010013_advisor_fk_indexes_and_deny_policy` | candidate: tracked `202611300012` / later hardening files | No exact timestamped file; inspect final indexes/policies before declaring equivalent |
| 20261201061513 `202612010014_server_side_invoice_return_integrity` | candidate: `202611300014_device_rbac_and_inventory_guards.sql` | Potentially superseded/combined; exact body absent |
| 20261201063029 `202612010015_server_side_nonnegative_inventory` | candidate: `202611300014_device_rbac_and_inventory_guards.sql` | Potentially superseded/combined; exact body absent |
| 20261201143144 `trusted_device_enrollment_codes` | candidate: `202611300015_secure_enrollment_grants_and_admin_guard.sql` | Related final-state objects exist; original SQL is not present |
| 20261203131214 `immutable_audit_logs` | `202611300016_immutable_audit_logs.sql` | Strong lineage match; not byte-verified |
| 20261205153739 `device_rbac_enrollment_reconciliation` | `202612050001_device_rbac_enrollment_reconciliation.sql` | Exact semantic lineage; applied migration body still not stored in ledger |
| 20261205160055 `fix_trusted_device_trigger_search_path` | `202612050002_fix_trusted_device_trigger_search_path.sql` | Exact semantic lineage; applied migration body still not stored in ledger |

The new `202612050003_normalized_record_ledger_capture.sql` is branch-only and is not in the live migration ledger. The migration ledger stores version/name metadata, not the original SQL text. It cannot establish that a tracked file is byte-identical to an applied migration.

### Live catalog inventory

Read-only PostgreSQL catalog inspection confirmed:

- 32 tables with the `holoo_apex_` prefix; all 32 have RLS enabled.
- 31 RLS policies across those tables.
- 9 non-internal triggers on the inventoried tables, including the deferred `holoo_apex_capture_posted_voucher_to_ledger` trigger on `holoo_apex_events`, immutable-ledger triggers on journal and line tables, and accounting-record validation/change-feed triggers.
- 7 public event/ledger-related functions were identified, including `holoo_apex_apply_event_batch`, `holoo_apex_capture_posted_voucher_to_ledger`, `holoo_apex_pull_events`, and `holoo_apex_read_ledger`.
- Installed extensions include `pgcrypto`, `uuid-ossp`, `plpgsql`, `pg_stat_statements`, and `supabase_vault`.
- The live catalog confirms that the event engine, normalized ledger tables, FIFO-related validation functions, and immutable-ledger triggers exist in production. Their presence does not restore the missing historical SQL source files.

### Reproducibility conclusion and next test gate

The tracked migrations are not currently a complete, independently replayable representation of the live database's historical migration path. The strongest filename/lineage matches are the accounting-record, idempotency, batch, change-feed, workspace, and later security migrations; the early event-engine, device-sync/conflict, document-lease, normalized-ledger, and FIFO validation SQL bodies remain absent.

Do not fabricate historical migration bodies or mark a candidate as exact based only on object names. The safe next step is to construct a separately labelled disposable baseline from a complete catalog export (tables, types, sequences, constraints, indexes, functions, triggers, RLS policies, grants, and extension prerequisites), then run the production ledger writer and FIFO scenarios against that baseline. This would validate the current schema behavior; it would not retroactively recreate the original migration history. Until that baseline and the full sales, purchase, sale-return, purchase-return, FIFO, replay/idempotency, and atomic-rollback tests pass, PR #28 remains Draft and no live migration/backfill is authorized.

### Disposable production ledger-writer verification

A second, isolated PostgreSQL 17 database now exercises the current production `holoo_apex_capture_posted_voucher_to_ledger()` function body retrieved read-only from the live catalog. The new fixture applies the branch migration and installs that production trigger body; it does not pretend to replay the missing historical migrations.

The new smoke test passed and verified seven posted journals and twenty balanced ledger lines: six event-envelope cases plus one end-to-end normalized-record bridge sale.
- Standalone opening voucher.
- Sale invoice consuming two FIFO layers in oldest-first order, with COGS derived from source-layer costs.
- Purchase receipt with a verified receipt layer and computed unit cost.
- Sale return with inventory receipt valued from the unit-cost snapshot.
- Purchase return constrained to its lot and FIFO carrying value.
- Waste posting valued from FIFO allocations.
- Atomic rollback when a sale batch omits the required product event; neither the event batch nor a ledger journal survives.

The PostgreSQL 17 workflow completed successfully on commit `1f80b217dd0050c021c3d320d3f9a1aca561c375` (run 47545600728). The standard CI workflow also completed successfully on the same commit (run 47545600729): dependency audit, TypeScript, ESLint, test suite, production build, and delivery manifest/checksum verification all passed.

Scope limitation: these are targeted disposable behavior fixtures built around the production ledger trigger and the bridge migration, not a byte-for-byte replay of all 44 historical migration versions, and not a live API/device-auth integration test. The complete historical schema provenance gap remains open.

A final read-only production count after these tests still shows 132 normalized records, 6 undeleted permanent vouchers, 195 change-feed events, 0 ledger events, 0 ledger journals, and 0 ledger lines. The disposable tests do not connect to or mutate the live database.

