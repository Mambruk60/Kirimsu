# Panduan Build dan Rilis

Panduan ini menjelaskan cara membangun Kirimsu dari source, membuat paket portable,
membangun APK Android, dan menerbitkan rilis GitHub. Untuk arsitektur internal,
lihat [ARCHITECTURE.md](ARCHITECTURE.md).

## Prasyarat

- **Umum:** Node.js 18+, Rust stable, Git.
- **Windows:** toolchain MSVC Rust dan WebView2 (umumnya sudah ada di Windows 10/11).
- **Android:** Android SDK, NDK, JDK 17 atau 21, target Rust Android, dan `cargo-ndk`.

```powershell
rustup target add aarch64-linux-android x86_64-linux-android
cargo install cargo-ndk
```

## Pengembangan

```bash
npm install
npm run tauri dev
```

## Build Windows

```bash
npm run tauri build
```

Hasil build:

- Aplikasi: `src-tauri/target/release/shareit-lite.exe`
- Installer NSIS: `src-tauri/target/release/bundle/nsis/Kirimsu_<versi>_x64-setup.exe`
- Installer MSI: `src-tauri/target/release/bundle/msi/Kirimsu_<versi>_x64_en-US.msi`

Nama berkas internal `shareit-lite.exe` berasal dari nama package Rust. Nama produk
yang terlihat pengguna tetap **Kirimsu**.

### Windows portable

```powershell
npm run tauri build -- --no-bundle
Copy-Item "src-tauri\target\release\shareit-lite.exe" "Kirimsu.exe"
New-Item -ItemType File "portable.txt" | Out-Null
```

Letakkan `Kirimsu.exe` dan `portable.txt` di folder yang sama. Selama `portable.txt`
ada, database, folder terima, dan profil WebView2 disimpan di `<folder exe>\data\`.
Paket portable untuk rilis hanya berisi kedua berkas tersebut, tanpa folder `data/`.

## Build Android

Contoh environment PowerShell (sesuaikan path dengan mesin Anda):

```powershell
$env:JAVA_HOME = "C:\path\to\jdk-21"
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_NDK_HOME = "$env:ANDROID_HOME\ndk\28.2.13676358"

npm run tauri android build -- --target aarch64   # HP Android (arm64)
npm run tauri android build -- --target x86_64    # emulator (x86_64)
```

Hasil build ada di
`src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk`.
Nama "universal" mengikuti template Tauri, tetapi isinya hanya satu ABI sesuai
`--target` yang diberikan. Periksa dengan:

```powershell
tar -tf app-universal-release.apk | Select-String "^lib/"
```

Untuk build debug, tambahkan `--debug`.

### Penandatanganan APK

- Keystore rilis dan `keystore.properties` disimpan **lokal** di
  `src-tauri/gen/android/` dan tidak boleh di-commit. Keduanya sudah masuk
  `.gitignore`.
- Source proyek Android kustom (`src-tauri/gen/android/app/src/main`,
  konfigurasi Gradle, ikon) diikutkan ke Git; folder build, `jniLibs`, dan berkas
  generated Tauri tetap diabaikan oleh `.gitignore` bertingkat.
- Gunakan keystore yang sama untuk setiap rilis agar pembaruan APK dapat dipasang
  di atas versi sebelumnya.
- Jangan pernah menaruh password keystore di source, README, atau log.
- Untuk Play Store, unggah **AAB** (`app-universal-release.aab`) yang berisi
  `arm64-v8a`, bukan APK. Lihat catatan rilis 0.2.0 di `CHANGELOG.md`.

### Catatan Maven

Pada mesin pengembangan ini, `dl.google.com` dan Maven Central diblokir sehingga
`src-tauri/gen/android/build.gradle.kts` (generated) menambahkan mirror
`maven.aliyun.com`. Jika jaringan Maven normal, mirror tersebut boleh dihapus.

## Membuat rilis GitHub

1. Perbarui versi di `package.json`, `src-tauri/tauri.conf.json`, dan
   `src-tauri/Cargo.toml`.
2. Build Windows dan Android seperti di atas.
3. Siapkan aset dengan nama baku berikut:

| Berkas lokal | Nama aset rilis |
| --- | --- |
| `src-tauri/target/release/bundle/nsis/Kirimsu_<versi>_x64-setup.exe` | `Kirimsu-Setup-Windows-x64.exe` |
| `src-tauri/target/release/bundle/msi/Kirimsu_<versi>_x64_en-US.msi` | `Kirimsu-Windows-x64.msi` |
| `portable/Kirimsu-Portable.zip` | `Kirimsu-Portable-Windows-x64.zip` |
| `android/Kirimsu-hp-arm64-release.apk` | `Kirimsu-Android-arm64.apk` |
| `android/Kirimsu-emulator-release.apk` | `Kirimsu-Android-x86_64.apk` |

4. Hitung checksum:

```powershell
Get-ChildItem .\rilis\* | ForEach-Object {
  $hash = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
  "{0}  {1}" -f $hash, $_.Name
} | Set-Content .\rilis\SHA256SUMS.txt -Encoding ascii
```

5. Commit perubahan source, lalu buat tag anotasi dan push:

```bash
git add .
git commit -m "Rilis Kirimsu <versi>"
git tag -a v<versi> -m "Kirimsu <versi>"
git push origin main --tags
```

6. Buat GitHub Release untuk tag tersebut, lalu unggah lima paket di atas beserta
   `SHA256SUMS.txt`. Tautan `releases/latest/download/<nama-aset>` di README dan
   landing page akan otomatis menunjuk rilis terbaru selama nama aset tetap sama.

Landing page diterbitkan otomatis oleh workflow
`.github/workflows/deploy-pages.yml` setiap kali ada perubahan di `landing/**`
pada branch `main`, atau lewat `workflow_dispatch`.
