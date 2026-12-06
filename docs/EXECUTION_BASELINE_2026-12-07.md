# Billion.co — Execution Baseline (2026-12-07)

## Scope and operating rule

This execution covers all six requested workstreams: (1) accounting and architecture, (2) security and data integrity, (3) performance and reliability, (4) UI/UX and responsive/PWA behavior, (5) product capability completeness, and (6) commercial release readiness.

The requested repository target is `main`. Low-risk documentation and verified corrections may be committed directly to `main`. Financial-engine, authentication, authorization, schema, and deployment changes require targeted regression tests and environment-specific verification before being treated as complete. A green GitHub Actions run is not evidence of physical-device or live-service validation.

## Verified repository baseline

- Repository: `mehranbakhtarani-gif/Billion-app`
- Baseline main commit observed: `915bd929bbca35c44953d44971eddef878f9a42b`
- CI run #662: success on the baseline commit.
- GitHub Pages build/deploy run #202: success on the baseline commit.
- The CI job `verify` completed successfully; Pages `build` and `deploy` jobs completed successfully.
- `package.json` defines TypeScript validation, ESLint for the Worker, a large sequential regression suite, and a Vite production build.
- The current source includes exact safe-integer IRR boundaries using BigInt, AES-256-GCM encrypted backup envelopes, fail-closed trusted-device secret storage, and persistent database-backed login rate limiting that fails closed when the limiter is unavailable.

## Six-workstream execution register

| Workstream | Verified baseline | Remaining validation / action |
|---|---|---|
| Accounting and architecture | BigInt IRR boundaries, accounting engine, payroll, costing, and broad regression tests exist. | Reconcile every report against ledger entries; verify payroll/tax statutory parameters by fiscal year; test voucher sequence concurrency, reversals, year-close, inventory valuation, and rounding boundaries. |
| Security and data integrity | Source has persistent fail-closed auth rate limiting, protected device secrets, server-side RBAC/migration hardening, RLS documentation, and encrypted backups. | Confirm live Worker version and deploy the reviewed source only through a controlled release; verify live RBAC denial cases, enrollment grant replay/expiry, session revocation, RLS, restore integrity, and secret bindings. |
| Performance and reliability | IndexedDB/offline-first, outbox, conflict handling, PWA caching, and stress-test suites exist. | Capture reproducible cold/warm startup, dashboard render, large-ledger, sync latency, memory, storage-quota, reconnect, and concurrent-write measurements on target devices. |
| UI/UX and PWA | RTL Persian UI and PWA configuration exist. | Review mobile/tablet/desktop flows, accessibility, keyboard use, contrast, reduced motion, offline states, install/update prompts, and real-device layouts. Draft PR #51 is not approved for merge; inspect it independently before adoption. |
| Product capabilities | ERP modules and dashboard capabilities exist in the source. | Run a capability-by-capability acceptance matrix for bank reconciliation, period close, approval workflow, role permissions, tax exports, management reports, and audit trails; extend only where a verified gap exists. |
| Commercial release readiness | CI and Pages deployment passed for the observed baseline. | Production remains NOT APPROVED until live Worker/RBAC smoke tests, three-device E2E, offline/reconnect/conflict tests, backup/restore drills, browser/device QA, monitoring, and rollback procedures pass. |

## Explicit release blockers

1. The source Worker uses the persistent Supabase rate-limit RPC and returns 503 when the authoritative limiter is unavailable. The previously recorded deployed Worker version was v30 and had isolate-local fallback behavior. Current deployed version must be re-read from Cloudflare before any rollout; do not infer deployment from repository source.
2. Live Supabase state previously showed only one active admin device; accountant and store-clerk enrollment and physical three-device E2E remain to be verified.
3. Automated tests and successful Pages deployment do not prove live Worker, database authorization, physical-device, or restore behavior.
4. The open draft UI PR #51 must not be merged solely because it exists; inspect visual and interaction regressions and run the complete CI suite first.
5. The legacy audit documents contain historical snapshots. Use the latest migration and release-readiness notes as current-state references and update stale statements only after re-verification.

## Execution evidence policy

For every change, record the affected files, rationale, risk, test commands or GitHub Actions run, and outcome. Never claim a test, deployment, migration, backup restore, or physical-device scenario passed unless its execution evidence is available. Do not write production secrets into repository files or logs.

## Current decision

Status: **NOT PRODUCTION READY**. This baseline is a tracking and verification artifact, not a release approval. No production database migration, Cloudflare deployment, or live accounting-data mutation is authorized by this document.
