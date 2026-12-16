import * as XLSX from 'xlsx';

export type MarketplaceSheet = {
  headers: string[];
  rows: Record<string, string>[];
};

// Only the first sheet and blank-row handling are shared. Intake and Upload
// have distinct header precedence, supported platforms and price conventions.
export async function readMarketplaceSheet(file: File): Promise<MarketplaceSheet> {
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) throw new Error('Workbook tidak memiliki sheet yang bisa dibaca.');

  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[sheetName], { defval: '' });
  if (rawRows.length === 0) throw new Error('Workbook kosong.');

  const rows = rawRows
    .map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value ?? '').trim()])))
    .filter(row => Object.values(row).some(Boolean));
  if (rows.length === 0) throw new Error('Workbook tidak memiliki baris data.');
  return { headers: Object.keys(rows[0]), rows };
}
