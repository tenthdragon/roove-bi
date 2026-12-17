import { LAZADA_REVIEW, needsLazadaReview } from '@/lib/marketplace-lazada-identity';
import type {
  MarketplaceIntakePreview,
  MarketplaceIntakeSuggestionCandidate,
  PreviewOrderStatus,
  PreviewStoreResolution,
} from '@/lib/marketplace-intake/types';

type ManualSelections = Record<string, MarketplaceIntakeSuggestionCandidate>;

const NON_BLOCKING_PREVIEW_ISSUE_CODES = new Set([
  'remembered_manual_match',
  'manual_match_confirmed',
  'sku_alias_applied',
]);

export function isActionablePreviewIssueCode(code: string) {
  return !NON_BLOCKING_PREVIEW_ISSUE_CODES.has(String(code || '').trim());
}

export function getLineKey(orderId: string, lineIndex: number) {
  return `${orderId}::${lineIndex}`;
}

export function buildDraftFromPreviewData(data: MarketplaceIntakePreview) {
  const initialSelections: ManualSelections = {};
  for (const order of data.orders || []) {
    for (const line of order.lines || []) {
      if (line.selectedSuggestion) {
        initialSelections[getLineKey(order.externalOrderId, line.lineIndex)] = line.selectedSuggestion;
      }
    }
  }

  return {
    key: `${data.source?.sourceKey || 'unknown'}::${data.fingerprint || data.filename || Date.now()}`,
    preview: data,
    expandedPreviewOrders: {},
    manualSelections: initialSelections,
    issueSelections: {},
    issueSearchQueries: {},
    issueSearchResults: {},
    inlineFixOpen: {},
    inlineFixForms: {},
    lineSearchQueries: {},
    lineSearchResults: {},
    search: '',
    issuesOnly: Boolean(data.summary?.needsReviewOrders),
  };
}

export function upsertDraft<T extends { key: string }>(currentDrafts: T[], nextDraft: T): T[] {
  const existingIndex = currentDrafts.findIndex((item) => item.key === nextDraft.key);
  if (existingIndex === -1) return [...currentDrafts, nextDraft];
  const next = [...currentDrafts];
  next[existingIndex] = nextDraft;
  return next;
}

export function resolvePreviewOrders(preview: MarketplaceIntakePreview | null, manualSelections: ManualSelections) {
  if (!preview?.orders) return [];

  return preview.orders.map((order) => {
    const lines = (order.lines || []).map((line) => {
      const lineKey = getLineKey(order.externalOrderId, line.lineIndex);
      const selectedCandidate = manualSelections[lineKey] || line.selectedSuggestion || null;
      let effectiveStatus = line.lineStatus;
      let effectiveEntityLabel = line.matchedEntityLabel;
      let effectiveCustomId = line.detectedCustomId;
      let effectiveStoreName = line.mappedStoreName;
      let effectiveEntitySource = line.matchedEntitySource;
      let effectiveClassifierLabel = line.matchedRuleLabel;
      const effectiveIssueCodes = new Set(line.issueCodes || []);

      if (selectedCandidate) {
        effectiveEntityLabel = selectedCandidate.entityLabel || effectiveEntityLabel;
        effectiveCustomId = selectedCandidate.customId || effectiveCustomId;
        effectiveStoreName = selectedCandidate.storeName || effectiveStoreName;
        effectiveEntitySource = selectedCandidate.source || effectiveEntitySource;
        effectiveClassifierLabel = selectedCandidate.classifierLabel || effectiveClassifierLabel;

        if (selectedCandidate.storeName) {
          effectiveStatus = 'identified';
          effectiveIssueCodes.delete('custom_id_not_found');
          effectiveIssueCodes.delete('custom_id_ambiguous');
          effectiveIssueCodes.delete('store_classifier_missing');
          effectiveIssueCodes.delete('entity_mismatch');
        } else if (line.lineStatus !== 'identified') {
          effectiveStatus = 'store_unmapped';
          effectiveIssueCodes.delete('custom_id_not_found');
          effectiveIssueCodes.delete('custom_id_ambiguous');
          effectiveIssueCodes.add('store_classifier_missing');
        }
      }

      return {
        ...line,
        selectedCandidate,
        effectiveStatus,
        effectiveEntityLabel,
        effectiveCustomId,
        effectiveStoreName,
        effectiveEntitySource,
        effectiveClassifierLabel,
        effectiveIssueCodes: Array.from(effectiveIssueCodes),
      };
    });

    const issueCodes = new Set(
      (order.issueCodes || []).filter((code) => (
        !['custom_id_not_found', 'custom_id_ambiguous', 'store_classifier_missing', 'store_amount_tie'].includes(code)
        && isActionablePreviewIssueCode(code)
      )),
    );
    const identifiedLineCount = lines.filter((line) => line.effectiveStatus !== 'not_identified').length;
    const classifiedLineCount = lines.filter((line) => line.effectiveStatus === 'identified').length;
    const storeTotals = new Map<string, number>();

    for (const line of lines) {
      for (const code of line.effectiveIssueCodes || []) {
        if (isActionablePreviewIssueCode(code)) {
          issueCodes.add(code);
        }
      }
      if (!line.effectiveStoreName || line.effectiveStatus !== 'identified') continue;
      storeTotals.set(line.effectiveStoreName, (storeTotals.get(line.effectiveStoreName) || 0) + Number(line.lineSubtotal || 0));
    }

    let finalStoreName: string | null = null;
    let finalStoreResolution: PreviewStoreResolution = 'unclassified';
    let orderStatus: PreviewOrderStatus = 'needs_review';

    if (classifiedLineCount === lines.length && storeTotals.size === 1) {
      finalStoreName = Array.from(storeTotals.keys())[0];
      finalStoreResolution = 'single_store';
      orderStatus = 'ready';
    } else if (classifiedLineCount === lines.length && storeTotals.size > 1) {
      const ranked = Array.from(storeTotals.entries()).sort((left, right) => right[1] - left[1]);
      if (ranked[0] && ranked[1] && ranked[0][1] === ranked[1][1]) {
        issueCodes.add('store_amount_tie');
        finalStoreResolution = 'ambiguous';
      } else if (ranked[0]) {
        finalStoreName = ranked[0][0];
        finalStoreResolution = 'dominant_amount';
        orderStatus = 'ready';
      }
    }

    if (preview.platform === 'lazada' && needsLazadaReview(lines, order.rawMeta?.orderItemIds)) {
      orderStatus = 'needs_review';
      issueCodes.add(LAZADA_REVIEW);
    }
    if (lines.some((line) => line.effectiveStatus === 'store_unmapped')) {
      issueCodes.add('store_classifier_missing');
    }
    if (lines.some((line) => line.effectiveStatus === 'not_identified')) {
      issueCodes.add('custom_id_not_found');
    }

    return {
      ...order,
      lines,
      issueCodes: Array.from(issueCodes),
      identifiedLineCount,
      classifiedLineCount,
      finalStoreName,
      finalStoreResolution,
      orderStatus,
    };
  });
}

export function summarizePreview(effectivePreviewOrders: ReturnType<typeof resolvePreviewOrders>) {
  const totalLines = effectivePreviewOrders.reduce((sum, order) => sum + Number(order.lineCount || 0), 0);
  const identifiedLines = effectivePreviewOrders.reduce((sum, order) => sum + Number(order.identifiedLineCount || 0), 0);
  const classifiedLines = effectivePreviewOrders.reduce((sum, order) => sum + Number(order.classifiedLineCount || 0), 0);
  const unidentifiedLines = effectivePreviewOrders.reduce(
    (sum, order) => sum + (order.lines || []).filter((line) => line.effectiveStatus === 'not_identified').length,
    0,
  );
  const unresolvedStoreLines = effectivePreviewOrders.reduce(
    (sum, order) => sum + (order.lines || []).filter((line) => line.effectiveStatus === 'store_unmapped' || line.effectiveStatus === 'entity_mismatch').length,
    0,
  );

  return {
    totalOrders: effectivePreviewOrders.length,
    totalLines,
    readyOrders: effectivePreviewOrders.filter((order) => order.orderStatus === 'ready').length,
    needsReviewOrders: effectivePreviewOrders.filter((order) => order.orderStatus === 'needs_review').length,
    mixedStoreOrders: effectivePreviewOrders.filter((order) => order.isMixedStore).length,
    identifiedLines,
    classifiedLines,
    unidentifiedLines,
    unresolvedStoreLines,
  };
}
