import { useId } from 'react';

interface NexusLogoProps {
  size?: number;
  variant?: 'badge' | 'mark';
  className?: string;
  title?: string;
}

/**
 * Bodkin emblem (forged armor-piercing arrowhead by Darkstar).
 * Uses unique per-instance gradient IDs so multiple sizes render safely on the same page.
 */
export default function NexusLogo({
  size = 24,
  variant = 'badge',
  className,
  title = 'Bodkin',
}: NexusLogoProps) {
  const uid = useId().replace(/:/g, '');
  const bgId = `bk-bg-${uid}`;
  const leftId = `bk-left-${uid}`;
  const rightId = `bk-right-${uid}`;
  const tangId = `bk-tang-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label={title}
    >
      <defs>
        <radialGradient id={bgId} cx="30%" cy="22%" r="85%">
          <stop offset="0%" stopColor="#0f233a" />
          <stop offset="65%" stopColor="#07101f" />
          <stop offset="100%" stopColor="#030712" />
        </radialGradient>
        <linearGradient id={leftId} x1="16" y1="8" x2="32" y2="42" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#e0f2fe" />
          <stop offset="35%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#2dd4bf" />
        </linearGradient>
        <linearGradient id={rightId} x1="32" y1="8" x2="48" y2="42" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0ea5e9" />
          <stop offset="55%" stopColor="#0d9488" />
          <stop offset="100%" stopColor="#059669" />
        </linearGradient>
        <linearGradient id={tangId} x1="32" y1="36" x2="32" y2="57" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#34d399" />
          <stop offset="100%" stopColor="#065f46" />
        </linearGradient>
      </defs>

      {variant === 'badge' && (
        <>
          <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${bgId})`} />
          <rect
            x="2.75"
            y="2.75"
            width="58.5"
            height="58.5"
            rx="14.25"
            stroke="#38bdf8"
            strokeOpacity="0.28"
            strokeWidth="1.5"
          />
        </>
      )}

      <path d="M32 7.5L16 41.5L32 33.5Z" fill={`url(#${leftId})`} />
      <path d="M32 7.5L48 41.5L32 33.5Z" fill={`url(#${rightId})`} />
      <path d="M16 41.5L32 33.5L32 43.5Z" fill="#0b3a4f" />
      <path d="M48 41.5L32 33.5L32 43.5Z" fill="#064e3b" />
      <path d="M29 41L32 38L35 41L34 54.5L32 56.8L30 54.5Z" fill={`url(#${tangId})`} />
      <path d="M32 7.5V33.5" stroke="#e0f2fe" strokeOpacity="0.85" strokeWidth="1.4" strokeLinecap="round" />
      <path
        d="M32 7.5L48 41.5L32 43.5L16 41.5Z"
        stroke="#7dd3fc"
        strokeOpacity="0.45"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Self-contained inline SVG string for standalone HTML / Print VAPT exports.
 */
export function getNexusReportMarkSvg(size = 18): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" style="vertical-align:middle;flex-shrink:0"><path d="M32 7.5L16 41.5L32 33.5Z" fill="#38bdf8"/><path d="M32 7.5L48 41.5L32 33.5Z" fill="#0d9488"/><path d="M16 41.5L32 33.5L32 43.5Z" fill="#0b3a4f"/><path d="M48 41.5L32 33.5L32 43.5Z" fill="#064e3b"/><path d="M29 41L32 38L35 41L34 54.5L32 56.8L30 54.5Z" fill="#10b981"/><path d="M32 7.5V33.5" stroke="#e0f2fe" stroke-opacity="0.85" stroke-width="1.4" stroke-linecap="round"/></svg>`;
}
