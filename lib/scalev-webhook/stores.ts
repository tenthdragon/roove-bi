import { deriveChannelFromStoreType, guessStoreType, type StoreType } from '@/lib/scalev-api';
import { CACHE_TTL_MS, getServiceSupabase } from '@/lib/scalev-webhook/database';
import { buildScalevSourceClassFields } from '@/lib/scalev-source-class';

// ── Store type + channel override cache (DB-based lookup) ──
// Keyed by "businessId:storeName" to avoid collisions across businesses
let cachedStoreTypes: Map<string, StoreType> | null = null;

let cachedChannelOverrides: Map<string, string> | null = null;

let storeTypeCacheExpiry = 0;

let cachedStoreTypesPromise: Promise<Map<string, StoreType>> | null = null;

async function getStoreTypeMap(): Promise<Map<string, StoreType>> {
  if (cachedStoreTypes && cachedChannelOverrides && Date.now() < storeTypeCacheExpiry) {
    return cachedStoreTypes;
  }
  if (cachedStoreTypesPromise) return cachedStoreTypesPromise;

  cachedStoreTypesPromise = (async () => {
    try {
      const svc = getServiceSupabase();
      const { data } = await svc
        .from('scalev_store_channels')
        .select('store_name, store_type, business_id, channel_override')
        .eq('is_active', true);

      cachedStoreTypes = new Map();
      cachedChannelOverrides = new Map();
      for (const row of data || []) {
        const key = `${row.business_id}:${row.store_name.toLowerCase()}`;
        cachedStoreTypes.set(key, row.store_type as StoreType);
        if (row.channel_override) {
          cachedChannelOverrides.set(key, row.channel_override);
        }
      }
      storeTypeCacheExpiry = Date.now() + CACHE_TTL_MS;
      return cachedStoreTypes;
    } catch {
      return new Map();
    } finally {
      cachedStoreTypesPromise = null;
    }
  })();

  return cachedStoreTypesPromise;
}

// Lookup store type by business_id + store_name
function lookupStoreType(storeTypes: Map<string, StoreType>, businessId: number, storeName: string): StoreType | undefined {
  return storeTypes.get(`${businessId}:${storeName.toLowerCase()}`);
}

// Lookup channel override by business_id + store_name
function lookupChannelOverride(businessId: number, storeName: string): string | undefined {
  return cachedChannelOverrides?.get(`${businessId}:${storeName.toLowerCase()}`);
}

export async function buildOrderSourceClassFields(args: {
  data?: any;
  existing?: {
    source?: string | null;
    platform?: string | null;
    external_id?: string | null;
    financial_entity?: string | null;
    store_name?: string | null;
    raw_data?: any;
  } | null;
  businessId: number;
  source?: string | null;
}) {
  const storeTypes = await getStoreTypeMap();
  const storeName = args.data?.store?.name || args.data?.store_name || args.existing?.store_name || null;
  const storeType = storeName
    ? lookupStoreType(storeTypes, args.businessId, storeName) ?? null
    : null;

  return buildScalevSourceClassFields({
    source: args.source ?? args.existing?.source ?? null,
    platform: args.data?.platform ?? args.existing?.platform ?? null,
    externalId: args.data?.external_id ?? args.existing?.external_id ?? null,
    financialEntity: args.data?.financial_entity ?? args.existing?.financial_entity ?? null,
    rawData: args.data || args.existing?.raw_data || null,
    courierService: args.data?.courier_service ?? args.existing?.raw_data?.courier_service ?? null,
    courier: args.data?.courier ?? args.existing?.raw_data?.courier ?? null,
    storeName,
    storeType,
  });
}

// ── Derive channel using store_type from DB, fallback to guessed store_type ──
export async function deriveChannelWithDbLookup(data: any, businessId: number): Promise<string> {
  const storeName = (data.store?.name || '').toLowerCase();

  const storeTypes = await getStoreTypeMap();

  // Check for store-specific channel override (e.g. WABA for Roove Mitra Store)
  const override = lookupChannelOverride(businessId, storeName);
  if (override) return override;

  const isPurchaseFb = data.is_purchase_fb === true || data.is_purchase_fb === 'true'
    || !!(data.message_variables?.advertiser || '').trim();

  const storeType = lookupStoreType(storeTypes, businessId, storeName) ?? guessStoreType(data.store?.name || '');

  return deriveChannelFromStoreType(storeType, isPurchaseFb, {
    external_id: data.external_id,
    financial_entity: data.financial_entity,
    raw_data: data,
    courier_service: data.courier_service,
    platform: data.platform,
  });
}

// ── Auto-register unknown store in scalev_store_channels ──
export async function autoRegisterStore(
  storeName: string,
  businessCode: string,
  businessId: number,
  workspaceId: string,
) {
  if (!storeName) return;
  const storeTypes = await getStoreTypeMap();
  if (lookupStoreType(storeTypes, businessId, storeName) !== undefined) return;

  try {
    const svc = getServiceSupabase();
    const { data: biz } = await svc
      .from('scalev_webhook_businesses')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('business_code', businessCode)
      .single();
    if (!biz) return;

    const storeType = guessStoreType(storeName);

    await svc.from('scalev_store_channels').upsert(
      {
        workspace_id: workspaceId,
        business_id: biz.id,
        store_name: storeName,
        store_type: storeType,
      },
      { onConflict: 'business_id,store_name', ignoreDuplicates: true }
    );
    cachedStoreTypes = null;
    cachedChannelOverrides = null;
    console.log(`[scalev-webhook] Auto-registered store "${storeName}" for ${businessCode} → ${storeType}`);
  } catch (err: any) {
    console.warn(`[scalev-webhook] Failed to auto-register store "${storeName}":`, err.message);
  }
}
