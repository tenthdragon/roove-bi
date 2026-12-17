import type { MarketplaceIntakeSuggestionCandidate as Candidate } from '@/lib/marketplace-intake';
import type { resolvePreviewOrders } from './preview';

export type ResolvedOrder = ReturnType<typeof resolvePreviewOrders>[number];
export type ResolvedLine = ResolvedOrder['lines'][number];

export function cleanText(value: unknown) {
  return String(value ?? '').trim();
}

export function getDefaultInlineFixNormalizedSku(line: ResolvedLine, candidate: Candidate | null) {
  const candidateCustomId = cleanText(candidate?.customId);
  if (candidateCustomId) return candidateCustomId;

  const effectiveCustomId = cleanText(line.effectiveCustomId);
  if (effectiveCustomId && effectiveCustomId !== cleanText(line.rawPlatformSkuId)) return effectiveCustomId;

  const rawSellerSku = cleanText(line.rawSellerSku);
  if (rawSellerSku) return rawSellerSku;

  const normalizedSku = cleanText(line.normalizedSku);
  if (normalizedSku && normalizedSku !== cleanText(line.rawPlatformSkuId)) return normalizedSku;

  return '';
}

export function getDefaultInlineFixReason(line: ResolvedLine) {
  return cleanText(line.skuNormalizationReason)
    || (
      line.rawPlatformSkuId
        ? 'Seller SKU kosong atau tidak stabil; intake memakai platform SKU ID sebagai matcher normalisasi.'
        : line.rawSellerSku
          ? 'SKU marketplace perlu dinormalisasi ke SKU internal sebelum klasifikasi.'
          : 'Seller SKU dan platform SKU ID kosong; intake memakai nama produk marketplace sebagai matcher normalisasi.'
    );
}

export function getInlineFixMatcherSummary(line: ResolvedLine) {
  if (cleanText(line.rawPlatformSkuId)) {
    return `Matcher utama: Platform SKU ID ${line.rawPlatformSkuId}`;
  }
  if (cleanText(line.rawSellerSku)) {
    return `Matcher utama: Seller SKU ${line.rawSellerSku}`;
  }
  if (cleanText(line.mpSku)) {
    return `Matcher utama: SKU marketplace ${line.mpSku}`;
  }
  if (cleanText(line.mpProductName)) {
    return cleanText(line.mpVariation)
      ? `Matcher utama: Nama produk + variation (${line.mpProductName} • ${line.mpVariation})`
      : `Matcher utama: Nama produk (${line.mpProductName})`;
  }
  return 'Matcher utama akan mengikuti field mentah yang tersedia pada line ini.';
}

export function getInlineFixMatcherPayload(line: ResolvedLine) {
  if (cleanText(line.rawPlatformSkuId)) {
    return {
      rawPlatformSkuId: line.rawPlatformSkuId,
      rawSellerSku: null,
      rawProductName: null,
      rawVariation: null,
    };
  }

  if (cleanText(line.rawSellerSku)) {
    return {
      rawPlatformSkuId: null,
      rawSellerSku: line.rawSellerSku,
      rawProductName: null,
      rawVariation: null,
    };
  }

  if (cleanText(line.mpSku)) {
    return {
      rawPlatformSkuId: null,
      rawSellerSku: line.mpSku,
      rawProductName: null,
      rawVariation: null,
    };
  }

  return {
    rawPlatformSkuId: null,
    rawSellerSku: null,
    rawProductName: line.mpProductName || null,
    rawVariation: line.mpVariation || null,
  };
}
