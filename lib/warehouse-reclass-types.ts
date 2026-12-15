export interface OperationalProfile {
  product_id: number;
  product_name: string;
  category: string;
  entity: string;
  warehouse: string;
  brand_id: string | number | null;
  brand_name: string | null;
  active_scalev_mapping_count: number;
  active_scalev_product_names: string[] | null;
}

type Actor = { full_name: string | null; email: string | null };

export interface StockReclassRow {
  id: number;
  status: 'requested' | 'applied' | 'rejected';
  source_product_name_snapshot: string;
  source_warehouse_snapshot: string;
  source_entity_snapshot: string;
  source_category_snapshot: string;
  source_batch_code_snapshot: string | null;
  target_product_name_snapshot: string;
  target_warehouse_snapshot: string;
  target_entity_snapshot: string;
  target_category_snapshot: string;
  target_product_auto_created: boolean;
  quantity: number;
  requested_at: string;
  applied_at: string | null;
  rejected_at: string | null;
  reason: string;
  notes: string | null;
  rejection_reason: string | null;
  ledger_reference_id: string | null;
  requested_by_profile: Actor | null;
  approved_by_profile: Actor | null;
  rejected_by_profile: Actor | null;
  source_operational_profile: OperationalProfile | null;
  target_operational_profile: OperationalProfile | null;
}
