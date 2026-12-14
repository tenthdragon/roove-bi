export interface StockIssue {
  product_id: number;
  product_name: string;
  warehouse: string | null;
  entity: string | null;
  unit: string | null;
  ledger_qty: number;
  batch_qty: number;
  gap: number;
  has_gap: boolean;
  negative_count: number;
  negative_qty: number;
  first_seen_at: string;
  changed_at: string;
  status: 'baseline' | 'new' | 'changed';
}

export interface WarehouseStockCheck {
  workspace_id: string;
  checked_at: string;
  baseline_at: string;
  products_checked: number;
  issues: StockIssue[];
}
