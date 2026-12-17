import type { MarketplaceIntakeSourceConfig } from '../marketplace-intake-sources';
import { guessMarketplaceStoreFromTexts } from '../marketplace-intake-store';
import type {
  SkuAliasRuleRow,
  CanonicalLine,
  CanonicalOrder,
  BundleCatalogRow,
  MarketplaceIntakeSuggestionCandidate,
  ManualMemoryRow,
} from './types';
import { normalizeIdentifier, cleanText, normalizeLoose } from './values';

function countDefinedAliasMatchers(rule: SkuAliasRuleRow): number {
  return [
    rule.raw_platform_sku_id,
    rule.raw_seller_sku,
    rule.raw_product_name,
    rule.raw_variation,
  ].filter((value) => normalizeIdentifier(value).length > 0).length;
}

function matchSkuAliasRule(
  line: CanonicalLine,
  rule: SkuAliasRuleRow,
): { matched: boolean; specificity: number } {
  const checks: Array<[string | null | undefined, string | null | undefined]> = [
    [rule.raw_platform_sku_id, line.rawPlatformSkuId],
    [rule.raw_seller_sku, line.rawSellerSku || line.sku],
    [rule.raw_product_name, line.productName],
    [rule.raw_variation, line.variation],
  ];

  let specificity = 0;
  for (const [expected, actual] of checks) {
    const expectedNormalized = normalizeIdentifier(expected);
    if (!expectedNormalized) continue;
    const actualNormalized = normalizeIdentifier(actual);
    if (!actualNormalized || actualNormalized !== expectedNormalized) {
      return { matched: false, specificity: 0 };
    }
    specificity += 1;
  }

  return { matched: specificity > 0, specificity };
}

export function applySkuAliasesToOrders(
  orders: CanonicalOrder[],
  aliasRules: SkuAliasRuleRow[],
): CanonicalOrder[] {
  if (aliasRules.length === 0) return orders;

  return orders.map((order) => ({
    ...order,
    lines: order.lines.map((line) => {
      const rankedMatches = aliasRules
        .map((rule) => {
          const result = matchSkuAliasRule(line, rule);
          return result.matched ? { rule, specificity: result.specificity } : null;
        })
        .filter((entry): entry is { rule: SkuAliasRuleRow; specificity: number } => Boolean(entry))
        .sort((left, right) => {
          if (right.specificity !== left.specificity) return right.specificity - left.specificity;
          return countDefinedAliasMatchers(right.rule) - countDefinedAliasMatchers(left.rule);
        });

      if (rankedMatches.length === 0) return line;

      const strongestSpecificity = rankedMatches[0].specificity;
      const strongestMatches = rankedMatches.filter((entry) => entry.specificity === strongestSpecificity);
      const distinctNormalizedSkus = Array.from(new Set(
        strongestMatches.map((entry) => cleanText(entry.rule.normalized_sku)).filter(Boolean),
      ));

      if (distinctNormalizedSkus.length > 1) {
        throw new Error(
          `Konflik SKU alias untuk "${line.productName}". Ada lebih dari satu normalized SKU aktif untuk matcher yang sama.`,
        );
      }

      const winner = strongestMatches[0]?.rule;
      const normalizedSku = cleanText(winner?.normalized_sku);
      if (!winner || !normalizedSku) return line;

      const previousNormalizedSku = cleanText(line.normalizedSku) || cleanText(line.sku);
      const aliasReason = cleanText(winner.reason);
      const nextSource = normalizeIdentifier(winner.raw_platform_sku_id) && normalizeIdentifier(line.rawPlatformSkuId) === normalizeIdentifier(winner.raw_platform_sku_id)
        ? 'platform_sku_alias'
        : normalizeIdentifier(winner.raw_seller_sku)
          ? 'seller_sku_alias'
          : 'product_name_alias';

      if (normalizedSku === previousNormalizedSku) {
        return {
          ...line,
          skuNormalizationSource: line.skuNormalizationSource || nextSource,
          skuNormalizationReason: line.skuNormalizationReason || aliasReason,
        };
      }

      return {
        ...line,
        normalizedSku,
        skuNormalizationSource: nextSource,
        skuNormalizationReason: aliasReason,
      };
    }),
  }));
}

export function buildMatchSignature(line: Pick<CanonicalLine, 'sku' | 'normalizedSku' | 'productName' | 'variation'>): string {
  return [
    normalizeIdentifier(line.normalizedSku || line.sku) || '__blank__',
    normalizeIdentifier(line.productName) || '__blank__',
    normalizeIdentifier(line.variation) || '__blank__',
  ].join('|');
}

function getBundleDisplayLabel(bundle: Pick<BundleCatalogRow, 'display' | 'public_name' | 'name' | 'custom_id'>): string {
  return bundle.display || bundle.public_name || bundle.name || bundle.custom_id || 'Bundle';
}

export async function buildSuggestionCandidateFromBundle(
  bundle: BundleCatalogRow,
  sourceConfig: MarketplaceIntakeSourceConfig,
  source: 'remembered' | 'catalog' | 'manual',
  score: number,
  options?: {
    preferredStoreName?: string | null;
    textHints?: Array<string | null | undefined>;
    fallbackStoreCandidates?: string[] | null;
  },
): Promise<MarketplaceIntakeSuggestionCandidate> {
  const normalizedPreferredStore = String(options?.preferredStoreName || '').trim();
  if (normalizedPreferredStore && sourceConfig.allowedStores.includes(normalizedPreferredStore)) {
    return {
      entityKey: `bundle:${bundle.scalev_bundle_id}`,
      entityLabel: getBundleDisplayLabel(bundle),
      customId: bundle.custom_id,
      scalevBundleId: bundle.scalev_bundle_id,
      storeName: normalizedPreferredStore,
      storeCandidates: [normalizedPreferredStore],
      classifierLabel: 'Manual store selection',
      score,
      source,
    };
  }

  const guessedStore = guessMarketplaceStoreFromTexts(
    [
      bundle.display,
      bundle.public_name,
      bundle.name,
      ...(options?.textHints || []),
    ],
    sourceConfig.allowedStores,
  );
  const fallbackStoreCandidates = Array.from(new Set((options?.fallbackStoreCandidates || []).filter(Boolean)));
  const resolvedStoreCandidates = guessedStore.storeCandidates.length > 0
    ? guessedStore.storeCandidates
    : fallbackStoreCandidates;
  const resolvedClassifierLabel = guessedStore.classifierLabel
    || (resolvedStoreCandidates.length > 0 ? 'Pilih store manual' : null);

  return {
    entityKey: `bundle:${bundle.scalev_bundle_id}`,
    entityLabel: getBundleDisplayLabel(bundle),
    customId: bundle.custom_id,
    scalevBundleId: bundle.scalev_bundle_id,
    storeName: guessedStore.storeName,
    storeCandidates: resolvedStoreCandidates,
    classifierLabel: resolvedClassifierLabel,
    score,
    source,
  };
}

function scoreBundleCandidateForLine(line: CanonicalLine, bundle: BundleCatalogRow): number {
  const skuHint = line.normalizedSku || line.sku;
  const query = normalizeIdentifier([line.productName, line.variation, skuHint].filter(Boolean).join(' '));
  const compactQuery = normalizeLoose([line.productName, line.variation, skuHint].filter(Boolean).join(' '));
  const label = normalizeIdentifier([bundle.display, bundle.public_name, bundle.name].filter(Boolean).join(' '));
  const compactLabel = normalizeLoose([bundle.display, bundle.public_name, bundle.name, bundle.custom_id].filter(Boolean).join(' '));
  const compactCustomId = normalizeLoose(bundle.custom_id);
  const queryTokens = query.split(' ').filter(Boolean);
  const labelTokens = new Set(label.split(' ').filter(Boolean));
  const customIdText = String(bundle.custom_id || '').toUpperCase();

  let score = 0;
  if (!query && !compactQuery) return score;
  if (compactCustomId && compactQuery && compactCustomId === compactQuery) score += 500;
  if (compactCustomId && compactQuery && compactCustomId.startsWith(compactQuery)) score += 300;
  if (compactLabel && compactQuery && compactLabel.includes(compactQuery)) score += 250;
  if (label && query && label === query) score += 220;
  if (label && query && label.includes(query)) score += 180;
  if (query && label && query.includes(label)) score += 150;

  for (const token of queryTokens) {
    if (labelTokens.has(token)) score += 35;
  }

  if (queryTokens.includes('shaker')) {
    if (label.includes('shaker')) score += 160;
    if (compactCustomId.includes('shaker')) score += 160;
    if (label.startsWith('shaker') || compactCustomId.startsWith('shaker')) score += 220;
  }

  if (queryTokens.includes('mini')) {
    if (label.includes('mini')) score += 120;
    if (compactCustomId.includes('mini')) score += 120;
  }

  const comboCount = (customIdText.match(/\+/g) || []).length;
  if (comboCount > 0) {
    score -= comboCount * 40;
  }

  return score;
}

export async function buildSuggestionCandidates(
  line: CanonicalLine,
  bundleCatalog: BundleCatalogRow[],
  remembered: ManualMemoryRow | null,
  sourceConfig: MarketplaceIntakeSourceConfig,
): Promise<{
  suggestions: MarketplaceIntakeSuggestionCandidate[];
  selected: MarketplaceIntakeSuggestionCandidate | null;
}> {
  const seen = new Set<string>();
  const suggestions: MarketplaceIntakeSuggestionCandidate[] = [];
  let selected: MarketplaceIntakeSuggestionCandidate | null = null;

  if (remembered) {
    const rememberedBundle = bundleCatalog.find((bundle) => bundle.scalev_bundle_id === remembered.scalev_bundle_id);
    if (rememberedBundle) {
      const candidate = await buildSuggestionCandidateFromBundle(
        rememberedBundle,
        sourceConfig,
        'remembered',
        10000,
        {
          preferredStoreName: remembered.mapped_store_name || null,
          textHints: [line.productName, line.variation],
          fallbackStoreCandidates: sourceConfig.allowedStores,
        },
      );
      suggestions.push(candidate);
      selected = candidate;
      seen.add(candidate.entityKey);
    }
  }

  const ranked = bundleCatalog
    .map((bundle) => ({
      bundle,
      score: scoreBundleCandidateForLine(line, bundle),
    }))
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 8);

  for (const entry of ranked) {
    const candidate = await buildSuggestionCandidateFromBundle(
      entry.bundle,
      sourceConfig,
      'catalog',
      entry.score,
      {
        textHints: [line.productName, line.variation],
        fallbackStoreCandidates: sourceConfig.allowedStores,
      },
    );
    if (seen.has(candidate.entityKey)) continue;
    suggestions.push(candidate);
    seen.add(candidate.entityKey);
  }

  return {
    suggestions,
    selected,
  };
}

export function buildSkuNormalizationIssueCodes(line: Pick<CanonicalLine, 'skuNormalizationSource'>): string[] {
  return String(line.skuNormalizationSource || '').includes('alias')
    ? ['sku_alias_applied']
    : [];
}
