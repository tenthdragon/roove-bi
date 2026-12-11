import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';

export const WORKSPACE = '00000000-0000-4000-8000-000000000001';
export const OTHER_WORKSPACE = '00000000-0000-4000-8000-000000000002';
type Row = Record<string, any>;
type Operation = 'read' | 'insert' | 'update';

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
    ...seed,
  });
  const calls: { table: string; operation: Operation; payload?: Row; filters: unknown[] }[] = [];
  const permissions: string[] = [];
  const rpcCalls: { name: string; args: Row }[] = [];
  const notifications: unknown[][] = [];
  const control = {
    denyTab: false, denyPermission: false,
    fail: (_table: string, _operation: Operation, _payload?: Row): string | null => null,
    rpcError: null as string | null,
  };
  function from(table: string) {
    assert.ok(table in db, `Unmodelled table: ${table}`);
    const filters: ((row: Row) => boolean)[] = [];
    const filterLog: unknown[] = [];
    const orders: { key: string; ascending: boolean; nullsFirst: boolean }[] = [];
    let operation: Operation = 'read', payload: Row | undefined;
    let mode = 'many', count = false, head = false, bounds: number[] | undefined;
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
      gte: (key: string, value: any) => add('gte', key, value, row => row[key] >= value),
      lte: (key: string, value: any) => add('lte', key, value, row => row[key] <= value),
      order(key: string, options: Row = {}) {
        orders.push({ key, ascending: options.ascending !== false, nullsFirst: options.nullsFirst ?? options.ascending === false }); return query;
      },
      range(start: number, end: number) { bounds = [start, end]; return query; },
      limit(n: number) { bounds = [0, n - 1]; return query; },
      single() { mode = 'single'; return query; },
      maybeSingle() { mode = 'maybeSingle'; return query; },
      insert(value: Row) { operation = 'insert'; payload = value; return query; },
      update(value: Row) { operation = 'update'; payload = value; return query; },
      then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
        return Promise.resolve().then(() => {
          calls.push({ table, operation, payload: structuredClone(payload), filters: filterLog });
          const failure = control.fail(table, operation, payload);
          if (failure) return { data: null, error: { message: failure } };
          let rows = db[table].filter(row => filters.every(matches => matches(row)));
          if (operation === 'insert') {
            rows = [{ id: Math.max(0, ...db[table].map(row => Number(row.id) || 0)) + 1, ...payload }];
            db[table].push(...rows);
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
      assert.equal(name, 'warehouse_deduct_fifo_workspace', `Unmodelled RPC: ${name}`);
      rpcCalls.push({ name, args });
      return { data: null, error: control.rpcError ? { message: control.rpcError } : null };
    },
  };
  const mocks: Record<string, unknown> = {
    './supabase-server': { createServiceSupabase: () => client, createServerSupabase: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'actor' } } }) } }) },
    './dashboard-access': {
      requireDashboardTabAccess: async (tab: string) => {
        permissions.push(tab); if (control.denyTab) throw new Error('Forbidden tab'); return { workspaceId: WORKSPACE };
      },
      requireDashboardPermissionAccess: async (permission: string) => {
        permissions.push(permission); if (control.denyPermission) throw new Error('Forbidden permission'); return { workspaceId: WORKSPACE };
      },
    },
    './telegram': { sendTelegramToChat: async (...args: unknown[]) => { notifications.push(args); } },
    './warehouse-activity-log-actions': { recordWarehouseActivityLog: () => assert.fail('Unexpected activity log') },
  };
  const allowed = new Set(['warehouse-ledger-actions', 'warehouse-activity-log-utils', 'scalev-visible-entity-helpers', 'warehouse-domain-helpers', 'warehouse-item-resolution', 'workspace-scope']);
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
  return { actions: load('warehouse-ledger-actions') as typeof import('../../lib/warehouse-ledger-actions'), db, calls, control, permissions, rpcCalls, notifications };
}
