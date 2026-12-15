import type {
  CanonicalCatalogMappingRow, ScalevVisibilityKind, VisibleDirectCatalogEntityRow,
} from './scalev-visible-entity-helpers';

export interface ResolvedWarehouseTarget {
  warehouse_product_id: number;
  scalev_product_name: string;
  quantity: number;
  note_context: string;
  owner_business_code?: string | null;
}

export interface WarehouseBusinessTargetRow {
  id?: number;
  business_code: string;
  deduct_entity: string;
  deduct_warehouse: string | null;
  is_active?: boolean | null;
  is_primary?: boolean | null;
  notes?: string | null;
}

export interface WarehouseScalevMappingRow {
  scalev_product_name: string;
  warehouse_product_id: number | null;
  deduct_qty_multiplier: number | null;
  is_ignored: boolean | null;
  warehouse_products?: {
    id: number;
    name: string | null;
    entity: string | null;
    warehouse: string | null;
    scalev_product_names?: string[] | null;
  } | null;
}

export interface ScalevCatalogBusinessLookupRow {
  id: number;
  business_code: string;
}

export interface ScalevCatalogIdentifierLookupRow {
  business_id: number;
  identifier: string;
  identifier_normalized: string;
  entity_key: string;
  entity_type: 'product' | 'variant' | 'bundle';
  source: string;
  visibility_kind: ScalevVisibilityKind;
  owner_business_id: number;
  owner_business_code: string;
  processor_business_id: number;
  processor_business_code: string;
}

export interface ScalevCatalogBundleLineLookupRow {
  business_id: number;
  scalev_bundle_id: number;
  scalev_bundle_line_key: string;
  quantity: number;
  scalev_product_id: number | null;
  scalev_variant_id: number | null;
  scalev_variant_unique_id: string | null;
  scalev_variant_uuid: string | null;
  scalev_variant_sku: string | null;
  scalev_variant_name: string | null;
  scalev_variant_product_name: string | null;
}

export interface ScalevCatalogEntityOwnerLookupRow {
  business_id: number;
  business_code: string;
  scalev_product_id: number;
  scalev_variant_id: number | null;
  entity_key: string;
}

export interface ScalevCatalogEntityOwnerLookups {
  variantOwnersById: Map<number, ScalevCatalogEntityOwnerLookupRow[]>;
  productOwnersById: Map<number, ScalevCatalogEntityOwnerLookupRow[]>;
}

export interface WarehouseCatalogResolvedTarget {
  warehouse_product_id: number;
  quantity_multiplier: number;
  scalev_label: string;
  note_suffix: string;
  owner_business_code: string | null;
  entity?: string | null;
  warehouse?: string | null;
}

export interface CatalogResolutionContext {
  catalogBusinessIdByCode: Map<string, number>;
  identifiersByBusinessId: Map<number, Map<string, ScalevCatalogIdentifierLookupRow[]>>;
  bundleLinesByBusinessId: Map<number, Map<string, ScalevCatalogBundleLineLookupRow[]>>;
  directEntitiesByViewerKey: Map<string, VisibleDirectCatalogEntityRow>;
  canonicalMappingsByKey: Map<string, CanonicalCatalogMappingRow>;
  variantOwnersById: Map<number, ScalevCatalogEntityOwnerLookupRow[]>;
  productOwnersById: Map<number, ScalevCatalogEntityOwnerLookupRow[]>;
}

export interface ResolvedScalevOrderWarehouseContext {
  seller_business_code: string | null;
  seller_source: 'directory' | 'fallback_code' | 'none';
  origin_operator_business_code: string | null;
  origin_registry_id: number | null;
  internal_warehouse_code: string | null;
  raw_business_name: string | null;
  raw_origin_business_name: string | null;
  raw_origin_name: string | null;
}
