import { fetchStoreList } from '../scalev-api';
import type { createServiceSupabase } from '../service-supabase';
import { describeUnknownError } from './errors';
import { SCALEV_BASE_URL, MARKETPLACE_API_SOURCE } from './settings';
import type {
  CanonicalOrder,
  CatalogIdentifierRow,
  ImportContext,
  StoreChannelRow,
  BusinessRow,
  ExistingOrderRow,
  ProductMappingRow,
  LiveStore,
  BundleDetailRow,
  LocationRow,
  CatalogVariantRow,
  CanonicalLine,
  ResolvedLine,
  ResolvedStore,
} from './types';
import { normalizeIdentifier, normalizeLoose, cleanText } from './values';

function brandTokensForOrder(order: CanonicalOrder): string[] {
  const text = [
    order.rawMeta.WarehouseName,
    order.rawMeta.StoreName,
    ...order.lines.map((line) => line.sku || ''),
    ...order.lines.map((line) => line.productName),
  ].join(' ');
  const normalized = normalizeIdentifier(text);
  const tokens = new Set<string>();
  if (normalized.includes('purvu')) tokens.add('purvu');
  if (normalized.includes('secret')) tokens.add('secret');
  if (normalized.includes('roove')) tokens.add('roove');
  if (normalized.includes('osgard')) tokens.add('osgard');
  if (normalized.includes('globite')) tokens.add('globite');
  if (normalized.includes('pluve')) tokens.add('pluve');
  if (normalized.includes('drhyun') || normalized.includes('dr hyun')) tokens.add('drhyun');
  if (normalized.includes('calmara')) tokens.add('calmara');
  if (normalized.includes('almona')) tokens.add('almona');
  if (normalized.includes('yuv')) tokens.add('yuv');
  if (normalized.includes('veminine')) tokens.add('veminine');
  if (normalized.includes('orelif')) tokens.add('orelif');
  return Array.from(tokens);
}

function getIdentifierSourcePriority(source: string, mode: 'variant_sku' | 'product_name'): number {
  if (mode === 'variant_sku') {
    if (source === 'variant.unique_id') return 100;
    if (source === 'bundle.price_option_unique_id') return 96;
    if (source === 'bundle.price_option_slug') return 94;
    if (source === 'bundle.custom_id') return 92;
    if (source === 'variant.sku') return 90;
    if (source === 'variant.uuid') return 80;
    return 20;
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

function buildIdentifierLookupMap(rows: CatalogIdentifierRow[]): Map<number, Map<string, CatalogIdentifierRow[]>> {
  const byBusinessId = new Map<number, Map<string, CatalogIdentifierRow[]>>();

  for (const row of rows) {
    if (!byBusinessId.has(row.business_id)) {
      byBusinessId.set(row.business_id, new Map<string, CatalogIdentifierRow[]>());
    }
    const identifierMap = byBusinessId.get(row.business_id)!;
    const keys = Array.from(new Set([
      row.identifier_normalized,
      normalizeIdentifier(row.identifier),
    ].filter(Boolean)));

    for (const key of keys) {
      if (!identifierMap.has(key)) identifierMap.set(key, []);
      identifierMap.get(key)!.push(row);
    }
  }

  return byBusinessId;
}

export async function loadImportContext(
  svc: ReturnType<typeof createServiceSupabase>,
  workspaceId: string,
  orders: CanonicalOrder[],
): Promise<ImportContext> {
  const identifierCandidates = Array.from(new Set(
    orders.flatMap((order) => order.lines.flatMap((line) => [
      normalizeIdentifier(line.sku),
      normalizeIdentifier(line.productName),
      normalizeIdentifier(line.variation),
    ])).filter(Boolean),
  ));

  const externalIds = orders.map((order) => order.externalId);

  const [businessesRes, identifiersRes, existingRes, productMappingsRes] = await Promise.all([
    svc
      .from('scalev_webhook_businesses')
      .select('id, business_code, business_name, api_key, tax_rate_name')
      .eq('workspace_id', workspaceId)
      .eq('is_active', true)
      .not('api_key', 'is', null),
    identifierCandidates.length > 0
      ? svc
          .from('scalev_catalog_identifiers')
          .select(`
            business_id,
            business_code,
            entity_type,
            entity_key,
            entity_label,
            scalev_product_id,
            scalev_variant_id,
            scalev_bundle_id,
            identifier,
            identifier_normalized,
            source
          `)
          .eq('workspace_id', workspaceId)
          .in('identifier_normalized', identifierCandidates)
      : Promise.resolve({ data: [], error: null }),
    externalIds.length > 0
      ? svc
          .from('scalev_orders')
          .select('id, order_id, external_id, source, business_code, store_name')
          .eq('workspace_id', workspaceId)
          .in('external_id', externalIds)
      : Promise.resolve({ data: [], error: null }),
    svc
      .from('product_mapping')
      .select('sku, product_name, cogs, brand, product_type')
      .eq('workspace_id', workspaceId),
  ]);

  let storesData: StoreChannelRow[] | null = null;
  let storesError: any = null;
  {
    const fullStoresRes = await svc
      .from('scalev_store_channels')
      .select('id, business_id, store_name, store_type, channel_override, scalev_store_id, store_unique_id')
      .eq('workspace_id', workspaceId)
      .eq('is_active', true)
      .eq('store_type', 'marketplace');

    if (fullStoresRes.error) {
      const legacyStoresRes = await svc
        .from('scalev_store_channels')
        .select('id, business_id, store_name, store_type, channel_override')
        .eq('workspace_id', workspaceId)
        .eq('is_active', true)
        .eq('store_type', 'marketplace');

      storesError = legacyStoresRes.error;
      storesData = (legacyStoresRes.data || []).map((row: any) => ({
        ...row,
        scalev_store_id: null,
        store_unique_id: null,
      })) as StoreChannelRow[];
    } else {
      storesData = (fullStoresRes.data || []) as StoreChannelRow[];
    }
  }

  if (businessesRes.error) throw businessesRes.error;
  if (storesError) throw storesError;
  if (identifiersRes.error) throw identifiersRes.error;
  if (existingRes.error) throw existingRes.error;
  if (productMappingsRes.error) throw productMappingsRes.error;

  const businesses = (businessesRes.data || []) as BusinessRow[];
  const stores = (storesData || []) as StoreChannelRow[];
  const identifiers = (identifiersRes.data || []) as CatalogIdentifierRow[];
  const existingOrders = (existingRes.data || []) as ExistingOrderRow[];
  const productMappings = (productMappingsRes.data || []) as ProductMappingRow[];

  const storesByBusinessId = new Map<number, StoreChannelRow[]>();
  for (const store of stores) {
    if (!storesByBusinessId.has(store.business_id)) storesByBusinessId.set(store.business_id, []);
    storesByBusinessId.get(store.business_id)!.push(store);
  }

  const existingByExternalId = new Map<string, ExistingOrderRow>();
  for (const row of existingOrders) {
    if (row.external_id) existingByExternalId.set(String(row.external_id), row);
  }

  return {
    workspaceId,
    svc,
    businesses,
    businessById: new Map(businesses.map((business) => [business.id, business])),
    storesByBusinessId,
    identifiersByBusinessId: buildIdentifierLookupMap(identifiers),
    existingByExternalId,
    productMappings,
    storeUsageCache: new Map<string, number>(),
    liveStoreCache: new Map<number, LiveStore[]>(),
    bundleDetailCache: new Map<string, BundleDetailRow>(),
    locationSearchCache: new Map<string, LocationRow[]>(),
    variantCache: new Map<string, CatalogVariantRow | null>(),
    bundleIdentifiersCache: new Map<string, CatalogIdentifierRow[]>(),
  };
}

async function getStoreUsageCount(context: ImportContext, businessCode: string, storeName: string): Promise<number> {
  const cacheKey = `${businessCode}:${storeName.toLowerCase()}`;
  const cached = context.storeUsageCache.get(cacheKey);
  if (cached != null) return cached;

  const { count, error } = await context.svc
    .from('scalev_orders')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', context.workspaceId)
    .eq('business_code', businessCode)
    .eq('store_name', storeName);

  if (error) {
    context.storeUsageCache.set(cacheKey, 0);
    return 0;
  }
  const value = Number(count || 0);
  context.storeUsageCache.set(cacheKey, value);
  return value;
}

async function getLiveStoresForBusiness(context: ImportContext, business: BusinessRow): Promise<LiveStore[]> {
  const cached = context.liveStoreCache.get(business.id);
  if (cached) return cached;

  let stores: Awaited<ReturnType<typeof fetchStoreList>>;
  try {
    stores = await fetchStoreList(business.api_key, SCALEV_BASE_URL);
  } catch (error) {
    throw new Error(`fetch live stores gagal untuk business ${business.business_code}: ${describeUnknownError(error)}`);
  }
  const normalized = stores.map((store) => ({
    id: Number(store.id),
    name: String(store.name || ''),
    unique_id: String(store.unique_id || ''),
    uuid: String(store.uuid || ''),
  }));
  context.liveStoreCache.set(business.id, normalized);
  return normalized;
}

function scoreStoreForOrder(
  order: CanonicalOrder,
  store: StoreChannelRow,
  usageCount: number,
  brandTokens: string[],
): number {
  let score = Math.min(usageCount, 250);
  const storeName = normalizeIdentifier(store.store_name);
  if (storeName.includes('marketplace')) score += 15;
  if (order.platform === 'tiktok' && storeName.includes('tiktok')) score += 20;
  if (order.platform === 'shopee' && storeName.includes('shopee')) score += 20;
  if (order.platform === 'lazada' && storeName.includes('lazada')) score += 20;
  for (const token of brandTokens) {
    if (storeName.includes(token)) score += token === 'secret' ? 35 : 45;
  }
  return score;
}

function chooseBestIdentifierForLine(
  line: CanonicalLine,
  businessId: number,
  identifiersByBusinessId: Map<number, Map<string, CatalogIdentifierRow[]>>,
): ResolvedLine | null {
  const identifierMap = identifiersByBusinessId.get(businessId);
  if (!identifierMap) return null;
  const candidates = new Map<string, ResolvedLine>();

  const collect = (rawValue: string | null | undefined, mode: 'variant_sku' | 'product_name') => {
    const normalized = normalizeIdentifier(rawValue);
    if (!normalized) return;
    for (const row of identifierMap.get(normalized) || []) {
      if (mode === 'variant_sku' && row.entity_type === 'product') continue;
      const priority = getIdentifierSourcePriority(row.source, mode);
      const existing = candidates.get(row.entity_key);
      if (existing && existing.priority >= priority) continue;
      candidates.set(row.entity_key, { line, identifier: row, priority });
    }
  };

  collect(line.sku, 'variant_sku');
  collect(line.productName, 'product_name');
  collect(line.variation, 'product_name');

  const ranked = Array.from(candidates.values()).sort((left, right) => right.priority - left.priority);
  return ranked[0] || null;
}

async function pickStoreForBusiness(
  context: ImportContext,
  business: BusinessRow,
  order: CanonicalOrder,
  brandTokens: string[],
): Promise<ResolvedStore | null> {
  const candidateStores = context.storesByBusinessId.get(business.id) || [];
  if (candidateStores.length === 0) return null;

  const scored = await Promise.all(candidateStores.map(async (store) => {
    const usageCount = await getStoreUsageCount(context, business.business_code, store.store_name);
    return {
      row: store,
      score: scoreStoreForOrder(order, store, usageCount, brandTokens),
    };
  }));

  scored.sort((left, right) => right.score - left.score);
  const best = scored[0];
  if (!best) return null;

  const liveStores = await getLiveStoresForBusiness(context, business);
  const live = liveStores.find((store) => normalizeLoose(store.name) === normalizeLoose(best.row.store_name));
  if (!live) return null;

  return {
    row: best.row,
    live,
    score: best.score,
  };
}

export async function resolveOrderBusinessAndStore(
  context: ImportContext,
  order: CanonicalOrder,
): Promise<{ business: BusinessRow; store: ResolvedStore; resolvedLines: ResolvedLine[] }> {
  const brandTokens = brandTokensForOrder(order);
  const candidates: Array<{
    business: BusinessRow;
    store: ResolvedStore;
    resolvedLines: ResolvedLine[];
    score: number;
  }> = [];
  const failures: string[] = [];

  for (const business of context.businesses) {
    try {
      const resolvedLines: ResolvedLine[] = [];
      let priorityScore = 0;
      let failed = false;

      for (const line of order.lines) {
        const resolved = chooseBestIdentifierForLine(line, business.id, context.identifiersByBusinessId);
        if (!resolved) {
          failed = true;
          break;
        }
        resolvedLines.push(resolved);
        priorityScore += resolved.priority;
      }

      if (failed) continue;
      const store = await pickStoreForBusiness(context, business, order, brandTokens);
      if (!store) continue;
      candidates.push({
        business,
        store,
        resolvedLines,
        score: priorityScore + store.score,
      });
    } catch (error) {
      failures.push(`${business.business_code}: ${describeUnknownError(error)}`);
    }
  }

  candidates.sort((left, right) => right.score - left.score);
  const best = candidates[0];
  if (!best) {
    if (failures.length > 0) {
      throw new Error(`Order ${order.externalId} tidak bisa dipetakan ke business/store Scalev aktif. Kegagalan kandidat: ${failures.join(' | ')}`);
    }
    throw new Error(`Order ${order.externalId} tidak bisa dipetakan ke business/store Scalev aktif.`);
  }

  if (candidates[1] && Math.abs(best.score - candidates[1].score) <= 10) {
    throw new Error(`Order ${order.externalId} ambigu antara business ${best.business.business_code} dan ${candidates[1].business.business_code}.`);
  }

  return {
    business: best.business,
    store: best.store,
    resolvedLines: best.resolvedLines,
  };
}

export async function resolveFromExistingAuthoritativeOrder(
  context: ImportContext,
  order: CanonicalOrder,
): Promise<{ business: BusinessRow; store: ResolvedStore; resolvedLines: ResolvedLine[] } | null> {
  const existing = context.existingByExternalId.get(order.externalId);
  if (!existing || existing.source !== MARKETPLACE_API_SOURCE) return null;
  const businessCode = cleanText(existing.business_code);
  const storeName = cleanText(existing.store_name);
  if (!businessCode || !storeName) return null;

  const business = context.businesses.find((row) => row.business_code === businessCode) || null;
  if (!business) return null;

  const { data: storeRows, error } = await context.svc
    .from('scalev_store_channels')
    .select('id, business_id, store_name, store_type, channel_override')
    .eq('workspace_id', context.workspaceId)
    .eq('is_active', true)
    .eq('business_id', business.id)
    .eq('store_name', storeName)
    .limit(1);
  if (error) {
    throw new Error(`Store authoritative ${businessCode}/${storeName} tidak bisa dibaca: ${describeUnknownError(error)}`);
  }
  const storeRow = ((storeRows || [])[0] || null) as StoreChannelRow | null;
  if (!storeRow) return null;

  const resolvedLines: ResolvedLine[] = [];
  for (const line of order.lines) {
    const resolved = chooseBestIdentifierForLine(line, business.id, context.identifiersByBusinessId);
    if (!resolved) return null;
    resolvedLines.push(resolved);
  }

  const liveStores = await getLiveStoresForBusiness(context, business);
  const live = liveStores.find((row) => normalizeLoose(row.name) === normalizeLoose(storeRow.store_name)) || null;
  if (!live) {
    throw new Error(`Store live authoritative ${businessCode}/${storeName} tidak ditemukan di akun ScaleV.`);
  }

  return {
    business,
    store: {
      row: storeRow,
      live,
      score: 9999,
    },
    resolvedLines,
  };
}
