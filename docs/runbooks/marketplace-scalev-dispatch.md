# Pengiriman Marketplace Intake ke ScaleV

Draf ini hanya mencakup pengiriman lewat Marketplace Intake. Unggahan langsung, proses manual di ScaleV dan integrasi lain belum memakai pengaman ini. Hindari pengiriman lewat jalur lain untuk pesanan yang ditahan.

## Sebelum aktivasi

1. Tinjau migrasi `20261217150500_marketplace_scalev_dispatch.sql`, hak akses dan hasil uji PostgreSQL. Pastikan ID eksternal stabil dalam satu workspace dan bisnis. Periksa riwayat yang tidak tercatat di aplikasi secara terpisah.
2. Setelah mendapat izin rilis, hentikan sementara permintaan baru ke `/api/marketplace-intake/scalev-send` dan tunggu semua permintaan versi lama selesai. Catat pesanan dengan hasil yang belum jelas. Tahan aktivasi jika riwayat tersebut belum dapat dipastikan. Jangan jalankan dua versi pengirim bersamaan.
3. Terapkan hanya migrasi tersebut, lalu aktifkan aplikasi baru. Pastikan fungsi tersedia untuk backend dan tidak bisa dipanggil oleh pengguna biasa. Pastikan halaman owner menampilkan jumlah ditahan dan siap kirim sesuai riwayat. Gunakan pemeriksaan baca saja di produksi.
4. Buka pengiriman setelah semua proses memakai versi baru dan halaman lama dimuat ulang. Untuk rollback, tutup pengiriman lebih dulu dan tetap tutup pada versi lama. Pertahankan tabel, fungsi dan riwayat reservasi.

## Saat ada pesanan ditahan

- Cocokkan workspace, bisnis, ID eksternal dan waktu percobaan dengan riwayat impor serta detail pesanan di ScaleV. Penerimaan berkas belum membuktikan semua baris selesai diimpor.
- Status `pending` dan `uncertain` mencakup respons hilang atau pencatatan belum selesai. Status `accepted` menandakan unggahan diterima. Semua tetap ditahan, termasuk bila tanggal kirim atau batch berubah.
- Status `legacy` mencakup seluruh anggota batch lama yang menunjukkan jejak pengiriman karena bukti per pesanan tidak lengkap. Pesanan baru yang tidak tumpang tindih dapat dikirim terpisah.
- Tidak ada pelepasan otomatis. Jika bukti belum lengkap, jangan kirim ulang. Jika terbukti belum terkirim, dokumentasikan bukti dan minta peninjauan pemulihan khusus. Jangan hapus reservasi, ubah ID atau koreksi stok untuk membuka pengiriman.
