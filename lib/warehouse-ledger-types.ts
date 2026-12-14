

// ============================================================
// TYPES
// ============================================================

export type MovementType = 'IN' | 'OUT' | 'ADJUST' | 'TRANSFER_IN' | 'TRANSFER_OUT' | 'DISPOSE';
export type ReferenceType = 'scalev_order' | 'manual' | 'purchase_order' | 'transfer' | 'dispose' | 'opname' | 'rts' | 'reclass';

export interface LedgerEntry {
  workspace_id: string;
  warehouse_product_id: number;
  batch_id?: number | null;
  movement_type: MovementType;
  quantity: number;
  reference_type: ReferenceType;
  reference_id?: string | null;
  scalev_order_id?: number | null;
  notes?: string | null;
  created_by?: string | null;
  created_at?: string | null;
}

export interface WarehouseLedgerRow {
  id: number;
  warehouse_product_id: number;
  batch_id: number | null;
  quantity: number;
  movement_type: string;
  reference_type?: string | null;
  notes: string | null;
  created_at: string | null;
  reference_id?: string | null;
  scalev_order_id?: number | null;
}

export interface ConversionSource {
  productId: number;
  batchId?: number | null;
  quantity: number;
}
