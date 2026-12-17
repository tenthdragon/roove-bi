import { hasShopeeBuyerCharge } from '../marketplace-shopee-amounts';
import { SCALEV_BASE_URL, PHYSICAL_PAYMENT_METHOD } from './settings';
import type {
  ImportContext,
  LocationRow,
  CanonicalOrder,
  BusinessRow,
  ResolvedStore,
  BundleDetailRow,
  CatalogVariantRow,
  CatalogIdentifierRow,
  CanonicalLine,
  BundlePriceOption,
  SearchWarehouseResult,
  SearchCourierServiceResult,
  ResolvedLine,
  ScalevCreatePayload,
  ScalevCreateResponse,
} from './types';
import {
  normalizePhone,
  normalizeIdentifier,
  cleanText,
  normalizeLoose,
  salesChannelForPlatform,
} from './values';

const SCALEV_FALLBACK_CUSTOMER_PHONE = '6281234567890';

function normalizeScalevCustomerPhone(value: string | null): string {
  const normalized = normalizePhone(value);
  if (normalized && normalized.length >= 10 && normalized.length <= 15) return normalized;
  return SCALEV_FALLBACK_CUSTOMER_PHONE;
}

function priceTokenFromSku(value: string | null): string | null {
  const text = String(value || '').trim();
  const match = text.match(/-([0-9]{2,5})$/);
  return match ? match[1] : null;
}

async function fetchScalevJson<T>(apiKey: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${SCALEV_BASE_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await response.text();
  let json: Record<string, any>;
  try {
    json = text ? JSON.parse(text) as Record<string, any> : {};
  } catch {
    throw new Error(`Scalev response tidak valid (${response.status}).`);
  }
  if (!response.ok || (json.code != null && Number(json.code) >= 400)) {
    const errorText = json.error
      ? JSON.stringify(json.error)
      : json.status || json.message || text || `HTTP ${response.status}`;
    throw new Error(errorText);
  }
  return json as T;
}

async function searchLocations(context: ImportContext, apiKey: string, query: string): Promise<LocationRow[]> {
  const key = normalizeIdentifier(query);
  if (!key) return [];
  const cached = context.locationSearchCache.get(key);
  if (cached) return cached;
  const params = new URLSearchParams({ search: query });
  const json = await fetchScalevJson<{ data?: { results?: LocationRow[] } }>(apiKey, `/locations?${params.toString()}`);
  const results = json.data?.results || [];
  context.locationSearchCache.set(key, results);
  return results;
}

async function resolveLocation(context: ImportContext, apiKey: string, order: CanonicalOrder): Promise<LocationRow> {
  const queries = Array.from(new Set([
    order.district,
    [order.district, order.city].filter(Boolean).join(' '),
    order.city,
  ].filter((value): value is string => Boolean(cleanText(value)))));

  const allResults = new Map<number, LocationRow>();
  for (const query of queries) {
    for (const row of await searchLocations(context, apiKey, query)) {
      allResults.set(Number(row.id), row);
    }
  }

  const results = Array.from(allResults.values());
  if (results.length === 0) {
    throw new Error(`Lokasi untuk order ${order.externalId} tidak ditemukan di Scalev.`);
  }

  const districtNorm = normalizeLoose(order.district);
  const cityNorm = normalizeLoose(order.city);
  const provinceNorm = normalizeLoose(order.province);

  const exact = results.filter((row) => {
    const districtMatch = !districtNorm || normalizeLoose(row.subdistrict_name) === districtNorm;
    const cityMatch = !cityNorm || normalizeLoose(row.city_name) === cityNorm;
    const provinceMatch = !provinceNorm || normalizeLoose(row.province_name) === provinceNorm;
    return districtMatch && cityMatch && provinceMatch;
  });

  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new Error(`Lokasi order ${order.externalId} ambigu di Scalev (${exact.map((row) => row.display || row.id).join(', ')}).`);
  }

  if (results.length === 1) return results[0];
  throw new Error(`Lokasi order ${order.externalId} ambigu. Tambahkan district/alamat yang lebih spesifik.`);
}

async function fetchBundleDetail(
  context: ImportContext,
  business: BusinessRow,
  store: ResolvedStore,
  bundleId: number,
): Promise<BundleDetailRow> {
  const cacheKey = `${business.id}:${store.live.id}:${bundleId}`;
  const cached = context.bundleDetailCache.get(cacheKey);
  if (cached) return cached;

  const json = await fetchScalevJson<{ data: BundleDetailRow }>(
    business.api_key,
    `/stores/${store.live.id}/bundles/${bundleId}`,
  );
  context.bundleDetailCache.set(cacheKey, json.data);
  return json.data;
}

async function fetchVariantRow(
  context: ImportContext,
  businessId: number,
  variantId: number,
): Promise<CatalogVariantRow | null> {
  const cacheKey = `${businessId}:${variantId}`;
  if (context.variantCache.has(cacheKey)) {
    return context.variantCache.get(cacheKey) || null;
  }

  const { data, error } = await context.svc
    .from('scalev_catalog_variants')
    .select('business_id, scalev_product_id, scalev_variant_id, scalev_variant_unique_id, sku, name, product_name')
    .eq('workspace_id', context.workspaceId)
    .eq('business_id', businessId)
    .eq('scalev_variant_id', variantId)
    .maybeSingle();

  if (error) throw error;
  const row = (data || null) as CatalogVariantRow | null;
  context.variantCache.set(cacheKey, row);
  return row;
}

async function fetchBundleIdentifiers(
  context: ImportContext,
  businessId: number,
  entityKey: string,
): Promise<CatalogIdentifierRow[]> {
  const cacheKey = `${businessId}:${entityKey}`;
  const cached = context.bundleIdentifiersCache.get(cacheKey);
  if (cached) return cached;

  const { data, error } = await context.svc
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
    .eq('workspace_id', context.workspaceId)
    .eq('business_id', businessId)
    .eq('entity_key', entityKey)
    .eq('entity_type', 'bundle');

  if (error) throw error;
  const rows = (data || []) as CatalogIdentifierRow[];
  context.bundleIdentifiersCache.set(cacheKey, rows);
  return rows;
}

function matchBundlePriceOption(
  detail: BundleDetailRow,
  identifierRows: CatalogIdentifierRow[],
  line: CanonicalLine,
): BundlePriceOption {
  const options = detail.bundle_price_options || [];
  if (options.length === 0) {
    throw new Error(`Bundle ${detail.id} tidak punya price option aktif di store.`);
  }
  if (options.length === 1) return options[0];

  const valueCandidates = Array.from(new Set([
    normalizeIdentifier(line.sku),
    normalizeIdentifier(line.productName),
    normalizeIdentifier(line.variation),
  ].filter(Boolean)));
  const priceToken = priceTokenFromSku(line.sku);

  const localOptionIds = new Set(
    identifierRows
      .filter((row) => row.source === 'bundle.price_option_unique_id' || row.source === 'bundle.price_option_slug')
      .map((row) => normalizeIdentifier(row.identifier)),
  );

  const matches = options.filter((option) => {
    const normalizedUnique = normalizeIdentifier(option.unique_id);
    const normalizedSlug = normalizeIdentifier(option.slug);
    const normalizedName = normalizeIdentifier(option.name);
    if (valueCandidates.some((value) => value === normalizedUnique || value === normalizedSlug)) return true;
    if (priceToken && normalizeLoose(option.name) === normalizeLoose(priceToken)) return true;
    if (localOptionIds.has(normalizedUnique) || localOptionIds.has(normalizedSlug)) return true;
    return false;
  });

  if (matches.length === 1) return matches[0];
  throw new Error(`Bundle ${detail.custom_id || detail.id} punya banyak price option dan tidak bisa dipilih otomatis.`);
}

function buildWarehouseSearchVariants(detail: BundleDetailRow, quantity: number): Array<{ variant_id: number; qty: number }> {
  const map = new Map<number, number>();
  for (const line of detail.bundlelines || []) {
    const variantId = Number(line.variant?.id || 0);
    if (!variantId) continue;
    const multiplier = Math.max(Number(line.quantity || 0), 1) * Math.max(quantity, 1);
    map.set(variantId, (map.get(variantId) || 0) + multiplier);
  }
  return Array.from(map.entries()).map(([variant_id, qty]) => ({ variant_id, qty }));
}

function estimateBundleWeight(detail: BundleDetailRow, quantity: number): number {
  const lineWeight = (detail.bundlelines || []).reduce((total, line) => {
    const variantWeight = Number(line.variant?.weight || 0);
    const lineQty = Math.max(Number(line.quantity || 0), 1);
    return total + (variantWeight * lineQty);
  }, 0);
  const bundleWeight = lineWeight + Number(detail.weight_bump || 0);
  return Math.max(bundleWeight * Math.max(quantity, 1), 0);
}

async function searchWarehouse(
  business: BusinessRow,
  store: ResolvedStore,
  location: LocationRow,
  variants: Array<{ variant_id: number; qty: number }>,
): Promise<SearchWarehouseResult> {
  const json = await fetchScalevJson<{ data: SearchWarehouseResult[] }>(business.api_key, '/shipping-costs/search-warehouse', {
    method: 'POST',
    body: JSON.stringify({
      store_id: store.live.id,
      destination_id: location.id,
      variants,
    }),
  });
  const results = Array.isArray(json.data) ? json.data : [];
  const first = results[0];
  if (!first) throw new Error(`Warehouse untuk store ${store.live.name} tidak ditemukan.`);
  return first;
}

async function searchCourierService(
  business: BusinessRow,
  store: ResolvedStore,
  location: LocationRow,
  warehouse: SearchWarehouseResult,
  weight: number,
): Promise<SearchCourierServiceResult[]> {
  const json = await fetchScalevJson<{ data: SearchCourierServiceResult[] }>(business.api_key, '/shipping-costs/search-courier-service', {
    method: 'POST',
    body: JSON.stringify({
      store_id: store.live.id,
      warehouse_id: warehouse.warehouse.id,
      location_id: location.id,
      weight: Math.max(Math.round(weight), 1),
      payment_method: PHYSICAL_PAYMENT_METHOD,
    }),
  });
  return Array.isArray(json.data) ? json.data : [];
}

function pickBestCourier(
  order: CanonicalOrder,
  candidates: SearchCourierServiceResult[],
): SearchCourierServiceResult {
  if (candidates.length === 0) {
    throw new Error(`Kurir untuk order ${order.externalId} tidak ditemukan.`);
  }

  const hints = Array.from(new Set([
    normalizeIdentifier(order.shippingProvider),
    normalizeIdentifier(order.deliveryOption),
    normalizeIdentifier(order.paymentMethodLabel),
  ].filter(Boolean)));

  const scored = candidates.map((candidate) => {
    const courierName = normalizeIdentifier(candidate.courier_service?.courier?.name);
    const courierCode = normalizeIdentifier(candidate.courier_service?.courier?.code);
    const serviceName = normalizeIdentifier(candidate.courier_service?.name);
    const serviceCode = normalizeIdentifier(candidate.courier_service?.code);
    let score = 0;
    for (const hint of hints) {
      if (!hint) continue;
      if (hint === courierName || hint === courierCode) score += 100;
      if (hint === serviceName || hint === serviceCode) score += 90;
      if (hint.includes(courierName) || courierName.includes(hint)) score += 60;
      if (hint.includes(serviceName) || serviceName.includes(hint)) score += 55;
      if (hint.includes('cashless') && `${courierName} ${serviceName}`.includes('cashless')) score += 20;
      if (hint.includes('instant') && `${courierName} ${serviceName}`.includes('instant')) score += 20;
      if (hint.includes('same day') && `${courierName} ${serviceName}`.includes('same day')) score += 20;
    }
    return { candidate, score };
  });

  scored.sort((left, right) => right.score - left.score);
  return scored[0].candidate;
}

export function resolveOrderShippingCost(order: CanonicalOrder, courierCost: number | null) {
  const explicitZero = order.shippingCost === 0 && order.platform === 'shopee' && hasShopeeBuyerCharge(order.lines[0]?.rawRow);
  return Math.round(order.shippingCost > 0 || explicitZero ? order.shippingCost : courierCost || 0);
}

export async function buildScalevPayload(
  context: ImportContext,
  business: BusinessRow,
  store: ResolvedStore,
  order: CanonicalOrder,
  resolvedLines: ResolvedLine[],
): Promise<{ payload: ScalevCreatePayload; totalWeightGrams: number }> {
  const orderVariants = new Map<string, { quantity: number }>();
  const orderBundles = new Map<string, { quantity: number }>();
  const warehouseVariants = new Map<number, number>();
  let computedWeight = 0;

  for (const resolved of resolvedLines) {
    const quantity = Math.max(resolved.line.quantity, 1);
    if (resolved.identifier.entity_type === 'bundle') {
      const bundleId = Number(resolved.identifier.scalev_bundle_id || String(resolved.identifier.entity_key).split(':')[1] || 0);
      if (!bundleId) {
        throw new Error(`Bundle untuk SKU ${resolved.line.sku || resolved.line.productName} tidak valid.`);
      }
      const detail = await fetchBundleDetail(context, business, store, bundleId);
      const identifierRows = await fetchBundleIdentifiers(context, business.id, resolved.identifier.entity_key);
      const option = matchBundlePriceOption(detail, identifierRows, resolved.line);
      const existing = orderBundles.get(option.unique_id);
      orderBundles.set(option.unique_id, { quantity: (existing?.quantity || 0) + quantity });
      for (const item of buildWarehouseSearchVariants(detail, quantity)) {
        warehouseVariants.set(item.variant_id, (warehouseVariants.get(item.variant_id) || 0) + item.qty);
      }
      computedWeight += estimateBundleWeight(detail, quantity);
      continue;
    }

    const variantId = Number(resolved.identifier.scalev_variant_id || 0);
    if (!variantId) {
      throw new Error(`Variant untuk SKU ${resolved.line.sku || resolved.line.productName} tidak valid.`);
    }
    const variantRow = await fetchVariantRow(context, business.id, variantId);
    if (!variantRow?.scalev_variant_unique_id) {
      throw new Error(`Variant ${variantId} belum punya unique_id di cache Scalev.`);
    }
    const existing = orderVariants.get(variantRow.scalev_variant_unique_id);
    orderVariants.set(variantRow.scalev_variant_unique_id, { quantity: (existing?.quantity || 0) + quantity });
    warehouseVariants.set(variantId, (warehouseVariants.get(variantId) || 0) + quantity);
    if (resolved.line.weightGrams) computedWeight += resolved.line.weightGrams;
  }

  const location = await resolveLocation(context, business.api_key, order);
  const address = cleanText(order.address)
    || cleanText(order.rawAddress)
    || cleanText(order.addressNotes);
  if (!address) {
    throw new Error(`Alamat untuk order ${order.externalId} tidak lengkap.`);
  }

  const warehouse = await searchWarehouse(
    business,
    store,
    location,
    Array.from(warehouseVariants.entries()).map(([variant_id, qty]) => ({ variant_id, qty })),
  );

  const totalWeightGrams = order.totalWeightGrams || computedWeight || 100;
  const couriers = await searchCourierService(
    business,
    store,
    location,
    warehouse,
    totalWeightGrams,
  );
  const courier = pickBestCourier(order, couriers);

  const payload: ScalevCreatePayload = {
    store_unique_id: store.live.unique_id,
    external_id: order.externalId,
    customer_name: order.customerName || order.customerUsername || 'Marketplace Customer',
    payment_method: PHYSICAL_PAYMENT_METHOD,
    address,
    location_id: location.id,
    postal_code: order.postalCode,
    warehouse_unique_id: warehouse.warehouse.unique_id,
    courier_service_id: courier.courier_service.id,
    shipping_cost: resolveOrderShippingCost(order, courier.cost),
    shipment_provider_code: courier.shipment_provider_code || undefined,
    notes: `Imported from ${salesChannelForPlatform(order.platform)} via app`,
  };
  payload.customer_phone = normalizeScalevCustomerPhone(order.customerPhone);
  if (order.customerEmail) payload.customer_email = order.customerEmail;

  if (orderVariants.size > 0) {
    payload.ordervariants = Array.from(orderVariants.entries()).map(([variant_unique_id, item]) => ({
      quantity: item.quantity,
      variant_unique_id,
    }));
  }
  if (orderBundles.size > 0) {
    payload.orderbundles = Array.from(orderBundles.entries()).map(([bundle_price_option_unique_id, item]) => ({
      quantity: item.quantity,
      bundle_price_option_unique_id,
    }));
  }
  if (!payload.ordervariants && !payload.orderbundles) {
    throw new Error(`Order ${order.externalId} tidak punya variant/bundle yang bisa dibuat.`);
  }

  return { payload, totalWeightGrams };
}

export async function createScalevOrder(apiKey: string, payload: ScalevCreatePayload): Promise<ScalevCreateResponse> {
  return fetchScalevJson<ScalevCreateResponse>(apiKey, '/order', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
