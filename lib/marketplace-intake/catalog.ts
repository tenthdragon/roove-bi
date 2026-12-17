import type { MarketplaceIntakeSourceConfig } from '../marketplace-intake-sources';
import { createServiceSupabase } from '../service-supabase';
import { isMissingTableError, getMissingSchemaMessage } from './schema';
import type {
  BusinessRow,
  BundleIdentifierRow,
  BundleCatalogRow,
  ManualMemoryRow,
  SkuAliasRuleRow,
} from './types';
import { normalizeIdentifier } from './values';

export async function loadBusinessForSource(source: MarketplaceIntakeSourceConfig, workspaceId: string): Promise<BusinessRow> {
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('scalev_webhook_businesses')
    .select('id, business_code, business_name, api_key, is_active')
    .eq('workspace_id', workspaceId)
    .eq('business_code', source.businessCode)
    .maybeSingle();

  if (error) {
    if (isMissingTableError(error)) throw new Error(getMissingSchemaMessage());
    throw error;
  }
  if (!data) {
    throw new Error(`Business ${source.businessCode} tidak ditemukan di konfigurasi Scalev.`);
  }

  return data as BusinessRow;
}

export async function loadBundleIdentifierLookup(workspaceId: string, businessId: number, normalizedIdentifiers: string[]) {
  const svc = createServiceSupabase();
  if (normalizedIdentifiers.length === 0) return new Map<string, BundleIdentifierRow[]>();

  const { data, error } = await svc
    .from('scalev_catalog_identifiers')
    .select(`
      business_id,
      entity_type,
      entity_key,
      entity_label,
      scalev_bundle_id,
      identifier,
      identifier_normalized,
      source
    `)
    .eq('workspace_id', workspaceId)
    .eq('business_id', businessId)
    .eq('entity_type', 'bundle')
    .eq('source', 'bundle.custom_id')
    .in('identifier_normalized', normalizedIdentifiers);

  if (error) {
    if (isMissingTableError(error)) throw new Error(getMissingSchemaMessage());
    throw error;
  }

  const lookup = new Map<string, BundleIdentifierRow[]>();
  for (const row of (data || []) as BundleIdentifierRow[]) {
    const key = normalizeIdentifier(row.identifier_normalized || row.identifier);
    if (!key) continue;
    if (!lookup.has(key)) lookup.set(key, []);
    lookup.get(key)!.push(row);
  }
  return lookup;
}

export async function loadBundleCatalog(workspaceId: string, businessId: number): Promise<BundleCatalogRow[]> {
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('scalev_catalog_bundles')
    .select('business_id, scalev_bundle_id, name, public_name, display, custom_id')
    .eq('workspace_id', workspaceId)
    .eq('business_id', businessId)
    .order('scalev_bundle_id', { ascending: true });

  if (error) {
    if (isMissingTableError(error)) throw new Error(getMissingSchemaMessage());
    throw error;
  }

  return (data || []) as BundleCatalogRow[];
}

export async function loadManualMemoryMap(
  workspaceId: string,
  businessId: number,
  source: MarketplaceIntakeSourceConfig,
): Promise<Map<string, ManualMemoryRow>> {
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('marketplace_intake_manual_memory')
    .select(`
      id,
      source_key,
      business_code,
      match_signature,
      target_entity_key,
      target_entity_label,
      target_custom_id,
      scalev_bundle_id,
      mapped_store_name,
      usage_count,
      is_active
    `)
    .eq('workspace_id', workspaceId)
    .eq('source_key', source.sourceKey)
    .eq('business_id', businessId)
    .eq('is_active', true);

  if (error) {
    if (isMissingTableError(error)) return new Map<string, ManualMemoryRow>();
    throw error;
  }

  const map = new Map<string, ManualMemoryRow>();
  for (const row of (data || []) as ManualMemoryRow[]) {
    map.set(String(row.match_signature || ''), row);
  }
  return map;
}

export async function loadSkuAliasRules(
  workspaceId: string,
  source: MarketplaceIntakeSourceConfig,
  business: BusinessRow,
): Promise<SkuAliasRuleRow[]> {
  const svc = createServiceSupabase();
  const { data, error } = await svc
    .from('marketplace_intake_sku_aliases')
    .select(`
      id,
      source_key,
      business_code,
      platform,
      raw_platform_sku_id,
      raw_seller_sku,
      raw_product_name,
      raw_variation,
      normalized_sku,
      reason,
      is_active
    `)
    .eq('workspace_id', workspaceId)
    .eq('source_key', source.sourceKey)
    .eq('business_code', business.business_code)
    .eq('platform', source.platform)
    .eq('is_active', true)
    .order('id', { ascending: true });

  if (error) {
    if (isMissingTableError(error)) return [];
    throw error;
  }

  return (data || []) as SkuAliasRuleRow[];
}
