# Masterplan teknis Roove BI

**Pembaruan 15 Desember 2026 WIB** · [main 2637540](https://github.com/tenthdragon/roove-bi/commit/26375407f6ac736b85fea357d95cf5e881c114da) · [CI main](https://github.com/tenthdragon/roove-bi/actions/runs/49418799920)

**Posisi saat penyusunan** — [PR #117](https://github.com/tenthdragon/roove-bi/pull/117) masih draft, [CI PR lulus](https://github.com/tenthdragon/roove-bi/actions/runs/49420545790), dan perubahan belum masuk main maupun produksi. Ukuran halaman pada main adalah 5.200 baris. Angka 4.576 baris berlaku di cabang 1A.

[Prioritas](#lima-pilar-dan-prioritas) · [Fase A–E](#tahapan-lintas-pilar) · [Tiga pekerjaan terdekat](#antrean-terdekat) · [Refaktor 1A–10](#urutan-yang-diusulkan) · [Catatan progres](#cara-menjaga-konteks)

**Progres terbaru fase B · 15 Des 2026** — [#117](https://github.com/tenthdragon/roove-bi/pull/117) dirilis di `8add6d7`. Main `d21394b` juga memuat dokumentasi [#118](https://github.com/tenthdragon/roove-bi/pull/118). Hasil uji awal [#119](https://github.com/tenthdragon/roove-bi/pull/119) menjadi pembanding. Gunakan tes regresi pada draft [#121](https://github.com/tenthdragon/roove-bi/pull/121) untuk reklasifikasi dan [#122](https://github.com/tenthdragon/roove-bi/pull/122) untuk RTS. Kedua perbaikan perlu ditinjau sebelum rilis. UI Stock Opname [#120](https://github.com/tenthdragon/roove-bi/pull/120) tetap terpisah.

## Mulai di sini

**Status** — Tahap 1A sudah diimplementasikan di [PR #117](https://github.com/tenthdragon/roove-bi/pull/117). Tab [Audit Produk](components/warehouse/ProductAuditTab.tsx) dan [perhitungan saldo periode](components/warehouse/product-audit.ts) sudah dipisahkan. Lihat PR untuk status review dan merge terbaru. Rilis produksi dicatat terpisah.

**Langkah berikut yang diusulkan** — Periksa CI dan hasil review tahap 1A sebelum melanjutkan ke tes perilaku serta pemisahan tampilan Stock Opname (1B). Tampilan Stock Opname masih berada di [halaman Warehouse](app/dashboard/warehouse/page.tsx). Aksi servernya sudah dipisahkan di PR #107.

**Tujuan** — Lindungi stok dan nilai transaksi, percepat deteksi gangguan, dan mudahkan perubahan tanpa mengubah izin, isolasi workspace, hasil perhitungan atau perilaku pengguna.

**Untuk melanjutkan di sesi baru**

> Baca MODULE_REFACTOR_MASTERPLAN.md dan AGENTS.md. Cocokkan status terakhir dengan main terbaru, PR terbuka, serta perubahan lokal. Ringkas fase, pilar, tahap berikutnya, dan risikonya. Ikuti ruang lingkup permintaan saya saat ini sebelum melakukan perubahan.

“Isu 3” merujuk pada temuan ketiga audit tech debt. [PR GitHub #3](https://github.com/tenthdragon/roove-bi/pull/3) membahas topik lain. [Checklist logika aplikasi](APP_LOGIC_REVIEW_MASTER_CHECKLIST.md) tetap menjadi rujukan terpisah untuk audit fungsi bisnis.

## Lima pilar dan prioritas

**Keputusan arsitektur yang diusulkan** — Pertahankan TypeScript, Next.js dan PostgreSQL. Pisahkan tampilan, aturan bisnis, akses data dan pekerjaan latar di dalam aplikasi yang sama. Evaluasi layanan atau bahasa tambahan hanya jika pengukuran menunjukkan kendala yang belum teratasi.

| Urutan saat kapasitas terbatas | Pilar | Hasil yang dituju | Ukuran kemajuan |
|---|---|---|---|
| 1 | Integritas data | Satu transaksi sah berdampak tepat satu kali, sekalipun permintaan diulang atau gagal di tengah jalan. | Jumlah mutasi ganda, perubahan parsial dan akses lintas workspace pada skenario uji. Target nol. |
| 2 | Observabilitas dan keandalan | Tim bisa membedakan data sehat, data kedaluwarsa dan pemeriksaan gagal, lalu memulihkan layanan. | Usia laporan per workspace, kegagalan pekerjaan, waktu deteksi dan pemulihan, hasil uji pemulihan arsip. |
| 3 | Modularisasi | Tiap perubahan bisnis memiliki batas dan pengujian yang jelas. | Perilaku sebelum dan sesudah identik, jumlah berkas besar turun, pemanggil lama tercatat. |
| 4 | Keamanan tipe | Data dari UI, API dan database memiliki bentuk jelas dan divalidasi sebelum dipakai. | Jumlah berkas dengan `@ts-nocheck`, penggunaan `any` di modul yang disentuh, serta kasus input tidak valid yang tertangani. |
| 5 | Performa dan skalabilitas | Penyimpanan dan laporan tetap andal saat volume naik. | Durasi p95, proporsi timeout, umur pekerjaan tertua dan kesamaan hasil untuk beban yang setara. |

**Aturan keputusan** — Prioritas di atas berlaku untuk pekerjaan terencana. Jika ada bukti stok atau nilai uang salah, akses lintas workspace, atau kegagalan berulang yang menghambat operasi, dahulukan penanganan alur itu. Catat bukti, batasi dampak dan verifikasi pemulihan sebelum melanjutkan perubahan terkait. Selisih Batch–Ledger perlu dikonfirmasi karena pemindaian bisa bertepatan dengan transaksi.

Modularisasi dan keamanan tipe berjalan bersama pada setiap PR. Pengukuran performa dimulai sejak awal. Urutan optimasi ditentukan setelah terlihat bagian yang lambat. PR yang sudah berjalan dapat ditinjau sambil menyiapkan pengujian risiko.

## Tahapan lintas pilar

Huruf A–E menunjukkan urutan pekerjaan lintas pilar. Nomor 1A–10 di bagian Warehouse dan integrasi tetap merujuk pada daftar refaktor lama. Semua pekerjaan teknis di bawah merupakan usulan. Dokumen ini tidak memberi izin untuk mengubah data, menggabungkan PR atau merilis ke produksi.

| Fase | Pekerjaan dan urutan | Kapan bisa berlanjut |
|---|---|---|
| **A · Tetapkan titik awal** | Tinjau PR #117. Periksa status monitor stok dan pengarsipan yang sudah ada. Tentukan sampel pembanding untuk simpan pesanan, ITO dan ongkir. | Ada keputusan review, daftar risiko terbuka, serta catatan sumber dan cara mengukur tiap indikator. Tandai data yang belum tersedia. |
| **B · Uji integritas Warehouse** | Uji reklasifikasi dahulu, lalu retur (RTS). Simulasikan dua persetujuan bersamaan, pengulangan dan kegagalan antarpenulisan. Uji jalur web dan Telegram sesuai kewenangannya. | Setiap risiko memiliki bukti uji. Bila ada cacat, selesaikan perbaikan terpisah dan tes regresinya sebelum memindahkan alur tulis tersebut. |
| **C · Selesaikan Warehouse** | Setelah review 1A, lanjutkan UI Stock Opname (1B) dan saldo/WIP (2). Keduanya bisa berjalan selama B bila kontrak tulis tetap sama. Kerjakan 3–4 setelah B, lalu 5–8. | Perilaku, izin, saldo dan urutan mutasi tetap benar. Halaman Warehouse lolos pemeriksaan tipe tanpa pengecualian. Setiap pemanggil lama sudah dimigrasikan atau alasan kompatibilitas dicatat. |
| **D · Perluas ke integrasi** | Terapkan pola yang teruji ke Marketplace (9), lalu webhook ScaleV (10). Uji efeknya pada stok dan angka keuangan. Optimalkan penyimpanan atau laporan yang terbukti bermasalah dalam PR tersendiri. | Impor dan webhook berulang menghasilkan satu dampak bisnis. Jumlah pesanan, ongkir, stok dan nilai uang cocok per workspace. Ada perbandingan kinerja sebelum dan sesudah. |
| **E · Evaluasi dan ulangi** | Setelah tiap rilis yang diizinkan, periksa indikator terkait dan catat selisih terhadap kondisi awal. Setelah D, nilai kembali Admin, Marketing, PPIC, Meta dan WABA. | Ada bukti kesehatan atau catatan pemulihan, sisa risiko, serta satu prioritas berikutnya berdasarkan dampak dan frekuensi perubahan. |

### Antrean terdekat

1. **Review 1A** — Periksa [PR #117](https://github.com/tenthdragon/roove-bi/pull/117), khususnya pembacaan saldo awal, tanggal Jakarta, filter lokal dan respons yang datang terlambat. Tinjau tiga peringatan React yang ikut berpindah.
2. **Buktikan risiko sebelum memperbesar perubahan** — Siapkan dua paket tes terpisah untuk reklasifikasi dan RTS. Mulai dengan data sintetis dan dua workspace. Catat jumlah baris ledger, kuantitas per batch, status permintaan dan identitas pelaku sebelum dan sesudah. Uji pengulangan pada database terisolasi.
3. **Lanjutkan modularisasi 1B** — Setelah 1A ditinjau, tulis tes tab Stock Opname pada versi lama. Pisahkan UI dengan tipe eksplisit, lalu ulangi tes yang sama. Perubahan transaksi dan SQL keluar dari lingkup 1B.

### Bukti dan kriteria selesai per pilar

#### Integritas data

**Fase B · Dispose · 15 Des 2026** — Cabang `codex/warehouse-dispose-guard` dari `4e9802e`, terpisah dari [#123](https://github.com/tenthdragon/roove-bi/pull/123). Sebelumnya Dispose tanpa batch selalu mengurangi Ledger. Sekarang produk yang memiliki riwayat batch wajib memakai batch aktif bersaldo cukup. Produk tanpa riwayat batch tetap menerima Dispose melalui Ledger saja. Saldo Ledger harus cukup pada kedua jalur. Pengurangan batch dan pencatatan Ledger berada dalam satu transaksi dengan izin `wh:dispose`.

Review menemukan risiko transaksi ganda saat balasan hilang. Dua tes regresi yang semula gagal sudah lulus. ID operasi tetap selama formulir terbuka. Permintaan identik mengembalikan baris Ledger pertama tanpa notifikasi kedua. ID yang sama dengan isian berbeda ditolak. Bila formulir ditutup setelah gangguan, periksa Ledger sebelum membuat transaksi baru. Belum masuk main atau produksi. Tinjau migrasi `20261215021713_warehouse_dispose_stock.sql` sebelum aktivasi. Setelah rilis, pantau mutasi Dispose tanpa batch pada produk yang memiliki batch. Jangan mengoreksi stok historis berdasarkan selisih saja.

- Untuk persetujuan serentak dan pengiriman ulang, satu permintaan hanya boleh menghasilkan satu rangkaian mutasi yang sah. Periksa juga kegagalan di antara pembaruan batch, ledger dan status. Pemulihan harus dapat diselesaikan tanpa mengulang mutasi yang sudah tercatat.
- Untuk operasi tanpa izin atau lintas workspace, harapkan nol perubahan. Bandingkan stok per produk, satuan dan workspace. Gunakan [uji FIFO](tests/warehouse-fifo-database.mjs) dan [uji pemeriksaan stok](tests/warehouse-stock-check-database.mjs) sebagai acuan.
- Pada jalur Finance dan ScaleV, bandingkan nilai per baris dan total setelah pembulatan. Uji bahwa sinkronisasi ulang mempertahankan [koreksi keuangan yang sah](docs/runbooks/scalev-financial-corrections.md). Konfirmasi aturan tiap bidang sebelum mengubah presisi.

#### Observabilitas dan keandalan

- [Pemeriksaan stok](docs/runbooks/warehouse-stock-checks.md) dijadwalkan setiap 15 menit. Laporan berumur lebih dari 35 menit ditandai usang. Periksa ketepatan waktu per workspace, termasuk saat satu workspace gagal. Catat selisih baru dan yang berubah, lalu periksa lagi setelah pemindaian berikutnya. Tidak ada koreksi stok otomatis.
- Untuk kasus gagal, catat waktu kejadian, deteksi, pemulihan dan penanggung jawab tindak lanjut. Gunakan identitas transaksi seperlunya tanpa menyimpan rahasia atau data pelanggan dalam masterplan. Usulkan kanal notifikasi dan ambang eskalasi setelah pola kegagalan diketahui.
- [Pengarsipan rilis](docs/runbooks/production-release-archive.md) sudah memiliki timer. Verifikasi hasil jadwal pertama, lalu pantau kapasitas disk, pekerjaan yang dilewati dan pertumbuhan arsip. Bedakan hasil simulasi, eksekusi terjadwal dan uji ekstraksi. Uji pemulihan di lokasi terisolasi, termasuk kecocokan checksum dan izin berkas.

#### Modularisasi

- Catat pemanggil dan perilaku lama sebelum pemisahan. Buat tes pada versi awal, ulangi setelah pemisahan, lalu bandingkan hasil. Pisahkan kalkulasi yang dapat diuji dari render dan akses data.
- Gunakan ukuran berkas sebagai petunjuk. Lihat tabel ukuran dan tahapan 1A–10 di bawah. Pantau juga apakah perubahan kecil masih menyentuh banyak bagian yang tidak terkait.

#### Keamanan tipe

- Pada [main 2637540](https://github.com/tenthdragon/roove-bi/commit/26375407f6ac736b85fea357d95cf5e881c114da), pemeriksaan ketat TypeScript aktif dan 16 berkas aplikasi masih memuat `@ts-nocheck`. Hitung berkas terlacak di `app`, `components` dan `lib` dengan cakupan yang sama pada audit berikutnya.
- Mulai dari tipe baris ledger, batch, sesi opname, payload mutasi dan hasil aksi server. Hindari `any` baru dan pengecualian pemeriksaan pada modul hasil ekstraksi. Bedakan input kosong, angka nol, nilai yang dilewati dan respons gagal.
- Verifikasi data eksternal saat aplikasi berjalan sebelum menulis ke database. Tambahkan contoh payload rusak, data wajib hilang dan kombinasi nilai tidak sah. Hapus pengecualian per berkas setelah typecheck dan tes perilaku lulus. Koordinasikan pekerjaan pengaturan katalog dengan [PR #103](https://github.com/tenthdragon/roove-bi/pull/103).

#### Performa dan skalabilitas

- Ambil titik awal dari penyimpanan [baris pesanan ScaleV](tests/scalev-order-line-parent-database.mjs), [laporan ITO](tests/ppic-ito-database.mjs), [ongkir](tests/shipping-fee-database.mjs) dan [antrean sinkronisasi](tests/sync-queue-database.mjs). Gunakan rentang tanggal, volume, konkurensi dan kondisi cache yang sebanding.
- Catat jumlah sampel, durasi yang mencakup 95% permintaan (p95), jumlah timeout dibagi total percobaan dan usia pekerjaan tertua yang masih menunggu. Pisahkan metrik per alur. Nilai awal dan target waktu belum ditetapkan. Tentukan target setelah pengukuran awal dan sebelum optimasi.
- Periksa rencana eksekusi database, jumlah kueri dan pekerjaan berulang. Terima optimasi setelah hasil bisnis cocok, metrik sasaran membaik dan tingkat kegagalan tidak naik. Gunakan CI untuk menguji kebenaran dan bentuk kueri. Ukur waktu pada beban terkendali. Data lokal yang berupa sampel tidak mewakili total produksi.

## Progres yang sudah masuk main

| PR | Perubahan yang sudah ada | Yang masih perlu diperhatikan |
|---|---|---|
| [#104](https://github.com/tenthdragon/roove-bi/pull/104) | Tes perilaku Warehouse dan pemisahan tab Ledger serta Batch | Pertahankan filter, urutan, dan batas hari Jakarta |
| [#105](https://github.com/tenthdragon/roove-bi/pull/105) | Pembacaan stok, produk, vendor, mapping bisnis dan ScaleV | Periksa izin dan cakupan workspace tiap pemanggil |
| [#107](https://github.com/tenthdragon/roove-bi/pull/107) | Aksi server Stock Opname | Tampilan masih berada di halaman utama |
| [#108](https://github.com/tenthdragon/roove-bi/pull/108) | Aksi mutasi stok | Modal dan alur konversi masih berada di halaman utama |
| [#112](https://github.com/tenthdragon/roove-bi/pull/112), [#114](https://github.com/tenthdragon/roove-bi/pull/114) | Saldo berjalan FIFO dan deteksi selisih Batch–Ledger | Pertahankan tes database dan pemeriksaan stok |
| [#109](https://github.com/tenthdragon/roove-bi/pull/109), [#111](https://github.com/tenthdragon/roove-bi/pull/111), [#113](https://github.com/tenthdragon/roove-bi/pull/113) | Optimasi penyimpanan pesanan, ITO dan ongkir | Bandingkan durasi dan hasil pada beban setara |
| [#115](https://github.com/tenthdragon/roove-bi/pull/115) | Pengarsipan dependensi rilis lama | Pantau jadwal, ruang disk dan kemampuan pemulihan |

## Ukuran awal dan hasil audit

Perbandingan [sebelum PR #104](https://github.com/tenthdragon/roove-bi/commit/83b02054e5d2c1f901ac9ab0d210e155cd4628a6) dengan [commit audit 8326ece](https://github.com/tenthdragon/roove-bi/commit/8326ece241ea09b97c3d1266b8f1ead806d2cfaf). Hitung baris fisik termasuk komentar dan baris kosong pada berkas .ts dan .tsx terlacak di app, components, dan lib.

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
| 3 | Tunda pemindahan aksi sampai perbaikan [#121](https://github.com/tenthdragon/roove-bi/pull/121) diverifikasi | Reklasifikasi, pisahkan UI dan aksi server dalam PR berbeda | Hak akses web dan Telegram, persetujuan bersamaan, kegagalan sebagian |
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

   **Fase B · Integritas · 15 Des 2026** — Tiga kegagalan reklasifikasi dari [#119](https://github.com/tenthdragon/roove-bi/pull/119) diperbaiki di draft [#121](https://github.com/tenthdragon/roove-bi/pull/121). Dua belas tes PostgreSQL terisolasi lulus, termasuk persetujuan web dan Telegram bersamaan, penolakan, rollback, FIFO dan batas workspace. Sebanyak 170 tes Warehouse, typecheck, lint dan build lokal lulus. Belum masuk main atau produksi. Sebelum rilis, tinjau migrasi `20261215002501_warehouse_apply_reclassification.sql` dan hentikan sementara penulisan versi lama. Periksa permintaan lama yang masih terbuka dengan mutasi Ledger secara terpisah. Lanjut ke RTS.
2. [Penyelesaian RTS](https://github.com/tenthdragon/roove-bi/blob/8326ece/lib/warehouse-ledger-actions.ts#L3759-L4036) mencatat penerimaan, memperbarui item, lalu menyelesaikan status. Uji kegagalan antaroperasi dan permintaan ulang.

   **Fase B · Integritas · 15 Des 2026** — Empat kegagalan RTS sudah memiliki perbaikan di draft [#122](https://github.com/tenthdragon/roove-bi/pull/122). Semua 13 tes PostgreSQL lokal lulus, termasuk antrean bersamaan, retur rusak dan kegagalan alokasi kedua. Antrean yang gagal dimuat tidak boleh mengubah stok. Tolak formulir dengan item atau kuantitas yang berubah. Sebanyak 173 tes Warehouse, typecheck, lint dan build lokal lulus. Belum masuk main atau produksi. Tinjau migrasi `20261215002502_warehouse_complete_rts.sql` dan hentikan sementara penulis lama termasuk worker sinkronisasi saat rilis. Perubahan batch lama tanpa Ledger tidak dapat diidentifikasi hanya dari referensi pesanan.

Bukti di atas berasal dari skema uji sintetis. Selisih stok produksi perlu diperiksa secara terpisah. Jalankan `node --import tsx --test --test-concurrency=1 tests/warehouse-integrity/*.test.ts` dengan Docker lokal dan image yang tercantum dalam [workflow integritas](.github/workflows/warehouse-integrity.yml).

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

**Catatan per 15 Desember 2026** — Rencana lima pilar disusun pada fase A. Pengukuran p95 dan tingkat timeout belum tersedia. Dua risiko pada fase B belum diuji dalam rencana ini. Tidak ada perubahan operasional untuk perluasan dokumen ini.

Untuk setiap pembaruan, tulis fase, pilar, nomor tahap jika ada, commit atau PR, indikator sebelum dan sesudah, hasil tes, status di main, status produksi, risiko tersisa dan satu tindakan berikutnya. Gunakan “belum diukur” untuk nilai yang belum diketahui. Pertahankan tabel audit awal sebagai pembanding.

Saat membuka atau menutup PR, perbarui status tahap dan tambahkan catatan singkat di bawah. Jika terjadi pekerjaan mendesak di luar urutan, catat titik untuk kembali ke rencana.

- **Sebelum mulai** — Periksa main dan PR yang relevan. Catat perilaku lama, pemanggil, izin serta batas pekerjaan.
- **Sebelum merge** — Periksa perubahan dengan tes yang relevan, typecheck aplikasi, lint, build dan CI. Catat hasil review serta risiko yang masih terbuka. Ikuti [AGENTS.md](AGENTS.md) dan [runbook rilis](docs/runbooks/development-staging-production.md).
- **Setelah merge** — Perbarui ukuran berkas terdampak, tautan PR, commit main, status rilis dan langkah berikutnya. Rilis produksi memerlukan otorisasi yang mencakup perubahan tersebut.

| Tanggal WIB | Tahap | Bukti dan hasil | Status rilis | Lanjut |
|---|---|---|---|---|
| 15 Des 2026 | Audit ulang | main 8326ece, CI lulus, dua risiko perlu pengujian | Dokumentasi saja | 1A, tes perilaku Audit Produk |
| 15 Des 2026 | 1A | [#117](https://github.com/tenthdragon/roove-bi/pull/117) · Halaman Warehouse 5.200 → 4.576 baris. 15 tes tab lulus sebelum dan sesudah, termasuk 5 tes baru. 170 tes Warehouse, typecheck, lint dan build lokal lulus. Tiga peringatan React terkait pembaruan state di effect tetap ada di tab hasil pemisahan. | Belum dirilis saat PR dibuka | Tinjau urutan mutasi, filter dan respons saat berganti produk. Berikutnya 1B. |
