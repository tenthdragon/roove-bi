import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';

const require = createRequire(import.meta.url);
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type ProviderModule = typeof import('../lib/ActiveBrandsContext');
type BrandResponse = { data: unknown; error?: { message: string } };
const { outputText } = transpileModule(
  readFileSync(new URL('../lib/ActiveBrandsContext.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022 } },
);

async function withActiveBrands(
  load: (workspaceId: string) => BrandResponse | Promise<BrandResponse>,
  run: (dashboard: {
    state: () => ReturnType<ProviderModule['useActiveBrands']>;
    update: (workspaceId: string) => Promise<void>;
    workspaces: string[];
  }) => Promise<void>,
) {
  let activeWorkspaceId = 'roove';
  const workspaces: string[] = [];
  const supabase = {
    from(table: string) {
      assert.equal(table, 'brands');
      const filters: Array<[string, string | boolean]> = [];
      return {
        select(column: string) {
          assert.equal(column, 'name');
          return this;
        },
        eq(key: string, value: string | boolean) {
          filters.push([key, value]);
          return this;
        },
        async order(column: string) {
          assert.equal(column, 'name');
          const workspaceId = filters.find(([key]) => key === 'workspace_id')?.[1];
          assert.ok(typeof workspaceId === 'string');
          assert.deepEqual(filters, [['workspace_id', activeWorkspaceId], ['is_active', true]]);
          workspaces.push(workspaceId);
          return load(workspaceId);
        },
      };
    },
  };
  const dependencies: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/lib/supabase-browser': { useSupabase: () => supabase },
    '@/lib/WorkspaceContext': { useWorkspace: () => ({ activeWorkspace: { id: activeWorkspaceId } }) },
  };
  const provider = {} as ProviderModule;
  new Function('require', 'exports', 'console', outputText)((name: string) => {
    assert.ok(name in dependencies, `Unexpected active brands dependency: ${name}`);
    return dependencies[name];
  }, provider, { error() {} });

  let current: ReturnType<ProviderModule['useActiveBrands']> | undefined;
  function Report() {
    current = provider.useActiveBrands();
    return null;
  }
  const tree = () => <provider.ActiveBrandsProvider><Report /></provider.ActiveBrandsProvider>;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(tree()); });
  try {
    await run({
      state() {
        assert.ok(current);
        return current;
      },
      async update(workspaceId) {
        activeWorkspaceId = workspaceId;
        await act(async () => { renderer.update(tree()); });
      },
      workspaces,
    });
  } finally {
    await act(async () => { renderer.unmount(); });
  }
}

test('loads active brand names for the current workspace and matches case-insensitively', async () => {
  const brands = Promise.withResolvers<BrandResponse>();
  await withActiveBrands(() => brands.promise, async ({ state, workspaces }) => {
    assert.equal(state().loading, true);
    assert.equal(state().isActiveBrand('Any brand'), true);
    await act(async () => { brands.resolve({ data: [{ name: 'Pluve' }, { name: 'Roove' }] }); });
    assert.deepEqual(workspaces, ['roove']);
    assert.deepEqual(state().activeBrands, ['Pluve', 'Roove']);
    assert.equal(state().loading, false);
    assert.equal(state().error, null);
    assert.equal(state().isActiveBrand('ROOVE'), true);
    assert.equal(state().isActiveBrand('Unknown'), false);
  });
});

test('workspace changes hide the previous brand list and ignore late responses', async () => {
  const slow = Promise.withResolvers<BrandResponse>();
  await withActiveBrands((workspaceId) => {
    if (workspaceId === 'apurva') return slow.promise;
    return { data: workspaceId === 'roove' ? [{ name: 'Roove' }] : [{ name: 'Another Brand' }] };
  }, async ({ state, update, workspaces }) => {
    assert.deepEqual(state().activeBrands, ['Roove']);
    await update('apurva');
    assert.equal(state().loading, true);
    assert.deepEqual(state().activeBrands, []);
    await update('another-workspace');
    await act(async () => { slow.resolve({ data: [{ name: 'Apurva' }] }); });
    assert.deepEqual(workspaces, ['roove', 'apurva', 'another-workspace']);
    assert.deepEqual(state().activeBrands, ['Another Brand']);
    assert.equal(state().loading, false);
    assert.equal(state().isActiveBrand('Apurva'), false);
  });
});

test('brand loading failure clears prior results and an empty workspace can recover', async () => {
  await withActiveBrands((workspaceId) => {
    if (workspaceId === 'roove') return { data: [{ name: 'Roove' }] };
    if (workspaceId === 'apurva') return { data: null, error: { message: 'Access denied' } };
    return { data: [] };
  }, async ({ state, update }) => {
    assert.equal(state().isActiveBrand('Roove'), true);
    await update('apurva');
    assert.deepEqual(state().activeBrands, []);
    assert.equal(state().loading, false);
    assert.equal(state().error, 'Access denied');
    assert.equal(state().isActiveBrand('Roove'), false);
    await update('another-workspace');
    assert.deepEqual(state().activeBrands, []);
    assert.equal(state().loading, false);
    assert.equal(state().error, null);
    assert.equal(state().isActiveBrand('Roove'), false);
  });
});

test('a malformed response surfaces an error instead of reporting a partial brand list', async () => {
  await withActiveBrands(() => ({ data: [{ name: 'Roove' }, { name: null }] }), async ({ state }) => {
    assert.equal(state().loading, false);
    assert.equal(state().error, 'Invalid active brand response');
    assert.deepEqual(state().activeBrands, []);
    assert.equal(state().isActiveBrand('Roove'), false);
  });
});
