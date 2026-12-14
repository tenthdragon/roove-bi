import { formatWarehouseLedgerNote } from '@/lib/warehouse-display';
import type { WarehouseLedgerRow } from './LedgerTab';

function compareLedgerTimestampAsc(a: WarehouseLedgerRow, b: WarehouseLedgerRow) {
  const left = String(a?.created_at || '');
  const right = String(b?.created_at || '');
  if (left !== right) return left.localeCompare(right);
  return Number(a?.id || 0) - Number(b?.id || 0);
}

function compareLedgerTimestampDesc(a: WarehouseLedgerRow, b: WarehouseLedgerRow) {
  return compareLedgerTimestampAsc(b, a);
}

// Apply all movements in posting order before narrowing the table for display.
export function buildAuditRows(historyRows: WarehouseLedgerRow[], openingBalance: number, auditUsesPreGoLiveWindow: boolean) {
  let running = Number(openingBalance || 0);
  return [...historyRows].sort(compareLedgerTimestampAsc).map(row => {
    const qty = Number(row.quantity || 0);
    const balanceBefore = running;
    running += qty;
    const balanceAfter = running;
    const storedRunningBalance = Number(row.running_balance || 0);
    return {
      ...row,
      balance_before: balanceBefore,
      balance_after: balanceAfter,
      stored_balance_after: storedRunningBalance,
      has_balance_mismatch: !auditUsesPreGoLiveWindow && storedRunningBalance !== balanceAfter,
    };
  });
}

type AuditRow = ReturnType<typeof buildAuditRows>[number];

export function filterAuditRows(periodRows: AuditRow[], movementFilter: string, rowSearch: string) {
  let result = periodRows;
  if (movementFilter !== 'all') {
    result = result.filter(row => row.movement_type === movementFilter);
  }
  if (rowSearch.trim()) {
    const q = rowSearch.trim().toLowerCase();
    result = result.filter(row => {
      const haystack = [
        row.reference_type,
        row.reference_id,
        row.notes,
        formatWarehouseLedgerNote(row),
        row.warehouse_batches?.batch_code,
        row.profiles?.full_name,
        row.profiles?.email,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }
  return [...result].sort(compareLedgerTimestampDesc);
}

export function summarizeAuditPeriod(periodRows: AuditRow[], openingBalance: number) {
  const totalIn = periodRows.reduce((sum, row) => {
    const qty = Number(row.quantity || 0);
    return qty > 0 ? sum + qty : sum;
  }, 0);
  const totalOut = periodRows.reduce((sum, row) => {
    const qty = Number(row.quantity || 0);
    return qty < 0 ? sum + Math.abs(qty) : sum;
  }, 0);
  const closingBalance = periodRows.length > 0
    ? Number(periodRows[periodRows.length - 1].balance_after || 0)
    : Number(openingBalance || 0);
  const lowestBalance = periodRows.length > 0
    ? Math.min(Number(openingBalance || 0), ...periodRows.map(row => Number(row.balance_after || 0)))
    : Number(openingBalance || 0);
  const negativeRows = periodRows.filter(row => Number(row.balance_after || 0) < 0).length;
  const mismatchCount = periodRows.filter(row => row.has_balance_mismatch).length;

  return {
    totalIn,
    totalOut,
    openingBalance,
    closingBalance,
    lowestBalance,
    negativeRows,
    mismatchCount,
    netMovement: totalIn - totalOut,
  };
}
