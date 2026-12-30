import type { MarketplaceIntakeSuggestionCandidate as Candidate } from '@/lib/marketplace-intake';
import type { ResolvedOrder } from './sku-matching';
import type { IssueCluster } from './sku-issues';

type CandidateMap = Record<string, Candidate>;

export function collectCandidates(effectivePreviewOrders: ResolvedOrder[], issueSelections: CandidateMap, manualSelections: CandidateMap) {
  const rememberedCandidates = Object.values(manualSelections || {}).filter(Boolean);
  const clusterSelections = Object.values(issueSelections || {}).filter(Boolean);
  const previewCandidates = effectivePreviewOrders.flatMap((order) => (
    (order.lines || []).flatMap((line) => [
      line.selectedCandidate,
      line.selectedSuggestion,
    ].filter((item): item is Candidate => Boolean(item)))
  ));

  return Array.from(
    new Map(
      [
        ...rememberedCandidates,
        ...clusterSelections,
        ...previewCandidates,
      ].map((candidate) => [candidate.entityKey, candidate]),
    ).values(),
  );
}

export function getIssueSelectedCandidate(cluster: IssueCluster, issueSelections: CandidateMap) {
  return issueSelections[cluster.key]
    || cluster.representativeLine.selectedCandidate
    || cluster.representativeLine.selectedSuggestion
    || null;
}

export function getIssueCandidateOptions(cluster: IssueCluster, sharedIssueCandidates: Candidate[], issueSearchResults: Record<string, Candidate[]>) {
  const issueSearchEntries = issueSearchResults[cluster.key] || [];
  return Array.from(
    new Map(
      [
        ...sharedIssueCandidates,
        ...cluster.members.flatMap((member) => member.line.suggestionCandidates || []),
        ...issueSearchEntries,
      ].map((candidate) => [candidate.entityKey, candidate]),
    ).values(),
  );
}
