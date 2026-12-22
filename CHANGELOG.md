# Changelog

Semua perubahan penting Kirimsu dicatat di sini.

## [0.2.1] - 2026-12-22

### Pembaruan aplikasi

- Banner pembaruan menampilkan fase **Mengunduh… / Memasang… / Siap dipasang / Coba lagi**; tombol dinonaktifkan selama proses berjalan dan klik ganda dicegah.
- Windows mengirim event status `update-status` (`downloading`, `installing`) dari backend.
- Android mengunduh APK pembaruan langsung di dalam aplikasi lewat bridge native (streaming ke cache, redirect HTTPS, validasi URL resmi), lalu membuka installer via FileProvider tanpa membuka browser.
- Splash system Android 12+ dibuat transparan dengan latar cream sehingga tidak ada lagi dua lapisan loading (ikon besar lalu ikon kecil); yang terlihat hanya logo animasi aplikasi.

### Stabilitas

- Status transfer dipusatkan di `src/lib/transferStatus.ts` (`queued | sending | completed | failed | cancelled`); `App.tsx` dan `ui.tsx` memakai normalisasi yang sama.
- Reset sesi ruang kirim memakai token proses dari backend (`get_process_token`): sesi tetap bertahan saat tray/reload WebView dan dimulai baru setelah proses benar-benar ditutup, termasuk di WebView2.
- `ensureReceiverRunning` idempoten (ref + promise in-flight) dipakai di startup, ruang kirim, dan grup.
- `receiveEnabled` tidak pernah disimpan otomatis oleh pemindaian atau grup; hanya toggle eksplisit pengguna.

## [0.2.0] - 2026-12-21

### Tampilan dan pengalaman

- Splash screen logo Kirimsu beranimasi saat aplikasi dibuka (hanya logo, tanpa elemen tambahan).
- Onboarding profil saat pertama kali: pilih avatar dan isi nama perangkat sebelum mulai.
- Profil di Pengaturan dibuat ringkas: avatar (ketuk untuk membuka popup pemilih avatar) + kolom nama + tombol simpan.
- ID Mesin dihapus dari UI; tombol "Izin Aplikasi" manual dihapus (izin diminta otomatis pada peluncuran pertama).
- Kartu Server Penerima diringkas menjadi judul dan sakelar saja.
- Tombol "Pindai perangkat" berada di tengah saat belum memindai, lalu pindah ke atas ketika pemindaian dimulai; teks panduan panjang di bawah radar dihapus.
- Notifikasi toast mengambang dihapus; galat penting tampil sebagai banner inline yang bisa ditutup.
- Ikon tiap tipe berkas berbeda (gambar, video, audio, PDF, dokumen, spreadsheet, presentasi, arsip, APK, kode, lainnya).
- Avatar di radar beranimasi dengan gaya berbeda per avatar saat memindai.
- Tombol bagikan aplikasi Kirimsu di header (membagikan APK di Android, membuka halaman rilis di desktop).

### Android

- Kirimsu muncul di share sheet (`ACTION_SEND`/`ACTION_SEND_MULTIPLE`); berkas dari aplikasi lain langsung masuk daftar kirim dan memulai mode pindai.
- Berkas yang diterima di-scan ke MediaStore agar muncul di Galeri/Files.
- APK yang diterima dapat dibuka lewat FileProvider dan MIME installer; izin "Instal aplikasi tidak dikenal" diminta saat diperlukan.
- Izin `ACCESS_LOCAL_NETWORK` untuk Android 17 (targetSdk 37) ditambahkan dan diminta saat peluncuran pertama.
- Source proyek Android kustom (`src-tauri/gen/android`) diikutkan ke Git; keystore, jniLibs, dan build output tetap diabaikan.

### Windows

- Folder terima default pindah ke `Downloads\Kirimsu` (path kustom pengguna dipertahankan).
- Tray icon dengan menu **Buka Kirimsu**, **Selalu Terima**, **Riwayat**, dan **Keluar**; menutup jendela menyembunyikannya ke tray.
- Receiver otomatis menyala saat startup bila "Selalu Terima" aktif; auto-start Windows memakai argumen `--minimized`.
- Menu kanan Explorer **Kirim dengan Kirimsu** untuk berkas/folder; single-instance meneruskan path ke jendela utama dan langsung masuk mode pindai.
- Jendela popup riwayat ringkas (390×560) dengan tombol kembali ke aplikasi utama dan tutup.
- Pemeriksaan pembaruan otomatis ke GitHub Releases dan pemasangan installer senyap satu klik di Windows.

### Lintas platform

- Setiap berkas yang sedang dikirim/diterima di ruang kirim punya tombol batal berupa ikon X di bubble berkas; pengguna dapat membatalkan transfer per berkas tanpa panel mengambang.
- Versi aplikasi dinaikkan ke 0.2.0.

## [0.1.0] — 2026-12-18

- Rilis awal publik: Kirimsu untuk Windows (NSIS, MSI, portable) dan Android (arm64, x86_64).
- Radar perangkat LAN, transfer langsung tanpa internet, grup kirim, riwayat lokal, dan landing page GitHub Pages.
