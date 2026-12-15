export interface StockBalanceRow {
  product_id: number;
  product_name: string;
  category: string;
  warehouse: string | null;
  entity: string | null;
  unit: string | null;
  current_stock: number;
  price_list: number;
  stock_value: number;
  needs_reorder: boolean;
}

export interface StockProduct {
  id: number;
  name: string;
  category: string;
  warehouse: string;
  entity: string;
}

export interface StockBatch {
  id: number;
  batch_code: string;
  current_qty: number;
  expired_date: string | null;
}
