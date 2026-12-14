# Masterplan refaktor modul besar Roove BI

**Terakhir diaudit 15 Desember 2026 WIB** · [main 8326ece](https://github.com/tenthdragon/roove-bi/commit/8326ece241ea09b97c3d1266b8f1ead806d2cfaf) · [CI lulus](https://github.com/tenthdragon/roove-bi/actions/runs/49415132174)

## Mulai di sini

**Status** — Tahap 1A sudah diimplementasikan di [PR #117](https://github.com/tenthdragon/roove-bi/pull/117). Tab [Audit Produk](components/warehouse/ProductAuditTab.tsx) dan [perhitungan saldo periode](components/warehouse/product-audit.ts) sudah dipisahkan. Lihat PR untuk status review dan merge terbaru. Rilis produksi dicatat terpisah.

**Langkah berikut yang diusulkan** — Periksa CI dan hasil review tahap 1A sebelum melanjutkan ke tes perilaku serta pemisahan tampilan Stock Opname (1B). Tampilan Stock Opname masih berada di [halaman Warehouse](app/dashboard/warehouse/page.tsx). Aksi servernya sudah dipisahkan di PR #107.

**Tujuan** — Satu perubahan bisnis bisa ditelusuri, diuji dan ditinjau tanpa membaca ribuan baris alur lain. Pertahankan izin, isolasi workspace, perilaku antarmuka, hasil perhitungan, dan kontrak pemanggil.

**Untuk melanjutkan di sesi baru**

> Baca MODULE_REFACTOR_MASTERPLAN.md dan AGENTS.md. Cocokkan status terakhir dengan main terbaru, PR terbuka, serta perubahan lokal. Ringkas apa yang sudah selesai, tahap berikutnya, dan risikonya. Ikuti ruang lingkup permintaan saya saat ini sebelum melakukan perubahan.

“Isu 3” merujuk pada temuan ketiga audit tech debt. [PR GitHub #3](https://github.com/tenthdragon/roove-bi/pull/3) membahas topik lain. [Checklist logika aplikasi](APP_LOGIC_REVIEW_MASTER_CHECKLIST.md) tetap menjadi rujukan terpisah untuk audit fungsi bisnis.

## Progres yang sudah masuk main

| PR | Perubahan yang sudah ada | Yang masih perlu diperhatikan |
|---|---|---|
| [#104](https://github.com/tenthdragon/roove-bi/pull/104) | Tes perilaku Warehouse dan pemisahan tab Ledger serta Batch | Pertahankan filter, urutan, dan batas hari Jakarta |
| [#105](https://github.com/tenthdragon/roove-bi/pull/105) | Pembacaan stok, produk, vendor, mapping bisnis dan ScaleV | Periksa izin dan cakupan workspace tiap pemanggil |
| [#107](https://github.com/tenthdragon/roove-bi/pull/107) | Aksi server Stock Opname | Tampilan masih berada di halaman utama |
| [#108](https://github.com/tenthdragon/roove-bi/pull/108) | Aksi mutasi stok | Modal dan alur konversi masih berada di halaman utama |
| [#112](https://github.com/tenthdragon/roove-bi/pull/112), [#114](https://github.com/tenthdragon/roove-bi/pull/114) | Saldo berjalan FIFO dan deteksi selisih Batch–Ledger | Pertahankan tes database dan pemeriksaan stok |

PR #115 adalah pemeliharaan arsip server. Jangan menghitungnya sebagai progres pemisahan modul aplikasi.

## Ukuran awal dan hasil audit

Perbandingan [sebelum PR #104](https://github.com/tenthdragon/roove-bi/commit/83b02054e5d2c1f901ac9ab0d210e155cd4628a6) dengan main saat audit. Hitung baris fisik termasuk komentar dan baris kosong pada berkas .ts dan .tsx terlacak di app, components, dan lib.

| Ukuran | Sebelum | 15 Desember 2026 |
|---|---:|---:|
| [warehouse-ledger-actions.ts](lib/warehouse-ledger-actions.ts) | 7.923 | 5.364 |
| [warehouse/page.tsx](app/dashboard/warehouse/page.tsx) | 5.611 | 5.200 |
| Total dua berkas utama | 13.534 | 10.564 |
| Berkas aplikasi yang dihitung | 378 | 399 |
| Berkas dengan minimal 1.000 baris | 24 | 24 |
| Berkas dengan minimal 2.000 baris | 7 | 7 |

Dua berkas utama menyusut 21,9%. Sebagian logika berpindah ke modul baru. Angka ini tidak mengukur persentase penyelesaian proyek. Sasaran awal untuk kedua berkas utama adalah kurang dari 800 baris per berkas, dengan sebagian besar modul hasil pemisahan sekitar 200–600 baris. Utamakan batas tanggung jawab yang jelas. Hindari memecah fungsi semata-mata demi angka.

## Urutan yang diusulkan

Status implementasi tercatat di tabel berikut. Satu tahap bisa mencakup beberapa PR kecil. Tinjau ulang urutan jika ditemukan risiko integritas stok.

| Tahap | Status | Lingkup | Bukti yang perlu diperiksa |
|---|---|---|---|
| 1A | Implementasi [#117](https://github.com/tenthdragon/roove-bi/pull/117) | Pisahkan ProductAuditTab | Saldo awal, filter, batas waktu Jakarta, urutan mutasi dan pergantian produk |
| 1B | Belum mulai | Pisahkan StockOpnameTab | Nilai kosong, nol, lewati, simpan, tinjau, kembalikan, setujui dan batalkan |
| 2 | Belum mulai | Saldo Stock, WIP, modal mutasi dan konversi | Izin, pilihan batch, jumlah, pembatalan dan pemuatan ulang |
| 3 | Belum mulai | Reklasifikasi, pisahkan UI dan aksi server dalam PR berbeda | Hak akses web dan Telegram, persetujuan bersamaan, kegagalan sebagian |
| 4 | Belum mulai | Verifikasi RTS, mulai dengan perhitungan alokasi | Produk asal, penguraian, total kuantitas dan pengiriman ulang permintaan |
| 5 | Belum mulai | Daily Summary, log potongan dan pembacaan pesanan | Tanggal go-live, paginasi, filter dan izin perbaikan |
| 6 | Belum mulai | Resolusi katalog dan mapping ScaleV | Prioritas identifier, bundle, pemilik produk dan workspace |
| 7 | Belum mulai | Rekonsiliasi, reversal dan backfill | FIFO, webhook berulang, pembatalan, retur dan saldo tanpa mutasi ganda |
| 8 | Belum mulai | Tuntaskan pemeriksaan tipe Warehouse dan evaluasi API lama | Hapus @ts-nocheck di halaman setelah tipe aman. Telusuri semua pemanggil sebelum menghapus fungsi pembungkus |
| 9 | Belum mulai | Marketplace Intake dan Upload | Pisahkan pratinjau, parser, pencocokan SKU dan penyimpanan. Uji contoh tiap kanal |
| 10 | Belum mulai | Webhook ScaleV | Pisahkan penanganan per kejadian. Pastikan autentikasi, isolasi bisnis dan pemrosesan ulang tetap benar |

### Batas tahap pertama

- **1A** — [ProductAuditTab saat audit](https://github.com/tenthdragon/roove-bi/blob/8326ece/app/dashboard/warehouse/page.tsx#L4065-L4660) berisi sekitar 596 baris. Gunakan [tes tab Warehouse](tests/warehouse-tabs.test.tsx) sebagai pola. Uji saldo sebelum periode, tanggal terbalik, rentang sebelum go-live, permintaan lama saat produk berganti, serta filter yang tidak mengubah saldo periode. Pertahankan pembacaan data yang ada.
- **1B** — [StockOpnameTab saat audit](https://github.com/tenthdragon/roove-bi/blob/8326ece/app/dashboard/warehouse/page.tsx#L4661-L5119) berisi sekitar 459 baris. Pastikan kegagalan simpan menghentikan pengajuan, pembatalan konfirmasi tidak menulis data, dan tampilan disegarkan setelah aksi berhasil. Gunakan [tes aksi server](tests/warehouse-stock-opname-actions.test.ts) sebagai rujukan.
- **Di luar tahap 1** — Perubahan SQL, izin, transaksi stok, algoritme FIFO, desain ulang UI dan perubahan integrasi. Beri tipe eksplisit pada komponen baru tanpa menyalin @ts-nocheck.

### Risiko yang harus dibuktikan sebelum memindahkan alur tulis

1. [Persetujuan reklasifikasi](https://github.com/tenthdragon/roove-bi/blob/8326ece/lib/warehouse-ledger-actions.ts#L3491-L3528) menerapkan mutasi sebelum memperbarui status permintaan. Uji dua persetujuan untuk permintaan yang sama dan kegagalan setelah mutasi.
2. [Penyelesaian RTS](https://github.com/tenthdragon/roove-bi/blob/8326ece/lib/warehouse-ledger-actions.ts#L3759-L4036) mencatat penerimaan, memperbarui item, lalu menyelesaikan status. Uji kegagalan antaroperasi dan permintaan ulang.

Kedua catatan ini merupakan hipotesis dari pembacaan kode. Belum ada bukti insiden produksi dari audit ini. Jika terkonfirmasi, catat reproduksi di lingkungan terisolasi dan pisahkan perbaikannya dari PR refaktor.

## Antrean lintas modul

| Area | Baris saat audit | Fokus peninjauan |
|---|---:|---|
| [Marketplace Intake Manager](components/MarketplaceIntakeManager.tsx) | 3.644 | Editor, draf, pratinjau dan tindakan batch |
| [Marketplace Intake](lib/marketplace-intake.ts) | 3.438 | Parser per kanal, klasifikasi dan penyimpanan |
| [ScaleV Webhook](app/api/scalev-webhook/route.ts) | 2.788 | Perubahan pesanan, pembayaran dan sinkronisasi stok |
| [Marketplace Upload](lib/marketplace-upload.ts) | 2.201 | Impor, pencocokan dan pengiriman ke ScaleV |
| [ScaleV Catalog Actions](lib/scalev-catalog-actions.ts) | 2.038 | Sinkronisasi dan perpindahan katalog. Evaluasi saat tahap 6 |
| [Admin](app/dashboard/admin/page.tsx), [Marketing](app/dashboard/marketing/page.tsx), [PPIC](app/dashboard/ppic/page.tsx) | 1.697 / 1.680 / 1.615 | Tinjau ulang setelah prioritas Warehouse |
| [Meta Manager](components/MetaManager.tsx), [WABA](app/dashboard/waba-management/page.tsx) | 1.544 / 1.534 | Tinjau ulang sesuai frekuensi perubahan dan risiko |

## Cara menjaga konteks

Saat membuka atau menutup PR, perbarui status tahap dan tambahkan catatan singkat di bawah. Catat secara terpisah pekerjaan yang sudah masuk main dan yang benar-benar aktif di produksi. Jika terjadi pekerjaan mendesak di luar urutan, catat titik untuk kembali ke rencana.

- **Sebelum mulai** — Periksa main dan PR yang relevan. Catat perilaku lama, pemanggil, izin serta batas pekerjaan.
- **Sebelum merge** — Periksa perubahan dengan tes yang relevan, typecheck aplikasi, lint, build dan CI. Catat hasil review serta risiko yang masih terbuka. Ikuti [AGENTS.md](AGENTS.md) dan [runbook rilis](docs/runbooks/development-staging-production.md).
- **Setelah merge** — Perbarui ukuran berkas terdampak, tautan PR, commit main, status rilis dan langkah berikutnya. Rilis produksi memerlukan otorisasi yang mencakup perubahan tersebut.

| Tanggal WIB | Tahap | Bukti dan hasil | Status rilis | Lanjut |
|---|---|---|---|---|
| 15 Des 2026 | Audit ulang | main 8326ece, CI lulus, dua risiko perlu pengujian | Dokumentasi saja | 1A, tes perilaku Audit Produk |
| 15 Des 2026 | 1A | [#117](https://github.com/tenthdragon/roove-bi/pull/117) · Halaman Warehouse 5.200 → 4.576 baris. 15 tes tab lulus sebelum dan sesudah, termasuk 5 tes baru. 170 tes Warehouse, typecheck, lint dan build lokal lulus. Tiga peringatan React terkait pembaruan state di effect tetap ada di tab hasil pemisahan. | Belum dirilis saat PR dibuka | Tinjau urutan mutasi, filter dan respons saat berganti produk. Berikutnya 1B. |
