# Permanent voucher ledger integration — investigation and repair plan

Status: investigation complete; implementation and live migration not yet approved.

## Confirmed live-state findings

- The normalized accounting write path is `holoo_apply_accounting_batch` / `holoo_apply_accounting_record_mutation`. These functions write `holoo_apex_records`; the AFTER trigger on that table writes only to `holoo_apex_change_events`.
- The normalized change feed is not the event stream consumed by the ledger.
- The immutable ledger writer is currently driven by the deferred constraint trigger `holoo_apex_capture_posted_voucher_to_ledger` on `holoo_apex_events`.
- The legacy event-batch RPC `holoo_apex_apply_event_batch` writes `holoo_apex_events`, but the current `server.ts`, `worker/index.js`, and `src/lib/dualCloudSync.ts` path inspected here calls the normalized record/batch RPCs and does not call that legacy event RPC.
- Therefore, a permanent voucher can be accepted and stored in normalized records without invoking the ledger capture trigger. Adding a simple trigger to `holoo_apex_records` is not a safe repair: invoice posting validation expects a complete transaction containing invoice and product before/after snapshots, and FIFO verification uses those snapshots.
- Current live audit: 6 permanent vouchers are balanced at both header and line level; 4 are linked bidirectionally to invoices (1 purchase and 3 sales); 1 opening and 1 payroll voucher are standalone. Aggregate debit and credit are each 242,347,600,000 IRR. Normalized ledger journal and line tables are both empty.
- No live data was changed during this investigation.

## Repair approach

1. Keep the existing immutable ledger tables and current record change-feed behavior.
2. Do not attach a generic row-level trigger that posts directly from a voucher record.
3. Build a transaction-aware database adapter for the normalized batch RPC. It must capture locked before-images for all affected records, the final after-images, and the complete set of related invoice/product/voucher records in the same transaction.
4. Reuse the existing server-side posting validations (including invoice settlement, account-line reconciliation, and FIFO replay) through a factored helper that accepts the complete normalized transaction context. Do not trust client-supplied debit/credit totals or FIFO snapshots without server recomputation.
5. Insert the immutable journal header and lines atomically with the record batch, with idempotency tied to the existing operation ledger. Preserve the existing legacy event ingestion path without creating duplicate postings.
6. Add contract tests for standalone opening/payroll vouchers, purchase and sale invoices, FIFO-linked products, retries, updates/deletes of permanent vouchers, and rollback on invalid postings.
7. Backfill only after a separately reviewed, read-only reconciliation identifies each eligible voucher, proves its line totals and source links, and confirms that no journal already exists. Backfill must be idempotent and must not rewrite or delete source vouchers, invoices, or audit history.

## Required verification before a live migration

- Reconcile the complete live definitions and dependencies of the legacy event tables/functions against tracked migrations; the inspected repository migration directory does not currently contain the full legacy event/ledger schema source.
- Verify all columns, constraints, indexes, foreign keys, RLS/grants, trigger timing, and function execute privileges for the live ledger objects.
- Run the new migration against a disposable database seeded with representative opening, payroll, sale, purchase, and FIFO cases.
- Prove retry idempotency and transaction rollback behavior.
- Present the exact migration SQL, explicit backfill scope, expected row counts/totals, and rollback/disable procedure for user approval before touching the live database.

## Safety boundary

This branch is for source and test preparation only. No live Supabase DDL, DML, backfill, or ledger posting is authorized by this document.
