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
- Cloud snapshots are created server-side through an atomic PostgreSQL RPC, hash-checked, and retained with a three-snapshot policy. See `tests/supabase-cloud-snapshots.test.ts`.
- **Cloud snapshot restore is not currently an in-app restore workflow.** The Settings UI downloads a cloud snapshot as JSON; it does not apply the snapshot to normalized live tables or local IndexedDB. Treat cloud snapshots as verified export/recovery material until a separately reviewed restore/import path is implemented and tested.
- Device authentication uses signed sessions and per-device protected secrets, with server-side trusted-device records and rate limiting. See `tests/device-auth-contract.test.ts`.
- Local backup code keeps IndexedDB snapshots and a synchronous localStorage recovery slot. The UI supports local snapshot restore and download/import paths; selected-folder backup depends on browser filesystem support and user permission.
- The domestic/local PeerJS server deployment template and Windows launcher are in `deploy/mesh-signaling/`.

## Known blockers / not yet proven

1. **Physical three-device test:** not run. CI/static contract tests do not prove radio/network behavior, browser lifecycle behavior, or real-world convergence.
2. **Offline LAN HTTPS:** the Windows signaling launcher requires a certificate trusted by both Android devices and Windows. A self-signed certificate that is not trusted on every client will fail from the HTTPS PWA. No certificate, local DNS mapping, or Windows firewall rule is provisioned by this repository.
3. **Domestic network path:** no domestic server has been provisioned or verified reachable from the intended Iranian networks. Server location alone does not prove domestic routing.
4. **TURN:** no TURN service/credentials are provisioned. Same-LAN host candidates may be enough for the first LAN test; cross-network/NAT-restricted scenarios need a reachable TURN service.
5. **Cloud storage configuration:** verify live environment bindings, storage quotas, credentials, and scheduled worker execution in the actual Supabase/Cloudflare projects. Source code and CI cannot prove live secrets or provider-side configuration.
6. **Device enrollment:** verify all three physical devices are enrolled under the intended labels, and test revocation/recovery without rotating or exposing device secrets.
7. **Recovery drill:** verify restore from a local IndexedDB snapshot, exported file, and selected folder using a disposable test workspace. Cloud snapshots are currently downloadable exports, not an in-app restore source; a safe normalized-record cloud restore workflow remains a separate implementation task.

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

- With internet available, create and download a cloud snapshot; verify its hash and metadata.
- Confirm scheduled snapshot execution and retention in the provider dashboard/logs.
- Repeat with public internet blocked but the intended domestic route enabled. Verify actual reachability before claiming domestic support.
- If cross-network ICE fails, configure short-lived TURN credentials and repeat connection tests.

### E. Recovery and device loss

- On a disposable workspace, restore local IndexedDB snapshots, exported JSON backups, and selected-folder backups to a clean test profile.
- For cloud snapshots, verify download, SHA-256 integrity, record counts, and workspace identity. Do not write a downloaded cloud snapshot into live tables until a transactional restore path with pre-restore safety snapshot, schema validation, authorization, and rollback has been implemented.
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
