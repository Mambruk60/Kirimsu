<p align="center">
  <img src="src-tauri/icons/icon.png" width="112" height="112" alt="Ikon Kirimsu" />
</p>

<h1 align="center">Kirimsu</h1>

<p align="center">
  <strong>Kirim berkas ke perangkat sekitar tanpa internet, tanpa pairing.</strong><br />
  Aplikasi berbagi berkas di jaringan lokal untuk Windows dan Android.
</p>

<p align="center">
  <a href="https://github.com/Mambruk60/Kirimsu/releases/latest">
    <img src="https://img.shields.io/github/v/release/Mambruk60/Kirimsu?style=for-the-badge&label=rilis&color=2073d8" alt="Rilis terbaru" />
  </a>
  <a href="https://github.com/Mambruk60/Kirimsu/releases">
    <img src="https://img.shields.io/github/downloads/Mambruk60/Kirimsu/total?style=for-the-badge&label=unduhan&color=2073d8" alt="Total unduhan" />
  </a>
  <a href="https://mambruk60.github.io/Kirimsu/">
    <img src="https://img.shields.io/badge/website-GitHub%20Pages-2073d8?style=for-the-badge&logo=githubpages&logoColor=white" alt="Website Kirimsu" />
  </a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Windows-x64-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows x64" />
  <img src="https://img.shields.io/badge/Android-7.0%2B%20arm64-3DDC84?style=flat-square&logo=android&logoColor=white" alt="Android 7.0+ arm64" />
  <img src="https://img.shields.io/badge/offline-first-2ea44f?style=flat-square" alt="Offline-first" />
</p>

**Kirimsu** memindahkan dokumen, foto, dan video antar perangkat di Wi-Fi atau LAN yang sama. Berkas berpindah langsung antar perangkat, tanpa cloud, akun, atau telemetri. Aplikasi tetap bekerja saat internet mati.

## Unduh

Versi terbaru: **[v0.1.0](https://github.com/Mambruk60/Kirimsu/releases/tag/v0.1.0)** · [semua rilis dan paket](https://github.com/Mambruk60/Kirimsu/releases)

| Platform | Paket | Ukuran | Unduh |
| --- | --- | ---: | --- |
| Windows x64 | Installer NSIS | 1,9 MB | [Kirimsu-Setup-Windows-x64.exe](https://github.com/Mambruk60/Kirimsu/releases/latest/download/Kirimsu-Setup-Windows-x64.exe) |
| Windows x64 | Installer MSI | 2,6 MB | [Kirimsu-Windows-x64.msi](https://github.com/Mambruk60/Kirimsu/releases/latest/download/Kirimsu-Windows-x64.msi) |
| Windows x64 | Portable ZIP | 2,3 MB | [Kirimsu-Portable-Windows-x64.zip](https://github.com/Mambruk60/Kirimsu/releases/latest/download/Kirimsu-Portable-Windows-x64.zip) |
| Android 7.0+ arm64 | APK untuk perangkat fisik | 7,4 MB | [Kirimsu-Android-arm64.apk](https://github.com/Mambruk60/Kirimsu/releases/latest/download/Kirimsu-Android-arm64.apk) |
| Android x86_64 | APK untuk emulator | 7,8 MB | [Kirimsu-Android-x86_64.apk](https://github.com/Mambruk60/Kirimsu/releases/latest/download/Kirimsu-Android-x86_64.apk) |

Checksum SHA-256 untuk semua paket: [SHA256SUMS.txt](https://github.com/Mambruk60/Kirimsu/releases/latest/download/SHA256SUMS.txt).

<details>
<summary><strong>Catatan pemasangan</strong></summary>

- Windows memerlukan WebView2; Windows 10/11 umumnya sudah menyertakannya.
- Installer belum ditandatangani dengan sertifikat code-signing komersial. Jika SmartScreen muncul, pilih **More info → Run anyway**.
- APK ditandatangani dengan kunci rilis Kirimsu. Android akan meminta izin memasang aplikasi dari sumber ini; aktifkan izin tersebut untuk melanjutkan.
- Paket `arm64` untuk HP/tablet Android. Paket `x86_64` hanya untuk emulator.
- Mode portable menyimpan data di `<folder exe>\data\`; hapus folder itu untuk mengembalikan aplikasi ke kondisi awal.

</details>

## Fitur

- **Radar perangkat di sekitar** — temukan Kirimsu lain di LAN lewat UDP, tanpa server pusat; avatar beranimasi saat memindai.
- **Tanpa pairing** — pilih perangkat tujuan, pilih berkas, kirim.
- **Grup kirim** — kirim satu berkas ke beberapa perangkat sekaligus, hingga 32 anggota.
- **Riwayat transfer** — catatan pengiriman dan penerimaan tersimpan lokal; ikon berbeda per tipe berkas, bisa dibuka atau dipantau dari dock progres mengambang.
- **Berbagi dari aplikasi lain** — Kirimsu muncul di share sheet Android dan menu kanan Explorer Windows (`Kirim dengan Kirimsu`) dan langsung masuk mode pindai.
- **Windows & Android** — kedua platform dapat saling mengirim berkas; berkas diterima muncul di Galeri/Files Android dan tersimpan di `Downloads\Kirimsu` pada Windows.
- **Berjalan di latar belakang (Windows)** — tray icon dengan menu Selalu Terima, Riwayat, buka aplikasi, keluar, serta auto-start saat Windows menyala.
- **Pembaruan otomatis** — cek rilis GitHub terbaru saat aplikasi dibuka, dengan tombol perbarui satu klik di Windows.
- **Offline-first** — tanpa internet, tanpa akun, tanpa cloud, tanpa telemetri.
- **Profil ringkas** — onboarding nama & avatar saat pertama kali, avatar dapat diganti lewat popup di Pengaturan.

## Cara kerja

1. Jalankan Kirimsu di kedua perangkat dan sambungkan ke jaringan Wi-Fi/LAN yang sama.
2. Pindai perangkat; radar menampilkan Kirimsu lain di jaringan.
3. Pilih perangkat tujuan dan berkas, lalu kirim. Berkas diterima di folder yang dipilih penerima.

## Privasi

Kirimsu tidak mengirim data ke server mana pun. Tidak ada analitik, iklan, atau akun. Semua data aplikasi tersimpan lokal:

- Windows: `%APPDATA%\com.kirimsu.app\`
- Windows portable: `<folder exe>\data\`
- Android: direktori data privat aplikasi
- Berkas diterima: `Downloads\Kirimsu\` (Windows) atau `Download/Kirimsu` (Android)

Berkas hanya berpindah langsung antar perangkat di jaringan lokal yang dipilih pengguna.

## Teknologi

| Lapisan | Teknologi |
| --- | --- |
| Desktop dan mobile shell | Tauri v2 |
| Backend | Rust, SQLite, UDP discovery, TCP transfer |
| Frontend | React 19, TypeScript, Tailwind CSS 3, Vite 6 |
| Platform | Windows x64 (WebView2), Android 7.0+ (minSdk 24) |

Detail arsitektur, kontrak command, dan catatan keamanan ada di [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Panduan build lengkap ada di [docs/BUILDING.md](docs/BUILDING.md).

## Pengembangan

Prasyarat: Node.js 18+, Rust stable (MSVC di Windows), dan WebView2.

```bash
npm install
npm run tauri dev        # mode pengembangan
npm run tauri build      # installer dan aplikasi release
```

Untuk build portable, APK Android, penandatanganan, dan alur rilis, lihat [docs/BUILDING.md](docs/BUILDING.md).

## Struktur

```text
kirimsu/
├─ .github/workflows/    # Deploy landing page ke GitHub Pages
├─ docs/                 # Arsitektur dan panduan build
├─ landing/              # Landing page statis (GitHub Pages)
├─ src/                  # Frontend React 19
├─ src-tauri/            # Backend Tauri/Rust, ikon, konfigurasi
├─ index.html            # Entry Vite
├─ package.json
└─ ...
```

## Tautan

- Website: <https://mambruk60.github.io/Kirimsu/>
- Rilis dan paket: <https://github.com/Mambruk60/Kirimsu/releases>
- Masalah/bug: <https://github.com/Mambruk60/Kirimsu/issues>

## Kredit

Dikembangkan oleh **Naonao**. © 2026 Naonao.
