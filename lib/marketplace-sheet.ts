import * as XLSX from 'xlsx';
import { validateShopeeNumbers } from './marketplace-shopee-amounts';

export type MarketplaceSheet = {
  headers: string[];
  rows: Record<string, string>[];
};

// Only the first sheet and blank-row handling are shared. Intake and Upload
// have distinct header precedence, supported platforms and price conventions.
export async function readMarketplaceSheet(file: File): Promise<MarketplaceSheet> {
  const buffer = await file.arrayBuffer();
  // CSV auto-typing would turn a localized text price such as 12.500 into 12.5.
  const csv = /\.csv$/i.test(file.name) || file.type === 'text/csv';
  const shopeeCsv = csv && new TextDecoder().decode(buffer).split(/\r?\n/, 1)[0].includes('No. Pesanan');
  const workbook = XLSX.read(buffer, { type: 'array', raw: shopeeCsv });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error('Workbook tidak memiliki sheet yang bisa dibaca.');

  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[sheetName], { defval: '' });
  if (rawRows.length === 0) throw new Error('Workbook kosong.');

  for (const row of rawRows) validateShopeeNumbers(row);
  const rows = rawRows
    .map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value ?? '').trim()])))
    .filter(row => Object.values(row).some(Boolean));
  if (rows.length === 0) throw new Error('Workbook tidak memiliki baris data.');
  return { headers: Object.keys(rows[0]), rows };
}
