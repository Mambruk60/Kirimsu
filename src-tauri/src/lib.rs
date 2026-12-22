mod commands;
mod db;
#[cfg(target_os = "windows")]
mod desktop;
mod discovery;
mod state;
mod transfer;
mod update;

use rusqlite::Connection;
use std::fs;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

/// Uji tulis folder: buat folder bila perlu, tulis berkas probe 1 byte,
/// lalu hapus lagi. Mengembalikan true hanya bila seluruhnya berhasil.
#[cfg(target_os = "android")]
fn dir_is_writable(dir: &std::path::Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe_path = dir.join(".shareit-probe");
    let write_result = fs::write(&probe_path, [1u8]);
    let _ = fs::remove_file(&probe_path);
    write_result.is_ok()
}

/// Best-effort: pindahkan isi folder terima publik lama ke folder baru
/// (rebranding SHAREit Lite -> Kirimsu).
///
/// Hanya dipanggil ketika folder baru belum berisi berkas pengguna. Bila
/// rename gagal (mis. beda volume atau izin), berkas lama dibiarkan di
/// tempatnya; pemanggil tetap memakai path konfigurasi yang baru sehingga
/// error di sini tidak pernah menggagalkan startup.
#[cfg(target_os = "android")]
fn copy_file_streaming(
    source: &std::path::Path,
    target: &std::path::Path,
) -> std::io::Result<()> {
    use std::io::{Read, Write};

    let mut input = fs::File::open(source)?;
    let mut output = fs::File::create(target)?;
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = input.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        output.write_all(&buffer[..read])?;
    }
    output.flush()
}

#[cfg(target_os = "android")]
fn copy_dir_contents(source: &std::path::Path, target: &std::path::Path) {
    let entries = match fs::read_dir(source) {
        Ok(entries) => entries,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let dest = target.join(entry.file_name());
        if path.is_dir() {
            if fs::create_dir_all(&dest).is_ok() {
                copy_dir_contents(path.as_path(), dest.as_path());
            }
        } else if !dest.exists() {
            // Salin (bukan pindahkan): berkas lama tidak pernah dihapus.
            let _ = copy_file_streaming(path.as_path(), dest.as_path());
        }
    }
}

#[cfg(target_os = "android")]
fn migrate_legacy_receive_dir(legacy: &std::path::Path, target: &std::path::Path) {
    if !legacy.is_dir() {
        return;
    }

    // Jangan sentuh apa pun bila folder baru sudah berisi berkas.
    let target_is_free = match fs::read_dir(target) {
        Ok(mut entries) => entries.next().is_none(),
        Err(_) => !target.exists(),
    };
    if !target_is_free {
        return;
    }

    // Folder baru biasanya sudah dibuat oleh uji tulis; rename hanya bisa
    // menggantikan direktori kosong, jadi hapus dulu direktori kosong itu.
    if target.exists() {
        let _ = fs::remove_dir(target);
    }

    // Di sebagian perangkat, rename folder di penyimpanan bersama ditolak
    // (EPERM). Salin isinya sebagai cadangan, tanpa menghapus berkas lama.
    if fs::rename(legacy, target).is_err() {
        if fs::create_dir_all(target).is_ok() {
            copy_dir_contents(legacy, target);
        }
    }
}

/// Catat satu baris diagnostik ke `<data_dir>/kirimsu.log` (best-effort).
/// Dipakai untuk melacak kegagalan discovery/firewall di lapangan.
pub(crate) fn diag_log(data_dir: &std::path::Path, message: &str) {
    use std::io::Write;
    let path = data_dir.join("kirimsu.log");
    if let Ok(meta) = std::fs::metadata(&path) {
        if meta.len() > 1_000_000 {
            let _ = std::fs::remove_file(&path);
        }
    }
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let now = chrono::Utc::now().format("%Y-%m-%d %H:%M:%S");
        let _ = writeln!(file, "[{now}] {message}");
    }
}

/// Tampilkan, pulihkan dari minimize, dan fokuskan jendela utama.
pub(crate) fn show_main_window(app: &AppHandle) {
    #[cfg(desktop)]
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_skip_taskbar(false);
        let _ = window.show();
        let _ = window.set_focus();
    }
    #[cfg(not(desktop))]
    let _ = app;
}

#[cfg(target_os = "windows")]
pub(crate) fn sync_tray_always_receive(app: &AppHandle, enabled: bool) {
    desktop::sync_tray_always_receive(app, enabled);
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn sync_tray_always_receive(_app: &AppHandle, _enabled: bool) {}

/// Windows: pastikan inbound UDP/TCP dari jaringan lokal sampai ke Kirimsu.
/// Pada profil firewall Public (umum di Wi-Fi), Windows memblokir paket
/// masuk yang belum diizinkan: akibatnya HP tidak pernah muncul di radar
/// desktop dan kiriman HP ke desktop gagal, sementara arah sebaliknya
/// (pengumuman desktop ke HP) tetap terlihat. Rule dibuat berbasis PORT
/// (bukan program) berisi nama tanpa spasi, dari berkas skrip PowerShell
/// yang meninggikan diri sendiri sekali lewat UAC — menghindari jebakan
/// quoting `Start-Process ... program=$exe` pada versi sebelumnya.
#[cfg(target_os = "windows")]
fn ensure_windows_firewall_rules(data_dir: &std::path::Path) {
    use std::os::windows::process::CommandExt;

    /// Jangan tampilkan jendela konsol saat menjalankan netsh/powershell.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn rule_exists(name: &str) -> bool {
        std::process::Command::new("netsh")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["advfirewall", "firewall", "show", "rule", &format!("name={name}")])
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false)
    }
    if rule_exists("Kirimsu-Discovery-UDP") && rule_exists("Kirimsu-Transfer-TCP") {
        return;
    }
    let script_path = data_dir.join("firewall-setup.ps1");
    let script = r#"$ErrorActionPreference = 'Stop'
$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Start-Process powershell -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`""
    exit 0
}
foreach ($name in @('Kirimsu-Discovery-UDP', 'Kirimsu-Transfer-TCP')) {
    Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
}
New-NetFirewallRule -DisplayName 'Kirimsu-Discovery-UDP' -Direction Inbound -Action Allow -Protocol UDP -LocalPort 53317 -RemoteAddress LocalSubnet -Profile Any -Enabled True | Out-Null
New-NetFirewallRule -DisplayName 'Kirimsu-Transfer-TCP' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 53318 -RemoteAddress LocalSubnet -Profile Any -Enabled True | Out-Null
"#;
    if std::fs::write(&script_path, script).is_err() {
        return;
    }
    let result = std::process::Command::new("powershell")
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &script_path.to_string_lossy(),
        ])
        .status();
    let ok = rule_exists("Kirimsu-Discovery-UDP") && rule_exists("Kirimsu-Transfer-TCP");
    diag_log(
        data_dir,
        &format!("firewall ensure selesai ok={ok} status={result:?}"),
    );
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Mode portable: arahkan profil WebView2 ke samping exe agar tidak
    // meninggalkan cache di %LOCALAPPDATA%.
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            if exe_dir.join("portable.txt").exists() {
                std::env::set_var(
                    "WEBVIEW2_USER_DATA_FOLDER",
                    exe_dir.join("data").join("webview2"),
                );
            }
        }
    }

    // Windows: hanya satu instance yang boleh berjalan (single instance
    // mutex). Instance kedua dengan `--share <path>` menulis path ke file di
    // %TEMP% untuk diteruskan ke instance utama, lalu langsung keluar.
    #[cfg(target_os = "windows")]
    let launch_share: Option<String> = {
        let initial = desktop::parse_share_arg();
        desktop::claim_instance(initial)
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let setup_started = std::time::Instant::now();
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|err| std::io::Error::new(std::io::ErrorKind::Other, err.to_string()))?;

            // Mode portable: bila berkas portable.txt ada di samping exe,
            // seluruh data disimpan di <folder exe>\data bawa-pindah,
            // bukan di %APPDATA%.
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|path| path.parent().map(|parent| parent.to_path_buf()));
            let data_dir = match exe_dir {
                Some(dir) if dir.join("portable.txt").exists() => dir.join("data"),
                _ => app_data_dir,
            };

            fs::create_dir_all(&data_dir).map_err(|err| {
                std::io::Error::new(
                    std::io::ErrorKind::Other,
                    format!("Gagal membuat folder data aplikasi: {err}"),
                )
            })?;

            let db_path = data_dir.join("shareit-lite.db");
            let conn = Connection::open(&db_path).map_err(|err| {
                std::io::Error::new(
                    std::io::ErrorKind::Other,
                    format!("Gagal membuka basis data lokal: {err}"),
                )
            })?;

            db::init_schema(&conn).map_err(|message| {
                std::io::Error::new(std::io::ErrorKind::Other, message)
            })?;

            // Transfer yang masih "active" berarti proses sebelumnya terhenti
            // saat aplikasi ditutup/crash. Tandai gagal agar UI tidak
            // menampilkan progress lama selamanya. Kegagalan di sini tidak
            // boleh menggagalkan startup aplikasi.
            let _ = db::fail_stale_transfers(&conn);

            // Folder terima bawaan di Android: Download publik
            // (<storage>/Download/Kirimsu) agar mudah ditemukan pengguna
            // di aplikasi File. Bila folder itu tidak bisa ditulis (mis. izin
            // belum diberikan), pakai folder app-specific lama sebagai
            // fallback. Non-Android: tidak ada override.
            //
            // Di Android download_dir() Tauri menunjuk ke
            // <external-files-app>/Download, sehingga parent-nya adalah
            // direktori files app-specific (.../Android/data/<pkg>/files).
            // Dari sana storage root adalah ancestors().nth(4):
            // files -> <pkg> -> data -> Android -> <volume> (0).
            #[cfg(target_os = "android")]
            let android_files_dir: Option<std::path::PathBuf> = app
                .path()
                .download_dir()
                .ok()
                .and_then(|download_dir| download_dir.parent().map(|p| p.to_path_buf()));
            #[cfg(target_os = "android")]
            let android_app_specific_received: Option<std::path::PathBuf> = android_files_dir
                .as_ref()
                .map(|files_dir| files_dir.join("received"));
            #[cfg(target_os = "android")]
            let android_public_received: Option<std::path::PathBuf> = android_files_dir
                .as_ref()
                .and_then(|files_dir| files_dir.ancestors().nth(4))
                .map(|root| root.join("Download").join("Kirimsu"));
            // Nama folder publik dari versi sebelum rebranding (SHAREit Lite).
            #[cfg(target_os = "android")]
            let android_public_received_legacy: Option<std::path::PathBuf> = android_files_dir
                .as_ref()
                .and_then(|files_dir| files_dir.ancestors().nth(4))
                .map(|root| root.join("Download").join("SHAREit Lite"));
            #[cfg(target_os = "android")]
            let save_path_override: Option<std::path::PathBuf> = android_public_received
                .as_ref()
                .filter(|public| dir_is_writable(public.as_path()))
                .cloned()
                .or_else(|| android_app_specific_received.clone());
            // Folder terima bawaan non-Android (Windows): Downloads\Kirimsu
            // agar mudah ditemukan pengguna. Portable tetap memakai folder ini
            // untuk berkas terima; data aplikasi tetap di folder portable.
            #[cfg(not(target_os = "android"))]
            let save_path_override: Option<std::path::PathBuf> = app
                .path()
                .download_dir()
                .ok()
                .map(|download_dir| download_dir.join("Kirimsu"));

            let fallback = db::default_config(&data_dir, save_path_override.clone());
            #[allow(unused_mut)]
            let mut config = db::load_config(&conn, &fallback).map_err(|message| {
                std::io::Error::new(std::io::ErrorKind::Other, message)
            })?;

            // Migrasi instalasi Android lama yang save_path-nya masih salah
            // satu pola default lama: folder internal <data_dir>/received,
            // folder app-specific files/received, path ganda dari
            // perhitungan lama (Android/data/.../files/Android/data/...),
            // atau folder publik lama Download/SHAREit Lite. Bila kandidat
            // publik bisa ditulis, pakai kandidat itu; selain itu pakai
            // folder app-specific. Path kustom pengguna di luar pola-pola
            // ini tidak disentuh.
            #[cfg(target_os = "android")]
            if let (Some(app_specific), Some(public_candidate)) = (
                &android_app_specific_received,
                &android_public_received,
            ) {
                let legacy_save_path = data_dir.join("received");
                let doubled_suffix = "/Android/data/com.kirimsu.app/files/Android/data/com.kirimsu.app/files/received";
                let is_legacy_public = android_public_received_legacy
                    .as_ref()
                    .map(|legacy| config.save_path == legacy.to_string_lossy().into_owned())
                    .unwrap_or(false);
                let is_old_default = config.save_path
                    == legacy_save_path.to_string_lossy().into_owned()
                    || config.save_path == app_specific.to_string_lossy().into_owned()
                    || config.save_path.ends_with(doubled_suffix)
                    || is_legacy_public;
                if is_old_default {
                    let public_writable = dir_is_writable(public_candidate.as_path());
                    config.save_path = if public_writable {
                        public_candidate.to_string_lossy().into_owned()
                    } else {
                        app_specific.to_string_lossy().into_owned()
                    };

                    // Rebranding SHAREit Lite -> Kirimsu: bawa isi folder
                    // terima lama ke folder baru. Best-effort; bila gagal,
                    // berkas tetap di folder lama dan hanya path konfigurasi
                    // yang berubah.
                    if public_writable && is_legacy_public {
                        if let Some(legacy) = &android_public_received_legacy {
                            migrate_legacy_receive_dir(
                                legacy.as_path(),
                                public_candidate.as_path(),
                            );
                        }
                    }
                }
            }

            // Migrasi best-effort non-Android: bila save_path masih kosong
            // atau memakai default lama `<data_dir>/received` (path berakhiran
            // `received`), pindahkan ke Downloads\Kirimsu. Path kustom
            // pengguna tidak disentuh.
            #[cfg(not(target_os = "android"))]
            if let Some(default_receive_dir) = &save_path_override {
                let current = config.save_path.trim();
                let normalized = current.replace('/', "\\").to_ascii_lowercase();
                let is_legacy_default = normalized.is_empty()
                    || normalized == "received"
                    || normalized.ends_with("\\received");
                if is_legacy_default {
                    config.save_path = default_receive_dir.to_string_lossy().into_owned();
                }
            }

            // Simpan konfigurasi ternormalisasi agar machine_id hasil
            // generate pertama kali ikut persisten sebelum aplikasi restart.
            db::save_config(&conn, &config).map_err(|message| {
                std::io::Error::new(std::io::ErrorKind::Other, message)
            })?;

            let _ = fs::create_dir_all(&config.save_path);

            let receive_enabled = config.receive_enabled;
            let app_state = state::AppState::new(conn, config, data_dir, db_path);
            #[cfg(target_os = "windows")]
            let app_state = {
                let mut app_state = app_state;
                app_state.launch_share = std::sync::Mutex::new(launch_share);
                app_state
            };
            let app_state = Arc::new(app_state);
            app.manage(Arc::clone(&app_state));

            // Tugas startup Windows yang lambat (netsh + PowerShell UAC
            // ber-`-Wait`, dan reg.exe untuk integrasi shell/autostart)
            // dijalankan di thread latar SETELAH state tersedia: webview dan
            // splash tetap tampil segera tanpa menunggu UAC/registry.
            #[cfg(target_os = "windows")]
            {
                let data_dir = app_state.data_dir.clone();
                std::thread::spawn(move || {
                    let started = std::time::Instant::now();
                    ensure_windows_firewall_rules(&data_dir);
                    // Integrasi registry (menu Explorer & auto-start) hanya
                    // untuk build rilis, supaya build debug tidak menunjuk ke
                    // target\debug.
                    #[cfg(not(debug_assertions))]
                    {
                        desktop::register_shell_integration();
                        desktop::register_autostart();
                    }
                    diag_log(
                        &data_dir,
                        &format!(
                            "startup background (firewall/registry) selesai dalam {} ms",
                            started.elapsed().as_millis()
                        ),
                    );
                });
            }

            // Bila "Selalu Terima" aktif, nyalakan penerima DAN penemuan
            // sejak startup (termasuk saat diluncurkan dengan --minimized)
            // agar perangkat langsung terlihat saat dipindai dan tetap
            // menerima berkas di latar belakang.
            if receive_enabled {
                let started = std::time::Instant::now();
                let result = transfer::start_receiver(app.handle().clone(), Arc::clone(&app_state))
                    .and_then(|_| {
                        discovery::start_discovery(
                            app.handle().clone(),
                            Arc::clone(&app_state),
                        )
                    });
                if let Err(err) = result {
                    diag_log(
                        &app_state.data_dir,
                        &format!("auto-start penerima/penemuan gagal: {err}"),
                    );
                } else {
                    diag_log(
                        &app_state.data_dir,
                        &format!(
                            "auto-start penerima/penemuan selesai dalam {} ms",
                            started.elapsed().as_millis()
                        ),
                    );
                }
            }

            #[cfg(target_os = "windows")]
            {
                if let Err(err) = desktop::setup_tray(app.handle()) {
                    diag_log(
                        &app_state.data_dir,
                        &format!("gagal membuat tray: {err}"),
                    );
                }
                desktop::start_share_request_poller(app.handle().clone());

                if desktop::is_minimized_arg() {
                    if let Some(window) = app.get_webview_window("main") {
                        // Sembunyikan ke tray tanpa meninggalkan item taskbar.
                        let _ = window.set_skip_taskbar(true);
                        let _ = window.hide();
                    }
                }
            }

            diag_log(
                &app_state.data_dir,
                &format!(
                    "setup selesai dalam {} ms",
                    setup_started.elapsed().as_millis()
                ),
            );

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    #[cfg(target_os = "windows")]
                    {
                        // Tutup jendela utama = sembunyikan ke tray, kecuali
                        // aplikasi memang sedang keluar dari menu "Keluar".
                        if !desktop::EXITING.load(std::sync::atomic::Ordering::SeqCst) {
                            api.prevent_close();
                            // Sembunyikan ke tray tanpa meninggalkan item taskbar.
                            let _ = window.set_skip_taskbar(true);
                            let _ = window.hide();
                        }
                    }
                    #[cfg(not(target_os = "windows"))]
                    {
                        let _ = api;
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_config,
            commands::save_config,
            commands::get_network_info,
            commands::get_app_info,
            commands::add_trusted_device,
            commands::list_trusted_devices,
            commands::delete_trusted_device,
            commands::start_discovery,
            commands::stop_discovery,
            commands::probe_peer,
            commands::refresh_discovery,
            commands::get_process_token,
            commands::start_receiver,
            commands::stop_receiver,
            commands::get_receiver_port,
            commands::ping_peer,
            commands::send_file,
            commands::cache_file_bytes,
            commands::cancel_transfer,
            commands::list_transfers,
            commands::clear_transfers,
            commands::reveal_in_explorer,
            commands::ensure_save_dir,
            commands::get_group,
            commands::create_group,
            commands::update_group,
            commands::close_group,
            commands::add_group_member,
            commands::remove_group_member,
            commands::list_group_join_requests,
            commands::respond_group_join,
            commands::request_group_join,
            commands::open_history_popup,
            commands::close_history_popup,
            commands::open_main_window,
            commands::take_launch_share,
            update::check_for_update,
            update::install_update
        ])
        .run(tauri::generate_context!())
        .expect("error saat menjalankan aplikasi Kirimsu");
}
