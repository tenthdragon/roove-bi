import type { createServiceSupabase } from '../service-supabase';

export type MarketplacePlatform = 'tiktok' | 'shopee' | 'lazada';

export type CanonicalLine = {
  sku: string | null;
  productName: string;
  variation: string | null;
  quantity: number;
  unitPrice: number;
  lineSubtotal: number;
  lineDiscount: number;
  weightGrams: number | null;
  rawRow: Record<string, string>;
};

export type CanonicalOrder = {
  platform: MarketplacePlatform;
  externalId: string;
  status: string | null;
  substatus: string | null;
  paymentMethodLabel: string | null;
  createdAt: string | null;
  paidAt: string | null;
  rtsAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  canceledAt: string | null;
  trackingNumber: string | null;
  shippingProvider: string | null;
  deliveryOption: string | null;
  customerUsername: string | null;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  postalCode: string | null;
  country: string | null;
  province: string | null;
  city: string | null;
  district: string | null;
  village: string | null;
  address: string | null;
  addressNotes: string | null;
  rawAddress: string | null;
  shippingCost: number;
  orderAmount: number;
  totalWeightGrams: number | null;
  lines: CanonicalLine[];
  rawMeta: Record<string, string>;
};

export type BusinessRow = {
  id: number;
  business_code: string;
  business_name: string;
  api_key: string;
  tax_rate_name: string | null;
};

export type StoreChannelRow = {
  id: number;
  business_id: number;
  store_name: string;
  store_type: string;
  channel_override: string | null;
  scalev_store_id: number | null;
  store_unique_id: string | null;
};

export type CatalogIdentifierRow = {
  business_id: number;
  business_code: string;
  entity_type: 'product' | 'variant' | 'bundle';
  entity_key: string;
  entity_label: string;
  scalev_product_id: number | null;
  scalev_variant_id: number | null;
  scalev_bundle_id: number | null;
  identifier: string;
  identifier_normalized: string;
  source: string;
};

export type CatalogVariantRow = {
  business_id: number;
  scalev_product_id: number;
  scalev_variant_id: number;
  scalev_variant_unique_id: string | null;
  sku: string | null;
  name: string;
  product_name: string | null;
};

export type ExistingOrderRow = {
  id: number;
  order_id: string;
  external_id: string | null;
  source: string | null;
  business_code: string | null;
  store_name?: string | null;
};

export type ProductMappingRow = {
  sku: string | null;
  product_name: string | null;
  cogs: number | null;
  brand: string | null;
  product_type: string | null;
};

export type ResolvedLine = {
  line: CanonicalLine;
  identifier: CatalogIdentifierRow;
  priority: number;
};

export type LiveStore = {
  id: number;
  name: string;
  unique_id: string;
  uuid: string;
};

export type ResolvedStore = {
  row: StoreChannelRow;
  live: LiveStore;
  score: number;
};

export type LocationRow = {
  id: number;
  subdistrict_name: string | null;
  city_name: string | null;
  province_name: string | null;
  display: string | null;
};

export type BundlePriceOption = {
  id: number;
  unique_id: string;
  name: string | null;
  slug: string | null;
  price: string | null;
};

export type BundleDetailRow = {
  id: number;
  custom_id: string | null;
  weight_bump: number | null;
  bundle_price_options: BundlePriceOption[];
  bundlelines: Array<{
    quantity: number;
    variant: {
      id: number;
      unique_id: string | null;
      sku: string | null;
      weight: number | null;
      item_type: string | null;
      product_name: string | null;
      name: string | null;
    };
  }>;
};

export type SearchWarehouseResult = {
  warehouse: {
    id: number;
    unique_id: string;
    name: string;
  };
};

export type SearchCourierServiceResult = {
  courier_service: {
    id: number;
    name: string | null;
    code: string | null;
    courier: {
      id: number;
      name: string | null;
      code: string | null;
      courier_type: string | null;
    };
  };
  cost: number | null;
  shipment_provider_code: string | null;
  is_cod: boolean | null;
  is_pickup: boolean | null;
};

export type ScalevCreatePayload = Record<string, unknown>;

export type ScalevCreateResponse = Record<string, any>;

export type ImportStats = {
  totalRows: number;
  totalOrders: number;
  newInserted: number;
  updated: number;
  errors: string[];
  skipped: number;
  lineItems: number;
  scalevCreated: number;
  format: string;
};

export type ImportResult = {
  success: boolean;
  filename: string;
  stats: {
    totalRows: number;
    totalOrders: number;
    newInserted: number;
    updated: number;
    errors: number;
    errorDetails: string[];
    skipped: number;
    lineItems: number;
    scalevCreated: number;
    format: string;
  };
  message: string;
};

export type SingleMarketplaceOrderImportResult = {
  externalId: string;
  businessCode: string;
  storeName: string;
  localState: 'inserted' | 'updated';
  scalevOrderId: string | null;
  scalevId: string | null;
  responseStatus: string | null;
};

export type ImportContext = {
  workspaceId: string;
  svc: ReturnType<typeof createServiceSupabase>;
  businesses: BusinessRow[];
  businessById: Map<number, BusinessRow>;
  storesByBusinessId: Map<number, StoreChannelRow[]>;
  identifiersByBusinessId: Map<number, Map<string, CatalogIdentifierRow[]>>;
  existingByExternalId: Map<string, ExistingOrderRow>;
  productMappings: ProductMappingRow[];
  storeUsageCache: Map<string, number>;
  liveStoreCache: Map<number, LiveStore[]>;
  bundleDetailCache: Map<string, BundleDetailRow>;
  locationSearchCache: Map<string, LocationRow[]>;
  variantCache: Map<string, CatalogVariantRow | null>;
  bundleIdentifiersCache: Map<string, CatalogIdentifierRow[]>;
};

export type IntakeOrderCreateRow = {
  id: number;
  external_order_id: string;
  line_count: number;
  recipient_name: string | null;
  customer_label: string | null;
  tracking_number: string | null;
  payment_method_label: string | null;
  shipping_provider: string | null;
  delivery_option: string | null;
  order_amount: number | null;
  raw_meta: Record<string, unknown> | null;
  mp_order_status: string | null;
  mp_cancel_return_status: string | null;
  mp_order_created_at: string | null;
  mp_payment_paid_at: string | null;
  mp_ready_to_ship_at: string | null;
  mp_order_completed_at: string | null;
  mp_customer_username: string | null;
  mp_customer_phone: string | null;
  mp_shipping_address: string | null;
  mp_shipping_district: string | null;
  mp_shipping_city: string | null;
  mp_shipping_province: string | null;
  mp_shipping_postal_code: string | null;
  mp_raw_shipping_address: string | null;
  mp_buyer_note: string | null;
  mp_shipping_cost_buyer: number | null;
  mp_estimated_shipping_cost: number | null;
};

export type IntakeLineCreateRow = {
  intake_order_id: number;
  normalized_sku?: string | null;
  mp_sku: string | null;
  mp_product_name: string;
  mp_variation: string | null;
  quantity: number;
  unit_price: number | null;
  line_subtotal: number | null;
  line_discount: number | null;
  mp_price_after_discount: number | null;
  raw_row: Record<string, string> | null;
};
