# Billion three-device release readiness

This document separates implemented software from infrastructure and physical-device verification. A green CI run is not evidence that three physical devices have synchronized successfully.

## Target topology

- Android phone A, Android phone B, Windows laptop.
- Each device keeps its own IndexedDB workspace and local outbox.
- PeerJS is signaling only. WebRTC data channels carry peer traffic; TURN is only a fallback relay when ICE cannot establish a direct path.
- Supabase snapshots are an additional recovery path, not the sole copy of workspace data.
- The three devices must use distinct approved device identities and the same strong mesh passphrase. Device secrets and the mesh passphrase must not be committed to source control or shared in screenshots/logs.

## Current implementation evidence

- Local-first storage, outbox, peer mesh, ACK/retry handling, merge logic, tombstones, and cloud snapshot APIs exist in the application.
- Cloud snapshots are created server-side through an atomic PostgreSQL RPC, hash-checked, and retained with a three-snapshot policy. All three currently retained production snapshots were rechecked against the stored SHA-256, byte size, record count, workspace ID, and schema version.
- Cloud snapshot download now calls a service-role-only PostgreSQL verification RPC. It returns PostgreSQL's exact canonical JSON text; the client independently recomputes SHA-256 and compares the parsed payload before accepting a restore.
- Settings now provides guarded cloud restore to the current device. It requires the authenticated workspace ID to match, an empty sync outbox, local database availability, a valid snapshot schema and record count, and a pre-restore local snapshot that is written and read back before import. It does not perform a destructive server-wide rollback; later sync reconciles newer server data and conflicts.
- Device authentication uses signed sessions and per-device protected secrets, with server-side trusted-device records and rate limiting. See `tests/device-auth-contract.test.ts`.
- Local backup persistence now reports success only after IndexedDB commit or a read-back-verified localStorage fallback. Local restore verifies its checksum and creates a verified pre-restore copy; it refuses to replace data while operations are pending in the sync outbox.
- Historical note: an earlier Worker release used version 29. The current Production rollout checked on 2026-12-07 is v35 at 1% / v30 at 99%; no Worker deployment, binding, route or traffic change was made during this audit.
- Cloud snapshots cover normalized database records and workspace extensions. They do **not** currently include binary attachments or the locally stored company profile photo; use local JSON/folder backups for those until a dedicated object-storage path is provisioned.
- The domestic/local PeerJS server deployment template and Windows launcher are in `deploy/mesh-signaling/`.

## Current audit additions — 2026-12-07

- A local-only Supabase integration test now creates synthetic admin, accountant and store-clerk device identities, consumes the initial single-use bootstrap grant, exercises allow/deny RBAC cases, verifies an accounting-batch idempotent retry, and confirms a mismatched request hash is rejected. All test rows are rolled back. This proves database role logic in a disposable local stack, not physical device sync.
- Playwright browser QA creates three independent mobile browser contexts and checks application boot, responsive overflow and uncaught errors across Chromium, Firefox and WebKit. Browser contexts are not equivalent to three physical phones/laptops and do not prove PeerJS/WebRTC convergence.
- New manual backup downloads use PBKDF2-HMAC-SHA-256 (600,000 iterations) and AES-256-GCM. New rolling and pre-update safety snapshots in IndexedDB/localStorage use AES-256-GCM with a non-extractable device-local key; legacy plaintext snapshots remain readable and are migrated only after verified restore. Primary operational IndexedDB tables, outbox and other application state are still not independently encrypted at the application layer; keep device OS/browser profile security in scope.
- DSK/TTMS payroll exports now accept the actual period day count and use the capped insurable wage base. Child allowance is only applied after per-employee eligibility is explicitly confirmed. These controls do not replace physical sync/recovery acceptance.

- A separate Cloudflare validation Worker completed a real end-to-end synthetic DB suite in GitHub Actions run `47862909599`: scrypt reference match, workspace/device insert, duplicate-operation rejection, same-workspace restore, cross-workspace restore rejection, fixture cleanup and one-time-token consumption. The Worker secret and workers.dev exposure were removed/disabled after the run. This is not a physical-device sync test or a complete Production login-cookie test; see `docs/ISOLATED_VALIDATION_WORKER_RESULT_2026-12-07.md`.

## Known blockers / not yet proven

1. **Physical three-device test:** not run. CI/static contract tests do not prove radio/network behavior, browser lifecycle behavior, or real-world convergence.
2. **Offline LAN HTTPS:** the Windows signaling launcher requires a certificate trusted by both Android devices and Windows. A self-signed certificate that is not trusted on every client will fail from the HTTPS PWA. No certificate, local DNS mapping, or Windows firewall rule is provisioned by this repository.
3. **Domestic network path:** no domestic server has been provisioned or verified reachable from the intended Iranian networks. Server location alone does not prove domestic routing.
4. **TURN:** no TURN service/credentials are provisioned. Same-LAN host candidates may be enough for the first LAN test; cross-network/NAT-restricted scenarios need a reachable TURN service.
5. **Attachment storage:** Supabase Storage is not provisioned for binary attachments/profile images. Database snapshots cover normalized records and workspace extensions only; the local file/folder backup path remains necessary for media.
6. **Device enrollment:** only one active trusted device is currently enrolled in the production workspace; the two Android phones and Windows laptop still need individual enrollment and physical revocation/recovery tests.
7. **Recovery drill:** the production snapshot integrity check has passed for all three retained snapshots, and guarded restore code is in place. A full restore drill on a disposable device/workspace is still required before relying on disaster recovery.

## Required acceptance tests

Run these in order and record device label, app build, network type, start/end time, and result. Use synthetic test records, not live financial data.

### A. Baseline and local persistence

- Create a synthetic voucher, invoice, product, attachment, and profile change on each device.
- Reload and fully close/reopen each app; verify each device retains its own changes.
- Confirm the outbox retains undelivered operations while peers are unavailable.
- Verify local backup checksum and record counts before attempting any restore.

### B. Three-device full mesh

- Connect all three devices on the same Wi-Fi with public internet disabled.
- Confirm each device has a unique approved identity and identical mesh passphrase.
- Verify all three peer links become connected (or document the intended topology if one pair is relayed).
- Create one unique operation on each device. Verify all devices converge to the same canonical values.
- Disconnect one device, create changes on the other two, reconnect it, and verify replay and convergence.
- Repeat with two devices offline, then reconnect both.
- Verify duplicate delivery is idempotent and no operation is marked delivered before durable import.

### C. Conflict and integrity

- Edit the same record on two devices while disconnected; reconnect in different orders.
- Verify deterministic merge, tombstone behavior, audit trail, and no resurrection of deleted records.
- Exercise equal timestamps and same-device tie cases.
- Compare stable hashes and record counts on all three devices after convergence.

### D. Cloud and domestic path

- With internet available, create and download a cloud snapshot; verify its server-side and client-side SHA-256 checks, canonical payload equality, workspace ID, record count, and size metadata.
- Confirm scheduled snapshot execution and three-version retention in the provider dashboard/logs.
- On a disposable workspace, restore a cloud snapshot and verify the pre-restore guard, empty-outbox gate, and subsequent conflict-aware sync.
- Repeat with public internet blocked but the intended domestic route enabled. Verify actual reachability before claiming domestic support.
- If cross-network ICE fails, configure short-lived TURN credentials and repeat connection tests.

### E. Recovery and device loss

- On a disposable workspace, restore local IndexedDB snapshots, exported JSON backups, and selected-folder backups to a clean test profile.
- For cloud snapshots, use the guarded Settings restore flow. Verify SHA-256, schema, workspace ID, record count, empty outbox, and read-back of the pre-restore local snapshot before import.
- Simulate loss of one device; confirm the other two retain complete data.
- Re-enroll/recover the replacement device using the approved recovery flow; verify no silent replacement of an existing device secret.
- Revoke a test device and confirm it cannot authenticate or join the mesh.
- Confirm recovery does not overwrite newer records without an explicit, reviewed restore procedure.

## Windows LAN host checklist

1. Install a supported Node.js LTS release on the Windows laptop.
2. Choose a stable LAN hostname and make it resolve to the laptop's current private IP on both Android phones.
3. Provision a TLS certificate whose SAN matches that hostname/IP and install its issuing CA as trusted on every client where required.
4. Place certificate files at the exact paths described in `deploy/mesh-signaling/README.md`.
5. Run `deploy/mesh-signaling/start-windows.ps1`; keep the process alive.
6. Allow inbound TCP 9000 only on the Windows Private network profile.
7. Configure the same signaling URL and PeerServer key on all devices.
8. Start with empty ICE servers on the same LAN; add STUN/TURN only if the connection diagnostics show they are needed.
9. Disable public internet and execute sections A-C.

## Release gate

Do not mark Billion's three-device offline capability as production-verified until sections A-C pass on the actual two Android phones and Windows laptop. Do not mark domestic connectivity as verified until section D passes from the intended domestic networks. Do not claim disaster recovery readiness until section E passes with checksums and record-count reconciliation.

Never use live accounting data for destructive restore drills. Preserve at least one independently verified backup before any migration, reset, or restore.
