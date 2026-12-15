import type { createServiceSupabase } from './supabase-server';
import type { ScalevOrderLineForWarehouse } from './warehouse-daily-orders-internal';
import type {
  CatalogResolutionContext, ScalevCatalogIdentifierLookupRow, ScalevCatalogBundleLineLookupRow,
  ScalevCatalogEntityOwnerLookupRow, WarehouseCatalogResolvedTarget,
} from './warehouse-catalog-types';
import { getScalevIdentifierQueryCandidates } from './warehouse-catalog-identifiers';
import {
  fetchScalevCatalogBusinessesByCodes, fetchScalevCatalogIdentifiersForBusinesses,
  fetchScalevCatalogBundleLinesByBusinesses, fetchScalevCatalogEntityOwnersByBundleLines,
} from './warehouse-catalog-reads-internal';
import {
  type VisibleDirectCatalogEntityRow,
  type CanonicalCatalogMappingRow,
  buildCanonicalMappingLookupKey,
  fetchVisibleDirectCatalogEntitiesByBusinessRequests,
  fetchCanonicalCatalogMappingsByRequests,
  buildViewerEntityLookupKey,
} from './scalev-visible-entity-helpers';

function getCatalogIdentifierSourcePriority(source: string, mode: 'variant_sku' | 'product_name') {
  if (mode === 'variant_sku') {
    if (source === 'variant.unique_id') return 100;
    if (source === 'variant.sku') return 90;
    if (source === 'variant.uuid') return 80;
    if (source === 'bundle.price_option_unique_id') return 96;
    if (source === 'bundle.price_option_slug') return 94;
    if (source === 'bundle.custom_id') return 92;
    return 10;
  }

  if (source === 'bundle.custom_id') return 99;
  if (source === 'bundle.price_option_unique_id') return 97;
  if (source === 'bundle.price_option_slug') return 95;
  if (source === 'bundle.display') return 93;
  if (source === 'bundle.public_name') return 91;
  if (source === 'bundle.name') return 89;
  if (source === 'variant.name') return 90;
  if (source === 'product.display') return 80;
  if (source === 'product.public_name') return 75;
  if (source === 'product.name') return 70;
  if (source === 'variant.product_name') return 55;
  if (source === 'product.slug') return 35;
  return 20;
}

function buildCatalogIdentifierLookupMap(rows: ScalevCatalogIdentifierLookupRow[]) {
  const byBusinessId = new Map<number, Map<string, ScalevCatalogIdentifierLookupRow[]>>();

  for (const row of rows) {
    if (!byBusinessId.has(row.business_id)) {
      byBusinessId.set(row.business_id, new Map<string, ScalevCatalogIdentifierLookupRow[]>());
    }
    const identifierMap = byBusinessId.get(row.business_id)!;
    const lookupKeys = Array.from(new Set([
      row.identifier_normalized,
      ...getScalevIdentifierQueryCandidates(row.identifier),
      ...getScalevIdentifierQueryCandidates(row.identifier_normalized),
    ].filter(Boolean)));

    for (const lookupKey of lookupKeys) {
      if (!identifierMap.has(lookupKey)) {
        identifierMap.set(lookupKey, []);
      }
      identifierMap.get(lookupKey)!.push(row);
    }
  }

  return byBusinessId;
}

function buildCatalogBundleLineLookupMap(rows: ScalevCatalogBundleLineLookupRow[]) {
  const byBusinessId = new Map<number, Map<string, ScalevCatalogBundleLineLookupRow[]>>();

  for (const row of rows) {
    if (!byBusinessId.has(row.business_id)) {
      byBusinessId.set(row.business_id, new Map<string, ScalevCatalogBundleLineLookupRow[]>());
    }
    const bundleKey = `bundle:${row.scalev_bundle_id}`;
    const bundleMap = byBusinessId.get(row.business_id)!;
    if (!bundleMap.has(bundleKey)) {
      bundleMap.set(bundleKey, []);
    }
    bundleMap.get(bundleKey)!.push(row);
  }

  for (const bundleMap of Array.from(byBusinessId.values())) {
    for (const rowsForBundle of Array.from(bundleMap.values())) {
      rowsForBundle.sort((left, right) => {
        const leftVariant = left.scalev_variant_name || left.scalev_variant_product_name || '';
        const rightVariant = right.scalev_variant_name || right.scalev_variant_product_name || '';
        return leftVariant.localeCompare(rightVariant);
      });
    }
  }

  return byBusinessId;
}

function buildCanonicalCatalogMappingLookupMap(rows: CanonicalCatalogMappingRow[]) {
  const lookup = new Map<string, CanonicalCatalogMappingRow>();

  for (const row of rows) {
    lookup.set(buildCanonicalMappingLookupKey(row.business_id, row.scalev_entity_key), row);
  }

  return lookup;
}

function buildVisibleDirectEntityRequests(
  identifierRows: ScalevCatalogIdentifierLookupRow[],
  bundleLineRows: ScalevCatalogBundleLineLookupRow[],
) {
  const requests = new Map<number, { variantIds: Set<number>; productIds: Set<number> }>();

  const ensureRequest = (businessId: number) => {
    if (!requests.has(businessId)) {
      requests.set(businessId, {
        variantIds: new Set<number>(),
        productIds: new Set<number>(),
      });
    }
    return requests.get(businessId)!;
  };

  for (const row of identifierRows) {
    const [entityType, rawId] = String(row.entity_key || '').split(':');
    const entityId = Number(rawId || 0);
    if (!Number.isFinite(entityId) || entityId <= 0) continue;

    if (entityType === 'variant') {
      ensureRequest(row.business_id).variantIds.add(entityId);
    } else if (entityType === 'product') {
      ensureRequest(row.business_id).productIds.add(entityId);
    }
  }

  for (const row of bundleLineRows) {
    const request = ensureRequest(row.business_id);
    if (row.scalev_variant_id != null && Number(row.scalev_variant_id) > 0) {
      request.variantIds.add(Number(row.scalev_variant_id));
    }
    if (row.scalev_product_id != null && Number(row.scalev_product_id) > 0) {
      request.productIds.add(Number(row.scalev_product_id));
    }
  }

  for (const [businessId, request] of Array.from(requests.entries())) {
    if (request.variantIds.size === 0 && request.productIds.size === 0) {
      requests.delete(businessId);
    }
  }

  return requests;
}

export async function buildCatalogResolutionContext(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  businessCodes: string[],
  linesByBusinessCode: Map<string, ScalevOrderLineForWarehouse[]>,
): Promise<CatalogResolutionContext> {
  const catalogBusinesses = await fetchScalevCatalogBusinessesByCodes(svc, workspaceId, businessCodes);
  const catalogBusinessIdByCode = new Map<string, number>();
  for (const business of catalogBusinesses) {
    catalogBusinessIdByCode.set(business.business_code, Number(business.id));
  }

  const identifierRows = await fetchScalevCatalogIdentifiersForBusinesses(
    svc,
    workspaceId,
    catalogBusinesses,
    linesByBusinessCode,
  );
  const bundleLineRows = await fetchScalevCatalogBundleLinesByBusinesses(svc, workspaceId, identifierRows);
  const entityOwners = await fetchScalevCatalogEntityOwnersByBundleLines(svc, workspaceId, bundleLineRows);
  const visibleEntityRequests = buildVisibleDirectEntityRequests(identifierRows, bundleLineRows);
  const directEntities = visibleEntityRequests.size > 0
    ? await fetchVisibleDirectCatalogEntitiesByBusinessRequests(svc, workspaceId, visibleEntityRequests, {
        includeProductsWithVariants: true,
      })
    : [];

  const mappingRequestsByBusinessId = new Map<number, Set<string>>();
  for (const entity of directEntities) {
    if (!mappingRequestsByBusinessId.has(entity.owner_business_id)) {
      mappingRequestsByBusinessId.set(entity.owner_business_id, new Set<string>());
    }
    mappingRequestsByBusinessId.get(entity.owner_business_id)!.add(entity.entity_key);
  }
  for (const ownerRows of entityOwners.variantOwnersById.values()) {
    for (const row of ownerRows) {
      if (!mappingRequestsByBusinessId.has(row.business_id)) {
        mappingRequestsByBusinessId.set(row.business_id, new Set<string>());
      }
      mappingRequestsByBusinessId.get(row.business_id)!.add(row.entity_key);
    }
  }
  for (const ownerRows of entityOwners.productOwnersById.values()) {
    for (const row of ownerRows) {
      if (!mappingRequestsByBusinessId.has(row.business_id)) {
        mappingRequestsByBusinessId.set(row.business_id, new Set<string>());
      }
      mappingRequestsByBusinessId.get(row.business_id)!.add(row.entity_key);
    }
  }

  const canonicalMappings = mappingRequestsByBusinessId.size > 0
    ? await fetchCanonicalCatalogMappingsByRequests(svc, workspaceId, mappingRequestsByBusinessId)
    : [];

  return {
    catalogBusinessIdByCode,
    identifiersByBusinessId: buildCatalogIdentifierLookupMap(identifierRows),
    bundleLinesByBusinessId: buildCatalogBundleLineLookupMap(bundleLineRows),
    directEntitiesByViewerKey: new Map(
      directEntities.map((entity) => [
        buildViewerEntityLookupKey(entity.viewer_business_id, entity.entity_key),
        entity,
      ]),
    ),
    canonicalMappingsByKey: buildCanonicalCatalogMappingLookupMap(canonicalMappings),
    variantOwnersById: entityOwners.variantOwnersById,
    productOwnersById: entityOwners.productOwnersById,
  };
}

function pickPreferredCatalogEntityOwnerRow(
  rows: ScalevCatalogEntityOwnerLookupRow[],
  viewerBusinessId: number,
) {
  if (rows.length === 0) return null;
  return rows.find((row) => Number(row.business_id || 0) === viewerBusinessId)
    || rows[0]
    || null;
}

export function resolveCatalogWarehouseTargetsForLine(args: {
  businessId: number | null;
  line: ScalevOrderLineForWarehouse;
  identifiersByBusinessId: Map<number, Map<string, ScalevCatalogIdentifierLookupRow[]>>;
  bundleLinesByBusinessId: Map<number, Map<string, ScalevCatalogBundleLineLookupRow[]>>;
  directEntitiesByViewerKey: Map<string, VisibleDirectCatalogEntityRow>;
  canonicalMappingsByKey: Map<string, CanonicalCatalogMappingRow>;
  variantOwnersById: Map<number, ScalevCatalogEntityOwnerLookupRow[]>;
  productOwnersById: Map<number, ScalevCatalogEntityOwnerLookupRow[]>;
}): WarehouseCatalogResolvedTarget[] | null {
  if (!args.businessId) return null;

  const identifierMap = args.identifiersByBusinessId.get(args.businessId);
  const bundleLineMap = args.bundleLinesByBusinessId.get(args.businessId);
  if (!identifierMap) return null;

  const candidateMap = new Map<string, { row: ScalevCatalogIdentifierLookupRow; priority: number }>();

  const collectCandidates = (rawValue: string | null | undefined, mode: 'variant_sku' | 'product_name') => {
    const lookupKeys = getScalevIdentifierQueryCandidates(rawValue);
    if (lookupKeys.length === 0) return;

    for (const lookupKey of lookupKeys) {
      for (const identifierRow of identifierMap.get(lookupKey) || []) {
        if (mode === 'variant_sku' && identifierRow.entity_type === 'product') continue;

        const priority = getCatalogIdentifierSourcePriority(identifierRow.source, mode);
        const existing = candidateMap.get(identifierRow.entity_key);
        if (existing && existing.priority >= priority) continue;

        candidateMap.set(identifierRow.entity_key, {
          row: identifierRow,
          priority,
        });
      }
    }
  };

  const resolveDirectTarget = (identifierRow: ScalevCatalogIdentifierLookupRow) => {
    const visibleEntity = args.directEntitiesByViewerKey.get(
      buildViewerEntityLookupKey(args.businessId!, identifierRow.entity_key),
    ) || null;
    const entityId = Number(String(identifierRow.entity_key || '').split(':')[1] || 0);
    const ownerRow = !visibleEntity && identifierRow.entity_type === 'variant' && entityId > 0
      ? pickPreferredCatalogEntityOwnerRow(
          args.variantOwnersById.get(entityId) || [],
          args.businessId!,
        )
      : !visibleEntity && identifierRow.entity_type === 'product' && entityId > 0
        ? pickPreferredCatalogEntityOwnerRow(
            args.productOwnersById.get(entityId) || [],
            args.businessId!,
          )
        : null;
    const resolvedEntityKey = visibleEntity?.entity_key || ownerRow?.entity_key || identifierRow.entity_key;
    const canonicalBusinessId = visibleEntity?.owner_business_id || ownerRow?.business_id || identifierRow.owner_business_id || 0;
    const mappingRow = args.canonicalMappingsByKey.get(
      buildCanonicalMappingLookupKey(canonicalBusinessId, resolvedEntityKey),
    ) || null;
    if (!mappingRow?.warehouse_product_id) return null;

    return [{
      warehouse_product_id: Number(mappingRow.warehouse_product_id),
      quantity_multiplier: 1,
      scalev_label: args.line.product_name,
      note_suffix: mappingRow.business_code
        ? `catalog:${identifierRow.source}:${mappingRow.business_code}`
        : `catalog:${identifierRow.source}`,
      owner_business_code: visibleEntity?.owner_business_code || ownerRow?.business_code || identifierRow.owner_business_code || mappingRow.business_code || null,
      entity: mappingRow.warehouse_products?.entity || null,
      warehouse: mappingRow.warehouse_products?.warehouse || null,
    }] as WarehouseCatalogResolvedTarget[];
  };

  const resolveBundleTargets = (identifierRow: ScalevCatalogIdentifierLookupRow) => {
    if (!bundleLineMap) return null;
    const bundleLines = bundleLineMap.get(identifierRow.entity_key) || [];
    if (bundleLines.length === 0) return null;

    const resolvedTargets: WarehouseCatalogResolvedTarget[] = [];
    for (const bundleLine of bundleLines) {
      const variantKey = bundleLine.scalev_variant_id ? `variant:${bundleLine.scalev_variant_id}` : null;
      const productKey = bundleLine.scalev_product_id ? `product:${bundleLine.scalev_product_id}` : null;
      const visibleEntity = (variantKey
        ? args.directEntitiesByViewerKey.get(buildViewerEntityLookupKey(args.businessId!, variantKey))
        : null) || (productKey
          ? args.directEntitiesByViewerKey.get(buildViewerEntityLookupKey(args.businessId!, productKey))
          : null) || null;
      const ownerRow = !visibleEntity && bundleLine.scalev_variant_id
        ? pickPreferredCatalogEntityOwnerRow(
            args.variantOwnersById.get(Number(bundleLine.scalev_variant_id)) || [],
            args.businessId!,
          )
        : !visibleEntity && bundleLine.scalev_product_id
          ? pickPreferredCatalogEntityOwnerRow(
              args.productOwnersById.get(Number(bundleLine.scalev_product_id)) || [],
              args.businessId!,
            )
          : null;
      const resolvedEntityKey = visibleEntity?.entity_key || ownerRow?.entity_key || variantKey || productKey || '';
      const mappingRow = visibleEntity
        ? args.canonicalMappingsByKey.get(
            buildCanonicalMappingLookupKey(visibleEntity.owner_business_id, resolvedEntityKey),
          ) || null
        : ownerRow
          ? args.canonicalMappingsByKey.get(
              buildCanonicalMappingLookupKey(ownerRow.business_id, resolvedEntityKey),
            ) || null
          : null;

      if (!mappingRow?.warehouse_product_id) {
        return null;
      }

      const componentLabel = bundleLine.scalev_variant_name
        || bundleLine.scalev_variant_product_name
        || args.line.product_name;

      resolvedTargets.push({
        warehouse_product_id: Number(mappingRow.warehouse_product_id),
        quantity_multiplier: Number(bundleLine.quantity || 0) || 1,
        scalev_label: `${args.line.product_name} -> ${componentLabel}`,
        note_suffix: mappingRow.business_code && mappingRow.business_id !== args.businessId
          ? `catalog:${identifierRow.source}:${mappingRow.business_code}`
          : `catalog:${identifierRow.source}`,
        owner_business_code: visibleEntity?.owner_business_code || ownerRow?.business_code || mappingRow.business_code || null,
        entity: mappingRow.warehouse_products?.entity || null,
        warehouse: mappingRow.warehouse_products?.warehouse || null,
      });
    }

    return resolvedTargets;
  };

  collectCandidates(args.line.variant_sku, 'variant_sku');
  collectCandidates(args.line.product_name, 'product_name');

  const ranked = Array.from(candidateMap.values()).sort((left, right) => right.priority - left.priority);
  for (const candidate of ranked) {
    if (candidate.row.entity_type === 'bundle') {
      const bundleTargets = resolveBundleTargets(candidate.row);
      if (bundleTargets && bundleTargets.length > 0) {
        return bundleTargets;
      }
      continue;
    }

    const directTargets = resolveDirectTarget(candidate.row);
    if (directTargets && directTargets.length > 0) {
      return directTargets;
    }
  }

  return null;
}
