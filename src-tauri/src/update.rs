//! Pemeriksa dan pemasang pembaruan otomatis dari GitHub Releases.

use crate::state::UpdateInfo;
use std::cmp::Ordering;
use std::process::Command;
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
use tauri::Emitter;

const RELEASES_API_URL: &str =
    "https://api.github.com/repos/Mambruk60/Kirimsu/releases/latest";
const WINDOWS_ASSET_NAME: &str = "Kirimsu-Setup-Windows-x64.exe";
const ANDROID_ASSET_NAME: &str = "Kirimsu-Android-arm64.apk";
#[cfg(target_os = "windows")]
const DOWNLOAD_URL_PREFIX: &str =
    "https://github.com/Mambruk60/Kirimsu/releases/download/";
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn curl_command() -> Command {
    #[cfg(target_os = "windows")]
    {
        let mut command = Command::new("curl.exe");
        command.creation_flags(CREATE_NO_WINDOW);
        command
    }
    #[cfg(not(target_os = "windows"))]
    {
        Command::new("curl")
    }
}

fn parse_version(raw: &str) -> Vec<u64> {
    let base = raw.trim().trim_start_matches(['v', 'V']);
    let base = base.split(['-', '+']).next().unwrap_or("");
    base.split('.')
        .map(|part| {
            let digits: String = part.chars().take_while(|ch| ch.is_ascii_digit()).collect();
            digits.parse::<u64>().unwrap_or(0)
        })
        .collect()
}

fn is_newer_version(latest: &str, current: &str) -> bool {
    let newest = parse_version(latest);
    let installed = parse_version(current);
    let len = newest.len().max(installed.len());
    for index in 0..len {
        let left = newest.get(index).copied().unwrap_or(0);
        let right = installed.get(index).copied().unwrap_or(0);
        match left.cmp(&right) {
            Ordering::Greater => return true,
            Ordering::Less => return false,
            Ordering::Equal => {}
        }
    }
    false
}

fn find_asset_url(value: &serde_json::Value, asset_name: &str) -> Option<String> {
    value
        .get("assets")
        .and_then(|item| item.as_array())
        .and_then(|assets| {
            assets.iter().find_map(|asset| {
                let url = asset.get("browser_download_url")?.as_str()?;
                if url.ends_with(asset_name) {
                    Some(url.to_string())
                } else {
                    None
                }
            })
        })
}

#[tauri::command]
pub fn check_for_update() -> Result<UpdateInfo, String> {
    let output = curl_command()
        .args([
            "-fsSL",
            "--max-time",
            "15",
            "-H",
            "User-Agent: Kirimsu",
            RELEASES_API_URL,
        ])
        .output()
        .map_err(|err| format!("Gagal menjalankan curl untuk memeriksa pembaruan: {err}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Gagal memeriksa pembaruan ({}): {}",
            output.status,
            stderr.trim()
        ));
    }

    let body = String::from_utf8_lossy(&output.stdout);
    let value: serde_json::Value = serde_json::from_str(&body)
        .map_err(|err| format!("Respons pemeriksaan pembaruan tidak valid: {err}"))?;

    let tag = value
        .get("tag_name")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .trim();
    let latest_version = tag.trim_start_matches(['v', 'V']).to_string();
    if latest_version.is_empty() {
        return Err("Rilis terbaru tidak memiliki nomor versi.".to_string());
    }

    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let release_url = value
        .get("html_url")
        .and_then(|item| item.as_str())
        .unwrap_or("")
        .to_string();
    let notes = value
        .get("body")
        .and_then(|item| item.as_str())
        .map(|text| text.to_string());

    let download_url =
        find_asset_url(&value, WINDOWS_ASSET_NAME).unwrap_or_else(|| release_url.clone());
    let android_download_url =
        find_asset_url(&value, ANDROID_ASSET_NAME).unwrap_or_else(|| release_url.clone());

    Ok(UpdateInfo {
        available: is_newer_version(&latest_version, &current_version),
        current_version,
        latest_version,
        download_url,
        android_download_url,
        release_url,
        notes,
    })
}

#[tauri::command]
#[allow(unreachable_code)]
pub fn install_update(app: tauri::AppHandle, url: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let trimmed = url.trim();
        if !trimmed.starts_with(DOWNLOAD_URL_PREFIX) || trimmed.len() <= DOWNLOAD_URL_PREFIX.len() {
            return Err("Tautan pembaruan tidak valid.".to_string());
        }
        if trimmed
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || ch == '"' || ch == '\'')
        {
            return Err("Tautan pembaruan tidak valid.".to_string());
        }

        let _ = app.emit("update-status", "downloading");

        let installer = std::env::temp_dir().join("Kirimsu-Setup-latest.exe");
        let _ = std::fs::remove_file(&installer);
        let output = curl_command()
            .args(["-fL", "--max-time", "300", "-o"])
            .arg(&installer)
            .arg(trimmed)
            .output()
            .map_err(|err| format!("Gagal mengunduh pembaruan: {err}"))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "Gagal mengunduh pembaruan ({}): {}",
                output.status,
                stderr.trim()
            ));
        }

        let size = std::fs::metadata(&installer).map(|meta| meta.len()).unwrap_or(0);
        if size == 0 {
            return Err("Berkas pembaruan kosong atau tidak ditemukan.".to_string());
        }

        let _ = app.emit("update-status", "installing");

        crate::desktop::EXITING.store(true, std::sync::atomic::Ordering::SeqCst);
        let installer_path = installer.clone();
        let app_handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let mut command = Command::new(&installer_path);
            command.arg("/S");
            let _ = command.spawn();
            app_handle.exit(0);
        });
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, url);
        Err("Pembaruan otomatis hanya tersedia di Windows.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_numerically() {
        assert!(is_newer_version("0.2.0", "0.1.0"));
        assert!(is_newer_version("1.0.0", "0.9.9"));
        assert!(is_newer_version("0.1.10", "0.1.2"));
        assert!(is_newer_version("0.1.0.1", "0.1.0"));
        assert!(!is_newer_version("0.1.0", "0.1.0"));
        assert!(!is_newer_version("0.1.0", "0.1.1"));
        assert!(!is_newer_version("v0.1.0", "0.1.0"));
    }

    #[test]
    fn parse_version_strips_prefix_and_suffix() {
        assert_eq!(parse_version("v1.2.3"), vec![1, 2, 3]);
        assert_eq!(parse_version("0.1.0-beta.1"), vec![0, 1, 0]);
    }

    #[test]
    fn find_asset_url_selects_windows_and_android_assets() {
        let release = serde_json::json!({
            "assets": [
                { "browser_download_url": "https://example.com/Kirimsu-Linux.AppImage" },
                { "browser_download_url": "https://example.com/Kirimsu-Setup-Windows-x64.exe" },
                { "browser_download_url": "https://example.com/Kirimsu-Android-arm64.apk" }
            ]
        });
        assert_eq!(
            find_asset_url(&release, WINDOWS_ASSET_NAME).as_deref(),
            Some("https://example.com/Kirimsu-Setup-Windows-x64.exe")
        );
        assert_eq!(
            find_asset_url(&release, ANDROID_ASSET_NAME).as_deref(),
            Some("https://example.com/Kirimsu-Android-arm64.apk")
        );
    }

    #[test]
    fn find_asset_url_missing_falls_back_to_release_url() {
        let release = serde_json::json!({
            "assets": [
                { "browser_download_url": "https://example.com/Kirimsu-Linux.AppImage" }
            ]
        });
        let release_url = "https://github.com/Mambruk60/Kirimsu/releases/tag/v0.2.1";
        assert_eq!(find_asset_url(&release, WINDOWS_ASSET_NAME), None);
        assert_eq!(find_asset_url(&release, ANDROID_ASSET_NAME), None);

        let download_url =
            find_asset_url(&release, WINDOWS_ASSET_NAME).unwrap_or_else(|| release_url.to_string());
        let android_download_url = find_asset_url(&release, ANDROID_ASSET_NAME)
            .unwrap_or_else(|| release_url.to_string());
        assert_eq!(download_url, release_url);
        assert_eq!(android_download_url, release_url);
    }
}
