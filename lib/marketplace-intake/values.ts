import type { CanonicalOrder } from './types';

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
  const raw = String(value ?? '').trim();
  if (!raw) return 0;

  const text = raw.replace(/[^0-9,.-]+/g, '');
  if (!text) return 0;

  let normalized = text;
  const hasDot = normalized.includes('.');
  const hasComma = normalized.includes(',');

  if (hasDot && hasComma) {
    const lastDot = normalized.lastIndexOf('.');
    const lastComma = normalized.lastIndexOf(',');
    if (lastComma > lastDot) {
      normalized = normalized.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = normalized.replace(/,/g, '');
    }
  } else if (hasDot) {
    if (/^-?\d{1,3}(\.\d{3})+$/.test(normalized)) {
      normalized = normalized.replace(/\./g, '');
    } else if (!/^-?\d+\.\d+$/.test(normalized)) {
      normalized = normalized.replace(/\./g, '');
    }
  } else if (hasComma) {
    if (/^-?\d{1,3}(,\d{3})+$/.test(normalized)) {
      normalized = normalized.replace(/,/g, '');
    } else if (/^-?\d+,\d+$/.test(normalized)) {
      normalized = normalized.replace(',', '.');
    } else {
      normalized = normalized.replace(/,/g, '');
    }
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseInteger(value: unknown): number {
  const parsed = Number(String(value ?? '').replace(/[^\d-]+/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function parseDateTime(value: unknown): string | null {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const normalized = text
    .replace(/\./g, ':')
    .replace(/(\d{2})\/(\d{2})\/(\d{4})/, '$3-$2-$1');
  const parsed = new Date(normalized);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();

  const wibMatch = text.match(/^(?:[A-Za-z]{3}\s+)?([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}:\d{2}(?::\d{2})?)\s+WIB\s+(\d{4})$/i);
  if (wibMatch) {
    const monthMap: Record<string, string> = {
      jan: '01',
      feb: '02',
      mar: '03',
      apr: '04',
      may: '05',
      jun: '06',
      jul: '07',
      aug: '08',
      sep: '09',
      oct: '10',
      nov: '11',
      dec: '12',
    };
    const month = monthMap[wibMatch[1].slice(0, 3).toLowerCase()];
    const day = String(wibMatch[2]).padStart(2, '0');
    const time = wibMatch[3].length === 5 ? `${wibMatch[3]}:00` : wibMatch[3];
    const year = wibMatch[4];
    if (month) {
      const fallback = new Date(`${year}-${month}-${day}T${time}+07:00`);
      if (!Number.isNaN(fallback.getTime())) return fallback.toISOString();
    }
  }

  return null;
}

export function parseWeightGrams(value: unknown): number | null {
  const parsed = parseNumber(value);
  if (parsed <= 0) return null;
  return Math.round(parsed * 1000);
}

function toJakartaDateKey(value: string | null | undefined): string | null {
  const text = String(value || '').trim();
  if (!text) return null;

  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(parsed);

  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) return null;
  return `${year}-${month}-${day}`;
}

export function inferSourceOrderDate(orders: CanonicalOrder[]): string | null {
  const counts = new Map<string, number>();
  for (const order of orders) {
    const key = toJakartaDateKey(order.createdAt) || toJakartaDateKey(order.paidAt);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const ranked = Array.from(counts.entries()).sort((left, right) => {
    if (right[1] !== left[1]) return right[1] - left[1];
    return left[0].localeCompare(right[0]);
  });

  return ranked[0]?.[0] || null;
}

export function normalizePhone(value: string | null): string | null {
  const digits = String(value || '').replace(/[^\d]+/g, '');
  if (!digits) return null;
  if (digits.startsWith('62')) return digits;
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}
