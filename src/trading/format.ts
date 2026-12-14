const MAGNITUDES = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const;

/** "$14.6M", "$820K", "$42". For amounts of money that are read at a glance, never for prices. */
export function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value), sign = value < 0 ? '−' : '';
  const magnitude = MAGNITUDES.find(([limit]) => abs >= limit);
  if (!magnitude) return `${sign}$${abs >= 100 ? Math.round(abs) : abs.toFixed(2).replace(/\.?0+$/, '')}`;
  const scaled = abs / magnitude[0];
  return `${sign}$${scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1).replace(/\.0$/, '')}${magnitude[1]}`;
}

/** A price: two decimals from $1, more for cheap tokens, so "$0.00001234" does not show as "$0.00". */
export function formatPriceUsd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs >= 1) return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (abs === 0) return '$0.00';
  const leadingZeros = Math.max(0, -Math.floor(Math.log10(abs)) - 1);
  return `$${value.toFixed(Math.min(10, Math.max(4, leadingZeros + 4)))}`;
}

/** "1.20%" without a sign: the direction is said with words and arrows. */
export const formatPercent = (value: number) => `${Math.abs(value) >= 10 ? Math.abs(value).toFixed(1) : Math.abs(value).toFixed(2)}%`;
