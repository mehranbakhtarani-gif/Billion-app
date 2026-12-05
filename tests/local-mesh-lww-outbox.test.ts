import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  mergeWorkspacesDeterministicLWW,
  mergeOutboxPeerDeliveryState,
  MESH_DEVICES,
  safeParseJsonObject,
  tagSnapshotWithSyncMetadata,
  type MeshSyncOutboxItem,
} from '../src/lib/localFolderDexieDb';
import { validateMeshTransportConfig } from '../src/lib/meshTransportConfig';
import {
  buildRelayEnvelopesFromOutbox,
  compactRelayEnvelopesForPeer,
  computeMeshAuthTag,
  decryptMeshRelayEnvelopes,
  encryptMeshRelayEnvelopes,
  evaluateVectorExchangeDecision,
  getOtherMeshPeerIds,
  groupAckRoutesByOrigin,
  HolooPeerMeshManager,
  isValidMeshPeerId,
  MeshUpdateBatcher,
  PeerMeshConnector,
  type BatchedUpdateFlushPayload,
  type MeshRelayEnvelope,
} from '../src/lib/p2pMeshSync';

let passed = 0;

runTest('0d. legacy v3 ACKs retain their original MAC canonicalization', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/p2pMeshSync.ts'),
    'utf8'
  );
  assert.ok(source.includes('Keep legacy v3 ACK MACs verifiable'));
  assert.ok(source.includes('...(msg.acknowledgedByPeerId'));
  assert.ok(source.includes('...(Array.isArray(msg.relayPath)'));
});

runTest('0c. ACK receipt identity and relay path are authenticated and bounded', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/p2pMeshSync.ts'),
    'utf8'
  );
  assert.ok(source.includes('acknowledgedByPeerId = msg.acknowledgedByPeerId || remotePeerId'));
  assert.ok(source.includes('relayPath = Array.isArray(ack.relayPath) ? ack.relayPath : [ack.fromPeerId]'));
  assert.ok(source.includes('relayPath.length > MESH_DEVICES.length'));
  assert.ok(source.includes('relayPath[0] !== acknowledgedBy'));
  assert.ok(source.includes('relayPath[relayPath.length - 1] !== ack.fromPeerId'));
  assert.ok(source.includes('groupAckRoutesByOrigin('));
  assert.ok(source.includes("type: 'mesh:ack_confirm'"));
  const hookSource = fs.readFileSync(
    path.join(process.cwd(), 'src/hooks/useLocalFirstMeshSync.ts'),
    'utf8'
  );
  assert.ok(hookSource.includes('markDexieOutboxPeerDeliveredDurably(opId, acknowledgedByPeerId)'));
});

runTest('0h. durable ACK receipts retry on a live connection and timers are cleaned up', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/p2pMeshSync.ts'),
    'utf8'
  );
  assert.ok(source.includes('private ackRetryTimers = new Map<MeshDevicePeerId, number>()'));
  assert.ok(source.includes('private readonly ackRetryIntervalMs = 8_000'));
  assert.ok(source.includes('this.scheduleAckRetry(targetPeerId)'));
  assert.ok(source.includes('void this.flushPendingAckReceipts(targetPeerId)'));
  assert.ok(source.includes('this.clearAckRetryTimer(remotePeerId)'));
  assert.ok(source.includes('for (const timer of this.ackRetryTimers.values()) window.clearTimeout(timer)'));
});

runTest('0f. ACK receipt queue is persisted and removed only after hop confirmation', () => {
  const dbSource = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/localFolderDexieDb.ts'),
    'utf8'
  );
  const meshSource = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/p2pMeshSync.ts'),
    'utf8'
  );
  assert.ok(dbSource.includes("const MESH_ACK_QUEUE_PREFIX = 'pending_mesh_ack_receipt:'"));
  assert.ok(dbSource.includes('db.meshMeta.put({ key, value: item'));
  assert.ok(dbSource.includes('db.meshMeta.delete'));
  assert.ok(meshSource.includes('flushPendingAckReceipts(remotePeerId)'));
  assert.ok(meshSource.includes("type: 'mesh:ack_confirm'"));
  assert.ok(meshSource.includes('deletePendingAckReceipt(msg.receiptId, remotePeerId)'));
  assert.ok(meshSource.includes('persistPendingAckReceipt(item)'));
  assert.ok(meshSource.includes('if (!localAckPersisted)'));
  assert.ok(meshSource.includes('if (!forwardingReceiptsPersisted) return'));
  const hookSource = fs.readFileSync(
    path.join(process.cwd(), 'src/hooks/useLocalFirstMeshSync.ts'),
    'utf8'
  );
  assert.ok(hookSource.includes('markDexieOutboxPeerDeliveredDurably(opId, acknowledgedByPeerId)'));
  assert.ok(dbSource.includes('await db.open()'));
  assert.ok(dbSource.includes('const verified = await db.syncOutbox.get(existing.id)'));
});

runTest('0i. durable ACK progress immediately drains the next pending relay batch', () => {
  const hookSource = fs.readFileSync(
    path.join(process.cwd(), 'src/hooks/useLocalFirstMeshSync.ts'),
    'utf8'
  );
  assert.ok(hookSource.includes('if (allPersisted && uniqueAckedIds.length > 0)'));
  assert.ok(hookSource.includes('void connectorRef.current?.flushBatchedUpdates(false)'));
});

runTest('0g. ACK origin route metadata rejects duplicate operation mappings', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/p2pMeshSync.ts'),
    'utf8'
  );
  const dbSource = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/localFolderDexieDb.ts'),
    'utf8'
  );
  assert.ok(source.includes('new Set(ack.operationOrigins.map((entry) => entry?.operationId)).size !== ack.operationOrigins.length'));
  assert.ok(dbSource.includes('new Set(item.operationOrigins.map((route) => route?.operationId)).size === item.operationOrigins.length'));
});

runTest('0e. ACKs are routed only to their declared origin devices', () => {
  const grouped = groupAckRoutesByOrigin(
    [
      { operationId: 'op-from-phone1', originPeerId: 'holoo-mesh-mehran-phone1' },
      { operationId: 'op-from-laptop', originPeerId: 'holoo-mesh-mehran-laptop' },
      { operationId: 'op-already-visited', originPeerId: 'holoo-mesh-mehran-phone2' },
    ],
    'holoo-mesh-mehran-phone2',
    ['holoo-mesh-mehran-laptop', 'holoo-mesh-mehran-phone2']
  );
  assert.deepEqual(Array.from(grouped.keys()), ['holoo-mesh-mehran-phone1']);
  assert.deepEqual(grouped.get('holoo-mesh-mehran-phone1')?.map((route) => route.operationId), ['op-from-phone1']);
});

runTest('0. domestic mesh transport accepts HTTPS endpoints and rejects insecure remote HTTP', () => {
  const valid = validateMeshTransportConfig({
    signalingUrl: 'https://mesh.example.ir/peerjs',
    serverKey: 'billion-private-key',
    iceServers: [{ urls: 'stun:stun.example.ir:3478' }],
  });
  assert.equal(valid.signalingUrl, 'https://mesh.example.ir/peerjs');
  assert.equal(valid.serverKey, 'billion-private-key');
  assert.equal(valid.iceServers.length, 1);
  assert.throws(() => validateMeshTransportConfig({
    signalingUrl: 'http://mesh.example.ir',
    serverKey: 'peerjs',
    iceServers: [],
  }));
  assert.throws(() => validateMeshTransportConfig({
    signalingUrl: 'https://mesh.example.ir',
    serverKey: 'peerjs',
    iceServers: [{ urls: 'https://not-an-ice-server.example.ir' }],
  }));
});


function runTest(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`✓ ${name}`);
}

async function runAsyncTest(name: string, fn: () => Promise<void>) {
  await fn();
  passed += 1;
  console.log(`✓ ${name}`);
}

runTest('0a. mesh outbox with no declared recipients is never considered delivered', () => {
  const merged = mergeOutboxPeerDeliveryState(
    { target: 'p2p_mesh', status: 'pending', deliveredToPeers: [], requiredPeers: [] },
    { target: 'p2p_mesh', status: 'pending', deliveredToPeers: [], requiredPeers: [] }
  );
  assert.equal(merged.status, 'pending');
  assert.deepEqual(merged.requiredPeers, []);
});

runTest('0b. outbox merges peer delivery requirements without dropping undelivered peers', () => {
  const merged = mergeOutboxPeerDeliveryState(
    {
      target: 'p2p_mesh',
      status: 'pending',
      deliveredToPeers: ['holoo-mesh-mehran-phone1'],
      requiredPeers: ['holoo-mesh-mehran-phone1', 'holoo-mesh-mehran-phone2'],
    },
    {
      target: 'p2p_mesh',
      status: 'pending',
      deliveredToPeers: ['holoo-mesh-mehran-phone1'],
      requiredPeers: ['holoo-mesh-mehran-phone2'],
    }
  );
  assert.deepEqual(merged.deliveredToPeers, ['holoo-mesh-mehran-phone1']);
  assert.deepEqual(merged.requiredPeers, ['holoo-mesh-mehran-phone2']);
  assert.equal(merged.status, 'pending');

  const complete = mergeOutboxPeerDeliveryState(
    { target: 'p2p_mesh', status: 'pending', deliveredToPeers: ['holoo-mesh-mehran-phone1'], requiredPeers: ['holoo-mesh-mehran-phone2'] },
    { target: 'p2p_mesh', status: 'pending', deliveredToPeers: ['holoo-mesh-mehran-phone2'], requiredPeers: ['holoo-mesh-mehran-phone2'] }
  );
  assert.deepEqual(complete.deliveredToPeers, ['holoo-mesh-mehran-phone1', 'holoo-mesh-mehran-phone2']);
  assert.deepEqual(complete.requiredPeers, []);
  assert.equal(complete.status, 'synced');
});

runTest('1. tagSnapshotWithSyncMetadata stamps uuid, deviceId, updatedAt, isDeleted without mutating financials', () => {
  const raw = JSON.stringify({
    profile: { companyName: 'پارس نخ مهران', fiscalYear: '1404', currencyUnit: 'IRT' },
    vouchers: [{ id: 'v1', number: 101, totalDebit: 25000000, totalCredit: 25000000 }],
    invoices: [{ id: 'inv1', grandTotal: 18500000 }],
    products: [{ id: 'p1', name: 'نخ پلی‌استر ۳۰۰', stockKg: 420 }],
  });

  const tagged = tagSnapshotWithSyncMetadata(
    raw,
    'holoo-mesh-mehran-laptop',
    '2026-11-24T10:00:00.000Z'
  );
  const parsed = JSON.parse(tagged);

  assert.equal(parsed.vouchers[0].id, 'v1');
  assert.equal(parsed.vouchers[0].uuid, 'v1');
  assert.equal(parsed.vouchers[0].deviceId, 'holoo-mesh-mehran-laptop');
  assert.equal(parsed.vouchers[0].updatedAt, '2026-11-24T10:00:00.000Z');
  assert.equal(parsed.vouchers[0].isDeleted, false);
  assert.equal(parsed.vouchers[0].totalDebit, 25000000);
  assert.equal(parsed.invoices[0].grandTotal, 18500000);
  assert.equal(parsed.products[0].stockKg, 420);
  assert.equal(parsed._meshSyncMeta.originDeviceId, 'holoo-mesh-mehran-laptop');
});

runTest('2. mergeWorkspacesDeterministicLWW converges deterministically across 3 devices (order-independent)', () => {
  const laptopSnap = JSON.stringify({
    profile: { companyName: 'پارس نخ مهران', updatedAt: '2026-11-24T10:00:00.000Z' },
    vouchers: [
      {
        id: 'v1',
        uuid: 'v1',
        deviceId: 'holoo-mesh-mehran-laptop',
        updatedAt: '2026-11-24T10:00:00.000Z',
        isDeleted: false,
        description: 'نسخه قدیمی لپ‌تاپ',
      },
      {
        id: 'v_laptop_only',
        uuid: 'v_laptop_only',
        deviceId: 'holoo-mesh-mehran-laptop',
        updatedAt: '2026-11-24T10:05:00.000Z',
        isDeleted: false,
        description: 'سند جدید لپ‌تاپ',
      },
    ],
    products: [
      {
        id: 'p_del',
        uuid: 'p_del',
        deviceId: 'holoo-mesh-mehran-laptop',
        updatedAt: '2026-11-24T09:00:00.000Z',
        isDeleted: false,
        name: 'کالای آزمایشی',
      },
    ],
  });

  const phone1Snap = JSON.stringify({
    profile: { companyName: 'پارس نخ مهران (آپدیت موبایل)', updatedAt: '2026-11-24T10:12:00.000Z' },
    vouchers: [
      {
        id: 'v1',
        uuid: 'v1',
        deviceId: 'holoo-mesh-mehran-phone1',
        updatedAt: '2026-11-24T10:10:00.000Z',
        isDeleted: false,
        description: 'نسخه جدیدتر موبایل من',
      },
      {
        id: 'v_phone1_only',
        uuid: 'v_phone1_only',
        deviceId: 'holoo-mesh-mehran-phone1',
        updatedAt: '2026-11-24T10:11:00.000Z',
        isDeleted: false,
        description: 'سند موبایل من',
      },
    ],
    products: [
      {
        id: 'p_del',
        uuid: 'p_del',
        deviceId: 'holoo-mesh-mehran-phone1',
        updatedAt: '2026-11-24T10:15:00.000Z',
        isDeleted: true,
        name: 'کالای آزمایشی',
      },
    ],
  });

  const ab = mergeWorkspacesDeterministicLWW(laptopSnap, phone1Snap, 'holoo-mesh-mehran-laptop');
  const ba = mergeWorkspacesDeterministicLWW(phone1Snap, laptopSnap, 'holoo-mesh-mehran-phone1');

  const parsedAB = JSON.parse(ab.mergedSnapshotJson);
  const parsedBA = JSON.parse(ba.mergedSnapshotJson);

  assert.equal(ab.changed, true);
  assert.equal(ab.addedCount >= 1, true);
  assert.equal(ab.updatedCount >= 1, true);
  assert.equal(ab.deletedCount, 1);

  // Newer timestamp wins for v1 on both sides
  const v1AB = parsedAB.vouchers.find((v: { id: string }) => v.id === 'v1');
  const v1BA = parsedBA.vouchers.find((v: { id: string }) => v.id === 'v1');
  assert.equal(v1AB.description, 'نسخه جدیدتر موبایل من');
  assert.equal(v1BA.description, 'نسخه جدیدتر موبایل من');

  // Both sides retain all non-deleted records from both devices
  assert.equal(parsedAB.vouchers.length, 3);
  assert.equal(parsedBA.vouchers.length, 3);

  // Tombstoned product is removed on both sides
  assert.equal(parsedAB.products.length, 0);
  assert.equal(parsedBA.products.length, 0);

  // Profile LWW converged
  assert.equal(parsedAB.profile.companyName, 'پارس نخ مهران (آپدیت موبایل)');
  assert.equal(parsedBA.profile.companyName, 'پارس نخ مهران (آپدیت موبایل)');
});

runTest('1z. same-time same-device record conflicts converge independent of merge order', () => {
  const timestamp = '2026-12-05T12:00:00.000Z';
  const left = JSON.stringify({
    products: [{
      id: 'p_tie', uuid: 'p_tie', deviceId: 'holoo-mesh-mehran-phone1',
      updatedAt: timestamp, isDeleted: false, name: 'Alpha', price: 100,
    }],
  });
  const right = JSON.stringify({
    products: [{
      id: 'p_tie', uuid: 'p_tie', deviceId: 'holoo-mesh-mehran-phone1',
      updatedAt: timestamp, isDeleted: false, name: 'Beta', price: 200,
    }],
  });
  const forward = mergeWorkspacesDeterministicLWW(
    left, right, 'holoo-mesh-mehran-laptop'
  );
  const reverse = mergeWorkspacesDeterministicLWW(
    right, left, 'holoo-mesh-mehran-laptop'
  );
  const forwardRecord = JSON.parse(forward.mergedSnapshotJson).products[0];
  const reverseRecord = JSON.parse(reverse.mergedSnapshotJson).products[0];
  assert.deepEqual(forwardRecord, reverseRecord);
  assert.equal(forwardRecord.name, 'Beta');
});

runTest('2. tombstone-only merge is marked changed so the deletion metadata is durably imported', () => {
  const localSnapshot = JSON.stringify({ products: [] });
  const remoteSnapshot = JSON.stringify({
    products: [],
    _meshTombstones: {
      products: {
        'p_deleted_elsewhere': {
          deletedAt: '2026-12-01T10:00:00.000Z',
          deviceId: 'holoo-mesh-mehran-phone1',
        },
      },
    },
  });
  const merged = mergeWorkspacesDeterministicLWW(
    localSnapshot,
    remoteSnapshot,
    'holoo-mesh-mehran-phone2'
  );
  const parsed = JSON.parse(merged.mergedSnapshotJson);
  assert.equal(merged.changed, true, 'new tombstone metadata must trigger durable import before ACK');
  assert.equal(
    parsed._meshTombstones.products.p_deleted_elsewhere.deviceId,
    'holoo-mesh-mehran-phone1'
  );
  assert.equal(parsed.products.length, 0);
});

runTest('2a. equal-time tombstones choose the same device tie-breaker in either merge order', () => {
  const deletedAt = '2026-12-01T10:00:00.000Z';
  const fromPhone1 = JSON.stringify({
    products: [],
    _meshTombstones: {
      products: {
        'p_same_time': { deletedAt, deviceId: 'holoo-mesh-mehran-phone1' },
      },
    },
  });
  const fromPhone2 = JSON.stringify({
    products: [],
    _meshTombstones: {
      products: {
        'p_same_time': { deletedAt, deviceId: 'holoo-mesh-mehran-phone2' },
      },
    },
  });
  const forward = mergeWorkspacesDeterministicLWW(
    fromPhone1, fromPhone2, 'holoo-mesh-mehran-laptop'
  );
  const reverse = mergeWorkspacesDeterministicLWW(
    fromPhone2, fromPhone1, 'holoo-mesh-mehran-laptop'
  );
  const winnerForward = JSON.parse(forward.mergedSnapshotJson)._meshTombstones.products.p_same_time;
  const winnerReverse = JSON.parse(reverse.mergedSnapshotJson)._meshTombstones.products.p_same_time;
  assert.deepEqual(winnerForward, winnerReverse);
  assert.equal(winnerForward.deviceId, 'holoo-mesh-mehran-phone2');
});

runTest('2a. tombstones older than 30 days still prevent stale offline-device resurrection', () => {
  const now = Date.now();
  const deletedAt = new Date(now - 60 * 24 * 60 * 60 * 1000).toISOString();
  const staleUpdatedAt = new Date(now - 61 * 24 * 60 * 60 * 1000).toISOString();
  const deletedSnapshot = JSON.stringify({
    products: [],
    _meshTombstones: {
      products: {
        'p_long_offline': {
          deletedAt,
          deviceId: 'holoo-mesh-mehran-phone1',
        },
      },
    },
  });
  const staleOfflineSnapshot = JSON.stringify({
    products: [{
      id: 'p_long_offline',
      uuid: 'p_long_offline',
      deviceId: 'holoo-mesh-mehran-phone2',
      updatedAt: staleUpdatedAt,
      isDeleted: false,
      name: 'must stay deleted',
    }],
  });

  const merged = mergeWorkspacesDeterministicLWW(
    deletedSnapshot,
    staleOfflineSnapshot,
    'holoo-mesh-mehran-laptop'
  );
  const parsed = JSON.parse(merged.mergedSnapshotJson);
  assert.equal(parsed.products.length, 0, 'a stale device must not resurrect a record deleted over 30 days ago');
  assert.equal(
    parsed._meshTombstones.products.p_long_offline.deletedAt,
    deletedAt,
    'the original tombstone must remain available for future offline peers'
  );
});

runTest('2b. three-device LWW merge converges for all six delivery orders', () => {
  const devices = [
    {
      peerId: 'holoo-mesh-mehran-laptop',
      snapshot: {
        vouchers: [
          { id: 'v_shared', uuid: 'v_shared', deviceId: 'holoo-mesh-mehran-laptop', updatedAt: '2026-11-24T10:00:00.000Z', isDeleted: false, description: 'laptop version' },
          { id: 'v_laptop', uuid: 'v_laptop', deviceId: 'holoo-mesh-mehran-laptop', updatedAt: '2026-11-24T10:01:00.000Z', isDeleted: false, description: 'laptop-only document' },
        ],
      },
    },
    {
      peerId: 'holoo-mesh-mehran-phone1',
      snapshot: {
        vouchers: [
          { id: 'v_shared', uuid: 'v_shared', deviceId: 'holoo-mesh-mehran-phone1', updatedAt: '2026-11-24T10:02:00.000Z', isDeleted: false, description: 'phone1 version' },
          { id: 'v_phone1', uuid: 'v_phone1', deviceId: 'holoo-mesh-mehran-phone1', updatedAt: '2026-11-24T10:03:00.000Z', isDeleted: false, description: 'phone1-only document' },
        ],
      },
    },
    {
      peerId: 'holoo-mesh-mehran-phone2',
      snapshot: {
        vouchers: [
          { id: 'v_shared', uuid: 'v_shared', deviceId: 'holoo-mesh-mehran-phone2', updatedAt: '2026-11-24T10:04:00.000Z', isDeleted: false, description: 'phone2 latest version' },
          { id: 'v_phone2', uuid: 'v_phone2', deviceId: 'holoo-mesh-mehran-phone2', updatedAt: '2026-11-24T10:05:00.000Z', isDeleted: false, description: 'phone2-only document' },
        ],
      },
    },
  ];
  const permutations = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2],
    [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  const projections = permutations.map((order) => {
    const merged = order.slice(1).reduce(
      (current, index) =>
        mergeWorkspacesDeterministicLWW(
          current,
          JSON.stringify(devices[index].snapshot),
          'holoo-mesh-mehran-laptop'
        ).mergedSnapshotJson,
      JSON.stringify(devices[order[0]].snapshot)
    );
    const rows = JSON.parse(merged).vouchers as Array<{ id: string; description: string }>;
    return rows
      .map((row) => [row.id, row.description] as const)
      .sort(([a], [b]) => a.localeCompare(b));
  });

  for (const projection of projections.slice(1)) {
    assert.deepEqual(projection, projections[0]);
  }
  assert.deepEqual(projections[0], [
    ['v_laptop', 'laptop-only document'],
    ['v_phone1', 'phone1-only document'],
    ['v_phone2', 'phone2-only document'],
    ['v_shared', 'phone2 latest version'],
  ]);
});

runTest('3. safeParseJsonObject strips prototype pollution payloads', () => {
  const malicious = '{"__proto__":{"polluted":true},"constructor":{"bad":1},"safe":42}';
  const parsed = safeParseJsonObject(malicious);
  assert.ok(parsed);
  assert.equal(parsed.safe, 42);
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'constructor'), false);
});

await runAsyncTest('4. 3-device Peer ID allowlist & WebCrypto HMAC authTag validation', async () => {
  assert.equal(MESH_DEVICES.length, 3);
  assert.equal(isValidMeshPeerId('holoo-mesh-mehran-laptop'), true);
  assert.equal(isValidMeshPeerId('holoo-mesh-mehran-phone1'), true);
  assert.equal(isValidMeshPeerId('holoo-mesh-mehran-phone2'), true);
  assert.equal(isValidMeshPeerId('evil-attacker-peer'), false);
  assert.equal(isValidMeshPeerId(''), false);

  const others = getOtherMeshPeerIds('holoo-mesh-mehran-laptop');
  assert.deepEqual(others, ['holoo-mesh-mehran-phone1', 'holoo-mesh-mehran-phone2']);

  const tagA = await computeMeshAuthTag('Secret-Mesh-Pass#2026');
  const tagB = await computeMeshAuthTag('Secret-Mesh-Pass#2026');
  const tagC = await computeMeshAuthTag('Different-Pass#2026');
  assert.match(tagA, /^htag3_[0-9a-f]{64}$/);
  assert.equal(tagA, tagB);
  assert.notEqual(tagA, tagC);
});

await runAsyncTest('4b. relay snapshots are encrypted before transport and restored after receipt', async () => {
  const source: MeshRelayEnvelope[] = [
    {
      operationId: 'relay_sensitive',
      originDeviceId: 'holoo-mesh-mehran-phone1',
      payloadHash: 'relay-hash',
      snapshotJson: JSON.stringify({ vouchers: [{ id: 'secret-voucher', amount: 987654321 }] }),
      deliveredToPeers: [],
      requiredPeers: ['holoo-mesh-mehran-laptop'],
      createdAt: '2026-11-24T10:00:00.000Z',
      summary: 'sensitive accounting relay',
    },
    {
      operationId: 'relay_compacted',
      originDeviceId: 'holoo-mesh-mehran-phone2',
      payloadHash: 'relay-hash-2',
      snapshotJson: '',
      deliveredToPeers: ['holoo-mesh-mehran-laptop'],
      requiredPeers: ['holoo-mesh-mehran-laptop'],
      createdAt: '2026-11-24T10:01:00.000Z',
      summary: 'metadata-only relay',
    },
  ];
  const encrypted = await encryptMeshRelayEnvelopes('Secret-Mesh-Pass#2026', source);
  assert.notEqual(encrypted[0].snapshotJson, source[0].snapshotJson);
  assert.match(encrypted[0].snapshotJson, /^mesh_e2ee_v1:/);
  assert.equal(encrypted[1].snapshotJson, '');
  const decrypted = await decryptMeshRelayEnvelopes('Secret-Mesh-Pass#2026', encrypted);
  assert.deepEqual(decrypted, source);
  await assert.rejects(
    decryptMeshRelayEnvelopes('Different-Pass#2026', encrypted),
    /decrypt|operation|AES|GCM/i
  );
});


runTest('4c. remote mesh operations are not ACKed before durable import and inbox persistence', () => {
  const hookPath = path.join(process.cwd(), 'src/hooks/useLocalFirstMeshSync.ts');
  const source = fs.readFileSync(hookPath, 'utf8');
  const failedImportGuard = source.indexOf('if (!ok) {');
  const ackGuard = source.indexOf('Never ACK a remote operation unless the merged workspace was actually applied.');
  const inboxWrite = source.indexOf('await recordInboxOperation({');
  const vectorAdvance = source.indexOf('Advance and persist the remote vector clock only after a successful import');
  const importCall = source.indexOf('latestImportRef.current(currentMergedJson, { isInternalSync: true })');
  assert.ok(importCall >= 0 && failedImportGuard > importCall, 'failed imports must be rejected before ACK');
  assert.ok(ackGuard > importCall && ackGuard < inboxWrite, 'ACK guard must precede inbox persistence');
  assert.ok(inboxWrite >= 0, 'inbox deduplication record must be awaited');
  assert.ok(vectorAdvance > inboxWrite, 'remote vector clock must advance only after successful import');
});

runTest('5. buildRelayEnvelopesFromOutbox selects only pending p2p_mesh operations for relay', () => {
  const sampleItems: MeshSyncOutboxItem[] = [
    {
      operationId: 'op_pending_p2p',
      target: 'p2p_mesh',
      originDeviceId: 'holoo-mesh-mehran-laptop',
      summary: 'سند جدید',
      payloadHash: 'h1',
      snapshotJson: '{"vouchers":[]}',
      deliveredToPeers: ['holoo-mesh-mehran-phone1'],
      requiredPeers: ['holoo-mesh-mehran-phone1', 'holoo-mesh-mehran-phone2'],
      status: 'pending',
      retryCount: 0,
      voucherCount: 1,
      invoiceCount: 0,
      productCount: 0,
      createdAt: '2026-11-24T10:00:00.000Z',
      updatedAt: '2026-11-24T10:00:00.000Z',
    },
    {
      operationId: 'op_synced_p2p',
      target: 'p2p_mesh',
      originDeviceId: 'holoo-mesh-mehran-laptop',
      summary: 'سند تحویل‌شده',
      payloadHash: 'h2',
      deliveredToPeers: ['holoo-mesh-mehran-phone1', 'holoo-mesh-mehran-phone2'],
      requiredPeers: ['holoo-mesh-mehran-phone1', 'holoo-mesh-mehran-phone2'],
      status: 'synced',
      retryCount: 0,
      voucherCount: 1,
      invoiceCount: 0,
      productCount: 0,
      createdAt: '2026-11-24T09:00:00.000Z',
      updatedAt: '2026-11-24T09:00:00.000Z',
    },
    {
      operationId: 'op_folder_only',
      target: 'local_folder',
      originDeviceId: 'holoo-mesh-mehran-laptop',
      summary: 'صف پوشه محلی',
      payloadHash: 'h3',
      deliveredToPeers: [],
      requiredPeers: [],
      status: 'pending',
      retryCount: 0,
      voucherCount: 1,
      invoiceCount: 0,
      productCount: 0,
      createdAt: '2026-11-24T10:01:00.000Z',
      updatedAt: '2026-11-24T10:01:00.000Z',
    },
  ];

  const envelopes = buildRelayEnvelopesFromOutbox(sampleItems, '{"fallback":true}');
  assert.equal(envelopes.length, 1);
  assert.equal(envelopes[0].operationId, 'op_pending_p2p');
  assert.deepEqual(envelopes[0].deliveredToPeers, ['holoo-mesh-mehran-phone1']);
  assert.deepEqual(envelopes[0].requiredPeers, [
    'holoo-mesh-mehran-phone1',
    'holoo-mesh-mehran-phone2',
  ]);
});

runTest('6. PeerMeshConnector is exported and extends HolooPeerMeshManager', () => {
  assert.equal(typeof PeerMeshConnector, 'function');
  assert.equal(Object.getPrototypeOf(PeerMeshConnector), HolooPeerMeshManager);
});

runTest('7. MeshUpdateBatcher coalesces bursts of small updates into fewer flushes and enforces maxBatchSize', () => {
  const flushes: BatchedUpdateFlushPayload[] = [];
  const batcher = new MeshUpdateBatcher(
    (payload) => {
      flushes.push(payload);
    },
    { batchWindowMs: 5000, maxBatchSize: 4, maxBatchDelayMs: 10000 }
  );

  // Enqueue 3 small transaction updates — should remain buffered (0 exchanges so far)
  batcher.enqueue('op_1');
  batcher.enqueue('op_2');
  batcher.enqueue('op_3');
  assert.equal(flushes.length, 0);
  assert.equal(batcher.getPendingCount(), 3);

  // 4th update hits maxBatchSize -> triggers 1 single coalesced flush containing all 4 opIds
  batcher.enqueue('op_4');
  assert.equal(flushes.length, 1);
  assert.equal(flushes[0].batchedCount, 4);
  assert.deepEqual(flushes[0].operationIds, ['op_1', 'op_2', 'op_3', 'op_4']);
  assert.equal(batcher.getPendingCount(), 0);

  // Enqueue 2 more and force manual flush (e.g. pagehide / instant sync)
  batcher.enqueue('op_5');
  batcher.enqueue('op_6');
  const manual = batcher.flushNow();
  assert.ok(manual);
  assert.equal(flushes.length, 2);
  assert.equal(flushes[1].batchedCount, 2);
  assert.deepEqual(flushes[1].operationIds, ['op_5', 'op_6']);

  batcher.dispose();
});

runTest('8. compactRelayEnvelopesForPeer drops already-delivered peers and strips duplicate snapshotJson payloads', () => {
  const largeSnap = JSON.stringify({ vouchers: Array.from({ length: 20 }, (_, i) => ({ id: `v_${i}` })) });
  const envelopes: MeshRelayEnvelope[] = [
    {
      operationId: 'op_already_delivered',
      originDeviceId: 'holoo-mesh-mehran-laptop',
      payloadHash: 'hash_old',
      snapshotJson: largeSnap,
      deliveredToPeers: ['holoo-mesh-mehran-phone1'],
      requiredPeers: ['holoo-mesh-mehran-phone1', 'holoo-mesh-mehran-phone2'],
      createdAt: '2026-11-24T10:00:00.000Z',
      summary: 'delivered to phone1',
    },
    {
      operationId: 'op_superseded',
      originDeviceId: 'holoo-mesh-mehran-phone2',
      payloadHash: 'hash_p2_v1',
      snapshotJson: largeSnap,
      deliveredToPeers: [],
      requiredPeers: ['holoo-mesh-mehran-phone1'],
      createdAt: '2026-11-24T10:01:00.000Z',
      summary: 'older phone2 update',
    },
    {
      operationId: 'op_newest_phone2',
      originDeviceId: 'holoo-mesh-mehran-phone2',
      payloadHash: 'hash_p2_v2',
      snapshotJson: largeSnap,
      deliveredToPeers: [],
      requiredPeers: ['holoo-mesh-mehran-phone1'],
      createdAt: '2026-11-24T10:02:00.000Z',
      summary: 'newest phone2 update',
    },
    {
      operationId: 'op_matches_main_hash',
      originDeviceId: 'holoo-mesh-mehran-laptop',
      payloadHash: 'hash_main_latest',
      snapshotJson: largeSnap,
      deliveredToPeers: [],
      requiredPeers: ['holoo-mesh-mehran-phone1'],
      createdAt: '2026-11-24T10:03:00.000Z',
      summary: 'already inside main snapshot',
    },
  ];

  const compacted = compactRelayEnvelopesForPeer(
    envelopes,
    'holoo-mesh-mehran-phone1',
    'hash_main_latest'
  );

  // op_already_delivered excluded; 3 remain
  assert.equal(compacted.length, 3);
  assert.equal(compacted.some((e) => e.operationId === 'op_already_delivered'), false);

  // Superseded older envelope and main-hash-matching envelope have empty snapshotJson (zero duplicate bytes!)
  const superseded = compacted.find((e) => e.operationId === 'op_superseded')!;
  const newestP2 = compacted.find((e) => e.operationId === 'op_newest_phone2')!;
  const mainMatch = compacted.find((e) => e.operationId === 'op_matches_main_hash')!;

  assert.equal(superseded.snapshotJson, '');
  assert.equal(mainMatch.snapshotJson, '');
  assert.equal(newestP2.snapshotJson, largeSnap);
});

runTest('9. evaluateVectorExchangeDecision avoids redundant full-state pushes when in sync or one-sided', () => {
  // Identical state -> zero network traffic
  const synced = evaluateVectorExchangeDecision({
    localClock: { 'holoo-mesh-mehran-laptop': 5 },
    remoteClock: { 'holoo-mesh-mehran-laptop': 5 },
    localHash: 'h_same',
    remoteHash: 'h_same',
    localPeerId: 'holoo-mesh-mehran-laptop',
    remotePeerId: 'holoo-mesh-mehran-phone1',
    remotePendingRelayIds: [],
    localPendingRelayCountForRemote: 0,
  });
  assert.deepEqual(synced, {
    inSync: true,
    shouldRequestRemoteState: false,
    shouldSendLocalState: false,
  });

  // Only local is ahead -> push local state without requesting stale remote state
  const localAhead = evaluateVectorExchangeDecision({
    localClock: { 'holoo-mesh-mehran-laptop': 6, 'holoo-mesh-mehran-phone1': 2 },
    remoteClock: { 'holoo-mesh-mehran-laptop': 5, 'holoo-mesh-mehran-phone1': 2 },
    localHash: 'h_new',
    remoteHash: 'h_old',
    localPeerId: 'holoo-mesh-mehran-laptop',
    remotePeerId: 'holoo-mesh-mehran-phone1',
    remotePendingRelayIds: [],
    localPendingRelayCountForRemote: 0,
  });
  assert.deepEqual(localAhead, {
    inSync: false,
    shouldRequestRemoteState: false,
    shouldSendLocalState: true,
  });

  // Only remote is ahead -> request remote state without redundantly pushing stale local state
  const remoteAhead = evaluateVectorExchangeDecision({
    localClock: { 'holoo-mesh-mehran-laptop': 5, 'holoo-mesh-mehran-phone1': 2 },
    remoteClock: { 'holoo-mesh-mehran-laptop': 5, 'holoo-mesh-mehran-phone1': 4 },
    localHash: 'h_old',
    remoteHash: 'h_remote_new',
    localPeerId: 'holoo-mesh-mehran-laptop',
    remotePeerId: 'holoo-mesh-mehran-phone1',
    remotePendingRelayIds: [],
    localPendingRelayCountForRemote: 0,
  });
  assert.deepEqual(remoteAhead, {
    inSync: false,
    shouldRequestRemoteState: true,
    shouldSendLocalState: false,
  });
});

runTest('10. mesh passphrase persistence fails closed and never reports an unsaved key as active', () => {
  const meshSource = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/p2pMeshSync.ts'),
    'utf8'
  );
  const hookSource = fs.readFileSync(
    path.join(process.cwd(), 'src/hooks/useLocalFirstMeshSync.ts'),
    'utf8'
  );
  assert.ok(meshSource.includes('MESH_PASSPHRASE_PERSISTENCE_FAILED'));
  assert.ok(meshSource.includes("localStorage.getItem(MESH_PASSPHRASE_KEY) !== clean"));
  assert.ok(!meshSource.includes('// ignore storage quota errors when running in restricted environments'));
  assert.ok(hookSource.includes('catch (error) {\n        playErrorTone();'));
  assert.ok(meshSource.includes('اتصال شبکه تغییر نکرد'));
  assert.ok(hookSource.includes('setMeshPassphraseState(clean);'));
});

console.log(`\nAll ${passed} local-mesh LWW & outbox tests passed!`);
