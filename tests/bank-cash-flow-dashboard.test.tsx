import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { act, create, type ReactTestInstance } from 'react-test-renderer';
import BankCashFlowDashboard from '../components/BankCashFlowDashboard';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const december = 'DESEMBER 2026';
const november = 'NOVEMBER 2026';
const accounts = [
  { account_no: '000001', business_name: 'Bisnis Uji Alfa' },
  { account_no: '000002', business_name: 'Bisnis Uji Beta' },
];

function summary(period: string, amount: number, account: string | null = accounts[0].account_no) {
  return Response.json({
    periods: [december, november],
    currentPeriod: period,
    sessions: [{
      id: 'uji-sesi', bank: 'BCA', period_label: period, account_no: account,
      opening_balance: null, closing_balance: null, total_credit: amount, total_debit: 0, transaction_count: 1,
    }],
    dailyData: [{ date: '2026-12-01', total_credit: amount, total_debit: 0 }],
    transactions: [],
    total: 0,
  });
}

function transactions(description: string, total = 1) {
  return Response.json({
    transactions: [{
      id: 'uji-transaksi', bank: 'BCA', transaction_date: '2026-12-01', transaction_time: null,
      account_no: null, description, tag: null, tag_auto: null, credit_amount: 100, debit_amount: 0,
      running_balance: null,
    }],
    total,
  });
}

type Request = { url: URL; method: string; signal?: AbortSignal | null; body?: BodyInit | null };

async function withDashboard(
  send: (request: Request) => Response | Promise<Response>,
  run: (root: ReactTestInstance, requests: Request[]) => Promise<void>,
) {
  const fetchBefore = globalThis.fetch;
  const confirmBefore = globalThis.confirm;
  const requests: Request[] = [];
  globalThis.confirm = () => true;
  globalThis.fetch = async (input, init) => {
    const request = {
      url: new URL(String(input), 'http://test'),
      method: init?.method ?? 'GET',
      signal: init?.signal,
      body: init?.body,
    };
    requests.push(request);
    if (request.url.pathname === '/api/bank-accounts') return Response.json({ accounts });
    return send(request);
  };

  let renderer!: ReturnType<typeof create>;
  try {
    await act(async () => { renderer = create(<BankCashFlowDashboard />); });
    await run(renderer.root, requests);
  } finally {
    await act(async () => { renderer?.unmount(); });
    globalThis.fetch = fetchBefore;
    globalThis.confirm = confirmBefore;
  }
}

function textOf(node: ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('');
}

async function click(node: ReactTestInstance) {
  await act(async () => { void node.props.onClick(); });
}

function button(root: ReactTestInstance, label: string) {
  const match = root.findAllByType('button').find(node => textOf(node) === label);
  assert.ok(match, `Missing button ${label}`);
  return match;
}

async function selectPeriod(root: ReactTestInstance, period: string) {
  await act(async () => {
    root.findByProps({ 'aria-label': 'Periode mutasi bank' }).props.onChange({ target: { value: period } });
  });
}

test('late period results cannot replace the most recently selected business summary', async () => {
  const older = Promise.withResolvers<Response>();
  const newer = Promise.withResolvers<Response>();
  await withDashboard(({ url }) => {
    if (url.searchParams.get('limit') === '50') return transactions('Transaksi uji');
    if (url.searchParams.get('business') === accounts[1].business_name) {
      assert.equal(url.searchParams.has('period'), false);
      return newer.promise;
    }
    if (url.searchParams.get('period') === november) return older.promise;
    return summary(december, 12000);
  }, async (root, requests) => {
    assert.match(textOf(root), /Rp 12\.000/);
    await selectPeriod(root, november);
    await click(button(root, accounts[1].business_name));
    assert.equal(requests.find(request => request.url.searchParams.get('period') === november)?.signal?.aborted, true);
    assert.doesNotMatch(textOf(root), /Rp 12\.000/);
    await act(async () => { newer.resolve(summary(december, 34000, accounts[1].account_no)); });
    await act(async () => { older.resolve(summary(november, 56000)); });
    assert.match(textOf(root), /Rp 34\.000/);
    assert.doesNotMatch(textOf(root), /Rp 56\.000/);
    assert.match(textOf(root), /TOTAL Bisnis Uji Beta/);
    assert.equal(root.findByProps({ 'aria-label': 'Periode mutasi bank' }).props.value, december);
  });
});

test('malformed summary hides stale balances and refresh retries the selected period', async () => {
  let novemberLoads = 0;
  await withDashboard(({ url }) => {
    if (url.searchParams.get('limit') === '50') return transactions('Transaksi uji');
    if (url.searchParams.get('period') !== november) return summary(december, 12000);
    if (++novemberLoads === 1) return Response.json({ periods: [november], sessions: 'invalid' });
    return summary(november, 45000);
  }, async root => {
    await selectPeriod(root, november);
    assert.match(textOf(root.findByProps({ role: 'alert' })), /Gagal memuat data/);
    assert.doesNotMatch(textOf(root), /Rp 12\.000|Rincian Transaksi/);
    await click(root.findByProps({ title: 'Refresh' }));
    assert.equal(novemberLoads, 2);
    assert.equal(root.findAllByProps({ role: 'alert' }).length, 0);
    assert.match(textOf(root), /Rp 45\.000/);
  });
});

test('transaction filters ignore stale responses and a failed page can be retried', async () => {
  const older = Promise.withResolvers<Response>();
  let outgoingAttempts = 0;
  await withDashboard(({ url }) => {
    if (url.searchParams.get('limit') === '0') return summary(december, 12000);
    if (url.searchParams.get('bank') === 'BCA' && !url.searchParams.has('type')) return older.promise;
    if (url.searchParams.get('type') === 'DB') {
      assert.equal(url.searchParams.get('bank'), 'BCA');
      if (url.searchParams.get('page') === '2') {
        if (++outgoingAttempts === 1) return Response.json({ error: 'Rincian sementara gagal' }, { status: 503 });
        return transactions('Transaksi halaman kedua', 51);
      }
      return transactions('Transaksi keluar terbaru', 51);
    }
    return transactions('Transaksi awal');
  }, async (root, requests) => {
    assert.match(textOf(root), /Transaksi awal/);
    await click(button(root, 'BCA'));
    await click(button(root, 'Keluar'));
    assert.equal(requests.find(request => request.url.searchParams.get('bank') === 'BCA')?.signal?.aborted, true);
    await act(async () => { older.resolve(transactions('Balapan respons lama')); });
    assert.match(textOf(root), /Transaksi keluar terbaru/);
    assert.doesNotMatch(textOf(root), /Balapan respons lama/);
    await click(button(root, 'Next ›'));
    assert.match(textOf(root.findByProps({ role: 'alert' })), /Rincian sementara gagal/);
    assert.doesNotMatch(textOf(root), /Transaksi keluar terbaru|Tidak ada transaksi/);
    await click(button(root, 'Coba lagi'));
    assert.match(textOf(root), /Transaksi halaman kedua/);
    assert.match(textOf(root), /Hal 2 \/ 2/);
    assert.equal(root.findAllByProps({ role: 'alert' }).length, 0);
  });
});

test('a completed CSV upload refreshes the current business and period', async () => {
  const upload = Promise.withResolvers<Response>();
  await withDashboard(({ url, body }) => {
    if (url.pathname === '/api/bank-csv-upload') {
      assert.ok(body instanceof FormData);
      assert.equal((body.get('file') as File).name, 'mutasi-uji.csv');
      return upload.promise;
    }
    if (url.searchParams.get('limit') === '50') return transactions('Transaksi uji');
    if (url.searchParams.has('business')) return summary(november, 35000, accounts[1].account_no);
    return summary(december, 12000);
  }, async (root, requests) => {
    await click(button(root, '↑ Upload CSV'));
    await act(async () => {
      root.findByProps({ type: 'file' }).props.onChange({
        target: { files: [new File(['data-uji'], 'mutasi-uji.csv')], value: '' },
      });
    });
    await click(button(root, accounts[1].business_name));
    await act(async () => {
      upload.resolve(Response.json({ bank: 'BCA', account_no: '000002', period_label: november, inserted: 1 }));
    });
    const latestSummary = requests.findLast(request => request.url.searchParams.get('limit') === '0');
    assert.equal(latestSummary?.url.searchParams.get('business'), accounts[1].business_name);
    assert.equal(latestSummary?.url.searchParams.get('period'), november);
    assert.match(textOf(root), /\*\*\*\*0002/);
    assert.match(textOf(root), /Rp 35\.000/);
  });
});

test('a rejected transaction tag keeps the stored tag and allows retry', async () => {
  let tagAttempts = 0;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { addEventListener() {}, removeEventListener() {} },
  });
  try {
    await withDashboard(({ url, method, body }) => {
      if (url.pathname === '/api/bank-transactions') {
        assert.equal(method, 'PATCH');
        assert.deepEqual(JSON.parse(String(body)), { id: 'uji-transaksi', tag: 'supplier' });
        if (++tagAttempts === 1) return Response.json({ error: 'Tag ditolak' }, { status: 403 });
        return Response.json({ transaction: { id: 'uji-transaksi', tag: 'supplier' } });
      }
      if (url.searchParams.get('limit') === '50') return transactions('Transaksi tag uji');
      return summary(december, 12000);
    }, async root => {
      const row = root.findAllByType('tr').find(item => textOf(item).includes('Transaksi tag uji'));
      assert.ok(row);
      await click(button(row, 'N/A'));
      await click(button(row, 'Supplier'));
      assert.match(textOf(root.findByProps({ role: 'alert' })), /Tag ditolak/);
      await click(button(row, 'N/A'));
      await click(button(row, 'Supplier'));
      assert.match(textOf(row), /Supplier/);
      assert.equal(tagAttempts, 2);
      assert.equal(root.findAllByProps({ role: 'alert' }).length, 0);
    });
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('deletion stays scoped to the exact account and displays server errors', async () => {
  await withDashboard(({ url, method }) => {
    if (method === 'DELETE') {
      assert.deepEqual(Object.fromEntries(url.searchParams), { bank: 'BCA', period: december, account: '000001' });
      return Response.json({ error: 'Sesi belum dapat dihapus' }, { status: 409 });
    }
    if (url.searchParams.get('limit') === '50') return transactions('Transaksi uji');
    return summary(december, 12000);
  }, async (root, requests) => {
    await click(root.findByProps({ title: 'Hapus' }));
    assert.equal(requests.filter(request => request.method === 'DELETE').length, 1);
    assert.match(textOf(root.findByProps({ role: 'alert' })), /Sesi belum dapat dihapus/);
    assert.match(textOf(root), /Rp 12\.000/);
  });

  await withDashboard(({ url, method }) => {
    assert.equal(method, 'GET');
    return url.searchParams.get('limit') === '50' ? transactions('Transaksi lama uji') : summary(december, 1000, null);
  }, async (root, requests) => {
    assert.match(textOf(root), /TOTAL Lainnya/);
    await click(root.findByProps({ title: 'Hapus' }));
    assert.equal(requests.some(request => request.method === 'DELETE'), false);
    assert.match(textOf(root.findByProps({ role: 'alert' })), /tidak memiliki nomor rekening/);
  });
});
