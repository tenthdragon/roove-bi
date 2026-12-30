import type { MarketplaceIntakeSuggestionCandidate as Candidate } from '@/lib/marketplace-intake';
import { cleanText, getInlineFixMatcherPayload, type ResolvedLine } from './sku-matching';

type Selection = {
  sourceKey: string;
  line: ResolvedLine;
  candidate: Candidate;
} & (
  | { mode: 'rule' }
  | { mode: 'inline' | 'entity_missing' | 'store_attribution'; normalizedSku: string; reason: string }
);

type RuleResult = { item?: { targetCustomId?: string | null; mappedStoreName?: string | null } };

async function postRule(path: 'sku-aliases' | 'manual-rules', payload: object, fallback: string): Promise<RuleResult> {
  const response = await fetch('/api/marketplace-intake/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || fallback);
  return result;
}

export async function saveSkuRule(selection: Selection) {
  const { mode, sourceKey, line, candidate } = selection;
  const normalizedSku = selection.mode === 'rule' ? null : selection.normalizedSku;
  const matcherPayload = getInlineFixMatcherPayload(line);
  const hasMatcher = Boolean(matcherPayload.rawPlatformSkuId || matcherPayload.rawSellerSku || matcherPayload.rawProductName);
  const shouldSaveAlias = hasMatcher && (mode === 'entity_missing' || (mode === 'inline' && (
    !cleanText(line.normalizedSku) || cleanText(line.normalizedSku) !== normalizedSku
    || line.effectiveIssueCodes.includes('custom_id_not_found')
    || line.effectiveIssueCodes.includes('custom_id_ambiguous')
  )));
  if (shouldSaveAlias) {
    await postRule('sku-aliases', {
      sourceKey, normalizedSku, reason: selection.reason, isActive: true, ...matcherPayload,
    }, mode === 'inline' ? 'Gagal menyimpan SKU normalization inline.' : 'Gagal menyimpan SKU normalization untuk isu ini.');
  }
  const ruleData = await postRule('manual-rules', {
    sourceKey,
    mpSku: normalizedSku || line.normalizedSku || line.mpSku || null,
    mpProductName: line.mpProductName,
    mpVariation: line.mpVariation || null,
    targetEntityKey: candidate.entityKey,
    targetEntityLabel: candidate.entityLabel,
    targetCustomId: candidate.customId || normalizedSku || line.effectiveCustomId || null,
    scalevBundleId: Number(candidate.scalevBundleId || 0),
    mappedStoreName: candidate.storeName || (mode === 'rule' ? line.effectiveStoreName : null) || null,
    isActive: true,
  }, mode === 'rule' ? 'Gagal menyimpan rule resolver.'
    : mode === 'inline' ? 'Gagal menyimpan rule entity/store inline.' : 'Gagal menyimpan rule entity/store untuk isu ini.');
  return { ruleData, shouldSaveAlias, matcherPayload };
}
