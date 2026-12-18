# Kirimsu

Aplikasi berbagi file antar perangkat di jaringan lokal — dibangun ulang
dari nol berdasarkan blueprint investigasi artefak SHAREit 5.1.0.7
(`../BLUEPRINT-SHAREit-5-1-0-7.md`), dengan arsitektur yang lebih ringan.
Nama proyek dan folder lama adalah **SHAREit Lite** (`shareit-lite/`);
nama produk sekarang **Kirimsu**.

- **Backend:** Tauri v2 (Rust) — SQLite lokal, discovery UDP LAN, transfer TCP.
- **Frontend:** React 19 + Tailwind CSS 3 — palet pastel sage green / warm earth.
- **Offline-first:** 100% lokal. Tanpa telemetri, tanpa cloud, tanpa akun.
  Jaringan hanya dipakai untuk komunikasi langsung antar perangkat di LAN
  yang dipilih pengguna sendiri.
- **UI:** tiga tab — **Kirim** (radar penemuan perangkat, pilih berkas,
  ruang kirim bergaya chat, grup kirim), **Riwayat** (daftar transfer),
  dan **Pengaturan** (profil + avatar, folder penyimpanan, penerima).
  Bila lebih dari 3 perangkat dipilih, backend membuat grup kirim
  (maksimum 32 anggota) yang diumumkan lewat discovery dan dapat digabung
  perangkat lain melalui permintaan bergabung.

## Menjalankan

Prasyarat: Node.js 18+, Rust (stable, MSVC di Windows), WebView2 (umumnya
sudah terpasang di Windows 10/11).

```bash
npm install
npm run tauri dev        # mode pengembangan
npm run tauri build      # build installer/portable release
```

### Windows portable

Build tanpa installer: `npm run tauri build -- --no-bundle`, lalu salin
`src-tauri/target/release/shareit-lite.exe` — ganti namanya menjadi
`Kirimsu.exe` untuk distribusi — dan tambahkan berkas kosong
`portable.txt` di sampingnya. Selama `portable.txt` ada, seluruh data
(database, folder terima, profil WebView2) disimpan di
`<folder exe>\data` sehingga bisa dibawa pindah tanpa instalasi.

Paket distribusi `portable/Kirimsu-Portable.zip` hanya berisi
`Kirimsu.exe` + `portable.txt` (tanpa folder `data/`); folder
`portable/Kirimsu-Portable/` di repo ini adalah salinan kerja yang
`data/`-nya berisi basis data dan berkas hasil terima lokal.

### Android (APK)

Prasyarat: Android SDK + NDK, JDK 17/21, target Rust Android
(`rustup target add aarch64-linux-android x86_64-linux-android`), dan
`cargo install cargo-ndk`.

```powershell
$env:JAVA_HOME="C:\tools\jdk-21"
$env:ANDROID_HOME="$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_NDK_HOME="$env:ANDROID_HOME\ndk\28.2.13676358"
npm run tauri android build -- --debug --target aarch64   # APK HP Android (arm64)
npm run tauri android build -- --debug --target x86_64    # APK emulator (x86_64)
```

Hasil build ada di
`src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`.
Namanya memang "universal", tetapi isinya hanya satu ABI sesuai
`--target` yang diberikan (periksa dengan `tar -tf <apk> | Select-String ^lib/`).
Salinan distribusi di folder `android/`:

- `Kirimsu-hp-arm64-debug.apk` — build `aarch64` untuk HP asli.
- `Kirimsu-debug.apk` — build `x86_64` untuk emulator.

Catatan: pada mesin ini `dl.google.com` dan Maven Central diblokir, sehingga
`src-tauri/gen/android/build.gradle.kts` (generated) menambahkan mirror
`maven.aliyun.com`. Jika jaringan Maven normal, mirror itu boleh dihapus.
Di Android, tombol "Tampilkan di Explorer" diganti pesan lokasi folder data
aplikasi karena file manager OS tidak tersedia untuknya.

### Identifier aplikasi

Identifier sekarang **`com.kirimsu.app`** (di `src-tauri/tauri.conf.json`
dan Android `applicationId`/`namespace`). Sebelumnya `com.shareitlite.app`;
pergantian nama itu disengaja dilakukan saat versi 0.1.0, dengan konsekuensi:
instalasi lama (data di `%APPDATA%\com.shareitlite.app` di Windows, data APK
lama di Android) **tidak terbawa** — pengguna perlu memasang ulang. Data
mode portable tidak terpengaruh karena disimpan relatif terhadap exe dan
nama berkas basis data tetap `shareit-lite.db`.

## Alur yang sama, kontrak yang diterjemahkan

Artefak asli bukan Electron: ia Flutter (Dart) + host native C++ dengan dua
Flutter MethodChannel. Setiap kontraknya diterjemahkan menjadi Tauri Command
(**29 command** terdaftar di `src-tauri/src/lib.rs`):

| Kelompok | Command |
|---|---|
| Konfigurasi & info | `get_config`, `save_config`, `get_network_info`, `get_app_info` |
| Perangkat tepercaya (backend) | `add_trusted_device`, `list_trusted_devices`, `delete_trusted_device` |
| Penemuan & penerima | `start_discovery`, `stop_discovery`, `probe_peer`, `start_receiver`, `stop_receiver`, `get_receiver_port` |
| Transfer | `send_file`, `cache_file_bytes`, `cancel_transfer`, `list_transfers`, `clear_transfers`, `reveal_in_explorer`, `ensure_save_dir` |
| Grup kirim | `get_group`, `create_group`, `update_group`, `close_group`, `add_group_member`, `remove_group_member`, `list_group_join_requests`, `respond_group_join`, `request_group_join` |

Pemetaan kontrak asli ke padanan di Kirimsu:

| Kontrak asli (Flutter/native) | Padanan di Kirimsu |
|---|---|
| `business` → `addTrustedDevice` / `queryTrustedDevice` | Command di atas (SQLite `trusted_devices`). **Catatan:** saat ini hanya backend + tabelnya yang ada; belum ada panel UI pengelola perangkat tepercaya dan belum dibaca alur transfer — field konfigurasi `autoAcceptTrusted` tersimpan tetapi belum diekspos UI. |
| dialog `alert/confirm/input`, `showSettings/…` | UI React itu sendiri (panel modern) |
| `shell.showOpenFileDialog` / `showSaveFileDialog` / `showBrowseFolderDialog` | `@tauri-apps/plugin-dialog` (`open`) + drag-and-drop Tauri |
| `shell.regReadKey/WriteKey/DeleteKey` (registry) | Penyimpanan konfigurasi lokal SQLite (tanpa registry) |
| `shell.execute`, `explorer.exe /select` | `reveal_in_explorer` (path harus ada) |
| `installService/startService` → `SHAREitService` | `start_receiver`/`stop_receiver` (server penerima lokal; tanpa Windows Service) |
| `verifyUpgradeConfig` (cloud RSA) | **Ditiadakan** — sesuai aturan offline-first, tidak ada cek cloud |
| `createTorrentWindow`, pemutar FFmpeg, hotspot | **Ditiadakan** — di luar inti berbagi file; hotspot diganti info jaringan lokal |
| Transfer Dart `package:transfer/socket/*` | `start_discovery` (UDP 53317) + `send_file`/`start_receiver` (TCP, port penerima default 53318 dengan fallback port acak bila bentrok; header JSON + byte file) |
| DB Dart `shareit.db` + native `Buddy.db`/`beyla.db` | Satu SQLite lokal `shareit-lite.db` (tabel `config`, `trusted_devices`, `transfers`) |

Peristiwa backend ke UI (Tauri Events): `peer-found`, `group-found`,
`group-join-request`, `transfer-progress`, `transfer-received`.

**Fallback discovery:** selain broadcast ke semua subnet lokal, discover
juga dikirim unicast ke peer yang pernah terlihat dan perangkat tepercaya
tersimpan, dan pengguna dapat menghubungi IP tertentu secara manual lewat
kolom IP di tab Kirim (memakai `probe_peer`) — berguna saat router
mengaktifkan AP isolation yang memblokir broadcast. Di Android, foreground
service `KirimsuService` memakai notifikasi seminimal mungkin (channel
`IMPORTANCE_MIN`, hanya di daftar notifikasi sunyi; chip ikon kecil di
status bar adalah bawaan sistem Android 12+) dan tetap hidup setelah
aplikasi dihapus dari Recents (`stopWithTask=false`); WifiLock/WakeLock
ditahan otomatis selama transfer aktif. Notifikasi di dalam aplikasi
muncul sebagai toast overlay kecil dengan transisi halus dan tidak
menggeser layout halaman.

## Keamanan frontend

Frontend tidak memuat sumber daya dari luar (tanpa `<img>` eksternal, tanpa
webfont, tanpa CDN), jadi `app.security.csp` di
`src-tauri/tauri.conf.json` dipasang ketat: `default-src 'self'`,
`script-src 'self'`, `img-src 'self' asset: … data: blob:`,
`object-src 'none'`. Pengecualian yang disengaja:
`style-src 'unsafe-inline'` (gaya inline dari React/Tailwind) dan
`ws://localhost:1420` pada `connect-src` (HMR saat `tauri dev`).
Bila kelak menambah sumber daya eksternal, longgarkan CSP seperlunya —
jangan kembali ke `null` (CSP nonaktif).

## Struktur

```
shareit-lite/
├─ index.html, package.json, vite.config.ts, tailwind.config.js
├─ src/                     # Frontend React
│  ├─ main.tsx, App.tsx     # titik masuk + layout/tab Kirim-Riwayat-Pengaturan
│  ├─ api.ts, types.ts      # kontrak Tauri (invoke + event)
│  └─ components/           # SendPanel (+ send/Radar), HistoryPanel,
│                           # SettingsPanel, Sidebar, Avatar, TransferList, ui
└─ src-tauri/
   ├─ tauri.conf.json, capabilities/, icons/
   └─ src/
      ├─ lib.rs, main.rs    # bootstrap Tauri, registrasi 29 command
      ├─ commands.rs        # implementasi Tauri Command
      ├─ state.rs, db.rs    # state + SQLite (config/perangkat/riwayat)
      ├─ discovery.rs       # penemuan perangkat & grup UDP LAN
      └─ transfer.rs        # kirim/terima file TCP + progress/cancel
```

## Privasi

Seluruh data (pengaturan, perangkat tepercaya, riwayat, file diterima) hanya
tersimpan di folder data aplikasi pengguna
(`%APPDATA%\com.kirimsu.app\` di Windows pada mode non-portable, atau
`<folder exe>\data\` pada mode portable). Basis data lokal selalu bernama
`shareit-lite.db`. Tidak ada server, analitik, atau pengiriman data apa pun ke
pihak ketiga. Fitur "cloud config/upgrade/telemetri Beyla" dari aplikasi
asli sengaja tidak direplikasi.
