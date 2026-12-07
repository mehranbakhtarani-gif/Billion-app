# Performance and Reliability Acceptance Plan — 2026-12-07

## Scope and evidence already present

The repository has a deterministic synthetic accounting stress suite in `tests/qa-stress-security-inventory.test.ts`. It builds a dataset containing 25,001 vouchers (50,003 accounting lines), 10,000 invoices, 2,500 products, and 1,000+ parties. It checks:

- Trial balance equality and zero debit/credit discrepancy.
- Income statement and balance sheet consistency.
- Party balance aggregation.
- Full audit-engine execution across the large dataset.
- Pending-approval risk scoring.
- Persian fuzzy search over 2,500 products.

The suite currently enforces local execution budgets for these functions. These are synthetic in-process CPU checks; they do not measure database latency, network throughput, multi-tenant contention, browser rendering under real data, or infrastructure capacity.

The current normalized sync client uses cursor-based record pages (maximum 200 records per page), a change feed (maximum 500 events per request), and atomic mutation batches. The client also bounds one atomic transaction request and preserves the same operation ID when a network outcome is ambiguous. These controls reduce unbounded request sizes but do not by themselves establish throughput or recovery capacity.

Browser smoke evidence is recorded in `docs/SIX_WORKSTREAM_AUDIT_STATUS_2026-12-07.md`: Chromium, Firefox, and WebKit automation passed on the recorded source checkpoint. Physical-device acceptance and assistive-technology testing remain separate requirements.

## Reproducible engineering checks

Run from the repository root:

1. `npm test` — full deterministic test suite, including the 25k-voucher synthetic stress suite.
2. `npm run build` — production bundle generation.
3. `npm run lint` — TypeScript check.
4. `npm run lint:eslint` — ESLint checks for the configured Worker and config files.
5. GitHub Actions Browser QA — Chromium, Firefox, WebKit and responsive smoke workflow.

Capture the exact commit SHA, workflow run IDs, runner environment, and the timing lines emitted by the stress suite. Do not compare raw timings from different runner classes as if they were equivalent.

## Staging-only load and recovery acceptance

The following work is still required before a performance/reliability release sign-off:

- Run database-backed tests against a dedicated staging Supabase project with synthetic tenant/device identities and non-production data only.
- Exercise at least three concurrently active devices in one synthetic workspace while another workspace is active, and verify tenant isolation.
- Test paginated initial sync, incremental change-feed catch-up, duplicate/idempotent operation replay, stale-version conflicts, and interrupted network recovery.
- Test large-ledger reads and writes at progressively increasing record counts; record p50/p95/p99 latency, error rate, request size, database CPU/IO, and memory.
- Simulate client restart and browser tab closure during an interrupted sync; verify that acknowledged changes remain durable and unacknowledged local mutations are not silently discarded.
- Restore a staging snapshot into an isolated staging workspace, verify record counts and financial invariants, and record the recovery point and recovery time.
- Repeat on representative physical Android, iOS, and Windows hardware, including constrained memory/network conditions.

## Safety boundaries

- Never use Production for load, stress, fault-injection, restore, or destructive recovery tests.
- Do not use the Cloudflare Worker Production Preview for authentication or mutation testing while it inherits Production service-role credentials.
- Do not change Production traffic allocation, Worker bindings/secrets, routes, or deployments as part of this acceptance plan.
- Use only synthetic staging records; do not copy real customer or financial data into load-test fixtures.
- A passing unit stress suite or CI build is not a production-capacity certification.

## Exit criteria

This workstream is not complete until staging load/recovery results are attached to a specific commit and environment, all observed data-integrity failures are resolved, target-hardware browser acceptance is recorded, and the owner approves explicit latency/throughput and recovery objectives. Numeric service-level targets must be agreed before the staging run; they are intentionally not invented in this plan.
