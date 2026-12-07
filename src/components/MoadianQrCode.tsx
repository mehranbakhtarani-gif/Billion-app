import React from 'react';

interface MoadianQrCodeProps {
  /** Tax payload is intentionally not encoded until a standards-compliant implementation is validated. */
  value: string;
  size?: number;
  className?: string;
}

/**
 * Fail-closed placeholder for the Moadian tax QR area.
 * The previous deterministic SVG pattern was not a standards-compliant QR code and
 * could be mistaken for an official, scannable tax identifier. Do not replace this
 * notice with generated modules until a real encoder and official test vectors pass.
 */
export const MoadianQrCode: React.FC<MoadianQrCodeProps> = ({
  size = 84,
  className = '',
}) => (
  <div
    role="note"
    aria-label="QR رسمی سامانه مودیان تولید نشده است"
    title="QR رسمی سامانه مودیان تولید نشده است"
    className={`bg-white rounded border border-amber-400 text-amber-900 shrink-0 flex flex-col items-center justify-center text-center leading-tight p-1 ${className}`}
    style={{ width: size, height: size, fontSize: Math.max(7, Math.min(9, size / 9)) }}
  >
    <span className="font-bold">QR رسمی</span>
    <span>تولید نشده</span>
  </div>
);
