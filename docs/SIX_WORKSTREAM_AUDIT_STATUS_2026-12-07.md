# Six-workstream audit status — 2026-12-07

## Decision and progress

**Overall release decision: NOT PRODUCTION READY.**

- Estimated completion of remote engineering work (repository changes, automated tests and isolated integrations): **92%**.
- Estimated Production readiness: **65%**. This is a gate-based engineering estimate, not a measured score.
- Remaining work depends on physical devices, owner decisions, accountant/legal sign-off and official tax sandbox access. These cannot be honestly marked complete by code changes alone.

All source changes are committed directly to `main` in `mehranbakhtarani-gif/Billion-app`. Production Cloudflare routing and traffic allocation were not changed. No Production setup/login/sync/restore POST or destructive business-data test was run.

## Workstream status

| # | Workstream | Completed evidence | Remaining gate |
|---|---|---|---|
| 1 | Accounting, tax and financial controls | Integer-safe money paths, ledger guards, append-only audit controls and sync/restore regressions remain in place. 1404/1405 insurance daily ceilings and 30-day values were corrected. Payroll uses actual period days, DSK exports capped insurable base, and child allowance requires explicit per-employee eligibility. Payroll posting and statutory exports fail closed until accountant sign-off. | Qualified Iranian accountant must approve annual tax/insurance parameters, taxability of allowances, child-allowance entitlement rules, payroll file formats, fiscal close, voucher reversals and ledger/report reconciliation. |
| 2 | Security, RBAC and data integrity | 42/42 previously audited public tables had RLS enabled. Private `billion_validation` schema has FORCE RLS on six tables and no API-role grants. Local integration SQL passed bootstrap, three synthetic device roles, permission denials, batch idempotency, replay mismatch and private-schema isolation (run `47860613100`). A separate Cloudflare validation Worker → Supabase Edge Function → restricted database executor run passed scrypt reference and synthetic restore isolation (run `47862909599`). | One legacy authenticated SECURITY DEFINER RPC warning remains intentionally visible. MFA factors are zero and no app MFA challenge/aal2 flow was found. Legacy RPC compatibility and MFA policy require owner decision. |
| 3 | Performance and reliability | Playwright browser QA passed on run `47861057535` across Chromium, Firefox, WebKit, mobile/tablet/desktop viewports and three isolated browser contexts. Initial JavaScript entry was 298.9 KiB gzip against a 320 KiB budget. PWA precache is approximately 10.5 MiB. | No representative large-ledger, sync-latency, memory, storage-quota or reconnect benchmarks on target hardware. |
| 4 | UI/UX and PWA | RTL Persian PWA and responsive UI are present. Browser smoke passed application boot, uncaught-runtime checks, horizontal-overflow checks and the DOM-content-load budget. Settings includes statutory review/sign-off and encrypted backup controls. | Physical Android/iOS/Windows acceptance, keyboard/screen-reader/contrast/reduced-motion audit and detailed usability review remain open. |
| 5 | Privacy, legal and support | Internal privacy data map, legal release checklist and support incident runbook added. Manual backup exports use PBKDF2-HMAC-SHA-256 (600,000 iterations) + AES-256-GCM; legacy plaintext import requires explicit warning/confirmation. | No published privacy notice, terms, DPA, subprocessor register, retention/deletion policy, support contact or SLA exists. New local backup artifacts are AES-256-GCM encrypted; legacy records may remain plaintext until verified migration, and primary operational IndexedDB stores remain plaintext. Legal/privacy counsel and support owner must sign off. |
| 6 | Commercial release and operations | Production canary and rollback allocation were re-read and left unchanged. CI passed on run `47864454577`; app Pages deployment passed on run `47864454371`. Clean-room replay, browser QA and isolated Worker validation all passed. | Physical three-device acceptance, complete Production login/session flow, domestic network/TURN, attachment storage, recovery drill, monitoring/rollback rehearsal, Moadian certification and final business-owner authorization remain open. |

## Migration lineage and reproducible install

- The live Supabase migration history snapshot contains **63 recorded migrations**.
- The repository contains **27 tracked SQL migrations**; normalized SQL comparison found 18 exact matches and 9 current files that are changed, consolidated or superseded. The other 45 live history entries do not have one-to-one exact source files in the current migration directory.
- Clean-room replay exposed a pre-history dependency: Production had an enabled `ensure_rls` DDL event trigger bound to `public.rls_auto_enable()`, which the first live migration revokes but does not create.
- The live function definition, pinned search path, ACL and trigger behavior are captured in `supabase/migration-history/prehistory-bootstrap.sql` as version `20261123001512`.
- The reconstruction creates **64 replay files**: one pre-history bootstrap plus the 63 exact archived live SQL entries. The pre-history bootstrap includes the live `ensure_rls` event trigger and the legacy `holoo_apex_audit_log` table/index absent from the migration history. Clean-room `supabase db reset`, migration-version verification, private-schema isolation, synthetic restore, device bootstrap, RBAC role matrix, batch idempotency and replay-mismatch checks all passed on run `47860613100`.
- Do not replay this reconstruction against Production, bulk-mark migrations applied, or rewrite live migration history. Use the clean-room output as evidence for source reconciliation only.

Detailed lineage: `docs/MIGRATION_LINEAGE_RECONCILIATION_2026-12-07.md`.

## Security, restricted validation identity and MFA

- Current Worker RPC path: `holoo_apply_accounting_batch`, `holoo_assert_device_collection_permission`, `holoo_enroll_trusted_device`, and `holoo_provision_workspace_bootstrap_grant` are `SECURITY DEFINER`, use pinned `search_path = pg_catalog, public, pg_temp`, and are executable by `service_role` only.
- The isolated validation path uses `billion_validation_executor`, a NOLOGIN, NOINHERIT, NOSUPERUSER, NOBYPASSRLS role that owns `public.billion_validation_run(text)` and has only private-schema privileges. No reusable database password was issued to Cloudflare; the Worker used a short-lived, single-use token and a fixed Edge Function RPC path.
- The Cloudflare validation secret was removed after the successful run and its workers.dev subdomain was disabled. The six validation tables and one-time-token table are empty after cleanup.
- The current Worker calls `holoo_apply_accounting_batch`; no current source reference to legacy `billion_apply_record_batch` was found.
- The five-argument `billion_apply_record_batch` SECURITY DEFINER function still grants EXECUTE to `authenticated`. This is the single remaining Supabase Security Advisor warning. It has not been revoked because a complete legacy-client compatibility check has not been completed.
- `auth.mfa_factors` currently contains zero factors; no app MFA enrollment/challenge/TOTP/aal2 flow was found. MFA is **not implemented or verified**.

Detailed review: `docs/SECURITY_RBAC_MFA_REVIEW_2026-12-07.md` and `docs/ISOLATED_VALIDATION_WORKER_RESULT_2026-12-07.md`.

## Payroll and e-invoice safety

- 1404: daily insurance ceiling basis 24,245,592 IRR; 30-day cap 727,367,760 IRR.
- 1405: daily minimum-wage basis 5,541,850 IRR; daily insurance ceiling 38,792,950 IRR; 30-day cap 1,163,788,500 IRR; child allowance preset 16,625,550 IRR per eligible child.
- DSK/TTMS use an explicit 1–31 day period input. DSK exports `insurableBase`, not gross pay. Employee child count alone no longer triggers allowance; eligibility must be manually confirmed against currently effective rules.
- Official payroll exports and payroll voucher posting are blocked until the company accountant confirms the fiscal-year values in Settings.
- Moadian JSON is labelled `BILLION-MOADIAN-DRAFT-NOT-VALIDATED` and `submissionReady: false`; it is not certified against the current official schema/sandbox and must not be submitted.

Detailed checklist: `docs/LEGAL_DOCUMENTS_RELEASE_CHECKLIST_2026-12-07.md`.

## Privacy, support and backup state

- Manual backup files are encrypted with AES-256-GCM; PBKDF2-HMAC-SHA-256 uses 600,000 iterations, random salt and IV. The passphrase stays in memory for the session and is not recoverable by support.
- System reset stops if the encrypted backup download did not complete.
- Legacy plaintext backup import requires explicit confirmation.
- New rolling and pre-update safety backup artifacts use AES-256-GCM envelopes. Legacy backup records may remain plaintext until their verified migration path succeeds. Primary operational IndexedDB stores remain plaintext at the application layer; this is a separate unresolved confidentiality boundary.
- No public privacy notice, terms, DPA, retention/deletion workflow, official support contact or SLA has been supplied.

Detailed records: `docs/PRIVACY_DATA_MAP_2026-12-07.md` and `docs/SUPPORT_RUNBOOK_2026-12-07.md`.

## Cloudflare and Production safety

- Production Worker: `holoo-apex-api`.
- Current rollout: v35 at **1%** / v30 at **99%**.
- The v35 Preview inherits the Production `SUPABASE_SERVICE_ROLE_KEY` binding and is not an isolated staging environment. Do not invoke setup/login/sync/restore mutations on it.
- No `holoo-apex-api` Production secret, route, deployment, binding or traffic allocation was changed. A one-time secret was created only on the separate `billion-validation-worker` for run `47862909599`, then deleted; that Worker subdomain was disabled.

## Current verification checkpoints

| Check | Run | Result |
|---|---:|---|
| CI, TypeScript, ESLint, npm audit, tests, production build and delivery checksums | `47864454577` | PASS |
| GitHub Pages app deployment | `47864454371` | PASS |
| Supabase clean-room replay + synthetic isolation/RBAC SQL | `47860613100` | PASS |
| Cross-browser responsive QA + compressed entry budget | `47861057535` | PASS |
| Isolated Cloudflare Worker → Supabase validation | `47862909599` | PASS |

## Final release gate

Production remains **NOT PRODUCTION READY** until all of the following are evidenced:

1. MFA policy is decided and, if required, implemented and tested.
2. Legacy authenticated SECURITY DEFINER RPC compatibility is reviewed and documented.
3. Qualified accountant approves statutory parameters and payroll rules.
4. Official Moadian schema is validated through an authorized sandbox/certified route.
5. Physical acceptance passes on two Android devices and one Windows laptop, including offline LAN, conflict, reconnect, restore and revocation.
6. Full Production login/session-cookie compatibility is verified in an isolated environment; the validation Worker only proves scrypt runtime and synthetic database restore.
7. Performance, accessibility, privacy/legal, support/SLA and rollback evidence is complete.
8. Business owner and release owner explicitly authorize Production.

No Production approval is claimed while these gates remain open.


## Follow-up verification — 2026-12-07 (latest)

- CI run `47890487150` passed on code/test commit `262b367213b54b38e11157f93002da7c5e6bec77`: dependency audit, TypeScript, ESLint, full test suite, production build, manifest/checksum refresh and checksum verification.
- Browser QA run `47890477287` completed successfully on commit `a27af2894a0713d581d3691563d9c50ec1b67c8f`. Chromium, Firefox and WebKit installation and the cross-browser/mobile/tablet/three-context smoke-test step all passed. This run predates the later test-only commit `262b367`; CI passed on that later commit.
- Pages workflow run `47890487301` built and uploaded its artifact successfully, but the deploy job was **skipped** by the owner-approval gate. No Pages deployment occurred.
- Manifest refresh commit `32ce12b274f7e57ce348535079a55446c388df16` changes only `MANIFEST.json` and `SHA256SUMS.txt`; application source is unchanged from the CI-tested commit.
- Local snapshot confidentiality remains unresolved: `src/lib/localBackup.ts` stores JSON payloads in IndexedDB and a synchronous localStorage close slot; `src/lib/operationalDb.ts` stores safety snapshot JSON in IndexedDB. Existing restore flows consume these plaintext formats. The current warning is disclosure, not encryption. A safe migration needs an explicit key lifecycle, legacy-read strategy, and close/pagehide durability design; no at-rest encryption change is claimed in this checkpoint.
- No Production deployment, traffic shift, secret/binding change, login/setup/sync/restore mutation or destructive business-data test was performed.


### Additional migration safety correction

- The Holo 2.0.3 migration path now calculates the migration plan without mutating workspace state, then requires a successful local pre-migration snapshot write, reloads that exact snapshot, compares the payload byte-for-byte, and validates its structure/checksum before allowing state changes. A failed write, reload, payload comparison or integrity check forces `canCommit = false` and returns before the first accounting state mutation.
- Regression coverage is in `tests/local-backup-persistence-integrity.test.ts`.
- CI run `47892406339` (run 1098) passed on test commit `332113f5addc8846a3e88d04dd907437fa638836`, including dependency audit, TypeScript, ESLint, full tests, production build and delivery checksum verification.
- Pages run `47892247520` built and uploaded its artifact successfully; the deploy job was skipped by the owner-approval gate. The source change was on `main`; no Production deployment was made.
- Browser QA run `47892064911` is still in progress at the browser-install step; cross-browser smoke tests have not yet been claimed for this latest source change.


### Local backup storage lifecycle hardening

- `src/lib/localBackup.ts`: `listLocalSnapshots()` now closes its IndexedDB connection in a `finally` block, including read failures, and explicitly settles its best-effort localStorage-to-IndexedDB promotion transaction on abort.
- `src/lib/operationalDb.ts`: `listPreUpdateSafetyBackups()` now closes its IndexedDB connection in `finally`, including failed reads.
- Regression tests cover both cleanup paths and promotion abort handling in `tests/local-backup-persistence-integrity.test.ts`.
- CI run `47893376287` (run 1103) passed on commit `1b319cddcb5641a8735f4dbed0c67b9404bab8fc`: dependency audit, TypeScript, ESLint, full tests, production build and checksum verification.
- Pages run `47893376427` built and uploaded its artifact; the deploy job was skipped by the owner-approval gate. No Pages deployment occurred.
- Manifest refresh HEAD `9659e2c75e1937a4c3779193db74dbfae400b7ef` changes only `MANIFEST.json` and `SHA256SUMS.txt` relative to the CI-tested commit.
- Browser QA run `47893347795` (run 29) is still in progress at Chromium/Firefox/WebKit installation. Cross-browser tests are not yet confirmed.
- Confidentiality limitation remains: automatic local snapshots and safety snapshots are still plaintext at the application layer. The UI warnings remain in place. A proper encryption design must define key ownership/unlock, offline and close-event behavior, legacy snapshot migration, and recovery on device replacement; this change does not claim to solve that issue.

### Security ACL source review and latest verification

- Re-reviewed the tracked SQL migration archive and current runtime call sites. Current src/lib/dualCloudSync.ts and worker/index.js call holoo_apply_accounting_batch; no current source call to legacy billion_apply_record_batch was found.
- The legacy five-argument public.billion_apply_record_batch(uuid,jsonb,text,uuid,timestamptz) remains a compatibility adapter for older PWA builds and is still granted to authenticated in the archived live migration history. Its revocation is **not** performed without the owner's compatibility decision; this is a real residual warning, not a missing code change.
- The current service-only RPC migrations explicitly revoke client-role execution for enrollment, device RBAC, accounting mutation/batch, snapshot and bootstrap-grant functions. The authenticated holoo_is_tenant_member(text) helper remains intentionally callable for tenant RLS membership checks. Migration 20261207000200 pins the reviewed SECURITY DEFINER RPC search paths to pg_catalog, public, pg_temp. A static regression contract now protects these expectations in tests/accounting-supabase-schema.test.ts.
- This source review does not replace a fresh live catalog/Security Advisor query. No Production database ACL was changed.
- Browser QA run 47893347795 (run 29) passed: production bundle and entry budget, Playwright, Chromium, Firefox, WebKit, cross-browser smoke tests, mobile/tablet viewports and three-context smoke tests. The QA run covers the application code through ab8fe3dd83dc7fbc963a221a04e700b352d9ed50; later changes were test/documentation only.
- CI run 47893972050 (run 1105) passed on bbd5f70e1969c1d2e876bd5b6d260a76b6a116a0, including dependency audit, TypeScript, ESLint, all tests, production build and checksum verification.
- Pages run 47893972114 built and uploaded the artifact; deploy job was skipped by the owner-approval gate. Current HEAD d8b1924a0cab7af95cb16009371e9c70bca98e30 differs from the CI-tested commit only in MANIFEST.json and SHA256SUMS.txt.
- The local and safety snapshot database-connection cleanup fixes are covered by the same successful CI run. They improve resource cleanup and do not encrypt snapshot payloads.

### Local snapshot corruption fallback correction

- A corrupt synchronous localStorage close-slot copy no longer masks a valid IndexedDB snapshot with the same ID. The loader validates the synchronous copy first, then falls back to IndexedDB if that copy is corrupt; if neither copy is valid, restore still fails closed. Corrupt fallback data is not promoted into IndexedDB, but remains visible in the inventory so it can be identified and removed.
- Regression coverage was added to tests/local-backup-persistence-integrity.test.ts.
- CI run 47894375775 (run 1108) passed on test commit b9c02df611cb6b8e0e9516a2c28b0b29669add4d: dependency audit, TypeScript, ESLint, full tests, production build and checksum verification.
- Pages run 47894376121 built and uploaded its artifact; the deploy job was skipped by the owner-approval gate.
- Browser QA run 47894347583 (run 30), on source-code commit 3c894d5aa0edf1081f0dd28dc9a3c567f7c5e85b, passed Chromium, Firefox, WebKit installation and the cross-browser/mobile/tablet/three-context smoke-test step.

- CI run 47894635614 (run 1109) passed on audit-document commit 5b544fa1f810498037c09346c139cfa520f82a36: dependency audit, TypeScript, ESLint, full tests, production build and checksum verification.
- Pages run 47894635587 built and uploaded the artifact; the deploy job was skipped by the owner-approval gate. No deployment occurred.

### Local backup encryption architecture review

- Added `docs/LOCAL_BACKUP_ENCRYPTION_DESIGN_2026-12-07.md` after tracing the current local snapshot, safety snapshot, startup hydration, and close-event flows.
- Confirmed the close-event contract: the current app writes plaintext synchronously to localStorage and starts a best-effort asynchronous IndexedDB write. Web Crypto cannot safely be awaited in `beforeunload`/`pagehide`; therefore encryption must be prepared asynchronously before close, with the close handler retaining only a previously completed ciphertext cache.
- Confirmed the separate safety-backup store also persists plaintext `snapshotJson`; it requires the same versioned encrypted envelope and non-destructive migration, while preserving the existing restore-before-replace guard.
- The design specifies AES-256-GCM, per-install non-extractable device key, record-bound AAD, encrypted cache generation ordering, read-back verification, legacy compatibility, interrupted-migration recovery, and explicit key-loss/XSS limitations.
- Scope is deliberately limited to backup artifacts. The primary operational IndexedDB stores remain plaintext and are a separate at-rest protection workstream. No runtime code, existing backup data, Production secrets, deployment, or traffic settings were changed in this design step.
- Next implementation gate: build the encrypted envelope/key-store layer and migration tests first; only then wire encrypted snapshots into the UI and close-event cache. Retain plaintext records until encrypted read-back succeeds.

### Local backup crypto primitives — implementation foundation

- Added `src/lib/localBackupCrypto.ts`: a separate IndexedDB device-key store, non-extractable AES-256-GCM key generation, per-record random 96-bit IV, versioned ciphertext envelope, and authenticated additional data bound to record ID, record type, schema version, and creation timestamp.
- Key creation uses a serialized read/write transaction so competing tabs converge on the first persisted key; an invalid existing key fails closed rather than silently rotating and stranding prior ciphertext.
- Added `tests/local-backup-crypto.test.ts` and included it in the main test suite. Tests cover encryption/decryption, plaintext absence from the envelope, unique IVs, record/category AAD binding, key-ID mismatch, and tamper rejection.
- CI run 47895800881 (run 1116) passed on code commit 444d55107d07869c895accd039d0af97169d6d70: TypeScript, full test suite (including the new AES-GCM tests), production build, and manifest/checksum verification.
- Pages run 47895800890 built and uploaded its artifact; deploy was skipped by the owner-approval gate.
- Important boundary: this is a tested crypto/key-store foundation only. It is not yet wired into local rolling snapshots, the synchronous close cache, or safety snapshots. Existing local backup records therefore remain plaintext and the UI warnings must stay. Browser QA run 47895801028 is still in progress; no browser-test pass is claimed for this code change.

### Pre-update safety snapshot encryption rollout

- `savePreUpdateSafetyBackup()` now encrypts newly written safety snapshots with the device-local AES-256-GCM key. The stored IndexedDB record contains ciphertext and non-sensitive metadata; both the JSON payload and its SHA-256 integrity value are inside the authenticated ciphertext, not stored as plaintext fields.
- `listPreUpdateSafetyBackups()` reads the existing device key without generating a replacement during decryption. Missing/corrupt key or tampered ciphertext yields an `unavailable` record with no plaintext payload exposed; restore therefore fails closed. Legacy plaintext records remain readable and are explicitly labeled.
- After a successful restore, legacy plaintext safety records and intermediate encrypted records with exposed plaintext `metadata` are migrated through a dual-record flow: write a distinct encrypted candidate while preserving the source ID, decrypt/read back and compare the exact snapshot, digest and metadata, then delete the source only after verification. If verification or source deletion fails, the original source remains. The replacement has a new record ID.
- The safety backup panel now displays per-record encryption status and explains the limitation against active same-origin script execution. Existing legacy records are not deleted by listing or by failed migration.
- CI run 47897215995 (run 1126) passed on commit 50b740ec37ad1a13dba24c1ef2364fde3dd3b025: TypeScript, full test suite, production build and checksum verification. The Pages artifact built successfully; deploy remained skipped by the owner-approval gate.
- Browser QA run 47897189470 (run 39) was launched for the implementation commit; final cross-browser status is pending at this report point.
- Remaining plaintext scope: rolling local snapshots and the synchronous close cache are still plaintext. Primary operational IndexedDB tables are also plaintext and outside this backup-artifact change. Their existing warnings must remain.

- Additional key-loss hardening: reads use `getLocalBackupDeviceKey()` and never create a replacement. A new key is created only when no previously encrypted safety records exist; if encrypted records are detected but the device key is missing/unavailable, new safety-backup writes fail closed rather than silently rotating the key. Device key IDs use fixed-length hexadecimal random identifiers.
- The safety snapshot SHA-256 integrity value is now stored inside the AES-GCM ciphertext rather than as plaintext metadata. Decryption restores the digest for the existing integrity/read-back checks.
- CI run 47897839662 (run 1131) passed on code/test commit e8bc73bdc923d62a41a49e26504466be0a48ce0e. Pages build and artifact upload succeeded; deploy was skipped. Current HEAD 1a91686ac964164f3ed5a982782bd79f410a1e8d differs from that CI-tested commit only in MANIFEST.json and SHA256SUMS.txt.
- Browser QA run 47897785582 (run 41), covering the new safety-backup encryption path's application build, is running the Chromium/Firefox/WebKit responsive smoke suite; its final result is pending.


### Rolling local snapshot encryption integration

- New rolling snapshots in src/lib/localBackup.ts are stored as versioned AES-256-GCM envelopes in IndexedDB and in the localStorage close-slot cache. The payload, checksum, company name, device label and record counts are encrypted; metadata needed for inventory ordering remains outside the envelope.
- The close-slot cache is now asynchronous and generation-ordered. A close event makes a best-effort encrypted save but never writes plaintext or relies on Web Crypto completing during page unload. The UI discloses that the latest very recent changes may not be in the last completed cache.
- Legacy localStorage fallback records are promoted to IndexedDB only after encrypted read-back succeeds. The explicit restore path now migrates `legacy_plaintext` and intermediate `encrypted` records with exposed metadata using a distinct candidate ID, verifies decrypted snapshot/digest/metadata, then deletes the source. Failed verification or deletion retains the source.
- The key-loss guard now checks both rolling and safety backup stores before creating a replacement device key. This prevents losing access to one category when the other category already contains ciphertext.
- The rolling store's object store is created during the cross-store key-inventory check if that check opens it before the normal backup module.
- Sensitive metadata is encrypted in the rolling-snapshot envelope. The synchronous checksum remains an integrity check only; AES-GCM provides authenticity for encrypted local records.
- Current HEAD: c32e33faed24cc2cb03d2db20b843ca5f3c4cd2b. CI run 1155 on commit 3807b369e81891e78c15acfdd3ff2d525cffd757 is queued; no successful CI result is claimed for the latest rolling-snapshot integration. Browser QA runs 57 and 58 ended with runner-level startup_failure; Pages run 648 also ended with startup_failure. No Production deployment occurred.
- Remaining security scope: primary operational IndexedDB stores are still plaintext. Legacy local snapshots and safety snapshots remain plaintext until their restore/migration path succeeds. The existing privacy warnings remain.


- Validation incident update: CI run 1156 (commit c523fe4fe6438603010ff6888d42c0bc90b78ca4), Browser QA run 58 (commit 5d2f00f14fd8ea3c8588e01174b61b5b720b424c), and Pages run 649 (commit c523fe4fe6438603010ff6888d42c0bc90b78ca4) ended with runner-level `startup_failure`; no test job ran. CI run 1155 on commit 3807b369e81891e78c15acfdd3ff2d525cffd757 remains queued. Treat current rolling-backup encryption changes as implemented but not yet CI/browser validated.


### Additional local-backup hardening

- Safety-backup metadata is now included in the AES-GCM payload; new records no longer persist the metadata object as a plaintext IndexedDB field. Legacy records remain readable.
- Rolling close-slot writes now use a synchronous compare-and-set-style timestamp/ID check against the current localStorage record, in addition to the per-tab generation counter. This prevents a slower older tab from overwriting a newer close cache after asynchronous encryption completes.
- Regression source contracts were added for safety metadata encryption and cross-tab close-cache ordering.
- Latest main HEAD before this documentation update: d449c55d99cf87ef8b17619a6483ecb4fe7aa60b. The new source/test changes have not yet received a completed CI/browser QA run. Recent Actions runs show runner startup_failure and queued jobs; these are not test pass/fail results.

- Safety-backup save now performs a post-transaction read-back through the inventory/decryption path and returns success only if the stored snapshot is encrypted and both snapshot JSON and SHA-256 match the submitted record.
- Current source/test HEAD before this doc update: d449c55d99cf87ef8b17619a6483ecb4fe7aa60b. No CI run has been created for the latest source changes; prior workflow dispatches via the connected GitHub integration are not visible for those commits. The latest known CI attempts remain runner-level startup failures or queued jobs.


### Current follow-up — test coverage and privacy map

- Added functional crypto regression assertions for AES-GCM additional authenticated data binding to recordType, schemaVersion, createdAt, and recordId, plus UTF-8 byte-limit rejection. Commit: c22be125e28ab3d0865c4ce406f572d26126b7d1.
- Updated docs/PRIVACY_DATA_MAP_2026-12-07.md to remove the stale claim that all local snapshots remain plaintext. It now distinguishes newly encrypted rolling/safety backup artifacts, legacy snapshots pending verified migration, and primary operational IndexedDB tables that remain plaintext. Commit: 97b18d641a56d24db70c21fb12ac2827a300ddf4.
- Latest main HEAD: 97b18d641a56d24db70c21fb12ac2827a300ddf4.
- GitHub Actions evidence: latest visible CI run 1157 (run ID 47900459116) and Pages run 650 (run ID 47900467550) ended with runner-level startup_failure; no job-level test result was produced. CI run 1155 (run ID 47899972048) remains queued on an earlier commit. No newer Actions run is visible for the latest commits, so CI, browser QA, and Pages build status for current HEAD are unverified. A retry of run 1157 was rejected by GitHub because the run is not retryable.
- No Production deployment, Worker traffic change, secret change, or Production data operation occurred.


### Follow-up — encrypted safety metadata compatibility review

- Source review confirmed that newly written safety-backup rows place the metadata object inside the AES-GCM ciphertext and omit a plaintext `metadata` property.
- Compatibility caveat: encrypted safety rows created by an earlier intermediate build may still carry a legacy plaintext `metadata` property. The current reader preserves that property for backward compatibility when the encrypted payload does not contain its own metadata. No background migration is implemented. However, the existing explicit safety-restore flow attempts migration after a successful restore: it rewrites the selected legacy record through the encrypted save path, then reads it back and verifies the encrypted status and exact snapshot content. If that rewrite/read-back fails, the restored backup remains flagged as legacy plaintext. These rows must be treated as partially exposed metadata until a separately verified migration is added; do not claim every historical encrypted row has metadata confidentiality.
- The current implementation has not received a successful CI/browser run on the latest integrated source. Latest HEAD at this checkpoint: `ce7eb3152048637fb7142fb946541a21f6ffefe9`. CI run 1157 and Pages run 650 ended in runner-level `startup_failure`; CI 1155 has no jobs and remains unresolved. No test result is inferred from those runs.
- No Production deployment, Worker traffic change, secret/binding change, or Production data operation occurred.


### Follow-up — privacy map alignment

- Updated `docs/PRIVACY_DATA_MAP_2026-12-07.md` to explicitly disclose that some intermediate encrypted safety-backup rows may retain a legacy plaintext `metadata` property. New writes encrypt metadata; historical rows are not yet automatically rewritten. This is a documented residual exposure, not a completed migration.
- Documentation commit: `1443553095dd44324e1abde410fe9b4c2e939287`. Current main HEAD at audit update: `1443553095dd44324e1abde410fe9b4c2e939287`.
- The dual-record safety migration is now implemented in the explicit restore flow; it does not run in the background and has not yet been validated on physical customer devices.
- CI/browser validation remains unverified for the latest integrated backup code. No Production deployment or Production data operation occurred.

## Current verification checkpoint — 2026-12-07 20:06 UTC

This section supersedes earlier statements in this document that the latest integrated backup changes had no successful CI evidence. Earlier entries are historical checkpoints and are retained for audit traceability.

- Finalized source commit for this checkpoint: `c56dc18c63b1b21989ba6647c1ba68b523c28cbd`. GitHub Actions CI run `47907091471` completed successfully: dependency audit, TypeScript, ESLint, full test suite, Production build, and delivery manifest/SHA-256 verification all passed.
- GitHub Pages run `47907091480` successfully built the PWA and uploaded its artifact. Its deploy job was skipped by the deliberate `BILLION_PIN_ROLLOUT_APPROVED` gate; this is not a Pages production deployment.
- Automated delivery-manifest/checksum refresh then advanced `main` to `628ef326d0b83a876f4d383cfcf678b1a0cc7151`. The source/test content validated by CI is the parent commit `c56dc18c63b1b21989ba6647c1ba68b523c28cbd`; the subsequent commit is limited to generated delivery metadata/checksums.
- Backup persistence test corrections now align assertions with the current source guards and transaction code. The dual-record safety-backup migration and atomic delete helper are covered by the passing full test suite; this is automated regression evidence, not physical-device acceptance.
- Signed-session source-contract tests now assert live persisted-session lookup, revocation, expiry, token-hash binding, active-device status, and current trusted-device role resolution in Worker and Express. This is not a substitute for end-to-end live authentication tests.
- No Production deployment, Worker traffic split change, Production secret/binding change, Production database ACL mutation, Production login/setup/sync/restore test, or Production business-data mutation occurred.

### Remaining work and release blockers

1. **Accounting/tax/payroll:** formal accountant/tax-adviser validation of statutory reports and Moadian output remains outstanding.
2. **Security/RBAC:** MFA policy/implementation decision remains outstanding; the legacy five-argument `billion_apply_record_batch` authenticated EXECUTE grant remains a documented compatibility risk and must not be revoked until legacy-client compatibility is established.
3. **Performance/reliability:** production-like load tests, large-ledger tests, and target-hardware measurements remain outstanding.
4. **UI/UX/PWA:** physical Android/iOS/Windows acceptance and a formal accessibility audit remain outstanding.
5. **Privacy/legal/support:** final public legal documents, retention policy, and support/SLA commitments remain outstanding.
6. **Commercial release/operations:** multi-device physical acceptance, restore drills, monitoring/alerting verification, and owner release approval remain outstanding.

CI success is engineering validation for this commit, not a production-readiness certification. No readiness percentage is recalculated from CI alone.

## Browser QA evidence — 2026-12-07

- Browser and responsive UI QA run `47905868948` passed on source commit `1b4d0be59d99d2141e665eaca0f8756d5612d116`.
- The run passed production bundle build, the initial JavaScript entry gzip budget, pinned Playwright setup, Chromium/Firefox/WebKit installation, and the cross-browser/mobile/tablet/three-context smoke suite.
- Subsequent commits through the current application source checkpoint changed only tests and documentation; the current main HEAD `ca299face18fe1c5adfc09247c821cf54a5fd212` additionally refreshes generated delivery manifest/checksum metadata. No application source changes occurred after the Browser QA source commit in this sequence.
- This remains automated browser smoke evidence. It does not replace physical Android/iOS/Windows acceptance, assistive-technology testing, or a formal WCAG accessibility audit.
- CI run `47907406445` passed on `05ccef425061fba99384a8ebd8848c9e7147b6d5`; Pages build/artifact run `47907406466` also passed on that SHA, with deployment skipped by the release gate.

## Performance/reliability workstream update

- Added `docs/PERFORMANCE_RELIABILITY_ACCEPTANCE_PLAN_2026-12-07.md` on main (commit `e23cfa7d88deff770263a0d3d4cf311258bbec56`).
- The plan records the existing 25,001-voucher / 50,003-line / 10,000-invoice / 2,500-product synthetic stress coverage and distinguishes it from real database/network load testing.
- It defines staging-only acceptance for three-device synchronization, pagination/change-feed catch-up, idempotent replay, version conflicts, interrupted-sync recovery, snapshot restore, metrics collection, and physical-device checks.
- No staging load run or restore drill is claimed complete. Numeric latency/throughput objectives require owner agreement before execution; Production remains excluded.

## UI/UX and PWA accessibility update

- The PWA install-help dialog now exposes `role="dialog"`, `aria-modal` and an explicit accessible title; opening it moves focus into the dialog, Tab/Shift+Tab are contained, Escape dismisses it, and focus returns to the invoking control.
- The install-guide controls explicitly use `type="button"` so they cannot accidentally submit an enclosing form.
- The offline-state banner now exposes a polite status announcement to assistive technology.
- Added static regression coverage for the dialog semantics, keyboard focus handling, focus restoration and offline status announcement in `tests/offline-first-pwa-25-scenarios.test.ts`.
- Exact source/test checkpoint: `e9759df3a3bd29ec65c8fabd508536387e4beb9e`. CI run `47909182926` passed dependency audit, TypeScript, ESLint, full test suite, production build and delivery manifest/SHA-256 verification. Pages run `47909183274` passed build and artifact upload; deploy was skipped by the existing approval gate.
- Browser QA run `47909075995` was still running when this note was prepared. No physical-device, screen-reader, contrast or full WCAG conformance claim is made.


## Privacy/legal launch input register — 2026-12-07

- Added `docs/PRIVACY_LEGAL_LAUNCH_INPUT_REGISTER_2026-12-07.md` as an internal owner-input worksheet. It converts the existing privacy data map and legal checklist into explicit inputs for controller identity, launch territories, processing purposes/legal bases, retention/deletion, processors/subprocessors, data-subject requests, incident escalation and sign-off.
- The worksheet intentionally leaves unknown legal-entity details, retention periods, legal bases, provider contract terms, public contacts and approval names as OPEN. No personal/business identity or legal terms were fabricated.
- It records that Cloudflare, Supabase and GitHub delivery/CI need provider-contract and data-flow verification; the configured Supabase project region alone does not establish that all processing is in the EEA or establish GDPR compliance.
- The worksheet is not a published privacy notice, DPA, terms of service, legal opinion or compliance certification. Counsel and the business owner must complete and approve the applicable fields before public launch.
- No application code, Production configuration, secrets, Worker deployment, traffic allocation or Production data was changed.


## Production operations acceptance update — 2026-12-07

- Added `docs/PRODUCTION_OPERATIONS_ACCEPTANCE_PLAN_2026-12-07.md` on main (commit `12c2ae7882becb25f1e0c92c5fdfcb021a35ae8d`).
- The plan defines exact-SHA release gates, isolated staging restore steps and financial invariants, monitoring/alert validation, incident tabletop exercises, operational ownership and final sign-off evidence.
- The plan does not claim that staging restore, RPO/RTO measurement, alert delivery, on-call escalation or physical-device acceptance has occurred. These remain open gates.
- No Production deployment, Worker traffic change, route/binding/secret mutation, Production data operation or destructive test occurred.


## Latest CI and delivery checkpoint — 2026-12-07

- Documentation checkpoint `7145c05bbc946bb00c552eee884e47a02500340d`: CI run `47910644543` passed dependency audit, TypeScript, ESLint, full tests, production build, delivery manifest refresh and SHA-256 verification.
- Pages run `47910644499` passed build and artifact upload; deploy job was skipped by the owner-approval gate. This is not a Production deployment.
- The checkpoint changed documentation only. No staging restore, alert-delivery exercise, RPO/RTO measurement, physical-device test or Production acceptance is inferred from this CI result.
- No Production Worker route, binding, secret, deployment, traffic allocation or database data was changed.

## Verified CI and release-gate checkpoint — 2026-12-07 (latest)

- Main source/test checkpoint `f33da402f62499dbfa6f2061af4599087a7c3603`: CI run `47911095112` completed successfully. Dependency audit, TypeScript, ESLint, full test suite, production build, direct-push delivery manifest refresh, and SHA-256 verification all passed.
- Pages run `47911094955` completed successfully for the build and artifact-upload jobs. The `deploy` job was skipped because `BILLION_PIN_ROLLOUT_APPROVED` is not set to `true`; no Pages production deployment occurred.
- The CI workflow generated checksum-only commit `c34615ff827864fc6612e5aac9d2e152a9ba1dda`. Its diff is limited to `MANIFEST.json` generated timestamp/file metadata and corresponding `SHA256SUMS.txt` entries; the preceding CI job ran the manifest verifier successfully after generating these files. GitHub did not create a follow-up push workflow run for this bot-authored commit.
- Browser QA run `47909657877` completed successfully on source commit `da3898959e8f016f07b2267bf22f23757fc527fd`. This remains automated browser smoke evidence only; it does not establish physical-device, screen-reader, contrast, or formal WCAG acceptance.
- These checks validate the tested source checkpoint and repository delivery artifacts. They do not establish staging acceptance, Production readiness, PIN secret configuration, or authorization to deploy. All previously documented owner/staging/legal/physical-device gates remain open. No Production Worker, secret, route, binding, traffic allocation, or database data was changed.

## Final CI confirmation and audit estimate — 2026-12-07

- CI run `47911483557` completed successfully on application/test commit `5d3fba37de0dda23fa2814a5ced34281a025f5e5`. The full test suite, dependency audit, TypeScript, ESLint, production build, manifest refresh and SHA-256 verification passed.
- Pages run `47911483196` completed successfully for build and artifact upload; deploy was skipped by the owner-approval gate. No Pages Production deployment occurred.
- CI generated metadata-only commit `864bbfc833f4ab8620afc3de98e9423259750cc4` (delivery manifest/checksums). No application source changes were introduced by that generated commit. The CI result therefore validates the immediately preceding source/test checkpoint; the current main HEAD is the generated metadata commit.
- Current planning estimate remains **92% remote engineering/audit implementation complete** and **65% Production readiness**. The first is a repository-work estimate; the second is a gate-based readiness estimate, not a measured score. They must not be added or averaged. The approximate remaining work is 8% of remote engineering tasks plus 35% of Production acceptance gates.
- Highest-impact remaining gates: physical three-device sync/recovery and login acceptance; staging load/restore and measured RPO/RTO; accountant approval and official Moadian validation; legal/privacy/support documents and accountable owners; decision on MFA and legacy RPC compatibility; monitoring/alert/incident rehearsal; and explicit owner approval for the exact release SHA.
- Updated stale backup statements in `RELEASE_READINESS.md` and `docs/THREE_DEVICE_RELEASE_READINESS.md`: new local backup snapshots are encrypted, while primary operational IndexedDB/outbox data remains without independent application-layer encryption. Legacy plaintext backups/snapshots require the documented warning and verified migration path.
- No Production Worker, secret, route, binding, deployment, traffic allocation, or business data was changed.

## Latest verified checkpoint — 2026-12-08

- Source/documentation commit `a40286b0401a12470f6c9fdac59670e7af0bf3d2`: CI run `47912366626` completed successfully. The verification job passed, including dependency audit, TypeScript, ESLint, full tests, production build and delivery manifest/SHA-256 verification.
- Pages run `47912366863` completed successfully for build and artifact upload. The deploy job was skipped by the explicit `BILLION_PIN_ROLLOUT_APPROVED` owner gate; this was not a Production deployment.
- `docs/LOCAL_BACKUP_ENCRYPTION_DESIGN_2026-12-07.md` now records the current CI evidence and clarifies that these automated checks do not prove physical-device recovery or encrypt primary operational IndexedDB/outbox data.
- Browser QA remains evidenced by run `47909657877` on source commit `da3898959e8f016f07b2267bf22f23757fc527fd`; no later application-source change is represented by the documentation-only commits in this checkpoint sequence. Physical Android/iOS/Windows and assistive-technology acceptance remain open.
- No staging restore, staging load test, three-physical-device acceptance, legal/accountant sign-off, MFA implementation, legacy RPC compatibility decision, alert-delivery test, or Production rollout is inferred from CI success.
- No Production Worker, secret, route, binding, deployment, traffic allocation, or business data was changed.

## Follow-up verification — 2026-12-08

- Audit checkpoint commit `c7f77286da4d3ef1b68b757a051011d10657c65d`: CI run `47912619374` completed successfully. Dependency audit report upload, TypeScript, ESLint, full test suite, production build, direct-push delivery manifest refresh and SHA-256 verification all passed.
- Pages run `47912619302` completed successfully for build and artifact upload. Deployment was skipped by the explicit owner-controlled `BILLION_PIN_ROLLOUT_APPROVED` gate; this was not a Production deployment.
- CI generated follow-up commit `6a5781330ea89b9214fece5fe0bdef8403fac2e4`. Its diff is limited to generated `MANIFEST.json` timestamp/file metadata and corresponding `SHA256SUMS.txt` hashes; it contains no application source change.
- The latest automated Browser QA evidence remains run `47909657877` on source checkpoint `da3898959e8f016f07b2267bf22f23757fc527fd`. The intervening commits in this sequence are documentation and generated delivery metadata only. Physical devices, screen readers and formal WCAG conformance remain unverified.
- No new Production or staging acceptance is inferred. MFA and legacy RPC compatibility decisions, staging PIN secrets and isolated staging environment, load/restore drills, accountant/tax validation, legal/privacy/support approvals, monitoring rehearsal, and physical three-device testing remain open.
- Planning estimates remain 92% remote engineering/audit implementation and 65% Production readiness. They are separate estimates and are not recalculated from CI alone.
- No Production Worker, secret, route, binding, deployment, traffic allocation or business data was changed.

### Dependency audit detail — CI run 47912619374

The uploaded npm audit JSON artifact was inspected after the successful CI run. It reports **0 vulnerabilities** across 709 dependency entries (545 production, 59 development, 134 optional, 20 peer). This is the registry advisory snapshot at the time of that run; it does not replace ongoing dependency monitoring or application-level security testing.


## Repository governance and latest delivery checkpoint — 2026-12-08

- CI run `47913001355` completed successfully on source/documentation commit `1aa36f7dd4e55a7736d77a2f9d3ecbba1c3771d1`: dependency audit, TypeScript, ESLint, full tests, production build, manifest refresh and SHA-256 verification all passed.
- Pages run `47913001646` completed successfully for PWA build and artifact upload. The deploy job was skipped by the explicit `BILLION_PIN_ROLLOUT_APPROVED` gate; no Pages production deployment occurred.
- The current `main` head is `3c99ffd8a92db8052fd5e4e081572b14b44e01b6`, a generated delivery-manifest/checksum refresh commit whose parent is the CI-tested `1aa36f7` commit.
- A read-only GitHub branch metadata check reports `main` as unprotected, with required status checks disabled. This is a repository-governance gap: the CI workflow runs on pushes, but GitHub does not currently enforce passing checks before changes can land on `main`. Configure branch protection or a repository ruleset requiring the CI checks and preventing force-push/deletion before commercial release. No branch protection setting was changed in this audit.
- The code-search endpoint returned no indexed matches for the exploratory queries in this pass; that is not evidence that the patterns are absent from the repository. No source-code security conclusion is drawn from those empty search results.
- Existing release blockers remain: staging-only three-device/auth/restore/load acceptance, physical device and accessibility testing, accountant/tax and legal/privacy/support approvals, MFA and legacy-RPC compatibility decisions, alert/incident rehearsal, and explicit owner authorization.
- No Production Worker, secret, route, binding, deployment, traffic allocation, database ACL, or business data was changed.


## Migration-lineage correction and fresh catalog checkpoint — 2026-12-08

The active migration directory's filename-only comparison initially suggested 40 live history rows had no obvious filename candidate. This was not a missing-source finding. The repository contains the authoritative 63-entry SQL export at `supabase/migration-history/live-history-2026-12-07.json` (503,157 SQL characters), the pre-history bootstrap at `supabase/migration-history/prehistory-bootstrap.sql`, and the guarded reconstruction script `scripts/reconstruct-supabase-migrations.mjs`. The lineage report documents 18 exact SQL matches, 9 tracked files changed/consolidated/superseded, and 45 live entries without one-to-one exact active-directory files. One bootstrap plus all 63 archived migrations passed disposable local replay in workflow run `47860613100`. The remaining database task is Production catalog-to-source comparison for out-of-band objects, not recovery of 40 missing SQL files.

Fresh read-only Supabase catalog sampling on 2026-12-08 found 42 public base tables, 3 private-schema base tables, 48 public functions, 21 public table triggers (counted by event rows), and 7 enabled event triggers including the documented `ensure_rls` bootstrap trigger. The Supabase Security Advisor still reports one warning: authenticated users can execute the legacy five-argument SECURITY DEFINER function `public.billion_apply_record_batch(uuid,jsonb,text,uuid,timestamptz)`. This remains intentionally unresolved pending compatibility decision; no revoke or schema mutation was made. Current catalog inventory is metadata-only and is not a full object-definition diff.

The documentation correction is committed as `11196fff156a9a54df12a4fe1dafa1d3beff79db`. On that exact SHA, CI run `47914616947` is in progress (npm audit, TypeScript, and ESLint passed; test suite running at checkpoint); Pages run `47914616944` build and artifact upload succeeded, while deployment remains governed by the approval gate. No Production migration, DDL, Worker, secret, route, binding, traffic allocation, or business data was changed.


## Security catalog reconciliation checkpoint — 2026-12-08

- Current live Production catalog recheck: 42/42 public base tables have RLS enabled; 47 public policies are present. Authenticated table grants remain SELECT-only on the five Billion tables, with no direct DML grants. Write RLS policies are therefore not standalone client-write grants.
- 35 public SECURITY DEFINER functions have pinned search_path; zero are unpinned; zero are anon-executable; one remains authenticated-executable: the legacy five-argument `billion_apply_record_batch` compatibility RPC. No grant was revoked because older clients may depend on it.
- The persistent auth rate-limit RPC is service_role-only and uses a pinned search_path and row-level locking.
- Worker limiter outage regression coverage now asserts 503, no Set-Cookie and no downstream trusted-device/session reads or writes for HTTP, network, malformed and invalid limiter failures. CI run `47915760201` passed on source commit `678b09480529a84274ac5a2416507e3035d798b9`; Pages artifact build/upload passed, deploy skipped by gate.
- Dedicated isolated auth Staging infrastructure is still absent. The only connected Supabase project is Production and Cloudflare has no staging auth Worker; real staging acceptance remains blocked pending owner-approved isolated infrastructure. Production Preview is not an acceptable substitute.
- No Production schema, ACL, RLS policy, function grant, Worker, secret, route, binding, deployment, traffic split or business data was changed.

This checkpoint refines security evidence; it does not close the legacy RPC, MFA/owner account hardening, staging, or release acceptance gates.


## Trigger inventory and verification checkpoint — 2026-12-08

- Fresh read-only Production catalog review found 17 non-internal public table triggers backed by 12 distinct trigger functions. All have explicit search_path configuration; one SECURITY DEFINER trigger function is pinned to `pg_catalog, public, pg_temp`; the other 11 are SECURITY INVOKER. Four invoker functions use `search_path=public`, while anon/authenticated/PUBLIC have no CREATE privilege on public.
- Seven enabled DDL event triggers exist. The app-owned `ensure_rls` hook calls a SECURITY DEFINER function pinned to `pg_catalog` and enables RLS for new public tables; six other event triggers are Supabase-managed extension/PostgREST hooks.
- The bounded app-owned trigger source review covered voucher balance enforcement, inventory validation, immutable audit/ledger protection, trusted-device label immutability, accounting change-feed capture and posted-voucher ledger capture. Corresponding migration sources are present. Full catalog-to-source diff remains open.
- CI and Pages for commit `f451218ada52a495fdec25970bb856d0805f38dc` both completed successfully: npm audit, TypeScript, ESLint, full test suite, production build, delivery manifest/SHA-256 verification, PWA build and artifact upload. The Pages deploy job was skipped by the explicit release approval gate; no deployment occurred. Main then advanced to `05f9ece0fb92d42189fc10bed49a485ba831cf08` via generated delivery-manifest/checksum refresh.
- The next documentation-only follow-ups are being re-verified by CI; do not infer their status from the preceding successful SHA.
- No Production schema, trigger, function, grant, Worker, secret, route, binding, deployment, traffic split or business data was changed.


## Statutory export / Moadian identifier safety remediation — 2026-12-08

A code-level review found that the previous `generateMoadianTaxId22` helper derived a 22-character string from invoice number/date/economic code, despite official Moadian tax IDs being issued by the tax platform. The prior `MoadianQrCode` component also drew a deterministic pseudo-QR matrix rather than encoding a standards-compliant QR symbol. These were potentially misleading in printed invoices.

Remediation on `main`:
- The generator is now a deprecated fail-closed compatibility shim returning an empty string; it no longer fabricates identifiers.
- New invoice creation stores no local tax serial until an official identifier is supplied. Corrective/cancellation linkage no longer synthesizes a reference ID.
- Printed invoice labels identify stored IDs as unverified, and a missing ID is explicitly shown as not yet received from the Moadian platform.
- The pseudo-QR SVG was replaced with a clear `QR رسمی تولید نشده` notice. The official JSON export remains explicitly marked draft/not validated and rejects an empty or malformed 22-character tax ID.
- Added `tests/moadian-qr-safety.test.ts` to the full `npm test` sequence. It asserts no SVG pseudo-code, no local ID synthesis in invoice workflows, the explicit missing-ID disclosure, and the fail-closed generator.

This remediation does not implement the official Moadian API, sandbox certification, or standards-compliant QR generation. Existing historical invoice metadata is not rewritten or deleted; previously stored IDs are labeled unverified and require reconciliation against the official platform. Accountant/tax advisor verification of annual parameters and official payload schema remains mandatory. No Production database data or statutory submissions were changed.


## Payroll statutory-base remediation — 2026-12-08

The payroll review identified three implementation gaps against the 1405 statutory sources: eligible child allowance was included in the insurable wage base; approved housing/household-consumption/child allowances were included in the payroll tax base; and the TTMS salary CSV independently reconstructed taxable income instead of exporting the payroll engine's computed value.

Implemented on `main`:
- Insurable wage now excludes eligible child allowance while retaining housing, household-consumption and overtime amounts in the insurance base; the official daily ceiling still applies to the actual period days.
- 1405 taxable income now excludes approved monthly housing allowance up to 9,000,000 IRR, household-consumption allowance up to 22,000,000 IRR, and eligible child allowance up to the configured per-child cap. The employee insurance share is then deducted from the taxable base.
- TTMS CSV now exports `PayrollCalculation.taxableIncome`, avoiding a second, inconsistent formula.
- Statutory settings expose all three exemption caps for accountant review. 1404 and unknown/future-year defaults are explicit zero until that year's rules are entered and verified.
- Previously stored custom statutory profiles missing the new fields are merged with year defaults but forcibly downgraded to provisional, invalidating prior approval and blocking official exports until the accountant re-reviews and approves them.
- Regression tests cover the insurance exclusion, 1405 tax exemptions, TTMS output parity and legacy-profile reapproval.

Source references reviewed: Social Security 1405 wage-base circular (7 Ordibehesht 1405), including 7× daily minimum-wage ceiling and the 22m food / 9m housing / 5m marriage allowances subject to insurance; Tax Administration circular `200/1405/59` dated 27 Mehr 1405, clarifying customary approved housing, family/child and household-consumption benefits as non-taxable. The child/family allowance insurance exclusion follows the Social Security contribution rules. Useful reproduced source texts: https://hoghogh.ai/circulars/c-37c3a40f and https://www.ekhtebar.ir/بخشنامه-معافیت-مالیاتی-حق-مسکن-و-حق-اولاد-کارمندان/ .

**Remaining payroll scope:** the Employee model does not yet represent the 5,000,000 IRR monthly marriage allowance (حق تأهل) specified for 1405, so payroll gross pay and insurance can still be understated for eligible married employees. It needs an explicit employee eligibility/input field and tax treatment confirmed by the accountant. The 1405 tax circular's effective-date/retroactivity must also be confirmed before recalculating earlier monthly periods. The 1405 values remain provisional and official DSK/TTMS exports stay blocked until the company accountant verifies the year's settings.

Latest full CI passed on source commit `cc5cedeb9ea894681cf9562d26bba3835c268af9`: dependency audit, TypeScript, ESLint, full test suite, production build and delivery manifest/SHA-256 verification. Pages artifact build/upload also passed; deploy remained skipped by the explicit release approval gate. Automated delivery-manifest refresh advanced main to `a59d7fa42124392631a6cb81e35c3b90944cb412`. No Production database, payroll records, tax submissions, Worker, secrets, routes, bindings or traffic allocations were changed.


## Follow-up — marriage allowance modelled; tax treatment remains provisional — 2026-12-08

The prior note that the Employee model lacked the 1405 marriage allowance is superseded by this follow-up:
- Added accountant-controlled `maritalAllowanceEligible` on Employee and a 5,000,000 IRR/month 1405 statutory parameter.
- Eligible marriage allowance now contributes to gross pay, the insured wage base and employer cost. It remains taxable by default; a separate tax-exemption cap is configurable but defaults to zero until the accountant confirms whether and to what extent the 1405 tax circular's “family allowance” treatment covers this benefit.
- ReportsView now exposes a permission-gated per-employee eligibility checkbox. The statutory review panel exposes both the allowance amount and any tax-exempt cap.
- Legacy custom statutory profiles missing the marriage-allowance fields are also downgraded to provisional and require reapproval.
- Added regression coverage for gross pay, insured wage, employee insurance and taxable income when marriage allowance is enabled.

The 1405 social-security wage-base circular lists the 5,000,000 IRR marriage allowance among the amounts employers must report and insure. The remaining legal question is its income-tax exemption treatment and the circular's effective date for prior payroll periods; those remain explicit accountant sign-off items. No Production payroll records were changed.

Full CI passed on source commit `93577d427ae4f94f43c9bbe6807ae6fc28b43400`: npm audit, TypeScript, ESLint, full test suite, production build and delivery manifest/SHA-256 verification. Pages artifact build/upload passed; deploy remained skipped by release approval gate. Automated delivery-manifest refresh advanced main to `ea416fc40133f53dff5588ad6a4d5d83f9b1b088`.


## Payroll tax circular effective-date remediation — 2026-12-08

A further review found that circular 200/1405/59 expressly replaces the previous interpretation **from its issue date, 1405/07/27**. The earlier implementation applied the new per-benefit exemptions to all 1405 months. That was too broad: circular 200/1403/39 had previously used an aggregate “customary limit” ratio (11.7% for 1402 and earlier, with the 1405 ratio not established here), not the current per-item exemption caps.

Implemented on `main`:
- `calculateEmployeePayroll` now accepts an explicit benefit-exemption proration factor and defaults to zero (fail closed) when the period's legal treatment is not established.
- TTMS export resolves Persian/Latin month labels and Persian/Arabic numerals.
- For 1405 Farvardin through Shahrivar, TTMS export is blocked because the prior aggregate customary-limit treatment is not modelled or reconciled at employer-wide level.
- Mehr 1405 TTMS export is blocked because the circular took effect on day 27 and the treatment of a full monthly payroll versus only post-issuance days needs accountant confirmation. No 4/30 or full-month assumption is silently made.
- Aban onward applies the 1405 per-benefit caps to TTMS payroll tax calculation. Other fiscal years retain zero automatic benefit exemption unless a separately reviewed rule is provided.
- DSK social-insurance export is unaffected by this tax-period gate; its insured-wage calculation still includes the 1405 marriage allowance and excludes eligible child allowance.
- Regression tests cover the pre-effective period block, Mehr ambiguity block, Aban activation, Persian/Latin month labels, DSK/TTMS marriage allowance parity, and tax base consistency.

**Accountant decisions still required:** identify and verify the annual aggregate customary-limit ratio applicable to 1405 before 27 Mehr (the 11.7% ratio found in the cited historical source applies to 1402 and earlier, not established here for 1405); decide how the 27 Mehr effective date applies to Mehr monthly payroll; verify the tax treatment of marriage allowance (the current cap remains zero because the circular names family allowance/child allowance but does not expressly name “حق تأهل”); and approve the statutory profile before any official export. These are deliberate fail-closed gates, not claims that earlier tax periods are complete.

Sources reviewed:
- Circular 200/1405/59, dated 1405/07/27, says the replacement clause applies from issuance and identifies housing, family allowance, child allowance and household-consumption benefits as customary within limits: https://www.ekhtebar.ir/بخشنامه-معافیت-مالیاتی-حق-مسکن-و-حق-اولاد-کارمندان/ and https://hoghogh.ai/circulars/c-a051712e
- Prior circular 200/1403/39, clause 3, sets the former aggregate customary-limit ratio: https://dl.hesabdanan.com/library/circular/1403-39.pdf#page=2
- Social Security 1405 wage-base circular (1405/02/07) lists housing, household-consumption and marriage allowance among insurable benefits: https://hoghogh.ai/circulars/c-37c3a40f

Validation: CI run `47921813023` passed npm audit, TypeScript, ESLint, full test suite, production build and delivery manifest/SHA-256 verification on source commit `85a37e83addd35e0f5d77841f884b5123891fb4c`. Pages artifact build/upload run `47921812778` passed; deployment remained gated off. Browser/responsive QA run `47921588738` on code checkpoint `a43791d7985ec417d8e45f2f59d1923458d9c270` was still in progress at the time of this note. CI manifest refresh advanced `main` to `21733ad615bc679530f03fdb60bc712b328663ab`. No Production payroll data, tax submissions, DB schema, Worker, secrets, routes, bindings or traffic allocations were changed.


### Validation follow-up — 2026-12-08

The prior “Browser/responsive QA still in progress” status above is superseded. Browser and responsive UI QA run `47922236560` completed successfully on source checkpoint `b46a922d3ab33db5c89c8f76ab87fae4caf6c268`: production bundle and entry-budget check, pinned Playwright, Chromium, Firefox, WebKit installation, and cross-browser/mobile/tablet/three-context smoke tests all passed. This run contains the current application source for the payroll tax effective-date controls; the subsequent change on `main` only corrected test-regex escaping and documentation wording.

The corrected full CI run `47922479316` passed on test checkpoint `a47bfb7b163a6e6fb716c20b0bb90f94f86c6ea8`: dependency audit (0 vulnerabilities reported), TypeScript, ESLint, full test suite, production build and delivery manifest/SHA-256 verification. Pages artifact build/upload run `47922479209` passed; production deployment remained skipped by the release approval gate. Automated manifest refresh advanced `main` to `9c5a5cd9578a71431d71cb2e6e0f71b8fec6b265`.

The 11.7% ratio clarification above is intentional: the cited historical announcement applies to 1402 and earlier, and no 1405 pre-27 Mehr annual ratio has been established from the sources reviewed. The TTMS gate therefore remains closed for those periods pending accountant verification. No Production payroll data or submissions were changed.


## GDPR privacy-screening refinement — 2026-12-08

The internal privacy/legal register now contains a conditional GDPR screening worksheet covering Article 30 records of processing, the narrow Article 30(5) small-organization exception, Article 35 DPIA threshold and content, Article 36 prior consultation where residual high risk remains, Article 88 national employment rules, and Articles 33–34 breach notification and communication.

Important scope distinctions recorded:
- Payroll functionality alone does not automatically make a DPIA mandatory; the controller must assess whether the actual processing is likely to result in high risk, including scale, employee/national identifier data, systematic monitoring or evaluation, automated decisions, vulnerable data subjects and likely consequences.
- The Article 30(5) exception is not safely assumed for recurring payroll/accounting operations; it excludes non-occasional processing and processing likely to create risk, among other conditions.
- A processor's notice to the controller without undue delay is distinct from the controller's supervisory-authority notification obligation (without undue delay and, where feasible, within 72 hours where the breach is likely to result in risk).
- EEA applicability, controller/processor roles, national employment law, legal bases, DPO status and actual notification duties remain counsel/owner decisions. This is not a legal opinion or GDPR compliance claim.

Official references: GDPR Articles 30, 32–36 and 88 (https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng/); European Commission DPIA overview (https://commission.europa.eu/law/law-topic/data-protection/information-business-and-organisations/obligations_en); EDPB SME guide (https://www.edpb.europa.eu/sme/be-compliant/be-compliant_en).

No application code, Production configuration, customer data or deployment was changed. The privacy/legal launch gate remains open pending actual owner/counsel inputs and approvals.


## Repository governance recheck — 2026-12-08

A fresh read-only GitHub API check of `main` reports `protected: false`; the repository rulesets endpoint returned an empty list (`[]`). The branch-protection detail endpoint is not readable through the current GitHub integration (403), so no additional required-check or force-push settings are inferred from that endpoint. The observable branch flag and empty ruleset list are sufficient to keep branch governance as an open release blocker.

Required owner/admin action outside this integration: protect `main`; require the successful CI workflow/checks for merges; prohibit force-push and branch deletion; require review for security-sensitive changes; and ensure administrators are covered by the policy or document an explicit exception. Recheck the effective rules after configuration. No repository protection settings were changed because the connected integration exposes read-only repository access for these controls.

Current main source includes the GDPR screening worksheet update. Documentation-only CI/Pages runs are being evaluated separately; do not infer the final head SHA is CI-verified until its own run completes.
