import assert from 'node:assert/strict';
import test from 'node:test';
import { runStockChecks } from '../lib/warehouse-stock-monitor';

const ids = [1,2,3].map(n => '00000000-0000-4000-8000-00000000000' + n);
function fake(fail = false) {
  const calls: string[] = [];
  const cursors: Array<string | undefined> = [];
  let active = 0;
  const service = {
    from(table: string) {
      assert.equal(table, 'workspaces');
      let after: string | undefined;
      return {
        select(column: string) { assert.equal(column, 'id'); return this; },
        eq(key: string, value: string) { assert.deepEqual([key,value], ['status','active']); return this; },
        order(key: string) { assert.equal(key, 'id'); return this; },
        limit() { return this; },
        gt(key: string, value: string) { assert.equal(key, 'id'); after = value; return this; },
        async abortSignal(signal: AbortSignal) {
          assert.ok(signal instanceof AbortSignal);
          cursors.push(after);
          assert.ok(cursors.length <= 3);
          // Mimic a server-side cap below the requested page size.
          return { data: ids.filter(id => !after || id > after).slice(0,2).map(id => ({ id })) };
        },
      };
    },
    rpc(name: string, args: { p_workspace_id: string }) {
      assert.equal(name, 'check_warehouse_stock');
      const id = args.p_workspace_id;
      calls.push(id);
      return { async abortSignal(signal: AbortSignal) {
        assert.ok(signal instanceof AbortSignal);
        assert.equal(++active, 1);
        await Promise.resolve();
        active--;
        if (fail && id === ids[0]) throw new Error('offline');
        if (fail && id === ids[1]) return { error: { code: '57014' } };
        return { data: { products: 100, flagged: 1 } };
      } };
    },
  };
  return { service: service as unknown as Parameters<typeof runStockChecks>[0], calls, cursors };
}

test('checks all active pages sequentially, even when a report has findings', async () => {
  const h = fake();
  await runStockChecks(h.service);
  assert.deepEqual(h.calls, ids);
  assert.deepEqual(h.cursors, [undefined, ids[1], ids[2]]);
});

test('reports a failed job after checking the rest despite transport and query errors', async () => {
  const h = fake(true);
  await assert.rejects(runStockChecks(h.service), /gagal untuk 2 workspace/);
  assert.deepEqual(h.calls, ids);
});
