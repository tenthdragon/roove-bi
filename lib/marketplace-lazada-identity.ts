type Line = { quantity: number };

export const LAZADA_REVIEW = 'lazada_multi_item';

export function needsLazadaReview(lines: Line[], itemIds?: unknown) {
  // Identical SKUs are aggregated into one line. Lazada exports one row per item.
  return lines.length !== 1 || Number(lines[0].quantity) !== 1 ||
    (Array.isArray(itemIds) && itemIds.length > 1);
}

export function assertLazadaSingleItem(orderNumber: unknown, lines: Line[], itemIds?: unknown, expectedLines = lines.length) {
  if (expectedLines !== lines.length || needsLazadaReview(lines, itemIds)) {
    throw new Error(`Pesanan Lazada ${String(orderNumber || '')} perlu ditinjau. Periksa nomor pesanan dan item sebelum memprosesnya.`);
  }
}

// Preserve the existing Intake identifier for a single item. Never choose a
// representative item for a multi-item order based on its position in a file.
export function lazadaSingleId(row: Record<string, string>) {
  return [row.orderItemId, row.lazadaId, row.orderNumber]
    .map(value => String(value ?? '').trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0];
}
