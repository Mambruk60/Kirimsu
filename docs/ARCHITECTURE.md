# Arsitektur Kirimsu

Dokumen ini merangkum arsitektur, kontrak backend, dan catatan teknis untuk pengembang.
Untuk ringkasan produk dan tautan unduhan, lihat [README](../README.md). Untuk langkah
build dan rilis, lihat [BUILDING.md](BUILDING.md).

## Gambaran

Kirimsu adalah aplikasi Tauri v2 dengan frontend React 19 dan backend Rust.

| Lapisan | Tanggung jawab |
| --- | --- |
| Frontend (`src/`) | Tiga tab — Kirim, Riwayat, Pengaturan — radar perangkat, pemilih berkas, ruang kirim, riwayat, profil, dan pengaturan penyimpanan. |
| Backend (`src-tauri/src/`) | SQLite lokal, penemuan perangkat UDP, server penerima dan pengiriman TCP, grup kirim, serta event ke webview. |
| Shell Tauri | Jendela desktop, dialog berkas, opener, dan Android foreground service. |

Frontend tidak memuat sumber daya dari luar (tanpa CDN, webfont, atau gambar eksternal).
Seluruh aset dibundel di dalam aplikasi.

## Data lokal

| Mode | Lokasi data |
| --- | --- |
| Windows | `%APPDATA%\com.kirimsu.app\` |
| Windows portable | `<folder exe>\data\` (aktif bila ada `portable.txt` di samping exe) |
| Android | Direktori data privat aplikasi |

Basis data selalu bernama `shareit-lite.db` dan berisi tabel `config`,
`trusted_devices`, dan `transfers`. Tidak ada server, analitik, atau pengiriman data
ke pihak ketiga.

## Command Tauri

Ada **31 command** yang terdaftar di `src-tauri/src/lib.rs`.

| Kelompok | Command |
| --- | --- |
| Konfigurasi dan info | `get_config`, `save_config`, `get_network_info`, `get_app_info` |
| Perangkat tepercaya | `add_trusted_device`, `list_trusted_devices`, `delete_trusted_device` |
| Penemuan dan penerima | `start_discovery`, `stop_discovery`, `probe_peer`, `refresh_discovery`, `start_receiver`, `stop_receiver`, `get_receiver_port`, `ping_peer` |
| Transfer | `send_file`, `cache_file_bytes`, `cancel_transfer`, `list_transfers`, `clear_transfers`, `reveal_in_explorer`, `ensure_save_dir` |
| Grup kirim | `get_group`, `create_group`, `update_group`, `close_group`, `add_group_member`, `remove_group_member`, `list_group_join_requests`, `respond_group_join`, `request_group_join` |

Peristiwa backend ke UI (Tauri Events): `peer-found`, `group-found`,
`group-join-request`, `transfer-progress`, `transfer-received`.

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
- Foreground service `KirimsuService` memakai channel notifikasi
  `IMPORTANCE_MIN`; notifikasi tetap terlihat di daftar notifikasi sunyi dan
  chip ikon kecil di status bar adalah bawaan Android 12+.
- Service tetap hidup setelah aplikasi dihapus dari Recents
  (`stopWithTask=false`). WifiLock dan WakeLock ditahan selama transfer aktif.
- Tombol "Tampilkan di Explorer" diganti pesan lokasi folder data karena file
  manager OS tidak tersedia untuk direktori privat aplikasi.
- Notifikasi di dalam aplikasi muncul sebagai toast overlay kecil yang tidak
  menggeser layout halaman.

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
│  ├─ main.tsx, App.tsx     # Titik masuk dan layout tab
│  ├─ api.ts, types.ts      # Kontrak Tauri (invoke + event)
│  └─ components/           # Kirim, Riwayat, Pengaturan, radar, UI
└─ src-tauri/
   ├─ tauri.conf.json       # Konfigurasi Tauri, CSP, bundle
   ├─ capabilities/         # Izin plugin Tauri
   ├─ icons/                # Ikon aplikasi
   └─ src/
      ├─ lib.rs, main.rs    # Bootstrap dan registrasi command
      ├─ commands.rs        # Implementasi Tauri Command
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
