# Masterplan teknis Roove BI

**Pembaruan 16 Desember 2026 WIB** · main dan produksi [b612777](https://github.com/tenthdragon/roove-bi/commit/b61277714811e76f4eaec696cf32a93e7adc4925) · fungsi database [e99205b](https://github.com/tenthdragon/roove-bi/commit/e99205b443ebc2aba51ace2800a14f9806514b22) · [CI](https://github.com/tenthdragon/roove-bi/actions/runs/49754364244) · [Integritas](https://github.com/tenthdragon/roove-bi/actions/runs/49754364179)

**Titik awal** — Sebelum tahap 1A, halaman Warehouse berisi 5.200 baris. Setelah [#117](https://github.com/tenthdragon/roove-bi/pull/117) dirilis di `8add6d7`, ukurannya menjadi 4.576 baris.

[Prioritas](#lima-pilar-dan-prioritas) · [Fase A–E](#tahapan-lintas-pilar) · [Tiga pekerjaan terdekat](#antrean-terdekat) · [Refaktor 1A–10](#urutan-yang-diusulkan) · [Catatan progres](#cara-menjaga-konteks)

**Fase B · Integritas data** — Reklasifikasi [#121](https://github.com/tenthdragon/roove-bi/pull/121) dan RTS [#122](https://github.com/tenthdragon/roove-bi/pull/122) sudah masuk main dan dirilis bertahap. Hasil uji awal [#119](https://github.com/tenthdragon/roove-bi/pull/119) tetap menjadi pembanding. Tes regresi kedua alur sudah berjalan di CI main. Rilis berikutnya memulihkan seluruh antrean RTS di [#123](https://github.com/tenthdragon/roove-bi/pull/123) dan melindungi Dispose di [#124](https://github.com/tenthdragon/roove-bi/pull/124).

## Mulai di sini

**Status** — [Tahap 8](https://github.com/tenthdragon/roove-bi/pull/139) dirilis pukul 15.40 WIB. Halaman Gudang berisi 352 baris. Aksi Ledger menyisakan 42 baris ekspor kompatibilitas, dengan pemotongan stok dan verifikasi RTS di modul terpisah. [Draf #140](https://github.com/tenthdragon/roove-bi/pull/140) membatasi pemrosesan ulang pesanan. Perubahan #140 belum digabung atau dirilis.

**Berikutnya** — Tinjau #140 secara independen dan periksa CI sebelum mempertimbangkan rilis. Blueberry dan Coffee masih menunggu hitung fisik. Koreksi stok belum diizinkan.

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

1. **Integritas sebelum tahap 9** — [Draf #140](https://github.com/tenthdragon/roove-bi/pull/140) membatasi [skrip CS](scripts/ops/backfill-scalev-missing-cs-manual.ts) ke satu workspace dan [antrean harian lama](lib/warehouse-backfill-internal.ts) ke hari pengiriman WIB. Uji pilihan lintas bisnis, hasil terpotong, izin dan penanganan konflik memakai data sintetis. Jangan memproses ulang pesanan produksi untuk pengujian.
2. **Fase B, verifikasi fisik** — Tunggu hasil hitung gudang, cocokkan lot dan mutasi pada waktu hitung. Simulasikan dampak, siapkan cadangan dan minta persetujuan terpisah sebelum koreksi apa pun.
3. **Tahap 9** — Setelah risiko pemrosesan ulang ditangani dan rilis stabil, inventarisasi Marketplace Intake dan Upload. Mulai dari tes pratinjau per kanal tanpa menyimpan pesanan. Pemeriksaan arsip dan stabilitas pada 18 Desember tetap terpisah.

### Transfer antar entitas

Sebelum perbaikan, pada [4e89908](https://github.com/tenthdragon/roove-bi/blob/4e89908df735f4acc8511de6a358820764eea8ed/lib/warehouse-stock-movement-actions.ts#L144-L253), `recordTransfer` membuat catatan transfer, mengubah kedua batch lalu menulis Ledger keluar dan masuk secara terpisah. [Simulasi lokal](tests/helpers/warehouse-actions-harness.ts) menggunakan produk yang sama di BTN, entitas RLB dan JHN, dengan saldo awal 10 dan 5. Transfer 3 unit seharusnya menghasilkan 7 dan 8.

| Kondisi saat menulis Ledger | Batch RLB / JHN | Ledger RLB / JHN |
|---|---|---|
| Berhasil | 7 / 8 | 7 / 8 |
| Gagal saat TRANSFER_OUT | 7 / 8 | 10 / 5 |
| Gagal saat TRANSFER_IN | 7 / 8 | 7 / 5 |

Untuk mereproduksi di `4e89908`, gunakan `warehouseHarness` dengan dua batch berkode sama. Atur `control.fail` agar menolak operasi insert pada `warehouse_stock_ledger` untuk satu jenis mutasi per percobaan. Catatan transfer tetap tersimpan dalam ketiga simulasi. Ini bukti risiko pada urutan panggilan aplikasi dengan penyimpanan tiruan. Penyebab selisih produksi belum terbukti. Jangan mengulang transfer produksi atau mengubah stok historis.

**Perbaikan Transfer** — [a595ab5](https://github.com/tenthdragon/roove-bi/commit/a595ab5020ad869b10ed6ffed2cd66dd01546e82) menggabungkan kedua perubahan Batch, catatan Transfer, pasangan entri Ledger dan bukti keberhasilan dalam satu transaksi. Kedua [tes kegagalan Ledger](tests/warehouse-integrity/transfer.test.ts) gagal di versi lama. Sesudah perbaikan, saldo simulasi 10 dan 0 tetap 10 dan 0 saat salah satu penulisan gagal.

- [Formulir](components/warehouse/StockMovementModal.tsx) memakai satu ID selama terbuka. Permintaan identik mengembalikan hasil yang sama tanpa mutasi atau notifikasi kedua. Jika respons hilang, ulangi dari formulir yang sama. Setelah formulir ditutup atau halaman dimuat ulang, periksa Ledger sebelum membuat transfer baru.
- [Aksi server](lib/warehouse-stock-movement-actions.ts) tetap memerlukan `wh:transfer`. Tujuan harus cocok dengan nama, kategori dan satuan produk di workspace aktif. Aturan yang disetujui mewajibkan batch aktif dan cukup bila salah satu sisi mempunyai riwayat batch. Jalur tanpa batch tetap tersedia jika kedua sisi hanya memakai Ledger.
- **Rilis 15 Desember 2026, 16.25 WIB** — [#128](https://github.com/tenthdragon/roove-bi/pull/128) di `688ccec`, build `avmpD5vPnZpH3gZjcXsVK`. [Migrasi Transfer](supabase/migrations/20261215065443_warehouse_transfer_stock.sql) tercatat di produksi sebagai `20261215092508` (SHA-256 berkas `52e6e1ddff11fc285c9b9afd87d4b0cd977ba610249d26deb547b8d453027408`). Jangan terapkan ulang. Hak fungsi, RLS, REST dan akses khusus `service_role` terverifikasi. Muat ulang tab lama. Simpan bukti transaksi jika aplikasi dipulihkan.

### Sesi Stock Opname dan pengajuan

- Pada versi lama, Batch bisa berubah sebelum penulisan Ledger pertama gagal. [Pemeriksaan duplikasi](supabase/migrations/20261215043000_warehouse_opname_transactions.sql#L64-L68) hanya mendeteksi penyesuaian yang sudah tercatat di Ledger dengan penanda sesi. Simulasi hitung 10 menjadi 7 menghasilkan Batch 4 dan Ledger 7 saat perubahan Batch lama diterapkan lagi.
- Saat aktivasi #125 tidak ada sesi aktif. Jangan mengulang penyesuaian lama yang meragukan. Pastikan rincian Batch dan Ledger sesuai terlebih dahulu. Tab lama harus dimuat ulang. Migrasi `20261215043000_warehouse_opname_transactions.sql` sudah diterapkan dengan versi `20261215053229`. Jangan jalankan ulang.

**Tindak lanjut [#126](https://github.com/tenthdragon/roove-bi/pull/126)** — Pada review pertama, dua sesi dengan label berbeda dapat disetujui untuk hitungan yang sama. Dalam simulasi, stok 10 turun ke 7 lalu 4. [Revisi 6481dbf](https://github.com/tenthdragon/roove-bi/commit/6481dbf442335dba64ed901f2eb3fc0d5a8da205) menutup celah ini.

1. **P1** · [Pembuatan](supabase/migrations/20261215052615_warehouse_opname_session_transitions.sql) mengunci workspace, memeriksa sesi aktif lagi dan menyimpan sesi beserta hitungan awal dalam satu transaksi. Jika gagal, sesi dan item batal bersama. Sebelum aktivasi, pastikan tidak ada pembuatan yang masih berjalan di versi lama, tidak ada sesi aktif dan service_role memiliki izin SELECT dan UPDATE pada workspaces.
2. **P2** · [Pembacaan sesi](lib/warehouse-stock-opname-actions.ts#L45-L63) melewati sesi kosong tanpa menghapus data. Sesi kosong lama berstatus aktif tetap memblokir pembuatan sesi baru di workspace tersebut dan perlu ditinjau terpisah.
3. **P3** · [Pengajuan](lib/warehouse-stock-opname-actions.ts#L142-L161) memeriksa kelengkapan dan mengubah status dalam transaksi yang mengunci sesi yang sama dengan penyimpanan draf. Hanya satu pengajuan bersamaan yang dapat berhasil.

### Audit stok baca saja · 15 Desember 2026 WIB

- Monitor membandingkan stok batch aktif positif dengan Ledger. Dari 22 produk, 16 lebih tinggi dan 6 lebih rendah. Hanya dua produk menjadi sama bila saldo batch negatif ikut dijumlahkan. Enam produk berselisih tanpa batch negatif.
- Dari 279 batch aktif negatif, 214 sama dengan jumlah mutasi Ledger per batch. Saat mutasi diurutkan menurut ID, peralihan terakhir dari saldo nonnegatif ke negatif pada seluruh 214 batch terjadi di pengeluaran ScaleV setelah pengeluaran ScaleV lain. ID menunjukkan urutan alokasi ID, bukan waktu commit.
- Simulasi dua penarikan serentak masing-masing satu unit dari dua batch berisi satu unit menghasilkan saldo −1 dan +1 pada FIFO lama (migrasi 100). FIFO pada main menghasilkan 0 dan 0. Ini membuktikan mekanisme kegagalan lama dalam simulasi. Penyebab historis tiap transaksi masih memerlukan bukti.
- Pada 65 batch sisanya, jumlah mutasi per batch berbeda dari saldo tersimpan. Jumlah Ledger per batch negatif pada 40, nol pada 5 dan positif pada 20.
- Ditemukan 17 mutasi Dispose tanpa batch pada tujuh produk yang berselisih. Dua produk tanpa batch negatif memiliki selisih persis sebesar Dispose tanpa batch. Belum ada konfirmasi fisik. Tidak ada koreksi produksi.

- Setelah memperhitungkan [pembentukan saldo awal](supabase/migrations/115_rebuild_opening_batches_by_expiry.sql), lima dari 65 selisih dapat dijelaskan dan satu batch lama perlu diperiksa kembali. Total 61 batch pada 12 produk masih perlu verifikasi. Kecocokan aritmetis tidak membuktikan jumlah fisik.

### Bukti dan kriteria selesai per pilar

#### Integritas data

**Fase B · Dispose · 15 Des 2026** — Rilis [#124](https://github.com/tenthdragon/roove-bi/pull/124) setelah [#123](https://github.com/tenthdragon/roove-bi/pull/123). Sebelumnya Dispose tanpa batch selalu mengurangi Ledger. Sekarang produk yang memiliki riwayat batch wajib memakai batch aktif bersaldo cukup. Produk tanpa riwayat batch tetap menerima Dispose melalui Ledger saja. Saldo Ledger harus cukup pada kedua jalur. Pengurangan batch dan pencatatan Ledger berada dalam satu transaksi dengan izin `wh:dispose`.

Review menemukan risiko transaksi ganda saat balasan hilang. Dua tes regresi yang semula gagal sudah lulus. ID operasi tetap selama formulir terbuka. Permintaan identik mengembalikan baris Ledger pertama tanpa notifikasi kedua. ID yang sama dengan isian berbeda ditolak. Bila formulir ditutup setelah gangguan, periksa Ledger sebelum membuat transaksi baru. Migrasi `20261215021713_warehouse_dispose_stock.sql` tercatat sebagai `20261215024412`. Pantau mutasi Dispose tanpa batch pada produk yang memiliki batch. Jangan mengoreksi stok historis berdasarkan selisih saja.

- Untuk persetujuan serentak dan pengiriman ulang, satu permintaan hanya boleh menghasilkan satu rangkaian mutasi yang sah. Periksa juga kegagalan di antara pembaruan batch, ledger dan status. Pemulihan harus dapat diselesaikan tanpa mengulang mutasi yang sudah tercatat.
- Untuk operasi tanpa izin atau lintas workspace, harapkan nol perubahan. Bandingkan stok per produk, satuan dan workspace. Gunakan [uji FIFO](tests/warehouse-fifo-database.mjs) dan [uji pemeriksaan stok](tests/warehouse-stock-check-database.mjs) sebagai acuan.
- Pada jalur Finance dan ScaleV, bandingkan nilai per baris dan total setelah pembulatan. Uji bahwa sinkronisasi ulang mempertahankan [koreksi keuangan yang sah](docs/runbooks/scalev-financial-corrections.md). Konfirmasi aturan tiap bidang sebelum mengubah presisi.

#### Observabilitas dan keandalan

- [Pemeriksaan stok](docs/runbooks/warehouse-stock-checks.md) dijadwalkan setiap 15 menit. Laporan berumur lebih dari 35 menit ditandai usang. Periksa ketepatan waktu per workspace, termasuk saat satu workspace gagal. Catat selisih baru dan yang berubah, lalu periksa lagi setelah pemindaian berikutnya. Tidak ada koreksi stok otomatis.
- Untuk kasus gagal, catat waktu kejadian, deteksi, pemulihan dan penanggung jawab tindak lanjut. Gunakan identitas transaksi seperlunya tanpa menyimpan rahasia atau data pelanggan dalam masterplan. Usulkan kanal notifikasi dan ambang eskalasi setelah pola kegagalan diketahui.
- [Pengarsipan rilis](docs/runbooks/production-release-archive.md) sudah memiliki timer. Pada 16 Desember 2026, tiga pemeriksaan dengan aturan 30 hari tidak menemukan kandidat. Simulasi 21 hari menemukan delapan kandidat dengan estimasi penghematan bersih 5,06 GiB. Setelah perubahan aktif, periksa hasil terjadwal, ruang disk, pekerjaan yang dilewati dan pertumbuhan arsip. Bedakan hasil simulasi, eksekusi terjadwal dan uji ekstraksi. Uji pemulihan di lokasi terisolasi, termasuk kecocokan checksum dan izin berkas.

#### Modularisasi

- Catat pemanggil dan perilaku lama sebelum pemisahan. Buat tes pada versi awal, ulangi setelah pemisahan, lalu bandingkan hasil. Pisahkan kalkulasi yang dapat diuji dari render dan akses data.
- Gunakan ukuran berkas sebagai petunjuk. Lihat tabel ukuran dan tahapan 1A–10 di bawah. Pantau juga apakah perubahan kecil masih menyentuh banyak bagian yang tidak terkait.

#### Keamanan tipe

- Pada [main 2637540](https://github.com/tenthdragon/roove-bi/commit/26375407f6ac736b85fea357d95cf5e881c114da), pemeriksaan ketat TypeScript aktif dan 16 berkas aplikasi masih memuat `@ts-nocheck`. Hitung berkas terlacak di `app`, `components` dan `lib` dengan cakupan yang sama pada audit berikutnya. Setelah rilis tahap 5, jumlahnya turun dari 16 di `2636e5e` menjadi 15 setelah pengecualian pada halaman Warehouse dihapus.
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
| 1A | Dirilis [#117](https://github.com/tenthdragon/roove-bi/pull/117) | Pisahkan ProductAuditTab | Saldo awal, filter, batas waktu Jakarta, urutan mutasi dan pergantian produk |
| 1B | Dirilis [#120](https://github.com/tenthdragon/roove-bi/pull/120) | Pisahkan [StockOpnameTab](components/warehouse/StockOpnameTab.tsx) dan [validasi hitungan](components/warehouse/stock-opname-counts.ts) | Nilai kosong, nol, lewati, simpan, tinjau, kembalikan, setujui dan batalkan |
| 2 | Dirilis [#127](https://github.com/tenthdragon/roove-bi/pull/127) · `f820dd4` dan `51b8291` | Saldo Stock, WIP, modal mutasi dan konversi | Izin, pilihan batch, jumlah, PO, pembatalan, pemuatan ulang dan respons terlambat |
| 3 | [3A](https://github.com/tenthdragon/roove-bi/pull/129) dan [3B](https://github.com/tenthdragon/roove-bi/pull/130) dirilis | Reklasifikasi, UI dan aksi server | Isolasi workspace, pembuatan target dan permintaan dalam satu transaksi, izin web dan Telegram, persetujuan bersamaan |
| 4 | [4A](https://github.com/tenthdragon/roove-bi/pull/131) dirilis, [4B](https://github.com/tenthdragon/roove-bi/pull/134) dirilis | Verifikasi RTS | Alokasi, pergantian produk, batch, perhitungan kerusakan, sinkronisasi dan percobaan ulang |
| 5 | Dirilis [#135](https://github.com/tenthdragon/roove-bi/pull/135) | Daily Summary, log potongan dan pembacaan pesanan | Tanggal go-live, paginasi, filter dan izin perbaikan |
| 6 | Dirilis [#136](https://github.com/tenthdragon/roove-bi/pull/136) | Resolusi katalog dan mapping ScaleV | Prioritas identifier, bundle, pemilik produk dan workspace |
| 7 | Dirilis [#137](https://github.com/tenthdragon/roove-bi/pull/137) | Rekonsiliasi, reversal dan backfill | FIFO, webhook berulang, pembatalan, retur dan saldo tanpa mutasi ganda |
| 8 | Dirilis [#139](https://github.com/tenthdragon/roove-bi/pull/139) | Pemeriksaan tipe Warehouse dan kompatibilitas API lama | 55 ekspor aksi, izin, halaman, rute perbaikan dan pemisahan worker pada hasil build |
| 9 | Belum mulai | Marketplace Intake dan Upload | Pisahkan pratinjau, parser, pencocokan SKU dan penyimpanan. Uji contoh tiap kanal |
| 10 | Belum mulai | Webhook ScaleV | Pisahkan penanganan per kejadian. Pastikan autentikasi, isolasi bisnis dan pemrosesan ulang tetap benar |

### Batas tahap pertama

- **1A** — [ProductAuditTab saat audit](https://github.com/tenthdragon/roove-bi/blob/8326ece/app/dashboard/warehouse/page.tsx#L4065-L4660) berisi sekitar 596 baris. Gunakan [tes tab Warehouse](tests/warehouse-tabs.test.tsx) sebagai pola. Uji saldo sebelum periode, tanggal terbalik, rentang sebelum go-live, permintaan lama saat produk berganti, serta filter yang tidak mengubah saldo periode. Pertahankan pembacaan data yang ada.
- **1B** — [StockOpnameTab saat audit](https://github.com/tenthdragon/roove-bi/blob/8326ece/app/dashboard/warehouse/page.tsx#L4661-L5119) berisi sekitar 459 baris. Pastikan kegagalan simpan menghentikan pengajuan, pembatalan konfirmasi tidak menulis data, dan tampilan disegarkan setelah aksi berhasil. Gunakan [tes aksi server](tests/warehouse-stock-opname-actions.test.ts) sebagai rujukan.
- **Di luar tahap 1** — Perubahan SQL, izin, transaksi stok, algoritme FIFO, desain ulang UI dan perubahan integrasi. Beri tipe eksplisit pada komponen baru tanpa menyalin @ts-nocheck.

### Risiko saat audit dan hasil pengujian fase B

1. [Persetujuan reklasifikasi](https://github.com/tenthdragon/roove-bi/blob/8326ece/lib/warehouse-ledger-actions.ts#L3491-L3528) menerapkan mutasi sebelum memperbarui status permintaan. Uji dua persetujuan untuk permintaan yang sama dan kegagalan setelah mutasi.

   **Fase B · Integritas · 15 Des 2026** — [#121](https://github.com/tenthdragon/roove-bi/pull/121) memperbaiki tiga kegagalan dari [#119](https://github.com/tenthdragon/roove-bi/pull/119). Setelah review, biaya sumber yang kosong kembali menghasilkan nol untuk batch tujuan baru dan mempertahankan biaya batch tujuan yang sudah ada. Semua 12 tes PostgreSQL lulus, termasuk persetujuan web dan Telegram bersamaan, penolakan, rollback, FIFO dan batas workspace. Migrasi `20261215002501_warehouse_apply_reclassification.sql` tercatat di produksi sebagai `20261215011631`.
2. [Penyelesaian RTS](https://github.com/tenthdragon/roove-bi/blob/8326ece/lib/warehouse-ledger-actions.ts#L3759-L4036) mencatat penerimaan, memperbarui item, lalu menyelesaikan status. Uji kegagalan antaroperasi dan permintaan ulang.

   **Fase B · Integritas · 15 Des 2026** — [#122](https://github.com/tenthdragon/roove-bi/pull/122) memperbaiki empat kegagalan RTS. Setelah review, kegagalan memuat antrean menghentikan proses tanpa mutasi stok. Formulir dengan item atau kuantitas yang berubah ditolak. Muat ulang tab lama sebelum memverifikasi retur. Semua 13 tes PostgreSQL lulus, termasuk antrean bersamaan, retur rusak dan kegagalan alokasi kedua. Migrasi `20261215002502_warehouse_complete_rts.sql` tercatat di produksi sebagai `20261215012446`. Referensi pesanan saja tidak cukup untuk mendeteksi perubahan batch lama tanpa Ledger.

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

**Catatan per 15 Desember 2026** — Kedua risiko fase B sudah memiliki tes regresi. Latensi p95 dan tingkat timeout belum diukur. Sebelum rilis, monitor mencatat 22 produk berselisih dan 279 batch negatif. Rilis ini tidak merekonsiliasi stok lama.

Untuk setiap pembaruan, tulis fase, pilar, nomor tahap jika ada, commit atau PR, indikator sebelum dan sesudah, hasil tes, status di main, status produksi, risiko tersisa dan satu tindakan berikutnya. Gunakan “belum diukur” untuk nilai yang belum diketahui. Pertahankan tabel audit awal sebagai pembanding.

Saat membuka atau menutup PR, perbarui status tahap dan tambahkan catatan singkat di bawah. Jika terjadi pekerjaan mendesak di luar urutan, catat titik untuk kembali ke rencana.

- **Sebelum mulai** — Periksa main dan PR yang relevan. Catat perilaku lama, pemanggil, izin serta batas pekerjaan.
- **Sebelum merge** — Periksa perubahan dengan tes yang relevan, typecheck aplikasi, lint, build dan CI. Catat hasil review serta risiko yang masih terbuka. Ikuti [AGENTS.md](AGENTS.md) dan [runbook rilis](docs/runbooks/development-staging-production.md).
- **Setelah merge** — Perbarui ukuran berkas terdampak, tautan PR, commit main, status rilis dan langkah berikutnya. Rilis produksi memerlukan otorisasi yang mencakup perubahan tersebut.

| Tanggal WIB | Tahap | Bukti dan hasil | Status rilis | Lanjut |
|---|---|---|---|---|
| 15 Des 2026 | Audit ulang | main 8326ece, CI lulus, dua risiko perlu pengujian | Dokumentasi saja | 1A, tes perilaku Audit Produk |
| 15 Des 2026 | 1A | [#117](https://github.com/tenthdragon/roove-bi/pull/117) · Halaman Warehouse 5.200 → 4.576 baris. 15 tes tab lulus sebelum dan sesudah, termasuk 5 tes baru. 170 tes Warehouse, typecheck, lint dan build lokal lulus. Tiga peringatan React terkait pembaruan state di effect tetap ada di tab hasil pemisahan. | Dirilis di `8add6d7` | Lanjut ke fase B. |
| 15 Des 2026 | B · Reklasifikasi | [#121](https://github.com/tenthdragon/roove-bi/pull/121) · Aksi Ledger 5.364 → 4.963 baris. 170 tes Warehouse dan 12 tes PostgreSQL lulus. [CI](https://github.com/tenthdragon/roove-bi/actions/runs/49435977500) · [Integritas](https://github.com/tenthdragon/roove-bi/actions/runs/49435977550) | Main dan produksi [`e23c7ba`](https://github.com/tenthdragon/roove-bi/commit/e23c7ba21558f1452d422e7f8dbd1eb870a2317b). Saldo dan antrean reklasifikasi terverifikasi. | Lanjut ke RTS. |
| 15 Des 2026 | B · RTS | [#122](https://github.com/tenthdragon/roove-bi/pull/122) · Aksi Ledger 4.963 → 4.692 baris. Halaman 4.576 → 4.586 baris. 173 tes Warehouse dan 25 tes PostgreSQL gabungan lulus. [CI](https://github.com/tenthdragon/roove-bi/actions/runs/49437108825) · [Integritas](https://github.com/tenthdragon/roove-bi/actions/runs/49437108784) | Main dan produksi [`4e9802e`](https://github.com/tenthdragon/roove-bi/commit/4e9802eecf50943e6a3ce1b873cc146cc3b80d1d). Saldo dan tab RTS dapat dimuat. Daftar hanya menampilkan 21 dari 53 retur tertunda. | Perbaiki pembacaan RTS dan audit stok. |
| 15 Des 2026 | B · Antrean RTS | [#123](https://github.com/tenthdragon/roove-bi/pull/123) · Aksi Ledger 4.692 → 4.532 baris. Halaman 4.586 → 4.572 baris. 175 tes Warehouse dan 28 tes integritas lulus. [CI](https://github.com/tenthdragon/roove-bi/actions/runs/49447461492) · [Integritas](https://github.com/tenthdragon/roove-bi/actions/runs/49447461356) | Dirilis di [`886b480`](https://github.com/tenthdragon/roove-bi/commit/886b4808c41af583be12f5bb1bcd1dc4e0136b02). Pending 21 → 53, unit 54 → 84, selesai 979 → 3.375. | Pantau pencarian dan pemindahan urutan saat sinkronisasi. |
| 15 Des 2026 | B · Dispose | [#124](https://github.com/tenthdragon/roove-bi/pull/124) · Aksi mutasi 386 → 414 baris. Halaman 4.572 → 4.591 baris. Setelah perbaikan duplikasi, gabungan lulus 180 tes Warehouse dan 34 tes integritas. [CI](https://github.com/tenthdragon/roove-bi/actions/runs/49448508843) · [Integritas](https://github.com/tenthdragon/roove-bi/actions/runs/49448508876) | Dirilis di [`8f1d9d4`](https://github.com/tenthdragon/roove-bi/commit/8f1d9d41f0f53fcf94f39b686ff04ffb09b6292b). Pemilihan batch diverifikasi tanpa transaksi nyata. | Audit 65 batch yang berbeda. |
| 15 Des 2026 | C · 1B | [#120](https://github.com/tenthdragon/roove-bi/pull/120) · Halaman Warehouse 4.591 → 4.115 baris. Semua 34 tes tab lulus pada main 8f1d9d4 dan hasil refaktor. Regresi saat beberapa input berubah sebelum render berikutnya sudah diperbaiki. Lulus 194 tes Warehouse, pemeriksaan tipe aplikasi dan tes tab, lint (170 peringatan) dan build lokal. Review independen lulus 66 tes simulasi. | Dirilis 15 Desember 11.05 WIB pada 18e0811, build v7P2hpKOU4PIH68xntitn, tanpa migrasi atau koreksi stok. | Verifikasi baca saja sebelum dan sesudah rilis konsisten untuk 41 sesi, 305 item berselisih, 77 baris rincian RLB November. Tindak lanjuti dua risiko lama secara terpisah. |
| 15 Des 2026 | B · Integritas Stock Opname | [41db157](https://github.com/tenthdragon/roove-bi/commit/41db1572f625d34f700cbc5013793107044f79d1) dan [8bff59b](https://github.com/tenthdragon/roove-bi/commit/8bff59be05d8ec9601f6380d883f275e5e3ad019) · Lima skenario pemuatan dan dua kegagalan tulis yang semula gagal kini lulus. Lulus 194 tes Warehouse dan 57 tes integritas dengan data sintetis, termasuk 23 tes Stock Opname. Pemeriksaan tipe aplikasi dan tes, lint (170 peringatan) dan build lokal lulus. | [#125](https://github.com/tenthdragon/roove-bi/pull/125) dirilis 15 Desember 12.32 WIB pada f9c5dff, build `PGTq43vwKXiGJcR5InHZ8`. Migrasi tercatat sebagai `20261215053229`. Kedua definisi fungsi, hak eksekusi dan pendaftaran API diverifikasi. | Review independen lulus 85 tes aplikasi dan 23 tes integritas. Sebelum dan setelah rilis tercatat 41 riwayat di layar, 305 item berselisih dan 333 penyesuaian di Ledger. Verifikasi 77 rincian RLB November berhasil. Tidak ada koreksi stok. |
| 15 Des 2026 | B · Sesi P1/P2/P3 | [#126](https://github.com/tenthdragon/roove-bi/pull/126) · Review independen setelah perbaikan mengonfirmasi hanya satu dari enam pembukaan bersamaan berhasil. Lulus 195 tes Warehouse dan 63 tes integritas, termasuk 29 skenario Stock Opname. | Dirilis 13.07 WIB di `7d3b82e`, build `cpoMJYiVjfZcMSDGrgCaK`. Migrasi `20261215052615_warehouse_opname_session_transitions.sql` tercatat sebagai `20261215060718`. Jangan terapkan ulang. | Tidak ada sesi aktif saat peralihan. Jumlah 44 sesi, 1.306 rincian dan 333 penyesuaian tetap sama. Muat ulang tab lama. |
| 15 Des 2026 | C · 2 · Modularisasi dan keamanan tipe | [#127](https://github.com/tenthdragon/roove-bi/pull/127) · 47 tes tab lulus sebelum dan sesudah pemisahan. Tes ke-48 melindungi pergantian produk dari respons batch lama. Halaman 4.091 → 2.866 baris. Review independen lulus 111 tes. | Dirilis 13.53 WIB pada `4e89908`, build `zXws0piU0Kef4mjzCQWhq`, tanpa migrasi. Di server lulus 204 tes Warehouse dan 8 tes sinkronisasi. | Verifikasi 108 produk, 23 baris dan 120 aktivitas WIP, nilai stok dan WIP tetap sama. Formulir Transfer dan Konversi dibuka dan dibatalkan. Monitor tetap 22 produk berselisih dan 279 batch negatif. |
| 15 Des 2026 | B · Integritas Transfer | `a595ab5` · Aksi mutasi 414 → 356 baris. Lulus 208 tes Warehouse, 77 tes integritas termasuk 14 tes Transfer, pemeriksaan tipe aplikasi dan tes terkait, lint (168 peringatan) dan build lokal. | Cabang fitur, belum masuk main atau produksi. Migrasi hanya diuji dalam Docker terisolasi. | Review independen dan keputusan aturan batch. Koreksi saldo tidak termasuk. |
| 15 Des 2026 | B · Rilis Transfer | [#128](https://github.com/tenthdragon/roove-bi/pull/128) · Review independen menemukan saldo tujuan negatif dan kedaluwarsa berbeda. Keduanya ditolak sejak `ea67f0b`. Lulus 208 tes Warehouse dan 79 tes integritas termasuk 16 tes Transfer. | Main dan produksi `688ccec`. Pemeriksaan kesehatan pulih setelah restart, saldo 108 produk sama, formulir ditutup tanpa menyimpan. | Lanjutkan tahap 3. Tidak ada koreksi stok. |
| 15 Des 2026 | C · 3A · UI Reklasifikasi | [#129](https://github.com/tenthdragon/roove-bi/pull/129) · Halaman Warehouse 2.866 → 2.319 baris. Review independen lulus 74 tes dan tiga simulasi tambahan. Di server lulus 213 tes Warehouse dan 8 tes worker. | Main dan produksi `cef67496c89ed5799e6aef7073a3fec0c28686f2`, 17.25 WIB, build `PXBzvARnSYVOtFTWFWJT3`, tanpa migrasi. | Formulir dibatalkan setelah memeriksa batch. Tetap 0 pending, 3 applied dan 2 rejected. Saldo, batch dan riwayat tetap sama. |
| 15 Des 2026 | C · 3B · Aksi Reklasifikasi | [#130](https://github.com/tenthdragon/roove-bi/pull/130) · Aksi Ledger 4.532 → 4.201 baris. Profil operasional dan batch dibatasi per workspace. Lima aksi lama meneruskan panggilan ke modul baru. Review independen lulus 83 tes aplikasi dan 27 tes PostgreSQL. | Main dan produksi `fb68556656a065871b276d4f4e623d88aa3c2fc7`, 18.29 WIB, build `M00FtNTetL77H5Q_BM47h`. | Profil, FIFO dan pilihan batch diperiksa tanpa menyimpan. Tetap 0 pending, 3 applied dan 2 rejected. Saldo, batch dan riwayat sama saat pemeriksaan sebelum migrasi dan setelah rilis. |
| 15 Des 2026 | B · Transaksi permintaan | [#130](https://github.com/tenthdragon/roove-bi/pull/130) · Gagal simpan sebelumnya menyisakan produk keempat dari tiga produk awal. Setelah perbaikan tetap tiga. Dalam uji independen, 12 permintaan bersamaan berbagi satu produk tujuan. Lulus 222 tes Warehouse, 89 tes PostgreSQL, pemeriksaan tipe, lint dan build. | Migrasi `20261215102706_warehouse_create_reclassification.sql` tercatat sebagai `20261215112859`. Hak eksekusi terbatas ke service_role dan fungsi tersedia melalui REST. Jangan terapkan ulang. | Bila respons hilang setelah penyimpanan, periksa daftar sebelum mengulang. Permintaan terpisah tetap dapat memakai target yang sama. |
| 15 Des 2026 | B · Risiko persetujuan | Di simulasi, batch nonaktif masih dapat dipakai. Untuk kode sama, 6 unit tujuan kedaluwarsa 1 Jan 2027 ditambah 2,5 unit dari sumber kedaluwarsa 1 Feb 2028 menjadikan seluruh 8,5 unit bertanggal 1 Feb 2028. | Pemeriksaan baca saja atas satu pasangan kode yang cocok di produksi tidak menemukan konflik tersebut. Tidak ada permintaan tertunda saat diperiksa. | Buat perbaikan khusus persetujuan dan tes regresi. Tidak ada koreksi historis. |
| 15 Des 2026 | C · 4A · Alokasi RTS | [#131](https://github.com/tenthdragon/roove-bi/pull/131) · Halaman Warehouse 2.319 → 2.021 baris. Batch yang dihapus dan pilihan yang dikosongkan tidak muncul lagi saat dikirim. Respons terlambat tidak menimpa pilihan baru. Setelah sinkronisasi berhasil, buka ulang baris agar item baru bisa diedit. Review independen d4cfd16 lulus 94 tes dan 5 simulasi. | Main dan produksi `d4ded0a410bfb2514a9634f39565b40f22f54924`, 19.31 WIB, build `sUDW0R_lQ-5LDC7G4MceB`, tanpa migrasi. | 233 tes Warehouse termasuk 11 tes baru, 8 tes worker. Antrean tetap 47 pending, 63 unit dan 3.388 selesai. Saldo dan batch sama. Formulir tiga item dibuka tanpa menyimpan. Akun tanpa izin stok masuk tidak dapat menyelesaikan verifikasi. |
| 15 Des 2026 | B · Persetujuan Reklasifikasi | [#132](https://github.com/tenthdragon/roove-bi/pull/132) · Ketika batch aktif kembali saat FIFO menunggu, transaksi lama bisa menulis Ledger saja. Revisi 5904be2 mengunci ulang batch sebelum memeriksa saldo serta menolak kode kosong, tujuan negatif, batch nonaktif dan konflik tanggal. Tanggal yang diketahui dipertahankan bila satu kosong. Lulus 110 tes integritas termasuk 21 baru dan 233 tes Warehouse. Peninjau independen meluluskan 43 tes dan 17 simulasi tambahan. | Main dan database `baa2cc5ec44054cb85f6c48062a4d36585a13ca4`, 19.56 WIB. Migrasi `20261215122404_warehouse_reclass_batch_guards.sql` tercatat sebagai `20261215125624`, SHA-256 `8b54c34860a93416867286d00577d459eee6c12de744cfa55f4958840877e0fd`. Definisi dan hak lama dicadangkan. Salinan awal gagal verifikasi sebelum penerapan. Salinan pengganti dan definisi terpasang terverifikasi. | Aplikasi tetap `d4ded0a410bfb2514a9634f39565b40f22f54924` tanpa restart. Hak layanan, REST dan worker terverifikasi. Saldo, batch, 6 entri Ledger dan 5 permintaan Reklasifikasi tetap sama, tidak ada yang tertunda. |
| 15 Des 2026 | B · Pilihan batch RTS | [41335ba](https://github.com/tenthdragon/roove-bi/commit/41335ba7fb5bc2da764ed6c6b4d2474fd693a2ea) · Dari 47 retur tertunda, 37 belum punya rincian dan 10 mencakup 21 baris (39 unit). Simulasi aturan lama memilih batch negatif untuk 21 baris, di antaranya 12 sudah kedaluwarsa. Enam tes gagal pada main sebelum perbaikan. | Halaman 2.021 → 2.010 baris. Lulus 251 tes Warehouse (18 baru), 17 tes integritas RTS, pemeriksaan tipe aplikasi dan tes terkait, lint (166 peringatan) dan build. Main dan produksi `b37629246d52390654e876ea3c18fe2ba0188729`, 20.35 WIB, build `d-EJwom6qddqMrx9hermG`, tanpa migrasi. | Saldo akhir negatif tetap ditolak database. Pemilihan manual tidak melewati pengaman server. Review [#133](https://github.com/tenthdragon/roove-bi/pull/133) menemukan perubahan lot lintas pesanan dan pemeriksaan berurutan. Setiap pilihan kini menyimpan kode dan tanggal sendiri. Sepuluh produk diperiksa dalam satu permintaan dan dua kueri untuk satu halaman, di luar transaksi simpan. Review ulang lulus 35 tes dan 16 simulasi. Formulir tiga item terbuka tanpa pilihan otomatis. Peringatan negatif dan pembatasan izin terverifikasi. Antrean 47 tertunda, 63 unit dan 3.388 selesai. Saldo, batch dan 5.445 entri RTS tetap sama. |
| 15 Des 2026 | C · 4B · Tab RTS | [#134](https://github.com/tenthdragon/roove-bi/pull/134) · Halaman 2.010 → 1.140 baris. Review independen lulus 135 tes termasuk 32 tes RTS dan 12 simulasi perbandingan perilaku. | Main dan produksi `2636e5e869335deb25f360df1374fcd8b27dcadb`, 21.01 WIB, build `BtuMPdqz2of0ZTk-dP5si`, tanpa migrasi. Lulus 255 tes Warehouse, 8 tes worker, pemeriksaan tipe, lint (166 peringatan), build dan CI. | Formulir tiga item tanpa pilihan otomatis. Peringatan negatif dan batas izin terverifikasi tanpa menyimpan. Saldo dan batch tetap sama, 47 retur tertunda, 63 unit, 3.388 selesai dan 5.445 entri RTS. Pemeriksaan batch masih di luar transaksi simpan. |
| 15 Des 2026 | C · 5 · Daily Summary | [#135](https://github.com/tenthdragon/roove-bi/pull/135) · Halaman 1.140 → 352 baris, aksi Ledger 4.201 → 3.822 baris. Pembacaan pesanan dan log dipisahkan ke modul internal. Kontrak aksi dan pemeriksaan akses tetap. | Main dan produksi `7668e40fa9b9be24633cd83e1ba60a20a8b071ea`, 21.47 WIB, build `pfVLzR0gIx0IpmpfgMu-A`, tanpa migrasi. Lulus 275 tes Warehouse termasuk 20 tes harian baru, pemeriksaan tipe aplikasi dan tes terkait, lint (163 peringatan) dan build. Tanpa migrasi. | Respons lama tidak menimpa tanggal baru. Antrean gagal menunggu percobaan ulang manual. Laporan gagal tidak menampilkan nol dan perbaikan massal tetap terkunci saat tanggal berubah. Review menemukan Sync bisa dikirim ulang saat kembali ke tanggal semula. Penguncian per workspace dan pesanan dalam halaman aktif serta pembacaan ulang antrean dan log sudah diuji. Review ulang lulus 128 tes dan 6 simulasi. Halaman terakhir yang kosong kembali ke awal. Filter entitas yang tidak tersedia menampilkan semua entitas. Verifikasi tanpa simpan menunjukkan 38 produk, 507 masuk, 12.893 keluar, 15 pesanan bermasalah dan log 291 pesanan untuk 55 produk. Saldo Batch dan Ledger tetap sama. Batas akhir hari pada kueri cadangan lama tetap perlu ditinjau terpisah. |
| 16 Des 2026 | C · 6 · Katalog dan mapping ScaleV | [#136](https://github.com/tenthdragon/roove-bi/pull/136) · Aksi Ledger 3.822 → 2.257 baris. Lima modul internal memisahkan tipe, normalisasi, pembacaan, pemilihan katalog dan tujuan pesanan. Lima fungsi privat tanpa pemanggil dihapus. | Main dan produksi `82f6a18eef17dc3f532158dee7855a6d603413c5`, 04.26 WIB, build `fhjKeO-_oCjcQL1N3scKH`. Review independen lulus. 16 skenario lulus sebelum dan sesudah pemisahan, 291 tes Warehouse lulus. Dalam 256 simulasi tambahan, hasil dan urutan pembacaan sama dengan main. Pemeriksaan tipe, lint (163 peringatan) dan build lulus. Kode hasil kompilasi 59 aksi publik Ledger identik. Tanpa migrasi. | Fungsi lama `warehouse_find_product_for_deduction` memilih satu hasil tanpa parameter workspace atau urutan eksplisit. Audit baca saja tidak menemukan alias produk aktif ganda untuk entitas dan gudang yang sama. Tes memastikan penolakan produk lintas workspace sebelum potongan. Verifikasi 15 Desember tanpa simpan, 38 produk, 507 masuk, 12.893 keluar, 15 pesanan perlu ditinjau, log 291 pesanan dan 55 produk. Saldo Batch dan Ledger serta antrean RTS sama sebelum dan sesudah rilis. Review menemukan paket dengan komponen dilewati bisa dianggap selesai. Ditangani di tahap 7. |
| 16 Des 2026 | C · 7 · Rekonsiliasi | [#137](https://github.com/tenthdragon/roove-bi/pull/137) · Aksi Ledger 2.257 → 1.028 baris. Rekonsiliasi dan pembalikan stok dipisahkan dari dashboard. Paket yang tidak seluruhnya cocok perlu ditinjau. Sync dan Repair tetap memerlukan izin `wh:mapping_sync`. | Main dan produksi `e99205b443ebc2aba51ace2800a14f9806514b22`, 10.40 WIB, build `E3nV5Mm8Yid4gA_fqMYlv`. Review independen dan CI lulus. Sebanyak 307 tes Warehouse, 8 tes sinkronisasi dan 126 tes integritas lulus. [Transaksi rekonsiliasi](supabase/migrations/20261215151500_warehouse_reconcile_scalev_order.sql) tercatat sebagai `20261216033943` dan [validasi penyelesaian RTS](supabase/migrations/20261215235500_warehouse_guard_rts_completion.sql) sebagai `20261216034000`. | Worker dan izin fungsi terverifikasi. Ringkasan 15 Desember tetap 38 produk dan 15 pesanan perlu mapping. RTS tetap 47 tertunda, 63 unit, 3.388 selesai. Beberapa permintaan baca memakai ID aksi versi sebelumnya. Sesi baru berhasil. Tidak ada koreksi stok. |
| 16 Des 2026 | C · 8 · Aksi dan tipe | [#139](https://github.com/tenthdragon/roove-bi/pull/139) · [Ledger](lib/warehouse-ledger-actions.ts) 1.028 → 42 baris. Sebanyak 47 pembungkus diganti ekspor langsung. [Pemotongan](lib/warehouse-deduction-actions.ts) 379 baris dan [verifikasi RTS](lib/warehouse-rts-verification-actions.ts) 386 baris. | Lokal lulus 307 tes awal dan 311 tes akhir. Dua tes baru juga lulus di versi awal. Hasil kompilasi 7 aksi dan 3 fungsi bantu identik. Review independen menemukan pembacaan atribusi lama tanpa batas workspace. Tes lintas workspace mereproduksi masalah lalu lulus setelah filter mapping dan penyaringan relasi produk dan merek. Aksi atribusi keluar dari daftar aksi dashboard. `npm run typecheck:warehouse`, pemeriksaan tipe aplikasi, lint (163 peringatan), build dan [tes daftar aksi](tests/warehouse-action-manifest.mjs) lulus. Tanpa migrasi. | Empat pemanggil aplikasi dan satu impor tipe beralih langsung ke modul masing-masing. Skrip operasional dan impor dinamis tidak memanggil Ledger. Pertahankan 55 nama aksi dan 6 tipe untuk tes dan kompatibilitas cabang lama. [#103](https://github.com/tenthdragon/roove-bi/pull/103) perlu disesuaikan ke modul produk dan vendor. Enam aksi mapping ScaleV lama termasuk atribusi tetap bisa diimpor tetapi tidak lagi terdaftar di build. Pengaturan aktif memakai aksi katalog. Worker tetap privat. |
| 16 Des 2026 | C · 8 · Rilis | [#139](https://github.com/tenthdragon/roove-bi/pull/139) telah ditinjau ulang setelah perbaikan isolasi workspace. Main dan produksi `b61277714811e76f4eaec696cf32a93e7adc4925`, 15.40 WIB, build `413hgME8wMf5xQ2qKH7S0`. | CI dan integritas lulus. Tanpa migrasi. Kedua tabel ringkasan dan antrean 15 Desember cocok sebelum dan sesudah. RTS tetap 48 tertunda, 64 unit dan 3.397 selesai. Katalog aktif dan worker sehat. | Satu permintaan pemeriksaan stok dari tab lama menggunakan ID aksi sebelumnya. Sesi baru berhasil. Monitor masih menunjukkan 22 produk berselisih dan 279 batch negatif. Tidak ada koreksi. |
| 16 Des 2026 | B · Pemrosesan ulang | [Draf #140](https://github.com/tenthdragon/roove-bi/pull/140) · Satu nomor memilih tiga pesanan lintas tanggal pada simulasi versi lama. Kini pencarian memakai hari WIB dan berhenti sebelum rekonsiliasi jika ambigu atau hasilnya terpotong. Skrip CS memerlukan satu `--workspace=SLUG_OR_UUID`, termasuk saat simulasi. | 321 tes Warehouse lulus lokal, termasuk [tujuh skenario skrip](tests/warehouse-cs-backfill.test.ts) dengan layanan tiruan dan tiga skenario antrean. Pemeriksaan tipe aplikasi dan Warehouse, lint, build serta daftar aksi lulus. | Kode penjual di antrean bisa berbeda dari kode bisnis sumber. Hindari menebak identitasnya. Penulisan pesanan, rincian dan rekonsiliasi CS masih terpisah sehingga kegagalan parsial perlu diperiksa sebelum mengulang. Tanpa migrasi atau pemrosesan ulang di produksi. |

Migrasi `20261215020809_warehouse_rts_queue_page.sql` tercatat sebagai `20261215023641`. Tiga halaman menampilkan 25, 25 dan 3 retur unik. ID dan urutan cocok dengan database. Pencarian retur lama berhasil. Bila sinkronisasi mengubah urutan, pilih ulang Pending.

Kedua PR lulus review independen, pemeriksaan tipe, lint dan build. Hak akses fungsi, proses aplikasi, worker dan tampilan Warehouse diperiksa tanpa mengirim transaksi atau mengoreksi saldo produksi.
