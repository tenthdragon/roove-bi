import { assertLazadaSingleItem, lazadaSingleId } from '../marketplace-lazada-identity';
import { moneyCents } from '../marketplace-parser/money';
import { resolveMarketplaceIntakeFeeFinancials } from '../marketplace-intake-fee';
import { resolveMarketplaceIntakeSourceConfig } from '../marketplace-intake-source-store-scopes';
import type { MarketplaceIntakePlatform } from '../marketplace-intake-sources';
import { createServiceSupabase } from '../service-supabase';
import { loadBusinessForSource, loadBundleCatalog } from './catalog';
import {
  buildCanonicalLineFromPreviewLine,
  buildLineFromBundleCandidate,
  mapSuggestionSourceToLineSource,
  summarizeOrderFromLines,
} from './classify';
import { isMissingTableError, getMissingSchemaMessage } from './schema';
import { buildSuggestionCandidateFromBundle } from './sku';
import { buildPreviewSummary } from './summary';
import type { MarketplaceIntakePreview, MarketplaceIntakeManualSelectionInput, BundleCatalogRow } from './types';
import { cleanText, inferSourceOrderDate, parseNumber, parseInteger, parseWeightGrams } from './values';

function extractMissingSchemaColumnName(error: any, tableName: string): string | null {
  const message = String(error?.message || '');
  const pattern = new RegExp(`Could not find the '([^']+)' column of '${tableName}' in the schema cache`, 'i');
  const match = message.match(pattern);
  return match?.[1] ? String(match[1]) : null;
}

async function insertRowsWithSchemaFallback<T extends Record<string, any>>(input: {
  table: string;
  rows: T[];
  removableColumns: string[];
  select?: string;
}) {
  const svc = createServiceSupabase();
  const removable = new Set(input.removableColumns);
  const removed = new Set<string>();
  let rows = input.rows.map((row) => ({ ...row }));

  while (true) {
    let query: any = svc.from(input.table).insert(rows, { count: 'exact' });
    if (input.select) {
      query = query.select(input.select);
    }

    const result = await query;
    if (!result.error) {
      if (result.count !== rows.length) {
        throw new Error('Hasil penyimpanan Marketplace tidak lengkap. Periksa jumlah data.');
      }
      return result;
    }

    const missingColumn = extractMissingSchemaColumnName(result.error, input.table);
    if (!missingColumn || !removable.has(missingColumn) || removed.has(missingColumn)) {
      if (isMissingTableError(result.error)) {
        throw new Error(getMissingSchemaMessage());
      }
      throw result.error;
    }

    rows = rows.map((row) => {
      const next = { ...row };
      delete next[missingColumn];
      return next;
    });
    removed.add(missingColumn);
  }
}

export async function saveMarketplaceIntakePreview(input: {
  workspaceId: string;
  preview: MarketplaceIntakePreview;
  uploadedByEmail: string | null;
  manualSelections?: MarketplaceIntakeManualSelectionInput[];
}) {
  const preview = input.preview;
  const sourceConfig = await resolveMarketplaceIntakeSourceConfig(input.workspaceId, preview?.source?.sourceKey);
  const business = await loadBusinessForSource(sourceConfig, input.workspaceId);

  if (!preview?.source || preview.source.sourceKey !== sourceConfig.sourceKey) {
    throw new Error(`Preview intake tidak valid untuk ${sourceConfig.sourceLabel}.`);
  }
  if (Number(preview.source.businessId || 0) !== business.id) {
    throw new Error('Business preview berubah. Refresh preview lalu coba simpan lagi.');
  }

  // Re-check the raw order at confirmation, including previews from older tabs.
  if (sourceConfig.platform === 'lazada') {
    const seen = new Set<string>();
    for (const order of preview.orders) {
      const row = order.lines[0]?.rawRow;
      const number = cleanText(row?.orderNumber);
      assertLazadaSingleItem(number || order.externalOrderId, order.lines, order.rawMeta?.orderItemIds);
      if (!number || seen.has(number) || order.externalOrderId !== lazadaSingleId(row) ||
          (order.rawMeta?.marketplaceOrderNumber && order.rawMeta.marketplaceOrderNumber !== number)) {
        throw new Error('Identitas pesanan Lazada tidak cocok. Periksa item dan buat ulang pratinjau.');
      }
      seen.add(number);
    }
  }

  if (sourceConfig.parserFamily === 'shopee' && preview.shopeeAmountVersion !== 2) {
    throw new Error('Format nominal Shopee sudah diperbarui. Buat ulang preview sebelum menyimpan.');
  }

  const bundleCatalog = await loadBundleCatalog(input.workspaceId, business.id);
  const bundleById = new Map<number, BundleCatalogRow>(bundleCatalog.map((bundle) => [bundle.scalev_bundle_id, bundle]));
  const selectionMap = new Map<string, MarketplaceIntakeManualSelectionInput>();
  for (const selection of input.manualSelections || []) {
    const key = `${selection.externalOrderId}::${selection.lineIndex}`;
    selectionMap.set(key, selection);
  }

  const normalizedOrders = await Promise.all((preview.orders || []).map(async (order) => {
    const lines = await Promise.all((order.lines || []).map(async (line) => {
      const canonicalLine = buildCanonicalLineFromPreviewLine(line);
      const selection = selectionMap.get(`${order.externalOrderId}::${line.lineIndex}`);

      if (selection) {
        const bundle = bundleById.get(Number(selection.scalevBundleId || 0));
        if (bundle) {
          const selectedStoreName = cleanText(selection.mappedStoreName);
          const fallbackStoreCandidates = selectedStoreName ? [selectedStoreName] : sourceConfig.allowedStores;
          const candidate = await buildSuggestionCandidateFromBundle(
            bundle,
            sourceConfig,
            'manual',
            99999,
            {
              preferredStoreName: selectedStoreName,
              textHints: [line.mpProductName, line.mpVariation],
              fallbackStoreCandidates,
            },
          );

          if (selectedStoreName && sourceConfig.allowedStores.includes(selectedStoreName)) {
            return buildLineFromBundleCandidate(canonicalLine, line.lineIndex, {
              ...candidate,
              storeName: selectedStoreName,
              storeCandidates: Array.from(new Set([selectedStoreName, ...(candidate.storeCandidates || [])])),
              source: 'manual',
            }, 'manual');
          }

          if (candidate.storeName && sourceConfig.allowedStores.includes(candidate.storeName)) {
            return buildLineFromBundleCandidate(canonicalLine, line.lineIndex, candidate, 'manual');
          }
        }
      }

      const previewCandidate = line.selectedSuggestion;
      if (previewCandidate?.storeName && sourceConfig.allowedStores.includes(previewCandidate.storeName)) {
        return buildLineFromBundleCandidate(
          canonicalLine,
          line.lineIndex,
          previewCandidate,
          mapSuggestionSourceToLineSource(previewCandidate.source),
        );
      }

      return line;
    }));

    return summarizeOrderFromLines({
      platform: sourceConfig.platform,
      externalId: order.externalOrderId,
      status: String(order.rawMeta?.status || '') || null,
      substatus: String(order.rawMeta?.substatus || '') || null,
      paymentMethodLabel: order.paymentMethodLabel,
      createdAt: String(order.rawMeta?.createdAt || '') || null,
      paidAt: String(order.rawMeta?.paidAt || '') || null,
      rtsAt: String(order.rawMeta?.rtsAt || '') || null,
      shippedAt: String(order.rawMeta?.shippedAt || '') || null,
      deliveredAt: String(order.rawMeta?.deliveredAt || '') || null,
      canceledAt: String(order.rawMeta?.canceledAt || '') || null,
      trackingNumber: order.trackingNumber,
      shippingProvider: order.shippingProvider,
      deliveryOption: order.deliveryOption,
      customerUsername: String(order.rawMeta?.customerUsername || '') || null,
      customerName: order.recipientName,
      customerPhone: String(order.rawMeta?.customerPhone || '') || null,
      customerEmail: String(order.rawMeta?.customerEmail || '') || null,
      country: String(order.rawMeta?.country || '') || null,
      province: String(order.rawMeta?.province || '') || null,
      city: String(order.rawMeta?.city || '') || null,
      district: String(order.rawMeta?.district || '') || null,
      village: String(order.rawMeta?.village || '') || null,
      postalCode: String(order.rawMeta?.postalCode || '') || null,
      address: String(order.rawMeta?.address || '') || null,
      addressNotes: String(order.rawMeta?.addressNotes || '') || null,
      rawAddress: String(order.rawMeta?.rawAddress || '') || null,
      shippingCost: Number(order.rawMeta?.shippingCost || 0) || 0,
      orderAmount: order.orderAmount,
      lines: lines.map((line) => ({
        rawPlatformSkuId: line.rawPlatformSkuId,
        rawSellerSku: line.rawSellerSku,
        sku: line.mpSku,
        normalizedSku: line.normalizedSku,
        skuNormalizationSource: line.skuNormalizationSource,
        skuNormalizationReason: line.skuNormalizationReason,
        productName: line.mpProductName,
        variation: line.mpVariation,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        lineSubtotal: line.lineSubtotal,
        lineDiscount: line.lineDiscount,
        rawRow: line.rawRow,
      })),
      rawMeta: {
        ...(sourceConfig.platform === 'lazada' ? {
          marketplaceOrderNumber: cleanText(order.lines[0].rawRow.orderNumber),
          orderItemIds: [cleanText(order.lines[0].rawRow.orderItemId) || cleanText(order.lines[0].rawRow.lazadaId)].filter(Boolean),
        } : {}),
        marketplaceStatus: String(order.rawMeta?.marketplaceStatus || ''),
        cancellationStatus: String(order.rawMeta?.cancellationStatus || ''),
        shipByDeadlineAt: String(order.rawMeta?.shipByDeadlineAt || ''),
        buyerPaidAmount: Number(order.rawMeta?.buyerPaidAmount || 0) || 0,
        totalPaymentAmount: Number(order.rawMeta?.totalPaymentAmount || 0) || 0,
        estimatedShippingCost: Number(order.rawMeta?.estimatedShippingCost || 0) || 0,
        shippingFeeEstimatedDeduction: Number(order.rawMeta?.shippingFeeEstimatedDeduction || 0) || 0,
        returnShippingCost: Number(order.rawMeta?.returnShippingCost || 0) || 0,
      },
    }, lines, []);
  }));

  const expectedIds = new Set(normalizedOrders.map(order => order.externalOrderId));
  if (!expectedIds.size || expectedIds.size !== normalizedOrders.length ||
      normalizedOrders.some(order => !cleanText(order.externalOrderId) || !order.lines.length)) {
    throw new Error('Nomor pesanan kosong, ganda atau tanpa rincian. Periksa kembali file.');
  }
  const summary = buildPreviewSummary(normalizedOrders);
  if (summary.needsReviewOrders > 0 || summary.unidentifiedLines > 0 || summary.unresolvedStoreLines > 0) {
    throw new Error('Masih ada order yang belum siap. Selesaikan identifikasi SKU dulu sebelum menyimpan.');
  }

  const sourceOrderDate = preview.sourceOrderDate || inferSourceOrderDate(normalizedOrders.map((order) => ({
    platform: sourceConfig.platform,
    externalId: order.externalOrderId,
    status: String(order.rawMeta?.status || '') || null,
    substatus: String(order.rawMeta?.substatus || '') || null,
    paymentMethodLabel: order.paymentMethodLabel,
    createdAt: String(order.rawMeta?.createdAt || '') || null,
    paidAt: String(order.rawMeta?.paidAt || '') || null,
    rtsAt: String(order.rawMeta?.rtsAt || '') || null,
    shippedAt: String(order.rawMeta?.shippedAt || '') || null,
    deliveredAt: String(order.rawMeta?.deliveredAt || '') || null,
    canceledAt: String(order.rawMeta?.canceledAt || '') || null,
    trackingNumber: order.trackingNumber,
    shippingProvider: order.shippingProvider,
    deliveryOption: order.deliveryOption,
    customerUsername: String(order.rawMeta?.customerUsername || '') || null,
    customerName: order.recipientName,
    customerPhone: String(order.rawMeta?.customerPhone || '') || null,
    customerEmail: String(order.rawMeta?.customerEmail || '') || null,
    country: String(order.rawMeta?.country || '') || null,
    province: String(order.rawMeta?.province || '') || null,
    city: String(order.rawMeta?.city || '') || null,
    district: String(order.rawMeta?.district || '') || null,
    village: String(order.rawMeta?.village || '') || null,
    postalCode: String(order.rawMeta?.postalCode || '') || null,
    address: String(order.rawMeta?.address || '') || null,
    addressNotes: String(order.rawMeta?.addressNotes || '') || null,
    rawAddress: String(order.rawMeta?.rawAddress || '') || null,
    shippingCost: Number(order.rawMeta?.shippingCost || 0) || 0,
    orderAmount: order.orderAmount,
    lines: [],
    rawMeta: {
      marketplaceStatus: String(order.rawMeta?.marketplaceStatus || ''),
      cancellationStatus: String(order.rawMeta?.cancellationStatus || ''),
      shipByDeadlineAt: String(order.rawMeta?.shipByDeadlineAt || ''),
      buyerPaidAmount: Number(order.rawMeta?.buyerPaidAmount || 0) || 0,
      totalPaymentAmount: Number(order.rawMeta?.totalPaymentAmount || 0) || 0,
      estimatedShippingCost: Number(order.rawMeta?.estimatedShippingCost || 0) || 0,
      shippingFeeEstimatedDeduction: Number(order.rawMeta?.shippingFeeEstimatedDeduction || 0) || 0,
      returnShippingCost: Number(order.rawMeta?.returnShippingCost || 0) || 0,
    },
  })));
  if (!sourceOrderDate) {
    throw new Error(`Tanggal order file tidak bisa ditentukan. Pastikan file ${sourceConfig.sourceLabel} memiliki waktu order yang valid.`);
  }

  const sourceHeaders = Array.from(new Set(
    Array.isArray(preview.sourceHeaders)
      ? preview.sourceHeaders.map((header) => String(header || '').trim()).filter(Boolean)
      : normalizedOrders.flatMap((order) => order.lines.flatMap((line) => Object.keys(line.rawRow || {}))),
  ));

  const rawSnapshot = {
    kind: 'marketplace_intake_raw_snapshot',
    version: 1,
    source: preview.source,
    filename: preview.filename,
    sourceOrderDate,
    sourceHeaders,
    fingerprint: preview.fingerprint,
    rowCount: preview.rowCount,
    generatedAt: preview.generatedAt,
    summary,
    orders: normalizedOrders.map((order) => ({
      externalOrderId: order.externalOrderId,
      customerLabel: order.customerLabel,
      recipientName: order.recipientName,
      trackingNumber: order.trackingNumber,
      rawMeta: order.rawMeta || {},
      lines: (order.lines || []).map((line) => ({
        lineIndex: line.lineIndex,
        rawRow: line.rawRow || {},
      })),
    })),
  };

  const fingerprint = String(preview.fingerprint || '').trim();
  if (!fingerprint) {
    throw new Error('Fingerprint preview tidak valid. Refresh preview lalu coba simpan lagi.');
  }

  const legacy = sourceConfig.parserFamily === 'shopee' ? preview.legacyShopeeFingerprint : undefined;
  const duplicateQuery = createServiceSupabase()
    .from('marketplace_intake_batches')
    .select('id')
    .eq('workspace_id', input.workspaceId)
    .eq('source_key', sourceConfig.sourceKey)
    .eq('business_code', business.business_code);
  const duplicateRes = await (legacy && /^[a-f0-9]{64}$/.test(legacy)
    ? duplicateQuery.in('batch_fingerprint', [fingerprint, legacy]).limit(1)
    : duplicateQuery.eq('batch_fingerprint', fingerprint)
  ).maybeSingle();

  if (duplicateRes.error && !isMissingTableError(duplicateRes.error)) {
    throw duplicateRes.error;
  }
  if (duplicateRes.data?.id) {
    throw new Error(`File identik ini sudah pernah disimpan sebagai batch #${duplicateRes.data.id}. Upload duplikat tidak diizinkan.`);
  }

  const svc = createServiceSupabase();
  const batchInsert = {
    workspace_id: input.workspaceId,
    source_id: null,
    source_key: sourceConfig.sourceKey,
    source_label: sourceConfig.sourceLabel,
    platform: sourceConfig.platform,
    business_id: business.id,
    business_code: business.business_code,
    filename: preview.filename,
    source_order_date: sourceOrderDate,
    batch_fingerprint: fingerprint,
    source_headers: sourceHeaders,
    file_size_bytes: null,
    review_status: 'confirmed',
    total_orders: summary.totalOrders,
    total_lines: summary.totalLines,
    ready_orders: summary.readyOrders,
    needs_review_orders: summary.needsReviewOrders,
    mixed_store_orders: summary.mixedStoreOrders,
    identified_lines: summary.identifiedLines,
    classified_lines: summary.classifiedLines,
    unidentified_lines: summary.unidentifiedLines,
    unresolved_store_lines: summary.unresolvedStoreLines,
    uploaded_by_email: input.uploadedByEmail,
    summary,
    raw_snapshot: rawSnapshot,
    confirmed_at: new Date().toISOString(),
  };

  const batchRes = await svc
    .from('marketplace_intake_batches')
    .insert(batchInsert)
    .select('id')
    .single();

  if (batchRes.error) {
    if (isMissingTableError(batchRes.error)) throw new Error(getMissingSchemaMessage());
    throw batchRes.error;
  }

  const batchId = Number(batchRes.data.id);
  if (!Number.isSafeInteger(batchId) || batchId <= 0) {
    throw new Error('ID batch tidak dapat dikonfirmasi. Jangan unggah ulang sebelum diperiksa.');
  }

  try {
    const orderRows = normalizedOrders.map((order) => {
      const marketplaceFeeFinancials = resolveMarketplaceIntakeFeeFinancials({
        platform: String(order.rawMeta?.platform || ''),
        orderAmount: order.orderAmount,
        buyerPaidAmount: Number(order.rawMeta?.buyerPaidAmount || 0) || 0,
        totalPaymentAmount: Number(order.rawMeta?.totalPaymentAmount || 0) || 0,
        shippingCost: Number(order.rawMeta?.shippingCostBuyer ?? order.rawMeta?.shippingCost ?? 0) || 0,
        lines: (order.lines || []).map((line) => ({
          lineSubtotal: line.lineSubtotal,
          quantity: line.quantity,
          rawRow: line.rawRow,
        })),
      });
      const rawMeta = {
        ...(order.rawMeta || {}),
        marketplaceFeeAmount: marketplaceFeeFinancials.amount,
        marketplaceFeeSource: marketplaceFeeFinancials.source,
        marketplaceFeeFinancials,
      };

      return {
        workspace_id: input.workspaceId,
        batch_id: batchId,
        external_order_id: order.externalOrderId,
        order_status: order.orderStatus,
        final_source_store_id: null,
        final_store_name: order.finalStoreName,
        final_store_resolution: order.finalStoreResolution,
        issue_codes: order.issueCodes || [],
        line_count: order.lineCount,
        identified_line_count: order.identifiedLineCount,
        classified_line_count: order.classifiedLineCount,
        issue_count: order.issueCount,
        is_mixed_store: order.isMixedStore,
        has_unidentified: order.hasUnidentified,
        customer_label: order.customerLabel,
        recipient_name: order.recipientName,
        tracking_number: order.trackingNumber,
        payment_method_label: order.paymentMethodLabel,
        shipping_provider: order.shippingProvider,
        delivery_option: order.deliveryOption,
        order_amount: order.orderAmount,
        mp_order_status: String(order.rawMeta?.marketplaceStatus || order.rawMeta?.status || '') || null,
        mp_cancel_return_status: String(order.rawMeta?.cancellationStatus || order.rawMeta?.substatus || '') || null,
        mp_ship_by_deadline_at: String(order.rawMeta?.shipByDeadlineAt || '') || null,
        mp_order_created_at: String(order.rawMeta?.createdAt || '') || null,
        mp_payment_paid_at: String(order.rawMeta?.paidAt || '') || null,
        mp_ready_to_ship_at: String(order.rawMeta?.rtsAt || '') || null,
        mp_order_completed_at: String(order.rawMeta?.deliveredAt || '') || null,
        mp_customer_username: String(order.rawMeta?.customerUsername || '') || null,
        mp_customer_phone: String(order.rawMeta?.customerPhone || '') || null,
        mp_shipping_address: String(order.rawMeta?.address || '') || null,
        mp_shipping_district: String(order.rawMeta?.district || '') || null,
        mp_shipping_city: String(order.rawMeta?.city || '') || null,
        mp_shipping_province: String(order.rawMeta?.province || '') || null,
        mp_shipping_postal_code: String(order.rawMeta?.postalCode || '') || null,
        mp_raw_shipping_address: String(order.rawMeta?.rawAddress || '') || null,
        mp_buyer_note: String(order.rawMeta?.buyerNote || '') || null,
        mp_seller_note: String(order.rawMeta?.addressNotes || '') || null,
        mp_buyer_paid_amount: Number(order.rawMeta?.buyerPaidAmount || 0) || 0,
        mp_total_payment_amount: Number(order.rawMeta?.totalPaymentAmount || 0) || 0,
        mp_shipping_cost_buyer: Number(order.rawMeta?.shippingCostBuyer ?? order.rawMeta?.shippingCost ?? 0) || 0,
        mp_estimated_shipping_cost: Number(order.rawMeta?.estimatedShippingCost || 0) || 0,
        mp_shipping_fee_estimated_deduction: Number(
          order.rawMeta?.shippingFeeEstimatedDeduction
          ?? order.rawMeta?.shippingDiscountCompany
          ?? 0,
        ) || 0,
        mp_return_shipping_cost: Number(order.rawMeta?.returnShippingCost || 0) || 0,
        mp_marketplace_fee_amount: marketplaceFeeFinancials.present ? marketplaceFeeFinancials.amount : null,
        shipment_date: null,
        warehouse_status: 'staged',
        warehouse_note: null,
        warehouse_updated_at: null,
        warehouse_updated_by_email: null,
        raw_meta: rawMeta,
      };
    });

    const ordersRes = await insertRowsWithSchemaFallback({
      table: 'marketplace_intake_orders',
      rows: orderRows,
      select: 'id, external_order_id',
      removableColumns: [
        'mp_order_status',
        'mp_cancel_return_status',
        'mp_ship_by_deadline_at',
        'mp_order_created_at',
        'mp_payment_paid_at',
        'mp_ready_to_ship_at',
        'mp_order_completed_at',
        'mp_customer_username',
        'mp_customer_phone',
        'mp_shipping_address',
        'mp_shipping_district',
        'mp_shipping_city',
        'mp_shipping_province',
        'mp_shipping_postal_code',
        'mp_raw_shipping_address',
        'mp_buyer_note',
        'mp_seller_note',
        'mp_buyer_paid_amount',
        'mp_total_payment_amount',
        'mp_shipping_cost_buyer',
        'mp_estimated_shipping_cost',
        'mp_shipping_fee_estimated_deduction',
        'mp_return_shipping_cost',
        'mp_marketplace_fee_amount',
      ],
    });

    const orderIdByExternalId = new Map<string, number>();
    const insertedIds = new Set<number>();
    for (const row of ordersRes.data || []) {
      const id = Number(row.id);
      if (!Number.isSafeInteger(id) || id <= 0 || insertedIds.has(id) ||
          !expectedIds.has(row.external_order_id) || orderIdByExternalId.has(row.external_order_id)) {
        throw new Error('Hasil penyimpanan pesanan tidak lengkap atau tidak cocok.');
      }
      insertedIds.add(id);
      orderIdByExternalId.set(row.external_order_id, id);
    }
    if (orderIdByExternalId.size !== expectedIds.size) {
      throw new Error('Hasil penyimpanan pesanan tidak lengkap. Coba pecah file menjadi lebih kecil.');
    }

    const lineRows = normalizedOrders.flatMap((order) => {
      const intakeOrderId = orderIdByExternalId.get(order.externalOrderId);
      if (!intakeOrderId) throw new Error('ID pesanan tidak lengkap.');
      return (order.lines || []).map((line) => ({
      workspace_id: input.workspaceId,
      intake_order_id: intakeOrderId,
      line_index: line.lineIndex,
      line_status: line.lineStatus,
      issue_codes: line.issueCodes || [],
      raw_platform_sku_id: line.rawPlatformSkuId,
      raw_seller_sku: line.rawSellerSku,
      mp_sku: line.mpSku,
      normalized_sku: line.normalizedSku,
      sku_normalization_source: line.skuNormalizationSource,
      sku_normalization_reason: line.skuNormalizationReason,
      mp_product_name: line.mpProductName,
      mp_variation: line.mpVariation,
      mp_parent_sku: String(line.rawRow?.['SKU Induk'] || '') || null,
      mp_reference_sku: String(line.rawRow?.['Nomor Referensi SKU'] || '') || null,
      quantity: line.quantity,
      unit_price: line.unitPrice,
      line_subtotal: line.lineSubtotal,
      line_discount: line.lineDiscount,
      mp_price_initial: sourceConfig.parserFamily === 'shopee'
        ? (moneyCents(line.rawRow?.['Harga Awal']) ?? 0) / 100
        : parseNumber(line.rawRow?.['Harga Awal']) || parseNumber(line.rawRow?.['SKU Unit Original Price']),
      mp_price_after_discount: sourceConfig.parserFamily === 'shopee'
        ? line.unitPrice
        : parseNumber(line.rawRow?.['Harga Setelah Diskon'])
        || (
          parseNumber(line.rawRow?.['SKU Subtotal After Discount']) > 0
            ? parseNumber(line.rawRow?.['SKU Subtotal After Discount']) / Math.max(line.quantity, 1)
            : 0
        )
        || line.unitPrice,
      mp_returned_quantity: parseInteger(line.rawRow?.['Returned quantity']),
      mp_total_discount: parseNumber(line.rawRow?.['Total Diskon'])
        || parseNumber(line.rawRow?.['SKU Seller Discount']) + parseNumber(line.rawRow?.['SKU Platform Discount']),
      mp_discount_seller: sourceConfig.parserFamily === 'shopee'
        ? (moneyCents(line.rawRow?.['Diskon Dari Penjual']) ?? 0) / 100
        : parseNumber(line.rawRow?.['Diskon Dari Penjual']) || parseNumber(line.rawRow?.['SKU Seller Discount']),
      mp_discount_shopee: sourceConfig.parserFamily === 'shopee'
        ? (moneyCents(line.rawRow?.['Diskon Dari Shopee']) ?? 0) / 100
        : parseNumber(line.rawRow?.['Diskon Dari Shopee']) || parseNumber(line.rawRow?.['SKU Platform Discount']),
      mp_product_weight_grams: parseNumber(line.rawRow?.['Berat Produk']) || parseWeightGrams(line.rawRow?.['Weight(kg)']) || 0,
      mp_order_product_count: parseInteger(line.rawRow?.['Jumlah Produk di Pesan']) || parseInteger(line.rawRow?.Quantity),
      mp_total_weight_grams: parseNumber(line.rawRow?.['Total Berat']) || parseWeightGrams(line.rawRow?.['Weight(kg)']) || 0,
      mp_voucher_seller: parseNumber(line.rawRow?.['Voucher Ditanggung Penjual']),
      mp_cashback_coin: parseNumber(line.rawRow?.['Cashback Koin']),
      mp_voucher_shopee: parseNumber(line.rawRow?.['Voucher Ditanggung Shopee']),
      mp_bundle_discount: parseNumber(line.rawRow?.['Paket Diskon']),
      mp_bundle_discount_shopee: parseNumber(line.rawRow?.['Paket Diskon (Diskon dari Shopee)']),
      mp_bundle_discount_seller: parseNumber(line.rawRow?.['Paket Diskon (Diskon dari Penjual)']),
      mp_shopee_coin_discount: parseNumber(line.rawRow?.['Potongan Koin Shopee']),
      mp_credit_card_discount: parseNumber(line.rawRow?.['Diskon Kartu Kredit']),
      detected_custom_id: line.detectedCustomId,
      matched_entity_type: line.matchedEntityType,
      matched_entity_key: line.matchedEntityKey,
      matched_entity_label: line.matchedEntityLabel,
      matched_entity_source: line.matchedEntitySource,
      matched_scalev_product_id: null,
      matched_scalev_variant_id: null,
      matched_scalev_bundle_id: line.matchedScalevBundleId,
      matched_rule_id: null,
      mapped_source_store_id: null,
      mapped_store_name: line.mappedStoreName,
      raw_row: line.rawRow || {},
      }));
    });

    if (lineRows.length > 0) {
      await insertRowsWithSchemaFallback({
        table: 'marketplace_intake_order_lines',
        rows: lineRows,
        removableColumns: [
          'raw_platform_sku_id',
          'raw_seller_sku',
          'normalized_sku',
          'sku_normalization_source',
          'sku_normalization_reason',
          'mp_parent_sku',
          'mp_reference_sku',
          'mp_price_initial',
          'mp_price_after_discount',
          'mp_returned_quantity',
          'mp_total_discount',
          'mp_discount_seller',
          'mp_discount_shopee',
          'mp_product_weight_grams',
          'mp_order_product_count',
          'mp_total_weight_grams',
          'mp_voucher_seller',
          'mp_cashback_coin',
          'mp_voucher_shopee',
          'mp_bundle_discount',
          'mp_bundle_discount_shopee',
          'mp_bundle_discount_seller',
          'mp_shopee_coin_discount',
          'mp_credit_card_discount',
        ],
      });
    }

    const manualMemoryUpsertMap = new Map<string, {
    source_key: string;
    source_label: string;
    platform: MarketplaceIntakePlatform;
    business_id: number;
    business_code: string;
    match_signature: string;
    mp_sku: string | null;
    mp_product_name: string;
    mp_variation: string | null;
    target_entity_type: 'bundle';
    target_entity_key: string | null;
    target_entity_label: string | null;
    target_custom_id: string | null;
    scalev_bundle_id: number | null;
    mapped_store_name: string | null;
    usage_count: number;
    created_by_email: string | null;
    updated_by_email: string | null;
    last_confirmed_at: string;
    is_active: true;
    }>();

    for (const order of normalizedOrders) {
      for (const line of order.lines || []) {
        const shouldRemember = (line.issueCodes || []).includes('manual_match_confirmed')
          || (line.issueCodes || []).includes('remembered_manual_match');
        if (!shouldRemember || !line.matchSignature) continue;

        const key = [
          sourceConfig.sourceKey,
          business.business_code,
          line.matchSignature,
        ].join('::');

        const nextRow = {
          workspace_id: input.workspaceId,
          source_key: sourceConfig.sourceKey,
          source_label: sourceConfig.sourceLabel,
          platform: sourceConfig.platform,
          business_id: business.id,
          business_code: business.business_code,
          match_signature: line.matchSignature,
          mp_sku: line.mpSku,
          mp_product_name: line.mpProductName,
          mp_variation: line.mpVariation,
          target_entity_type: 'bundle' as const,
          target_entity_key: line.matchedEntityKey,
          target_entity_label: line.matchedEntityLabel,
          target_custom_id: line.detectedCustomId,
          scalev_bundle_id: line.matchedScalevBundleId,
          mapped_store_name: line.mappedStoreName,
          usage_count: 1,
          created_by_email: input.uploadedByEmail,
          updated_by_email: input.uploadedByEmail,
          last_confirmed_at: new Date().toISOString(),
          is_active: true as const,
        };

        const existing = manualMemoryUpsertMap.get(key);
        if (!existing) {
          manualMemoryUpsertMap.set(key, nextRow);
          continue;
        }

        const hasConflict = existing.scalev_bundle_id !== nextRow.scalev_bundle_id
          || existing.target_entity_key !== nextRow.target_entity_key
          || existing.mapped_store_name !== nextRow.mapped_store_name;
        if (hasConflict) {
          throw new Error(
            `Konflik memory manual untuk item "${line.mpProductName}". Ada lebih dari satu pilihan bundle untuk pola SKU yang sama dalam satu batch. Samakan pilihannya lalu coba simpan lagi.`,
          );
        }

        existing.usage_count += 1;
        existing.updated_by_email = input.uploadedByEmail;
        existing.last_confirmed_at = nextRow.last_confirmed_at;
        if (!existing.mp_sku && nextRow.mp_sku) existing.mp_sku = nextRow.mp_sku;
        if (!existing.mp_variation && nextRow.mp_variation) existing.mp_variation = nextRow.mp_variation;
      }
    }

    const manualMemoryUpserts = Array.from(manualMemoryUpsertMap.values());

    if (manualMemoryUpserts.length > 0) {
      const memoryRes = await svc
        .from('marketplace_intake_manual_memory')
        .upsert(manualMemoryUpserts, { onConflict: 'workspace_id,source_key,business_code,match_signature' });
      if (memoryRes.error && !isMissingTableError(memoryRes.error)) throw memoryRes.error;
    }

    return {
      batchId,
      summary,
    };
  } catch (error) {
    try {
      // Migration 119 cascades this batch to its orders and lines. Never
      // choose deletion targets from a potentially truncated insert response.
      const cleanup = await svc.from('marketplace_intake_batches').delete()
        .eq('workspace_id', input.workspaceId).eq('id', batchId).select('id').single();
      if (cleanup.error || Number(cleanup.data?.id) !== batchId) {
        throw cleanup.error || new Error('Batch tidak ditemukan saat pembersihan.');
      }
    } catch (cleanupError) {
      throw new Error(`Pembersihan batch #${batchId} belum terkonfirmasi. Jangan unggah ulang sebelum diperiksa.`,
        { cause: new AggregateError([error, cleanupError]) });
    }
    throw error;
  }
}
