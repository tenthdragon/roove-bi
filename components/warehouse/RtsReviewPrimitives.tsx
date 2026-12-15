import { inputStyle, labelStyle } from './stock-form';

export function RtsCubeIcon({ color = 'currentColor', size = 18 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2">
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
    </svg>
  );
}

export function RtsShieldIcon({ color = 'currentColor', size = 14 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

export function RtsBreakdownIcon({ color = 'currentColor', size = 14 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2">
      <polyline points="21 8 21 21 3 21 3 8" />
      <rect x="1" y="3" width="22" height="5" />
      <line x1="10" y1="12" x2="14" y2="12" />
    </svg>
  );
}

export function RtsPlusIcon({ color = 'currentColor', size = 12 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.5">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

export function RtsTrashIcon({ color = 'currentColor', size = 12 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2">
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14H6L5 6" />
      <path d="M10 11v6M14 11v6" />
      <path d="M9 6V4h6v2" />
    </svg>
  );
}

export function RtsCheckIcon({ color = 'currentColor', size = 16 }: { color?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.5">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

export const reviewSurface = 'var(--card)';
export const reviewSurface2 = 'var(--bg-deep)';
export const reviewSurface3 = 'var(--input-bg)';
export const reviewBorder = 'var(--border)';
export const reviewBorderSoft = 'var(--border)';
export const reviewTextPrimary = 'var(--text)';
export const reviewTextSecondary = 'var(--text-secondary)';
export const reviewTextMuted = 'var(--text-muted)';
export const reviewAccent = 'var(--accent)';
export const reviewAccentFill = 'var(--accent-solid)';
export const reviewAccentDim = 'var(--accent-subtle)';
export const reviewAccentGlow = 'color-mix(in srgb, var(--accent) 25%, transparent)';
export const reviewGreen = 'var(--green)';
export const reviewGreenDim = 'var(--green-subtle)';
export const reviewAmber = 'var(--yellow)';
export const reviewAmberDim = 'var(--yellow-subtle)';
export const reviewRed = 'var(--red)';
export const reviewRedDim = 'var(--red-subtle)';
export const reviewSans = '"DM Sans", system-ui, sans-serif';
export const reviewMono = '"DM Mono", monospace';
export const reviewInputStyle = {
  ...inputStyle,
  background: reviewSurface3,
  border: `1px solid ${reviewBorder}`,
  color: reviewTextPrimary,
  borderRadius: 6,
  padding: '8px 11px',
};
export const reviewLabelStyle = {
  ...labelStyle,
  fontSize: 10.5,
  fontWeight: 500,
  color: reviewTextMuted,
  letterSpacing: '0.04em',
  textTransform: 'uppercase' as const,
};
