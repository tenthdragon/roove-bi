import { fmtNumber } from './format';
import { cleanText } from './sku-matching';
import type { IssueCluster } from './sku-issues';

export function formatIssueDetailValues(values: string[] = [], fallback = '-') {
  const cleaned = Array.from(new Set((values || []).map((value) => cleanText(value)).filter(Boolean)));
  if (cleaned.length === 0) return fallback;
  if (cleaned.length === 1) return cleaned[0];
  if (cleaned.length <= 3) return cleaned.join(' • ');
  return `${cleaned.slice(0, 3).join(' • ')} • +${fmtNumber(cleaned.length - 3)} lainnya`;
}

export function describeIssueField(cluster: IssueCluster, field: string) {
  const hasSellerSku = Array.isArray(cluster.sellerSkus) && cluster.sellerSkus.length > 0;
  const hasMpSku = Array.isArray(cluster.mpSkus) && cluster.mpSkus.length > 0;
  const hasPlatformSkuId = Array.isArray(cluster.platformSkuIds) && cluster.platformSkuIds.length > 0;
  const hasVariation = Array.isArray(cluster.variations) && cluster.variations.length > 0;
  const hasEntity = Array.isArray(cluster.currentEntities) && cluster.currentEntities.length > 0;
  const hasStore = Array.isArray(cluster.currentStores) && cluster.currentStores.length > 0;

  if (field === 'sellerSku') {
    if (hasSellerSku) return { text: formatIssueDetailValues(cluster.sellerSkus), tone: 'ok' };
    if (hasPlatformSkuId || hasMpSku) return { text: 'Kosong, wajar karena matcher lain masih tersedia', tone: 'ok' };
    return { text: 'Kosong, butuh matcher lain untuk dinormalisasi', tone: 'problem' };
  }

  if (field === 'mpSku') {
    if (hasMpSku) return { text: formatIssueDetailValues(cluster.mpSkus), tone: 'ok' };
    if (hasSellerSku || hasPlatformSkuId) return { text: 'Kosong, wajar karena matcher lain sudah tersedia', tone: 'ok' };
    return { text: 'Kosong, butuh dibantu dari nama produk', tone: 'problem' };
  }

  if (field === 'platformSkuId') {
    if (hasPlatformSkuId) return { text: formatIssueDetailValues(cluster.platformSkuIds), tone: 'ok' };
    if (hasSellerSku || hasMpSku) return { text: 'Kosong, wajar karena matcher SKU lain sudah tersedia', tone: 'ok' };
    return { text: 'Kosong, butuh matcher lain', tone: 'problem' };
  }

  if (field === 'variation') {
    if (hasVariation) return { text: formatIssueDetailValues(cluster.variations), tone: 'ok' };
    return { text: 'Kosong, wajar kalau produk ini memang tidak punya varian', tone: 'ok' };
  }

  if (field === 'entity') {
    if (hasEntity) return { text: formatIssueDetailValues(cluster.currentEntities), tone: 'ok' };
    return { text: 'Belum match, butuh dipilih', tone: 'problem' };
  }

  if (field === 'store') {
    if (hasStore) return { text: formatIssueDetailValues(cluster.currentStores), tone: 'ok' };
    return cluster.issueKind === 'store_attribution'
      ? { text: 'Belum termapping, butuh dipilih', tone: 'problem' }
      : { text: 'Belum termapping, akan mengikuti hasil bundle dan store attribusi', tone: 'problem' };
  }

  return { text: '-', tone: 'ok' };
}

export function getIssueFieldToneColor(tone: string) {
  return tone === 'problem' ? '#fca5a5' : '#86efac';
}
