# Uji integritas Warehouse

Jalankan dari root repositori dengan Node 22, dependensi dari lockfile, Docker lokal, image `postgres:17` dan `public.ecr.aws/supabase/postgrest:v14.3` yang sudah tersedia.

```sh
node --import tsx --test tests/warehouse-integrity/reclass.test.ts
node --import tsx --test tests/warehouse-integrity/rts.test.ts
```

Kedua perintah **mengembalikan status gagal jika stok tidak konsisten**. Keduanya dijalankan terpisah dari `npm run test:warehouse` dan belum menjadi syarat CI. Setelah perbaikan masing-masing, jalankan ulang semua kasus dan sertakan sebagai tes regresi wajib.

Setiap paket membuat dua kontainer sementara dengan API pada port acak di loopback. Pengujian menjalankan aksi server yang sama melalui PostgREST ke PostgreSQL dengan dua workspace sintetis. Login web, pengecekan izin dashboard dan pengiriman pesan diganti oleh harness. Pemetaan pengguna Telegram, keanggotaan dan izin peran memakai tabel uji. Tidak ada koneksi ke database aplikasi. Skema minimal memuat trigger saldo berjalan dari migrasi 20261214120408. Cakupannya tidak termasuk seluruh kebijakan RLS, constraint dan trigger produksi.

## Cara membaca hasil

Titik awal batch produk A dan B adalah 10 dan 0. Workspace kedua memiliki 40 unit. Ledger keluaran hanya memuat mutasi baru, masing-masing berupa ID produk, kuantitas bertanda dan pelaku. Permintaan reklasifikasi dan retur sama-sama bernilai 2 unit. Untuk menguji transaksi yang tumpang tindih, sesi terpisah menahan kunci pada baris status sampai dua koneksi menunggu kunci. Untuk kegagalan sebagian, trigger sementara menggagalkan penulisan tertentu, lalu dilepas sebelum percobaan ulang.

Pada `d21394b`, 6 kontrol lulus dan 7 pemeriksaan integritas gagal. Angka batch akhir saat permintaan berbarengan bisa berubah menurut waktu penulisan. Kriteria uji selalu satu dampak stok per permintaan.

| Skenario | Hasil observasi |
|---|---|
| Persetujuan bersamaan lewat web dan Telegram | Dua respons sukses, dua pasang OUT/IN, status hanya menyimpan satu pelaku. |
| Reklasifikasi gagal pada status | Status masih requested setelah satu pasang mutasi. Pengulangan menghasilkan batch 6 dan 4, seharusnya 8 dan 2. |
| Reklasifikasi gagal pada IN | Kedua batch berubah dan hanya OUT tercatat. Pengulangan menghasilkan dua OUT dan satu IN. |
| RTS bersamaan | Dua respons sukses dan dua penerimaan. Item menunjukkan 2 meskipun Ledger bertambah 4. |
| RTS gagal pada Ledger | Batch menjadi 12 tanpa penerimaan. Pengulangan menghasilkan 14 dengan penerimaan Ledger 2. |
| RTS gagal pada item atau status | Penerimaan pertama sudah tercatat saat status masih pending. Pengulangan menghasilkan batch 14 dan penerimaan Ledger 4. |

Kontrol mencakup penolakan izin dan workspace lain, pengulangan setelah status final, identitas pelaku, serta RTS produk sama dan penguraian. Hasil ini menunjukkan jalur kegagalan yang bisa diulang secara lokal. Dibutuhkan pemeriksaan terpisah untuk mengaitkannya dengan transaksi produksi.
