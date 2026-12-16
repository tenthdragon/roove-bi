import type { MarketplacePlatform } from './types';

export function cleanText(value: unknown): string | null {
  const text = String(value ?? '').trim();
  return text || null;
}

export function normalizeIdentifier(value: string | null | undefined): string {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ');
}

export function normalizeLoose(value: string | null | undefined): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

export function parseNumber(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const text = String(value ?? '')
    .replace(/[^0-9,.-]+/g, '')
    .replace(/\.(?=.*\.)/g, '')
    .replace(/,(\d{2})$/, '.$1')
    .replace(/,/g, '');
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseInteger(value: unknown): number {
  const parsed = Number(String(value ?? '').replace(/[^\d-]+/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseWeightGrams(value: unknown): number | null {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;
  if (/kg/.test(text)) {
    const amount = parseNumber(text);
    return amount > 0 ? Math.round(amount * 1000) : null;
  }
  if (/gr|gram/.test(text)) {
    const amount = parseNumber(text);
    return amount > 0 ? Math.round(amount) : null;
  }
  const numeric = parseNumber(text);
  if (numeric <= 0) return null;
  return numeric < 20 ? Math.round(numeric * 1000) : Math.round(numeric);
}

export function parseDateTime(value: unknown): string | null {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const normalized = text
    .replace(/\./g, ':')
    .replace(/(\d{2})\/(\d{2})\/(\d{4})/, '$3-$2-$1');
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export function normalizePhone(value: string | null): string | null {
  const digits = String(value || '').replace(/[^\d]+/g, '');
  if (!digits) return null;
  if (digits.startsWith('62')) return digits;
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

export function shouldSkipOrderStatus(status: string | null): boolean {
  const normalized = normalizeIdentifier(status);
  return normalized.includes('cancel')
    || normalized.includes('return')
    || normalized.includes('refund')
    || normalized.includes('pengembalian')
    || normalized.includes('pembatalan')
    || normalized.includes('selesai')
    || normalized.includes('completed')
    || normalized.includes('delivered');
}

export function salesChannelForPlatform(platform: MarketplacePlatform): string {
  if (platform === 'tiktok') return 'TikTok Shop';
  if (platform === 'lazada') return 'Lazada';
  return 'Shopee';
}

export function platformSlug(platform: MarketplacePlatform): string {
  if (platform === 'tiktok') return 'tiktokshop';
  return platform;
}
