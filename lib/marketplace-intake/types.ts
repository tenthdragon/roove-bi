import type { MarketplaceIntakePlatform } from '../marketplace-intake-sources';

export type BusinessRow = {
  id: number;
  business_code: string;
  business_name: string | null;
  api_key: string | null;
  is_active: boolean | null;
};

export type BundleIdentifierRow = {
  business_id: number;
  entity_type: 'bundle';
  entity_key: string;
  entity_label: string;
  scalev_bundle_id: number | null;
  identifier: string;
  identifier_normalized: string;
  source: 'bundle.custom_id';
};

export type BundleCatalogRow = {
  business_id: number;
  scalev_bundle_id: number;
  name: string | null;
  public_name: string | null;
  display: string | null;
  custom_id: string | null;
};

export type ManualMemoryRow = {
  id: number;
  source_key: string;
  business_code: string;
  match_signature: string;
  target_entity_key: string;
  target_entity_label: string;
  target_custom_id: string | null;
  scalev_bundle_id: number;
  mapped_store_name: string | null;
  usage_count: number;
  is_active: boolean;
};

export type SkuAliasRuleRow = {
  id: number;
  source_key: string;
  business_code: string;
  platform: MarketplaceIntakePlatform;
  raw_platform_sku_id: string | null;
  raw_seller_sku: string | null;
  raw_product_name: string | null;
  raw_variation: string | null;
  normalized_sku: string;
  reason: string | null;
  is_active: boolean;
};

export type CanonicalLine = {
  rawPlatformSkuId?: string | null;
  rawSellerSku?: string | null;
  parentSku?: string | null;
  referenceSku?: string | null;
  sku: string | null;
  normalizedSku?: string | null;
  skuNormalizationSource?: string | null;
  skuNormalizationReason?: string | null;
  productName: string;
  variation: string | null;
  quantity: number;
  unitPrice: number;
  lineSubtotal: number;
  lineDiscount: number;
  priceInitial?: number;
  priceAfterDiscount?: number;
  returnedQuantity?: number;
  totalDiscount?: number;
  discountSeller?: number;
  discountShopee?: number;
  productWeightGrams?: number;
  orderProductCount?: number;
  totalWeightGrams?: number;
  voucherSeller?: number;
  cashbackCoin?: number;
  voucherShopee?: number;
  bundleDiscount?: number;
  bundleDiscountShopee?: number;
  bundleDiscountSeller?: number;
  shopeeCoinDiscount?: number;
  creditCardDiscount?: number;
  rawRow: Record<string, string>;
};

export type CanonicalOrder = {
  platform: MarketplaceIntakePlatform;
  externalId: string;
  status: string | null;
  substatus: string | null;
  paymentMethodLabel: string | null;
  shipByDeadlineAt?: string | null;
  createdAt: string | null;
  paidAt: string | null;
  rtsAt: string | null;
  shippedAt?: string | null;
  deliveredAt: string | null;
  canceledAt?: string | null;
  trackingNumber: string | null;
  shippingProvider: string | null;
  deliveryOption: string | null;
  customerUsername: string | null;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail?: string | null;
  country?: string | null;
  province: string | null;
  city: string | null;
  district: string | null;
  village?: string | null;
  postalCode: string | null;
  address: string | null;
  addressNotes: string | null;
  buyerNote?: string | null;
  rawAddress: string | null;
  shippingCost: number;
  orderAmount: number;
  totalWeightGrams?: number | null;
  buyerPaidAmount?: number;
  totalPaymentAmount?: number;
  estimatedShippingCost?: number;
  shippingFeeEstimatedDeduction?: number;
  returnShippingCost?: number;
  lines: CanonicalLine[];
  rawMeta: Record<string, unknown>;
};

type PreviewLineStatus = 'identified' | 'not_identified' | 'store_unmapped' | 'entity_mismatch';

export type PreviewOrderStatus = 'ready' | 'needs_review';

export type PreviewStoreResolution = 'single_store' | 'dominant_amount' | 'unclassified' | 'ambiguous';

export type MarketplaceIntakeSuggestionCandidate = {
  entityKey: string;
  entityLabel: string;
  customId: string | null;
  scalevBundleId: number;
  storeName: string | null;
  storeCandidates: string[];
  classifierLabel: string | null;
  score: number;
  source: 'remembered' | 'catalog' | 'manual' | 'companion';
};

export type MarketplaceIntakePreviewLine = {
  lineIndex: number;
  lineStatus: PreviewLineStatus;
  issueCodes: string[];
  rawPlatformSkuId: string | null;
  rawSellerSku: string | null;
  mpSku: string | null;
  normalizedSku: string | null;
  skuNormalizationSource: string | null;
  skuNormalizationReason: string | null;
  mpProductName: string;
  mpVariation: string | null;
  quantity: number;
  unitPrice: number;
  lineSubtotal: number;
  lineDiscount: number;
  detectedCustomId: string | null;
  matchedEntityType: 'bundle' | null;
  matchedEntityKey: string | null;
  matchedEntityLabel: string | null;
  matchedEntitySource: string | null;
  matchedScalevProductId: number | null;
  matchedScalevVariantId: number | null;
  matchedScalevBundleId: number | null;
  matchedRuleId: number | null;
  matchedRuleLabel: string | null;
  mappedSourceStoreId: number | null;
  mappedStoreName: string | null;
  matchSignature: string;
  suggestionCandidates: MarketplaceIntakeSuggestionCandidate[];
  selectedSuggestion: MarketplaceIntakeSuggestionCandidate | null;
  rawRow: Record<string, string>;
};

export type MarketplaceIntakePreviewOrder = {
  externalOrderId: string;
  orderStatus: PreviewOrderStatus;
  finalSourceStoreId: number | null;
  finalStoreName: string | null;
  finalStoreResolution: PreviewStoreResolution;
  issueCodes: string[];
  lineCount: number;
  identifiedLineCount: number;
  classifiedLineCount: number;
  issueCount: number;
  isMixedStore: boolean;
  hasUnidentified: boolean;
  customerLabel: string | null;
  recipientName: string | null;
  trackingNumber: string | null;
  paymentMethodLabel: string | null;
  shippingProvider: string | null;
  deliveryOption: string | null;
  orderAmount: number;
  rawMeta: Record<string, unknown>;
  lines: MarketplaceIntakePreviewLine[];
};

export type MarketplaceIntakePreviewSummary = {
  totalOrders: number;
  totalLines: number;
  readyOrders: number;
  needsReviewOrders: number;
  mixedStoreOrders: number;
  identifiedLines: number;
  classifiedLines: number;
  unidentifiedLines: number;
  unresolvedStoreLines: number;
};

export type MarketplaceIntakePreview = {
  source: {
    id: number | null;
    sourceKey: string;
    sourceLabel: string;
    platform: MarketplaceIntakePlatform;
    businessId: number;
    businessCode: string;
    allowedStores: string[];
  };
  filename: string;
  sourceOrderDate: string | null;
  sourceHeaders: string[];
  fingerprint: string;
  shopeeAmountVersion?: 2;
  legacyShopeeFingerprint?: string;
  rowCount: number;
  platform: MarketplaceIntakePlatform;
  generatedAt: string;
  summary: MarketplaceIntakePreviewSummary;
  orders: MarketplaceIntakePreviewOrder[];
};

export type MarketplaceIntakeManualSelectionInput = {
  externalOrderId: string;
  lineIndex: number;
  scalevBundleId: number;
  mappedStoreName?: string | null;
};
