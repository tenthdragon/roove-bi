import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import React, { type ComponentType } from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { toneText } from '../lib/theme-tones';

const require = createRequire(import.meta.url);
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { outputText } = transpileModule(
  readFileSync(new URL('../components/FinancialSettingsPage.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022 } },
);

const active = {
  id: 'test-active', bank: 'Bank Uji Lama', account_no: '00000001', account_name: 'Pemilik Uji Satu',
  business_name: 'Bisnis Uji Satu', description: null, is_active: true,
};
const inactive = {
  id: 'test-inactive', bank: 'BRI', account_no: '00000002', account_name: 'Pemilik Uji Dua',
  business_name: 'Bisnis Uji Dua', description: 'Hanya tes', is_active: false,
};
const newDetails = {
  bank: 'BCA', account_no: '00000003', account_name: 'Pemilik Uji Baru',
  business_name: 'Bisnis Uji Satu', description: '', is_active: true,
};
type Account = typeof active | typeof inactive;
type Request = { method: string; body: Record<string, unknown> | null; signal?: AbortSignal | null };

async function withSettings(
  send: (request: Request) => Response | Promise<Response>,
  run: (view: { renderer: ReturnType<typeof create>; requests: Request[] }) => Promise<void>,
  confirmDeletion: (message: string) => boolean = () => true,
) {
  const dependencies: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    './FinancialTargetManager': { default: () => null, __esModule: true },
    '@/lib/theme-tones': { toneText },
  };
  const requests: Request[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    assert.equal(input, '/api/bank-accounts');
    const request = {
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : null,
      signal: init?.signal,
    };
    requests.push(request);
    return send(request);
  };
  const exports = {} as { default: ComponentType };
  new Function('require', 'exports', 'fetch', 'confirm', outputText)(
    (name: string) => {
      assert.ok(name in dependencies, `Unexpected Financial Settings dependency: ${name}`);
      return dependencies[name];
    }, exports, fakeFetch, confirmDeletion,
  );
  const Settings = exports.default;
  let renderer!: ReturnType<typeof create>;
  await act(async () => { renderer = create(<Settings />); });
  try {
    await run({ renderer, requests });
  } finally {
    await act(async () => { renderer.unmount(); });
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

function accountRow(root: ReactTestInstance, accountNo: string) {
  const match = root.findAllByType('tr').find(node => textOf(node).includes(accountNo));
  assert.ok(match, `Missing synthetic account ${accountNo}`);
  return match;
}

async function fillNewAccount(root: ReactTestInstance) {
  const form = root.findByType('form');
  const fields = form.findAllByType('input').filter(input => input.props.type !== 'checkbox');
  const values = [newDetails.account_no, newDetails.account_name, newDetails.business_name];
  await act(async () => fields.slice(0, 3).forEach((field, index) => field.props.onChange({
    target: { value: values[index] },
  })));
}

async function submit(root: ReactTestInstance) {
  await act(async () => { await root.findByType('form').props.onSubmit({ preventDefault() {} }); });
}

test('creates, edits and changes status using the existing API contract and preserves leading zeroes', async () => {
  let accounts: Account[] = [active, inactive];
  await withSettings(({ method, body }) => {
    if (method === 'GET') return Response.json({ accounts });
    if (method === 'POST') {
      assert.deepEqual(body, newDetails);
      const account = { ...newDetails, id: 'test-added' };
      accounts = [...accounts, account];
      return Response.json({ account });
    }
    assert.equal(method, 'PATCH');
    const account = accounts.find(row => row.id === body?.id);
    assert.ok(account);
    const updated = { ...account, ...body };
    accounts = accounts.map(row => row.id === updated.id ? updated : row);
    return Response.json({ account: updated });
  }, async ({ renderer, requests }) => {
    const root = renderer.root;
    assert.match(textOf(root), /Bisnis Uji Satu/);
    await act(async () => { button(root, 'Aktif (1)').props.onClick(); });
    assert.doesNotMatch(textOf(root), /00000002/);
    await act(async () => { button(root, 'Semua (2)').props.onClick(); });
    assert.match(textOf(root), /00000002/);

    await act(async () => { button(root, '+ Tambah Rekening').props.onClick(); });
    await submit(root);
    assert.match(textOf(root.findByProps({ role: 'alert' })), /wajib diisi/);
    assert.equal(requests.filter(request => request.method === 'POST').length, 0);
    await fillNewAccount(root);
    await submit(root);
    assert.equal(root.findAllByType('form').length, 0);
    assert.match(textOf(accountRow(root, '00000003')), /Pemilik Uji Baru/);

    await act(async () => { button(accountRow(root, '00000001'), 'Edit').props.onClick(); });
    const form = root.findByType('form');
    const [number, , , description] = form.findAllByType('input');
    const bank = form.findByType('select');
    assert.equal(bank.props.value, active.bank);
    assert.ok(bank.findAllByType('option').some(option => option.props.value === active.bank));
    assert.equal(number.props.value, '00000001');
    assert.equal(description.props.value, '');
    await act(async () => { description.props.onChange({ target: { value: 'Catatan sintetis' } }); });
    await submit(root);
    assert.deepEqual(requests.find(request => request.method === 'PATCH')?.body, {
      ...active, description: 'Catatan sintetis',
    });

    await act(async () => {
      await accountRow(root, '00000001').findByProps({ title: 'Klik untuk nonaktifkan' }).props.onClick();
    });
    assert.deepEqual(requests.filter(request => request.method === 'PATCH').at(-1)?.body, {
      id: active.id, is_active: false,
    });
    assert.ok(accountRow(root, '00000001').findByProps({ title: 'Klik untuk aktifkan' }));
  });
});

test('recovers from a network failure and an unsuccessful response while keeping the form editable', async () => {
  let attempts = 0;
  await withSettings(({ method }) => {
    if (method === 'GET') return Response.json({ accounts: [active] });
    if (++attempts === 1) throw new TypeError('network failure');
    if (attempts === 2) return new Response('Gateway failure', { status: 502 });
    if (attempts === 3) return Response.json({ error: 'Nomor rekening sudah terdaftar' }, { status: 400 });
    return Response.json({ account: { ...newDetails, id: 'test-added' } });
  }, async ({ renderer }) => {
    const root = renderer.root;
    await act(async () => { button(root, '+ Tambah Rekening').props.onClick(); });
    await fillNewAccount(root);
    for (const message of ['Gagal menyimpan rekening', 'Gagal menyimpan rekening', 'Nomor rekening sudah terdaftar']) {
      await submit(root);
      assert.equal(textOf(root.findByProps({ role: 'alert' })), message);
      assert.equal(button(root, 'Simpan').props.disabled, false);
      assert.equal(root.findByType('form').findAllByType('input')[0].props.value, newDetails.account_no);
    }
    await submit(root);
    assert.equal(root.findAllByType('form').length, 0);
  });
});

test('honors delete confirmation and restores the delete control when a request fails', async () => {
  let attempts = 0;
  let allowDeletion = false;
  await withSettings(({ method, body }) => {
    if (method === 'GET') return Response.json({ accounts: attempts === 3 ? [] : [active] });
    assert.equal(method, 'DELETE');
    assert.deepEqual(body, { id: active.id });
    if (++attempts === 1) throw new TypeError('network failure');
    if (attempts === 2) return Response.json({ error: 'Rekening punya histori cash flow' }, { status: 400 });
    return Response.json({ success: true });
  }, async ({ renderer }) => {
    const root = renderer.root;
    const remove = async () => act(async () => {
      await button(accountRow(root, active.account_no), 'Hapus').props.onClick();
    });
    await remove();
    assert.equal(attempts, 0);
    allowDeletion = true;
    for (const message of ['Gagal menghapus rekening', 'Rekening punya histori cash flow']) {
      await remove();
      assert.equal(textOf(root.findByProps({ role: 'alert' })), message);
      assert.equal(button(accountRow(root, active.account_no), 'Hapus').props.disabled, false);
    }
    await remove();
    assert.match(textOf(root), /Belum Ada Rekening Terdaftar/);
  }, () => allowDeletion);
});

test('replaces an older list refresh with the newest successful refresh', async () => {
  const firstPatch = Promise.withResolvers<Response>();
  const secondPatch = Promise.withResolvers<Response>();
  const olderList = Promise.withResolvers<Response>();
  const newerList = Promise.withResolvers<Response>();
  let reads = 0;
  await withSettings(({ method, body }) => {
    if (method === 'PATCH') return body?.id === active.id ? firstPatch.promise : secondPatch.promise;
    switch (++reads) {
      case 1: return Response.json({ accounts: [active, inactive] });
      case 2: return olderList.promise;
      case 3: return newerList.promise;
      default: throw new Error('Unexpected account list request');
    }
  }, async ({ renderer, requests }) => {
    const root = renderer.root;
    const firstButton = accountRow(root, active.account_no).findByProps({ title: 'Klik untuk nonaktifkan' });
    const secondButton = accountRow(root, inactive.account_no).findByProps({ title: 'Klik untuk aktifkan' });
    await act(async () => { void firstButton.props.onClick(); void secondButton.props.onClick(); });
    await act(async () => { firstPatch.resolve(Response.json({ account: active })); });
    await act(async () => { secondPatch.resolve(Response.json({ account: inactive })); });
    const priorReads = requests.filter(request => request.method === 'GET');
    assert.equal(priorReads.length, 3);
    assert.equal(priorReads[1].signal?.aborted, true);
    await act(async () => { newerList.resolve(Response.json({ accounts: [{ ...inactive, is_active: true }] })); });
    await act(async () => { olderList.resolve(Response.json({ accounts: [active] })); });
    assert.doesNotMatch(textOf(root), /00000001/);
    assert.ok(accountRow(root, inactive.account_no).findByProps({ title: 'Klik untuk nonaktifkan' }));
  });
});

test('shows a load error for a malformed account list', async () => {
  await withSettings(() => Response.json({ accounts: [{ ...active, account_no: 123 }] }), async ({ renderer }) => {
    assert.equal(textOf(renderer.root.findByProps({ role: 'alert' })), 'Gagal memuat rekening');
    assert.doesNotMatch(textOf(renderer.root), /Belum Ada Rekening Terdaftar/);
  });
});
