# Six-workstream audit status — 2026-12-07

## Decision

**Overall release decision: NOT PRODUCTION READY.** The six workstreams have been advanced as far as can be safely verified through repository, CI, Supabase, and Cloudflare access. This is not a production approval. Physical-device testing, browser QA, statutory-accounting sign-off, and the migration-lineage reconciliation still require external evidence or human review.

All repository changes in this audit are applied directly to `main`. The Production Worker rollout was not changed and remains v35 at 1% / v30 at 99%. No production accounting records were read for test fixtures, modified, or deleted.

## Workstream status

| # | Workstream | Verified completed | Remaining gate |
|---|---|---|---|
| 1 | Accounting and architecture | Existing accounting engine, integer-safe monetary boundaries, ledger guards, append-only audit controls, sync/restore regression coverage, and synthetic restore isolation are present. | Full ledger-to-report reconciliation, statutory payroll/tax sign-off by fiscal year, voucher concurrency/reversal and fiscal-close acceptance against approved accounting fixtures. No professional statutory opinion is implied. |
| 2 | Security and data integrity | 42/42 public tables had RLS enabled at the prior verified catalog check; the isolated synthetic Worker → Edge Function → restricted RPC path passed six checks; one-time token replay was rejected; synthetic rows and tokens are zero after cleanup. Worker CSRF and cross-workspace backup-delete regression tests are present. | One Supabase Security Advisor warning remains on `public.billion_apply_record_batch(...)`: authenticated EXECUTE on SECURITY DEFINER. Function body checks `auth.uid()`, company membership, active device enrollment and record-level RBAC; manual security-owner review is still required. Live setup/login/RBAC/restore tests on the production Worker remain intentionally unrun. |
| 3 | Performance and reliability | Synthetic restore-event foreign-key index was added; Supabase Performance Advisor now reports zero unindexed-FK findings. CI contains TypeScript, lint, test, build and manifest verification. | No representative cold/warm startup, dashboard, large-ledger, sync latency, memory, storage-quota, reconnect or conflict benchmarks on target hardware. Sixteen unused-index notices are informational and have not been used as grounds to drop indexes. |
| 4 | UI/UX and PWA | RTL Persian UI and PWA build are present; draft Liquid Glass PR #51 was inspected at metadata/diff level and remains unmerged. | PR #51 is based on an old base commit and explicitly lacks real-browser QA. Chrome/Edge, Firefox, Safari/iOS, Android Chrome, keyboard, contrast, reduced-motion/transparency, and responsive RTL acceptance remain open. |
| 5 | Product capabilities | Existing modules and regression coverage for sync, snapshots, restore, inventory and accounting workflows were inspected. | A complete business-owner acceptance matrix for bank reconciliation, fiscal close, approvals, permissions, tax exports, management reports and audit trails is not signed off. Any missing feature must be confirmed against real requirements before implementation. |
| 6 | Commercial release readiness | CI and Pages passed on the preceding verified main checkpoint; isolated synthetic Worker smoke passed; canary and rollback allocation were re-read without changes. | Three physical devices, live service acceptance, backup/restore drill, browser/device QA, monitoring thresholds, rollback rehearsal, legal/privacy/support decisions and final release authorization remain outstanding. |

## Migration lineage finding

The live Supabase migration history contains **63 entries**. The repository currently tracks **26 SQL migration files**. Only the newly added private synthetic validation index migration has an exact filename-version match with its live history entry; the other **62 live history versions** and **25 repository migration prefixes** do not match by exact version identifier. Some names are semantically similar, but name similarity is not proof that SQL bodies, execution order, or resulting schema are equivalent.

This is a material source-of-truth/reproducibility gap. Do not bulk-mark migrations as applied, replay the full repository migration directory against the live database, or rewrite migration history. The safe next action is to build a reviewed mapping of each live migration to its exact SQL source and resulting schema effects, using archived SQL, Git history, and catalog definitions. Until then, a clean-room database reconstruction is not certified.

## Supabase findings

- Security Advisor: one warning remains for the five-argument `public.billion_apply_record_batch` SECURITY DEFINER function.
- Performance Advisor: zero unindexed foreign-key findings after the synthetic restore-event index; 16 unused-index informational notices remain. The newly created synthetic index is naturally unused immediately after creation.
- The private `billion_validation` schema remains isolated from API roles. Synthetic fixture tables and one-time-token table were verified empty after the successful test.
- The private synthetic index migration is `20261207152712_billion_validation_restore_event_fk_indexes`; it adds only `billion_validation.restore_events(workspace_id, snapshot_id)`.

## Cloudflare and release safety

- Production Worker `holoo-apex-api` remains at v35 **1%** / v30 **99%**.
- The isolated validation Worker is retained as a script but its public workers.dev subdomain is disabled; its temporary secret was deleted.
- Supabase Edge Function JWT verification was restored to `true`.
- No Production setup/login/sync/restore POST, traffic ramp, secret rotation, or live business-data mutation was performed.

## Required closeout evidence

1. Reconcile all 63 live migration history entries to exact source SQL and a reproducible schema baseline.
2. Have the security owner review the remaining SECURITY DEFINER RPC warning and document the intended authenticated execution boundary.
3. Run accounting acceptance against approved synthetic books and have a qualified accounting/tax reviewer approve statutory parameters and reports.
4. Execute the full three-device and real-browser matrix on the intended target hardware and browsers.
5. Measure performance against agreed thresholds and document monitoring/rollback rehearsal.
6. Obtain business-owner, privacy/legal, support and release-owner sign-off.

**No percentage of Production readiness is claimed until these gates have evidence.**
