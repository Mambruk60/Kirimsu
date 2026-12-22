use crate::db;
use crate::discovery;
use crate::state::{
    normalize_avatar, sanitize_name, AppInfo, AppState, Config, GroupInfo, GroupJoinRequest,
    GroupJoinResult, GroupMember, NetworkInfo, TransferRecord, TrustedDevice, MAX_GROUP_MEMBERS,
};
use crate::transfer;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
#[cfg(not(target_os = "android"))]
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};
#[cfg(desktop)]
use tauri::Manager;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

/// Batas ukuran jawaban pemilik grup yang dibaca (satu baris JSON),
/// sejalan dengan batas header di sisi penerima.
const MAX_JOIN_RESPONSE_SIZE: u64 = 64 * 1024;
/// Batas waktu tiap pembacaan jawaban; koneksi yang macet cepat terdeteksi
/// tanpa memotong waktu tunggu keputusan pemilik grup.
const JOIN_READ_TIMEOUT: Duration = Duration::from_secs(30);
/// Batas keseluruhan menunggu jawaban: pemilik grup menunggu keputusan
/// pengguna sampai 300 detik, beri sedikit kelonggaran.
const JOIN_RESPONSE_DEADLINE: Duration = Duration::from_secs(310);
/// Batas waktu koneksi dan baca untuk PING antar perangkat: cukup singkat
/// agar UI tidak menunggu lama saat peer tidak merespons.
const PING_TIMEOUT: Duration = Duration::from_secs(1);
/// Batas ukuran jawaban pong yang dibaca (satu baris JSON kecil).
const MAX_PING_ACK_SIZE: u64 = 4 * 1024;

fn shared(state: &State<'_, Arc<AppState>>) -> Arc<AppState> {
    (**state).clone()
}

#[tauri::command]
pub fn get_config(state: State<'_, Arc<AppState>>) -> Result<Config, String> {
    shared(&state).config_snapshot()
}

#[tauri::command]
pub fn save_config(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    config: Config,
) -> Result<Config, String> {
    let app_state = shared(&state);
    let existing = app_state.config_snapshot()?;

    let mut normalized = config;
    if !(1..=5).contains(&normalized.avatar) {
        normalized.avatar = existing.avatar;
    }
    if normalized.machine_id.trim().is_empty() {
        normalized.machine_id = existing.machine_id.clone();
    }
    if normalized.save_path.trim().is_empty() {
        normalized.save_path = existing.save_path.clone();
    }

    {
        let conn = app_state
            .db
            .lock()
            .map_err(|_| "Basis data sedang terkunci, coba lagi.".to_string())?;
        db::save_config(&conn, &normalized)?;
    }

    app_state.replace_config(normalized.clone())?;
    crate::sync_tray_always_receive(&app, normalized.receive_enabled);
    Ok(normalized)
}

#[tauri::command]
pub fn get_network_info() -> Result<NetworkInfo, String> {
    let hostname = std::env::var("COMPUTERNAME")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            std::env::var("HOSTNAME")
                .ok()
                .filter(|value| !value.trim().is_empty())
        })
        .unwrap_or_else(|| "PC Saya".to_string());

    Ok(NetworkInfo {
        hostname,
        ips: discovery::local_ips(),
    })
}

#[tauri::command]
pub fn get_app_info(state: State<'_, Arc<AppState>>) -> Result<AppInfo, String> {
    let app_state = shared(&state);
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        data_dir: app_state.data_dir.to_string_lossy().into_owned(),
        db_path: app_state.db_path.to_string_lossy().into_owned(),
        receiver_port: app_state.receiver_port_value()?,
    })
}

#[tauri::command]
pub fn add_trusted_device(
    state: State<'_, Arc<AppState>>,
    name: String,
    ip: String,
    port: u16,
) -> Result<TrustedDevice, String> {
    let app_state = shared(&state);
    let conn = app_state
        .db
        .lock()
        .map_err(|_| "Basis data sedang terkunci, coba lagi.".to_string())?;
    db::add_trusted_device(&conn, &name, &ip, port)
}

#[tauri::command]
pub fn list_trusted_devices(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<TrustedDevice>, String> {
    let app_state = shared(&state);
    let conn = app_state
        .db
        .lock()
        .map_err(|_| "Basis data sedang terkunci, coba lagi.".to_string())?;
    db::list_trusted_devices(&conn)
}

#[tauri::command]
pub fn delete_trusted_device(
    state: State<'_, Arc<AppState>>,
    id: String,
) -> Result<(), String> {
    let app_state = shared(&state);
    let conn = app_state
        .db
        .lock()
        .map_err(|_| "Basis data sedang terkunci, coba lagi.".to_string())?;
    db::delete_trusted_device(&conn, &id)
}

#[tauri::command]
pub fn start_discovery(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    let app_state = shared(&state);
    // Nyalakan penerima terlebih dahulu (idempoten) agar peer yang
    // ditemukan benar-benar bisa menerima kiriman; gagal = kembalikan error.
    let _ = transfer::start_receiver(app.clone(), Arc::clone(&app_state))?;
    discovery::start_discovery(app, app_state)
}

#[tauri::command]
pub fn stop_discovery(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    discovery::stop_discovery(&shared(&state))
}

/// Kirim discover unicast ke satu IP (fallback saat broadcast diblokir
/// AP isolation, atau memeriksa IP tertentu secara manual).
#[tauri::command]
pub fn probe_peer(state: State<'_, Arc<AppState>>, ip: String) -> Result<(), String> {
    discovery::probe_peer(&shared(&state), &ip)
}

/// Pancarkan ulang perangkat yang dikenal dan kirim discover segera
/// (dipakai saat kembali dari ruang kirim tanpa menghentikan pemindaian).
#[tauri::command]
pub fn refresh_discovery(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<(), String> {
    discovery::refresh_discovery(&app, &shared(&state))
}

#[tauri::command]
pub fn start_receiver(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
) -> Result<u16, String> {
    transfer::start_receiver(app, shared(&state))
}

#[tauri::command]
pub fn stop_receiver(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    transfer::stop_receiver(&shared(&state))
}

#[tauri::command]
pub fn get_process_token(state: State<'_, Arc<AppState>>) -> Result<String, String> {
    Ok(shared(&state).process_token.clone())
}

#[tauri::command]
pub fn get_receiver_port(state: State<'_, Arc<AppState>>) -> Result<u16, String> {
    shared(&state).receiver_port_value()
}

/// Nyalakan/matikan penerima SEKALIGUS penemuan untuk preferensi
/// "Selalu Terima". Saat aktif, perangkat lain yang memindai langsung
/// melihat perangkat ini dan bisa mengirim berkas; saat nonaktif keduanya
/// dihentikan agar perangkat tidak lagi terlihat. Dipakai oleh menu tray.
/// Konfigurasi hanya disimpan setelah operasi berhasil, sehingga tanda
/// centang tray tidak pernah menandai aktif saat penemuan gagal.
pub fn apply_always_receive(
    app: &AppHandle,
    state: &Arc<AppState>,
    enabled: bool,
) -> Result<Config, String> {
    if enabled {
        // Penerima dulu (idempoten) agar peer yang menemukan perangkat ini
        // benar-benar bisa mengirim berkas, lalu penemuan.
        transfer::start_receiver(app.clone(), Arc::clone(state))?;
        discovery::start_discovery(app.clone(), Arc::clone(state))?;
    } else {
        // Hentikan penemuan lebih dulu agar perangkat berhenti terlihat,
        // lalu penerima.
        discovery::stop_discovery(state)?;
        transfer::stop_receiver(state)?;
    }

    let mut config = state.config_snapshot()?;
    config.receive_enabled = enabled;
    {
        let conn = state
            .db
            .lock()
            .map_err(|_| "Basis data sedang terkunci, coba lagi.".to_string())?;
        db::save_config(&conn, &config)?;
    }
    state.replace_config(config.clone())?;
    crate::sync_tray_always_receive(app, enabled);
    let _ = app.emit("always-receive-changed", enabled);
    Ok(config)
}

const HISTORY_POPUP_LABEL: &str = "history-popup";

/// Buka jendela popup riwayat (atau fokuskan bila sudah terbuka).
#[tauri::command]
#[allow(unreachable_code)]
pub fn open_history_popup(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        use tauri::{WebviewUrl, WebviewWindowBuilder};

        if let Some(window) = app.get_webview_window(HISTORY_POPUP_LABEL) {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            return Ok(());
        }

        WebviewWindowBuilder::new(
            &app,
            HISTORY_POPUP_LABEL,
            WebviewUrl::App("index.html?popup=history".into()),
        )
        .initialization_script("window.__kirimsuPopup = 'history';")
        .title("Riwayat Kirimsu")
        .inner_size(390.0, 560.0)
        .resizable(false)
        .always_on_top(true)
        .decorations(false)
        .center()
        .build()
        .map_err(|err| format!("Gagal membuka jendela riwayat: {err}"))?;
        return Ok(());
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Err("Jendela riwayat hanya tersedia di desktop.".to_string())
    }
}

#[tauri::command]
pub fn close_history_popup(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    if let Some(window) = app.get_webview_window(HISTORY_POPUP_LABEL) {
        window
            .close()
            .map_err(|err| format!("Gagal menutup jendela riwayat: {err}"))?;
    }
    let _ = &app;
    Ok(())
}

#[tauri::command]
pub fn open_main_window(app: AppHandle) -> Result<(), String> {
    crate::show_main_window(&app);
    Ok(())
}

/// Ambil path dari `--share` saat instance utama pertama kali diluncurkan.
#[tauri::command]
pub fn take_launch_share(state: State<'_, Arc<AppState>>) -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        let app_state = shared(&state);
        let mut guard = app_state
            .launch_share
            .lock()
            .map_err(|_| "Data permintaan berbagi sedang terkunci, coba lagi.".to_string())?;
        Ok(guard.take())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = &state;
        Ok(None)
    }
}

/// PING ringan antar perangkat: hubungkan ke port penerima peer, kirim
/// header ping, lalu tunggu balasan pong. Dipakai UI untuk menampilkan
/// status online/offline di ruang kirim tanpa mengirim berkas.
#[tauri::command]
pub fn ping_peer(ip: String, port: u16) -> Result<(), String> {
    let trimmed = ip.trim();
    if trimmed.is_empty() {
        return Err("Alamat IP perangkat tujuan belum diisi.".to_string());
    }
    if port == 0 {
        return Err("Port perangkat tujuan belum tersedia.".to_string());
    }

    let address = (trimmed, port)
        .to_socket_addrs()
        .map_err(|err| format!("Alamat perangkat '{trimmed}' tidak valid: {err}"))?
        .next()
        .ok_or_else(|| format!("Alamat perangkat '{trimmed}' tidak ditemukan."))?;

    let mut stream = TcpStream::connect_timeout(&address, PING_TIMEOUT).map_err(|err| {
        format!(
            "Perangkat {trimmed}:{port} tidak merespons: {err}. Pastikan kedua perangkat berada di jaringan yang sama dan penerima aktif."
        )
    })?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_write_timeout(Some(PING_TIMEOUT));
    stream
        .write_all(b"{\"kind\":\"ping\"}\n")
        .map_err(|err| format!("Gagal mengirim ping ke {trimmed}:{port}: {err}"))?;
    let _ = stream.flush();
    stream
        .set_read_timeout(Some(PING_TIMEOUT))
        .map_err(|err| format!("Gagal menyiapkan koneksi ping: {err}"))?;

    let mut reader = BufReader::new(stream).take(MAX_PING_ACK_SIZE);
    let mut ack = String::new();
    match reader.read_line(&mut ack) {
        Ok(0) => Err("Perangkat tujuan menutup koneksi tanpa menjawab ping.".to_string()),
        Ok(_) => {
            if ack.contains("pong") {
                Ok(())
            } else {
                Err("Jawaban ping dari perangkat tujuan tidak valid.".to_string())
            }
        }
        Err(err)
            if matches!(
                err.kind(),
                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
            ) =>
        {
            Err("Batas waktu menunggu jawaban ping habis.".to_string())
        }
        Err(err) => Err(format!("Gagal membaca jawaban ping: {err}")),
    }
}

#[tauri::command]
pub fn send_file(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    peer_ip: String,
    peer_port: u16,
    file_path: String,
) -> Result<String, String> {
    transfer::send_file(app, shared(&state), peer_ip, peer_port, file_path)
}

fn sanitize_cache_file_name(raw_name: &str) -> String {
    let path = Path::new(raw_name);
    let base = path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();

    let sanitized: String = base
        .chars()
        .map(|ch| {
            if matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                ch
            }
        })
        .collect();

    let trimmed = sanitized.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        "file".to_string()
    } else {
        trimmed.to_string()
    }
}

fn unique_cache_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }

    let path = Path::new(file_name);
    let stem = path
        .file_stem()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| file_name.to_string());
    let extension = path
        .extension()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();

    for counter in 1.. {
        let new_name = if extension.is_empty() {
            format!("{stem} ({counter})")
        } else {
            format!("{stem} ({counter}).{extension}")
        };
        let candidate = dir.join(&new_name);
        if !candidate.exists() {
            return candidate;
        }
    }
    candidate
}

#[tauri::command]
pub fn cache_file_bytes(
    state: State<'_, Arc<AppState>>,
    file_name: String,
    data: Vec<u8>,
) -> Result<String, String> {
    if data.is_empty() {
        return Err("Data berkas kosong: tidak ada berkas yang disimpan.".to_string());
    }

    let app_state = shared(&state);
    let cache_dir = app_state.data_dir.join("cache");
    fs::create_dir_all(&cache_dir).map_err(|err| {
        format!(
            "Gagal membuat folder cache berkas '{}': {err}",
            cache_dir.to_string_lossy()
        )
    })?;

    let safe_name = sanitize_cache_file_name(&file_name);
    let dest_path = unique_cache_path(&cache_dir, &safe_name);
    fs::write(&dest_path, &data).map_err(|err| {
        format!(
            "Gagal menyimpan berkas cache '{}': {err}",
            dest_path.to_string_lossy()
        )
    })?;

    Ok(dest_path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn cancel_transfer(state: State<'_, Arc<AppState>>, id: String) -> Result<(), String> {
    transfer::cancel_transfer(&shared(&state), &id)
}

#[tauri::command]
pub fn list_transfers(
    state: State<'_, Arc<AppState>>,
    limit: Option<i64>,
) -> Result<Vec<TransferRecord>, String> {
    let app_state = shared(&state);
    let effective_limit = limit.unwrap_or(100);
    let conn = app_state
        .db
        .lock()
        .map_err(|_| "Basis data sedang terkunci, coba lagi.".to_string())?;
    db::list_transfers(&conn, effective_limit)
}

#[tauri::command]
pub fn clear_transfers(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let app_state = shared(&state);
    let conn = app_state
        .db
        .lock()
        .map_err(|_| "Basis data sedang terkunci, coba lagi.".to_string())?;
    db::clear_transfers(&conn)
}

#[tauri::command]
#[allow(unreachable_code)]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    let target = Path::new(&path);
    if !target.exists() {
        return Err(format!("Path tidak ditemukan: {path}"));
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg("/select,")
            .arg(&path)
            .spawn()
            .map_err(|err| format!("Gagal membuka Explorer untuk '{path}': {err}"))?;
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn()
            .map_err(|err| format!("Gagal membuka Finder untuk '{path}': {err}"))?;
    }

    #[cfg(target_os = "android")]
    {
        // Di Android berkas tersimpan di folder data aplikasi;
        // tampilkan pesan yang jelas alih-alih mencoba membuka file manager.
        return Err(format!(
            "Berkas tersimpan di folder data aplikasi: {path}. Gunakan panel Terima untuk melihatnya."
        ));
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "android")))]
    {
        let folder = target
            .parent()
            .map(|parent| parent.to_string_lossy().into_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| path.clone());
        Command::new("xdg-open")
            .arg(&folder)
            .spawn()
            .map_err(|err| format!("Gagal membuka folder untuk '{path}': {err}"))?;
    }

    let _ = target;
    Ok(())
}

#[tauri::command]
pub fn ensure_save_dir(state: State<'_, Arc<AppState>>) -> Result<String, String> {
    let app_state = shared(&state);
    let config = app_state.config_snapshot()?;
    if config.save_path.trim().is_empty() {
        return Err("Folder penyimpanan belum diatur.".to_string());
    }
    fs::create_dir_all(&config.save_path).map_err(|err| {
        format!(
            "Gagal membuat folder penyimpanan '{}': {err}",
            config.save_path
        )
    })?;
    Ok(config.save_path)
}

/* ---------- Grup kirim ---------- */

fn locked_group_error() -> String {
    "Data grup sedang terkunci, coba lagi.".to_string()
}

fn normalized_group_name(name: &str) -> String {
    let trimmed = sanitize_name(name);
    if trimmed.is_empty() {
        "Grup".to_string()
    } else {
        trimmed
    }
}

#[tauri::command]
pub fn get_group(state: State<'_, Arc<AppState>>) -> Result<Option<GroupInfo>, String> {
    let app_state = shared(&state);
    let guard = app_state.group.lock().map_err(|_| locked_group_error())?;
    Ok(guard.clone())
}

#[tauri::command]
pub fn create_group(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    name: String,
    avatar: i32,
) -> Result<GroupInfo, String> {
    let app_state = shared(&state);

    // Ganti grup lama bila ada: permintaan bergabung yang masih menunggu
    // dijawab penolakan agar thread penerimanya tidak menggantung.
    app_state.drain_pending_joins("Grup sebelumnya telah ditutup.");

    let group = GroupInfo {
        id: Uuid::new_v4().to_string(),
        name: normalized_group_name(&name),
        avatar: normalize_avatar(avatar),
        members: Vec::new(),
    };

    {
        let mut guard = app_state.group.lock().map_err(|_| locked_group_error())?;
        *guard = Some(group.clone());
    }

    // Best-effort: penerima harus aktif agar permintaan bergabung lewat TCP
    // bisa masuk. Kegagalan di sini tidak menggagalkan pembuatan grup.
    let _ = transfer::start_receiver(app, Arc::clone(&app_state));

    Ok(group)
}

#[tauri::command]
pub fn update_group(
    state: State<'_, Arc<AppState>>,
    name: String,
    avatar: i32,
) -> Result<GroupInfo, String> {
    let app_state = shared(&state);
    let mut guard = app_state.group.lock().map_err(|_| locked_group_error())?;
    let group = guard
        .as_mut()
        .ok_or_else(|| "Belum ada grup aktif.".to_string())?;
    group.name = normalized_group_name(&name);
    group.avatar = normalize_avatar(avatar);
    Ok(group.clone())
}

#[tauri::command]
pub fn close_group(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let app_state = shared(&state);
    {
        let mut guard = app_state.group.lock().map_err(|_| locked_group_error())?;
        *guard = None;
    }
    app_state.drain_pending_joins("Grup ditutup.");
    Ok(())
}

#[tauri::command]
pub fn add_group_member(
    state: State<'_, Arc<AppState>>,
    peer_id: String,
) -> Result<GroupInfo, String> {
    let app_state = shared(&state);

    let peer = {
        let peers = app_state
            .peers
            .lock()
            .map_err(|_| "Daftar perangkat sedang terkunci, coba lagi.".to_string())?;
        peers
            .get(&peer_id)
            .cloned()
            .or_else(|| peers.values().find(|peer| peer.id == peer_id).cloned())
    }
    .ok_or_else(|| {
        "Perangkat tidak ditemukan. Pastikan perangkat masih terlihat di sekitar.".to_string()
    })?;

    let mut guard = app_state.group.lock().map_err(|_| locked_group_error())?;
    let group = guard
        .as_mut()
        .ok_or_else(|| "Belum ada grup aktif.".to_string())?;

    if group
        .members
        .iter()
        .any(|member| member.machine_id == peer.machine_id)
    {
        return Err("Perangkat sudah menjadi anggota grup.".to_string());
    }
    if group.members.len() >= MAX_GROUP_MEMBERS {
        return Err("Grup penuh (maksimum 32 anggota).".to_string());
    }

    group.members.push(GroupMember {
        machine_id: peer.machine_id,
        name: sanitize_name(&peer.name),
        avatar: normalize_avatar(peer.avatar),
        ip: peer.ip,
        port: peer.port,
    });

    Ok(group.clone())
}

#[tauri::command]
pub fn remove_group_member(
    state: State<'_, Arc<AppState>>,
    machine_id: String,
) -> Result<GroupInfo, String> {
    let app_state = shared(&state);
    let mut guard = app_state.group.lock().map_err(|_| locked_group_error())?;
    let group = guard
        .as_mut()
        .ok_or_else(|| "Belum ada grup aktif.".to_string())?;

    let before = group.members.len();
    group
        .members
        .retain(|member| member.machine_id != machine_id);
    if group.members.len() == before {
        return Err("Anggota tidak ditemukan di grup.".to_string());
    }

    Ok(group.clone())
}

#[tauri::command]
pub fn list_group_join_requests(
    state: State<'_, Arc<AppState>>,
) -> Result<Vec<GroupJoinRequest>, String> {
    let app_state = shared(&state);
    let pending = app_state.pending_joins.lock().map_err(|_| {
        "Data permintaan bergabung sedang terkunci, coba lagi.".to_string()
    })?;
    let mut requests: Vec<GroupJoinRequest> = pending
        .values()
        .map(|pending| pending.request.clone())
        .collect();
    requests.sort_by_key(|request| request.created_at);
    Ok(requests)
}

#[tauri::command]
pub fn respond_group_join(
    state: State<'_, Arc<AppState>>,
    request_id: String,
    accept: bool,
) -> Result<Option<GroupInfo>, String> {
    let app_state = shared(&state);

    // Ambil (dan hapus) pending lebih dulu agar thread penerima tidak
    // menunggu lagi setelah keputusan ini.
    let pending = {
        let mut guard = app_state.pending_joins.lock().map_err(|_| {
            "Data permintaan bergabung sedang terkunci, coba lagi.".to_string()
        })?;
        guard.remove(&request_id)
    };
    let pending = pending.ok_or_else(|| {
        "Permintaan bergabung tidak ditemukan atau sudah kedaluwarsa.".to_string()
    })?;

    let mut result = GroupJoinResult {
        accepted: false,
        reason: "Permintaan bergabung ditolak.".to_string(),
    };
    let mut latest: Option<GroupInfo> = None;

    if accept {
        let mut guard = app_state.group.lock().map_err(|_| locked_group_error())?;
        match guard.as_mut() {
            // Grup bisa sudah diganti/ditutup sejak permintaan masuk.
            Some(group) if group.id != pending.request.group_id => {
                result = GroupJoinResult {
                    accepted: false,
                    reason: "Grup tidak ditemukan.".to_string(),
                };
            }
            Some(group) if group.members.len() >= MAX_GROUP_MEMBERS => {
                result = GroupJoinResult {
                    accepted: false,
                    reason: "Grup penuh (maksimum 32 anggota).".to_string(),
                };
            }
            Some(group) => {
                let already_member = group
                    .members
                    .iter()
                    .any(|member| member.machine_id == pending.request.machine_id);
                if already_member {
                    result = GroupJoinResult {
                        accepted: true,
                        reason: "Sudah menjadi anggota.".to_string(),
                    };
                } else {
                    group.members.push(GroupMember {
                        machine_id: pending.request.machine_id.clone(),
                        name: pending.request.name.clone(),
                        avatar: normalize_avatar(pending.request.avatar),
                        ip: pending.request.ip.clone(),
                        port: pending.request.port,
                    });
                    result = GroupJoinResult {
                        accepted: true,
                        reason: String::new(),
                    };
                }
                latest = Some(group.clone());
            }
            None => {
                result = GroupJoinResult {
                    accepted: false,
                    reason: "Grup tidak ditemukan.".to_string(),
                };
            }
        }
    }

    // Abaikan bila thread penerima sudah pergi (kedaluwarsa/putus).
    let _ = pending.decision.send(result);

    Ok(latest)
}

fn connect_group_owner(owner_ip: &str, owner_port: u16) -> Result<TcpStream, String> {
    if owner_port == 0 {
        return Err("Port grup tujuan belum tersedia.".to_string());
    }

    let addresses: Vec<SocketAddr> = if let Ok(ip) = owner_ip.parse::<IpAddr>() {
        vec![SocketAddr::new(ip, owner_port)]
    } else {
        (owner_ip, owner_port)
            .to_socket_addrs()
            .map_err(|err| format!("Alamat grup '{owner_ip}' tidak valid: {err}"))?
            .collect()
    };

    let mut last_error = format!("Alamat grup '{owner_ip}' tidak ditemukan.");
    for address in addresses {
        match TcpStream::connect_timeout(&address, Duration::from_secs(15)) {
            Ok(stream) => return Ok(stream),
            Err(err) => last_error = err.to_string(),
        }
    }

    Err(format!(
        "Gagal menghubungkan ke grup {owner_ip}:{owner_port}: {last_error}. Pastikan perangkat berada di jaringan yang sama."
    ))
}

#[tauri::command]
pub async fn request_group_join(
    state: State<'_, Arc<AppState>>,
    group_id: String,
    owner_ip: String,
    owner_port: u16,
) -> Result<GroupJoinResult, String> {
    let app_state = shared(&state);

    if group_id.trim().is_empty() {
        return Err("ID grup tidak valid.".to_string());
    }
    if owner_ip.trim().is_empty() {
        return Err("Alamat IP pemilik grup belum diisi.".to_string());
    }

    // Port receiver perangkat ini diumumkan ke pemilik grup agar anggota
    // yang diterima bisa langsung dikirimi berkas.
    let port = app_state.receiver_port_value()?;
    if port == 0 {
        return Err("Nyalakan penerima terlebih dahulu.".to_string());
    }
    let config = app_state.config_snapshot()?;

    let group_id = group_id.trim().to_string();
    let owner_ip = owner_ip.trim().to_string();

    // IO jaringan (connect + menunggu keputusan pemilik grup) dijalankan di
    // thread blocking agar tidak menahan worker async runtime.
    tauri::async_runtime::spawn_blocking(move || {
        join_group_blocking(&group_id, &owner_ip, owner_port, port, config)
    })
    .await
    .map_err(|err| format!("Gagal menjalankan permintaan bergabung: {err}"))?
}

fn join_group_blocking(
    group_id: &str,
    owner_ip: &str,
    owner_port: u16,
    port: u16,
    config: Config,
) -> Result<GroupJoinResult, String> {
    let mut stream = connect_group_owner(owner_ip, owner_port)?;
    let _ = stream.set_nodelay(true);
    let _ = stream.set_write_timeout(Some(Duration::from_secs(15)));

    let display_name = if config.user_name.trim().is_empty() {
        "Saya".to_string()
    } else {
        sanitize_name(&config.user_name)
    };
    let request = serde_json::json!({
        "kind": "joinRequest",
        "groupId": group_id,
        "machineId": config.machine_id,
        "name": display_name,
        "avatar": normalize_avatar(config.avatar),
        "port": port,
    });
    let line = serde_json::to_string(&request)
        .map_err(|err| format!("Gagal membuat permintaan bergabung: {err}"))?;
    stream
        .write_all(format!("{line}\n").as_bytes())
        .map_err(|err| format!("Gagal mengirim permintaan bergabung: {err}"))?;
    let _ = stream.flush();

    // Pemilik grup menunggu keputusan pengguna sampai 300 detik. Tiap
    // pembacaan dibatasi JOIN_READ_TIMEOUT agar koneksi macet cepat
    // terdeteksi, sedangkan batas keseluruhan tetap memberi waktu keputusan.
    stream
        .set_read_timeout(Some(JOIN_READ_TIMEOUT))
        .map_err(|err| format!("Gagal menyiapkan koneksi grup: {err}"))?;

    let mut reader = BufReader::new(stream).take(MAX_JOIN_RESPONSE_SIZE);
    let mut response_line = String::new();
    let deadline = Instant::now() + JOIN_RESPONSE_DEADLINE;
    let read = loop {
        match reader.read_line(&mut response_line) {
            Ok(count) => break count,
            Err(err)
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                if Instant::now() >= deadline {
                    return Err("Batas waktu menunggu jawaban pemilik grup habis.".to_string());
                }
            }
            Err(err) => return Err(format!("Gagal membaca jawaban pemilik grup: {err}")),
        }
    };
    if read == 0 {
        return Err("Pemilik grup menutup koneksi tanpa jawaban.".to_string());
    }
    if response_line.len() as u64 >= MAX_JOIN_RESPONSE_SIZE && !response_line.ends_with('\n') {
        return Err("Jawaban pemilik grup terlalu panjang.".to_string());
    }

    let value: serde_json::Value = serde_json::from_str(response_line.trim())
        .map_err(|_| "Jawaban pemilik grup tidak valid.".to_string())?;
    Ok(GroupJoinResult {
        accepted: value
            .get("accepted")
            .and_then(|item| item.as_bool())
            .unwrap_or(false),
        reason: value
            .get("reason")
            .and_then(|item| item.as_str())
            .unwrap_or("")
            .to_string(),
    })
}
