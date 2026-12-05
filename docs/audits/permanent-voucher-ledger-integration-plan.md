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
