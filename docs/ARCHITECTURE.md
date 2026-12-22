# Arsitektur Kirimsu

Dokumen ini merangkum arsitektur, kontrak backend, dan catatan teknis untuk pengembang.
Untuk ringkasan produk dan tautan unduhan, lihat [README](../README.md). Untuk langkah
build dan rilis, lihat [BUILDING.md](BUILDING.md).

## Gambaran

Kirimsu adalah aplikasi Tauri v2 dengan frontend React 19 dan backend Rust.

| Lapisan | Tanggung jawab |
| --- | --- |
| Frontend (`src/`) | Tiga tab — Kirim, Riwayat, Pengaturan — radar perangkat, pemilih berkas, ruang kirim, riwayat, profil, onboarding, splash logo, banner pembaruan, dan popup riwayat. |
| Backend (`src-tauri/src/`) | SQLite lokal, penemuan perangkat UDP, server penerima dan pengiriman TCP, grup kirim, event ke webview, integrasi tray/auto-start/context menu Windows, serta pemeriksa pembaruan GitHub Releases. |
| Shell Tauri | Jendela desktop, jendela popup riwayat, dialog berkas, opener, dan Android foreground service. |

Frontend tidak memuat sumber daya dari luar (tanpa CDN, webfont, atau gambar eksternal).
Seluruh aset dibundel di dalam aplikasi.

## Data lokal

| Mode | Lokasi data |
| --- | --- |
| Windows | `%APPDATA%\com.kirimsu.app\` |
| Windows portable | `<folder exe>\data\` (aktif bila ada `portable.txt` di samping exe) |
| Android | Direktori data privat aplikasi |

Berkas yang diterima secara bawaan disimpan di `Downloads\Kirimsu\` (Windows) dan
`Download/Kirimsu` (Android, dengan fallback ke penyimpanan app-specific bila izin
belum diberikan). Data Android lama ikut dimigrasikan best-effort.

Basis data selalu bernama `shareit-lite.db` dan berisi tabel `config`,
`trusted_devices`, dan `transfers`. Tidak ada server, analitik, atau pengiriman data
ke pihak ketiga.

## Command Tauri

Ada **38 command** yang terdaftar di `src-tauri/src/lib.rs`.

| Kelompok | Command |
| --- | --- |
| Konfigurasi dan info | `get_config`, `save_config`, `get_network_info`, `get_app_info`, `get_process_token` |
| Perangkat tepercaya | `add_trusted_device`, `list_trusted_devices`, `delete_trusted_device` |
| Penemuan dan penerima | `start_discovery`, `stop_discovery`, `probe_peer`, `refresh_discovery`, `start_receiver`, `stop_receiver`, `get_receiver_port`, `ping_peer` |
| Transfer | `send_file`, `cache_file_bytes`, `cancel_transfer`, `list_transfers`, `clear_transfers`, `reveal_in_explorer`, `ensure_save_dir` |
| Grup kirim | `get_group`, `create_group`, `update_group`, `close_group`, `add_group_member`, `remove_group_member`, `list_group_join_requests`, `respond_group_join`, `request_group_join` |
| Desktop dan pembaruan | `open_history_popup`, `close_history_popup`, `open_main_window`, `take_launch_share`, `check_for_update`, `install_update` |

Peristiwa backend ke UI (Tauri Events): `peer-found`, `group-found`,
`group-join-request`, `transfer-progress`, `transfer-received`, `share-request`
(path dari context menu Windows), `always-receive-changed`, dan `update-status`
(`downloading`/`installing` untuk pembaruan Windows).

## Penemuan dan transfer

- **Penemuan:** UDP port `53317`, dengan port cadangan `54317`–`57317` bila port
  utama sudah dipakai. Paket discover dikirim ke directed broadcast `/24`, gateway,
  dan broadcast global dari setiap antarmuka jaringan.
- **Fallback AP isolation:** selain broadcast, discover dikirim unicast ke peer yang
  pernah terlihat dan perangkat tepercaya tersimpan. Pengguna juga dapat menghubungi
  IP tertentu secara manual lewat kolom IP di tab Kirim (`probe_peer`).
- **Transfer:** TCP port penerima default `53318`, dengan port acak sebagai fallback
  bila port tersebut bentrok. Setiap berkas dikirim dengan header JSON satu baris
  diikuti byte berkas; progress dan pembatalan dipancarkan lewat event.
- **Grup kirim:** dibuat otomatis saat lebih dari tiga perangkat dipilih. Grup
  diumumkan lewat discovery dan dapat diikuti perangkat lain melalui permintaan
  bergabung; kapasitas maksimum 32 anggota.

## Android

- `minSdk 24` (Android 7.0), `targetSdk 37`.
- Izin runtime diminta otomatis sekali pada peluncuran pertama: `NEARBY_WIFI_DEVICES`,
  `POST_NOTIFICATIONS`, `ACCESS_LOCAL_NETWORK` (Android 17+), akses semua file, dan
  izin pemasangan aplikasi dari sumber ini. Tombol izin manual di Pengaturan dihapus.
- Foreground service `KirimsuService` memakai channel notifikasi
  `IMPORTANCE_MIN`; notifikasi tetap terlihat di daftar notifikasi sunyi dan
  chip ikon kecil di status bar adalah bawaan Android 12+.
- Service tetap hidup setelah aplikasi dihapus dari Recents
  (`stopWithTask=false`). WifiLock dan WakeLock ditahan selama transfer aktif.
- Kirimsu terdaftar sebagai target share sheet (`ACTION_SEND`/`ACTION_SEND_MULTIPLE`);
  berkas dari aplikasi lain disalin ke cache lalu diteruskan ke frontend untuk
  langsung masuk mode pindai.
- Berkas yang diterima di-scan lewat `MediaScannerConnection` agar muncul di
  Galeri/Files. APK yang diterima dibuka dengan FileProvider dan MIME installer.
- Ikon bagikan di header membagikan APK aplikasi (via FileProvider).
- Splash system Android 12+ memakai ikon transparan + latar cream agar menyatu
  dengan SplashScreen React (hanya satu loading).
- Pembaruan Android diunduh di dalam aplikasi lewat `startApkUpdate` (bridge
  native, streaming ke cache) lalu installer dibuka via FileProvider; status
  dikirim ke frontend lewat `window.__kirimsuUpdateEvent`.
- Tidak ada toast overlay di dalam aplikasi; kegagalan penting tampil sebagai
  banner inline di konten.

## Desktop Windows

- **Tray**: menu `Buka Kirimsu`, `Selalu Terima`, `Riwayat`, dan `Keluar`; klik kiri
  membuka jendela utama. Menutup jendela utama menyembunyikannya ke tray.
- **Selalu Terima**: toggle tray menyimpan `receiveEnabled` dan menyalakan/mematikan
  server penerima; saat aktif receiver juga dinyalakan otomatis ketika startup.
- **Auto-start**: build rilis mendaftarkan `HKCU\...\Run\Kirimsu` dengan argumen
  `--minimized`; aplikasi mulai tersembunyi di tray setelah Windows menyala.
- **Context menu Explorer**: `Kirim dengan Kirimsu` pada berkas/folder menjalankan
  `--share "%1"`. Single-instance mutex meneruskan path ke instance utama lewat
  `%TEMP%\kirimsu-share-request.txt`, lalu frontend masuk ke mode pindai.
- **Popup riwayat**: jendela `history-popup` (390×560) dibuka dari tray, memuat
  `index.html?popup=history`, dengan tombol kembali ke aplikasi utama dan tutup.
- **Pembaruan**: `check_for_update` memeriksa GitHub Releases lewat `curl`,
  membandingkan versi numerik, dan memilih aset sesuai platform
  (`Kirimsu-Setup-Windows-x64.exe` atau `Kirimsu-Android-arm64.apk`);
  `install_update` mengunduh installer resmi ke folder temp lalu menjalankannya
  senyap (`/S`) dan keluar. Di Android/desktop lain tautan rilis/APK dibuka di
  browser untuk dipasang pengguna.

## Keamanan frontend

CSP di `src-tauri/tauri.conf.json` dipasang ketat:

- `default-src 'self'`, `script-src 'self'`, `object-src 'none'`,
  `base-uri 'self'`, `frame-ancestors 'none'`
- `img-src 'self' asset: http://asset.localhost data: blob:`
- `font-src 'self' data:`
- Pengecualian yang disengaja: `style-src 'unsafe-inline'` untuk gaya inline
  React/Tailwind, serta `ws://localhost:1420` dan `http://localhost:1420` pada
  `connect-src` untuk HMR saat `tauri dev`.

Bila kelak menambahkan sumber daya eksternal, longgarkan CSP seperlunya. Jangan
mengembalikannya ke `null` (CSP nonaktif).

## Identifier aplikasi

Identifier saat ini **`com.kirimsu.app`**, dipakai di `src-tauri/tauri.conf.json`
dan sebagai `applicationId`/`namespace` Android. Sebelumnya `com.shareitlite.app`.

Pergantian nama dilakukan saat versi 0.1.0. Konsekuensinya, instalasi lama tidak
membawa data lamanya:

- Windows: data lama di `%APPDATA%\com.shareitlite.app` tidak dibaca.
- Android: data APK lama tidak terbawa; pengguna perlu memasang ulang.

Mode portable tidak terpengaruh karena data disimpan relatif terhadap exe dan nama
basis data tetap `shareit-lite.db`.

## Struktur

```text
kirimsu/
├─ .github/workflows/       # Deploy landing page ke GitHub Pages
├─ docs/                    # Arsitektur dan panduan build
├─ landing/                 # Landing page statis (tanpa dependensi)
├─ src/                     # Frontend React
│  ├─ main.tsx, App.tsx     # Titik masuk, popup riwayat, dan layout tab
│  ├─ api.ts, types.ts      # Kontrak Tauri (invoke + event)
│  └─ components/           # Kirim, Riwayat, Pengaturan, radar, UI, splash,
│                           # onboarding, banner pembaruan
└─ src-tauri/
   ├─ tauri.conf.json       # Konfigurasi Tauri, CSP, bundle
   ├─ capabilities/         # Izin plugin Tauri (main + history-popup)
   ├─ icons/                # Ikon aplikasi
   ├─ gen/android/          # Proyek Android kustom (source saja; build dll. diabaikan)
   └─ src/
      ├─ lib.rs, main.rs    # Bootstrap dan registrasi command
      ├─ commands.rs        # Implementasi Tauri Command
      ├─ desktop.rs         # Tray, auto-start, single instance, context menu (Windows)
      ├─ update.rs          # Cek & pasang pembaruan GitHub Releases
      ├─ state.rs, db.rs    # State aplikasi dan SQLite
      ├─ discovery.rs       # Penemuan perangkat dan grup (UDP)
      └─ transfer.rs        # Kirim/terima berkas (TCP)
```

## Catatan historis: terjemahan kontrak SHAREit

Kirimsu dibangun dari nol berdasarkan analisis artefak SHAREit 5.1.0.7, dengan
arsitektur yang lebih ringan. Artefak aslinya bukan Electron: ia Flutter (Dart)
dengan host native C++ dan dua Flutter MethodChannel. Kontrak-kontrak pentingnya
diterjemahkan ke command Tauri di atas.

| Kontrak asli (Flutter/native) | Padanan di Kirimsu |
| --- | --- |
| `business` → `addTrustedDevice` / `queryTrustedDevice` | Command perangkat tepercaya dan tabel SQLite `trusted_devices`. Saat ini baru tersedia di backend; belum ada panel UI pengelola perangkat tepercaya dan alur transfer belum membacanya. Field `autoAcceptTrusted` tersimpan tetapi belum diekspos di UI. |
| Dialog `alert`/`confirm`/`input`, `showSettings` | UI React dan panel modern. |
| `shell.showOpenFileDialog` / `showSaveFileDialog` / `showBrowseFolderDialog` | `@tauri-apps/plugin-dialog` (`open`) dan drag-and-drop Tauri. |
| `shell.regReadKey` / `WriteKey` / `DeleteKey` | Penyimpanan konfigurasi lokal SQLite, tanpa registry. |
| `shell.execute`, `explorer.exe /select` | `reveal_in_explorer` dengan validasi path. |
| `installService` / `startService` → `SHAREitService` | `start_receiver` / `stop_receiver` sebagai server penerima lokal, tanpa Windows Service. |
| `verifyUpgradeConfig` (cloud RSA) | Ditiadakan sesuai aturan offline-first; tidak ada cek cloud. |
| `createTorrentWindow`, pemutar FFmpeg, hotspot | Ditiadakan karena di luar inti berbagi berkas; hotspot diganti info jaringan lokal. |
| Transfer Dart `package:transfer/socket/*` | Discovery UDP dan transfer TCP dengan header JSON. |
| DB Dart `shareit.db` + native `Buddy.db`/`beyla.db` | Satu SQLite lokal `shareit-lite.db` dengan tabel `config`, `trusted_devices`, dan `transfers`. |
