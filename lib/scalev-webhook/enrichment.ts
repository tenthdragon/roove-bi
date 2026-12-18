import { requireExplicitWorkspaceId } from '@/lib/workspace-scope';
import { CACHE_TTL_MS, getServiceSupabase } from '@/lib/scalev-webhook/database';

// ── PPN Tax Rate (dynamic from DB, cached) ──
const DEFAULT_TAX_RATE = 11;

const DEFAULT_TAX_DIVISOR = 1 + DEFAULT_TAX_RATE / 100;

// 1.11
type TaxRateEntry = { name: string; rate: number; effective_from: string };

const cachedTaxRates = new Map<
  string,
  { rows: TaxRateEntry[]; expiresAt: number }
>();

export async function getTaxRate(
  taxName = 'PPN',
  requestedWorkspaceId?: string,
): Promise<{ rate: number; divisor: number }> {
  const workspaceId = requireExplicitWorkspaceId(requestedWorkspaceId, 'ScaleV webhook tax rate');
  let cached = cachedTaxRates.get(workspaceId);
  // Return cached if still valid
  if (!cached || Date.now() >= cached.expiresAt) {
    try {
      const svc = getServiceSupabase();
      const { data } = await svc
        .from('tax_rates')
        .select('name, rate, effective_from')
        .eq('workspace_id', workspaceId)
        .order('effective_from', { ascending: false });
      cached = {
        rows: (data || []) as TaxRateEntry[],
        expiresAt: Date.now() + CACHE_TTL_MS,
      };
    } catch {
      cached = {
        rows: [],
        expiresAt: Date.now() + CACHE_TTL_MS,
      };
    }
    cachedTaxRates.set(workspaceId, cached);
  }

  // Find the most recent rate for the given tax name (already sorted desc by effective_from)
  const entry = cached.rows.find(r => r.name === taxName);
  if (entry) {
    const rate = Number(entry.rate);
    return { rate, divisor: 1 + rate / 100 };
  }
  return { rate: DEFAULT_TAX_RATE, divisor: DEFAULT_TAX_DIVISOR };
}

export function calcBeforeTax(price: number, tax: { rate: number; divisor: number }): number {
  return price / tax.divisor;
}

// ── Brand detection from product name (dynamic from DB, cached) ──
type BrandKeyword = { name: string; keywords: string[] };

const cachedBrandKeywords = new Map<
  string,
  { rows: BrandKeyword[]; expiresAt: number }
>();

async function getBrandKeywords(
  requestedWorkspaceId?: string,
): Promise<BrandKeyword[]> {
  const workspaceId = requireExplicitWorkspaceId(requestedWorkspaceId, 'ScaleV webhook brand lookup');
  const cached = cachedBrandKeywords.get(workspaceId);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.rows;
  }
  try {
    const svc = getServiceSupabase();
    const { data } = await svc
      .from('brands')
      .select('name, keywords')
      .eq('workspace_id', workspaceId)
      .eq('is_active', true);
    const rows = (data || []).map((b: any) => ({
      name: b.name,
      keywords: b.keywords
        ? b.keywords.split(',').map((k: string) => k.trim().toLowerCase()).filter(Boolean)
        : [b.name.toLowerCase()],
    }));
    cachedBrandKeywords.set(workspaceId, {
      rows,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return rows;
  } catch {
    cachedBrandKeywords.set(workspaceId, {
      rows: [],
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return [];
  }
}

export async function deriveBrandFromProduct(
  productName: string,
  requestedWorkspaceId?: string,
): Promise<string> {
  const workspaceId = requireExplicitWorkspaceId(requestedWorkspaceId, 'ScaleV webhook brand derivation');
  const n = (productName || '').toLowerCase();
  const brands = await getBrandKeywords(workspaceId);
  for (const brand of brands) {
    if (brand.keywords.some(kw => n.includes(kw))) {
      return brand.name;
    }
  }
  return 'Other';
}

// ── Platform detection from store name + external_id digit pattern ──
// Marketplace external_id patterns (purely numeric):
//   Shopee:     10-14 digits  (e.g. 12190861252)
//   Lazada:     15-16 digits  (e.g. 2681417797192678)
//   TikTok Shop: 17-19 digits (e.g. 582900390905349354)
//   BliBli:     10-13 digits  — overlap with Shopee, but BliBli stores have explicit name
function deriveMarketplaceFromExternalId(externalId: string): string | null {
  const eid = (externalId || '').trim();
  // Only apply to purely numeric external IDs (marketplace orders)
  if (!/^\d+$/.test(eid)) return null;
  const len = eid.length;
  if (len >= 17) return 'tiktokshop';
  if (len >= 15) return 'lazada';
  if (len >= 10) return 'shopee';
  return null;
}

function derivePlatformFromCourier(data?: any): string | null {
  if (!data) return null;
  // courier_service may be an object with nested courier info
  const courierCode = (
    data.courier_service?.courier?.code ||
    data.courier_service?.courier?.name ||
    data.courier ||
    ''
  ).toLowerCase();
  if (courierCode.includes('shopee')) return 'shopee';
  if (courierCode.includes('tiktok')) return 'tiktokshop';
  if (courierCode.includes('lazada')) return 'lazada';
  if (courierCode.includes('blibli')) return 'blibli';
  if (courierCode.includes('tokopedia')) return 'tokopedia';
  return null;
}

export function derivePlatformFromStore(storeName: string, externalId?: string, webhookData?: any): string | null {
  const s = (storeName || '').toLowerCase();
  // Explicit marketplace name in store
  if (s.includes('shopee')) return 'shopee';
  if (s.includes('tiktok')) return 'tiktokshop';
  if (s.includes('lazada')) return 'lazada';
  if (s.includes('blibli')) return 'blibli';
  if (s.includes('tokopedia')) return 'tokopedia';
  // Generic marketplace — detect from financial_entity (most reliable), then external_id, then courier
  if (s.includes('marketplace') || s.includes('markerplace')) {
    // 1. financial_entity from webhook raw_data — definitive source
    // financial_entity can be an object {code: "shopee"} or a plain string "Shopee"
    const fe = webhookData?.financial_entity;
    const rawFe = webhookData?.raw_data?.financial_entity;
    const feCode = (
      (typeof fe === 'string' ? fe : fe?.code) ||
      (typeof rawFe === 'string' ? rawFe : rawFe?.code) ||
      ''
    ).toLowerCase();
    if (feCode === 'shopee') return 'shopee';
    if (feCode === 'tiktokshop') return 'tiktokshop';
    if (feCode === 'lazada') return 'lazada';
    if (feCode === 'blibli') return 'blibli';
    if (feCode === 'tokopedia') return 'tokopedia';
    // 2. external_id digit length
    const detected = deriveMarketplaceFromExternalId(externalId || '');
    if (detected) return detected;
    // 3. courier code fallback
    const fromCourier = derivePlatformFromCourier(webhookData);
    if (fromCourier) return fromCourier;
    return 'marketplace';
  }
  // Store name doesn't contain marketplace keyword — but could still be a
  // marketplace order (e.g. "Osgard Oil Store", "Purvu The Secret Store").
  // Check financial_entity, external_id, courier before defaulting to scalev.
  if (webhookData) {
    const fe2 = webhookData?.financial_entity;
    const rawFe2 = webhookData?.raw_data?.financial_entity;
    const feCode = (
      (typeof fe2 === 'string' ? fe2 : fe2?.code) ||
      (typeof rawFe2 === 'string' ? rawFe2 : rawFe2?.code) ||
      ''
    ).toLowerCase();
    if (feCode === 'shopee') return 'shopee';
    if (feCode === 'tiktokshop') return 'tiktokshop';
    if (feCode === 'lazada') return 'lazada';
    if (feCode === 'blibli') return 'blibli';
    if (feCode === 'tokopedia') return 'tokopedia';
    const detected = deriveMarketplaceFromExternalId(externalId || '');
    if (detected) return detected;
    const fromCourier = derivePlatformFromCourier(webhookData);
    if (fromCourier) return fromCourier;
  }
  return 'scalev';
}
