// Staged snapshot of holoo-apex-api (Holo Accounting • Billion.co). Production deployment is intentionally separate.
import { createHash, createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

const DEFAULT_ORIGINS = ['https://mehranbakhtarani-gif.github.io'];
const allowedOriginsFor = (env) => {
  const set = new Set(DEFAULT_ORIGINS);
  const extra = String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^https?:\/\//i.test(s));
  for (const o of extra) set.add(o.replace(/\/+$/, ''));
  return set;
};
const corsHeaders = (origin, allowed) => {
  const h = { vary: 'Origin' };
  if (origin && allowed.has(origin)) {
    h['access-control-allow-origin'] = origin;
    h['access-control-allow-credentials'] = 'true';
  }
  return h;
};
const out = (d, s = 200, o = '', allowed = new Set(DEFAULT_ORIGINS)) =>
  new Response(JSON.stringify(d), {
    status: s,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...corsHeaders(o, allowed),
      'cache-control': 'no-store',
    },
  });

const AUTH_RATE_WINDOW_MS = 3 * 60 * 1000;
const AUTH_RATE_MAX = 10;

const validWid = (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{3,48}$/.test(v);
const sbHeaders = (cfg, extra = {}) => {
  const h = { apikey: cfg.key, 'content-type': 'application/json', ...extra };
  if (!cfg.key.startsWith('sb_secret_')) h.authorization = 'Bearer ' + cfg.key;
  return h;
};
/**
 * Returns true/false when the shared database limiter gives an authoritative decision,
 * or null when it is unavailable. Never fall back to isolate-local counters: requests
 * can land on different Worker isolates and bypass a local-only brute-force limit.
 */
const checkPersistentAuthRateLimit = async (cfg, key, maxAttempts = AUTH_RATE_MAX, windowSeconds = Math.floor(AUTH_RATE_WINDOW_MS / 1000)) => {
  if (!cfg) return null;
  try {
    const r = await fetch(cfg.base + '/rest/v1/rpc/holoo_check_and_increment_rate_limit', {
      method: 'POST',
      headers: sbHeaders(cfg),
      body: JSON.stringify({
        p_rate_key: key,
        p_max_attempts: maxAttempts,
        p_window_seconds: windowSeconds,
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return null;
    const d = await r.json().catch(() => null);
    return d && typeof d.allowed === 'boolean' ? d.allowed : null;
  } catch {
    return null;
  }
};

const safeStrEq = (a, b) => {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  return ba.length > 0 && ba.length === bb.length && timingSafeEqual(ba, bb);
};

const verifySharedDeviceLoginPin = (pin, env) => {
  const verifier = String(env?.SHARED_DEVICE_LOGIN_PIN_VERIFIER || '').trim();
  const pepper = String(env?.SHARED_DEVICE_LOGIN_PIN_PEPPER || '');
  const match = /^scrypt\$16384\$8\$1\$([a-f0-9]{32})\$([a-f0-9]{64})$/.exec(verifier);
  if (!match || pepper.length < 32) return null;
  try {
    const actual = scryptSync(`${pin}:${pepper}`, match[1], 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
    return safeStrEq(actual, match[2]);
  } catch { return null; }
};
const sessionSigningKeyFor = (env) => {
  const explicit = String(env?.SESSION_SIGNING_SECRET || '').trim();
  if (explicit.length >= 16) return explicit;
  const svc = String(env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return svc ? createHash('sha256').update('holoo-session-signing-v2:' + svc).digest('hex') : '';
};
const signDeviceToken = (payloadObj, env) => {
  const secret = sessionSigningKeyFor(env);
  if (!secret) throw Error('SESSION_SECRET_MISSING');
  const payload = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update('sbd2.' + payload).digest('base64url');
  return 'sbd2.' + payload + '.' + sig;
};
const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sbBase = (env) => {
  const u = String(env.SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  try {
    const p = new URL(u);
    if (p.protocol !== 'https:' || !p.hostname.endsWith('.supabase.co') || !key) return null;
    const rawTable = String(env.SUPABASE_TABLE_NAME || '');
    const rawAuditTable = String(env.SUPABASE_AUDIT_TABLE_NAME || '');
    return {
      base: p.origin,
      key,
      table: /^[a-z][a-z0-9_]{2,60}$/.test(rawTable) ? rawTable : 'holoo_apex_workspaces',
      auditTable: /^[a-z][a-z0-9_]{2,60}$/.test(rawAuditTable) ? rawAuditTable : 'holoo_apex_audit_log',
    };
  } catch {
    return null;
  }
};

// Rate-limit buckets are keyed by edge IP and must not grow indefinitely as client IPs rotate.
// The longest supported limiter window is 24 hours; retain rows for 48 hours before pruning.
const pruneExpiredAuthRateLimits = async (env) => {
  const cfg = sbBase(env);
  if (!cfg) return { ok: false, skipped: true };
  const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const query = new URLSearchParams({ updated_at: 'lt.' + cutoff });
  const response = await fetch(cfg.base + '/rest/v1/holoo_apex_auth_rate_limits?' + query, {
    method: 'DELETE',
    headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error('AUTH_RATE_LIMIT_CLEANUP_HTTP_' + response.status);
  return { ok: true, cutoff };
};

// Canonical 3-role × 16-collection RBAC matrix (identical to server.ts; append-only audit log enforced in DB migration 0016)
const DEVICE_ROLE_BY_LABEL = { مهران: 'admin', احسان: 'accountant', مغازه: 'store_clerk' };
const VALID_DEVICE_ROLES = new Set(['admin', 'accountant', 'store_clerk']);
const resolveDeviceRole = (storedRole, label) => {
  if (typeof storedRole === 'string' && VALID_DEVICE_ROLES.has(storedRole)) {
    if (label && label !== 'مهران' && storedRole === 'admin') {
      return DEVICE_ROLE_BY_LABEL[label] || 'store_clerk';
    }
    return storedRole;
  }
  return DEVICE_ROLE_BY_LABEL[label] || 'store_clerk';
};

const ALL_ACCOUNTING_COLLECTIONS = [
  'accounts',
  'parties',
  'products',
  'vouchers',
  'invoices',
  'cheques',
  'employees',
  'assets',
  'costCenters',
  'currencies',
  'exchangeRates',
  'importDossiers',
  'salesOrders',
  'subcontractJobs',
  'rbacOperators',
  'auditLogs',
];

const RBAC_COLLECTION_MATRIX = {
  admin: {
    read: new Set(ALL_ACCOUNTING_COLLECTIONS),
    upsert: new Set(ALL_ACCOUNTING_COLLECTIONS),
    delete: new Set(ALL_ACCOUNTING_COLLECTIONS.filter((c) => c !== 'auditLogs')),
  },
  accountant: {
    read: new Set(ALL_ACCOUNTING_COLLECTIONS.filter((c) => c !== 'rbacOperators')),
    upsert: new Set([
      'accounts', 'parties', 'products', 'vouchers', 'invoices', 'cheques',
      'employees', 'assets', 'costCenters', 'currencies', 'exchangeRates',
      'importDossiers', 'salesOrders', 'subcontractJobs', 'auditLogs',
    ]),
    delete: new Set([
      'parties', 'products', 'vouchers', 'invoices', 'cheques',
      'salesOrders', 'costCenters', 'exchangeRates',
    ]),
  },
  store_clerk: {
    read: new Set([
      'accounts', 'parties', 'products', 'vouchers', 'invoices',
      'cheques', 'salesOrders', 'costCenters', 'currencies', 'exchangeRates',
    ]),
    upsert: new Set([
      'parties', 'products', 'vouchers', 'invoices', 'cheques', 'salesOrders', 'auditLogs',
    ]),
    delete: new Set(['salesOrders']),
  },
};

const canRoleReadCollection = (role, collection) => {
  if (!role || !RBAC_COLLECTION_MATRIX[role]) return false;
  return RBAC_COLLECTION_MATRIX[role].read.has(collection);
};

const checkCollectionPermission = (role, collection, action) => {
  if (collection === 'auditLogs' && action === 'delete') {
    return { error: 'حذف لاگ‌های ممیزی مالی مجاز نیست.', code: 'IMMUTABLE_AUDIT_LOG' };
  }
  if (collection === 'rbacOperators' && role !== 'admin') {
    return {
      error: 'دسترسی یا تغییر سطوح دسترسی اپراتورها فقط برای مدیر اصلی مجاز است.',
      code: 'ADMIN_ROLE_REQUIRED',
    };
  }
  const policy = role ? RBAC_COLLECTION_MATRIX[role] : null;
  if (!policy || !policy[action] || !policy[action].has(collection)) {
    return {
      error: `نقش دستگاه (${role || 'unknown'}) مجاز به انجام عملیات ${action} روی مجموعه ${collection} نیست.`,
      code: 'INSUFFICIENT_DEVICE_ROLE',
    };
  }
  return null;
};

const verifyDeviceToken = async (token, env) => {
  try {
    if (typeof token !== 'string' || !token.startsWith('sbd2.') || token.length > 2048) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const secret = sessionSigningKeyFor(env);
    if (!secret) return null;
    const expectedSig = createHmac('sha256', secret).update('sbd2.' + parts[1]).digest('base64url');
    if (!safeStrEq(parts[2], expectedSig)) return null;
    const d = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const labels = ['مهران', 'احسان', 'مغازه'];
    if (d.v !== 2 || !validWid(d.wid) || !labels.includes(d.label) || !Number.isFinite(d.exp) || Date.now() > d.exp) {
      return null;
    }
    if (typeof d.iat !== 'number' || d.iat > Date.now() + 60000) return null;
    const sessionId = typeof d.sid === 'string' && SESSION_UUID_RE.test(d.sid) ? d.sid : null;
    const deviceId = typeof d.did === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(d.did) ? d.did : null;
    if (!sessionId || !deviceId) return null;
    const cfg = sbBase(env);
    if (!cfg) return null;
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const sessQ = new URLSearchParams({
      session_id: 'eq.' + sessionId,
      workspace_id: 'eq.' + d.wid,
      device_id: 'eq.' + deviceId,
      select: 'session_id,token_hash,revoked_at,expires_at',
      limit: '1',
    });
    const devQ = new URLSearchParams({
      workspace_id: 'eq.' + d.wid,
      device_id: 'eq.' + deviceId,
      select: 'status,device_label,role',
      limit: '1',
    });
    const [sessResp, devResp] = await Promise.all([
      fetch(cfg.base + '/rest/v1/holoo_apex_device_sessions?' + sessQ, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(4500),
      }),
      fetch(cfg.base + '/rest/v1/holoo_apex_trusted_devices?' + devQ, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(4500),
      }),
    ]);
    if (!sessResp.ok || !devResp.ok) return null;
    const sessRows = await sessResp.json().catch(() => []);
    const devRows = await devResp.json().catch(() => []);
    const sess = Array.isArray(sessRows) ? sessRows[0] : null;
    const dev = Array.isArray(devRows) ? devRows[0] : null;
    if (!sess || sess.revoked_at) return null;
    const dbExp = Date.parse(String(sess.expires_at || ''));
    if (!Number.isFinite(dbExp) || dbExp <= Date.now()) return null;
    if (!safeStrEq(sess.token_hash || '', tokenHash)) return null;
    if (!dev || dev.status !== 'active') return null;
    if (dev.device_label && dev.device_label !== d.label) return null;
    const resolvedRole = resolveDeviceRole(dev.role, d.label);
    return {
      uid: 'sbw_' + d.wid,
      workspaceId: d.wid,
      sessionId,
      email: d.label + '@device.holoo.local',
      authSource: 'supabase_device',
      deviceId,
      deviceLabel: d.label,
      role: resolvedRole,
    };
  } catch {
    return null;
  }
};

const validateVoucherLinesCheck = (payload) => {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.lines) || payload.lines.length < 2) {
    return {
      error: 'قفل توازن مالی: هر سند حسابداری باید حداقل ۲ آرتیکل معتبر داشته باشد.',
      code: 'UNBALANCED_VOUCHER_REJECTED',
    };
  }
  if (payload.lines.length > 5000) {
    return {
      error: 'قفل توازن مالی: تعداد آرتیکل‌های سند بیش از سقف مجاز (۵۰۰۰ آرتیکل) است.',
      code: 'UNBALANCED_VOUCHER_REJECTED',
    };
  }
  let td = 0n;
  let tc = 0n;
  for (const l of payload.lines) {
    const dn = Number(l?.debit ?? 0);
    const cn = Number(l?.credit ?? 0);
    if (!Number.isFinite(dn) || !Number.isFinite(cn) || dn < 0 || cn < 0) {
      return {
        error: 'قفل توازن مالی: مبلغ منفی یا نامعتبر در آرتیکل سند مجاز نیست.',
        code: 'UNBALANCED_VOUCHER_REJECTED',
      };
    }
    if (!Number.isSafeInteger(dn) || !Number.isSafeInteger(cn)) {
      return {
        error: 'قفل توازن مالی: مبالغ سند باید عدد صحیح ریالی (بدون اعشار) باشند.',
        code: 'NON_INTEGER_RIAL_REJECTED',
      };
    }
    const d = BigInt(dn);
    const c = BigInt(cn);
    if (d === 0n && c === 0n) {
      return { error: 'قفل توازن مالی: ردیف با مبلغ صفر مجاز نیست.', code: 'UNBALANCED_VOUCHER_REJECTED' };
    }
    if (d > 0n && c > 0n) {
      return {
        error: 'قفل توازن مالی: ردیف دوطرفه (بدهکار و بستانکار همزمان) مجاز نیست.',
        code: 'UNBALANCED_VOUCHER_REJECTED',
      };
    }
    td += d;
    tc += c;
  }
  if (td <= 0n || td !== tc) {
    return {
      error: `قفل توازن مالی: سند نامتراز است (بدهکار: ${td}، بستانکار: ${tc}).`,
      code: 'UNBALANCED_VOUCHER_REJECTED',
    };
  }
  if (payload.totalDebit !== undefined && payload.totalDebit !== null) {
    const hd = Number(payload.totalDebit);
    if (!Number.isSafeInteger(hd) || hd <= 0 || BigInt(hd) !== td) {
      return {
        error: `قفل توازن مالی: جمع بدهکار سربرگ سند (${payload.totalDebit}) با مجموع آرتیکل‌ها (${td}) برابر نیست.`,
        code: 'UNBALANCED_VOUCHER_REJECTED',
      };
    }
  }
  if (payload.totalCredit !== undefined && payload.totalCredit !== null) {
    const hc = Number(payload.totalCredit);
    if (!Number.isSafeInteger(hc) || hc <= 0 || BigInt(hc) !== tc) {
      return {
        error: `قفل توازن مالی: جمع بستانکار سربرگ سند (${payload.totalCredit}) با مجموع آرتیکل‌ها (${tc}) برابر نیست.`,
        code: 'UNBALANCED_VOUCHER_REJECTED',
      };
    }
  }
  return null;
};

const VALID_INVOICE_TYPES = new Set(['sale', 'purchase', 'proforma', 'sale_return', 'purchase_return', 'waste']);

const validateAccountingRecordPayload = (col, payload) => {
  if (col === 'vouchers') {
    return validateVoucherLinesCheck(payload);
  }
  if (col === 'products') {
    const nm = typeof payload.name === 'string' ? payload.name.trim() : '';
    const bp = Number(payload.buyPrice ?? 0);
    const sp = Number(payload.sellPrice ?? 0);
    const st = Number(payload.stock ?? 0);
    const ms = Number(payload.reorderPoint ?? payload.minStock ?? 0);
    if (!nm || nm.length > 200) {
      return { error: 'اعتبارسنجی انبار: نام کالا معتبر نیست.', code: 'INVALID_INVENTORY_RECORD' };
    }
    if (!Number.isSafeInteger(bp) || bp < 0 || !Number.isSafeInteger(sp) || sp < 0) {
      return {
        error: 'اعتبارسنجی انبار: قیمت خرید و فروش باید عدد صحیح ریالی غیرمنفی (بدون اعشار) باشند.',
        code: !Number.isSafeInteger(bp) || !Number.isSafeInteger(sp) ? 'NON_INTEGER_RIAL_REJECTED' : 'INVALID_INVENTORY_RECORD',
      };
    }
    if (!Number.isFinite(st) || !Number.isFinite(ms) || ms < 0) {
      return { error: 'اعتبارسنجی انبار: مقدار موجودی یا حداقل موجودی نامعتبر است.', code: 'INVALID_INVENTORY_RECORD' };
    }
    if (payload.inventoryValueIrr !== undefined && payload.inventoryValueIrr !== null) {
      const iv = Number(payload.inventoryValueIrr);
      if (!Number.isSafeInteger(iv) || (st >= 0 && iv < 0) || (st < 0 && iv > 0)) {
        return {
          error: 'اعتبارسنجی انبار: ارزش ریالی موجودی باید عدد صحیح ریالی هم‌علامت با موجودی باشد.',
          code: !Number.isSafeInteger(iv) ? 'NON_INTEGER_RIAL_REJECTED' : 'INVALID_INVENTORY_RECORD',
        };
      }
    }
    if (payload.costLayers !== undefined) {
      if (!Array.isArray(payload.costLayers)) {
        return { error: 'اعتبارسنجی انبار: ساختار لایه‌های بهای تمام‌شده نامعتبر است.', code: 'INVALID_INVENTORY_RECORD' };
      }
      let sumQ = 0;
      let sumV = 0n;
      for (const ly of payload.costLayers) {
        const rq = Number(ly?.remainingQty ?? 0);
        const uc = Number(ly?.unitCostIrr ?? 0);
        if (!Number.isFinite(rq) || rq < 0 || !Number.isSafeInteger(uc) || uc < 0) {
          return {
            error: 'اعتبارسنجی انبار: مقدار یا بهای واحد صحیح ریالی لایه قیمت‌گذاری نامعتبر است.',
            code: !Number.isSafeInteger(uc) ? 'NON_INTEGER_RIAL_REJECTED' : 'INVALID_INVENTORY_RECORD',
          };
        }
        const lt =
          ly?.totalCostIrr !== undefined && ly?.totalCostIrr !== null
            ? Number(ly.totalCostIrr)
            : Number((BigInt(Math.round(rq * 10000)) * BigInt(uc) + 5000n) / 10000n);
        if (!Number.isSafeInteger(lt) || lt < 0) {
          return {
            error: 'اعتبارسنجی انبار: مبلغ کل لایه قیمت‌گذاری باید عدد صحیح ریالی غیرمنفی باشد.',
            code: !Number.isSafeInteger(lt) ? 'NON_INTEGER_RIAL_REJECTED' : 'INVALID_INVENTORY_RECORD',
          };
        }
        sumQ += rq;
        sumV += BigInt(lt);
      }
      if (st >= 0 && Math.abs(st - sumQ) > 0.001) {
        return {
          error: `اعتبارسنجی انبار: موجودی کالا (${st}) با مجموع لایه‌های بهای تمام‌شده (${sumQ}) تطابق ندارد.`,
          code: 'INVALID_INVENTORY_RECORD',
        };
      }
      if (payload.inventoryValueIrr !== undefined && payload.inventoryValueIrr !== null && st >= 0) {
        const ivBig = BigInt(Number(payload.inventoryValueIrr));
        const diff = ivBig >= sumV ? ivBig - sumV : sumV - ivBig;
        const tol = BigInt(Math.max(1, payload.costLayers.length));
        if (diff > tol) {
          return {
            error: 'اعتبارسنجی انبار: ارزش ریالی موجودی با جمع لایه‌های بهای تمام‌شده تطابق ندارد.',
            code: 'INVALID_INVENTORY_RECORD',
          };
        }
      }
    }
    return null;
  }
  if (col === 'invoices') {
    const tp = String(payload.invoiceType || '');
    const its = payload.items;
    const hasGrand = payload.grandTotal !== undefined && payload.grandTotal !== null;
    const tot = hasGrand ? Number(payload.grandTotal) : Number(payload.totalAmount ?? 0);
    const disc = Number(payload.discount ?? 0);
    const hasSub = payload.subtotal !== undefined && payload.subtotal !== null;
    const subField = hasSub ? Number(payload.subtotal) : 0;
    const hasVat = payload.vatAmount !== undefined && payload.vatAmount !== null;
    const vatField = hasVat ? Number(payload.vatAmount) : 0;
    if (!VALID_INVOICE_TYPES.has(tp)) {
      return { error: 'اعتبارسنجی فاکتور: نوع فاکتور مجاز نیست.', code: 'INVALID_INVOICE_RECORD' };
    }
    if (!Array.isArray(its) || its.length < 1 || its.length > 500) {
      return { error: 'اعتبارسنجی فاکتور: فاکتور باید حداقل یک ردیف کالای معتبر داشته باشد.', code: 'INVALID_INVOICE_RECORD' };
    }
    let calcSub = 0n;
    let calcVat = 0n;
    let anyVat = false;
    for (const it of its) {
      const q = Number(it?.quantity ?? it?.qty ?? 0);
      const up = Number(it?.unitPrice ?? 0);
      const idisc = Number(it?.discount ?? 0);
      const ivat = Number(it?.vatAmount ?? 0);
      if (it?.vatAmount !== undefined) anyVat = true;
      if (!Number.isFinite(q) || q <= 0) {
        return { error: 'اعتبارسنجی فاکتور: مقدار کالا در ردیف باید بزرگ‌تر از صفر باشد.', code: 'INVALID_INVOICE_RECORD' };
      }
      if (!Number.isSafeInteger(up) || up < 0 || !Number.isSafeInteger(idisc) || idisc < 0 || !Number.isSafeInteger(ivat) || ivat < 0) {
        return {
          error: 'اعتبارسنجی فاکتور: فی، تخفیف و مالیات ردیف باید عدد صحیح ریالی غیرمنفی (بدون اعشار) باشند.',
          code:
            !Number.isSafeInteger(up) || !Number.isSafeInteger(idisc) || !Number.isSafeInteger(ivat)
              ? 'NON_INTEGER_RIAL_REJECTED'
              : 'INVALID_INVOICE_RECORD',
        };
      }
      const gross = (BigInt(Math.round(q * 10000)) * BigInt(up) + 5000n) / 10000n;
      if (BigInt(idisc) > gross + 1n) {
        return { error: 'اعتبارسنجی فاکتور: تخفیف ردیف نمی‌تواند از مبلغ ناخالص ردیف بیشتر باشد.', code: 'INVALID_INVOICE_RECORD' };
      }
      const net = gross - BigInt(idisc);
      if (it?.lineTotal !== undefined && it?.lineTotal !== null) {
        const lt = Number(it.lineTotal);
        if (!Number.isSafeInteger(lt) || lt < 0) {
          return {
            error: 'اعتبارسنجی فاکتور: جمع ردیف فاکتور باید عدد صحیح ریالی غیرمنفی باشد.',
            code: !Number.isSafeInteger(lt) ? 'NON_INTEGER_RIAL_REJECTED' : 'INVALID_INVOICE_RECORD',
          };
        }
        const ltB = BigInt(lt);
        const ltol = BigInt(Math.max(2, Math.round(q * 0.01)));
        const dw = ltB - (net + BigInt(ivat));
        const dn = ltB - net;
        if ((dw < 0n ? -dw : dw) > ltol && (dn < 0n ? -dn : dn) > ltol) {
          return {
            error: 'اعتبارسنجی فاکتور: مبلغ ردیف با حاصل‌ضرب مقدار، فی، تخفیف و مالیات تطابق ندارد.',
            code: 'INVALID_INVOICE_RECORD',
          };
        }
      }
      calcSub += gross;
      calcVat += BigInt(ivat);
    }
    if (
      !Number.isSafeInteger(disc) ||
      disc < 0 ||
      !Number.isSafeInteger(tot) ||
      tot < 0 ||
      (hasSub && (!Number.isSafeInteger(subField) || subField < 0)) ||
      (hasVat && (!Number.isSafeInteger(vatField) || vatField < 0))
    ) {
      return {
        error: 'اعتبارسنجی فاکتور: جمع کل، جمع جزء، تخفیف و مالیات فاکتور باید عدد صحیح ریالی غیرمنفی باشند.',
        code:
          !Number.isSafeInteger(disc) ||
          !Number.isSafeInteger(tot) ||
          (hasSub && !Number.isSafeInteger(subField)) ||
          (hasVat && !Number.isSafeInteger(vatField))
            ? 'NON_INTEGER_RIAL_REJECTED'
            : 'INVALID_INVOICE_RECORD',
      };
    }
    const itemTol = BigInt(Math.max(1, its.length));
    if (hasSub) {
      const sd = BigInt(subField) - calcSub;
      if ((sd < 0n ? -sd : sd) > itemTol) {
        return { error: 'اعتبارسنجی فاکتور: جمع جزء فاکتور با مجموع اقلام تطابق ندارد.', code: 'INVALID_INVOICE_RECORD' };
      }
    }
    if (hasVat && anyVat) {
      const vd = BigInt(vatField) - calcVat;
      if ((vd < 0n ? -vd : vd) > itemTol) {
        return { error: 'اعتبارسنجی فاکتور: جمع مالیات فاکتور با مالیات اقلام تطابق ندارد.', code: 'INVALID_INVOICE_RECORD' };
      }
    }
    if (hasGrand || hasSub) {
      const effSub = hasSub ? BigInt(subField) : calcSub;
      const effVat = hasVat ? BigInt(vatField) : calcVat;
      if (BigInt(disc) > effSub) {
        return { error: 'اعتبارسنجی فاکتور: تخفیف کل فاکتور نمی‌تواند از جمع جزء بیشتر باشد.', code: 'INVALID_INVOICE_RECORD' };
      }
      const expGrand = effSub - BigInt(disc) + effVat;
      const gd = BigInt(tot) - expGrand;
      if ((gd < 0n ? -gd : gd) > itemTol) {
        return {
          error: `اعتبارسنجی فاکتور: جمع کل فاکتور (${tot}) با (جمع جزء - تخفیف + مالیات = ${expGrand.toString()}) تطابق ندارد.`,
          code: 'INVALID_INVOICE_RECORD',
        };
      }
      if (tp !== 'proforma' && tp !== 'waste' && effVat > BigInt(tot)) {
        return { error: 'اعتبارسنجی فاکتور: مبلغ مالیات نمی‌تواند از جمع کل فاکتور بیشتر باشد.', code: 'INVALID_INVOICE_RECORD' };
      }
    }
    if (
      payload.paidCash !== undefined ||
      payload.paidBank !== undefined ||
      payload.paidCheque !== undefined ||
      payload.creditAmount !== undefined
    ) {
      const pc = Number(payload.paidCash ?? 0);
      const pb = Number(payload.paidBank ?? 0);
      const pq = Number(payload.paidCheque ?? 0);
      const pr = Number(payload.creditAmount ?? 0);
      if (
        !Number.isSafeInteger(pc) ||
        pc < 0 ||
        !Number.isSafeInteger(pb) ||
        pb < 0 ||
        !Number.isSafeInteger(pq) ||
        pq < 0 ||
        !Number.isSafeInteger(pr) ||
        pr < 0
      ) {
        return {
          error: 'اعتبارسنجی فاکتور: مقادیر تسویه نقدی/بانکی/چک/نسیه باید عدد صحیح ریالی غیرمنفی باشند.',
          code:
            !Number.isSafeInteger(pc) || !Number.isSafeInteger(pb) || !Number.isSafeInteger(pq) || !Number.isSafeInteger(pr)
              ? 'NON_INTEGER_RIAL_REJECTED'
              : 'INVALID_INVOICE_RECORD',
        };
      }
      const pd = BigInt(pc) + BigInt(pb) + BigInt(pq) + BigInt(pr) - BigInt(tot);
      if ((pd < 0n ? -pd : pd) > itemTol) {
        return {
          error: 'اعتبارسنجی فاکتور: مجموع مبالغ تسویه (نقد، بانک، چک، نسیه) با جمع کل فاکتور برابر نیست.',
          code: 'INVALID_INVOICE_RECORD',
        };
      }
    }
    return null;
  }
  return null;
};

const parseNum = (v) => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v !== 'string') return 0;
  const p = '۰۱۲۳۴۵۶۷۸۹';
  const a = '٠١٢٣٤٥٦٧٨٩';
  let s = '';
  for (const c of v) {
    const x = p.indexOf(c);
    const y = a.indexOf(c);
    s += x >= 0 ? x : y >= 0 ? y : c;
  }
  const z = Number(s.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(z) ? z : 0;
};

async function rates(source = 'tgju', env = {}) {
  const specs = [
    ['USD', 'دلار آمریکا', '$'],
    ['EUR', 'یورو اروپا', '€'],
    ['AED', 'درهم امارات', 'د.إ'],
    ['CNY', 'یوان چین', '¥'],
  ];
  const items = [];

  if (source === 'netarz') {
    const apiKey = String(env.NETARZ_FX_API_KEY || '').trim();
    if (!apiKey) {
      const error = new Error('NETARZ_API_KEY_NOT_CONFIGURED');
      error.code = 'NETARZ_API_KEY_NOT_CONFIGURED';
      throw error;
    }
    const endpoint = new URL('https://netarz.ir/api/fx/v1/rates');
    endpoint.searchParams.set('codes', specs.map(([code]) => code).join(','));
    const response = await fetch(endpoint.toString(), {
      headers: {
        Authorization: 'Bearer ' + apiKey,
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; HolooApexERP/1.0)',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw Error('NETARZ_RATE_FETCH_FAILED');
    const payload = await response.json();
    const meta = payload?.meta || {};
    if (meta.quote_currency && meta.quote_currency !== 'IRT') {
      throw Error('NETARZ_UNSUPPORTED_QUOTE_CURRENCY');
    }
    const values = Array.isArray(payload?.data) ? payload.data : payload?.data ? [payload.data] : [];
    for (const [code, name, symbol] of specs) {
      const value = values.find((item) => String(item?.code || '').toUpperCase() === code);
      if (!value) continue;
      const unit = Math.max(1, parseNum(value.unit) || 1);
      const midToman = parseNum(value.mid) || ((parseNum(value.buy) + parseNum(value.sell)) / 2);
      const priceIrr = Math.round((midToman * 10) / unit);
      if (!Number.isFinite(priceIrr) || priceIrr <= 0) continue;
      const changePercent = parseNum(value.change_24h_percent);
      const direction = changePercent > 0 ? 'up' : changePercent < 0 ? 'down' : 'flat';
      const changeIrr = Math.round(priceIrr * Math.abs(changePercent) / 100) * (direction === 'down' ? -1 : 1);
      items.push({
        code,
        name,
        symbol,
        priceIrr,
        changeIrr,
        changePercent: Math.abs(changePercent) * (direction === 'down' ? -1 : 1),
        direction,
        updatedTime: meta.as_of
          ? new Date(meta.as_of).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })
          : '',
      });
    }
    if (!items.length) throw Error('NETARZ_RATE_FETCH_FAILED');
    const delayedMinutes = Math.max(0, Math.round(parseNum(meta.delayed_minutes)));
    const asOf = meta.as_of ? Date.parse(meta.as_of) : NaN;
    return {
      fetchedAt: Number.isFinite(asOf) ? asOf : Date.now(),
      source: 'نِت‌اَرز (API نرخ ارز)' + (delayedMinutes > 0 ? ' · تأخیر ' + delayedMinutes + ' دقیقه' : ''),
      sourceUrl: 'https://netarz.ir/',
      items,
    };
  }

  if (source !== 'tgju') throw Error('FX_SOURCE_NOT_SUPPORTED');

  try {
    const response = await fetch('https://call1.tgju.org/ajax.json', {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HolooApexERP/1.0)' },
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      const current = (await response.json())?.current || {};
      const tgjuSpecs = [
        ['USD', 'price_dollar_rl', 'دلار آمریکا', '$'],
        ['EUR', 'price_eur', 'یورو اروپا', '€'],
        ['AED', 'price_aed', 'درهم امارات', 'د.إ'],
        ['CNY', 'price_cny', 'یوان چین', '¥'],
      ];
      for (const [code, key, name, symbol] of tgjuSpecs) {
        const value = current[key];
        if (!value) continue;
        const priceIrr = Math.round(parseNum(value.p));
        if (priceIrr <= 0) continue;
        const changeType = String(value.dt || '').toLowerCase();
        const direction = changeType === 'high' ? 'up' : changeType === 'low' ? 'down' : 'flat';
        const delta = Math.round(parseNum(value.d));
        const percent = Math.abs(parseNum(value.dp));
        items.push({
          code,
          name,
          symbol,
          priceIrr,
          highIrr: Math.round(parseNum(value.h)) || undefined,
          lowIrr: Math.round(parseNum(value.l)) || undefined,
          changeIrr: direction === 'down' ? -Math.abs(delta) : Math.abs(delta),
          changePercent: direction === 'down' ? -percent : percent,
          direction,
          updatedTime: String(value.t || value.ts || ''),
        });
      }
    }
  } catch {
    // The UI can continue with its last saved snapshot when TGJU is unavailable.
  }
  if (!items.length) throw Error('TGJU_RATE_FETCH_FAILED');
  return {
    fetchedAt: Date.now(),
    source: 'شبکه اطلاع‌رسانی طلا و ارز (TGJU)',
    sourceUrl: 'https://www.tgju.org/',
    items,
  };
}

const publicOut = (d, s = 200) =>
  new Response(JSON.stringify(d), {
    status: s,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
    },
  });

const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const SESSION_COOKIE = 'holoo_sb_session';
const readJson = async (req) => {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > 16384) throw Error('BODY_TOO_LARGE');
  return await req.json();
};
const cookieToken = (req) => {
  const raw = req.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === SESSION_COOKIE) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return part.slice(i + 1).trim();
      }
    }
  }
  return null;
};
const actorFor = async (req, env) => {
  const h = req.headers.get('authorization') || '';
  const bearer = h.startsWith('Bearer ') ? h.slice(7).trim() : null;
  const token = bearer || cookieToken(req) || '';
  return (await verifyDeviceToken(token, env)) || verifyLegacyWorkspaceToken(token, env);
};
const cookieHeader = (token) =>
  SESSION_COOKIE + '=' + encodeURIComponent(token) + '; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=None; Partitioned';

const legacyWorkspaceSessionKeyFor = (env) => {
  const explicit = String(env?.SUPABASE_SESSION_SECRET || '').trim();
  if (explicit) return explicit;
  const serviceKey = String(env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return serviceKey
    ? createHmac('sha256', 'holoo-apex-supabase-session-key-v1').update(serviceKey).digest('hex')
    : '';
};
const signLegacyWorkspaceToken = (workspaceId, env) => {
  const secret = legacyWorkspaceSessionKeyFor(env);
  if (!secret) throw Error('WORKSPACE_SESSION_SECRET_MISSING');
  const exp = Date.now() + SESSION_TTL;
  const payload = Buffer.from(JSON.stringify({ wid: workspaceId, exp, v: 1 }), 'utf8').toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return { token: 'sbw1.' + payload + '.' + signature, expiresAt: new Date(exp).toISOString() };
};
const verifyLegacyWorkspaceToken = (token, env) => {
  try {
    if (typeof token !== 'string' || !token.startsWith('sbw1.') || token.length > 4096) return null;
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
    const secret = legacyWorkspaceSessionKeyFor(env);
    if (!secret) return null;
    const expected = createHmac('sha256', secret).update(parts[1]).digest('base64url');
    if (!safeStrEq(parts[2], expected)) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (payload?.v !== 1 || !validWid(payload?.wid) || !Number.isFinite(payload?.exp) || Date.now() > payload.exp) return null;
    return {
      uid: 'sbw_' + payload.wid,
      workspaceId: payload.wid,
      email: payload.wid + '@supabase.local',
      authSource: 'supabase_workspace',
    };
  } catch {
    return null;
  }
};

const writeSecurityAudit = async (cfg, ownerId, deviceId, deviceLabel, action, outcome, details) => {
  if (!cfg) return;
  try {
    await fetch(cfg.base + '/rest/v1/' + cfg.auditTable, {
      method: 'POST',
      headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
      body: JSON.stringify({
        owner_id: ownerId,
        device_id: String(deviceId || '').slice(0, 64),
        device_label: String(deviceLabel || '').slice(0, 80),
        action,
        conflict_policy: 'last_write_wins',
        client_revision: 0,
        server_revision: 0,
        outcome,
        details: String(details || '').slice(0, 300),
      }),
      signal: AbortSignal.timeout(4000),
    });
  } catch {}
};

const isReadOnlyKey = (key) => {
  if (key.startsWith('sb_publishable_')) return true;
  if (key.startsWith('eyJ')) {
    try {
      return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role !== 'service_role';
    } catch {
      return true;
    }
  }
  return false;
};

const stableAccountingJson = (value) => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(stableAccountingJson).join(',') + ']';
  return (
    '{' +
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => JSON.stringify(k) + ':' + stableAccountingJson(v))
      .join(',') +
    '}'
  );
};

async function authRoutes(req, u, env, allow, allowedSet, reply) {
  const path = u.pathname;
  const method = req.method;

  // Read-only preflight used by the independent workspace setup flow.
  // It intentionally reveals only whether the workspace auth record exists;
  // no passcode hash or other credential material is returned.
  if (path === '/api/supabase/auth/state') {
    if (method !== 'GET') {
      return reply({ error: 'روش درخواست برای بررسی وضعیت فضای کاری پشتیبانی نمی‌شود.' }, 405);
    }
    const workspaceId = String(u.searchParams.get('workspaceId') || 'atlasris_main').trim();
    if (!validWid(workspaceId)) {
      return reply({ error: 'شناسه فضای کاری نامعتبر است.', code: 'INVALID_WORKSPACE_ID' }, 400);
    }
    const cfg = sbBase(env);
    if (!cfg) {
      return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
    }
    const q = new URLSearchParams({
      owner_id: 'eq.__sb_auth__' + workspaceId,
      select: 'owner_id,updated_at',
      limit: '1',
    });
    try {
      const response = await fetch(cfg.base + '/rest/v1/' + encodeURIComponent(cfg.table) + '?' + q, {
        method: 'GET',
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) {
        return reply({ error: 'بررسی وضعیت حساب مستقل Supabase ناموفق بود.', code: 'WORKSPACE_AUTH_STATE_UNAVAILABLE' }, 503);
      }
      let rows;
      try {
        rows = await response.json();
      } catch {
        return reply({ error: 'پاسخ وضعیت حساب مستقل Supabase معتبر نیست.', code: 'WORKSPACE_AUTH_STATE_INVALID_RESPONSE' }, 502);
      }
      if (!Array.isArray(rows)) {
        return reply({ error: 'ساختار پاسخ وضعیت حساب مستقل Supabase معتبر نیست.', code: 'WORKSPACE_AUTH_STATE_INVALID_RESPONSE' }, 502);
      }
      return reply({
        workspaceId,
        initialized: rows.length > 0,
      }, 200);
    } catch {
      return reply({ error: 'ارتباط با Supabase برای بررسی فضای کاری برقرار نشد.', code: 'WORKSPACE_AUTH_STATE_UNAVAILABLE' }, 502);
    }
  }


  // Legacy independent workspace password setup. Keep the existing scrypt record format
  // and sbw1 token contract so static-PWA clients do not silently lose compatibility.
  if (path === '/api/supabase/auth/setup' && method === 'POST') {
    if (req.headers.get('x-requested-with') !== 'HolooApex') {
      return reply({ error: 'درخواست نامعتبر است (محافظ CSRF).', code: 'CSRF_DENIED' }, 403);
    }
    const cfg = sbBase(env);
    if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
    if (isReadOnlyKey(cfg.key)) {
      return reply({ error: 'کلید Supabase مجوز ایجاد فضای کاری ندارد.', code: 'INVALID_ANON_KEY' }, 403);
    }
    const ip = req.headers.get('cf-connecting-ip') || 'unknown';
    const rateAllowed = await checkPersistentAuthRateLimit(cfg, 'workspace-auth:' + ip);
    if (rateAllowed === null) {
      return reply({ error: 'سرویس محدودسازی تلاش‌های ورود در دسترس نیست؛ عملیات احراز هویت مسدود شد.', code: 'AUTH_RATE_LIMIT_STORE_UNAVAILABLE' }, 503);
    }
    if (!rateAllowed) return reply({ error: 'تعداد تلاش‌های احراز هویت بیش از حد مجاز است. لطفاً ۳ دقیقه دیگر تلاش کنید.', code: 'RATE_LIMITED' }, 429);
    let body;
    try {
      body = await readJson(req);
    } catch {
      return reply({ error: 'بدنه درخواست نامعتبر است.' }, 400);
    }
    const workspaceId = String(body?.workspaceId || '').trim();
    const passcode = String(body?.passcode || '');
    if (!validWid(workspaceId)) {
      return reply({ error: 'شناسه فضای کاری نامعتبر است (فقط حروف انگلیسی، عدد، - و _ مجاز است).', code: 'INVALID_WORKSPACE_ID' }, 400);
    }
    if (passcode.length < 6 || passcode.length > 128) {
      return reply({ error: 'رمز عبور فضای کاری Supabase باید حداقل ۶ و حداکثر ۱۲۸ کاراکتر باشد.', code: 'INVALID_PASSCODE' }, 400);
    }
    const authOwnerKey = '__sb_auth__' + workspaceId;
    const checkQuery = new URLSearchParams({ owner_id: 'eq.' + authOwnerKey, select: 'owner_id', limit: '1' });
    try {
      const checkResp = await fetch(cfg.base + '/rest/v1/' + encodeURIComponent(cfg.table) + '?' + checkQuery, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(6000),
      });
      if (!checkResp.ok) return reply({ error: 'بررسی وضعیت فضای کاری برای فعال‌سازی ناموفق بود.', code: 'WORKSPACE_AUTH_STORE_UNAVAILABLE' }, 503);
      const existing = await checkResp.json().catch(() => null);
      if (!Array.isArray(existing)) return reply({ error: 'پاسخ پایگاه داده برای فعال‌سازی معتبر نیست.', code: 'WORKSPACE_AUTH_STORE_INVALID_RESPONSE' }, 502);
      if (existing.length > 0) {
        return reply({ error: 'این فضای کاری قبلاً فعال شده است. لطفاً با رمز عبور ثبت‌شده وارد شوید.', code: 'WORKSPACE_ALREADY_INITIALIZED' }, 409);
      }
      const saltHex = randomBytes(16).toString('hex');
      const hashHex = scryptSync(passcode, saltHex, 32).toString('hex');
      const nowIso = new Date().toISOString();
      const createResp = await fetch(cfg.base + '/rest/v1/' + encodeURIComponent(cfg.table), {
        method: 'POST',
        headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
        body: JSON.stringify({
          owner_id: authOwnerKey,
          owner_email: workspaceId + '@supabase.local',
          company_name: 'Workspace Auth (' + workspaceId + ')',
          fiscal_year: '1405',
          revision: 1,
          conflict_policy: 'last_write_wins',
          last_device_id: 'auth_setup',
          last_device_label: 'Supabase Independent Auth',
          voucher_count: 0,
          invoice_count: 0,
          product_count: 0,
          snapshot_json: { kind: 'supabase_workspace_auth_v1', workspaceId, saltHex, hashHex, createdAt: nowIso },
          client_updated_at: nowIso,
          updated_at: nowIso,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!createResp.ok) {
        const err = await createResp.json().catch(() => ({}));
        const code = String(err?.code || err?.hint || '');
        if (createResp.status === 409 || code === '23505') {
          return reply({ error: 'این فضای کاری قبلاً در Supabase ثبت شده است. لطفاً از گزینه ورود مستقل استفاده کنید.', code: 'WORKSPACE_ALREADY_INITIALIZED' }, 409);
        }
        if (createResp.status === 401 || createResp.status === 403 || code === '42501') {
          return reply({ error: 'دسترسی نوشتن در جدول Supabase رد شد؛ کلید محرمانه Worker را بررسی کنید.', code: 'INVALID_ANON_KEY' }, 403);
        }
        return reply({ error: 'خطا در فعال‌سازی فضای کاری مستقل Supabase.', code: 'WORKSPACE_AUTH_SETUP_FAILED' }, 502);
      }
      const signed = signLegacyWorkspaceToken(workspaceId, env);
      return new Response(JSON.stringify({ ok: true, workspaceId, token: signed.token, expiresAt: signed.expiresAt, currentRevision: 0 }), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          ...corsHeaders(allow, allowedSet),
          'cache-control': 'no-store',
          'set-cookie': cookieHeader(signed.token),
        },
      });
    } catch {
      return reply({ error: 'ارتباط با Supabase برای فعال‌سازی فضای کاری برقرار نشد.', code: 'WORKSPACE_AUTH_SETUP_UNAVAILABLE' }, 502);
    }
  }

  // Legacy password sign-in retains the deployed Express scrypt hash and sbw1 session format.
  if (path === '/api/supabase/auth/login' && method === 'POST') {
    if (req.headers.get('x-requested-with') !== 'HolooApex') {
      return reply({ error: 'درخواست ورود نامعتبر است (محافظ CSRF).', code: 'CSRF_DENIED' }, 403);
    }
    const cfg = sbBase(env);
    if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
    const ip = req.headers.get('cf-connecting-ip') || 'unknown';
    const rateAllowed = await checkPersistentAuthRateLimit(cfg, 'workspace-auth:' + ip);
    if (rateAllowed === null) {
      return reply({ error: 'سرویس محدودسازی تلاش‌های ورود در دسترس نیست؛ ورود مسدود شد.', code: 'AUTH_RATE_LIMIT_STORE_UNAVAILABLE' }, 503);
    }
    if (!rateAllowed) return reply({ error: 'تعداد تلاش‌های ورود بیش از حد مجاز است. لطفاً ۳ دقیقه دیگر تلاش کنید.', code: 'RATE_LIMITED' }, 429);
    let body;
    try {
      body = await readJson(req);
    } catch {
      return reply({ error: 'بدنه درخواست نامعتبر است.' }, 400);
    }
    const workspaceId = String(body?.workspaceId || '').trim();
    const passcode = String(body?.passcode || '');
    if (!validWid(workspaceId) || passcode.length < 6 || passcode.length > 128) {
      return reply({ error: 'شناسه فضای کاری یا رمز عبور معتبر نیست.', code: 'INVALID_CREDENTIALS' }, 400);
    }
    const query = new URLSearchParams({ owner_id: 'eq.__sb_auth__' + workspaceId, select: 'snapshot_json', limit: '1' });
    try {
      const resp = await fetch(cfg.base + '/rest/v1/' + encodeURIComponent(cfg.table) + '?' + query, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(6000),
      });
      if (!resp.ok) return reply({ error: 'بررسی اطلاعات ورود Supabase ناموفق بود.', code: 'WORKSPACE_AUTH_STORE_UNAVAILABLE' }, 503);
      const rows = await resp.json().catch(() => null);
      if (!Array.isArray(rows)) return reply({ error: 'پاسخ پایگاه داده احراز هویت معتبر نیست.', code: 'WORKSPACE_AUTH_STORE_INVALID_RESPONSE' }, 502);
      const rawAuth = rows[0]?.snapshot_json;
      let authObj = rawAuth;
      if (typeof rawAuth === 'string') {
        try { authObj = JSON.parse(rawAuth); } catch { authObj = null; }
      }
      if (!authObj || typeof authObj !== 'object' || !/^[a-f0-9]{32}$/i.test(String(authObj.saltHex || '')) || !/^[a-f0-9]{64}$/i.test(String(authObj.hashHex || ''))) {
        return reply({ error: 'این فضای کاری هنوز در Supabase ایجاد نشده است یا اطلاعات احراز هویت آن معتبر نیست.', code: 'WORKSPACE_NOT_INITIALIZED' }, 404);
      }
      const actual = scryptSync(passcode, String(authObj.saltHex), 32);
      const expected = Buffer.from(String(authObj.hashHex), 'hex');
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        return reply({ error: 'رمز عبور فضای کاری Supabase اشتباه است.', code: 'INVALID_PASSCODE' }, 401);
      }
      const signed = signLegacyWorkspaceToken(workspaceId, env);
      let currentRevision = 0;
      let currentUpdatedAt = null;
      try {
        const revQuery = new URLSearchParams({ owner_id: 'eq.sbw_' + workspaceId, select: 'revision,updated_at', limit: '1' });
        const revResp = await fetch(cfg.base + '/rest/v1/' + encodeURIComponent(cfg.table) + '?' + revQuery, {
          headers: sbHeaders(cfg),
          signal: AbortSignal.timeout(5000),
        });
        if (revResp.ok) {
          const revRows = await revResp.json().catch(() => []);
          if (Array.isArray(revRows) && revRows[0]) {
            currentRevision = Number(revRows[0].revision) || 0;
            currentUpdatedAt = revRows[0].updated_at || null;
          }
        }
      } catch {
        // Preserve the established non-blocking revision lookup behavior.
      }
      return new Response(JSON.stringify({ ok: true, workspaceId, token: signed.token, expiresAt: signed.expiresAt, currentRevision, currentUpdatedAt }), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          ...corsHeaders(allow, allowedSet),
          'cache-control': 'no-store',
          'set-cookie': cookieHeader(signed.token),
        },
      });
    } catch {
      return reply({ error: 'ارتباط با Supabase برای ورود مستقل برقرار نشد.', code: 'WORKSPACE_AUTH_LOGIN_UNAVAILABLE' }, 502);
    }
  }

  if (path === '/api/supabase/auth/device/enrollment-grant' && method === 'POST') {
    if (req.headers.get('x-requested-with') !== 'HolooApex') {
      return reply({ error: 'درخواست صدور کد ثبت دستگاه نامعتبر است.', code: 'CSRF_DENIED' }, 403);
    }
    const actor = await actorFor(req, env);
    if (!actor || actor.authSource !== 'supabase_device' || !validWid(actor.workspaceId)) {
      return reply({ error: 'برای صدور کد ثبت دستگاه، ورود دستگاه معتبر لازم است.', code: 'DEVICE_SESSION_REQUIRED' }, 401);
    }
    if (actor.role !== 'admin') {
      return reply({ error: 'صدور کد ثبت دستگاه جدید فقط توسط مدیر اصلی (مهران) مجاز است.', code: 'ADMIN_ROLE_REQUIRED' }, 403);
    }
    let body;
    try {
      body = await readJson(req);
    } catch {
      return reply({ error: 'بدنه درخواست نامعتبر است.' }, 400);
    }
    const targetLabel = String(body?.targetLabel || '').trim();
    const labels = ['مهران', 'احسان', 'مغازه'];
    if (!labels.includes(targetLabel)) {
      return reply({ error: 'برچسب دستگاه مقصد معتبر نیست (فقط مهران، احسان یا مغازه مجاز است).', code: 'INVALID_DEVICE_LABEL' }, 400);
    }
    const expectedDeviceId = body?.expectedDeviceId ? String(body.expectedDeviceId).trim() : null;
    if (expectedDeviceId !== null && !/^[A-Za-z0-9_-]{6,64}$/.test(expectedDeviceId)) {
      return reply({ error: 'شناسه دستگاه مقصد نامعتبر است.', code: 'INVALID_EXPECTED_DEVICE_ID' }, 400);
    }
    const ttlMin = Math.min(60, Math.max(1, Number.parseInt(String(body?.expiresMinutes || '15'), 10) || 15));
    const cfg = sbBase(env);
    if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
    const activeQ = new URLSearchParams({
      workspace_id: 'eq.' + actor.workspaceId,
      device_label: 'eq.' + targetLabel,
      status: 'eq.active',
      select: 'device_id',
      limit: '1',
    });
    try {
      const activeResp = await fetch(cfg.base + '/rest/v1/holoo_apex_trusted_devices?' + activeQ, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(4500),
      });
      if (!activeResp.ok) {
        return reply({ error: 'بررسی وضعیت دستگاه‌های فعال ناموفق بود.', code: 'TRUSTED_DEVICE_STORE_UNAVAILABLE' }, 503);
      }
      const activeRows = await activeResp.json().catch(() => []);
      if (Array.isArray(activeRows) && activeRows.length > 0) {
        return reply(
          {
            error: `یک دستگاه فعال با عنوان «${targetLabel}» هم‌اکنون ثبت شده است؛ ابتدا باید آن دستگاه لغو شود.`,
            code: 'DEVICE_LABEL_ALREADY_ACTIVE',
          },
          409
        );
      }
      const grantToken = 'hgrant_' + randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '').slice(0, 16);
      const grantTokenHash = createHash('sha256')
        .update(actor.workspaceId + ':' + targetLabel + ':' + grantToken)
        .digest('hex');
      const grantId = randomUUID();
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(Date.now() + ttlMin * 60 * 1000).toISOString();
      const targetRole = resolveDeviceRole(undefined, targetLabel);
      const insResp = await fetch(cfg.base + '/rest/v1/holoo_apex_enrollment_grants', {
        method: 'POST',
        headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
        body: JSON.stringify({
          grant_id: grantId,
          workspace_id: actor.workspaceId,
          grant_kind: 'admin_issued',
          target_label: targetLabel,
          target_role: targetRole,
          expected_device_id: expectedDeviceId,
          grant_token_hash: grantTokenHash,
          issued_by_device: actor.deviceId,
          issued_at: nowIso,
          expires_at: expiresAt,
        }),
        signal: AbortSignal.timeout(5000),
      });
      if (!insResp.ok) {
        return reply({ error: 'ثبت کد یک‌بارمصرف دستگاه ناموفق بود.', code: 'GRANT_PERSIST_FAILED' }, 502);
      }
      await writeSecurityAudit(
        cfg,
        actor.uid,
        actor.deviceId,
        actor.deviceLabel,
        'device_grant_issued',
        'success',
        `Issued single-use enrollment grant for ${targetLabel}`
      );
      return reply(
        {
          ok: true,
          grantId,
          workspaceId: actor.workspaceId,
          targetLabel,
          targetRole,
          expectedDeviceId,
          enrollmentGrantToken: grantToken,
          expiresAt,
        },
        200
      );
    } catch {
      return reply({ error: 'ارتباط با پایگاه داده کدهای ثبت برقرار نشد.', code: 'TRUSTED_DEVICE_STORE_UNAVAILABLE' }, 503);
    }
  }

  if (path === '/api/supabase/auth/devices' && method === 'GET') {
    const actor = await actorFor(req, env);
    if (!actor || actor.authSource !== 'supabase_device' || !validWid(actor.workspaceId)) {
      return reply({ error: 'ورود دستگاه معتبر الزامی است.', code: 'DEVICE_SESSION_REQUIRED' }, 401);
    }
    if (actor.role !== 'admin') {
      return reply({ error: 'مشاهده فهرست دستگاه‌های مجاز فقط توسط مدیر اصلی (مهران) مجاز است.', code: 'ADMIN_ROLE_REQUIRED' }, 403);
    }
    const cfg = sbBase(env);
    if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
    try {
      const q = new URLSearchParams({
        workspace_id: 'eq.' + actor.workspaceId,
        select: 'device_id,device_label,role,status,enrolled_at,last_seen_at',
        order: 'enrolled_at.asc',
        limit: '50',
      });
      const resp = await fetch(cfg.base + '/rest/v1/holoo_apex_trusted_devices?' + q, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(5000),
      });
      if (!resp.ok) {
        return reply({ error: 'خواندن فهرست دستگاه‌های مجاز ناموفق بود.', code: 'TRUSTED_DEVICE_STORE_UNAVAILABLE' }, 503);
      }
      return reply({ ok: true, devices: await resp.json() }, 200);
    } catch {
      return reply({ error: 'ارتباط با پایگاه داده دستگاه‌های مجاز برقرار نشد.', code: 'TRUSTED_DEVICE_STORE_UNAVAILABLE' }, 503);
    }
  }

  if (path === '/api/supabase/auth/device/revoke' && method === 'POST') {
    if (req.headers.get('x-requested-with') !== 'HolooApex') {
      return reply({ error: 'درخواست لغو دستگاه نامعتبر است.', code: 'CSRF_DENIED' }, 403);
    }
    const actor = await actorFor(req, env);
    if (!actor || actor.authSource !== 'supabase_device' || !validWid(actor.workspaceId)) {
      return reply({ error: 'ورود دستگاه معتبر الزامی است.', code: 'DEVICE_SESSION_REQUIRED' }, 401);
    }
    if (actor.role !== 'admin') {
      return reply({ error: 'لغو دسترسی دستگاه‌ها فقط توسط مدیر اصلی (مهران) مجاز است.', code: 'ADMIN_ROLE_REQUIRED' }, 403);
    }
    let body;
    try {
      body = await readJson(req);
    } catch {
      return reply({ error: 'بدنه درخواست نامعتبر است.' }, 400);
    }
    const targetDeviceId = String(body?.deviceId || '').trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(targetDeviceId)) {
      return reply({ error: 'شناسه دستگاه مقصد معتبر نیست.', code: 'INVALID_DEVICE_ID' }, 400);
    }
    if (targetDeviceId === actor.deviceId) {
      return reply({ error: 'امکان لغو دسترسی دستگاه فعال مدیر جاری وجود ندارد.', code: 'CANNOT_REVOKE_SELF' }, 400);
    }
    const cfg = sbBase(env);
    if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
    try {
      const revQ = new URLSearchParams({
        workspace_id: 'eq.' + actor.workspaceId,
        device_id: 'eq.' + targetDeviceId,
      });
      const revResp = await fetch(cfg.base + '/rest/v1/holoo_apex_trusted_devices?' + revQ, {
        method: 'PATCH',
        headers: sbHeaders(cfg, { Prefer: 'return=representation' }),
        body: JSON.stringify({ status: 'revoked' }),
        signal: AbortSignal.timeout(5000),
      });
      if (!revResp.ok) {
        return reply({ error: 'لغو دسترسی دستگاه در پایگاه داده ناموفق بود.', code: 'DEVICE_REVOKE_FAILED' }, 502);
      }
      const updated = await revResp.json().catch(() => []);
      if (!Array.isArray(updated) || updated.length === 0) {
        return reply({ error: 'دستگاه موردنظر یافت نشد.', code: 'DEVICE_NOT_FOUND' }, 404);
      }
      await fetch(cfg.base + '/rest/v1/holoo_apex_device_sessions?' + revQ, {
        method: 'PATCH',
        headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
        body: JSON.stringify({ revoked_at: new Date().toISOString() }),
        signal: AbortSignal.timeout(4000),
      }).catch(() => {});
      await writeSecurityAudit(
        cfg,
        actor.uid,
        actor.deviceId,
        actor.deviceLabel,
        'device_revoked',
        'success',
        `Revoked device ${targetDeviceId}`
      );
      return reply({ ok: true, revokedDeviceId: targetDeviceId }, 200);
    } catch {
      return reply({ error: 'ارتباط با پایگاه داده دستگاه‌های مجاز برقرار نشد.', code: 'TRUSTED_DEVICE_STORE_UNAVAILABLE' }, 503);
    }
  }

  if (path === '/api/supabase/auth/device/login' && method === 'POST') {
    if (req.headers.get('x-requested-with') !== 'HolooApex') {
      return reply({ error: 'درخواست ورود دستگاه نامعتبر است.', code: 'CSRF_DENIED' }, 403);
    }
    let body;
    try {
      body = await readJson(req);
    } catch {
      return reply({ error: 'بدنه درخواست نامعتبر است.' }, 400);
    }
    const wid = String(body?.workspaceId || 'atlasris_main').trim();
    const label = String(body?.deviceLabel || '').trim();
    const rawDeviceInstanceId = String(body?.deviceInstanceId || '').trim();
    const deviceSecret = String(body?.deviceSecret || '').trim();
    const enrollmentCode = String(body?.enrollmentGrantToken || body?.enrollmentCode || '').trim();
    const loginPin = String(body?.pin || '');
    const labels = ['مهران', 'احسان', 'مغازه'];
    if (!validWid(wid) || !labels.includes(label) || !/^[A-Za-z0-9_-]{6,64}$/.test(rawDeviceInstanceId)) {
      return reply({ error: 'نام دستگاه، شناسه یکتای دستگاه یا فضای کاری معتبر نیست.', code: 'INVALID_DEVICE_LOGIN' }, 400);
    }
    if (deviceSecret.length < 24 || deviceSecret.length > 256) {
      return reply({ error: 'کلید اعتماد دستگاه معتبر نیست؛ لطفاً دستگاه را مجدداً ثبت امن کنید.', code: 'DEVICE_SECRET_REQUIRED' }, 400);
    }
    if (!/^\\d{6}$/.test(loginPin)) return reply({ error: 'اطلاعات ورود دستگاه معتبر نیست.', code: 'INVALID_DEVICE_CREDENTIALS' }, 401);
    const cfg = sbBase(env);
    if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
    // Use Cloudflare's edge-derived client IP only. A caller-controlled forwarded header must not
    // select a fresh bucket, and the bucket must span workspaces/device labels to resist rotation.
    const ip = req.headers.get('cf-connecting-ip') || 'unknown';
    const rateAllowed = await checkPersistentAuthRateLimit(cfg, `device-login:${ip}`);
    const pinRateAllowed = rateAllowed === true ? await checkPersistentAuthRateLimit(cfg, `shared-pin:${ip}`, 5, 900) : rateAllowed;
    if (rateAllowed === null || pinRateAllowed === null) {
      return reply(
        { error: 'سرویس محدودسازی تلاش‌های ورود در دسترس نیست؛ برای جلوگیری از دور زدن کنترل امنیتی، ورود موقتاً مسدود شد.', code: 'AUTH_RATE_LIMIT_STORE_UNAVAILABLE' },
        503
      );
    }
    if (!rateAllowed || !pinRateAllowed) {
      await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_login', 'rate_limited', 'Shared device login rate limit exceeded');
      return reply({ error: 'تعداد تلاش‌های ورود بیش از حد مجاز است. لطفاً پس از مدتی دوباره تلاش کنید.', code: 'RATE_LIMITED' }, 429);
    }
    const pinValid = verifySharedDeviceLoginPin(loginPin, env);
    if (pinValid === null) return reply({ error: 'ورود امن دستگاه موقتاً در دسترس نیست.', code: 'DEVICE_PIN_AUTH_UNAVAILABLE' }, 503);
    if (!pinValid) {
      await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_login', 'pin_rejected', 'Shared PIN verification failed');
      return reply({ error: 'اطلاعات ورود دستگاه معتبر نیست.', code: 'INVALID_DEVICE_CREDENTIALS' }, 401);
    }
    let effectiveDeviceInstanceId = rawDeviceInstanceId;
    let secretHash = createHash('sha256').update(wid + ':' + effectiveDeviceInstanceId + ':' + deviceSecret).digest('hex');
    const nowIso = new Date().toISOString();
    let assignedRole = resolveDeviceRole(undefined, label);
    try {
      const devQ = new URLSearchParams({
        workspace_id: 'eq.' + wid,
        device_id: 'eq.' + rawDeviceInstanceId,
        select: 'device_id,device_label,device_secret_hash,status,role',
        limit: '1',
      });
      const devResp = await fetch(cfg.base + '/rest/v1/holoo_apex_trusted_devices?' + devQ, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(5000),
      });
      if (!devResp.ok) {
        return reply({ error: 'پایگاه داده دستگاه‌های مجاز در دسترس نیست؛ ورود مسدود شد.', code: 'TRUSTED_DEVICE_STORE_UNAVAILABLE' }, 503);
      }
      const rows = await devResp.json().catch(() => []);
      let existing = Array.isArray(rows) ? rows[0] : null;
      // Recover a trusted device when its local device ID was lost but its original
      // high-entropy secret survived in the browser keystore. The secret is checked
      // against the server's stored hash using the server-side device ID; no enrollment
      // or secret rotation occurs on this path.
      if (!existing) {
        const recoveryQ = new URLSearchParams({
          workspace_id: 'eq.' + wid,
          device_label: 'eq.' + label,
          status: 'eq.active',
          select: 'device_id,device_label,device_secret_hash,status,role',
          limit: '2',
        });
        const recoveryResp = await fetch(cfg.base + '/rest/v1/holoo_apex_trusted_devices?' + recoveryQ, {
          headers: sbHeaders(cfg),
          signal: AbortSignal.timeout(5000),
        });
        if (!recoveryResp.ok) {
          return reply({ error: 'بررسی امن دستگاه قبلی در پایگاه داده ناموفق بود؛ ورود مسدود شد.', code: 'TRUSTED_DEVICE_STORE_UNAVAILABLE' }, 503);
        }
        const recoveryRows = await recoveryResp.json().catch(() => []);
        const recoverable = Array.isArray(recoveryRows) ? recoveryRows : [];
        if (recoverable.length === 1) {
          const candidate = recoverable[0];
          const candidateHash = createHash('sha256')
            .update(wid + ':' + String(candidate.device_id || '') + ':' + deviceSecret)
            .digest('hex');
          if (candidate.device_id && safeStrEq(candidate.device_secret_hash, candidateHash)) {
            existing = candidate;
            effectiveDeviceInstanceId = String(candidate.device_id);
            secretHash = candidateHash;
            await writeSecurityAudit(
              cfg,
              'sbw_' + wid,
              effectiveDeviceInstanceId,
              label,
              'device_login',
              'device_recovered_by_secret',
              'Recovered existing trusted device after local device ID loss; no enrollment performed'
            );
          }
        }
      }
      if (existing) {
        if (existing.status === 'revoked') {
          await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_login', 'revoked_device_blocked', 'Blocked revoked device');
          return reply({ error: 'دسترسی این دستگاه لغو شده است.', code: 'DEVICE_REVOKED' }, 403);
        }
        if (!safeStrEq(existing.device_secret_hash, secretHash)) {
          await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_login', 'device_spoofing_blocked', 'Device secret hash mismatch');
          return reply({ error: 'هویت رمزنگاری‌شده این دستگاه تطابق ندارد (جعل هویت مسدود شد).', code: 'DEVICE_SPOOFING_BLOCKED' }, 403);
        }
        if (existing.device_label && existing.device_label !== label) {
          await writeSecurityAudit(
            cfg,
            'sbw_' + wid,
            rawDeviceInstanceId,
            label,
            'device_login',
            'device_label_impersonation_blocked',
            'Attempted label change from ' + existing.device_label + ' to ' + label
          );
          return reply({ error: 'نام دستگاه ثبت‌شده غیرقابل تغییر است (جعل عنوان دستگاه مسدود شد).', code: 'DEVICE_LABEL_MISMATCH' }, 403);
        }
        assignedRole = resolveDeviceRole(existing.role, existing.device_label || label);
        await fetch(
          cfg.base + '/rest/v1/holoo_apex_trusted_devices?workspace_id=eq.' + encodeURIComponent(wid) + '&device_id=eq.' + encodeURIComponent(effectiveDeviceInstanceId),
          {
            method: 'PATCH',
            headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
            body: JSON.stringify({ last_seen_at: nowIso }),
            signal: AbortSignal.timeout(4000),
          }
        ).catch(() => {});
      } else {
        // Strictly require a single-use grant token (out-of-band initial_admin_bootstrap or admin_issued).
        // Reusable shared DEVICE_ENROLLMENT_SECRET bootstrap is explicitly disabled.
        if (!enrollmentCode) {
          await writeSecurityAudit(
            cfg,
            'sbw_' + wid,
            rawDeviceInstanceId,
            label,
            'device_enroll',
            'enrollment_grant_missing',
            'Missing single-use bootstrap or admin enrollment grant'
          );
          return reply(
            {
              error: 'برای ثبت اولیه هر دستگاه جدید، توکن یک‌بارمصرف ثبت (Out-of-Band Bootstrap یا مجوز مدیر) الزامی است.',
              code: 'ENROLLMENT_GRANT_REQUIRED',
            },
            403
          );
        }
        const legacySharedSecret = String(env.DEVICE_ENROLLMENT_SECRET || '').trim();
        if (legacySharedSecret && safeStrEq(enrollmentCode, legacySharedSecret)) {
          await writeSecurityAudit(
            cfg,
            'sbw_' + wid,
            rawDeviceInstanceId,
            label,
            'device_enroll',
            'shared_secret_bootstrap_blocked',
            'Rejected legacy shared DEVICE_ENROLLMENT_SECRET attempt'
          );
          return reply(
            {
              error: 'ثبت دستگاه با رمز اشتراکی ثابت مسدود است؛ لطفاً از توکن یک‌بارمصرف اختصاصی فضای کاری استفاده کنید.',
              code: 'SHARED_BOOTSTRAP_SECRET_DISABLED',
            },
            403
          );
        }
        const grantTokenHash = createHash('sha256')
          .update(wid + ':' + label + ':' + enrollmentCode)
          .digest('hex');
        const rpcResp = await fetch(cfg.base + '/rest/v1/rpc/holoo_enroll_trusted_device', {
          method: 'POST',
          headers: sbHeaders(cfg),
          body: JSON.stringify({
            p_workspace_id: wid,
            p_device_id: rawDeviceInstanceId,
            p_device_label: label,
            p_device_secret_hash: secretHash,
            p_role: assignedRole,
            p_enrolled_ip: ip.slice(0, 64),
            p_grant_token_hash: grantTokenHash,
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (!rpcResp.ok) {
          const errBody = await rpcResp.json().catch(() => ({}));
          const errMsg = String(errBody?.message || errBody?.details || errBody?.error || '');
          if (/DEVICE_LABEL_ALREADY_ACTIVE/i.test(errMsg)) {
            await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_enroll', 'duplicate_label_blocked', 'Blocked duplicate active device for ' + label);
            return reply(
              {
                error: `یک دستگاه فعال با عنوان «${label}» قبلاً ثبت شده است؛ ثبت همزمان مسدود شد.`,
                code: 'DEVICE_LABEL_ALREADY_ACTIVE',
              },
              403
            );
          }
          if (/DEVICE_ALREADY_REGISTERED/i.test(errMsg)) {
            await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_enroll', 'duplicate_device_blocked', 'Blocked duplicate device id ' + rawDeviceInstanceId);
            return reply({ error: 'این شناسه دستگاه قبلاً ثبت شده است.', code: 'DEVICE_ALREADY_REGISTERED' }, 409);
          }
          if (/BOOTSTRAP_DEVICE_MISMATCH/i.test(errMsg)) {
            await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_enroll', 'bootstrap_device_mismatch', 'Device ID did not match out-of-band bootstrap grant');
            return reply(
              {
                error: 'شناسه این دستگاه با دستگاه مجازِ تعریف‌شده در توکن راه‌اندازی اولیه مطابقت ندارد.',
                code: 'BOOTSTRAP_DEVICE_MISMATCH',
              },
              403
            );
          }
          if (/BOOTSTRAP_ALREADY_COMPLETED/i.test(errMsg)) {
            await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_enroll', 'bootstrap_already_completed', 'Workspace already bootstrapped');
            return reply(
              {
                error: 'راه‌اندازی اولیه این فضای کاری قبلاً تکمیل شده است؛ ثبت دستگاه جدید نیازمند مجوز مدیر است.',
                code: 'BOOTSTRAP_ALREADY_COMPLETED',
              },
              403
            );
          }
          if (/ENROLLMENT_GRANT_REQUIRED/i.test(errMsg)) {
            await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_enroll', 'enrollment_grant_required', 'Missing required single-use grant');
            return reply({ error: 'برای ثبت دستگاه جدید، توکن یک‌بارمصرف معتبر الزامی است.', code: 'ENROLLMENT_GRANT_REQUIRED' }, 403);
          }
          if (/INVALID_ENROLLMENT_GRANT|INVALID_BOOTSTRAP_GRANT/i.test(errMsg)) {
            await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_enroll', 'invalid_grant_denied', 'Invalid, expired, or already-consumed grant');
            return reply({ error: 'توکن یک‌بارمصرف ثبت دستگاه نامعتبر، منقضی یا قبلاً مصرف شده است.', code: 'INVALID_ENROLLMENT_GRANT' }, 403);
          }
          return reply({ error: 'ثبت دستگاه جدید در پایگاه داده ناموفق بود.', code: 'DEVICE_ENROLL_PERSIST_FAILED' }, 502);
        }
        const enrolled = await rpcResp.json().catch(() => ({}));
        assignedRole = resolveDeviceRole(enrolled?.role, label);
        await writeSecurityAudit(
          cfg,
          'sbw_' + wid,
          rawDeviceInstanceId,
          label,
          'device_enroll',
          'enrolled',
          'Trusted device enrolled via single-use grant (' + assignedRole + ')'
        );
      }
    } catch {
      return reply({ error: 'ارتباط با پایگاه داده دستگاه‌های مجاز برقرار نشد؛ ورود مسدود شد.', code: 'TRUSTED_DEVICE_STORE_UNAVAILABLE' }, 503);
    }
    const iat = Date.now();
    const exp = iat + SESSION_TTL;
    const sid = randomUUID();
    let token;
    try {
      token = signDeviceToken({ v: 2, sid, wid, label, did: effectiveDeviceInstanceId, role: assignedRole, iat, exp }, env);
    } catch {
      return reply({ error: 'کلید امضای نشست در Worker پیکربندی نشده است.', code: 'SESSION_SECRET_MISSING' }, 503);
    }
    const tokenHash = createHash('sha256').update(token).digest('hex');
    try {
      const sessResp = await fetch(cfg.base + '/rest/v1/holoo_apex_device_sessions', {
        method: 'POST',
        headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
        body: JSON.stringify({
          session_id: sid,
          workspace_id: wid,
          device_id: effectiveDeviceInstanceId,
          device_label: label,
          role: assignedRole,
          token_hash: tokenHash,
          issued_at: nowIso,
          expires_at: new Date(exp).toISOString(),
          last_used_at: nowIso,
          issued_ip: ip.slice(0, 64),
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (!sessResp.ok) {
        return reply({ error: 'ثبت نشست دستگاه در پایگاه داده ناموفق بود.', code: 'SESSION_PERSIST_FAILED' }, 502);
      }
    } catch {
      return reply({ error: 'پایگاه داده نشست‌ها در دسترس نیست؛ ورود انجام نشد.', code: 'SESSION_STORE_UNAVAILABLE' }, 503);
    }
    await writeSecurityAudit(cfg, 'sbw_' + wid, rawDeviceInstanceId, label, 'device_login', 'success', 'Signed sbd2 session issued (' + assignedRole + ')');
    return new Response(
      JSON.stringify({
        ok: true,
        workspaceId: wid,
        deviceId: rawDeviceInstanceId,
        deviceLabel: label,
        role: assignedRole,
        sessionId: sid,
        expiresAt: new Date(exp).toISOString(),
        authMode: 'trusted_device_signed',
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          ...corsHeaders(allow, allowedSet),
          'cache-control': 'no-store',
          'set-cookie': cookieHeader(token),
        },
      }
    );
  }

  if (path === '/api/supabase/auth/me' && method === 'GET') {
    const actor = await actorFor(req, env);
    if (!actor) {
      return reply({ authenticated: false, workspaceId: null, serverRevision: 0, updatedAt: null, backupCount: 0 }, 200);
    }
    return reply(
      {
        authenticated: true,
        authSource: actor.authSource || 'supabase_device',
        workspaceId: actor.workspaceId,
        deviceId: actor.deviceId,
        deviceLabel: actor.deviceLabel,
        role: actor.role,
        serverRevision: 0,
        updatedAt: null,
        backupCount: 0,
      },
      200
    );
  }

  if (path === '/api/supabase/auth/logout' && method === 'POST') {
    if (req.headers.get('x-requested-with') !== 'HolooApex') {
      return reply({ error: 'درخواست خروج معتبر نیست.', code: 'CSRF_DENIED' }, 403);
    }
    const actor = await actorFor(req, env);
    const cfg = sbBase(env);
    if (actor?.sessionId && cfg) {
      await fetch(cfg.base + '/rest/v1/holoo_apex_device_sessions?session_id=eq.' + encodeURIComponent(actor.sessionId), {
        method: 'PATCH',
        headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
        body: JSON.stringify({ revoked_at: new Date().toISOString() }),
        signal: AbortSignal.timeout(4000),
      }).catch(() => {});
      await writeSecurityAudit(cfg, actor.uid, actor.deviceId, actor.deviceLabel, 'device_logout', 'success', 'Session revoked on logout');
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        ...corsHeaders(allow, allowedSet),
        'set-cookie': SESSION_COOKIE + '=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned',
      },
    });
  }

  return null;
}

async function snapshotRoutes(req, u, env, reply) {
  const listPath = '/api/supabase/snapshots';
  const detailPrefix = '/api/supabase/snapshots/';
  const detailId = u.pathname.startsWith(detailPrefix) ? u.pathname.slice(detailPrefix.length) : '';
  const detailMatch = /^[0-9a-f-]{36}$/i.test(detailId) ? [null, detailId] : null;
  if (u.pathname !== listPath && !detailMatch) return null;
  const method = req.method;
  if (method !== 'GET' && req.headers.get('x-requested-with') !== 'HolooApex') {
    return reply({ error: 'درخواست Snapshot نامعتبر است.', code: 'CSRF_DENIED' }, 403);
  }
  const actor = await actorFor(req, env);
  if (!actor || actor.authSource !== 'supabase_device' || !VALID_DEVICE_ROLES.has(actor.role) || !validWid(actor.workspaceId)) {
    return reply({ error: 'ورود دستگاه مجاز امضاشده لازم است.', code: 'DEVICE_SESSION_REQUIRED' }, 401);
  }
  const cfg = sbBase(env);
  if (!cfg) return reply({ error: 'تنظیمات Supabase در Worker کامل نیست.', code: 'NOT_CONFIGURED' }, 503);
  const table = cfg.base + '/rest/v1/holoo_apex_workspace_snapshots';
  const rest = cfg.base + '/rest/v1/';

  if (u.pathname === listPath && method === 'GET') {
    if (actor.role === 'store_clerk') {
      return reply({ error: 'دسترسی به آرشیو Snapshot ابری برای دستگاه فروشگاه مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
    }
    try {
      const q = new URLSearchParams({
        workspace_id: 'eq.' + actor.workspaceId,
        select: 'id,device_label,snapshot_size_bytes,voucher_count,invoice_count,product_count,record_count,created_at,snapshot_hash',
        order: 'created_at.desc,id.desc',
        limit: '3',
      });
      const r = await fetch(table + '?' + q, { headers: sbHeaders(cfg), signal: AbortSignal.timeout(10000) });
      if (!r.ok) return reply({ error: 'خواندن فهرست Snapshotها ناموفق بود.', code: 'SNAPSHOT_LIST_FAILED' }, 502);
      return reply({ ok: true, snapshots: await r.json() }, 200);
    } catch {
      return reply({ error: 'ارتباط با آرشیو Snapshotها برقرار نشد.', code: 'SNAPSHOT_LIST_NETWORK_ERROR' }, 502);
    }
  }

  if (u.pathname === listPath && method === 'POST') {
    if (actor.role === 'store_clerk') {
      return reply({ error: 'ساخت Snapshot ابری برای دستگاه فروشگاه مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
    }
    let raw;
    try {
      raw = await req.text();
    } catch {
      return reply({ error: 'بدنه درخواست قابل خواندن نیست.' }, 400);
    }
    if (raw.length > 1024) return reply({ error: 'درخواست Snapshot نامعتبر است.' }, 413);
    try {
      // The database builds the complete snapshot from one MVCC-consistent read.
      // This avoids mixing records from different moments while paging through REST.
      const r = await fetch(rest + 'rpc/holoo_create_workspace_snapshot_from_db', {
        method: 'POST',
        headers: sbHeaders(cfg),
        body: JSON.stringify({
          p_workspace_id: actor.workspaceId,
          p_device_id: actor.deviceId,
          p_device_label: actor.deviceLabel,
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        if (String(err?.code || '') === '42501') {
          return reply({ error: 'سطح دسترسی دستگاه در پایگاه داده برای ایجاد Snapshot مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
        }
        if (String(err?.code || '') === '54000') {
          return reply({ error: 'حجم یا تعداد رکوردهای Snapshot از سقف مجاز بیشتر است.', code: 'SNAPSHOT_SIZE_LIMIT' }, 413);
        }
        return reply({ error: 'ثبت Snapshot اتمیک در Supabase ناموفق بود.', code: 'SNAPSHOT_CREATE_FAILED' }, 502);
      }
      const result = await r.json();
      if (!result?.ok || !result?.id) return reply({ error: 'پاسخ ایجاد Snapshot معتبر نیست.' }, 502);
      return reply(
        {
          ok: true,
          id: result.id,
          createdAt: result.createdAt,
          prunedCount: Number(result.prunedCount) || 0,
          recordCount: Number(result.recordCount) || 0,
          snapshotSizeBytes: Number(result.snapshotSizeBytes) || 0,
          hashVerified: result.hashVerified === true,
        },
        200
      );
    } catch {
      return reply({ error: 'ساخت Snapshot اتمیک از مخزن Supabase ناموفق بود.', code: 'SNAPSHOT_CREATE_NETWORK_ERROR' }, 502);
    }
  }

  if (detailMatch && method === 'GET') {
    if (actor.role === 'store_clerk') {
      return reply({ error: 'دسترسی به آرشیو Snapshot ابری برای دستگاه فروشگاه مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
    }
    const id = detailMatch[1].toLowerCase();
    try {
      const r = await fetch(rest + 'rpc/holoo_get_verified_workspace_snapshot', {
        method: 'POST',
        headers: sbHeaders(cfg),
        body: JSON.stringify({
          p_workspace_id: actor.workspaceId,
          p_snapshot_id: id,
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (!r.ok) return reply({ error: 'اعتبارسنجی Snapshot در پایگاه داده ناموفق بود.', code: 'SNAPSHOT_VERIFY_FAILED' }, 502);
      const result = await r.json();
      if (result?.code === 'SNAPSHOT_NOT_FOUND' || result?.ok !== true) {
        return reply({ error: 'Snapshot موردنظر در این فضای کاری پیدا نشد.', code: 'SNAPSHOT_NOT_FOUND' }, 404);
      }
      if (result.integrityVerified !== true) {
        return reply({ error: 'مهر صحت، اندازه، تعداد رکورد یا شناسه فضای کاری Snapshot با داده ذخیره‌شده مطابقت ندارد.', code: 'SNAPSHOT_INTEGRITY_FAILED' }, 409);
      }
      if (typeof result.snapshotCanonicalJson !== 'string' || !result.snapshot || !result.metadata) {
        return reply({ error: 'ساختار پاسخ اعتبارسنجی Snapshot نامعتبر است.', code: 'SNAPSHOT_VERIFY_RESPONSE_INVALID' }, 502);
      }
      return reply({
        ok: true,
        integrityVerified: true,
        snapshot: result.snapshot,
        snapshotCanonicalJson: result.snapshotCanonicalJson,
        metadata: result.metadata,
      }, 200);
    } catch {
      return reply({ error: 'ارتباط با Snapshot انتخاب‌شده برقرار نشد.' }, 502);
    }
  }

  if (detailMatch && method === 'DELETE') {
    if (actor.role !== 'admin') {
      return reply({ error: 'حذف Snapshot ابری فقط توسط دستگاه مدیر اصلی مجاز است.', code: 'ADMIN_ROLE_REQUIRED' }, 403);
    }
    const id = detailMatch[1].toLowerCase();
    try {
      const q = new URLSearchParams({ workspace_id: 'eq.' + actor.workspaceId, id: 'eq.' + id });
      const r = await fetch(table + '?' + q, {
        method: 'DELETE',
        headers: sbHeaders(cfg, { Prefer: 'return=representation' }),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return reply({ error: 'حذف Snapshot ناموفق بود.' }, 502);
      const rows = await r.json();
      if (!Array.isArray(rows) || rows.length === 0) {
        return reply({ error: 'Snapshot موردنظر پیدا نشد.', code: 'SNAPSHOT_NOT_FOUND' }, 404);
      }
      return reply({ ok: true }, 200);
    } catch {
      return reply({ error: 'حذف Snapshot از Supabase ناموفق بود.' }, 502);
    }
  }

  return reply({ error: 'متد درخواست Snapshot پشتیبانی نمی‌شود.' }, 405);
}

async function devicePresenceRoutes(req, u, env, reply) {
  if (u.pathname !== '/api/supabase/presence') return null;
  const method = req.method;
  if (method !== 'GET' && req.headers.get('x-requested-with') !== 'HolooApex') {
    return reply({ error: 'درخواست وضعیت دستگاه نامعتبر است.', code: 'CSRF_DENIED' }, 403);
  }
  const actor = await actorFor(req, env);
  if (!actor || actor.authSource !== 'supabase_device' || !VALID_DEVICE_ROLES.has(actor.role) || !validWid(actor.workspaceId)) {
    return reply({ error: 'ورود دستگاه مجاز امضاشده لازم است.', code: 'DEVICE_SESSION_REQUIRED' }, 401);
  }
  const cfg = sbBase(env);
  if (!cfg) return reply({ error: 'تنظیمات Supabase در Worker کامل نیست.', code: 'NOT_CONFIGURED' }, 503);
  const table = cfg.base + '/rest/v1/holoo_apex_device_presence';

  if (method === 'GET') {
    try {
      const cutoff = new Date(Date.now() - 90000).toISOString();
      const q = new URLSearchParams({
        workspace_id: 'eq.' + actor.workspaceId,
        heartbeat_at: 'gt.' + cutoff,
        select: 'device_id,device_label,operator_name,active_module,editing_record_key,editing_record_label,heartbeat_at',
        order: 'heartbeat_at.desc',
        limit: '10',
      });
      const r = await fetch(table + '?' + q, { headers: sbHeaders(cfg), signal: AbortSignal.timeout(7000) });
      if (!r.ok) return reply({ error: 'خواندن وضعیت دستگاه‌ها ناموفق بود.', code: 'PRESENCE_READ_FAILED' }, 502);
      const rows = await r.json();
      const devices = rows
        .map((x) => ({ ...x, owner_id: actor.uid, device_id: String(x.device_id || '').slice(0, 64) }))
        .filter((x) => x.device_id);
      return reply({ ok: true, devices, currentDeviceId: actor.deviceId }, 200);
    } catch {
      return reply({ error: 'ارتباط با وضعیت دستگاه‌ها برقرار نشد.', code: 'PRESENCE_READ_NETWORK_ERROR' }, 502);
    }
  }

  if (method === 'POST') {
    let raw;
    try {
      raw = await req.text();
    } catch {
      return reply({ error: 'بدنه درخواست قابل خواندن نیست.' }, 400);
    }
    if (raw.length > 4096) return reply({ error: 'درخواست وضعیت دستگاه بیش از حد مجاز است.' }, 413);
    let b;
    try {
      b = JSON.parse(raw);
    } catch {
      return reply({ error: 'JSON نامعتبر است.' }, 400);
    }
    const mod = String(b?.activeModule || '');
    const recordKey = b?.editingRecordKey === null || b?.editingRecordKey === undefined ? '' : String(b.editingRecordKey);
    const recordLabel = b?.editingRecordLabel === null || b?.editingRecordLabel === undefined ? '' : String(b.editingRecordLabel);
    if (mod.length < 1 || mod.length > 80 || recordKey.length > 180 || recordLabel.length > 180) {
      return reply({ error: 'اطلاعات وضعیت دستگاه معتبر نیست.' }, 400);
    }
    const now = new Date().toISOString();
    try {
      const q = table + '?on_conflict=workspace_id,device_id';
      const payload = {
        workspace_id: actor.workspaceId,
        device_id: actor.deviceId,
        device_label: actor.deviceLabel,
        operator_name: actor.deviceLabel,
        active_module: mod,
        editing_record_key: recordKey || null,
        editing_record_label: recordLabel || null,
        heartbeat_at: now,
        updated_at: now,
      };
      const r = await fetch(q, {
        method: 'POST',
        headers: sbHeaders(cfg, { Prefer: 'resolution=merge-duplicates,return=representation' }),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(7000),
      });
      if (!r.ok) return reply({ error: 'ثبت وضعیت دستگاه ناموفق بود.', code: 'PRESENCE_WRITE_FAILED' }, 502);
      return reply({ ok: true, heartbeatAt: now }, 200);
    } catch {
      return reply({ error: 'ارتباط با وضعیت دستگاه برقرار نشد.', code: 'PRESENCE_WRITE_NETWORK_ERROR' }, 502);
    }
  }

  if (method === 'DELETE') {
    try {
      const q = new URLSearchParams({ workspace_id: 'eq.' + actor.workspaceId, device_id: 'eq.' + actor.deviceId });
      const r = await fetch(table + '?' + q, {
        method: 'DELETE',
        headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
        signal: AbortSignal.timeout(7000),
      });
      if (!r.ok) return reply({ error: 'حذف وضعیت دستگاه ناموفق بود.', code: 'PRESENCE_DELETE_FAILED' }, 502);
      return reply({ ok: true }, 200);
    } catch {
      return reply({ error: 'ارتباط با وضعیت دستگاه برقرار نشد.', code: 'PRESENCE_DELETE_NETWORK_ERROR' }, 502);
    }
  }

  return reply({ error: 'متد درخواست وضعیت دستگاه پشتیبانی نمی‌شود.' }, 405);
}

async function accountingRoutes(req, u, env, reply) {
  const path = u.pathname;
  const method = req.method;
  if (!path.startsWith('/api/supabase/accounting/') && path !== '/api/supabase/workspace-extensions') return null;
  if (method !== 'GET' && req.headers.get('x-requested-with') !== 'HolooApex') {
    return reply({ error: 'درخواست حسابداری نامعتبر است.', code: 'CSRF_DENIED' }, 403);
  }
  const actor = await actorFor(req, env);
  if (!actor || actor.authSource !== 'supabase_device' || !VALID_DEVICE_ROLES.has(actor.role) || !validWid(actor.workspaceId)) {
    return reply({ error: 'ورود دستگاه مجاز امضاشده لازم است.', code: 'DEVICE_SESSION_REQUIRED' }, 401);
  }
  const cfg = sbBase(env);
  if (!cfg) return reply({ error: 'تنظیمات Supabase در Worker کامل نیست.', code: 'NOT_CONFIGURED' }, 503);
  const names = ALL_ACCOUNTING_COLLECTIONS;
  const rest = cfg.base + '/rest/v1/';

  if (path === '/api/supabase/workspace-extensions' && method === 'GET') {
    try {
      const q = new URLSearchParams({
        workspace_id: 'eq.' + actor.workspaceId,
        select: 'payload,revision,updated_at',
        limit: '1',
      });
      const r = await fetch(rest + 'holoo_apex_workspace_extensions?' + q, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return reply({ error: 'خواندن تنظیمات فضای کاری ناموفق بود.' }, 502);
      const rows = await r.json();
      const row = Array.isArray(rows) ? rows[0] : null;
      return reply(
        {
          ok: true,
          exists: Boolean(row),
          payload: row?.payload || null,
          revision: Number(row?.revision || 0),
          updatedAt: row?.updated_at || null,
        },
        200
      );
    } catch {
      return reply({ error: 'ارتباط با تنظیمات فضای کاری برقرار نشد.' }, 502);
    }
  }

  if (path === '/api/supabase/workspace-extensions' && method === 'POST') {
    if (actor.role === 'store_clerk') {
      return reply({ error: 'تغییر تنظیمات فضای کاری برای دستگاه فروشگاه مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
    }
    let raw;
    try {
      raw = await req.text();
    } catch {
      return reply({ error: 'بدنه درخواست قابل خواندن نیست.' }, 400);
    }
    if (raw.length > 1100000) return reply({ error: 'حجم تنظیمات فضای کاری بیش از حد مجاز است.' }, 413);
    let b;
    try {
      b = JSON.parse(raw);
    } catch {
      return reply({ error: 'JSON نامعتبر است.' }, 400);
    }
    const payload = b?.payload;
    const expected = b?.expectedRevision;
    if (
      !payload ||
      typeof payload !== 'object' ||
      Array.isArray(payload) ||
      JSON.stringify(payload).length > 1048576 ||
      !Number.isSafeInteger(expected) ||
      expected < 0
    ) {
      return reply({ error: 'ساختار تنظیمات یا نسخه مورد انتظار معتبر نیست.' }, 400);
    }
    try {
      const r = await fetch(rest + 'rpc/holoo_save_workspace_extensions', {
        method: 'POST',
        headers: sbHeaders(cfg),
        body: JSON.stringify({
          p_workspace_id: actor.workspaceId,
          p_device_id: actor.deviceId,
          p_payload: payload,
          p_expected_revision: expected,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        if (String(err?.code || '') === '42501') {
          return reply({ error: 'سطح دسترسی دستگاه در پایگاه داده برای تغییر تنظیمات فضای کاری مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
        }
        return reply({ error: 'ذخیره تنظیمات فضای کاری ناموفق بود.' }, 502);
      }
      const result = await r.json();
      if (result?.code === 'REVISION_CONFLICT') {
        return reply(
          {
            error: 'تنظیمات این فضا روی دستگاه دیگری تغییر کرده است؛ برای جلوگیری از بازنویسی، همگام‌سازی متوقف شد.',
            code: 'REVISION_CONFLICT',
            revision: Number(result.revision || 0),
          },
          409
        );
      }
      if (!result?.ok || !Number.isSafeInteger(Number(result.revision))) {
        return reply({ error: 'پاسخ ذخیره تنظیمات معتبر نیست.' }, 502);
      }
      return reply({ ok: true, revision: Number(result.revision), updatedAt: result.updatedAt || null }, 200);
    } catch {
      return reply({ error: 'ارتباط با پایگاه داده برقرار نشد.' }, 502);
    }
  }

  if (path === '/api/supabase/accounting/vouchers/reserve-number' && method === 'POST') {
    const voucherPermErr = checkCollectionPermission(actor.role, 'vouchers', 'upsert');
    if (voucherPermErr) return reply(voucherPermErr, 403);
    let b;
    try {
      b = await readJson(req);
    } catch {
      return reply({ error: 'بدنه درخواست نامعتبر است.' }, 400);
    }
    const fy = String(b?.fiscalYear || '');
    const max = b?.fallbackMax;
    const op = String(b?.operationId || '').toLowerCase();
    if (
      !/^[0-9]{2,8}$/.test(fy) ||
      !Number.isSafeInteger(max) ||
      max < 0 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(op)
    ) {
      return reply({ error: 'سال مالی، شماره مبنا یا شناسه عملیات معتبر نیست.' }, 400);
    }
    try {
      const hash = createHash('sha256').update(JSON.stringify({ fiscalYear: fy, fallbackMax: max })).digest('hex');
      const r = await fetch(rest + 'rpc/holoo_reserve_voucher_number', {
        method: 'POST',
        headers: sbHeaders(cfg),
        body: JSON.stringify({
          p_workspace_id: actor.workspaceId,
          p_fiscal_year: fy,
          p_fallback_max: max,
          p_device_id: actor.deviceId,
          p_operation_id: op,
          p_request_hash: hash,
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (!r.ok) return reply({ error: 'رزرو شماره سند ناموفق بود.', code: 'VOUCHER_COUNTER_FAILED' }, 502);
      const result = await r.json();
      const number = Number(result?.number);
      if (!Number.isSafeInteger(number) || number < 1 || result?.operationId !== op) {
        return reply({ error: 'پاسخ شمارنده معتبر نیست.' }, 502);
      }
      return reply({ ok: true, number, fiscalYear: fy, operationId: op }, 200);
    } catch {
      return reply({ error: 'ارتباط با شمارنده اسناد برقرار نشد.' }, 502);
    }
  }

  if (path === '/api/supabase/accounting/transactions' && method === 'POST') {
    let raw;
    try {
      raw = await req.text();
    } catch {
      return reply({ error: 'بدنه درخواست قابل خواندن نیست.' }, 400);
    }
    if (raw.length > 6200000) return reply({ error: 'حجم تراکنش بیش از حد مجاز است.' }, 413);
    let b;
    try {
      b = JSON.parse(raw);
    } catch {
      return reply({ error: 'JSON نامعتبر است.' }, 400);
    }
    const op = String(b?.operationId || '').toLowerCase();
    const ms = b?.mutations;
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(op) ||
      !Array.isArray(ms) ||
      ms.length < 1 ||
      ms.length > 1000
    ) {
      return reply({ error: 'شناسه عملیات یا تعداد تغییرات معتبر نیست.' }, 400);
    }
    const seen = new Set();
    for (const m of ms) {
      if (
        !m ||
        typeof m !== 'object' ||
        !names.includes(m.collectionName) ||
        typeof m.recordId !== 'string' ||
        !/^[A-Za-z0-9_:.@-]{1,160}$/.test(m.recordId) ||
        !['upsert', 'delete', undefined].includes(m.action) ||
        !Number.isSafeInteger(m.expectedVersion) ||
        m.expectedVersion < 0
      ) {
        return reply({ error: 'ساختار تغییر رکورد معتبر نیست.' }, 400);
      }
      const mutAction = m.action || 'upsert';
      if (m.collectionName === 'auditLogs' && mutAction === 'upsert' && m.expectedVersion > 0) {
        return reply({ error: 'سوابق ممیزی فقط قابل افزودن هستند و ویرایش آن‌ها مجاز نیست.', code: 'IMMUTABLE_AUDIT_LOG' }, 403);
      }
      const batchPermErr = checkCollectionPermission(actor.role, String(m.collectionName), mutAction);
      if (batchPermErr) return reply(batchPermErr, 403);
      const k = m.collectionName + ':' + m.recordId;
      if (seen.has(k)) return reply({ error: 'رکورد تکراری در تراکنش مجاز نیست.' }, 400);
      seen.add(k);
      if (mutAction === 'upsert') {
        if (!m.payload || typeof m.payload !== 'object' || Array.isArray(m.payload)) {
          return reply({ error: 'محتوای رکورد معتبر نیست.' }, 400);
        }
        if (m.collectionName === 'vouchers' && (!/^[0-9]{2,8}$/.test(String(m.fiscalYear || '')) || !Number.isSafeInteger(m.sequenceNo) || m.sequenceNo < 1)) {
          return reply({ error: 'سال مالی یا شماره سند معتبر نیست.' }, 400);
        }
        const valErr = validateAccountingRecordPayload(m.collectionName, m.payload);
        if (valErr) return reply(valErr, 422);
      }
      if (m.collectionName !== 'vouchers' && m.sequenceNo !== null && m.sequenceNo !== undefined) {
        return reply({ error: 'شماره سند فقط برای اسناد مجاز است.' }, 400);
      }
    }
    try {
      const hash = createHash('sha256')
        .update(stableAccountingJson({ operationType: 'accounting_business_batch', mutations: ms }))
        .digest('hex');
      const r = await fetch(rest + 'rpc/holoo_apply_accounting_batch', {
        method: 'POST',
        headers: sbHeaders(cfg),
        body: JSON.stringify({
          p_workspace_id: actor.workspaceId,
          p_device_id: actor.deviceId,
          p_operation_id: op,
          p_request_hash: hash,
          p_mutations: ms,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        const pgCode = /^[A-Z0-9_]{2,20}$/.test(String(e.code || '')) ? String(e.code) : '';
        const errTxt = `${e.message || ''} ${e.details || ''}`;
        if (pgCode === '42501') {
          return reply({ error: 'سطح دسترسی دستگاه در پایگاه داده برای این تراکنش مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
        }
        if (pgCode === '23505' && /voucher_sequence/i.test(errTxt)) {
          return reply({ error: 'شماره سند در این سال مالی قبلاً توسط دستگاه دیگری ثبت شده است.', code: 'VOUCHER_SEQUENCE_CONFLICT' }, 409);
        }
        if (pgCode === '40001' || pgCode === '23505' || r.status === 409) {
          return reply({ error: 'تعارض نسخه در تراکنش رخ داد.', code: 'VERSION_CONFLICT' }, 409);
        }
        return reply({ error: 'ثبت تراکنش حسابداری ناموفق بود.', code: pgCode || 'ACCOUNTING_BATCH_FAILED' }, 502);
      }
      const result = await r.json();
      if (!result?.ok || result.operationId !== op || !Array.isArray(result.records) || result.records.length !== ms.length) {
        return reply({ error: 'پاسخ تراکنش حسابداری معتبر نیست.' }, 502);
      }
      return reply(result, 200);
    } catch {
      return reply({ error: 'ارتباط با پایگاه داده برقرار نشد؛ شناسه عملیات را برای تلاش مجدد حفظ کنید.' }, 502);
    }
  }

  if (path === '/api/supabase/accounting/migration/inventory' && method === 'GET') {
    if (actor.role === 'store_clerk') {
      return reply({ error: 'مشاهده گزارش موجودی رکوردهای حسابداری برای دستگاه فروشگاه مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
    }
    try {
      const readableCollections = names.filter((name) => canRoleReadCollection(actor.role, name));
      const counts = await Promise.all(
        readableCollections.map(async (name) => {
          const q = new URLSearchParams({
            select: 'record_id',
            workspace_id: 'eq.' + actor.workspaceId,
            collection_name: 'eq.' + name,
          });
          const r = await fetch(rest + 'holoo_apex_records?' + q, {
            method: 'HEAD',
            headers: sbHeaders(cfg, { Prefer: 'count=exact', Range: '0-0' }),
            signal: AbortSignal.timeout(8000),
          });
          if (!r.ok) throw Error('count');
          const m = (r.headers.get('content-range') || '').match(/\/(\d+)$/);
          if (!m) throw Error('count');
          return [name, Number(m[1])];
        })
      );
      return reply(
        {
          ok: true,
          workspaceId: actor.workspaceId,
          collectionCounts: Object.fromEntries(counts),
          totalRecords: counts.reduce((acc, x) => acc + x[1], 0),
          checkedAt: new Date().toISOString(),
          includesSoftDeleted: true,
          readOnly: true,
        },
        200
      );
    } catch {
      return reply({ error: 'گزارش موجودی حسابداری ناموفق بود.' }, 502);
    }
  }

  if (path === '/api/supabase/accounting/changes' && method === 'GET') {
    const after = String(u.searchParams.get('afterEventId') || '0');
    const limit = Math.min(500, Math.max(1, Number.parseInt(u.searchParams.get('limit') || '200', 10) || 200));
    if (!/^\d{1,18}$/.test(after)) return reply({ error: 'نشانگر تغییرات معتبر نیست.' }, 400);
    try {
      const q = new URLSearchParams({
        workspace_id: 'eq.' + actor.workspaceId,
        event_id: 'gt.' + after,
        select: 'event_id,collection_name,record_id,record_version,action,payload,deleted_at,created_at',
        order: 'event_id.asc',
        limit: String(limit + 1),
      });
      const r = await fetch(rest + 'holoo_apex_change_events?' + q, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return reply({ error: 'خواندن تغییرات ناموفق بود.' }, 502);
      const rows = await r.json();
      const rawPage = rows.slice(0, limit);
      const last = rawPage[rawPage.length - 1];
      const events = rawPage.filter((ev) => canRoleReadCollection(actor.role, String(ev?.collection_name || '')));
      return reply(
        {
          ok: true,
          events,
          limit,
          nextCursor: last ? String(last.event_id) : after,
          hasMore: rows.length > limit,
        },
        200
      );
    } catch {
      return reply({ error: 'ارتباط با change feed برقرار نشد.' }, 502);
    }
  }

  // Paginated current-state read used for the first authoritative device sync.
  const recordPageMatch = path.match(/^\/api\/supabase\/accounting\/records\/([^/]+)$/);
  if (recordPageMatch && method === 'GET') {
    const collection = decodeURIComponent(recordPageMatch[1]);
    if (!names.includes(collection)) return reply({ error: 'نام مجموعه معتبر نیست.' }, 400);
    const readErr = checkCollectionPermission(actor.role, collection, 'read');
    if (readErr) return reply(readErr, 403);
    const limit = Math.min(200, Math.max(1, Number.parseInt(u.searchParams.get('limit') || '100', 10) || 100));
    const updatedAfter = String(u.searchParams.get('updatedAfter') || '');
    const afterRecordId = String(u.searchParams.get('afterRecordId') || '');
    if (Boolean(updatedAfter) !== Boolean(afterRecordId) ||
        (updatedAfter && (Number.isNaN(Date.parse(updatedAfter)) || !/^[A-Za-z0-9_:.@-]{1,160}$/.test(afterRecordId)))) {
      return reply({ error: 'نشانگر صفحه‌بندی معتبر نیست.' }, 400);
    }
    try {
      const q = new URLSearchParams({
        workspace_id: 'eq.' + actor.workspaceId,
        collection_name: 'eq.' + collection,
        select: 'record_id,payload,record_version,fiscal_year,sequence_no,created_at,updated_at,deleted_at',
        order: 'updated_at.asc,record_id.asc',
        limit: String(limit),
      });
      if (updatedAfter) {
        q.set('or', `(updated_at.gt.${updatedAfter},and(updated_at.eq.${updatedAfter},record_id.gt.${afterRecordId}))`);
      }
      const r = await fetch(rest + 'holoo_apex_records?' + q, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return reply({ error: 'خواندن رکوردها ناموفق بود.' }, 502);
      const records = await r.json();
      if (!Array.isArray(records)) return reply({ error: 'ساختار رکوردهای سرور نامعتبر است.' }, 502);
      const last = records.length === limit ? records[records.length - 1] : null;
      return reply({
        ok: true,
        records,
        limit,
        nextCursor: last?.updated_at ? { updatedAfter: last.updated_at, afterRecordId: last.record_id } : null,
        hasMore: Boolean(last),
      }, 200);
    } catch {
      return reply({ error: 'ارتباط با پایگاه داده برقرار نشد.' }, 502);
    }
  }

  // Single-record normalized CRUD with identical RBAC matrix as server.ts
  const singleMatch = path.match(/^\/api\/supabase\/accounting\/records\/([^/]+)\/([^/]+)$/);
  if (singleMatch) {
    const collection = decodeURIComponent(singleMatch[1]);
    const recordId = decodeURIComponent(singleMatch[2]);
    if (!names.includes(collection) || !/^[A-Za-z0-9_:.@-]{1,160}$/.test(recordId)) {
      return reply({ error: 'شناسه مجموعه یا رکورد معتبر نیست.' }, 400);
    }

    if (method === 'GET') {
      const readOneErr = checkCollectionPermission(actor.role, collection, 'read');
      if (readOneErr) return reply(readOneErr, 403);
      try {
        const q = new URLSearchParams({
          workspace_id: 'eq.' + actor.workspaceId,
          collection_name: 'eq.' + collection,
          record_id: 'eq.' + recordId,
          select: 'record_id,payload,record_version,fiscal_year,sequence_no,created_at,updated_at,deleted_at',
          limit: '1',
        });
        const r = await fetch(rest + 'holoo_apex_records?' + q, {
          headers: sbHeaders(cfg),
          signal: AbortSignal.timeout(8000),
        });
        if (!r.ok) return reply({ error: 'خواندن رکورد ناموفق بود.' }, 502);
        const rows = await r.json();
        if (!Array.isArray(rows) || !rows[0]) return reply({ error: 'رکورد پیدا نشد.' }, 404);
        return reply({ ok: true, record: rows[0] }, 200);
      } catch {
        return reply({ error: 'ارتباط با پایگاه داده برقرار نشد.' }, 502);
      }
    }

    if (method === 'PUT') {
      let raw;
      try {
        raw = await req.text();
      } catch {
        return reply({ error: 'بدنه درخواست قابل خواندن نیست.' }, 400);
      }
      if (raw.length > 2000000) return reply({ error: 'حجم رکورد بیش از حد مجاز است.' }, 413);
      let b;
      try {
        b = JSON.parse(raw);
      } catch {
        return reply({ error: 'JSON نامعتبر است.' }, 400);
      }
      const op = String(b?.operationId || '').toLowerCase();
      const expectedVersion = b?.expectedVersion;
      const payload = b?.payload;
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(op) ||
        !Number.isSafeInteger(expectedVersion) ||
        expectedVersion < 0 ||
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload)
      ) {
        return reply({ error: 'ساختار درخواست ذخیره رکورد معتبر نیست.' }, 400);
      }
      if (collection === 'auditLogs' && expectedVersion > 0) {
        return reply({ error: 'سوابق ممیزی فقط قابل افزودن هستند و ویرایش آن‌ها مجاز نیست.', code: 'IMMUTABLE_AUDIT_LOG' }, 403);
      }
      const upsertPermErr = checkCollectionPermission(actor.role, collection, 'upsert');
      if (upsertPermErr) return reply(upsertPermErr, 403);
      const valErr = validateAccountingRecordPayload(collection, payload);
      if (valErr) return reply(valErr, 422);
      try {
        const hash = createHash('sha256')
          .update(stableAccountingJson({ collection, recordId, action: 'upsert', expectedVersion, payload }))
          .digest('hex');
        const r = await fetch(rest + 'rpc/holoo_apply_accounting_record_mutation', {
          method: 'POST',
          headers: sbHeaders(cfg),
          body: JSON.stringify({
            p_workspace_id: actor.workspaceId,
            p_device_id: actor.deviceId,
            p_operation_id: op,
            p_operation_type: 'accounting_record_upsert',
            p_request_hash: hash,
            p_collection_name: collection,
            p_record_id: recordId,
            p_expected_version: expectedVersion,
            p_payload: payload,
            p_fiscal_year: b?.fiscalYear || null,
            p_sequence_no: b?.sequenceNo ?? null,
          }),
          signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) {
          const e = await r.json().catch(() => ({}));
          const pgCode = /^[A-Z0-9_]{2,20}$/.test(String(e.code || '')) ? String(e.code) : '';
          const errTxt = `${e.message || ''} ${e.details || ''}`;
          if (pgCode === '42501') {
            return reply({ error: 'سطح دسترسی دستگاه در پایگاه داده برای این عملیات مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
          }
          if (pgCode === '23505' && /voucher_sequence/i.test(errTxt)) {
            return reply({ error: 'شماره سند در این سال مالی قبلاً توسط دستگاه دیگری ثبت شده است.', code: 'VOUCHER_SEQUENCE_CONFLICT' }, 409);
          }
          if (pgCode === '40001' || pgCode === '23505' || r.status === 409) {
            return reply({ error: 'تعارض نسخه رکورد رخ داد.', code: 'VERSION_CONFLICT' }, 409);
          }
          return reply({ error: 'ذخیره رکورد ناموفق بود.', code: pgCode || 'RECORD_UPSERT_FAILED' }, 502);
        }
        return reply(await r.json(), 200);
      } catch {
        return reply({ error: 'ارتباط با پایگاه داده برقرار نشد.' }, 502);
      }
    }

    if (method === 'DELETE') {
      let b;
      try {
        b = await readJson(req);
      } catch {
        return reply({ error: 'بدنه درخواست نامعتبر است.' }, 400);
      }
      const op = String(b?.operationId || '').toLowerCase();
      const expectedVersion = b?.expectedVersion;
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(op) ||
        !Number.isSafeInteger(expectedVersion) ||
        expectedVersion < 1
      ) {
        return reply({ error: 'ساختار حذف رکورد معتبر نیست.' }, 400);
      }
      const deletePermErr = checkCollectionPermission(actor.role, collection, 'delete');
      if (deletePermErr) return reply(deletePermErr, 403);
      try {
        const hash = createHash('sha256')
          .update(stableAccountingJson({ collection, recordId, action: 'delete', expectedVersion }))
          .digest('hex');
        const r = await fetch(rest + 'rpc/holoo_apply_accounting_record_mutation', {
          method: 'POST',
          headers: sbHeaders(cfg),
          body: JSON.stringify({
            p_workspace_id: actor.workspaceId,
            p_device_id: actor.deviceId,
            p_operation_id: op,
            p_operation_type: 'accounting_record_delete',
            p_request_hash: hash,
            p_collection_name: collection,
            p_record_id: recordId,
            p_expected_version: expectedVersion,
            p_payload: null,
            p_fiscal_year: null,
            p_sequence_no: null,
          }),
          signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) {
          const e = await r.json().catch(() => ({}));
          const pgCode = /^[A-Z0-9_]{2,20}$/.test(String(e.code || '')) ? String(e.code) : '';
          if (pgCode === '42501') {
            return reply({ error: 'سطح دسترسی دستگاه در پایگاه داده برای حذف این رکورد مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
          }
          if (pgCode === '40001' || r.status === 409) {
            return reply({ error: 'تعارض نسخه هنگام حذف رکورد رخ داد.', code: 'VERSION_CONFLICT' }, 409);
          }
          return reply({ error: 'حذف رکورد ناموفق بود.', code: pgCode || 'RECORD_DELETE_FAILED' }, 502);
        }
        return reply(await r.json(), 200);
      } catch {
        return reply({ error: 'ارتباط با پایگاه داده برقرار نشد.' }, 502);
      }
    }

    return reply({ error: 'متد درخواست رکورد پشتیبانی نمی‌شود.' }, 405);
  }

  const m = path.match(/^\/api\/supabase\/accounting\/records\/([^/]+)$/);
  if (m && method === 'GET') {
    const name = decodeURIComponent(m[1]);
    if (!names.includes(name)) return reply({ error: 'نام مجموعه معتبر نیست.' }, 400);
    const readPermErr = checkCollectionPermission(actor.role, name, 'read');
    if (readPermErr) return reply(readPermErr, 403);
    const limit = Math.min(200, Math.max(1, Number.parseInt(u.searchParams.get('limit') || '100', 10) || 100));
    const updated = u.searchParams.get('updatedAfter') || '';
    const after = u.searchParams.get('afterRecordId') || '';
    if (Boolean(updated) !== Boolean(after) || (updated && (Number.isNaN(Date.parse(updated)) || !/^[A-Za-z0-9_:.@-]{1,160}$/.test(after)))) {
      return reply({ error: 'نشانگر صفحه‌بندی معتبر نیست.' }, 400);
    }
    try {
      const q = new URLSearchParams({
        workspace_id: 'eq.' + actor.workspaceId,
        collection_name: 'eq.' + name,
        select: 'record_id,payload,record_version,fiscal_year,sequence_no,created_at,updated_at,deleted_at',
        order: 'updated_at.asc,record_id.asc',
        limit: String(limit),
      });
      if (updated) q.set('or', '(updated_at.gt.' + updated + ',and(updated_at.eq.' + updated + ',record_id.gt.' + after + '))');
      const r = await fetch(rest + 'holoo_apex_records?' + q, {
        headers: sbHeaders(cfg),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return reply({ error: 'خواندن رکوردها ناموفق بود.' }, 502);
      const records = await r.json();
      const last = records.length === limit ? records[records.length - 1] : null;
      return reply(
        {
          ok: true,
          records,
          limit,
          nextCursor: last ? { updatedAfter: last.updated_at, afterRecordId: last.record_id } : null,
          hasMore: Boolean(last),
        },
        200
      );
    } catch {
      return reply({ error: 'ارتباط با پایگاه داده برقرار نشد.' }, 502);
    }
  }

  return reply({ error: 'مسیر حسابداری در Worker پشتیبانی نمی‌شود.' }, 501);
}

async function runDailyCloudSnapshots(env) {
  const cfg = sbBase(env);
  if (!cfg) throw new Error('SUPABASE_CONFIG_MISSING');

  const devicesUrl = new URL(cfg.base + '/rest/v1/holoo_apex_trusted_devices');
  devicesUrl.searchParams.set('select', 'workspace_id,device_id,device_label,role');
  devicesUrl.searchParams.set('status', 'eq.active');
  devicesUrl.searchParams.set('role', 'in.(admin,accountant)');

  const devicesResp = await fetch(devicesUrl.toString(), {
    headers: sbHeaders(cfg),
    signal: AbortSignal.timeout(15000),
  });
  if (!devicesResp.ok) throw new Error('TRUSTED_DEVICE_LOOKUP_FAILED');
  const devices = await devicesResp.json();

  // Prefer the admin device; an active accountant is a safe fallback if the admin was revoked.
  const backupDeviceByWorkspace = new Map();
  for (const device of Array.isArray(devices) ? devices : []) {
    if (
      !validWid(device?.workspace_id) ||
      typeof device?.device_id !== 'string' ||
      !/^[A-Za-z0-9_-]{6,64}$/.test(device.device_id) ||
      !['admin', 'accountant'].includes(device?.role) ||
      !['مهران', 'احسان'].includes(device?.device_label)
    ) continue;
    const current = backupDeviceByWorkspace.get(device.workspace_id);
    if (!current || (device.role === 'admin' && current.role !== 'admin')) {
      backupDeviceByWorkspace.set(device.workspace_id, device);
    }
  }

  const results = [];
  const now = Date.now();
  for (const device of backupDeviceByWorkspace.values()) {
    const snapshotsUrl = new URL(cfg.base + '/rest/v1/holoo_apex_workspace_snapshots');
    snapshotsUrl.searchParams.set('select', 'created_at');
    snapshotsUrl.searchParams.set('workspace_id', 'eq.' + device.workspace_id);
    snapshotsUrl.searchParams.set('order', 'created_at.desc');
    snapshotsUrl.searchParams.set('limit', '1');

    const latestResp = await fetch(snapshotsUrl.toString(), {
      headers: sbHeaders(cfg),
      signal: AbortSignal.timeout(15000),
    });
    if (!latestResp.ok) throw new Error('LATEST_SNAPSHOT_LOOKUP_FAILED');
    const latestRows = await latestResp.json();
    const latestAt = Array.isArray(latestRows) && latestRows[0]
      ? Date.parse(latestRows[0].created_at)
      : Number.NaN;

    if (Number.isFinite(latestAt) && now - latestAt < 24 * 60 * 60 * 1000) {
      results.push({ workspaceId: device.workspace_id, skipped: true, reason: 'RECENT_SNAPSHOT_EXISTS' });
      continue;
    }

    const createResp = await fetch(cfg.base + '/rest/v1/rpc/holoo_create_workspace_snapshot_from_db', {
      method: 'POST',
      headers: sbHeaders(cfg),
      body: JSON.stringify({
        p_workspace_id: device.workspace_id,
        p_device_id: device.device_id,
        p_device_label: device.device_label,
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (!createResp.ok) {
      const error = await createResp.json().catch(() => ({}));
      results.push({
        workspaceId: device.workspace_id,
        ok: false,
        code: String(error?.code || 'SNAPSHOT_CREATE_FAILED'),
      });
      continue;
    }

    const created = await createResp.json();
    results.push({
      workspaceId: device.workspace_id,
      ok: created?.ok === true && Boolean(created?.id) && created?.hashVerified === true,
      id: created?.id,
      recordCount: Number(created?.recordCount) || 0,
      snapshotSizeBytes: Number(created?.snapshotSizeBytes) || 0,
      createdAt: created?.createdAt,
    });
  }

  return {
    ok: results.every((item) => item.skipped || item.ok === true),
    processedWorkspaces: results.length,
    createdCount: results.filter((item) => item.ok === true).length,
    skippedCount: results.filter((item) => item.skipped).length,
    results,
  };
}

export default {
  async scheduled(controller, env, ctx) {
    const jobs = [
      runDailyCloudSnapshots(env)
        .then((result) => console.info('Daily cloud snapshot job completed', JSON.stringify({
          cron: controller?.cron || null,
          processedWorkspaces: result.processedWorkspaces,
          createdCount: result.createdCount,
          skippedCount: result.skippedCount,
          ok: result.ok,
        }))),
      pruneExpiredAuthRateLimits(env)
        .then((result) => console.info('Auth rate-limit retention cleanup completed', JSON.stringify(result))),
    ];
    ctx.waitUntil(Promise.allSettled(jobs).then((results) => {
      for (const result of results) {
        if (result.status === 'rejected') {
          console.error('Scheduled maintenance job failed', String(result.reason?.message || result.reason));
        }
      }
    }));
  },
  async fetch(req, env, ctx) {
    const u = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const allowedSet = allowedOriginsFor(env);
    const allow = allowedSet.has(origin) ? origin : '';
    const reply = (d, s = 200) => out(d, s, allow, allowedSet);

    const isPublicRead = (u.pathname === '/api/health' || u.pathname === '/api/live-fx') && (req.method === 'GET' || req.method === 'OPTIONS');
    if (isPublicRead && req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET,OPTIONS',
          'access-control-allow-headers': 'Content-Type',
        },
      });
    }
    if (u.pathname === '/api/health' && req.method === 'GET') {
      return publicOut({ status: 'ok', service: 'holoo-apex-cloudflare-worker', timestamp: new Date().toISOString() }, 200);
    }
    if (u.pathname === '/api/live-fx' && req.method === 'GET') {
      const source = u.searchParams.get('source') === 'netarz' ? 'netarz' : 'tgju';
      const cache = caches.default;
      const key = new Request(new URL('/_cache/live-fx/' + source, req.url));
      if (u.searchParams.get('refresh') !== '1') {
        const hit = await cache.match(key);
        if (hit) return publicOut({ ...(await hit.json()), cached: true }, 200);
      }
      try {
        const data = await rates(source, env);
        ctx.waitUntil(
          cache.put(
            key,
            new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' } })
          )
        );
        return publicOut({ ...data, cached: false }, 200);
      } catch (error) {
        const code = String(error?.code || error?.message || 'FX_RATE_FETCH_FAILED');
        if (source === 'netarz' && code === 'NETARZ_API_KEY_NOT_CONFIGURED') {
          return publicOut({ error: 'برای استفاده از منبع نِت‌اَرز، کلید API باید به‌صورت امن در Worker تنظیم شود.', code, items: [] }, 503);
        }
        const hit = await cache.match(key);
        if (hit) return publicOut({ ...(await hit.json()), cached: true, stale: true }, 200);
        return publicOut({ error: 'امکان دریافت نرخ از منبع انتخاب‌شده وجود ندارد.', code, items: [] }, 502);
      }
    }

    if (origin && !allow) return out({ error: 'Origin not allowed', code: 'CORS_ORIGIN_DENIED' }, 403, '', allowedSet);
    if (req.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders(origin, allowedSet),
          'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
          'access-control-allow-headers': 'Content-Type, Authorization, X-Requested-With',
        },
      });
    }

    if (u.pathname === '/api/supabase/status' && req.method === 'GET') {
      const cfg = sbBase(env);
      if (!cfg) {
        return reply({ configured: false, connected: false, tableReady: false, projectRef: null, tableName: 'holoo_apex_workspaces', latencyMs: null, errorCode: 'NOT_CONFIGURED' }, 200);
      }
      const projectRef = new URL(cfg.base).hostname.split('.')[0];
      const t = Date.now();
      try {
        const r = await fetch(cfg.base + '/rest/v1/' + encodeURIComponent(cfg.table) + '?select=owner_id&limit=1', {
          headers: sbHeaders(cfg),
          signal: AbortSignal.timeout(7000),
        });
        const latencyMs = Math.max(1, Date.now() - t);
        if (r.ok) {
          const invalidAnon = isReadOnlyKey(cfg.key);
          return reply({ configured: true, connected: true, tableReady: !invalidAnon, keyRole: invalidAnon ? 'anon_jwt_or_publishable' : cfg.key.startsWith('sb_secret_') ? 'sb_secret' : 'service_role_or_legacy', projectRef, tableName: cfg.table, latencyMs, errorCode: invalidAnon ? 'INVALID_ANON_KEY' : null }, 200);
        }
        if (r.status === 404 || r.status === 400) {
          return reply({ configured: true, connected: true, tableReady: false, projectRef, tableName: cfg.table, latencyMs, errorCode: 'TABLE_MISSING' }, 200);
        }
        return reply({ configured: true, connected: false, tableReady: false, projectRef, tableName: cfg.table, latencyMs, errorCode: r.status === 401 || r.status === 403 ? 'AUTH_FAILED' : 'HTTP_' + r.status }, 200);
      } catch {
        return reply({ configured: true, connected: false, tableReady: false, projectRef, tableName: cfg.table, latencyMs: null, errorCode: 'NETWORK_UNREACHABLE' }, 200);
      }
    }

    if (u.pathname === '/api/supabase/test' && req.method === 'POST') {
      if (req.headers.get('x-requested-with') !== 'HolooApex') {
        return reply({ ok: false, error: 'درخواست تست اتصال نامعتبر است (محافظ CSRF).', code: 'CSRF_DENIED' }, 403);
      }
      const started = Date.now();
      const base = String(env.SUPABASE_URL || '').replace(/\/$/, '');
      const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '');
      const checks = [];
      if (!base || !key) {
        return reply({
          ok: false,
          testedAt: new Date().toISOString(),
          totalLatencyMs: 1,
          projectRef: null,
          serverRevision: 0,
          backupCount: 0,
          authSource: 'disconnected',
          checks: [{ id: 'supabase_env', title: 'تنظیمات اتصال Supabase', ok: false, latencyMs: 1, detail: 'متغیرهای Worker تنظیم نشده‌اند.' }],
          error: 'تنظیمات Supabase در Worker کامل نیست.',
        }, 503);
      }
      let projectRef = null;
      try {
        projectRef = new URL(base).hostname.split('.')[0];
      } catch {}
      try {
      const requiredTables = [
        'holoo_apex_records',
        'holoo_apex_operation_ledger',
        'holoo_apex_change_events',
        'holoo_apex_change_counters',
        'holoo_apex_voucher_counters',
        'holoo_apex_device_sessions',
        'holoo_apex_trusted_devices',
        'holoo_apex_workspace_extensions',
      ];
      const tableResults = await Promise.all(requiredTables.map(async (table) => {
        const tableStarted = Date.now();
        try {
          // A zero-row GET validates the PostgREST table and key permissions without reading accounting data.
          const response = await fetch(base + '/rest/v1/' + table + '?select=*&limit=0', {
            headers: { apikey: key, Authorization: 'Bearer ' + key },
            signal: AbortSignal.timeout(7000),
          });
          return { table, response, latencyMs: Math.max(1, Date.now() - tableStarted) };
        } catch {
          return { table, response: null, latencyMs: Math.max(1, Date.now() - tableStarted) };
        }
      }));
      const networkReachable = tableResults.some((item) =>
        item.response && item.response.status !== 401 && item.response.status !== 403
      );
      checks.push({ id: 'worker_env', title: 'تنظیمات امن Cloudflare Worker', ok: true, latencyMs: 1, detail: 'هر دو متغیر اتصال در محیط Worker در دسترس هستند.' });
      checks.push({
        id: 'supabase_network',
        title: 'ارتباط با Supabase REST API',
        ok: networkReachable,
        latencyMs: Math.max(1, Date.now() - started),
        detail: networkReachable
          ? 'پاسخ HTTP از Supabase دریافت شد.'
          : 'ارتباط شبکه یا احراز هویت Supabase ناموفق بود.',
      });
      for (const item of tableResults) {
        const tableReady = Boolean(item.response && item.response.ok);
        checks.push({
          id: item.table === 'holoo_apex_records' ? 'supabase_table' : 'supabase_table_' + item.table,
          title: 'جدول ' + item.table,
          ok: tableReady,
          latencyMs: item.latencyMs,
          detail: tableReady
            ? 'ساختار جدول و دسترسی خواندن Worker تأیید شد (بدون دریافت ردیف).'
            : item.response
              ? 'جدول یا مجوز دسترسی ناموفق بود؛ HTTP ' + item.response.status + '.'
              : 'درخواست خواندنی جدول به دلیل خطای شبکه ناموفق بود.',
        });
      }
      const tablesReady = tableResults.every((item) => item.response && item.response.ok);
      return reply({
        ok: checks.every((x) => x.ok),
        testedAt: new Date().toISOString(),
        totalLatencyMs: Math.max(1, Date.now() - started),
        projectRef,
        serverRevision: 0,
        backupCount: 0,
        authSource: 'disconnected',
        keyRole: 'service_role_or_secret',
        networkReachable,
        rlsWriteReady: null,
        checks,
        remediations: tablesReady
          ? []
          : tableResults.filter((item) => !item.response || !item.response.ok).map((item) => ({
              id: 'table_or_permissions_' + item.table,
              severity: 'critical',
              title: 'جدول یا مجوز Supabase آماده نیست: ' + item.table,
              summary: 'جدول موردنیاز مسیر همگام‌سازی رکوردی باید وجود داشته باشد و کلید Worker اجازه خواندن آن را داشته باشد.',
              steps: ['وجود جدول ' + item.table + ' را در Supabase بررسی کنید.', 'مجوز خواندن کلید Worker برای جدول را بررسی کنید.'],
            })),
      }, 200);
      } catch {
        checks.push({ id: 'supabase_network', title: 'ارتباط با Supabase REST API', ok: false, latencyMs: Math.max(1, Date.now() - started), detail: 'ارتباط شبکه برقرار نشد.' });
        return reply({
          ok: false,
          testedAt: new Date().toISOString(),
          totalLatencyMs: Math.max(1, Date.now() - started),
          projectRef,
          serverRevision: 0,
          backupCount: 0,
          authSource: 'disconnected',
          networkReachable: false,
          rlsWriteReady: null,
          checks,
          error: 'ارتباط با Supabase برقرار نشد.',
        }, 502);
      }
    }

    const authResponse = await authRoutes(req, u, env, allow, allowedSet, reply);
    if (authResponse) return authResponse;

    if (u.pathname === '/api/supabase/pull' && req.method === 'GET') {
      const actor = await actorFor(req, env);
      if (!actor || !validWid(actor.workspaceId)) {
        return reply({ error: 'برای خواندن از Supabase ابتدا اتصال مستقل را فعال کنید.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (actor.role === 'store_clerk') {
        return reply({ error: 'دریافت اسنپ‌شات کامل یا پشتیبان ابری برای دستگاه فروشگاه مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
      }
      const requested = u.searchParams.get('backupId') || '';
      const prefix = actor.uid + '__bak__';
      let target = actor.uid;
      if (requested) {
        if (requested.length > 180 || !requested.startsWith(prefix) || !/^[a-zA-Z0-9_-]{8,200}$/.test(requested)) {
          return reply({ error: 'دسترسی به این نسخه پشتیبان مجاز نیست.' }, 403);
        }
        target = requested;
      }
      const cfg = sbBase(env);
      if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
      try {
        const url =
          cfg.base +
          '/rest/v1/' +
          cfg.table +
          '?owner_id=eq.' +
          encodeURIComponent(target) +
          '&select=revision,conflict_policy,last_device_id,last_device_label,updated_at,snapshot_json&limit=1';
        const r = await fetch(url, { headers: sbHeaders(cfg), signal: AbortSignal.timeout(8000) });
        if (!r.ok) return reply({ error: 'خطا در بازیابی اطلاعات از Supabase.', code: 'PULL_READ_FAILED' }, r.status);
        const rows = await r.json();
        const row = rows?.[0];
        if (!row || !row.snapshot_json) return reply({ found: false, revision: 0 }, 200);
        return reply({
          found: true,
          backupId: requested || undefined,
          revision: Number(row.revision) || 1,
          conflictPolicy: row.conflict_policy || 'last_write_wins',
          lastDeviceId: row.last_device_id || '',
          lastDeviceLabel: row.last_device_label || '',
          updatedAt: row.updated_at || new Date().toISOString(),
          snapshotJson: typeof row.snapshot_json === 'string' ? row.snapshot_json : JSON.stringify(row.snapshot_json),
        }, 200);
      } catch {
        return reply({ error: 'ارتباط با سرور Supabase برقرار نشد.', code: 'PULL_NETWORK_ERROR' }, 502);
      }
    }

    if (u.pathname === '/api/supabase/sync' && req.method === 'POST') {
      if (req.headers.get('x-requested-with') !== 'HolooApex') {
        return reply({ error: 'درخواست همگام‌سازی نامعتبر است (محافظ CSRF).', code: 'CSRF_DENIED' }, 403);
      }
      const actor = await actorFor(req, env);
      if (!actor || !validWid(actor.workspaceId)) {
        return reply({ error: 'احراز هویت مستقل Supabase برای همگام‌سازی الزامی است.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (actor.role === 'store_clerk') {
        return reply({ error: 'بازنویسی کامل اسنپ‌شات ابری برای دستگاه فروشگاه مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
      }
      const cfg = sbBase(env);
      if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
      if (isReadOnlyKey(cfg.key)) {
        return reply({ error: 'کلید Worker مجوز نوشتن امن ندارد.', code: 'INVALID_ANON_KEY' }, 403);
      }
      let raw;
      try {
        raw = await req.text();
      } catch {
        return reply({ error: 'بدنه درخواست قابل خواندن نیست.' }, 400);
      }
      if (raw.length > 6_200_000) return reply({ error: 'حجم داده بیش از حد مجاز است.' }, 413);
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return reply({ error: 'بدنه JSON نامعتبر است.' }, 400);
      }
      const op = typeof body.operationId === 'string' ? body.operationId.trim() : '';
      const operationId = /^[a-zA-Z0-9_-]{8,120}$/.test(op) ? op : '';
      const conflictPolicy = body.conflictPolicy === 'first_write_wins' ? 'first_write_wins' : 'last_write_wins';
      const deviceId = String(body.deviceId || 'unknown').slice(0, 64);
      const deviceLabel = String(body.deviceLabel || 'دستگاه کاری').slice(0, 80);
      const clientRevision = Math.max(0, Math.floor(Number(body.clientRevision) || 0));
      const clientUpdatedAt =
        typeof body.clientUpdatedAt === 'string' && !Number.isNaN(Date.parse(body.clientUpdatedAt))
          ? body.clientUpdatedAt
          : new Date().toISOString();
      if (typeof body.snapshotJson !== 'string' || !body.snapshotJson.length) {
        return reply({ error: 'محتوای اسنپ‌شات برای همگام‌سازی خالی است.' }, 400);
      }
      if (body.snapshotJson.length > 6_000_000) return reply({ error: 'حجم اسنپ‌شات بیش از حد مجاز است.' }, 413);
      let snapshot;
      try {
        snapshot = JSON.parse(body.snapshotJson, (k, v) => (['__proto__', 'constructor', 'prototype'].includes(k) ? undefined : v));
        if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw Error();
      } catch {
        return reply({ error: 'فرمت JSON اسنپ‌شات نامعتبر است.' }, 400);
      }
      if (Array.isArray(snapshot.vouchers)) {
        for (const v of snapshot.vouchers) {
          const balErr = validateVoucherLinesCheck(v);
          if (balErr) return reply(balErr, 422);
        }
      }
      if (Array.isArray(snapshot.invoices)) {
        for (const inv of snapshot.invoices) {
          if (!inv || typeof inv !== 'object') continue;
          const invErr = validateAccountingRecordPayload('invoices', inv);
          if (invErr) return reply(invErr, 422);
        }
      }
      if (Array.isArray(snapshot.products)) {
        for (const prod of snapshot.products) {
          if (!prod || typeof prod !== 'object') continue;
          const prodErr = validateAccountingRecordPayload('products', prod);
          if (prodErr) return reply(prodErr, 422);
        }
      }
      const base = cfg.base + '/rest/v1/' + cfg.table;
      const owner = actor.uid;
      const query = base + '?owner_id=eq.' + encodeURIComponent(owner) + '&select=owner_id,revision,last_device_id,last_device_label,updated_at,snapshot_json&limit=1';
      const readCurrent = async () => {
        const r = await fetch(query, { headers: sbHeaders(cfg), signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw Error('READ_' + r.status);
        const rows = await r.json();
        return rows?.[0] || null;
      };
      const audit = async (outcome, rev, details) => {
        try {
          await fetch(cfg.base + '/rest/v1/' + cfg.auditTable, {
            method: 'POST',
            headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
            body: JSON.stringify({
              owner_id: owner,
              device_id: deviceId,
              device_label: deviceLabel,
              action: 'workspace_sync',
              conflict_policy: conflictPolicy,
              client_revision: clientRevision,
              server_revision: rev,
              outcome,
              details: String(details).slice(0, 300),
            }),
            signal: AbortSignal.timeout(4000),
          });
        } catch {}
      };
      const backupMeta = async () => {
        try {
          const prefix = owner + '__bak__';
          const url =
            base +
            '?owner_id=like.' +
            encodeURIComponent(prefix + '*') +
            '&select=owner_id,revision,company_name,fiscal_year,last_device_label,voucher_count,invoice_count,product_count,updated_at,created_at&order=created_at.desc&limit=30';
          const r = await fetch(url, { headers: sbHeaders(cfg), signal: AbortSignal.timeout(7000) });
          if (!r.ok) return { backups: [], prunedBackupsCount: 0 };
          const rows = (await r.json())
            .filter((x) => typeof x.owner_id === 'string' && x.owner_id.startsWith(prefix))
            .sort((a, b) => String(b.created_at || b.updated_at || '').localeCompare(String(a.created_at || a.updated_at || '')));
          let prunedBackupsCount = 0;
          for (const old of rows.slice(3)) {
            const d = await fetch(base + '?owner_id=eq.' + encodeURIComponent(old.owner_id), {
              method: 'DELETE',
              headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
              signal: AbortSignal.timeout(5000),
            });
            if (d.ok) prunedBackupsCount++;
          }
          return {
            backups: rows.slice(0, 3).map((x) => ({
              id: x.owner_id,
              provider: 'supabase',
              revision: Number(x.revision) || 1,
              savedAt: x.created_at || x.updated_at || new Date().toISOString(),
              deviceLabel: x.last_device_label || 'دستگاه کاری',
              companyName: x.company_name || '',
              fiscalYear: x.fiscal_year || '1405',
              voucherCount: Number(x.voucher_count) || 0,
              invoiceCount: Number(x.invoice_count) || 0,
              productCount: Number(x.product_count) || 0,
            })),
            prunedBackupsCount,
          };
        } catch {
          return { backups: [], prunedBackupsCount: 0 };
        }
      };
      try {
        const existing = await readCurrent();
        const serverRev = Number(existing?.revision) || 0;
        const oldSnapshot = existing?.snapshot_json;
        const lastOp = oldSnapshot && typeof oldSnapshot === 'object' ? oldSnapshot._syncMeta?.lastOperationId : null;
        if (operationId && lastOp === operationId) {
          const b = await backupMeta();
          return reply({
            status: 'idempotent_replay',
            idempotentReplay: true,
            operationId,
            serverRevision: serverRev,
            conflictPolicy,
            syncedAt: existing.updated_at || new Date().toISOString(),
            retainedBackups: b.backups,
            prunedBackupsCount: 0,
          }, 200);
        }
        const hasConflict = Boolean(existing) && serverRev > clientRevision && existing.last_device_id !== deviceId;
        if (hasConflict && conflictPolicy === 'first_write_wins') {
          await audit('conflict_kept_remote', serverRev, 'First-Write-Wins preserved remote revision ' + serverRev);
          const b = await backupMeta();
          return reply({
            status: 'conflict_kept_remote',
            serverRevision: serverRev,
            conflictPolicy,
            remoteDeviceLabel: existing.last_device_label || 'دستگاه دیگر',
            syncedAt: existing.updated_at || new Date().toISOString(),
            retainedBackups: b.backups,
            prunedBackupsCount: b.prunedBackupsCount,
            remoteSnapshotJson: typeof oldSnapshot === 'string' ? oldSnapshot : JSON.stringify(oldSnapshot),
          }, 200);
        }
        const nextRevision = Math.max(serverRev, clientRevision) + 1;
        const now = new Date().toISOString();
        const snapshotWithMeta = operationId
          ? { ...snapshot, _syncMeta: { lastOperationId: operationId, revision: nextRevision, deviceId, syncedAt: now } }
          : snapshot;
        const payload = {
          owner_id: owner,
          owner_email: String(actor.email || '').slice(0, 200),
          company_name: String(body.companyName || '').slice(0, 160),
          fiscal_year: String(body.fiscalYear || '1405').slice(0, 16),
          revision: nextRevision,
          conflict_policy: conflictPolicy,
          last_device_id: deviceId,
          last_device_label: deviceLabel,
          voucher_count: Math.max(0, Math.floor(Number(body.voucherCount) || 0)),
          invoice_count: Math.max(0, Math.floor(Number(body.invoiceCount) || 0)),
          product_count: Math.max(0, Math.floor(Number(body.productCount) || 0)),
          snapshot_json: snapshotWithMeta,
          client_updated_at: clientUpdatedAt,
          updated_at: now,
        };
        if (existing && conflictPolicy === 'first_write_wins') {
          const cas = await fetch(base + '?owner_id=eq.' + encodeURIComponent(owner) + '&revision=eq.' + serverRev, {
            method: 'PATCH',
            headers: sbHeaders(cfg, { Prefer: 'return=representation' }),
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10000),
          });
          if (!cas.ok) return reply({ error: 'خطا در ثبت همزمان نسخه روی Supabase.', code: 'CAS_WRITE_FAILED' }, cas.status);
          const rows = await cas.json();
          if (!Array.isArray(rows) || !rows.length) {
            const winner = (await readCurrent()) || existing;
            const rev = Number(winner.revision) || serverRev;
            await audit('conflict_kept_remote', rev, 'Atomic CAS preserved concurrent revision ' + rev);
            const b = await backupMeta();
            return reply({
              status: 'conflict_kept_remote',
              serverRevision: rev,
              conflictPolicy,
              remoteDeviceLabel: winner.last_device_label || 'دستگاه دیگر',
              syncedAt: winner.updated_at || now,
              retainedBackups: b.backups,
              prunedBackupsCount: b.prunedBackupsCount,
              remoteSnapshotJson: typeof winner.snapshot_json === 'string' ? winner.snapshot_json : JSON.stringify(winner.snapshot_json),
            }, 200);
          }
        } else {
          const up = await fetch(base + '?on_conflict=owner_id', {
            method: 'POST',
            headers: sbHeaders(cfg, { Prefer: 'resolution=merge-duplicates,return=minimal' }),
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10000),
          });
          if (!up.ok) return reply({ error: 'خطا در ذخیره نسخه روی Supabase.', code: 'UPSERT_FAILED' }, up.status);
        }
        const backupKey = owner + '__bak__' + Date.now() + '_' + nextRevision;
        try {
          await fetch(base, {
            method: 'POST',
            headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
            body: JSON.stringify({ ...payload, owner_id: backupKey, created_at: now }),
            signal: AbortSignal.timeout(8000),
          });
        } catch {}
        const b = await backupMeta();
        const outcome = hasConflict ? 'conflict_overwrote_remote' : 'synced';
        await audit(outcome, nextRevision, 'Synced revision ' + nextRevision + ' from ' + deviceLabel);
        return reply({
          status: outcome,
          operationId: operationId || undefined,
          serverRevision: nextRevision,
          conflictPolicy,
          syncedAt: now,
          retainedBackups: b.backups,
          prunedBackupsCount: b.prunedBackupsCount,
        }, 200);
      } catch {
        return reply({ error: 'ارتباط با سرور Supabase برقرار نشد.', code: 'SUPABASE_SYNC_FAILED' }, 502);
      }
    }

    if (u.pathname === '/api/supabase/backups' && req.method === 'GET') {
      const actor = await actorFor(req, env);
      if (!actor || !validWid(actor.workspaceId)) {
        return reply({ error: 'برای مشاهده نسخه‌های پشتیبان ابتدا وارد شوید.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (actor.role === 'store_clerk') {
        return reply({ error: 'مشاهده نسخه‌های پشتیبان ابری برای دستگاه فروشگاه مجاز نیست.', code: 'INSUFFICIENT_DEVICE_ROLE' }, 403);
      }
      const cfg = sbBase(env);
      if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
      const prefix = actor.uid + '__bak__';
      try {
        const url =
          cfg.base +
          '/rest/v1/' +
          cfg.table +
          '?owner_id=like.' +
          encodeURIComponent(prefix + '*') +
          '&select=owner_id,revision,company_name,fiscal_year,last_device_label,voucher_count,invoice_count,product_count,created_at,updated_at&order=created_at.desc&limit=100';
        const r = await fetch(url, { headers: sbHeaders(cfg), signal: AbortSignal.timeout(8000) });
        if (!r.ok) return reply({ error: 'دریافت فهرست نسخه‌های پشتیبان ناموفق بود.', code: 'BACKUP_LIST_FAILED' }, r.status);
        const rows = (await r.json()).filter((x) => typeof x.owner_id === 'string' && x.owner_id.startsWith(prefix));
        const backups = rows.map((x) => ({
          id: x.owner_id,
          provider: 'supabase',
          revision: Number(x.revision) || 1,
          savedAt: x.created_at || x.updated_at || null,
          deviceLabel: x.last_device_label || 'دستگاه کاری',
          companyName: x.company_name || '',
          fiscalYear: x.fiscal_year || '1405',
          voucherCount: Number(x.voucher_count) || 0,
          invoiceCount: Number(x.invoice_count) || 0,
          productCount: Number(x.product_count) || 0,
        }));
        return reply({ backups, backupCount: backups.length }, 200);
      } catch {
        return reply({ error: 'ارتباط با Supabase برای دریافت فهرست پشتیبان برقرار نشد.', code: 'BACKUP_LIST_NETWORK_ERROR' }, 502);
      }
    }

    const rawDeleteBackupParam = u.pathname.startsWith('/api/supabase/backups/')
      ? u.pathname.slice('/api/supabase/backups/'.length)
      : '';
    let deleteBackupParam = '';
    let malformedDeleteBackupParam = false;
    if (rawDeleteBackupParam) {
      try {
        deleteBackupParam = decodeURIComponent(rawDeleteBackupParam);
      } catch {
        malformedDeleteBackupParam = true;
      }
    }
    if ((u.pathname === '/api/supabase/backups' || rawDeleteBackupParam) && req.method === 'DELETE') {
      if (malformedDeleteBackupParam) {
        return reply({ error: 'شناسه نسخه پشتیبان نامعتبر است.', code: 'BACKUP_ID_INVALID' }, 400);
      }
      if (req.headers.get('x-requested-with') !== 'HolooApex') {
        return reply({ error: 'درخواست حذف پشتیبان نامعتبر است (محافظ CSRF).', code: 'CSRF_DENIED' }, 403);
      }
      const actor = await actorFor(req, env);
      if (!actor || !validWid(actor.workspaceId)) {
        return reply({ error: 'برای حذف نسخه پشتیبان ابتدا وارد شوید.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (actor.role !== 'admin') {
        return reply({ error: 'حذف نسخه پشتیبان ابری فقط توسط دستگاه مدیر اصلی (مهران) مجاز است.', code: 'ADMIN_ROLE_REQUIRED' }, 403);
      }
      const backupId = String(deleteBackupParam || u.searchParams.get('backupId') || '');
      const prefix = actor.uid + '__bak__';
      if (backupId.length > 180 || !backupId.startsWith(prefix) || !/^[a-zA-Z0-9_-]{8,80}$/.test(backupId.slice(prefix.length))) {
        return reply({ error: 'شناسه نسخه پشتیبان نامعتبر است یا به این فضای کاری تعلق ندارد.', code: 'BACKUP_FORBIDDEN' }, 403);
      }
      const cfg = sbBase(env);
      if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
      try {
        const url = cfg.base + '/rest/v1/' + cfg.table + '?owner_id=eq.' + encodeURIComponent(backupId);
        const r = await fetch(url, {
          method: 'DELETE',
          headers: sbHeaders(cfg, { Prefer: 'return=representation' }),
          signal: AbortSignal.timeout(8000),
        });
        if (!r.ok) return reply({ error: 'حذف نسخه پشتیبان از Supabase ناموفق بود.', code: 'BACKUP_DELETE_FAILED' }, r.status);
        const deleted = await r.json().catch(() => []);
        if (!Array.isArray(deleted) || deleted.length === 0) {
          return reply({ deleted: false, error: 'نسخه پشتیبان پیدا نشد.', code: 'BACKUP_NOT_FOUND' }, 404);
        }
        return reply({ deleted: true, backupId }, 200);
      } catch {
        return reply({ error: 'ارتباط با Supabase برای حذف نسخه پشتیبان برقرار نشد.', code: 'BACKUP_DELETE_NETWORK_ERROR' }, 502);
      }
    }

    if (u.pathname === '/api/supabase/reset' && req.method === 'POST') {
      if (req.headers.get('x-requested-with') !== 'HolooApex') {
        return reply({ error: 'درخواست پاکسازی نامعتبر است (محافظ CSRF).', code: 'CSRF_DENIED' }, 403);
      }
      const actor = await actorFor(req, env);
      if (!actor || !validWid(actor.workspaceId)) {
        return reply({ error: 'برای پاکسازی فضای ابری Supabase ابتدا باید متصل باشید.', code: 'AUTH_REQUIRED' }, 401);
      }
      if (actor.role !== 'admin') {
        return reply({ error: 'پاکسازی فضای ابری فقط توسط دستگاه مدیر اصلی (مهران) مجاز است.', code: 'ADMIN_ROLE_REQUIRED' }, 403);
      }
      const cfg = sbBase(env);
      if (!cfg) return reply({ error: 'Supabase در تنظیمات Worker پیکربندی نشده است.', code: 'NOT_CONFIGURED' }, 503);
      if (isReadOnlyKey(cfg.key)) {
        return reply({ error: 'کلید Worker مجوز حذف داده ندارد.', code: 'INVALID_ANON_KEY' }, 403);
      }
      let body = {};
      try {
        body = (await readJson(req)) || {};
      } catch {}
      const clearWorkspace = body?.clearWorkspace !== false;
      const clearBackups = body?.clearBackups !== false;
      const clearAuditLogs = body?.clearAuditLogs !== false;
      let deletedBackups = 0;
      let deletedWorkspace = false;
      try {
        if (clearBackups) {
          const prefix = actor.uid + '__bak__';
          const listUrl = cfg.base + '/rest/v1/' + cfg.table + '?owner_id=like.' + encodeURIComponent(prefix + '*') + '&select=owner_id&limit=100';
          const listResp = await fetch(listUrl, { headers: sbHeaders(cfg), signal: AbortSignal.timeout(7000) });
          if (listResp.ok) {
            const rows = await listResp.json().catch(() => []);
            for (const row of rows) {
              if (typeof row?.owner_id === 'string' && row.owner_id.startsWith(prefix)) {
                const delResp = await fetch(cfg.base + '/rest/v1/' + cfg.table + '?owner_id=eq.' + encodeURIComponent(row.owner_id), {
                  method: 'DELETE',
                  headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
                  signal: AbortSignal.timeout(5000),
                });
                if (delResp.ok) deletedBackups += 1;
              }
            }
          }
        }
        if (clearWorkspace) {
          const delWsResp = await fetch(cfg.base + '/rest/v1/' + cfg.table + '?owner_id=eq.' + encodeURIComponent(actor.uid), {
            method: 'DELETE',
            headers: sbHeaders(cfg, { Prefer: 'return=minimal' }),
            signal: AbortSignal.timeout(7000),
          });
          deletedWorkspace = delWsResp.ok;
        }
        if (clearAuditLogs) {
          await writeSecurityAudit(
            cfg,
            actor.uid,
            actor.deviceId,
            actor.deviceLabel,
            'workspace_reset',
            'audit_preserved',
            `Workspace reset requested (deletedWorkspace=${String(deletedWorkspace)}, deletedBackups=${deletedBackups}); audit log preserved per immutability policy.`
          );
        }
        return reply({
          ok: true,
          workspaceId: actor.workspaceId,
          deletedWorkspace,
          deletedBackups,
          deletedAuditLogs: false,
          auditTrailPreserved: true,
          resetAt: new Date().toISOString(),
        }, 200);
      } catch {
        return reply({ error: 'خطا در پاکسازی داده‌های Supabase.', code: 'SUPABASE_RESET_FAILED' }, 502);
      }
    }

    const snapshotResponse = await snapshotRoutes(req, u, env, reply);
    if (snapshotResponse) return snapshotResponse;
    const presenceResponse = await devicePresenceRoutes(req, u, env, reply);
    if (presenceResponse) return presenceResponse;
    const accountingResponse = await accountingRoutes(req, u, env, reply);
    if (accountingResponse) return accountingResponse;
    if (u.pathname.startsWith('/api/ai/') || u.pathname.startsWith('/api/supabase/')) {
      return reply({ error: 'این API هنوز به Worker منتقل نشده است.', code: 'API_NOT_MIGRATED' }, 501);
    }
    return reply({ error: 'Not found' }, 404);
  },
};
