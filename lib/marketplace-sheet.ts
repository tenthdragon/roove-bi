import * as XLSX from 'xlsx';
import { shopeeMoneyFields, validateShopeeNumbers } from './marketplace-shopee-amounts';

export type MarketplaceSheet = {
  headers: string[];
  legacyShopeeRows?: Record<string, string>[];
  rows: Record<string, string>[];
};

function readRows(buffer: ArrayBuffer, raw = false) {
  const workbook = XLSX.read(buffer, { type: 'array', raw });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error('Workbook tidak memiliki sheet yang bisa dibaca.');
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[sheetName], { defval: '' });
}

function stringRows(data: Record<string, unknown>[]) {
  return data.map(row => Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, String(value ?? '').trim()]),
  )).filter(row => Object.values(row).some(Boolean));
}

export async function readMarketplaceSheet(file: File): Promise<MarketplaceSheet> {
  const buffer = await file.arrayBuffer();
  const data = readRows(buffer);
  if (!data.length) throw new Error('Workbook kosong.');
  const rows = stringRows(data);
  if (!rows.length) throw new Error('Workbook tidak memiliki baris data.');
  const headers = Object.keys(rows[0]);
  if (!headers.includes('No. Pesanan')) return { headers, rows };

  // Use SheetJS header detection even for sep= directives and UTF-16 CSV.
  // Keep its existing interpretation of dates, references and other columns.
  const csv = /\.csv$/i.test(file.name) || file.type === 'text/csv';
  if (!csv) {
    data.forEach(validateShopeeNumbers);
    return { headers, rows };
  }
  const raw = readRows(buffer, true);
  if (raw.length !== data.length) throw new Error('Baris CSV Shopee tidak konsisten.');
  const corrected = data.map((row, index) => {
    const result = { ...row };
    for (const key of [...shopeeMoneyFields, 'Jumlah']) {
      if (Object.hasOwn(row, key)) result[key] = raw[index][key];
    }
    validateShopeeNumbers(result);
    return result;
  });
  return { headers, rows: stringRows(corrected), legacyShopeeRows: rows };
}
