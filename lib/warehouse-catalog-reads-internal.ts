// Service-client reads only. Callers supply the workspace already authorized for the order.
import type { createServiceSupabase } from './supabase-server';
import type { ScalevOrderLineForWarehouse } from './warehouse-daily-orders-internal';
import { chunkArray } from './warehouse-ledger-internal';
import { getScalevIdentifierQueryCandidates } from './warehouse-catalog-identifiers';
import type {
  WarehouseBusinessTargetRow, WarehouseScalevMappingRow, ScalevCatalogBusinessLookupRow,
  ScalevCatalogIdentifierLookupRow, ScalevCatalogBundleLineLookupRow, ScalevCatalogEntityOwnerLookupRow,
  ScalevCatalogEntityOwnerLookups,
} from './warehouse-catalog-types';

export function isMissingWarehouseTableError(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const code = String('code' in error && error.code || '');
  const message = String('message' in error && error.message || '');
  return code === 'PGRST205' || code === '42P01' || /does not exist/i.test(message) || /schema cache/i.test(message);
}

function buildCatalogEntityOwnerLookupMap(
  rows: ScalevCatalogEntityOwnerLookupRow[],
  key: 'scalev_variant_id' | 'scalev_product_id',
) {
  const map = new Map<number, ScalevCatalogEntityOwnerLookupRow[]>();

  for (const row of rows) {
    const entityId = Number(row[key] || 0);
    if (!Number.isFinite(entityId) || entityId <= 0) continue;
    if (!map.has(entityId)) map.set(entityId, []);

    const bucket = map.get(entityId)!;
    if (bucket.some((existing) => existing.business_id === row.business_id && existing.entity_key === row.entity_key)) {
      continue;
    }

    bucket.push(row);
  }

  return map;
}

export async function fetchBusinessMappingsByCodes(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  businessCodes: string[],
) {
  const rows: WarehouseBusinessTargetRow[] = [];

  for (const chunk of chunkArray(businessCodes, 200)) {
    const { data, error } = await svc
      .from('warehouse_business_mapping')
      .select('id, business_code, deduct_entity, deduct_warehouse, is_active, is_primary, notes')
      .eq('workspace_id', workspaceId)
      .eq('is_active', true)
      .in('business_code', chunk);
    if (error) throw error;
    rows.push(...((data || []) as WarehouseBusinessTargetRow[]));
  }

  return rows.sort((left, right) => {
    const businessCompare = String(left.business_code || '').localeCompare(String(right.business_code || ''));
    if (businessCompare !== 0) return businessCompare;
    if (Boolean(left.is_primary) !== Boolean(right.is_primary)) return left.is_primary ? -1 : 1;
    return Number(left.id || 0) - Number(right.id || 0);
  });
}

export async function fetchScalevCatalogBusinessesByCodes(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  businessCodes: string[],
) {
  const rows: ScalevCatalogBusinessLookupRow[] = [];
  const uniqueCodes = Array.from(new Set(businessCodes.filter(Boolean)));
  if (uniqueCodes.length === 0) return rows;

  for (const chunk of chunkArray(uniqueCodes, 200)) {
    const { data, error } = await svc
      .from('scalev_webhook_businesses')
      .select('id, business_code')
      .eq('workspace_id', workspaceId)
      .in('business_code', chunk);
    if (error) {
      if (isMissingWarehouseTableError(error)) return [];
      throw error;
    }
    rows.push(...((data || []) as ScalevCatalogBusinessLookupRow[]));
  }

  return rows;
}

export async function fetchScalevMappingsByProductNames(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  productNames: string[],
) {
  const rows: WarehouseScalevMappingRow[] = [];

  for (const chunk of chunkArray(productNames, 500)) {
    const { data, error } = await svc
      .from('warehouse_scalev_mapping')
      .select(`
        scalev_product_name,
        warehouse_product_id,
        deduct_qty_multiplier,
        is_ignored,
        warehouse_products(id, name, entity, warehouse, scalev_product_names)
      `)
      .eq('workspace_id', workspaceId)
      .in('scalev_product_name', chunk);
    if (error) throw error;
    rows.push(...((data || []).map((row) => {
      const rawWarehouseProduct = Array.isArray(row.warehouse_products)
        ? row.warehouse_products[0] || null
        : row.warehouse_products || null;

      return {
        scalev_product_name: row.scalev_product_name,
        warehouse_product_id: row.warehouse_product_id != null ? Number(row.warehouse_product_id) : null,
        deduct_qty_multiplier: row.deduct_qty_multiplier != null ? Number(row.deduct_qty_multiplier) : null,
        is_ignored: row.is_ignored ?? null,
        warehouse_products: rawWarehouseProduct
          ? {
              id: Number(rawWarehouseProduct.id),
              name: rawWarehouseProduct.name || null,
              entity: rawWarehouseProduct.entity || null,
              warehouse: rawWarehouseProduct.warehouse || null,
              scalev_product_names: Array.isArray(rawWarehouseProduct.scalev_product_names)
                ? rawWarehouseProduct.scalev_product_names
                : [],
            }
          : null,
      } as WarehouseScalevMappingRow;
    })));
  }

  return rows;
}

export async function fetchScalevCatalogIdentifiersForBusinesses(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  businessRows: ScalevCatalogBusinessLookupRow[],
  linesByBusinessCode: Map<string, ScalevOrderLineForWarehouse[]>,
) {
  const rows: ScalevCatalogIdentifierLookupRow[] = [];

  for (const business of businessRows) {
    const identifiers = new Set<string>();
    for (const line of linesByBusinessCode.get(business.business_code) || []) {
      for (const candidate of getScalevIdentifierQueryCandidates(line.product_name)) {
        identifiers.add(candidate);
      }
      for (const candidate of getScalevIdentifierQueryCandidates(line.variant_sku)) {
        identifiers.add(candidate);
      }
    }

    const identifierList = Array.from(identifiers);
    if (identifierList.length === 0) continue;

    for (const chunk of chunkArray(identifierList, 500)) {
      const { data, error } = await svc
        .from('scalev_catalog_identifiers')
        .select(`
          business_id,
          identifier,
          identifier_normalized,
          entity_key,
          entity_type,
          source,
          visibility_kind,
          owner_business_id,
          owner_business_code,
          processor_business_id,
          processor_business_code
        `)
        .eq('workspace_id', workspaceId)
        .eq('business_id', business.id)
        .in('identifier_normalized', chunk);
      if (error) {
        if (isMissingWarehouseTableError(error)) return [];
        throw error;
      }
      rows.push(...((data || []).map((row) => ({
        business_id: Number(row.business_id),
        identifier: String(row.identifier || ''),
        identifier_normalized: String(row.identifier_normalized || ''),
        entity_key: String(row.entity_key || ''),
        entity_type: row.entity_type,
        source: String(row.source || ''),
        visibility_kind: row.visibility_kind === 'shared' ? 'shared' : 'owned',
        owner_business_id: Number(row.owner_business_id || row.business_id || 0),
        owner_business_code: String(row.owner_business_code || business.business_code || ''),
        processor_business_id: Number(row.processor_business_id || row.owner_business_id || row.business_id || 0),
        processor_business_code: String(row.processor_business_code || row.owner_business_code || business.business_code || ''),
      })) as ScalevCatalogIdentifierLookupRow[]));
    }
  }

  return rows;
}

export async function fetchScalevCatalogBundleLinesByBusinesses(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  identifierRows: ScalevCatalogIdentifierLookupRow[],
) {
  const rows: ScalevCatalogBundleLineLookupRow[] = [];
  const bundleIdsByBusinessId = new Map<number, Set<number>>();

  for (const row of identifierRows) {
    if (row.entity_type !== 'bundle') continue;
    const rawBundleId = Number(String(row.entity_key || '').split(':')[1] || 0);
    if (!Number.isFinite(rawBundleId) || rawBundleId <= 0) continue;
    if (!bundleIdsByBusinessId.has(row.business_id)) {
      bundleIdsByBusinessId.set(row.business_id, new Set<number>());
    }
    bundleIdsByBusinessId.get(row.business_id)!.add(rawBundleId);
  }

  for (const [businessId, bundleIds] of Array.from(bundleIdsByBusinessId.entries())) {
    const bundleIdList = Array.from(bundleIds);
    for (const chunk of chunkArray(bundleIdList, 500)) {
      const { data, error } = await svc
        .from('scalev_catalog_bundle_lines')
        .select(`
          business_id,
          scalev_bundle_id,
          scalev_bundle_line_key,
          quantity,
          scalev_product_id,
          scalev_variant_id,
          scalev_variant_unique_id,
          scalev_variant_uuid,
          scalev_variant_sku,
          scalev_variant_name,
          scalev_variant_product_name
        `)
        .eq('workspace_id', workspaceId)
        .eq('business_id', businessId)
        .in('scalev_bundle_id', chunk);
      if (error) {
        if (isMissingWarehouseTableError(error)) return [];
        throw error;
      }
      rows.push(...((data || []) as ScalevCatalogBundleLineLookupRow[]));
    }
  }

  return rows;
}

export async function fetchScalevCatalogEntityOwnersByBundleLines(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  bundleLineRows: ScalevCatalogBundleLineLookupRow[],
): Promise<ScalevCatalogEntityOwnerLookups> {
  const variantRows: ScalevCatalogEntityOwnerLookupRow[] = [];
  const productRows: ScalevCatalogEntityOwnerLookupRow[] = [];

  const variantIds = Array.from(new Set(
    bundleLineRows
      .map((row) => Number(row.scalev_variant_id || 0))
      .filter((value) => Number.isFinite(value) && value > 0),
  ));
  const productIds = Array.from(new Set(
    bundleLineRows
      .map((row) => Number(row.scalev_product_id || 0))
      .filter((value) => Number.isFinite(value) && value > 0),
  ));

  for (const chunk of chunkArray(variantIds, 500)) {
    if (chunk.length === 0) continue;
    const { data, error } = await svc
      .from('scalev_catalog_variants')
      .select('business_id, business_code, scalev_product_id, scalev_variant_id')
      .eq('workspace_id', workspaceId)
      .in('scalev_variant_id', chunk);
    if (error) {
      if (isMissingWarehouseTableError(error)) {
        return {
          variantOwnersById: new Map(),
          productOwnersById: new Map(),
        };
      }
      throw error;
    }

    for (const row of data || []) {
      variantRows.push({
        business_id: Number(row.business_id),
        business_code: row.business_code,
        scalev_product_id: Number(row.scalev_product_id),
        scalev_variant_id: Number(row.scalev_variant_id),
        entity_key: `variant:${row.scalev_variant_id}`,
      });
    }
  }

  for (const chunk of chunkArray(productIds, 500)) {
    if (chunk.length === 0) continue;
    const { data, error } = await svc
      .from('scalev_catalog_products')
      .select('business_id, business_code, scalev_product_id')
      .eq('workspace_id', workspaceId)
      .in('scalev_product_id', chunk);
    if (error) {
      if (isMissingWarehouseTableError(error)) {
        return {
          variantOwnersById: new Map(),
          productOwnersById: new Map(),
        };
      }
      throw error;
    }

    for (const row of data || []) {
      productRows.push({
        business_id: Number(row.business_id),
        business_code: row.business_code,
        scalev_product_id: Number(row.scalev_product_id),
        scalev_variant_id: null,
        entity_key: `product:${row.scalev_product_id}`,
      });
    }
  }

  return {
    variantOwnersById: buildCatalogEntityOwnerLookupMap(variantRows, 'scalev_variant_id'),
    productOwnersById: buildCatalogEntityOwnerLookupMap(productRows, 'scalev_product_id'),
  };
}
