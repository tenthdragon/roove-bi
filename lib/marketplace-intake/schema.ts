export function isMissingTableError(error: any): boolean {
  const code = String(error?.code || '');
  const message = String(error?.message || '');
  return code === 'PGRST205'
    || code === '42P01'
    || code === '42703'
    || /does not exist/i.test(message)
    || /schema cache/i.test(message)
    || /column .* does not exist/i.test(message);
}

export function getMissingSchemaMessage() {
  return 'Schema marketplace intake atau katalog Scalev belum lengkap. Jalankan migration intake terbaru dan sync katalog Scalev terlebih dahulu.';
}
