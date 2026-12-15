export type WarehouseRtsReturnMode = 'same_product' | 'decompose';

export interface WarehouseRtsAllocationSnapshot {
  warehouse_product_id: number;
  warehouse_product_name?: string | null;
  warehouse_product_category?: string | null;
  quantity: number;
  target_batch_id?: number | null;
  target_batch_code_snapshot?: string | null;
  notes?: string | null;
}

const WAREHOUSE_RTS_META_MARKER = '[RTS_META]';
const QUANTITY_EPSILON = 0.000001;

export function sanitizeWarehouseRtsReturnMode(value: any): WarehouseRtsReturnMode {
  return value === 'decompose' ? 'decompose' : 'same_product';
}

function normalizeWarehouseRtsAllocationSnapshot(value: any): WarehouseRtsAllocationSnapshot | null {
  const warehouseProductId = Number(value?.warehouse_product_id || 0);
  const quantity = Number(value?.quantity || 0);
  if (warehouseProductId <= 0 || quantity <= QUANTITY_EPSILON) return null;

  return {
    warehouse_product_id: warehouseProductId,
    warehouse_product_name: value?.warehouse_product_name ? String(value.warehouse_product_name) : null,
    warehouse_product_category: value?.warehouse_product_category ? String(value.warehouse_product_category) : null,
    quantity,
    target_batch_id: value?.target_batch_id == null ? null : Number(value.target_batch_id),
    target_batch_code_snapshot: value?.target_batch_code_snapshot ? String(value.target_batch_code_snapshot) : null,
    notes: value?.notes ? String(value.notes) : null,
  };
}

export function buildWarehouseRtsItemStoredNotes(args: {
  userNotes?: string | null;
  mode: WarehouseRtsReturnMode;
  allocations: WarehouseRtsAllocationSnapshot[];
}) {
  const userNotes = args.userNotes?.trim() || '';
  const payload = JSON.stringify({
    mode: sanitizeWarehouseRtsReturnMode(args.mode),
    allocations: (args.allocations || [])
      .map(normalizeWarehouseRtsAllocationSnapshot)
      .filter((row): row is WarehouseRtsAllocationSnapshot => Boolean(row)),
  });
  return `${userNotes}${userNotes ? '\n' : ''}${WAREHOUSE_RTS_META_MARKER}${payload}`;
}

export function parseWarehouseRtsItemStoredNotes(value: any): {
  userNotes: string | null;
  mode: WarehouseRtsReturnMode;
  allocations: WarehouseRtsAllocationSnapshot[];
} {
  const raw = String(value || '');
  const markerIndex = raw.lastIndexOf(WAREHOUSE_RTS_META_MARKER);
  if (markerIndex === -1) {
    return {
      userNotes: raw.trim() || null,
      mode: 'same_product',
      allocations: [],
    };
  }

  const userNotes = raw.slice(0, markerIndex).trim() || null;
  const payloadText = raw.slice(markerIndex + WAREHOUSE_RTS_META_MARKER.length).trim();

  try {
    const payload = JSON.parse(payloadText);
    const allocations = Array.isArray(payload?.allocations)
      ? payload.allocations
        .map(normalizeWarehouseRtsAllocationSnapshot)
        .filter((row: WarehouseRtsAllocationSnapshot | null): row is WarehouseRtsAllocationSnapshot => Boolean(row))
      : [];

    return {
      userNotes,
      mode: sanitizeWarehouseRtsReturnMode(payload?.mode),
      allocations,
    };
  } catch {
    return {
      userNotes: raw.trim() || null,
      mode: 'same_product',
      allocations: [],
    };
  }
}
