export function normalizeScalevRuntimeIdentifier(value: string | null | undefined) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function normalizeScalevLegacyIdentifier(value: string | null | undefined) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

export function getScalevIdentifierQueryCandidates(value: string | null | undefined) {
  return Array.from(new Set([
    normalizeScalevLegacyIdentifier(value),
    normalizeScalevRuntimeIdentifier(value),
  ].filter(Boolean)));
}
