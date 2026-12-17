import { readMarketplaceSheet, type MarketplaceSheet } from '../marketplace-sheet';
import { resolveMarketplaceIntakeSourceConfig } from '../marketplace-intake-source-store-scopes';
import type { MarketplaceIntakeSourceConfig } from '../marketplace-intake-sources';
import { guessMarketplaceStoreFromTexts } from '../marketplace-intake-store';
import { listWorkspaceMarketplaceIntakeSourceConfigs } from '../marketplace-intake-workspace-sources';
import {
  loadBusinessForSource,
  loadBundleIdentifierLookup,
  loadBundleCatalog,
  loadManualMemoryMap,
  loadSkuAliasRules,
} from './catalog';
import { parseShopeeOrders } from './shopee';
import { classifyOrder } from './classify';
import { applySkuAliasesToOrders } from './sku';
import { buildPreviewSummary } from './summary';
import type { CanonicalOrder, MarketplaceIntakePreview, MarketplaceIntakePreviewOrder } from './types';
import { normalizeIdentifier, cleanText, inferSourceOrderDate } from './values';
import { detectParserFamilyFromHeaders, parseIntakeSheet } from './workbook';
import { createHash } from 'crypto';

function buildPreviewFingerprint(input: {
  sourceKey: string;
  businessCode: string;
  sourceOrderDate: string | null;
  orders: CanonicalOrder[];
}): string {
  const normalized = {
    sourceKey: input.sourceKey,
    businessCode: input.businessCode,
    sourceOrderDate: input.sourceOrderDate,
    orders: input.orders
      .slice()
      .sort((left, right) => left.externalId.localeCompare(right.externalId))
      .map((order) => ({
        externalId: order.externalId,
        createdAt: order.createdAt,
        paidAt: order.paidAt,
        trackingNumber: order.trackingNumber,
        orderAmount: order.orderAmount,
        lines: (order.lines || [])
          .slice()
          .sort((left, right) => {
            const leftKey = [left.sku || '', left.productName, left.variation || ''].join('|');
            const rightKey = [right.sku || '', right.productName, right.variation || ''].join('|');
            return leftKey.localeCompare(rightKey);
          })
          .map((line) => ({
            sku: line.sku,
            productName: line.productName,
            variation: line.variation,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            lineSubtotal: line.lineSubtotal,
            lineDiscount: line.lineDiscount,
          })),
      })),
  };

  return createHash('sha256')
    .update(JSON.stringify(normalized))
    .digest('hex');
}

function scoreSourceByFilename(sourceConfig: MarketplaceIntakeSourceConfig, filename: string): number {
  const haystack = normalizeIdentifier(filename);
  if (!haystack) return 0;

  let score = 0;
  const businessToken = normalizeIdentifier(sourceConfig.businessCode);
  if (businessToken && haystack.includes(businessToken)) score += 5000;

  const labelTokens = normalizeIdentifier(sourceConfig.sourceLabel)
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token.length >= 3 && !['upload', 'marketplace'].includes(token));
  for (const token of labelTokens) {
    if (haystack.includes(token)) score += token === businessToken ? 0 : 250;
  }

  return score;
}

async function detectMarketplaceIntakeSourceConfig(input: {
  workspaceId: string;
  sheet: MarketplaceSheet;
  filename: string;
}) {
  const parserFamily = detectParserFamilyFromHeaders(input.sheet.headers);
  if (parserFamily === 'none') {
    throw new Error('Format marketplace tidak dikenali. Gunakan export Shopee, TikTok Shop, Blibli, atau Lazada yang didukung.');
  }

  const candidateShells = (await listWorkspaceMarketplaceIntakeSourceConfigs(input.workspaceId, { uploadOnly: true }))
    .filter((config) => config.parserFamily === parserFamily);
  if (!candidateShells.length) {
    throw new Error('Source marketplace untuk format file ini belum aktif di intake.');
  }
  const candidates = await Promise.all(
    candidateShells.map((candidate) => resolveMarketplaceIntakeSourceConfig(input.workspaceId, candidate.sourceKey)),
  );
  if (candidates.length === 1) return { sourceConfig: candidates[0] };

  const parsed = parseIntakeSheet(input.sheet, parserFamily);
  const genericOrders = parsed.orders;
  const normalizedIdentifiers = Array.from(new Set(
    genericOrders
      .flatMap((order) => order.lines.map((line) => normalizeIdentifier(line.normalizedSku || line.sku)))
      .filter(Boolean),
  ));

  const sourceScores = await Promise.all(candidates.map(async (candidate) => {
    const business = await loadBusinessForSource(candidate, input.workspaceId);
    const identifierLookup = await loadBundleIdentifierLookup(input.workspaceId, business.id, normalizedIdentifiers);

    let bundleMatchCount = 0;
    let guessedStoreCount = 0;
    for (const order of genericOrders) {
      for (const line of order.lines || []) {
        const normalizedSku = normalizeIdentifier(line.normalizedSku || line.sku);
        if (normalizedSku && (identifierLookup.get(normalizedSku)?.length || 0) > 0) {
          bundleMatchCount += 1;
        }

        const guessedStore = guessMarketplaceStoreFromTexts(
          [line.productName, line.variation, line.rawSellerSku, line.sku],
          candidate.allowedStores,
        );
        if (guessedStore.resolution === 'guessed' && guessedStore.storeName) {
          guessedStoreCount += 1;
        }
      }
    }

    return {
      sourceConfig: candidate,
      score: (bundleMatchCount * 100) + (guessedStoreCount * 10) + scoreSourceByFilename(candidate, input.filename),
      bundleMatchCount,
      guessedStoreCount,
    };
  }));

  sourceScores.sort((left, right) => right.score - left.score);
  const best = sourceScores[0];
  const second = sourceScores[1];
  if (!best || best.score <= 0 || (second && best.score === second.score)) {
    const candidateLabels = sourceScores.map((item) => item.sourceConfig.sourceLabel).join(', ');
    throw new Error(`Source file ini ambigu. Saya mengenali format ${parserFamily.toUpperCase()}, tetapi tidak bisa memilih business secara unik antara: ${candidateLabels}. Gunakan nama file yang lebih jelas atau pecah file sesuai business.`);
  }

  return { sourceConfig: best.sourceConfig, parsed, parserFamily };
}

export async function previewMarketplaceIntake(input: {
  workspaceId: string;
  file: File;
  filenameOverride?: string | null;
  sourceKey?: string | null;
}): Promise<MarketplaceIntakePreview> {
  const sheet = cleanText(input.sourceKey) ? null : await readMarketplaceSheet(input.file);
  const detected = sheet ? await detectMarketplaceIntakeSourceConfig({
    workspaceId: input.workspaceId,
    sheet,
    filename: String(input.filenameOverride || input.file.name || ''),
  }) : null;
  const sourceConfig = detected?.sourceConfig
    ?? await resolveMarketplaceIntakeSourceConfig(input.workspaceId, input.sourceKey);
  const business = await loadBusinessForSource(sourceConfig, input.workspaceId);
  const data = sheet ?? await readMarketplaceSheet(input.file);
  if (sourceConfig.parserFamily === 'none' || sourceConfig.uploadEnabled === false) {
    throw new Error(`Source ${sourceConfig.sourceLabel} sudah terdaftar, tetapi parser upload intake-nya belum diaktifkan.`);
  }
  // Reuse the orders scored for automatic selection only for the resolved parser family.
  const { orders, rowCount, headers } = detected?.parserFamily === sourceConfig.parserFamily && detected.parsed
    ? detected.parsed
    : parseIntakeSheet(data, sourceConfig.parserFamily);
  const sourceOrderDate = inferSourceOrderDate(orders);
  const fingerprint = buildPreviewFingerprint({
    sourceKey: sourceConfig.sourceKey,
    businessCode: business.business_code,
    sourceOrderDate,
    orders,
  });
  const legacyShopeeFingerprint = sourceConfig.parserFamily === 'shopee'
    ? buildPreviewFingerprint({
        sourceKey: sourceConfig.sourceKey,
        businessCode: business.business_code,
        sourceOrderDate,
        orders: parseShopeeOrders(data.legacyShopeeRows ?? data.rows, 'legacyFingerprint'),
      })
    : undefined;
  const [bundleCatalog, manualMemoryMap, skuAliasRules] = await Promise.all([
    loadBundleCatalog(input.workspaceId, business.id),
    loadManualMemoryMap(input.workspaceId, business.id, sourceConfig),
    loadSkuAliasRules(input.workspaceId, sourceConfig, business),
  ]);
  const normalizedOrders = applySkuAliasesToOrders(orders, skuAliasRules);

  const normalizedIdentifiers = Array.from(new Set(
    normalizedOrders
      .flatMap((order) => order.lines.map((line) => normalizeIdentifier(line.normalizedSku || line.sku)))
      .filter(Boolean),
  ));
  const identifierLookup = await loadBundleIdentifierLookup(input.workspaceId, business.id, normalizedIdentifiers);

  const previewOrders: MarketplaceIntakePreviewOrder[] = [];
  for (const order of normalizedOrders) {
    previewOrders.push(await classifyOrder(order, identifierLookup, bundleCatalog, manualMemoryMap, business, sourceConfig));
  }
  previewOrders.sort((left, right) => left.externalOrderId.localeCompare(right.externalOrderId));

  return {
    source: {
      id: sourceConfig.id,
      sourceKey: sourceConfig.sourceKey,
      sourceLabel: sourceConfig.sourceLabel,
      platform: sourceConfig.platform,
      businessId: business.id,
      businessCode: business.business_code,
      allowedStores: sourceConfig.allowedStores,
    },
    filename: String(input.filenameOverride || input.file.name || `${sourceConfig.sourceKey}-upload`),
    sourceOrderDate,
    sourceHeaders: headers,
    fingerprint,
    ...(sourceConfig.parserFamily === 'shopee' ? { shopeeAmountVersion: 2 as const } : {}),
    ...(legacyShopeeFingerprint && legacyShopeeFingerprint !== fingerprint ? { legacyShopeeFingerprint } : {}),
    rowCount,
    platform: sourceConfig.platform,
    generatedAt: new Date().toISOString(),
    summary: buildPreviewSummary(previewOrders),
    orders: previewOrders,
  };
}
