//! Integrasi desktop Windows: tray, close-to-tray, auto-start, single
//! instance + sinyal `--share`/tampilkan jendela, dan menu konteks Explorer.
//! Seluruh modul ini hanya dikompilasi di Windows.

use crate::commands;
use crate::state::AppState;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

/// Mencegah jendela konsol berkedip saat menjalankan utilitas latar.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Bernilai true saat aplikasi memang akan berhenti (menu Keluar / update).
pub static EXITING: AtomicBool = AtomicBool::new(false);

/// CheckMenuItem tray "Selalu Terima", disimpan agar command lain bisa
/// menyinkronkan tanda centang saat konfigurasi berubah dari frontend.
pub struct TrayAlwaysReceiveItem(pub CheckMenuItem<tauri::Wry>);

pub fn is_minimized_arg() -> bool {
    std::env::args().skip(1).any(|arg| arg == "--minimized")
}

fn share_arg_from<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    let mut iter = args.into_iter();
    while let Some(arg) = iter.next() {
        if arg == "--share" {
            if let Some(value) = iter.next() {
                let trimmed = value.trim().trim_matches('"').to_string();
                if !trimmed.is_empty() {
                    return Some(trimmed);
                }
            }
        } else if let Some(rest) = arg.strip_prefix("--share=") {
            let trimmed = rest.trim().trim_matches('"').to_string();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

pub fn parse_share_arg() -> Option<String> {
    share_arg_from(std::env::args().skip(1))
}

/// Aksi yang dijalankan instance kedua setelah named mutex ternyata sudah
/// dipegang instance utama.
#[derive(Debug, Clone, PartialEq, Eq)]
enum SecondInstanceAction {
    /// Keluar diam-diam: autostart `--minimized` tanpa `--share` tidak boleh
    /// memunculkan jendela.
    Exit,
    /// Minta instance utama menampilkan/memfokuskan jendela utama.
    ShowWindow,
    /// Teruskan path `--share` ke instance utama.
    Share(String),
}

fn second_instance_action(share: Option<String>, minimized: bool) -> SecondInstanceAction {
    match share {
        Some(path) => SecondInstanceAction::Share(path),
        None if minimized => SecondInstanceAction::Exit,
        None => SecondInstanceAction::ShowWindow,
    }
}

fn wide_null(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Buat named mutex milik sesi pengguna. Mengembalikan false bila instance
/// lain sudah memegang mutex. Handle sengaja tidak ditutup agar mutex tetap
/// hidup sampai proses berakhir.
fn acquire_single_instance_mutex() -> bool {
    use windows_sys::Win32::Foundation::{GetLastError, SetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::Threading::CreateMutexW;

    let name = wide_null("Local\\KirimsuSingleInstance");
    unsafe {
        SetLastError(0);
        let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if handle.is_null() {
            // Tidak bisa membuat mutex: jangan blokir aplikasi.
            return true;
        }
        let err = GetLastError();
        err != ERROR_ALREADY_EXISTS
    }
}

pub fn share_request_path() -> PathBuf {
    std::env::temp_dir().join("kirimsu-share-request.txt")
}

/// Berkas sinyal yang dibuat instance kedua agar instance utama menampilkan
/// dan memfokuskan jendela utamanya. Keberadaan berkas adalah sinyalnya.
pub fn show_request_path() -> PathBuf {
    std::env::temp_dir().join("kirimsu-show-request.txt")
}

/// Tulis berkas sinyal secara atomik bila memungkinkan: isi ditulis ke berkas
/// sementara milik proses ini, lalu di-rename menimpa target.
fn write_signal_file(target: &std::path::Path, tmp_stem: &str, content: &str) {
    let tmp = std::env::temp_dir().join(format!("{tmp_stem}-{}.tmp", std::process::id()));
    if fs::write(&tmp, content).is_ok() {
        let _ = fs::remove_file(target);
        if fs::rename(&tmp, target).is_err() {
            let _ = fs::write(target, content);
            let _ = fs::remove_file(&tmp);
        }
    } else {
        let _ = fs::write(target, content);
    }
}

fn write_share_request(path: &str) {
    write_signal_file(&share_request_path(), "kirimsu-share-request", path);
}

fn write_show_request() {
    write_signal_file(&show_request_path(), "kirimsu-show-request", "");
}

/// Hapus berkas sinyal bila ada. true berarti sinyal ditemukan dan sudah
/// dikonsumsi; isi berkas tidak penting.
fn consume_signal_file(path: &std::path::Path) -> bool {
    if !path.exists() {
        return false;
    }
    let _ = fs::remove_file(path);
    true
}

fn consume_show_request() -> bool {
    consume_signal_file(&show_request_path())
}

/// Instance utama melanjutkan startup dan mengembalikan path `--share` awal.
/// Instance kedua meneruskan path ke instance utama lewat file di %TEMP%,
/// atau (tanpa `--share` dan bukan `--minimized`) meminta jendela utama
/// ditampilkan, lalu langsung keluar tanpa membuka jendela atau receiver baru.
pub fn claim_instance(launch_share: Option<String>) -> Option<String> {
    if acquire_single_instance_mutex() {
        launch_share
    } else {
        match second_instance_action(launch_share, is_minimized_arg()) {
            SecondInstanceAction::Share(path) => write_share_request(&path),
            SecondInstanceAction::ShowWindow => write_show_request(),
            SecondInstanceAction::Exit => {}
        }
        std::process::exit(0);
    }
}

/// Thread latar yang memantau permintaan dari instance kedua: `--share`
/// (path diteruskan) dan permintaan menampilkan jendela utama.
pub fn start_share_request_poller(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        if consume_show_request() {
            crate::show_main_window(&app);
        }
        let path = share_request_path();
        if !path.exists() {
            continue;
        }
        let content = match fs::read_to_string(&path) {
            Ok(content) => content,
            Err(_) => continue,
        };
        let _ = fs::remove_file(&path);
        let trimmed = content.trim().trim_matches('"').to_string();
        if trimmed.is_empty() {
            continue;
        }
        let _ = app.emit("share-request", trimmed);
        crate::show_main_window(&app);
    });
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let receive_enabled = app
        .state::<Arc<AppState>>()
        .config_snapshot()
        .map(|config| config.receive_enabled)
        .unwrap_or(false);

    let open_item = MenuItem::with_id(app, "tray-open", "Buka Kirimsu", true, None::<&str>)?;
    let always_item = CheckMenuItem::with_id(
        app,
        "tray-always-receive",
        "Selalu Terima",
        true,
        receive_enabled,
        None::<&str>,
    )?;
    let history_item = MenuItem::with_id(app, "tray-history", "Riwayat", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "tray-quit", "Keluar", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[&open_item, &always_item, &history_item, &separator, &quit_item],
    )?;

    app.manage(TrayAlwaysReceiveItem(always_item.clone()));

    let always_handle = always_item.clone();
    let mut builder = TrayIconBuilder::with_id("kirimsu-tray")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .show_menu_on_right_click(true)
        .tooltip("Kirimsu")
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "tray-open" => crate::show_main_window(app),
            "tray-history" => {
                let _ = commands::open_history_popup(app.clone());
            }
            "tray-always-receive" => {
                let state = app.state::<Arc<AppState>>().inner().clone();
                let current = state
                    .config_snapshot()
                    .map(|config| config.receive_enabled)
                    .unwrap_or_else(|_| always_handle.is_checked().unwrap_or(false));
                let desired = !current;
                match commands::apply_always_receive(app, &state, desired) {
                    Ok(config) => {
                        let _ = always_handle.set_checked(config.receive_enabled);
                        let _ = app.emit("always-receive-changed", config.receive_enabled);
                    }
                    Err(err) => {
                        crate::diag_log(
                            &state.data_dir,
                            &format!("toggle selalu terima dari tray gagal: {err}"),
                        );
                        let _ = always_handle.set_checked(current);
                    }
                }
            }
            "tray-quit" => {
                EXITING.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                crate::show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

pub fn sync_tray_always_receive(app: &AppHandle, enabled: bool) {
    if let Some(item) = app.try_state::<TrayAlwaysReceiveItem>() {
        let _ = item.0.set_checked(enabled);
    }
}

fn run_reg(args: &[&str]) {
    let mut command = Command::new("reg");
    command.args(args);
    command.creation_flags(CREATE_NO_WINDOW);
    let _ = command.status();
}

/// Daftarkan/refresh auto-start di HKCU. Hanya dipanggil pada build release.
#[allow(dead_code)]
pub fn register_autostart() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exe = exe.to_string_lossy();
    let value = format!("\"{exe}\" --minimized");
    run_reg(&[
        "add",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run",
        "/v",
        "Kirimsu",
        "/t",
        "REG_SZ",
        "/d",
        &value,
        "/f",
    ]);
}

/// Daftarkan menu konteks Explorer "Kirim dengan Kirimsu" (HKCU, tanpa admin).
#[allow(dead_code)]
pub fn register_shell_integration() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exe = exe.to_string_lossy();
    let command_value = format!("\"{exe}\" --share \"%1\"");
    for key in [
        "HKCU\\Software\\Classes\\*\\shell\\Kirimsu",
        "HKCU\\Software\\Classes\\Directory\\shell\\Kirimsu",
    ] {
        run_reg(&[
            "add",
            key,
            "/ve",
            "/t",
            "REG_SZ",
            "/d",
            "Kirim dengan Kirimsu",
            "/f",
        ]);
        run_reg(&["add", key, "/v", "Icon", "/t", "REG_SZ", "/d", &exe, "/f"]);
        let command_key = format!("{key}\\command");
        run_reg(&[
            "add",
            &command_key,
            "/ve",
            "/t",
            "REG_SZ",
            "/d",
            &command_value,
            "/f",
        ]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_arg_supports_separate_and_equals_forms() {
        let args = ["--minimized", "--share", "C:\\Users\\Budi\\foto.jpg"].map(String::from);
        assert_eq!(
            share_arg_from(args),
            Some("C:\\Users\\Budi\\foto.jpg".to_string())
        );
        let args = ["--share=C:\\data\\laporan.pdf"].map(String::from);
        assert_eq!(
            share_arg_from(args),
            Some("C:\\data\\laporan.pdf".to_string())
        );
        assert_eq!(share_arg_from(["--minimized"].map(String::from)), None);
    }

    #[test]
    fn second_instance_share_always_wins() {
        let share = Some("C:\\data\\laporan.pdf".to_string());
        assert_eq!(
            second_instance_action(share.clone(), false),
            SecondInstanceAction::Share("C:\\data\\laporan.pdf".to_string())
        );
        assert_eq!(
            second_instance_action(share, true),
            SecondInstanceAction::Share("C:\\data\\laporan.pdf".to_string())
        );
    }

    #[test]
    fn second_instance_minimized_without_share_stays_silent() {
        assert_eq!(
            second_instance_action(None, true),
            SecondInstanceAction::Exit
        );
    }

    #[test]
    fn second_instance_plain_launch_requests_window() {
        assert_eq!(
            second_instance_action(None, false),
            SecondInstanceAction::ShowWindow
        );
    }

    #[test]
    fn consume_signal_file_removes_existing_file_once() {
        let path =
            std::env::temp_dir().join(format!("kirimsu-test-signal-{}.txt", std::process::id()));
        let _ = fs::remove_file(&path);
        assert!(!consume_signal_file(&path));
        fs::write(&path, "").expect("tulis berkas sinyal uji");
        assert!(consume_signal_file(&path));
        assert!(!path.exists());
    }
}
