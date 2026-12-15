import type { saveStockOpnameCounts } from '@/lib/warehouse-stock-opname-actions';

export interface SOSessionItem {
  id: number;
  product_name: string;
  warehouse_product_id: number | null;
  category: string;
  sebelum_so: number;
  sesudah_so: number | null;
  selisih: number | null;
  is_skipped?: boolean;
}

type SavedCounts = Parameters<typeof saveStockOpnameCounts>[1];

export function createCountDraft(items: SOSessionItem[]) {
  const counts: Record<number, string> = {};
  const skippedItems: Record<number, boolean> = {};
  for (const item of items) {
    counts[item.id] = item.sesudah_so == null ? '' : String(item.sesudah_so);
    skippedItems[item.id] = Boolean(item.is_skipped);
  }
  return { items, counts, skippedItems };
}

export function prepareCounts(
  { items, counts, skippedItems }: ReturnType<typeof createCountDraft>,
  requireComplete: boolean,
): { updates: SavedCounts } | { error: string } {
  const updates: SavedCounts = [];
  let incomplete: SOSessionItem | undefined;
  for (const item of items) {
    const skipped = skippedItems[item.id];
    const raw = counts[item.id].trim();
    const value = skipped || raw === '' ? null : Number(raw);
    if (value !== null && (!Number.isFinite(value) || value < 0)) {
      return { error: `Stok fisik untuk ${item.product_name} harus berupa angka 0 atau lebih besar.` };
    }
    if (!skipped && value === null) incomplete ??= item;
    updates.push({
      id: item.id,
      sesudah_so: value,
      sebelum_so: Number(item.sebelum_so),
      is_skipped: skipped,
    });
  }
  // Invalid quantities take precedence over missing counts, even on later rows.
  if (requireComplete && incomplete) {
    return { error: `Masih ada item yang belum diisi stok fisiknya, mulai dari ${incomplete.product_name}.` };
  }
  return { updates };
}
