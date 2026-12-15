// Internal persistence shared by RTS and reclassification. Callers check permissions.
import type { createServiceSupabase } from './supabase-server';

export const warehouseProductColumns = 'id, name, sku, category, unit, price_list, reorder_threshold, entity, warehouse, scalev_product_names, is_active, hpp, vendor, vendor_id, brand_id';

export interface WarehouseProduct {
  id: number;
  name: string;
  sku: string | null;
  category: string;
  unit: string | null;
  price_list: number | null;
  reorder_threshold: number | null;
  entity: string;
  warehouse: string;
  scalev_product_names: string[] | null;
  is_active: boolean;
  hpp: number | null;
  vendor: string | null;
  vendor_id: number | null;
  brand_id: number | null;
}

export async function loadWarehouseProductsByIds(
  svc: ReturnType<typeof createServiceSupabase>,
  productIds: number[],
  workspaceId: string,
) {
  const ids = [...new Set(productIds.filter(Boolean))];
  const products = new Map<number, WarehouseProduct>();
  if (!ids.length) return products;

  const { data, error } = await svc.from('warehouse_products').select(warehouseProductColumns)
    .eq('owner_workspace_id', workspaceId).in('id', ids);
  if (error) throw error;
  for (const product of data ?? []) products.set(Number(product.id), product);
  return products;
}
