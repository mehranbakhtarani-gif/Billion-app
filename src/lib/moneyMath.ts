/**
 * Exact Monetary & Quantity Arithmetic Engine (Strict Safe-Integer IRR Policy)
 *
 * BOUNDARY POLICY (DOCUMENTED & ENFORCED END-TO-END):
 * All persisted accounting amounts in Holo Apex Offline AI are stored, serialized in JSON/IDB,
 * synced across P2P/REST/PostgreSQL, and returned as integer Iranian Rials (IRR) represented as
 * JavaScript `number` values inside the exact IEEE-754 safe integer domain:
 *
 *   [-Number.MAX_SAFE_INTEGER, +Number.MAX_SAFE_INTEGER]
 *   = [-9,007,199,254,740,991, +9,007,199,254,740,991] IRR (~900 trillion Tomans)
 *
 * Because the storage and wire serialization model cannot represent monetary values outside
 * IEEE-754 safe integers without precision loss, EVERY monetary function in this module
 * (`toExactIrr`, `toExactIrrBigInt`, `sumIrrBigInt`, `addIrr`, `subIrr`, `sumIrr`,
 * `mulQtyByIrr`, `mulDivRoundIrr`, `percentOfIrr`, `allocateProportionalIrr`,
 * `assertStrictIntegerIrr`) enforces the exact boundary invariant:
 *
 *   1. No silent rounding or clamping of fractional Rial inputs or non-numeric strings.
 *   2. Numeric strings are normalized and parsed via `BigInt(...)` BEFORE range validation
 *      (never passed through floating-point `Number(str)` first).
 *   3. Any input, aggregate, or result outside `[-Number.MAX_SAFE_INTEGER, +Number.MAX_SAFE_INTEGER]`
 *      or any `NaN` / `Infinity` / fractional Rial throws `IrrBoundaryError` explicitly.
 *   4. `BigInt` intermediates remain mandatory for multiplications/divisions/apportionment
 *      whose intermediate products exceed 2^53 - 1 while inputs and final Rial outputs remain
 *      within the safe-integer domain.
 */

const QTY_SCALE = 10_000; // 4 decimal places for weighbridge kg accuracy
const MAX_SAFE_QTY_FOR_SCALING = Math.floor(Number.MAX_SAFE_INTEGER / QTY_SCALE);

export const MAX_SAFE_IRR = Number.MAX_SAFE_INTEGER;
export const MAX_SAFE_IRR_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
export const MIN_SAFE_IRR_BIGINT = -BigInt(Number.MAX_SAFE_INTEGER);

export class IrrBoundaryError extends RangeError {
  readonly code = 'ERR_IRR_SAFE_INTEGER_BOUNDARY';

  constructor(message: string) {
    super(message);
    this.name = 'IrrBoundaryError';
  }
}

function normalizeDigitChars(raw: string): string {
  return raw
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 1776))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632))
    .replace(/[,٬،\s]/g, '')
    .trim();
}

export function assertSafeIrrBigInt(value: bigint, fieldLabel = 'مبلغ ریالی'): bigint {
  if (value < MIN_SAFE_IRR_BIGINT || value > MAX_SAFE_IRR_BIGINT) {
    throw new IrrBoundaryError(
      `مقدار «${fieldLabel}» باید عدد صحیح ریالی در بازه ایمن [-9,007,199,254,740,991 تا +9,007,199,254,740,991] باشد.`
    );
  }
  return value === 0n ? 0n : value;
}

export function assertSafeIrrNumber(
  value: bigint | number,
  fieldLabel = 'مبلغ ریالی'
): number {
  if (typeof value === 'bigint') {
    const safeBig = assertSafeIrrBigInt(value, fieldLabel);
    const num = Number(safeBig);
    return num === 0 ? 0 : num;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new IrrBoundaryError(
      `مقدار «${fieldLabel}» باید عدد صحیح ریالی معتبر (بدون اعشار و در بازه ایمن MAX_SAFE_INTEGER) باشد.`
    );
  }
  return value === 0 ? 0 : value;
}

function parseStrictIrrStringToBigInt(
  raw: string,
  fieldLabel = 'مبلغ ریالی'
): bigint {
  const cleaned = normalizeDigitChars(raw);
  if (cleaned === '') return 0n;
  if (!/^-?\d+$/.test(cleaned)) {
    throw new IrrBoundaryError(
      `مقدار «${fieldLabel}» باید عدد صحیح ریالی معتبر (بدون اعشار و کاراکتر غیرعددی) باشد.`
    );
  }
  const parsed = BigInt(cleaned);
  return assertSafeIrrBigInt(parsed, fieldLabel);
}

function roundDivideHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new IrrBoundaryError('مخرج تقسیم ثابت‌نقطه‌ای باید مثبت باشد.');
  }
  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  const quotient = absolute / denominator;
  const remainder = absolute % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

function scaleFiniteDecimalToBigInt(
  value: number,
  scale: number,
  fieldLabel: string
): bigint {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new IrrBoundaryError(`مقدار «${fieldLabel}» نامعتبر یا بی‌نهایت است.`);
  }
  if (!Number.isSafeInteger(scale) || scale <= 0) {
    throw new IrrBoundaryError('مقیاس ثابت‌نقطه‌ای نامعتبر است.');
  }
  const scaleDigits = Math.round(Math.log10(scale));
  if (10 ** scaleDigits !== scale) {
    throw new IrrBoundaryError('مقیاس ثابت‌نقطه‌ای باید توان صحیحی از ۱۰ باشد.');
  }

  const match = /^([+-]?)(\\d+)(?:\\.(\\d*))?(?:e([+-]?\\d+))?$/i.exec(String(value));
  if (!match) {
    throw new IrrBoundaryError(`مقدار «${fieldLabel}» قالب اعشاری معتبر ندارد.`);
  }
  const negative = match[1] === '-';
  const integerPart = match[2] || '0';
  const fractionPart = match[3] || '';
  const exponent = Number(match[4] || 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) {
    throw new IrrBoundaryError(`مقدار «${fieldLabel}» توان اعشاری خارج از محدوده دارد.`);
  }
  const digits = BigInt((integerPart + fractionPart).replace(/^0+(?=\\d)/, '') || '0');
  const shift = exponent - fractionPart.length + scaleDigits;
  const scaledAbs = shift >= 0
    ? digits * (10n ** BigInt(shift))
    : roundDivideHalfAwayFromZero(digits, 10n ** BigInt(-shift));
  const scaled = negative ? -scaledAbs : scaledAbs;
  return assertSafeIrrBigInt(scaled, fieldLabel);
}

/**
 * Strictly converts an integer Rial input (`number | string | null | undefined`) into an exact
 * IEEE-754 safe integer `number`.
 * - `null`, `undefined`, and empty/whitespace-only string map to `0`.
 * - Strings are parsed to `BigInt` first (never via floating-point `Number(str)` first).
 * - Rejects floats, `NaN`, `Infinity`, non-numeric strings, and integers outside `MAX_SAFE_INTEGER`.
 */
export function toExactIrr(value: number | string | null | undefined): number {
  const big = toExactIrrBigInt(value);
  return assertSafeIrrNumber(big);
}

/**
 * Non-authoritative UI-draft keystroke helper ONLY for live React form previews.
 * Never use in accounting engines, persistence, sync, or imports.
 */
export function parseUiIrrDraftOrZero(
  value: number | string | null | undefined
): number {
  try {
    return toExactIrr(value);
  } catch {
    return 0;
  }
}

export function isStrictSafeIntegerIrr(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value);
  }
  if (typeof value === 'string') {
    const trimmed = normalizeDigitChars(value);
    if (!/^-?\d+$/.test(trimmed)) return false;
    const parsed = BigInt(trimmed);
    return parsed >= MIN_SAFE_IRR_BIGINT && parsed <= MAX_SAFE_IRR_BIGINT;
  }
  return false;
}

export function assertStrictIntegerIrr(
  value: unknown,
  fieldLabel: string,
  allowNegative = false
): number {
  if (value === null || value === undefined || value === '') return 0;
  if (!isStrictSafeIntegerIrr(value)) {
    throw new IrrBoundaryError(
      `مقدار «${fieldLabel}» باید عدد صحیح ریالی معتبر (بدون اعشار و در بازه ایمن) باشد.`
    );
  }
  const n = toExactIrr(value as number | string);
  if (!allowNegative && n < 0) {
    throw new IrrBoundaryError(`مقدار «${fieldLabel}» نمی‌تواند منفی باشد.`);
  }
  return n;
}

export function toExactIrrBigInt(
  value: number | string | bigint | null | undefined
): bigint {
  if (value === null || value === undefined) return 0n;
  if (typeof value === 'bigint') {
    return assertSafeIrrBigInt(value);
  }
  if (typeof value === 'string') {
    return parseStrictIrrStringToBigInt(value);
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new IrrBoundaryError(
        'مبلغ ریالی باید عدد صحیح معتبر و در بازه ایمن [-MAX_SAFE_INTEGER, +MAX_SAFE_INTEGER] باشد.'
      );
    }
    return BigInt(value === 0 ? 0 : value);
  }
  throw new IrrBoundaryError('نوع داده مبلغ ریالی پشتیبانی نمی‌شود.');
}

export function sumIrrBigInt(values: readonly (number | bigint)[]): bigint {
  let acc = 0n;
  for (const v of values) {
    acc += toExactIrrBigInt(v);
  }
  return assertSafeIrrBigInt(acc, 'جمع مبالغ ریالی');
}

export function addIrr(...values: number[]): number {
  return assertSafeIrrNumber(sumIrrBigInt(values), 'جمع مبالغ ریالی');
}

export function subIrr(a: number, b: number): number {
  const diff = toExactIrrBigInt(a) - toExactIrrBigInt(b);
  return assertSafeIrrNumber(diff, 'تفاضل مبالغ ریالی');
}

export function sumIrr(values: readonly number[]): number {
  return assertSafeIrrNumber(sumIrrBigInt(values), 'جمع مبالغ ریالی');
}

/**
 * Multiplies a quantity (up to 4 decimal places) by an integer IRR unit price
 * using BigInt fixed-point scaling, then rounds half-away-from-zero to exact integer IRR.
 * Enforces MAX_SAFE_INTEGER on unitPriceIrr and final Rial output.
 */
export function mulQtyByIrr(qty: number, unitPriceIrr: number): number {
  const scaledQty = scaleFiniteDecimalToBigInt(qty, QTY_SCALE, 'مقدار کالا');
  const price = toExactIrrBigInt(unitPriceIrr);
  if (scaledQty === 0n || price === 0n) return 0;
  const product = scaledQty * price;
  const scale = BigInt(QTY_SCALE);
  const half = scale / 2n;
  const rounded =
    product >= 0n ? (product + half) / scale : (product - half) / scale;
  return assertSafeIrrNumber(rounded, 'حاصل ضرب مقدار در فی ریالی');
}

/**
 * Multiplies a fractional quantity by a foreign-currency unit price using fixed-point BigInt
 * arithmetic. The returned number is rounded to the currency's minor-unit precision.
 */
export function mulQtyByCurrency(
  qty: number,
  unitPrice: number,
  decimalPlaces = 2
): number {
  if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 6) {
    throw new IrrBoundaryError('تعداد اعشار ارز باید عدد صحیح بین صفر تا شش باشد.');
  }
  if (qty < 0 || unitPrice < 0) {
    throw new IrrBoundaryError('مقدار و فی ارز نمی‌توانند منفی باشند.');
  }
  const qtyScaled = scaleFiniteDecimalToBigInt(qty, 1_000_000, 'مقدار ارزی');
  const priceScaled = scaleFiniteDecimalToBigInt(unitPrice, 10 ** decimalPlaces, 'فی ارز');
  const minorUnits = roundDivideHalfAwayFromZero(qtyScaled * priceScaled, 1_000_000n);
  const safeMinorUnits = assertSafeIrrNumber(minorUnits, 'مبلغ جزء ارزی');
  return safeMinorUnits / (10 ** decimalPlaces);
}

export function addCurrency(a: number, b: number, decimalPlaces = 2): number {
  const scale = 10 ** decimalPlaces;
  const total = scaleFiniteDecimalToBigInt(a, scale, 'مبلغ ارزی') +
    scaleFiniteDecimalToBigInt(b, scale, 'مبلغ ارزی');
  const safeMinorUnits = assertSafeIrrNumber(total, 'جمع مبلغ ارزی');
  return safeMinorUnits / scale;
}

export function subCurrency(a: number, b: number, decimalPlaces = 2): number {
  const scale = 10 ** decimalPlaces;
  const difference = scaleFiniteDecimalToBigInt(a, scale, 'مبلغ ارزی') -
    scaleFiniteDecimalToBigInt(b, scale, 'مبلغ ارزی');
  const safeMinorUnits = assertSafeIrrNumber(difference, 'تفاضل مبلغ ارزی');
  return safeMinorUnits / scale;
}

/**
 * Exact BigInt proportional integer division: round(totalIrr * numeratorQty / denominatorQty)
 * Uses BigInt intermediates so products > 2^53-1 stay exact while inputs & output are verified
 * strictly within [-Number.MAX_SAFE_INTEGER, +Number.MAX_SAFE_INTEGER].
 */
export function mulDivRoundIrr(
  totalIrr: number,
  numeratorQty: number,
  denominatorQty: number
): number {
  const base = toExactIrrBigInt(totalIrr);
  const numScaled = scaleFiniteDecimalToBigInt(
    numeratorQty,
    QTY_SCALE,
    'صورت کسر متناسب'
  );
  const den = scaleFiniteDecimalToBigInt(
    denominatorQty,
    QTY_SCALE,
    'مخرج کسر متناسب'
  );
  if (den === 0n) {
    throw new IrrBoundaryError('مخرج کسر تقسیم متناسب ریالی نمی‌تواند صفر باشد.');
  }
  if (base === 0n || numScaled === 0n) return 0;
  const num = base * numScaled;
  const absDen = den < 0n ? -den : den;
  const signedNum = den < 0n ? -num : num;
  const half = absDen / 2n;
  const rounded =
    signedNum >= 0n
      ? (signedNum + half) / absDen
      : (signedNum - half) / absDen;
  return assertSafeIrrNumber(rounded, 'حاصل تقسیم متناسب ریالی');
}

/**
 * Applies a percentage rate (e.g. 10 for 10%, or 0.10 when `rateIsDecimal = true`)
 * to an integer IRR base amount using exact BigInt basis-point scaling.
 */
export function percentOfIrr(
  baseIrr: number,
  rate: number,
  rateIsDecimal = false
): number {
  const base = toExactIrrBigInt(baseIrr);
  if (typeof rate !== 'number' || !Number.isFinite(rate)) {
    throw new IrrBoundaryError('نرخ درصد مالیاتی/تخفیف نامعتبر یا بی‌نهایت است.');
  }
  if (base === 0n || rate === 0) return 0;
  const pct = rateIsDecimal ? rate * 100 : rate;
  const basisPoints = scaleFiniteDecimalToBigInt(pct, 10_000, 'نرخ درصد'); // 100% = 1,000,000
  const denom = 1_000_000n;
  const half = denom / 2n;
  const num = base * basisPoints;
  const rounded =
    num >= 0n ? (num + half) / denom : (num - half) / denom;
  return assertSafeIrrNumber(rounded, 'مبلغ درصدی ریالی');
}

/**
 * Exact fixed-point quantity rounding (prevents 10.1 + 20.2 = 30.299999999999997).
 */
export function roundQtyFixed(qty: number, decimals = 4): number {
  if (!Number.isFinite(qty)) return 0;
  const factor = 10 ** Math.max(0, Math.min(6, decimals));
  return Math.round(qty * factor) / factor;
}

/**
 * Allocates an exact integer IRR total across weighted buckets so that:
 *   sum(allocated) === totalIrr   (GUARANTEED 0 Rial residual drift)
 * Uses BigInt Largest Remainder Method (Hamilton apportionment) so large IRR products
 * never suffer floating-point precision loss while honoring strict safe-integer boundaries.
 */
export function allocateProportionalIrr(
  totalIrr: number,
  weights: readonly number[]
): number[] {
  const targetBig = toExactIrrBigInt(totalIrr);
  if (weights.length === 0) {
    if (targetBig !== 0n) {
      throw new IrrBoundaryError(
        'تخصیص مبلغ غیرصفر روی آرایه خالی وزن‌ها ممکن نیست.'
      );
    }
    return [];
  }

  const WEIGHT_SCALE = 10_000;
  const scaledWeights = weights.map((w, idx) => {
    if (typeof w !== 'number' || !Number.isFinite(w) || w < 0) {
      throw new IrrBoundaryError(
        `وزن تسهیم در ردیف ${idx + 1} باید عدد نامنفی متناهی باشد.`
      );
    }
    if (w === 0) return 0n;
    return scaleFiniteDecimalToBigInt(w, WEIGHT_SCALE, `وزن تسهیم ردیف ${idx + 1}`);
  });

  let weightSum = 0n;
  for (const w of scaledWeights) weightSum += w;
  if (targetBig === 0n) {
    return weights.map(() => 0);
  }
  if (weightSum <= 0n) {
    throw new IrrBoundaryError(
      'مجموع وزن‌های تسهیم برای مبلغ غیرصفر باید بزرگ‌تر از صفر باشد.'
    );
  }

  const sign = targetBig < 0n ? -1n : 1n;
  const absTarget = targetBig < 0n ? -targetBig : targetBig;

  const exactShares = scaledWeights.map((w, idx) => {
    const numerator = absTarget * w;
    const floored = numerator / weightSum;
    const remainder = numerator % weightSum;
    return { idx, floored, remainder };
  });

  let distributed = 0n;
  for (const item of exactShares) distributed += item.floored;
  const leftover = absTarget - distributed;

  const byRemainder = [...exactShares].sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder > a.remainder ? 1 : -1;
    return a.idx - b.idx;
  });

  const result = new Array<bigint>(weights.length).fill(0n);
  for (const item of exactShares) {
    result[item.idx] = item.floored;
  }
  const leftoverNum = Number(leftover);
  for (let i = 0; i < leftoverNum && i < byRemainder.length; i++) {
    result[byRemainder[i].idx] += 1n;
  }

  return result.map((v, idx) =>
    assertSafeIrrNumber(v * sign, `سهم تسهیم ردیف ${idx + 1}`)
  );
}

export function isExactIrrBalanced(debitIrr: number, creditIrr: number): boolean {
  return subIrr(debitIrr, creditIrr) === 0;
}

export { MAX_SAFE_QTY_FOR_SCALING };

/**
 * Deterministic pure-JS FNV/SHA-style 64-bit-x4 hex digest (256-bit fingerprint)
 * that works identically offline in browsers AND Node.js without external APIs.
 * Note: For P2P/auth cryptographic MACs use WebCrypto HMAC-SHA256 — never this digest.
 */
export function computeDeterministicHash256(input: string): string {
  const seeds = [
    0x811c9dc5n,
    0x9e3779b9n,
    0x85ebca6bn,
    0xc2b2ae35n,
    0x27d4eb2fn,
    0x165667b1n,
    0xd3a2646cn,
    0xfd7046c5n,
  ];
  const mask32 = 0xffffffffn;
  const prime = 0x01000193n;

  for (let i = 0; i < input.length; i++) {
    const ch = BigInt(input.charCodeAt(i));
    for (let s = 0; s < seeds.length; s++) {
      const mixed = (seeds[s] ^ (ch + BigInt(i * 31 + s * 17))) & mask32;
      seeds[s] = ((mixed * prime) ^ (mixed >> 13n)) & mask32;
    }
  }
  // Final avalanche mix
  for (let s = 0; s < seeds.length; s++) {
    let x = seeds[s];
    x ^= x >> 16n;
    x = (x * 0x7feb352dn) & mask32;
    x ^= x >> 15n;
    x = (x * 0x846ca68bn) & mask32;
    x ^= x >> 16n;
    seeds[s] = x;
  }
  return seeds.map((v) => v.toString(16).padStart(8, '0')).join('');
}

/**
 * Real SHA-256 hex digest using Web Crypto (`crypto.subtle`) when available,
 * with automatic fallback to `computeDeterministicHash256` ONLY for non-security content seals.
 */
export async function computeSha256Hex(content: string | Uint8Array): Promise<string> {
  try {
    const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
    if (subtle) {
      const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
      const digest = await subtle.digest(
        'SHA-256',
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      );
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // fallback below
  }
  const str =
    typeof content === 'string'
      ? content
      : Array.from(content)
          .map((b) => String.fromCharCode(b))
          .join('');
  return computeDeterministicHash256(str);
}
