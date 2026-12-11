'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import {
  getProductsFull,
  createProduct,
  updateProduct,
  deactivateProduct,
  getVendors,
  createVendor,
  updateVendor,
  deleteVendor,
  type WarehouseCatalogProduct,
  type WarehouseVendor,
} from '@/lib/warehouse-ledger-actions';
import { fetchActiveBrands } from '@/lib/brand-actions';
import { fmtRupiah } from '@/lib/utils';
import BrandManager from '@/components/BrandManager';
import ScalevCatalogSettingsTab from '@/components/ScalevCatalogSettingsTab';
import ScalevBundleMappingSettingsTab from '@/components/ScalevBundleMappingSettingsTab';
import ScalevProductMappingSettingsTab from '@/components/ScalevProductMappingSettingsTab';
import WarehouseActivityLogTab from '@/components/WarehouseActivityLogTab';
import { usePermissions } from '@/lib/PermissionsContext';
import { useWorkspace } from '@/lib/WorkspaceContext';

const SUB_TABS = [
  { id: 'brands', label: 'Brands', permissionKey: 'whs:brands' },
  { id: 'products', label: 'Products & Variants', permissionKey: 'whs:products' },
  { id: 'vendors', label: 'Vendors', permissionKey: 'whs:vendors' },
  { id: 'catalog', label: 'External Catalog · Scalev', permissionKey: 'whs:mapping' },
  { id: 'catalog-mapping', label: 'External Item Mapping', permissionKey: 'whs:mapping' },
  { id: 'bundle-mapping', label: 'Bundle Composition', permissionKey: 'whs:mapping' },
  { id: 'activity-log', label: 'Audit Log', permissionKey: 'whs:mapping' },
] as const;

type CatalogTab = typeof SUB_TABS[number]['id'];
type CatalogMessage = { type: 'error' | 'success'; text: string };
type ProductEdit = {
  sku: string;
  category: string;
  unit: string;
  price_list: string;
  hpp: string;
  vendor_id: string;
  brand_id: string;
};
type ProductDraft = ProductEdit & { name: string; entity: string; warehouse: string };
type VendorDraft = {
  name: string;
  address: string;
  phone: string;
  pic_name: string;
  notes: string;
  is_pkp: boolean;
};

const emptyVendor: VendorDraft = { name: '', address: '', phone: '', pic_name: '', notes: '', is_pkp: false };
const emptyProductEdit: ProductEdit = { sku: '', category: 'fg', unit: 'pcs', price_list: '', hpp: '', vendor_id: '', brand_id: '' };

function newProductDraft(entity: string, warehouse: string): ProductDraft {
  return { ...emptyProductEdit, name: '', entity, warehouse };
}

function errorText(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'message' in error
    && typeof error.message === 'string' && error.message) return error.message;
  return fallback;
}

async function loadProductCatalog() {
  const [products, brands, vendors] = await Promise.all([
    getProductsFull({ includeInactive: true }), fetchActiveBrands(), getVendors(),
  ]);
  return { products, brands, vendors };
}

const emptyProductCatalog: Awaited<ReturnType<typeof loadProductCatalog>> = { products: [], brands: [], vendors: [] };

function useCatalogRead<T>(load: () => Promise<T>, fallback: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    revision: number;
    data: T | null;
    error: string;
  } | null>(null);

  useEffect(() => {
    let current = true;
    async function read() {
      try {
        const data = await load();
        if (current) setResult({ revision, data, error: '' });
      } catch (error) {
        if (current) setResult({ revision, data: null, error: errorText(error, fallback) });
      }
    }
    void read();
    return () => { current = false; };
  }, [load, fallback, revision]);

  const latest = result?.revision === revision ? result : null;
  return {
    data: latest?.data ?? null,
    error: latest?.error ?? '',
    loading: latest === null,
    refresh: () => setRevision(current => current + 1),
  };
}

function useCatalogMutation(refresh: () => void) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<CatalogMessage | null>(null);
  const pending = useRef(false);

  async function mutate(action: () => Promise<void>, success: string, fallback: string) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setMessage(null);
    try {
      await action();
      setMessage({ type: 'success', text: success });
      refresh();
    } catch (error) {
      setMessage({ type: 'error', text: errorText(error, fallback) });
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return { message, setMessage, saving, mutate };
}

function CatalogNotice({ message }: { message: CatalogMessage }) {
  const success = message.type === 'success';
  return (
    <div role={success ? 'status' : 'alert'} style={{
      padding: '8px 12px', borderRadius: 8, marginBottom: 12, fontSize: 12,
      background: success ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)',
      color: success ? 'var(--tone-emerald)' : 'var(--tone-red)',
    }}>
      {message.text}
    </div>
  );
}

function CatalogReadError({ error, retry, message }: {
  error: string;
  retry: () => void;
  message: CatalogMessage | null;
}) {
  return (
    <>
      {message?.type === 'success' && <CatalogNotice message={message} />}
      <CatalogNotice message={{ type: 'error', text: error }} />
      <button onClick={retry}>Coba lagi</button>
    </>
  );
}

const DEFAULT_CATEGORIES = ['fg', 'sachet', 'packaging', 'bonus', 'wip', 'wip_material', 'other'];
function compareCategoryOption(a: string, b: string) {
  const left = String(a || '').trim().toLowerCase();
  const right = String(b || '').trim().toLowerCase();
  const leftIndex = DEFAULT_CATEGORIES.indexOf(left);
  const rightIndex = DEFAULT_CATEGORIES.indexOf(right);
  const leftKnown = leftIndex !== -1;
  const rightKnown = rightIndex !== -1;

  if (leftKnown && rightKnown) return leftIndex - rightIndex;
  if (leftKnown) return -1;
  if (rightKnown) return 1;
  return left.localeCompare(right, 'id');
}

const inputStyle = {
  background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 6,
  padding: '6px 10px', color: 'var(--text)', fontSize: 12, outline: 'none', width: '100%',
};

export default function WarehouseSettingsPage() {
  const { can, role } = usePermissions();
  const visibleTabs = SUB_TABS.filter(tab => can(tab.permissionKey));
  const [activeTab, setActiveTab] = useState<CatalogTab>('brands');

  useEffect(() => {
    const requestedTab = new URLSearchParams(window.location.search).get('tab');
    if (role === 'owner' && (requestedTab === 'warehouses' || requestedTab === 'business-directory')) {
      window.location.replace('/dashboard/business-settings');
      return;
    }
    const tab = SUB_TABS.find(tab => tab.id === requestedTab);
    if (tab) setActiveTab(tab.id);
  }, [role]);

  // Auto-switch if current tab is no longer visible
  const effectiveTab = visibleTabs.find(t => t.id === activeTab)?.id ?? visibleTabs[0]?.id ?? 'brands';

  if (visibleTabs.length === 0) {
    return (
      <div className="fade-in">
        <h1 style={{ margin: '0 0 16px', fontSize: 18, fontWeight: 700 }}>Catalog &amp; Master Data</h1>
        <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 20, color: 'var(--dim)', fontSize: 13 }}>
          Akun ini belum punya akses ke Catalog &amp; Master Data.
        </div>
      </div>
    );
  }

  return (
    <div className="fade-in">
      <div style={{ marginBottom: 16 }}>
        <h1 style={{ margin: '0 0 4px', fontSize: 18, fontWeight: 700 }}>Catalog &amp; Master Data</h1>
        <div style={{ color: 'var(--dim)', fontSize: 12 }}>
          Satu sumber canonical untuk brand, product, SKU, vendor, external catalog, dan bundle.
        </div>
      </div>

      {role === 'owner' ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 16, padding: '10px 12px', background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(96,165,250,0.22)', borderRadius: 10 }}>
          <div style={{ color: 'var(--dim)', fontSize: 12, lineHeight: 1.6 }}>
            Kepemilikan business dan routing warehouse tetap dikelola terpusat di Business &amp; Fulfillment.
          </div>
          <Link href="/dashboard/business-settings" style={{ color: 'var(--tone-blue)', fontSize: 12, fontWeight: 700, textDecoration: 'none' }}>
            Kelola Business &amp; Fulfillment →
          </Link>
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: 2, marginBottom: 20, borderBottom: '1px solid var(--border)', overflowX: 'auto' }}>
        {visibleTabs.map(t => (
          <button key={t.id} onClick={() => setActiveTab(t.id)}
            style={{
              padding: '8px 16px', borderRadius: '8px 8px 0 0', border: 'none',
              cursor: 'pointer', fontSize: 13, fontWeight: 600,
              background: effectiveTab === t.id ? 'var(--border)' : 'transparent',
              color: effectiveTab === t.id ? 'var(--tone-blue)' : 'var(--dim)',
              borderBottom: effectiveTab === t.id ? '2px solid var(--accent)' : '2px solid transparent',
              whiteSpace: 'nowrap',
            }}>
            {t.label}
          </button>
        ))}
      </div>

      {effectiveTab === 'products' && <MasterProdukTab />}
      {effectiveTab === 'brands' && <BrandTab />}
      {effectiveTab === 'vendors' && <VendorTab />}
      {effectiveTab === 'catalog' && <ScalevCatalogSettingsTab />}
      {effectiveTab === 'catalog-mapping' && <ScalevProductMappingSettingsTab />}
      {effectiveTab === 'bundle-mapping' && <ScalevBundleMappingSettingsTab />}
      {effectiveTab === 'activity-log' && <WarehouseActivityLogTab />}
    </div>
  );
}

// ============================================================
// MASTER PRODUK TAB
// ============================================================

function MasterProdukTab() {
  const { activeWorkspace } = useWorkspace();
  const defaultEntity = String(activeWorkspace.settings.inventory_entity || 'RLB');
  const defaultWarehouse = String(activeWorkspace.settings.warehouse_code || 'BTN');
  const { data, loading, error, refresh } = useCatalogRead(loadProductCatalog, 'Gagal memuat katalog produk.');
  const { products, brands, vendors } = data ?? emptyProductCatalog;
  const { message, setMessage, saving, mutate } = useCatalogMutation(refresh);
  const [search, setSearch] = useState('');
  const [filterEntity, setFilterEntity] = useState('all');
  const [filterCategory, setFilterCategory] = useState('all');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editData, setEditData] = useState(emptyProductEdit);
  const [showAdd, setShowAdd] = useState(false);
  const [newProduct, setNewProduct] = useState(() => newProductDraft(defaultEntity, defaultWarehouse));

  const filtered = useMemo(() => {
    let result = products;
    if (filterEntity !== 'all') result = result.filter(p => `${p.warehouse}-${p.entity}` === filterEntity);
    if (filterCategory !== 'all') result = result.filter(p => p.category === filterCategory);
    if (search) {
      const q = search.toLowerCase();
      result = result.filter(p =>
        p.name.toLowerCase().includes(q)
        || (p.sku || '').toLowerCase().includes(q)
        || (p.warehouse_vendors?.name ?? '').toLowerCase().includes(q)
        || (p.vendor || '').toLowerCase().includes(q)
      );
    }
    return result;
  }, [products, filterEntity, filterCategory, search]);

  const warehouses = useMemo(() => {
    const set = new Set<string>();
    products.forEach(p => set.add(`${p.warehouse}-${p.entity}`));
    return Array.from(set).sort();
  }, [products]);

  const entityOptions = useMemo(() => {
    const values = new Set<string>([defaultEntity]);
    products.forEach((product) => {
      const entity = String(product?.entity || '').trim();
      if (entity) values.add(entity);
    });
    return Array.from(values).sort();
  }, [defaultEntity, products]);

  const categoryOptions = useMemo(() => {
    const set = new Set(DEFAULT_CATEGORIES);
    products.forEach((p) => {
      const category = String(p?.category || '').trim();
      if (category) set.add(category);
    });
    return Array.from(set).sort(compareCategoryOption);
  }, [products]);

  const startEdit = (p: WarehouseCatalogProduct) => {
    setEditingId(p.id);
    setEditData({
      sku: p.sku ?? '',
      price_list: String(p.price_list ?? 0),
      hpp: String(p.hpp ?? 0),
      vendor_id: p.vendor_id === null ? '' : String(p.vendor_id),
      brand_id: p.brand_id === null ? '' : String(p.brand_id),
      category: p.category,
      unit: p.unit,
    });
  };

  const saveEdit = () => {
    if (editingId === null) return;
    return mutate(async () => {
      await updateProduct(editingId, {
        sku: editData.sku.trim() || null,
        price_list: Number(editData.price_list) || 0,
        hpp: Number(editData.hpp) || 0,
        vendor_id: editData.vendor_id ? Number(editData.vendor_id) : null,
        brand_id: editData.brand_id ? Number(editData.brand_id) : null,
        category: editData.category,
        unit: editData.unit,
      });
      setEditingId(null);
    }, 'Produk diupdate', 'Gagal menyimpan perubahan produk.');
  };

  const handleAdd = () => {
    if (!newProduct.name.trim()) { setMessage({ type: 'error', text: 'Nama produk wajib' }); return; }
    return mutate(async () => {
      await createProduct({
        name: newProduct.name.trim(),
        sku: newProduct.sku.trim() || undefined,
        category: newProduct.category,
        unit: newProduct.unit,
        entity: newProduct.entity,
        warehouse: newProduct.warehouse,
        price_list: Number(newProduct.price_list) || 0,
        hpp: Number(newProduct.hpp) || 0,
        vendor_id: newProduct.vendor_id ? Number(newProduct.vendor_id) : null,
        brand_id: newProduct.brand_id ? Number(newProduct.brand_id) : undefined,
      });
      setShowAdd(false);
      setNewProduct(newProductDraft(defaultEntity, defaultWarehouse));
    }, 'Produk ditambahkan', 'Gagal menambahkan produk.');
  };

  const handleDeactivate = (id: number) => {
    if (!confirm('Nonaktifkan produk ini?')) return;
    return mutate(() => deactivateProduct(id), 'Produk dinonaktifkan', 'Gagal menonaktifkan produk.');
  };

  if (loading) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--dim)' }}>Memuat...</div>;
  if (error) return <CatalogReadError error={error} retry={refresh} message={message} />;

  return (
    <>
      {message && <CatalogNotice message={message} />}

      {/* Filters + Add */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <button onClick={() => setShowAdd(!showAdd)} disabled={saving}
          style={{ padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: 'var(--green-solid)', color: '#fff' }}>
          + Tambah Produk
        </button>
        <div style={{ flex: 1 }} />
        <input type="text" placeholder="Cari SKU/produk/vendor..." value={search} onChange={e => setSearch(e.target.value)}
          style={{ ...inputStyle, minWidth: 200, flex: 'none', width: 'auto' }} />
        <select aria-label="Filter gudang" value={filterEntity} onChange={e => setFilterEntity(e.target.value)} style={{ ...inputStyle, width: 'auto' }}>
          <option value="all">Semua Gudang</option>
          {warehouses.map(w => <option key={w} value={w}>{w}</option>)}
        </select>
        <select aria-label="Filter kategori produk" value={filterCategory} onChange={e => setFilterCategory(e.target.value)} style={{ ...inputStyle, width: 'auto' }}>
          <option value="all">Semua Kategori</option>
          {categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>

      {/* Add form */}
      {showAdd && (
        <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 16, marginBottom: 16 }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 12 }}>Tambah Produk Baru</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Nama *</label><input disabled={saving} value={newProduct.name} onChange={e => setNewProduct({...newProduct, name: e.target.value})} style={inputStyle} /></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>SKU</label><input disabled={saving} value={newProduct.sku} onChange={e => setNewProduct({...newProduct, sku: e.target.value})} style={inputStyle} /></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Kategori</label><select disabled={saving} value={newProduct.category} onChange={e => setNewProduct({...newProduct, category: e.target.value})} style={inputStyle}>{categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}</select></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Unit</label><input disabled={saving} value={newProduct.unit} onChange={e => setNewProduct({...newProduct, unit: e.target.value})} style={inputStyle} /></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Entity</label><select disabled={saving} value={newProduct.entity} onChange={e => setNewProduct({...newProduct, entity: e.target.value})} style={inputStyle}>{entityOptions.map(e => <option key={e} value={e}>{e}</option>)}</select></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Gudang</label><input disabled={saving} value={newProduct.warehouse} onChange={e => setNewProduct({...newProduct, warehouse: e.target.value})} style={inputStyle} /></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Brand</label><select disabled={saving} value={newProduct.brand_id} onChange={e => setNewProduct({...newProduct, brand_id: e.target.value})} style={inputStyle}><option value="">-</option>{brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>HPP</label><input disabled={saving} type="number" value={newProduct.hpp} onChange={e => setNewProduct({...newProduct, hpp: e.target.value})} style={inputStyle} /></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Harga Jual</label><input disabled={saving} type="number" value={newProduct.price_list} onChange={e => setNewProduct({...newProduct, price_list: e.target.value})} style={inputStyle} /></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Vendor</label><select disabled={saving} value={newProduct.vendor_id} onChange={e => setNewProduct({...newProduct, vendor_id: e.target.value})} style={inputStyle}><option value="">-</option>{vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></div>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button onClick={handleAdd} disabled={saving} style={{ padding: '6px 16px', borderRadius: 6, border: 'none', cursor: 'pointer', background: 'var(--green-solid)', color: '#fff', fontSize: 12, fontWeight: 600 }}>{saving ? 'Menyimpan...' : 'Simpan'}</button>
            <button onClick={() => setShowAdd(false)} disabled={saving} style={{ padding: '6px 16px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--dim)', fontSize: 12, cursor: 'pointer' }}>Batal</button>
          </div>
        </div>
      )}

      {/* Product table */}
      <div style={{ fontSize: 11, color: 'var(--dim)', marginBottom: 8 }}>{filtered.length} produk</div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['Nama', 'SKU', 'Brand', 'Kategori', 'Gudang', 'HPP', 'Harga Jual', 'Vendor', 'Unit', 'Status', 'Aksi'].map(h => (
                <th key={h} style={{ padding: '6px 8px', textAlign: ['HPP', 'Harga Jual'].includes(h) ? 'right' : 'left', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtered.map(p => {
              const isEditing = editingId === p.id;
              const hpp = p.hpp ?? 0;
              const price = p.price_list ?? 0;
              return (
                <tr key={p.id} style={{ borderBottom: '1px solid var(--bg-deep)', opacity: p.is_active ? 1 : 0.5 }}>
                  <td style={{ padding: '5px 8px', color: 'var(--text)', fontWeight: 500, whiteSpace: 'nowrap', maxWidth: 250, overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</td>
                  <td style={{ padding: '5px 8px', fontSize: 10, color: 'var(--text-secondary)', fontFamily: 'monospace' }}>
                    {isEditing ? (
                      <input disabled={saving} value={editData.sku || ''} onChange={e => setEditData({...editData, sku: e.target.value})} style={{ ...inputStyle, width: 120 }} />
                    ) : (
                      p.sku || '-'
                    )}
                  </td>
                  <td style={{ padding: '5px 8px' }}>
                    {isEditing ? (
                      <select disabled={saving} value={editData.brand_id || ''} onChange={e => setEditData({...editData, brand_id: e.target.value})} style={{ ...inputStyle, width: 100 }}>
                        <option value="">-</option>
                        {p.brand_id !== null && !brands.some(brand => brand.id === p.brand_id) && (
                          <option value={p.brand_id}>{p.brands?.name ?? `Brand #${p.brand_id}`}</option>
                        )}
                        {brands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                      </select>
                    ) : (
                      <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{p.brands?.name || '-'}</span>
                    )}
                  </td>
                  <td style={{ padding: '5px 8px' }}>
                    {isEditing ? (
                      <select disabled={saving} value={editData.category} onChange={e => setEditData({...editData, category: e.target.value})} style={{ ...inputStyle, width: 140 }}>
                        {categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    ) : (
                      <span style={{ padding: '1px 5px', borderRadius: 3, fontSize: 9, fontWeight: 600, background: 'var(--bg-deep)', color: 'var(--text-secondary)' }}>{p.category}</span>
                    )}
                  </td>
                  <td style={{ padding: '5px 8px', fontSize: 10, color: 'var(--text-secondary)' }}>{p.warehouse}-{p.entity}</td>
                  <td style={{ padding: '5px 8px', textAlign: 'right', fontFamily: 'monospace' }}>
                    {isEditing ? (
                      <input disabled={saving} type="number" value={editData.hpp} onChange={e => setEditData({...editData, hpp: e.target.value})} style={{ ...inputStyle, width: 80, textAlign: 'right' }} />
                    ) : (
                      <span style={{ color: hpp > 0 ? 'var(--text)' : 'var(--text-muted)' }}>{hpp > 0 ? fmtRupiah(hpp) : '-'}</span>
                    )}
                  </td>
                  <td style={{ padding: '5px 8px', textAlign: 'right', fontFamily: 'monospace' }}>
                    {isEditing ? (
                      <input disabled={saving} type="number" value={editData.price_list} onChange={e => setEditData({...editData, price_list: e.target.value})} style={{ ...inputStyle, width: 80, textAlign: 'right' }} />
                    ) : (
                      <span style={{ color: price > 0 ? 'var(--text)' : 'var(--text-muted)' }}>{price > 0 ? fmtRupiah(price) : '-'}</span>
                    )}
                  </td>
                  <td style={{ padding: '5px 8px' }}>
                    {isEditing ? (
                      <select disabled={saving} value={editData.vendor_id || ''} onChange={e => setEditData({...editData, vendor_id: e.target.value})} style={{ ...inputStyle, width: 120 }}>
                        <option value="">-</option>
                        {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                      </select>
                    ) : (
                      <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{vendors.find(v => v.id === p.vendor_id)?.name || '-'}</span>
                    )}
                  </td>
                  <td style={{ padding: '5px 8px', fontSize: 10, color: 'var(--text-secondary)' }}>
                    {isEditing ? (
                      <input disabled={saving} value={editData.unit} onChange={e => setEditData({...editData, unit: e.target.value})} style={{ ...inputStyle, width: 50 }} />
                    ) : p.unit}
                  </td>
                  <td style={{ padding: '5px 8px' }}>
                    <span style={{ padding: '1px 5px', borderRadius: 3, fontSize: 9, fontWeight: 600, background: p.is_active ? 'var(--badge-green-bg)' : 'var(--badge-red-bg)', color: p.is_active ? 'var(--tone-emerald)' : 'var(--tone-red)' }}>
                      {p.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td style={{ padding: '5px 8px' }}>
                    {isEditing ? (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button onClick={saveEdit} disabled={saving} style={{ padding: '2px 8px', borderRadius: 4, border: 'none', background: 'var(--green-solid)', color: '#fff', fontSize: 10, cursor: 'pointer' }}>Save</button>
                        <button onClick={() => setEditingId(null)} disabled={saving} style={{ padding: '2px 8px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--dim)', fontSize: 10, cursor: 'pointer' }}>X</button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button onClick={() => startEdit(p)} disabled={saving} style={{ padding: '2px 8px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--accent)', fontSize: 10, cursor: 'pointer' }}>Edit</button>
                        {p.is_active && (
                          <button onClick={() => handleDeactivate(p.id)} disabled={saving} style={{ padding: '2px 8px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--red)', fontSize: 10, cursor: 'pointer' }}>Off</button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ============================================================
// BRAND TAB
// ============================================================

function BrandTab() {
  return <BrandManager />;
}

// ============================================================
// VENDOR TAB
// ============================================================

function VendorTab() {
  const { data, loading, error, refresh } = useCatalogRead(getVendors, 'Gagal memuat vendor.');
  const vendors = data ?? [];
  const { message, setMessage, saving, mutate } = useCatalogMutation(refresh);
  const [showAdd, setShowAdd] = useState(false);
  const [newVendor, setNewVendor] = useState(emptyVendor);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editData, setEditData] = useState(emptyVendor);

  const handleAdd = () => {
    if (!newVendor.name.trim()) { setMessage({ type: 'error', text: 'Nama vendor wajib' }); return; }
    return mutate(async () => {
      await createVendor({ name: newVendor.name.trim(), address: newVendor.address || undefined, phone: newVendor.phone || undefined, pic_name: newVendor.pic_name || undefined, notes: newVendor.notes || undefined, is_pkp: newVendor.is_pkp });
      setShowAdd(false);
      setNewVendor(emptyVendor);
    }, 'Vendor ditambahkan', 'Gagal menambahkan vendor.');
  };

  const startEdit = (v: WarehouseVendor) => {
    setEditingId(v.id);
    setEditData({
      name: v.name,
      address: v.address ?? '',
      phone: v.phone ?? '',
      pic_name: v.pic_name ?? '',
      notes: v.notes ?? '',
      is_pkp: v.is_pkp,
    });
  };

  const saveEdit = () => {
    if (editingId === null) return;
    if (!editData.name.trim()) { setMessage({ type: 'error', text: 'Nama vendor wajib' }); return; }
    return mutate(async () => {
      await updateVendor(editingId, { name: editData.name, address: editData.address || null, phone: editData.phone || null, pic_name: editData.pic_name || null, notes: editData.notes || null, is_pkp: editData.is_pkp });
      setEditingId(null);
    }, 'Vendor diupdate', 'Gagal menyimpan perubahan vendor.');
  };

  const handleDelete = (id: number, name: string) => {
    if (!confirm('Hapus vendor "' + name + '"? Produk yang menggunakan vendor ini akan menjadi tanpa vendor.')) return;
    return mutate(() => deleteVendor(id), 'Vendor dihapus', 'Gagal menghapus vendor.');
  };

  if (loading) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--dim)' }}>Memuat...</div>;
  if (error) return <CatalogReadError error={error} retry={refresh} message={message} />;

  return (
    <>
      {message && <CatalogNotice message={message} />}

      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        <button onClick={() => setShowAdd(!showAdd)} disabled={saving}
          style={{ padding: '6px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: 'var(--green-solid)', color: '#fff' }}>
          + Tambah Vendor
        </button>
        <div style={{ flex: 1 }} />
        <span style={{ fontSize: 12, color: 'var(--dim)', alignSelf: 'center' }}>{vendors.length} vendor</span>
      </div>

      {showAdd && (
        <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: 16, marginBottom: 16 }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 12 }}>Tambah Vendor Baru</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Nama *</label><input disabled={saving} value={newVendor.name} onChange={e => setNewVendor({...newVendor, name: e.target.value})} style={inputStyle} /></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>PIC</label><input disabled={saving} value={newVendor.pic_name} onChange={e => setNewVendor({...newVendor, pic_name: e.target.value})} style={inputStyle} /></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>No. HP</label><input disabled={saving} value={newVendor.phone} onChange={e => setNewVendor({...newVendor, phone: e.target.value})} style={inputStyle} /></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Alamat</label><input disabled={saving} value={newVendor.address} onChange={e => setNewVendor({...newVendor, address: e.target.value})} style={inputStyle} /></div>
            <div><label style={{ fontSize: 10, color: 'var(--dim)' }}>Catatan</label><input disabled={saving} value={newVendor.notes} onChange={e => setNewVendor({...newVendor, notes: e.target.value})} style={inputStyle} /></div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12 }}>
            <label style={{ fontSize: 12, color: 'var(--dim)', display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
              <input disabled={saving} type="checkbox" checked={newVendor.is_pkp} onChange={e => setNewVendor({...newVendor, is_pkp: e.target.checked})} />
              PKP (Pengusaha Kena Pajak)
            </label>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button onClick={handleAdd} disabled={saving} style={{ padding: '6px 16px', borderRadius: 6, border: 'none', cursor: 'pointer', background: 'var(--green-solid)', color: '#fff', fontSize: 12, fontWeight: 600 }}>{saving ? 'Menyimpan...' : 'Simpan'}</button>
            <button onClick={() => setShowAdd(false)} disabled={saving} style={{ padding: '6px 16px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--dim)', fontSize: 12, cursor: 'pointer' }}>Batal</button>
          </div>
        </div>
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border)' }}>
              {['Nama', 'PKP', 'PIC', 'No. HP', 'Alamat', 'Catatan', 'Aksi'].map(h => (
                <th key={h} style={{ padding: '8px 10px', textAlign: 'left', color: 'var(--dim)', fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {vendors.map(v => {
              const isEditing = editingId === v.id;
              return (
                <tr key={v.id} style={{ borderBottom: '1px solid var(--bg-deep)' }}>
                  <td style={{ padding: '6px 10px', fontWeight: 500, color: 'var(--text)' }}>
                    {isEditing ? <input disabled={saving} value={editData.name} onChange={e => setEditData({...editData, name: e.target.value})} style={{ ...inputStyle, width: 150 }} /> : v.name}
                  </td>
                  <td style={{ padding: '6px 10px' }}>
                    {isEditing ? (
                      <input disabled={saving} type="checkbox" checked={!!editData.is_pkp} onChange={e => setEditData({...editData, is_pkp: e.target.checked})} />
                    ) : (
                      <span style={{ padding: '2px 6px', borderRadius: 4, fontSize: 10, fontWeight: 600, background: v.is_pkp ? 'rgba(59,130,246,0.15)' : 'rgba(148,163,184,0.15)', color: v.is_pkp ? 'var(--tone-blue)' : 'var(--dim)' }}>
                        {v.is_pkp ? 'PKP' : 'Non-PKP'}
                      </span>
                    )}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)' }}>
                    {isEditing ? <input disabled={saving} value={editData.pic_name} onChange={e => setEditData({...editData, pic_name: e.target.value})} style={{ ...inputStyle, width: 120 }} /> : v.pic_name || '-'}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontFamily: 'monospace', fontSize: 11 }}>
                    {isEditing ? <input disabled={saving} value={editData.phone} onChange={e => setEditData({...editData, phone: e.target.value})} style={{ ...inputStyle, width: 130 }} /> : v.phone || '-'}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-secondary)', fontSize: 11, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {isEditing ? <input disabled={saving} value={editData.address} onChange={e => setEditData({...editData, address: e.target.value})} style={{ ...inputStyle, width: 200 }} /> : v.address || '-'}
                  </td>
                  <td style={{ padding: '6px 10px', color: 'var(--text-muted)', fontSize: 11 }}>
                    {isEditing ? <input disabled={saving} value={editData.notes} onChange={e => setEditData({...editData, notes: e.target.value})} style={{ ...inputStyle, width: 150 }} /> : v.notes || '-'}
                  </td>
                  <td style={{ padding: '6px 10px' }}>
                    {isEditing ? (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button onClick={saveEdit} disabled={saving} style={{ padding: '2px 8px', borderRadius: 4, border: 'none', background: 'var(--green-solid)', color: '#fff', fontSize: 10, cursor: 'pointer' }}>Save</button>
                        <button onClick={() => setEditingId(null)} disabled={saving} style={{ padding: '2px 8px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--dim)', fontSize: 10, cursor: 'pointer' }}>X</button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button onClick={() => startEdit(v)} disabled={saving} style={{ padding: '2px 8px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--accent)', fontSize: 10, cursor: 'pointer' }}>Edit</button>
                        <button onClick={() => handleDelete(v.id, v.name)} disabled={saving} style={{ padding: '2px 8px', borderRadius: 4, border: '1px solid var(--border)', background: 'transparent', color: 'var(--red)', fontSize: 10, cursor: 'pointer' }}>Hapus</button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
            {vendors.length === 0 && (
              <tr><td colSpan={7} style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>Belum ada vendor. Klik "+ Tambah Vendor" untuk menambahkan.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
