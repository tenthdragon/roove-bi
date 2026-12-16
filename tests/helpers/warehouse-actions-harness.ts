import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';

export const WORKSPACE = '00000000-0000-4000-8000-000000000001';
export const OTHER_WORKSPACE = '00000000-0000-4000-8000-000000000002';
type Row = Record<string, any>;
type Operation = 'read' | 'insert' | 'update' | 'delete' | 'upsert';

// A deliberately small persistence double. Production action/domain code runs
// unchanged; no network, real credentials, SQL functions or database are used.
export function warehouseHarness(seed: Record<string, Row[]> = {}) {
  const db: Record<string, Row[]> = structuredClone({
    profiles: [{ id: 'actor', full_name: 'Warehouse Tester' }],
    workspace_memberships: [], warehouse_stock_ledger: [], warehouse_batches: [],
    warehouse_products: [], warehouse_transfers: [], warehouse_stock_opname: [],
    warehouse_stock_opname_sessions: [], workspaces: [], scalev_orders: [],
    scalev_order_lines: [], warehouse_business_directory: [], warehouse_origin_registry: [],
    warehouse_business_mapping: [], warehouse_scalev_mapping: [], scalev_webhook_businesses: [],
    warehouse_vendors: [], v_warehouse_stock_balance: [], v_warehouse_batch_stock: [],
    ...seed,
  });
  const calls: { table: string; operation: Operation; payload?: Row; filters: unknown[]; bounds?: number[] }[] = [];
  const permissions: string[] = [];
  const rpcCalls: { name: string; args: Row }[] = [];
  const notifications: unknown[][] = [];
  const auditLogs: Row[] = [];
  const control = {
    denyTab: false, denyPermission: false,
    maxReadRows: Infinity,
    workspaceId: WORKSPACE,
    userId: 'actor',
    allowedTabs: null as Set<string> | null,
    allowedPermissions: null as Set<string> | null,
    rpcData: {} as Record<string, unknown>,
    rpcThrows: false,
    auditError: null as string | null,
    fail: (_table: string, _operation: Operation, _payload?: Row): string | null => null,
    rpcError: null as string | null,
    rpcFailures: [] as { code: string; message: string }[],
  };
  const scalar = (value: any) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : value;
  function from(table: string) {
    assert.ok(table in db, `Unmodelled table: ${table}`);
    const filters: ((row: Row) => boolean)[] = [];
    const filterLog: unknown[] = [];
    const orders: { key: string; ascending: boolean; nullsFirst: boolean }[] = [];
    let operation: Operation = 'read', payload: Row | undefined;
    let mode = 'many', count = false, head = false, bounds: number[] | undefined;
    let conflictKeys: string[] = [];
    const add = (kind: string, key: string, value: unknown, predicate: (row: Row) => boolean) => {
      filters.push(predicate); filterLog.push([kind, key, value]); return query;
    };
    const query: any = {
      select(_columns?: string, options: Row = {}) { count = options.count === 'exact'; head = !!options.head; return query; },
      eq: (key: string, value: unknown) => add('eq', key, value, row => row[key] === value),
      neq: (key: string, value: unknown) => add('neq', key, value, row => row[key] != null && row[key] !== value),
      in: (key: string, values: unknown[]) => add('in', key, values, row => values.includes(row[key])),
      is: (key: string, value: unknown) => add('is', key, value, row => (row[key] ?? null) === value),
      not(key: string, operator: string, value: unknown) {
        assert.equal(operator, 'is'); return add('not', key, value, row => (row[key] ?? null) !== value);
      },
      like(key: string, value: string) {
        assert.ok(value.endsWith('%') && !value.slice(0, -1).includes('%'));
        return add('like', key, value, row => String(row[key] ?? '').startsWith(value.slice(0, -1)));
      },
      gt: (key: string, value: any) => add('gt', key, value, row => scalar(row[key]) > scalar(value)),
      gte: (key: string, value: any) => add('gte', key, value, row => scalar(row[key]) >= scalar(value)),
      lte: (key: string, value: any) => add('lte', key, value, row => scalar(row[key]) <= scalar(value)),
      lt: (key: string, value: any) => add('lt', key, value, row => scalar(row[key]) < scalar(value)),
      order(key: string, options: Row = {}) {
        orders.push({ key, ascending: options.ascending !== false, nullsFirst: options.nullsFirst ?? options.ascending === false }); return query;
      },
      range(start: number, end: number) { bounds = [start, end]; return query; },
      limit(n: number) { bounds = [0, n - 1]; return query; },
      single() { mode = 'single'; return query; },
      maybeSingle() { mode = 'maybeSingle'; return query; },
      insert(value: Row) { operation = 'insert'; payload = value; return query; },
      update(value: Row) { operation = 'update'; payload = value; return query; },
      delete() { operation = 'delete'; return query; },
      upsert(value: Row, options: { onConflict: string }) {
        operation = 'upsert'; payload = value; conflictKeys = options.onConflict.split(','); return query;
      },
      then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
        return Promise.resolve().then(() => {
          calls.push({ table, operation, payload: structuredClone(payload), filters: filterLog, bounds });
          const failure = control.fail(table, operation, payload);
          if (failure) return { data: null, error: { message: failure } };
          let rows = db[table].filter(row => filters.every(matches => matches(row)));
          if (operation === 'upsert') {
            const existing = db[table].find(row => conflictKeys.every(key => row[key] === payload?.[key]));
            if (existing) { Object.assign(existing, payload); rows = [existing]; }
            else {
              rows = [{ id: Math.max(0, ...db[table].map(row => Number(row.id) || 0)) + 1, ...payload }];
              db[table].push(...rows);
            }
          } else if (operation === 'delete') {
            db[table] = db[table].filter(row => !rows.includes(row));
          } else if (operation === 'insert') {
            const nextId = Math.max(0, ...db[table].map(row => Number(row.id) || 0)) + 1;
            // Model bulk inserts and the database defaults used by opname creation.
            const defaults = table === 'warehouse_stock_opname_sessions' ? { status: 'counting' }
              : table === 'warehouse_batches' ? { is_active: true } : {};
            rows = (Array.isArray(payload) ? payload : [payload]).map((row, index) => ({ id: nextId + index, ...defaults, ...row }));
            for (const row of rows) {
              // Model the BEFORE INSERT trigger. SQL and locking are covered
              // separately by warehouse-fifo-database.mjs.
              if (table === 'warehouse_stock_ledger') {
                row.running_balance = db[table].reduce((total, entry) =>
                  entry.workspace_id === row.workspace_id && entry.warehouse_product_id === row.warehouse_product_id
                    ? total + Number(entry.quantity) : total, Number(row.quantity));
              }
              db[table].push(row);
            }
          } else if (operation === 'update') rows.forEach(row => Object.assign(row, payload));
          rows.sort((a, b) => {
            for (const order of orders) {
              const av = a[order.key], bv = b[order.key];
              if (av == null && bv == null) continue;
              if (av == null) return order.nullsFirst ? -1 : 1;
              if (bv == null) return order.nullsFirst ? 1 : -1;
              if (av !== bv) return (av < bv ? -1 : 1) * (order.ascending ? 1 : -1);
            }
            return 0;
          });
          const total = rows.length;
          if (bounds) rows = rows.slice(bounds[0], bounds[1] + 1);
          if (operation === 'read' && rows.length > control.maxReadRows) rows = rows.slice(0, control.maxReadRows);
          if ((mode === 'single' && rows.length !== 1) || (mode === 'maybeSingle' && rows.length > 1)) {
            return { data: null, error: { message: `Expected one ${table} row, got ${rows.length}` } };
          }
          return { data: head ? null : structuredClone(mode === 'many' ? rows : rows[0] ?? null), error: null, ...(count ? { count: total } : {}) };
        }).then(resolve, reject);
      },
    };
    return query;
  }
  const client = {
    from,
    async rpc(name: string, args: Row) {
      assert.ok(['warehouse_find_product_for_deduction', 'warehouse_daily_undeducted_orders', 'workspace_daily_deduction_summary', 'warehouse_create_reclassification', 'warehouse_transfer_stock', 'warehouse_create_opname', 'warehouse_submit_opname', 'warehouse_approve_opname', 'warehouse_save_opname_counts', 'warehouse_dispose_stock', 'warehouse_complete_rts', 'warehouse_refresh_rts_queue', 'ppic_monthly_movements_scalev', 'ppic_monthly_movements', 'warehouse_deduct_fifo', 'warehouse_deduct_fifo_workspace', 'warehouse_reconcile_scalev_order', 'warehouse_scalev_mapping_frequencies', 'warehouse_scalev_price_tiers', 'warehouse_sync_scalev_names'].includes(name), `Unmodelled RPC: ${name}`);
      rpcCalls.push({ name, args });
      if (control.rpcFailures.length) return { data: null, error: control.rpcFailures.shift() };
      if (control.rpcThrows) throw new Error('RPC transport failed');
      return { data: structuredClone(control.rpcData[name] ?? null), error: control.rpcError ? { message: control.rpcError } : null };
    },
  };
  const mocks: Record<string, unknown> = {
    './supabase-server': { createServiceSupabase: () => client, createServerSupabase: async () => ({ auth: { getUser: async () => ({ data: { user: { id: control.userId } } }) } }) },
    './dashboard-access': {
      requireAnyDashboardTabAccess: async (tabs: string[]) => {
        permissions.push(...tabs);
        if (control.denyTab || (control.allowedTabs && !tabs.some(tab => control.allowedTabs!.has(tab)))) throw new Error('Forbidden tabs');
        return { workspaceId: control.workspaceId };
      },
      requireAnyDashboardPermissionAccess: async (keys: string[]) => {
        permissions.push(...keys);
        if (control.denyPermission || (control.allowedPermissions && !keys.some(key => control.allowedPermissions!.has(key)))) throw new Error('Forbidden permissions');
        return { workspaceId: control.workspaceId };
      },
      requireDashboardTabAccess: async (tab: string) => {
        permissions.push(tab);
        if (control.denyTab || (control.allowedTabs && !control.allowedTabs.has(tab))) throw new Error('Forbidden tab');
        return { workspaceId: control.workspaceId, profile: { id: control.userId } };
      },
      requireDashboardPermissionAccess: async (permission: string) => {
        permissions.push(permission);
        if (control.denyPermission || (control.allowedPermissions && !control.allowedPermissions.has(permission))) throw new Error('Forbidden permission');
        return { workspaceId: control.workspaceId };
      },
    },
    './telegram': { sendTelegramToChat: async (...args: unknown[]) => { notifications.push(args); } },
    './warehouse-activity-log-actions': { recordWarehouseActivityLog: async (entry: Row) => {
      if (control.auditError) throw new Error(control.auditError);
      auditLogs.push(structuredClone(entry));
    } },
  };
  const allowed = new Set([
    'warehouse-deduction-actions', 'warehouse-rts-verification-actions',
    'warehouse-order-state-internal', 'warehouse-order-sync-internal', 'warehouse-rts-dispatch-internal',
    'warehouse-reconciliation-internal', 'warehouse-backfill-internal',
    'warehouse-order-targets-internal', 'warehouse-catalog-identifiers', 'warehouse-catalog-internal',
    'warehouse-catalog-reads-internal', 'warehouse-daily-orders-internal', 'warehouse-deduction-log-internal', 'warehouse-rts-notes', 'warehouse-rts-queue-actions', 'warehouse-reclass-internal', 'warehouse-reclass-actions', 'warehouse-products-internal', 'ppic-actions', 'warehouse-stock-movement-actions', 'warehouse-stock-movement-internal', 'warehouse-notifications', 'warehouse-stock-opname-actions', 'warehouse-ledger-internal', 'warehouse-stock-read-actions', 'warehouse-product-actions', 'warehouse-vendor-actions', 'warehouse-scalev-mapping-actions', 'warehouse-business-mapping-actions', 'warehouse-access', 'warehouse-go-live', 'warehouse-ledger-types', 'warehouse-mapping-targets', 'warehouse-ledger-actions', 'warehouse-activity-log-utils', 'scalev-visible-entity-helpers', 'warehouse-domain-helpers', 'warehouse-item-resolution', 'workspace-scope']);
  const modules = new Map<string, any>();
  function load(name: string): any {
    assert.ok(allowed.has(name), `Unexpected dependency: ${name}`);
    if (modules.has(name)) return modules.get(name);
    const source = readFileSync(new URL(`../../lib/${name}.ts`, import.meta.url), 'utf8');
    const code = transpileModule(source, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 } }).outputText;
    const exports = {};
    new Function('require', 'exports', code)((id: string) => id in mocks ? mocks[id] : load(id.replace(/^\.\//, '')), exports);
    modules.set(name, exports); return exports;
  }
  return {
    client,
    rts: load('warehouse-rts-queue-actions') as typeof import('../../lib/warehouse-rts-queue-actions'),
    reads: load('warehouse-stock-read-actions') as typeof import('../../lib/warehouse-stock-read-actions'),
    masters: {
      ...load('warehouse-product-actions') as typeof import('../../lib/warehouse-product-actions'),
      ...load('warehouse-vendor-actions') as typeof import('../../lib/warehouse-vendor-actions'),
      ...load('warehouse-scalev-mapping-actions') as typeof import('../../lib/warehouse-scalev-mapping-actions'),
      ...load('warehouse-business-mapping-actions') as typeof import('../../lib/warehouse-business-mapping-actions'),
    },
    sync: load('warehouse-order-sync-internal') as typeof import('../../lib/warehouse-order-sync-internal'),
    actions: load('warehouse-ledger-actions') as typeof import('../../lib/warehouse-ledger-actions'), db, calls, control, permissions, rpcCalls, notifications, auditLogs, load };
}
