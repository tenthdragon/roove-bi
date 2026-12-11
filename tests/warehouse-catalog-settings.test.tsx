import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import React, { type ComponentType } from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { fmtRupiah } from '../lib/utils';
import type { WarehouseCatalogProduct, WarehouseVendor } from '../lib/warehouse-ledger-actions';

const require = createRequire(import.meta.url);
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { outputText } = transpileModule(
  readFileSync(new URL('../app/dashboard/warehouse-settings/page.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022 } },
);

const vendor: WarehouseVendor = {
  id: 21, name: 'Vendor Uji', address: null, phone: null, pic_name: null, notes: null, is_pkp: false,
};
const legacy: WarehouseCatalogProduct = {
  id: 40, name: 'Produk Lama', sku: null, category: 'wip', unit: 'pcs', entity: 'RTI', warehouse: 'GUDANG-UJI',
  price_list: null, hpp: null, vendor: 'Vendor Historis', vendor_id: vendor.id, brand_id: 7, is_active: true,
  brands: { id: 7, name: 'Merek Lama Nonaktif' }, warehouse_vendors: { id: vendor.id, name: vendor.name },
};
const another: WarehouseCatalogProduct = {
  ...legacy, id: 41, name: 'Produk Lain', sku: 'UJI-LAIN', category: 'fg', entity: 'RLB', warehouse: 'GUDANG-LAIN',
  is_active: false, vendor: null, vendor_id: null, brand_id: null, brands: null, warehouse_vendors: null,
};
const activeBrand = { id: 9, name: 'Merek Aktif' };

type CatalogActions = Pick<typeof import('../lib/warehouse-ledger-actions'),
  'getProductsFull' | 'getVendors' | 'updateProduct' | 'updateVendor' | 'deleteVendor' | 'deactivateProduct'
> & {
  createProduct(input: Parameters<typeof import('../lib/warehouse-ledger-actions').createProduct>[0]): Promise<unknown>;
  createVendor(input: Parameters<typeof import('../lib/warehouse-ledger-actions').createVendor>[0]): Promise<unknown>;
};

async function withCatalog(
  overrides: Partial<CatalogActions>,
  exercise: (root: ReactTestInstance, redirects: string[]) => Promise<void>,
  options: { permissions?: string[]; role?: string; tab?: string; confirm?: (message: string) => boolean } = {},
) {
  const redirects: string[] = [];
  const permissions = new Set(options.permissions ?? ['whs:products']);
  const role = options.role ?? 'warehouse';
  const actions: CatalogActions = {
    getProductsFull: async () => [legacy, another],
    getVendors: async () => [vendor],
    updateProduct: async () => { assert.fail('Unexpected product update'); },
    updateVendor: async () => { assert.fail('Unexpected vendor update'); },
    deleteVendor: async () => { assert.fail('Unexpected vendor deletion'); },
    deactivateProduct: async () => { assert.fail('Unexpected product deactivation'); },
    createProduct: async () => { assert.fail('Unexpected product creation'); },
    createVendor: async () => { assert.fail('Unexpected vendor creation'); },
    ...overrides,
  };
  const pageComponents = {
    '@/components/BrandManager': 'Brand panel',
    '@/components/ScalevCatalogSettingsTab': 'Scalev catalog',
    '@/components/ScalevBundleMappingSettingsTab': 'Bundle mapping',
    '@/components/ScalevProductMappingSettingsTab': 'Product mapping',
    '@/components/WarehouseActivityLogTab': 'Warehouse activity log',
  };
  const dependencies: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'next/link': { __esModule: true, default: (props: React.ComponentProps<'a'>) => <a {...props} /> },
    '@/lib/warehouse-ledger-actions': actions,
    '@/lib/brand-actions': { fetchActiveBrands: async () => [activeBrand] },
    '@/lib/utils': { fmtRupiah },
    '@/lib/PermissionsContext': { usePermissions: () => ({ can: (key: string) => role === 'owner' || permissions.has(key), role }) },
    '@/lib/WorkspaceContext': { useWorkspace: () => ({ activeWorkspace: { settings: { inventory_entity: 'RTI', warehouse_code: 'GUDANG-UJI' } } }) },
    ...Object.fromEntries(Object.entries(pageComponents).map(([name, text]) => [
      name, { __esModule: true, default: () => <div>{text}</div> },
    ])),
  };
  const moduleExports = {} as { default: ComponentType };
  new Function('require', 'exports', 'window', 'confirm', outputText)(
    (name: string) => {
      assert.ok(name in dependencies, `Unexpected dependency ${name}`);
      return dependencies[name];
    },
    moduleExports,
    { location: { search: options.tab ? `?tab=${options.tab}` : '', replace: (path: string) => redirects.push(path) } },
    options.confirm ?? (() => true),
  );
  const Catalog = moduleExports.default;
  let renderer!: ReturnType<typeof create>;
  try {
    await act(async () => { renderer = create(<Catalog />); });
    await exercise(renderer.root, redirects);
  } finally {
    await act(async () => { renderer?.unmount(); });
  }
}

function textOf(node: ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('');
}

function button(root: ReactTestInstance, label: string) {
  const match = root.findAllByType('button').find(node => textOf(node) === label);
  assert.ok(match, `Missing button ${label}`);
  return match;
}

function row(root: ReactTestInstance, name: string) {
  const match = root.findAllByType('tr').find(node => {
    const cell = node.findAllByType('td')[0];
    return cell && textOf(cell) === name;
  });
  assert.ok(match, `Missing catalog row ${name}`);
  return match;
}

function labeledField(root: ReactTestInstance, label: string, tag: 'input' | 'select' = 'input') {
  const match = root.findAllByType('label').find(node => textOf(node) === label);
  assert.ok(match?.parent, `Missing label ${label}`);
  return match.parent.findByType(tag);
}

async function click(node: ReactTestInstance) {
  await act(async () => { void node.props.onClick(); });
}

async function change(node: ReactTestInstance, value: string | boolean) {
  await act(async () => {
    node.props.onChange({ target: typeof value === 'boolean' ? { checked: value } : { value } });
  });
}

test('catalog deep links respect tab permissions and legacy owner routing', async () => {
  await withCatalog({
    getProductsFull: async () => { assert.fail('The hidden product tab must not load'); },
    getVendors: async () => { assert.fail('The hidden vendor tab must not load'); },
  }, async (root, redirects) => {
    assert.deepEqual(root.findAllByType('button').map(textOf), [
      'External Catalog · Scalev', 'External Item Mapping', 'Bundle Composition', 'Audit Log',
    ]);
    assert.match(textOf(root), /Scalev catalog/);
    assert.deepEqual(redirects, []);
  }, { permissions: ['whs:mapping'], tab: 'vendors' });

  await withCatalog({}, async (root, redirects) => {
    assert.deepEqual(redirects, ['/dashboard/business-settings']);
    assert.match(textOf(root), /Brand panel/);
  }, { role: 'owner', tab: 'business-directory' });
});

test('product creation uses workspace defaults, keeps SKU text, and sends typed prices and IDs', async () => {
  let additions = 0;
  let reads = 0;
  let products = [legacy, another];
  await withCatalog({
    getProductsFull: async filters => {
      assert.deepEqual(filters, { includeInactive: true });
      if (++reads === 2) throw new Error('Daftar belum bisa dimuat ulang');
      return products;
    },
    createProduct: async payload => {
      additions += 1;
      assert.deepEqual(payload, {
        name: 'Produk Baru', sku: '000047', category: 'fg', unit: 'pcs', entity: 'RTI', warehouse: 'GUDANG-UJI',
        price_list: 25000.5, hpp: 0, vendor_id: 21, brand_id: 9,
      });
      products = [...products, { ...legacy, ...payload, sku: '000047', id: 42 }];
    },
  }, async root => {
    await click(button(root, '+ Tambah Produk'));
    await click(button(root, 'Simpan'));
    assert.match(textOf(root.findByProps({ role: 'alert' })), /Nama produk wajib/);
    assert.equal(additions, 0);
    assert.equal(labeledField(root, 'Gudang').props.value, 'GUDANG-UJI');
    await change(labeledField(root, 'Nama *'), ' Produk Baru ');
    await change(labeledField(root, 'SKU'), ' 000047 ');
    await change(labeledField(root, 'Harga Jual'), '25000.5');
    await change(labeledField(root, 'Brand', 'select'), '9');
    await change(labeledField(root, 'Vendor', 'select'), '21');
    await click(button(root, 'Simpan'));
    assert.equal(additions, 1);
    assert.match(textOf(root.findByProps({ role: 'alert' })), /Daftar belum bisa dimuat ulang/);
    assert.match(textOf(root.findByProps({ role: 'status' })), /Produk ditambahkan/);
    await click(button(root, 'Coba lagi'));
    assert.equal(additions, 1);
    assert.match(textOf(row(root, 'Produk Baru')), /000047/);
    assert.match(textOf(root.findByProps({ role: 'status' })), /Produk ditambahkan/);
  });
});

test('product search and filters work with legacy rows and saved editing retains the inactive brand', async () => {
  let saved = 0;
  let product = legacy;
  await withCatalog({
    getProductsFull: async () => [product, another],
    updateProduct: async (id, payload) => {
      saved += 1;
      assert.equal(id, legacy.id);
      assert.deepEqual(payload, {
        sku: '000040', price_list: 0, hpp: 0, vendor_id: 21, brand_id: 7, category: 'wip', unit: 'pcs',
      });
      product = { ...product, ...payload };
    },
  }, async root => {
    await change(root.findByProps({ placeholder: 'Cari SKU/produk/vendor...' }), 'vendor uji');
    assert.match(textOf(root), /Produk Lama/);
    assert.doesNotMatch(textOf(root), /Produk Lain/);
    await change(root.findByProps({ 'aria-label': 'Filter gudang' }), 'GUDANG-LAIN-RLB');
    assert.doesNotMatch(textOf(root), /Produk Lama/);
    await change(root.findByProps({ 'aria-label': 'Filter gudang' }), 'all');
    await change(root.findByProps({ 'aria-label': 'Filter kategori produk' }), 'wip');
    await click(button(row(root, 'Produk Lama'), 'Edit'));
    const editRow = row(root, 'Produk Lama');
    const brandSelect = editRow.findAllByType('select').find(node => node.props.value === '7');
    assert.ok(brandSelect);
    assert.match(textOf(brandSelect), /Merek Lama Nonaktif/);
    const sku = editRow.findAllByType('input')[0];
    assert.equal(sku.props.value, '');
    await change(sku, '000040');
    await click(button(editRow, 'Save'));
    assert.equal(saved, 1);
    assert.match(textOf(row(root, 'Produk Lama')), /000040/);
  });
});

test('a failed catalog load shows an error and retry restores products', async () => {
  let reads = 0;
  await withCatalog({
    getProductsFull: async () => {
      if (++reads === 1) throw { message: 'Katalog sementara tidak tersedia' };
      return [legacy];
    },
  }, async root => {
    assert.equal(textOf(root.findByProps({ role: 'alert' })), 'Katalog sementara tidak tersedia');
    assert.equal(root.findAllByType('tbody').length, 0);
    await click(button(root, 'Coba lagi'));
    assert.equal(reads, 2);
    assert.match(textOf(row(root, 'Produk Lama')), /Merek Lama Nonaktif/);
    assert.equal(root.findAllByProps({ role: 'alert' }).length, 0);
  });
});

test('vendor edits preserve the draft and leading zeroes, and deletion requires confirmation', async () => {
  const rejected = Promise.withResolvers<void>();
  let updates = 0;
  let deletes = 0;
  let allowDelete = false;
  let vendors = [vendor];
  await withCatalog({
    getVendors: async () => vendors,
    updateVendor: async (id, payload) => {
      updates += 1;
      assert.equal(id, vendor.id);
      assert.deepEqual(payload, { name: vendor.name, address: null, phone: '000123', pic_name: null, notes: null, is_pkp: true });
      if (updates === 1) return rejected.promise;
      vendors = [{ ...vendor, ...payload }];
    },
    deleteVendor: async id => {
      assert.equal(id, vendor.id);
      deletes += 1;
      vendors = [];
    },
  }, async root => {
    await click(button(row(root, vendor.name), 'Hapus'));
    assert.equal(deletes, 0);
    await click(button(row(root, vendor.name), 'Edit'));
    const editing = root.findAllByType('tbody')[0].findByType('tr');
    const [name, checkbox, , phone] = editing.findAllByType('input');
    assert.equal(name.props.value, vendor.name);
    assert.equal(phone.props.value, '');
    await change(phone, '000123');
    await change(checkbox, true);
    const save = button(editing, 'Save');
    await act(async () => { void save.props.onClick(); void save.props.onClick(); });
    assert.equal(updates, 1);
    assert.equal(save.props.disabled, true);
    await act(async () => { rejected.reject(new Error('Perubahan vendor ditolak')); });
    assert.match(textOf(root.findByProps({ role: 'alert' })), /Perubahan vendor ditolak/);
    assert.equal(phone.props.value, '000123');
    await click(save);
    assert.equal(updates, 2);
    const cells = row(root, vendor.name).findAllByType('td');
    assert.equal(textOf(cells[1]), 'PKP');
    assert.equal(textOf(cells[3]), '000123');
    allowDelete = true;
    await click(button(row(root, vendor.name), 'Hapus'));
    assert.equal(deletes, 1);
    assert.match(textOf(root), /Belum ada vendor/);
  }, {
    permissions: ['whs:vendors'],
    confirm(message) {
      assert.match(message, /Vendor Uji/);
      return allowDelete;
    },
  });
});
