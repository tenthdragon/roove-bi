// Resolve targets without posting movements. Ledger actions retain authorization and writes.
import type { createServiceSupabase } from './supabase-server';
import type { ScalevOrderWarehouseSnapshot, ScalevOrderLineForWarehouse } from './warehouse-daily-orders-internal';
import type {
  ResolvedWarehouseTarget, WarehouseBusinessTargetRow, WarehouseScalevMappingRow, ResolvedScalevOrderWarehouseContext,
} from './warehouse-catalog-types';
import { normalizeScalevRuntimeIdentifier } from './warehouse-catalog-identifiers';
import { fetchBusinessMappingsByCodes, fetchScalevMappingsByProductNames } from './warehouse-catalog-reads-internal';
import { buildCatalogResolutionContext, resolveCatalogWarehouseTargetsForLine } from './warehouse-catalog-internal';
import {
  fetchWarehouseBusinessDirectoryRows,
  fetchWarehouseOriginRegistryRows,
  cleanWarehouseDomainText,
  extractScalevOrderBusinessNameRaw,
  resolveWarehouseBusinessCode,
  extractScalevOrderOriginBusinessNameRaw,
  extractScalevOrderOriginRaw,
  resolveWarehouseOrigin,
  type WarehouseBusinessDirectoryRow,
} from './warehouse-domain-helpers';
import { constrainCanonicalTargetsToWorkspace } from './warehouse-item-resolution';
import { normalizeBusinessTargetWarehouse } from './warehouse-mapping-targets';

type WarehouseBusinessTargetLike = {
  deduct_entity: string;
  deduct_warehouse: string | null;
};

export function formatBusinessTargetLabel(target: WarehouseBusinessTargetLike) {
  return `${target.deduct_entity} • ${normalizeBusinessTargetWarehouse(target.deduct_warehouse)}`;
}

function pickPrimaryBusinessTarget(
  mappings: WarehouseBusinessTargetRow[],
): WarehouseBusinessTargetRow | null {
  if (mappings.length === 0) return null;
  return mappings.find((mapping) => Boolean(mapping.is_primary))
    || mappings[0]
    || null;
}

export function formatBusinessTargetSummary(mappings: WarehouseBusinessTargetLike[]) {
  if (mappings.length === 0) return '-';
  const uniqueLabels = Array.from(new Set(
    mappings.map((mapping) => formatBusinessTargetLabel(mapping)),
  ));
  return uniqueLabels.length === 1
    ? uniqueLabels[0]
    : uniqueLabels.join(', ');
}

function buildAllowedWarehouseTargetSet(mappings: WarehouseBusinessTargetRow[]) {
  return new Set(
    mappings.map((mapping) => (
      `${mapping.deduct_entity}|${normalizeBusinessTargetWarehouse(mapping.deduct_warehouse)}`
    )),
  );
}

function groupBusinessMappingsByCode(mappings: WarehouseBusinessTargetRow[]) {
  const byCode = new Map<string, WarehouseBusinessTargetRow[]>();
  for (const mapping of mappings) {
    if (!byCode.has(mapping.business_code)) byCode.set(mapping.business_code, []);
    byCode.get(mapping.business_code)!.push(mapping);
  }

  for (const [businessCode, rows] of Array.from(byCode.entries())) {
    byCode.set(businessCode, rows.sort((left, right) => {
      if (Boolean(left.is_primary) !== Boolean(right.is_primary)) return left.is_primary ? -1 : 1;
      return Number(left.id || 0) - Number(right.id || 0);
    }));
  }

  return byCode;
}

function isWarehouseTargetAllowed(
  entity: string | null | undefined,
  warehouse: string | null | undefined,
  mappings: WarehouseBusinessTargetRow[],
) {
  if (mappings.length === 0) return false;
  return buildAllowedWarehouseTargetSet(mappings).has(
    `${entity || ''}|${normalizeBusinessTargetWarehouse(warehouse)}`,
  );
}

function aggregateTargetsByProduct(targets: ResolvedWarehouseTarget[]) {
  const grouped = new Map<number, number>();
  for (const target of targets) {
    grouped.set(
      target.warehouse_product_id,
      (grouped.get(target.warehouse_product_id) || 0) + Number(target.quantity || 0),
    );
  }
  return grouped;
}

async function resolveScalevOrderWarehouseContext(
  svc: ReturnType<typeof createServiceSupabase>,
  order: ScalevOrderWarehouseSnapshot,
  workspaceId: string,
): Promise<ResolvedScalevOrderWarehouseContext> {
  const [businessDirectoryRows, originRegistryRows] = await Promise.all([
    fetchWarehouseBusinessDirectoryRows(svc, workspaceId),
    fetchWarehouseOriginRegistryRows(svc, workspaceId),
  ]);

  const rawBusinessName = cleanWarehouseDomainText(order.business_name_raw)
    || extractScalevOrderBusinessNameRaw(order.raw_data, order.business_code)
    || cleanWarehouseDomainText(order.business_code)
    || null;
  const sellerResolution = resolveWarehouseBusinessCode({
    rawValue: rawBusinessName,
    fallbackBusinessCode: cleanWarehouseDomainText(order.seller_business_code) || cleanWarehouseDomainText(order.business_code) || null,
    directoryRows: businessDirectoryRows,
  });

  const rawOriginBusinessName = cleanWarehouseDomainText(order.origin_business_name_raw)
    || extractScalevOrderOriginBusinessNameRaw(order.raw_data)
    || null;
  const originOperatorResolution = resolveWarehouseBusinessCode({
    rawValue: rawOriginBusinessName,
    fallbackBusinessCode: cleanWarehouseDomainText(order.origin_operator_business_code) || null,
    directoryRows: businessDirectoryRows,
  });

  const rawOriginName = cleanWarehouseDomainText(order.origin_raw)
    || extractScalevOrderOriginRaw(order.raw_data)
    || null;
  const originRegistryMatch = resolveWarehouseOrigin({
    rawOriginBusinessName: rawOriginBusinessName,
    rawOriginName: rawOriginName,
    registryRows: originRegistryRows,
  });

  return {
    seller_business_code: sellerResolution.business_code,
    seller_source: sellerResolution.source,
    origin_operator_business_code: originRegistryMatch.operator_business_code
      || originOperatorResolution.business_code
      || null,
    origin_registry_id: originRegistryMatch.id || order.origin_registry_id || null,
    internal_warehouse_code: cleanWarehouseDomainText(originRegistryMatch.internal_warehouse_code) || null,
    raw_business_name: rawBusinessName,
    raw_origin_business_name: rawOriginBusinessName,
    raw_origin_name: rawOriginName,
  };
}

async function resolveScalevLineOwnerBusinessCode(
  svc: ReturnType<typeof createServiceSupabase>,
  line: ScalevOrderLineForWarehouse,
  fallbackOwnerBusinessCode?: string | null,
  businessDirectoryRows?: WarehouseBusinessDirectoryRow[],
  workspaceId: string = '',
) {
  const rawOwner = cleanWarehouseDomainText(line.item_owner_raw);
  if (line.stock_owner_business_code) {
    return {
      owner_business_code: cleanWarehouseDomainText(line.stock_owner_business_code),
      source: 'order_line' as const,
      raw_owner: rawOwner,
    };
  }

  const rows = businessDirectoryRows || await fetchWarehouseBusinessDirectoryRows(svc, workspaceId);
  const resolution = resolveWarehouseBusinessCode({
    rawValue: rawOwner,
    fallbackBusinessCode: rawOwner ? null : cleanWarehouseDomainText(fallbackOwnerBusinessCode) || null,
    directoryRows: rows,
  });

  return {
    owner_business_code: resolution.business_code,
    source: resolution.source === 'none'
      ? ('none' as const)
      : resolution.source === 'directory'
        ? ('directory' as const)
        : ('catalog_fallback' as const),
    raw_owner: rawOwner,
  };
}

export async function getScalevOrderWarehouseLines(
  svc: ReturnType<typeof createServiceSupabase>,
  scalevOrderDbId: number,
  workspaceId: string,
) {
  const { data, error } = await svc
    .from('scalev_order_lines')
    .select('product_name, quantity, variant_sku, item_name_raw, item_owner_raw, stock_owner_business_code')
    .eq('workspace_id', workspaceId)
    .eq('scalev_order_id', scalevOrderDbId)
    .order('id');
  if (error) throw error;

  return (data || [])
    .filter((line) => line.product_name && Number(line.quantity) > 0)
    .map((line) => ({
      product_name: line.product_name,
      quantity: Number(line.quantity),
      variant_sku: line.variant_sku || null,
      item_name_raw: line.item_name_raw || line.product_name || null,
      item_owner_raw: line.item_owner_raw || null,
      stock_owner_business_code: line.stock_owner_business_code || null,
    })) as ScalevOrderLineForWarehouse[];
}

function extractRooveLegacyVariantToken(value: string | null | undefined) {
  const tokens = normalizeScalevRuntimeIdentifier(value)
    .split(' ')
    .map(token => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;

  const rooveIndex = tokens.indexOf('roove');
  if (rooveIndex === -1) return null;
  if (!tokens.includes('sc') && !tokens.includes('sachet')) return null;

  for (const token of tokens.slice(rooveIndex + 1)) {
    if (!token) continue;
    if (/^\d+$/.test(token)) continue;
    if (token === 'sc' || token === 'sachet' || token === 'box') continue;
    return token;
  }

  return null;
}

export function isSuspiciousLegacyScalevTarget(args: {
  scalevProductName: string;
  mapping: WarehouseScalevMappingRow | null | undefined;
  deductEntity?: string | null;
  deductWarehouse?: string | null;
  allowedTargets?: WarehouseBusinessTargetRow[] | null;
}) {
  const target = args.mapping?.warehouse_products;
  if (!target) return false;

  if (args.allowedTargets && args.allowedTargets.length > 0) {
    if (!isWarehouseTargetAllowed(target.entity, target.warehouse, args.allowedTargets)) {
      return true;
    }
  } else if (args.deductEntity && target.entity && target.entity !== args.deductEntity) {
    return true;
  }

  if (!args.allowedTargets?.length && args.deductWarehouse && target.warehouse && target.warehouse !== args.deductWarehouse) {
    return true;
  }

  const sourceVariant = extractRooveLegacyVariantToken(args.scalevProductName);
  if (!sourceVariant) return false;

  const targetVariants = new Set(
    [target.name, ...(target.scalev_product_names || [])]
      .map(extractRooveLegacyVariantToken)
      .filter((value): value is string => Boolean(value)),
  );

  if (targetVariants.size === 0) return true;
  return !targetVariants.has(sourceVariant);
}

export async function resolveWarehouseTargetsForOrder(
  svc: ReturnType<typeof createServiceSupabase>,
  order: ScalevOrderWarehouseSnapshot,
  workspaceId: string,
) {
  const productLines = await getScalevOrderWarehouseLines(svc, order.id, workspaceId);
  const orderContext = await resolveScalevOrderWarehouseContext(svc, order, workspaceId);
  const mappingBusinessCode = cleanWarehouseDomainText(orderContext.seller_business_code)
    || cleanWarehouseDomainText(order.business_code)
    || null;
  const mappingRows = mappingBusinessCode
    ? await fetchBusinessMappingsByCodes(svc, workspaceId, [mappingBusinessCode])
    : [];
  const mappingGroups = groupBusinessMappingsByCode(mappingRows);
  const mappings = mappingBusinessCode
    ? (mappingGroups.get(mappingBusinessCode) || [])
    : [];
  const primaryBusinessMapping = pickPrimaryBusinessTarget(mappings);
  const catalogBusinessCode = cleanWarehouseDomainText(orderContext.seller_business_code)
    || cleanWarehouseDomainText(order.business_code)
    || null;

  if (!catalogBusinessCode && !primaryBusinessMapping) {
    return {
      productLines,
      targets: [] as ResolvedWarehouseTarget[],
      desiredByProduct: new Map<number, number>(),
      unmappedProducts: productLines.map(line => line.product_name),
      skippedIgnored: 0,
      mapping: null,
      allowedMappings: [] as Array<{ deduct_entity: string; deduct_warehouse: string }>,
    };
  }

  const businessDirectoryRows = await fetchWarehouseBusinessDirectoryRows(svc, workspaceId);
  const linesByBusinessCode = new Map<string, ScalevOrderLineForWarehouse[]>();
  if (catalogBusinessCode) {
    linesByBusinessCode.set(catalogBusinessCode, productLines);
  }

  const context = await buildCatalogResolutionContext(
    svc,
    workspaceId,
    catalogBusinessCode ? [catalogBusinessCode] : [],
    linesByBusinessCode,
  );
  const catalogBusinessId = catalogBusinessCode
    ? (context.catalogBusinessIdByCode.get(catalogBusinessCode) || null)
    : null;
  const scalevMappings = await fetchScalevMappingsByProductNames(
    svc,
    workspaceId,
    Array.from(new Set(productLines.map(line => line.product_name))),
  );
  const scalevMappingByName = new Map<string, WarehouseScalevMappingRow>();
  for (const scalevMapping of scalevMappings) {
    scalevMappingByName.set(scalevMapping.scalev_product_name, scalevMapping);
  }

  const targets: ResolvedWarehouseTarget[] = [];
  const unmappedProducts: string[] = [];
  let skippedIgnored = 0;
  const allowedMappings = new Map<string, { deduct_entity: string; deduct_warehouse: string }>();

  for (const line of productLines) {
    const catalogTargets = resolveCatalogWarehouseTargetsForLine({
      businessId: catalogBusinessId,
      line,
      identifiersByBusinessId: context.identifiersByBusinessId,
      bundleLinesByBusinessId: context.bundleLinesByBusinessId,
      directEntitiesByViewerKey: context.directEntitiesByViewerKey,
      canonicalMappingsByKey: context.canonicalMappingsByKey,
      variantOwnersById: context.variantOwnersById,
      productOwnersById: context.productOwnersById,
    });
    const scalevMapping = scalevMappingByName.get(line.product_name);

    if ((!catalogTargets || catalogTargets.length === 0) && scalevMapping?.is_ignored) {
      skippedIgnored++;
      continue;
    }

    let matchedTargets = 0;
    const targetNoteBase = mappingBusinessCode && mappings.length > 0
      ? `${mappingBusinessCode}\u2192${formatBusinessTargetSummary(mappings)}`
      : catalogBusinessCode
        ? `${catalogBusinessCode}\u2192${orderContext.internal_warehouse_code || '-'}`
        : `${order.business_code || '-'}\u2192-`;

    for (const catalogTarget of catalogTargets || []) {
      const ownerResolution = await resolveScalevLineOwnerBusinessCode(
        svc,
        line,
        catalogTarget.owner_business_code,
        businessDirectoryRows,
        workspaceId,
      );
      const ownerBusinessCode = cleanWarehouseDomainText(ownerResolution.owner_business_code);
      const targetEntity = cleanWarehouseDomainText(catalogTarget.entity);
      const targetWarehouse = cleanWarehouseDomainText(catalogTarget.warehouse);
      const ownerSourceLabel = ownerResolution.source === 'order_line'
        ? 'owner-line'
        : ownerResolution.source === 'directory'
          ? 'owner-directory'
          : ownerResolution.source === 'catalog_fallback'
            ? 'owner-catalog-fallback'
            : 'owner-missing';

      if (orderContext.internal_warehouse_code) {
        if (!ownerBusinessCode) continue;
        if (targetEntity && targetEntity !== ownerBusinessCode) continue;
        if (targetWarehouse && targetWarehouse !== orderContext.internal_warehouse_code) continue;

        matchedTargets += 1;
        allowedMappings.set(
          `${ownerBusinessCode}|${orderContext.internal_warehouse_code}`,
          {
            deduct_entity: ownerBusinessCode,
            deduct_warehouse: orderContext.internal_warehouse_code,
          },
        );

        targets.push({
          warehouse_product_id: Number(catalogTarget.warehouse_product_id),
          scalev_product_name: catalogTarget.scalev_label,
          quantity: Number(line.quantity) * Number(catalogTarget.quantity_multiplier || 1),
          note_context: `${catalogBusinessCode}\u2192${ownerBusinessCode}@${orderContext.origin_operator_business_code || '-'}:${orderContext.internal_warehouse_code} via ${catalogTarget.note_suffix} [${ownerSourceLabel}]`,
          owner_business_code: ownerBusinessCode,
        });
        continue;
      }

      if (!targetEntity || !isWarehouseTargetAllowed(targetEntity, targetWarehouse, mappings)) {
        continue;
      }

      matchedTargets += 1;
      allowedMappings.set(
        `${targetEntity}|${targetWarehouse || 'BTN'}`,
        {
          deduct_entity: targetEntity,
          deduct_warehouse: targetWarehouse || 'BTN',
        },
      );

      targets.push({
        warehouse_product_id: Number(catalogTarget.warehouse_product_id),
        scalev_product_name: catalogTarget.scalev_label,
        quantity: Number(line.quantity) * Number(catalogTarget.quantity_multiplier || 1),
        note_context: `${targetNoteBase} via ${catalogTarget.note_suffix} [${ownerSourceLabel}]`,
        owner_business_code: targetEntity,
      });
    }

    if (catalogTargets && catalogTargets.length > 0) {
      // Keep eligible components but flag the whole line for review when a
      // warehouse/owner restriction excluded any part of the bundle.
      if (matchedTargets !== catalogTargets.length) unmappedProducts.push(line.product_name);
      continue;
    }

    let targetProductId: number | null = null;
    let deductQty = Number(line.quantity);
    let targetNote = targetNoteBase;

    if (
      scalevMapping?.warehouse_product_id
      && !isSuspiciousLegacyScalevTarget({
        scalevProductName: line.product_name,
        mapping: scalevMapping,
        allowedTargets: mappings.length > 0 ? mappings : null,
        deductEntity: primaryBusinessMapping?.deduct_entity || null,
        deductWarehouse: primaryBusinessMapping?.deduct_warehouse || orderContext.internal_warehouse_code || 'BTN',
      })
    ) {
      targetProductId = Number(scalevMapping.warehouse_product_id);
      deductQty = Number(line.quantity) * Number(scalevMapping.deduct_qty_multiplier || 1);
      targetNote = `${targetNoteBase} via legacy`;
    } else {
      for (const allowedMapping of mappings) {
        const { data: whProducts, error: whProductsErr } = await svc
          .rpc('warehouse_find_product_for_deduction', {
            p_scalev_name: line.product_name,
            p_entity: allowedMapping.deduct_entity,
            p_warehouse: allowedMapping.deduct_warehouse || 'BTN',
          });
        if (whProductsErr) throw whProductsErr;
        if (whProducts && whProducts.length > 0) {
          targetProductId = Number(whProducts[0].id);
          targetNote = `${targetNoteBase} via fallback:${allowedMapping.deduct_entity}`;
          break;
        }
      }
    }

    if (targetProductId == null) {
      unmappedProducts.push(line.product_name);
      continue;
    }

    if (primaryBusinessMapping) {
      allowedMappings.set(
        `${primaryBusinessMapping.deduct_entity}|${primaryBusinessMapping.deduct_warehouse || 'BTN'}`,
        {
          deduct_entity: primaryBusinessMapping.deduct_entity,
          deduct_warehouse: primaryBusinessMapping.deduct_warehouse || 'BTN',
        },
      );
    }
    targets.push({
      warehouse_product_id: targetProductId,
      scalev_product_name: line.product_name,
      quantity: deductQty,
      note_context: targetNote,
      owner_business_code: primaryBusinessMapping?.deduct_entity || null,
    });
  }

  const allowedMappingsList = Array.from(allowedMappings.values());
  const targetProductIds = Array.from(new Set(
    targets
      .map((target) => Number(target.warehouse_product_id || 0))
      .filter((productId) => Number.isFinite(productId) && productId > 0),
  ));
  const { data: targetProductRows, error: targetProductError } = targetProductIds.length > 0
    ? await svc
        .from('warehouse_products')
        .select('id, owner_workspace_id, is_active')
        .in('id', targetProductIds)
    : { data: [], error: null };
  if (targetProductError) throw targetProductError;

  const {
    validTargets,
    rejectedProductNames,
  } = constrainCanonicalTargetsToWorkspace(
    targets,
    targetProductRows || [],
    workspaceId,
  );
  const finalUnmappedProducts = Array.from(new Set([
    ...unmappedProducts,
    ...rejectedProductNames,
  ]));
  const derivedMapping = allowedMappingsList[0]
    ? {
        deduct_entity: allowedMappingsList[0].deduct_entity,
        deduct_warehouse: allowedMappingsList[0].deduct_warehouse,
      }
    : null;

  return {
    productLines,
    targets: validTargets,
    desiredByProduct: aggregateTargetsByProduct(validTargets),
    unmappedProducts: finalUnmappedProducts,
    skippedIgnored,
    mapping: derivedMapping
      ? {
          deduct_entity: derivedMapping.deduct_entity,
          deduct_warehouse: derivedMapping.deduct_warehouse || orderContext.internal_warehouse_code || primaryBusinessMapping?.deduct_warehouse || 'BTN',
        }
      : primaryBusinessMapping
        ? {
            deduct_entity: primaryBusinessMapping.deduct_entity,
            deduct_warehouse: primaryBusinessMapping.deduct_warehouse || orderContext.internal_warehouse_code || 'BTN',
          }
        : null,
    allowedMappings: allowedMappingsList.length > 0
      ? allowedMappingsList
      : mappings.map((row) => ({
          deduct_entity: row.deduct_entity,
          deduct_warehouse: row.deduct_warehouse || 'BTN',
        })),
  };
}
