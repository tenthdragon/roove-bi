// Run after next build. Unit tests cannot see which actions Next actually registers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('.next/server/server-reference-manifest.json', 'utf8'));
const actions = [...Object.values(manifest.node), ...Object.values(manifest.edge ?? {})];
const warehousePage = 'app/dashboard/warehouse/page';
const deduction = 'lib/warehouse-deduction-actions.ts';
const verification = 'lib/warehouse-rts-verification-actions.ts';

for (const [name, owner, route] of [
  ['backfillSingleOrder', deduction, warehousePage],
  ['getDeductionLog', deduction, warehousePage],
  ['getUndeductedOrders', deduction, warehousePage],
  ['backfillWarehouseDeductions', deduction, 'app/api/warehouse-deduction-repair/route'],
  ['getWarehouseRTSReturnTargets', verification, warehousePage],
  ['completeWarehouseRTSVerification', verification, warehousePage],
  ['getScalevCatalogProductMappings', 'lib/scalev-catalog-mapping-actions.ts', 'app/dashboard/warehouse-settings/page'],
  ['saveScalevCatalogProductMapping', 'lib/scalev-catalog-mapping-actions.ts', 'app/dashboard/warehouse-settings/page'],
]) {
  assert.ok(actions.some(action => action.exportedName === name && action.filename === owner
    && Object.hasOwn(action.workers, route)), `Missing ${name} from ${owner} on ${route}`);
}

for (const { filename, exportedName } of actions) {
  assert.doesNotMatch(filename, /(^|\/)warehouse-(ledger-actions|[\w-]+-internal)\.ts$/, exportedName);
  assert.ok(!['getScalevAttributionProfiles', 'reconcileScalevOrderWarehouse', 'reverseWarehouseDeductions', 'deductStockFifo',
    'postOrderReconciliation', 'loadBackfillOrders', 'queueWarehouseRtsVerification'].includes(exportedName),
  `Internal Warehouse operation exposed by ${filename}: ${exportedName}`);
}
