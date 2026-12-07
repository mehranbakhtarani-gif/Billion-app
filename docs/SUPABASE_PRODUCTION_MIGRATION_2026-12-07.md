# Billion.co — Production Supabase migration execution record (2026-12-07)

## Scope and authorization
The user explicitly instructed that the candidate migration be executed against the existing primary Supabase project rather than creating a development branch. No Supabase branch was created.

Project: `Billion`  
Project ref: `pnzxxdaxvjfacztussxl`  
Region: `eu-west-1`  
Database: PostgreSQL 17  
Migration: `20261207000200_holoo_apex_ledger_truncate_guard.sql`  
Migration history version recorded: `20261207120214` (`holoo_apex_ledger_truncate_guard`)

## Execution result
Supabase `apply_migration` returned `success: true`. The migration ran its preflight and completed the following DDL:

- Extended `holoo_apex_reject_ledger_mutation()` to reject TRUNCATE.
- Added statement-level TRUNCATE guards to `holoo_apex_ledger_journals` and `holoo_apex_ledger_lines`.
- Added UPDATE/DELETE row guards and a TRUNCATE statement guard to `holoo_apex_audit_log`.
- Revoked UPDATE, DELETE and TRUNCATE on all three tables from PUBLIC, anon, authenticated and service_role; INSERT/SELECT paths were not revoked by this migration.
- Normalized the function-level search_path of the 14 preflight-verified service-only SECURITY DEFINER functions to `pg_catalog, public, pg_temp`.

## Post-migration verification
A read-only catalog query after migration confirmed:

- All six relevant immutable-ledger/audit triggers are present and enabled (`tgenabled = O`): existing row-level ledger triggers plus new ledger TRUNCATE triggers, and the two new audit-log triggers.
- For each of the three protected tables, UPDATE/DELETE/TRUNCATE privileges are false for PUBLIC, anon, authenticated and service_role (36 privilege checks; all false).
- All 14 target SECURITY DEFINER functions now report `search_path=pg_catalog, public, pg_temp`.
- Supabase migration history contains the new entry `20261207120214 / holoo_apex_ledger_truncate_guard`.

## Remaining verification and limitations
- No UPDATE, DELETE or TRUNCATE attempt was executed against production rows. The migration's triggers and ACLs were verified structurally; destructive negative DML tests should run in an isolated database or disposable transaction harness, not against production tables.
- No live accounting rows were selected or modified by this execution.
- Supabase Security Advisor still reports one warning for the authenticated-executable device-aware `public.billion_apply_record_batch(uuid,jsonb,text,uuid,timestamptz)` SECURITY DEFINER RPC. It was intentionally left unchanged; authorization negative tests and review of the RPC-only write contract remain open.
- The migration history/source drift remains unresolved: this forward remediation does not reconstruct the missing historical DDL or make a clean-room database replay-complete.
- This change does not close the production Cloudflare Worker v30 source drift or authorize a production release.

## Decision
Migration applied successfully to the primary database and post-application catalog verification passed. Do not mark the application production-ready. Continue with non-destructive authorization checks, RPC smoke tests that do not mutate financial data, and recovery of authoritative historical migration sources.
