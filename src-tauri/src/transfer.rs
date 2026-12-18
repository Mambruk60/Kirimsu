use crate::db;
use crate::state::{
    AppState, GroupJoinRequest, GroupJoinResult, PendingJoin, TransferProgressEvent,
    TransferRecord, MAX_GROUP_MEMBERS, MAX_PENDING_JOINS,
};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::channel;
use std::sync::Arc;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use uuid::Uuid;

pub const DEFAULT_RECEIVER_PORT: u16 = 53318;
const CHUNK_SIZE: usize = 64 * 1024;
const MAX_HEADER_SIZE: usize = 64 * 1024;
/// Batas koneksi penerimaan yang diproses bersamaan; kelebihan koneksi
/// langsung ditutup agar thread tidak menumpuk.
const MAX_CONCURRENT_RECEIVES: usize = 8;
/// Penghitung koneksi penerimaan aktif (lihat [`ReceiveSlot`]).
static ACTIVE_RECEIVES: AtomicUsize = AtomicUsize::new(0);
/// Batas waktu baca per potongan data dari pengirim. Direset setiap ada
/// kemajuan, jadi hanya berlaku saat koneksi benar-benar diam.
const RECEIVE_READ_TIMEOUT: Duration = Duration::from_secs(60);
/// Maksimum kegagalan baca sementara berturut-turut sebelum transfer
/// digagalkan: 60 detik × 3 = ±3 menit tanpa kemajuan (dulu >16 jam).
const MAX_TRANSIENT_RETRIES: u32 = 3;
/// Batas waktu pemilik grup menunggu keputusan sebelum menolak permintaan.
const JOIN_DECISION_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransferHeader {
    machine_id: String,
    sender_name: String,
    file_name: String,
    file_size: i64,
}

/// Hasil klasifikasi satu baris header koneksi masuk: permintaan bergabung
/// grup, ping antar perangkat, atau header transfer berkas biasa.
enum ReceiveHeader {
    Join(serde_json::Value),
    Ping,
    File(TransferHeader),
}

/// Klasifikasi header koneksi masuk. Pengirim lama tidak mengirim `kind`,
/// sehingga selain `joinRequest`/`ping` selalu diperlakukan sebagai transfer
/// berkas (jenis tak dikenal tetap gagal di parse berkas, seperti sebelumnya).
fn parse_receive_header(line: &str) -> Option<ReceiveHeader> {
    let value: serde_json::Value = serde_json::from_str(line).ok()?;
    match value.get("kind").and_then(|kind| kind.as_str()) {
        Some("joinRequest") => return Some(ReceiveHeader::Join(value)),
        Some("ping") => return Some(ReceiveHeader::Ping),
        _ => {}
    }
    serde_json::from_value(value).ok().map(ReceiveHeader::File)
}

/// Balasan satu baris untuk ping antar perangkat. Pengirim cukup mencari
/// kata "pong", lalu koneksi ditutup oleh penerima.
fn write_ping_ack(stream: &mut TcpStream) {
    let _ = stream.write_all(b"{\"kind\":\"pong\"}\n");
    let _ = stream.flush();
}

/// Satu baris respons yang ditulis pemilik grup sebelum menutup soket.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JoinResponse {
    kind: &'static str,
    accepted: bool,
    reason: String,
}

fn write_join_response(stream: &mut TcpStream, result: &GroupJoinResult) {
    let response = JoinResponse {
        kind: "joinResponse",
        accepted: result.accepted,
        reason: result.reason.clone(),
    };
    if let Ok(text) = serde_json::to_string(&response) {
        let _ = stream.write_all(format!("{text}\n").as_bytes());
        let _ = stream.flush();
    }
}

/// Baris ack satu arah dari penerima setelah transfer selesai/gagal.
/// Pengirim lama mengabaikannya; pengirim baru menunggunya sebentar
/// untuk membedakan "terkirim" vs "gagal disimpan penerima".
fn write_transfer_ack(stream: &mut TcpStream, committed: bool) {
    let status = if committed { "completed" } else { "failed" };
    let line = format!("{{\"kind\":\"transferAck\",\"status\":\"{status}\"}}\n");
    let _ = stream.write_all(line.as_bytes());
    let _ = stream.flush();
}

fn ack_indicates_failure(text: &str) -> bool {
    text.contains("\"status\":\"failed\"") || text.contains("\"status\": \"failed\"")
}

fn value_str<'a>(value: &'a serde_json::Value, key: &str) -> &'a str {
    value.get(key).and_then(|item| item.as_str()).unwrap_or("")
}

fn value_i32(value: &serde_json::Value, key: &str, fallback: i32) -> i32 {
    value
        .get(key)
        .and_then(|item| item.as_i64())
        .map(|number| number.clamp(i32::MIN as i64, i32::MAX as i64) as i32)
        .unwrap_or(fallback)
}

fn value_port(value: &serde_json::Value) -> u16 {
    value
        .get("port")
        .and_then(|item| item.as_u64())
        .map(|port| port.min(u16::MAX as u64) as u16)
        .unwrap_or(0)
}

/// Tangani permintaan bergabung grup pada koneksi receiver yang sama:
/// validasi, daftarkan sebagai pending, minta persetujuan pemilik lewat event
/// `group-join-request`, tunggu keputusan, lalu tulis respons JSON satu baris.
fn handle_join_request(
    app: &AppHandle,
    state: &Arc<AppState>,
    stream: &mut TcpStream,
    peer_addr: SocketAddr,
    header: &serde_json::Value,
) {
    let group_id = value_str(header, "groupId").trim().to_string();
    let machine_id = value_str(header, "machineId").trim().to_string();
    let name = crate::state::sanitize_name(value_str(header, "name"));
    let avatar = crate::state::normalize_avatar(value_i32(header, "avatar", 1));
    let port = value_port(header);

    // 1. Harus ada grup aktif milik perangkat ini dengan id yang cocok.
    let group = {
        let snapshot = match state.group.lock() {
            Ok(guard) => guard.clone(),
            Err(_) => None,
        };
        match snapshot {
            Some(group) if group.id == group_id => group,
            _ => {
                write_join_response(
                    stream,
                    &GroupJoinResult {
                        accepted: false,
                        reason: "Grup tidak ditemukan.".to_string(),
                    },
                );
                return;
            }
        }
    };

    if machine_id.is_empty() {
        write_join_response(
            stream,
            &GroupJoinResult {
                accepted: false,
                reason: "Permintaan bergabung tidak valid.".to_string(),
            },
        );
        return;
    }

    // 2. Sudah anggota: tidak perlu persetujuan lagi.
    if group
        .members
        .iter()
        .any(|member| member.machine_id == machine_id)
    {
        write_join_response(
            stream,
            &GroupJoinResult {
                accepted: true,
                reason: "Sudah menjadi anggota.".to_string(),
            },
        );
        return;
    }

    // 3. Batas anggota.
    if group.members.len() >= MAX_GROUP_MEMBERS {
        write_join_response(
            stream,
            &GroupJoinResult {
                accepted: false,
                reason: "Grup penuh (maksimum 32 anggota).".to_string(),
            },
        );
        return;
    }

    let request = GroupJoinRequest {
        id: Uuid::new_v4().to_string(),
        group_id,
        machine_id,
        name,
        avatar,
        ip: peer_addr.ip().to_string(),
        port,
        created_at: db::now_epoch(),
    };

    // 4–5. Cek batas pending dan daftarkan secara atomik, lalu lepas lock
    // sebelum menunggu keputusan pengguna.
    let (sender, receiver) = channel();
    {
        let mut pending = match state.pending_joins.lock() {
            Ok(guard) => guard,
            Err(_) => {
                write_join_response(
                    stream,
                    &GroupJoinResult {
                        accepted: false,
                        reason: "Data grup sedang terkunci, coba lagi.".to_string(),
                    },
                );
                return;
            }
        };
        if pending.len() >= MAX_PENDING_JOINS {
            drop(pending);
            write_join_response(
                stream,
                &GroupJoinResult {
                    accepted: false,
                    reason: "Terlalu banyak permintaan bergabung. Coba lagi nanti.".to_string(),
                },
            );
            return;
        }
        pending.insert(
            request.id.clone(),
            PendingJoin {
                request: request.clone(),
                decision: sender,
            },
        );
    }

    let _ = app.emit("group-join-request", request.clone());

    let result = match receiver.recv_timeout(JOIN_DECISION_TIMEOUT) {
        Ok(result) => result,
        Err(_) => GroupJoinResult {
            accepted: false,
            reason: "Permintaan bergabung kedaluwarsa.".to_string(),
        },
    };

    // 6. Jawab pemohon, lalu bersihkan pending bila masih tersisa.
    write_join_response(stream, &result);
    if let Ok(mut pending) = state.pending_joins.lock() {
        pending.remove(&request.id);
    }
}

#[derive(Debug, PartialEq, Eq)]
enum LoopKind {
    Completed,
    Cancelled,
    Failed,
}

#[allow(dead_code)]
pub fn is_receiver_running(state: &AppState) -> Result<bool, String> {
    let guard = state
        .receiver_stop
        .lock()
        .map_err(|_| "Penanda penerima berkas sedang terkunci, coba lagi.".to_string())?;
    Ok(match guard.as_ref() {
        Some(flag) => !flag.load(Ordering::SeqCst),
        None => false,
    })
}

pub fn start_receiver(app: AppHandle, state: Arc<AppState>) -> Result<u16, String> {
    let mut slot = state
        .receiver_stop
        .lock()
        .map_err(|_| "Penanda penerima berkas sedang terkunci, coba lagi.".to_string())?;

    if let Some(flag) = slot.as_ref() {
        if !flag.load(Ordering::SeqCst) {
            let existing_port = state.receiver_port_value()?;
            drop(slot);
            return Ok(existing_port);
        }
    }

    let listener = match TcpListener::bind(("0.0.0.0", DEFAULT_RECEIVER_PORT)) {
        Ok(listener) => listener,
        Err(_) => TcpListener::bind(("0.0.0.0", 0)).map_err(|err| {
            format!("Gagal membuka port penerima berkas: {err}")
        })?,
    };

    let actual_port = listener
        .local_addr()
        .map_err(|err| format!("Gagal membaca port penerima berkas: {err}"))?
        .port();

    listener
        .set_nonblocking(true)
        .map_err(|err| format!("Gagal mengatur soket penerima berkas: {err}"))?;

    let stop = Arc::new(AtomicBool::new(false));
    *slot = Some(Arc::clone(&stop));
    drop(slot);

    state.set_receiver_port(actual_port)?;

    let thread_state = Arc::clone(&state);
    let handle = thread::spawn(move || {
        run_receiver_loop(app, thread_state, listener, stop);
    });
    if let Ok(mut slot) = state.receiver_thread.lock() {
        *slot = Some(handle);
    }

    Ok(actual_port)
}

pub fn stop_receiver(state: &AppState) -> Result<(), String> {
    let flag = {
        let mut slot = state
            .receiver_stop
            .lock()
            .map_err(|_| "Penanda penerima berkas sedang terkunci, coba lagi.".to_string())?;
        slot.take()
    };
    if let Some(flag) = flag {
        flag.store(true, Ordering::SeqCst);
    }
    // Tunggu thread penerima benar-benar berhenti (listener lepas) SEBELUM
    // mereset port: restart cepat setelah stop tidak boleh gagal bind lalu
    // jatuh ke port acak sementara peer masih memegang port lama.
    let handle = state
        .receiver_thread
        .lock()
        .ok()
        .and_then(|mut slot| slot.take());
    if let Some(handle) = handle {
        let _ = handle.join();
    }
    state.set_receiver_port(0)?;
    Ok(())
}

pub fn cancel_transfer(state: &AppState, id: &str) -> Result<(), String> {
    match state.cancel_flag(id) {
        Some(flag) => {
            flag.store(true, Ordering::SeqCst);
            Ok(())
        }
        None => Err(format!("Transfer dengan ID '{id}' tidak ditemukan atau sudah selesai.")),
    }
}

/// Slot RAII untuk satu koneksi penerimaan aktif. Hitungan tetap turun
/// walau thread berakhir karena panic, sehingga slot tidak bocor.
struct ReceiveSlot;

impl ReceiveSlot {
    fn acquire() -> Option<Self> {
        let mut current = ACTIVE_RECEIVES.load(Ordering::SeqCst);
        loop {
            if current >= MAX_CONCURRENT_RECEIVES {
                return None;
            }
            match ACTIVE_RECEIVES.compare_exchange(
                current,
                current + 1,
                Ordering::SeqCst,
                Ordering::SeqCst,
            ) {
                Ok(_) => return Some(ReceiveSlot),
                Err(actual) => current = actual,
            }
        }
    }
}

impl Drop for ReceiveSlot {
    fn drop(&mut self) {
        ACTIVE_RECEIVES.fetch_sub(1, Ordering::SeqCst);
    }
}

fn run_receiver_loop(
    app: AppHandle,
    state: Arc<AppState>,
    listener: TcpListener,
    stop: Arc<AtomicBool>,
) {
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((stream, peer_addr)) => {
                // Batasi koneksi bersamaan: koneksi berlebih ditutup cepat
                // tanpa membuat thread baru.
                let slot = match ReceiveSlot::acquire() {
                    Some(slot) => slot,
                    None => {
                        let _ = stream.shutdown(std::net::Shutdown::Both);
                        continue;
                    }
                };
                let app_clone = app.clone();
                let state_clone = Arc::clone(&state);
                // Pakai Builder agar kegagalan membuat thread tidak panic
                // (release memakai panic = abort).
                let spawned = thread::Builder::new().spawn(move || {
                    let _slot = slot;
                    handle_receive_connection(app_clone, state_clone, stream, peer_addr);
                });
                if let Err(err) = spawned {
                    crate::diag_log(
                        &state.data_dir,
                        &format!("[transfer] gagal membuat thread penerima: {err}"),
                    );
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(100));
            }
            Err(_) => {
                thread::sleep(Duration::from_millis(100));
            }
        }
    }
}

fn percent(done: i64, total: i64) -> i64 {
    if total <= 0 {
        return 100;
    }
    ((done.saturating_mul(100)) / total).clamp(0, 100)
}

fn emit_progress(app: &AppHandle, id: &str, progress: i64, status: &str) {
    let _ = app.emit(
        "transfer-progress",
        TransferProgressEvent {
            id: id.to_string(),
            progress,
            status: status.to_string(),
        },
    );
}

fn update_progress(state: &AppState, id: &str, progress: i64) {
    if let Ok(conn) = state.db.lock() {
        let _ = db::update_transfer_progress(&conn, id, progress);
    }
}

fn finish_record(
    state: &AppState,
    id: &str,
    status: &str,
    progress: i64,
    error: Option<String>,
) {
    if let Ok(conn) = state.db.lock() {
        let _ = db::finish_transfer(&conn, id, status, progress, error);
    }
}

pub fn send_file(
    app: AppHandle,
    state: Arc<AppState>,
    peer_ip: String,
    peer_port: u16,
    file_path: String,
) -> Result<String, String> {
    if peer_ip.trim().is_empty() {
        return Err("Alamat IP perangkat tujuan belum diisi.".to_string());
    }
    if peer_port == 0 {
        return Err(
            "Perangkat tujuan belum menyalakan penerima. Aktifkan 'Terima' di perangkat tujuan, lalu coba lagi."
                .to_string(),
        );
    }

    let path = PathBuf::from(&file_path);
    if !path.is_file() {
        return Err(format!(
            "Berkas tidak ditemukan atau bukan berkas: {file_path}"
        ));
    }

    let metadata = fs::metadata(&path)
        .map_err(|err| format!("Gagal membaca informasi berkas '{file_path}': {err}"))?;
    let file_size = metadata.len() as i64;
    let file_name = path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "file".to_string());

    let transfer_id = Uuid::new_v4().to_string();

    let peer_name = {
        let fallback = peer_ip.trim().to_string();
        match state.peers.lock() {
            Ok(peers) => peers
                .values()
                .find(|peer| peer.ip == peer_ip.trim())
                .map(|peer| peer.name.clone())
                .filter(|name| !name.trim().is_empty())
                .unwrap_or(fallback),
            Err(_) => fallback,
        }
    };

    let config = state.config_snapshot()?;
    let sender_name = if config.user_name.trim().is_empty() {
        "Saya".to_string()
    } else {
        config.user_name.clone()
    };

    let record = TransferRecord {
        id: transfer_id.clone(),
        direction: "send".to_string(),
        peer_name,
        peer_ip: peer_ip.trim().to_string(),
        file_name: file_name.clone(),
        file_size,
        status: "active".to_string(),
        progress: 0,
        created_at: db::now_epoch(),
        finished_at: None,
        error: None,
        dest_path: None,
    };

    {
        let conn = state
            .db
            .lock()
            .map_err(|_| "Basis data sedang terkunci, coba lagi.".to_string())?;
        db::insert_transfer(&conn, &record)?;
    }

    let cancel_flag = state.register_cancel_flag(&transfer_id)?;

    let app_clone = app.clone();
    let state_clone = Arc::clone(&state);
    let peer_ip_owned = peer_ip.trim().to_string();
    thread::spawn(move || {
        run_send(
            app_clone,
            state_clone,
            transfer_id,
            cancel_flag,
            peer_ip_owned,
            peer_port,
            path,
            file_name,
            file_size,
            sender_name,
            config.machine_id,
        );
    });

    Ok(record.id)
}

fn connect_peer(peer_ip: &str, peer_port: u16) -> Result<TcpStream, String> {
    if let Ok(ip) = peer_ip.parse::<IpAddr>() {
        let addr = SocketAddr::new(ip, peer_port);
        TcpStream::connect_timeout(&addr, Duration::from_secs(15))
            .map_err(|err| err.to_string())
    } else {
        TcpStream::connect((peer_ip, peer_port)).map_err(|err| err.to_string())
    }
}

#[allow(clippy::too_many_arguments)]
fn run_send(
    app: AppHandle,
    state: Arc<AppState>,
    id: String,
    cancel_flag: Arc<AtomicBool>,
    peer_ip: String,
    peer_port: u16,
    path: PathBuf,
    file_name: String,
    file_size: i64,
    sender_name: String,
    machine_id: String,
) {
    let (kind, sent, error) = do_send(
        &app,
        &state,
        &id,
        &cancel_flag,
        &peer_ip,
        peer_port,
        &path,
        &file_name,
        file_size,
        &sender_name,
        &machine_id,
    );

    let final_progress = percent(sent, file_size);
    let (status, final_error): (&str, Option<String>) = match kind {
        LoopKind::Completed => ("completed", None),
        LoopKind::Cancelled => (
            "cancelled",
            Some("Pengiriman dibatalkan oleh pengguna.".to_string()),
        ),
        LoopKind::Failed => ("failed", error),
    };

    finish_record(&state, &id, status, final_progress, final_error);
    emit_progress(&app, &id, final_progress, status);
    state.remove_cancel_flag(&id);
}

#[allow(clippy::too_many_arguments)]
fn do_send(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    cancel_flag: &AtomicBool,
    peer_ip: &str,
    peer_port: u16,
    path: &Path,
    file_name: &str,
    file_size: i64,
    sender_name: &str,
    machine_id: &str,
) -> (LoopKind, i64, Option<String>) {
    let mut sent: i64 = 0;

    if cancel_flag.load(Ordering::SeqCst) {
        return (LoopKind::Cancelled, sent, None);
    }

    let mut stream = match connect_peer(peer_ip, peer_port) {
        Ok(stream) => stream,
        Err(err) => {
            return (
                LoopKind::Failed,
                sent,
                Some(format!(
                    "Gagal menghubungkan ke {peer_ip}:{peer_port}: {err}. Pastikan kedua perangkat berada di jaringan yang sama (hotspot/Wi-Fi) dan perangkat tujuan sudah mengaktifkan 'Terima', lalu coba lagi."
                )),
            )
        }
    };
    let _ = stream.set_nodelay(true);

    let header = TransferHeader {
        machine_id: machine_id.to_string(),
        sender_name: sender_name.to_string(),
        file_name: file_name.to_string(),
        file_size,
    };
    let header_line = match serde_json::to_string(&header) {
        Ok(text) => format!("{text}\n"),
        Err(err) => {
            return (
                LoopKind::Failed,
                sent,
                Some(format!("Gagal membuat header berkas: {err}")),
            )
        }
    };

    if let Err(err) = stream.write_all(header_line.as_bytes()) {
        return (
            LoopKind::Failed,
            sent,
            Some(format!("Gagal mengirim header berkas: {err}")),
        );
    }

    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(err) => {
            return (
                LoopKind::Failed,
                sent,
                Some(format!("Gagal membuka berkas untuk dikirim: {err}")),
            )
        }
    };

    let mut buffer = vec![0u8; CHUNK_SIZE];
    loop {
        if cancel_flag.load(Ordering::SeqCst) {
            return (LoopKind::Cancelled, sent, None);
        }

        match file.read(&mut buffer) {
            Ok(0) => break,
            Ok(count) => {
                if cancel_flag.load(Ordering::SeqCst) {
                    return (LoopKind::Cancelled, sent, None);
                }
                if let Err(err) = stream.write_all(&buffer[..count]) {
                    return (
                        LoopKind::Failed,
                        sent,
                        Some(format!("Gagal mengirim data berkas: {err}")),
                    );
                }
                sent += count as i64;
                let progress = percent(sent, file_size);
                update_progress(state, id, progress);
                emit_progress(app, id, progress, "active");
            }
            Err(err) => {
                return (
                    LoopKind::Failed,
                    sent,
                    Some(format!("Gagal membaca data berkas: {err}")),
                )
            }
        }
    }

    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);

    // Tunggu ack singkat dari penerima (versi baru). Penerima lama
    // menutup koneksi tanpa ack -> EOF dianggap tetap selesai, sama
    // seperti perilaku sebelumnya.
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut ack_buf = [0u8; 1024];
    match stream.read(&mut ack_buf) {
        Ok(0) => (LoopKind::Completed, sent, None),
        Ok(count) => {
            let text = String::from_utf8_lossy(&ack_buf[..count]);
            if ack_indicates_failure(&text) {
                (
                    LoopKind::Failed,
                    sent,
                    Some(
                        "Berkas terkirim, tetapi perangkat tujuan gagal menyimpannya (folder/izin penyimpanan?)."
                            .to_string(),
                    ),
                )
            } else {
                (LoopKind::Completed, sent, None)
            }
        }
        Err(_) => (LoopKind::Completed, sent, None),
    }
}

fn safe_file_name(raw_name: &str) -> String {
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
        return "file".to_string();
    }

    // Nama induk reserved Windows (CON, PRN, AUX, NUL, COM1.., LPT1..)
    // tidak bisa dibuat sebagai berkas di Windows walau berasal dari
    // Android; beri prefix underscore.
    let stem_upper = trimmed
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved = matches!(
        stem_upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7"
            | "COM8" | "COM9" | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5"
            | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    let named = if reserved {
        format!("_{trimmed}")
    } else {
        trimmed.to_string()
    };

    // Batasi panjang nama (aman untuk MAX_PATH Windows) sambil
    // mempertahankan ekstensi bila memungkinkan.
    const MAX_FILE_NAME_CHARS: usize = 180;
    if named.chars().count() <= MAX_FILE_NAME_CHARS {
        named
    } else if let Some(dot) = named.rfind('.') {
        let (stem, ext) = named.split_at(dot);
        if ext.chars().count() < 20 {
            let keep = MAX_FILE_NAME_CHARS - ext.chars().count();
            format!("{}{}", stem.chars().take(keep).collect::<String>(), ext)
        } else {
            named.chars().take(MAX_FILE_NAME_CHARS).collect()
        }
    } else {
        named.chars().take(MAX_FILE_NAME_CHARS).collect()
    }
}

/// Margin ruang disk yang dibiarkan agar disk tidak terisi penuh.
const DISK_SAFETY_MARGIN: u64 = 256 * 1024 * 1024;

/// Apakah berkas sebesar `file_size` muat di `free_bytes` dengan margin aman?
fn fits_on_disk(file_size: i64, free_bytes: u64, margin: u64) -> bool {
    let needed = file_size.max(0) as u64;
    needed <= free_bytes.saturating_sub(margin)
}

/// Ukuran ringkas untuk pesan error (MB/GB).
fn human_size(bytes: u64) -> String {
    const MB: f64 = 1024.0 * 1024.0;
    if bytes >= 1024 * 1024 * 1024 {
        format!("{:.1} GB", bytes as f64 / (MB * 1024.0))
    } else {
        format!("{:.1} MB", bytes as f64 / MB)
    }
}

/// Ruang disk bebas pada filesystem yang memuat `path`.
/// Mengembalikan None bila info tidak bisa dibaca (pemanggil fail-open).
#[cfg(target_os = "windows")]
fn available_space(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free: u64 = 0;
    // Folder sudah dipastikan ada; parameter total boleh null.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}

#[cfg(unix)]
fn available_space(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;

    let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stats: libc::statvfs = unsafe { std::mem::zeroed() };
    let result = unsafe { libc::statvfs(c_path.as_ptr(), &mut stats) };
    if result == 0 {
        Some(stats.f_bavail as u64 * stats.f_frsize as u64)
    } else {
        None
    }
}

#[cfg(not(any(target_os = "windows", unix)))]
fn available_space(_path: &Path) -> Option<u64> {
    None
}

/// Buat berkas tujuan secara atomik dengan `create_new`: nama asli dicoba
/// dulu, lalu varian "(n)". Dua transfer bersamaan dengan nama sama tidak
/// bisa saling menimpa (dulu ada celah TOCTOU antara exists() dan
/// File::create), dan berkas yang dikembalikan pasti milik pemanggil.
fn open_unique_dest(dir: &Path, file_name: &str) -> std::io::Result<(PathBuf, File)> {
    let path = Path::new(file_name);
    let stem = path
        .file_stem()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| file_name.to_string());
    let extension = path
        .extension()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();

    let mut counter: u64 = 0;
    loop {
        let candidate = if counter == 0 {
            dir.join(file_name)
        } else if extension.is_empty() {
            dir.join(format!("{stem} ({counter})"))
        } else {
            dir.join(format!("{stem} ({counter}).{extension}"))
        };
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => return Ok((candidate, file)),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                counter = counter.saturating_add(1);
            }
            Err(err) => return Err(err),
        }
    }
}

fn handle_receive_connection(
    app: AppHandle,
    state: Arc<AppState>,
    stream: TcpStream,
    peer_addr: SocketAddr,
) {
    // Soket yang di-accept mewarisi mode non-blocking dari listener
    // (khususnya di Windows); kembalikan ke blocking agar pembacaan
    // chunk berikutnya tidak langsung gagal dengan WouldBlock (10035).
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(RECEIVE_READ_TIMEOUT));
    let _ = stream.set_nodelay(true);

    let mut reader = BufReader::with_capacity(CHUNK_SIZE, stream);

    let mut header_line = String::new();
    let header_result = {
        let mut limited = reader.by_ref().take((MAX_HEADER_SIZE + 1) as u64);
        limited.read_line(&mut header_line)
    };
    match header_result {
        Ok(0) => return,
        Ok(_) => {}
        Err(_) => return,
    }
    if header_line.len() > MAX_HEADER_SIZE {
        return;
    }

    let header: TransferHeader = match parse_receive_header(header_line.trim()) {
        Some(ReceiveHeader::Join(value)) => {
            // Permintaan bergabung grup memakai port receiver yang sama;
            // tidak ada berkas/record yang dibuat untuk koneksi ini.
            handle_join_request(&app, &state, reader.get_mut(), peer_addr, &value);
            return;
        }
        Some(ReceiveHeader::Ping) => {
            // Ping antar perangkat: jawab pong singkat lalu tutup koneksi.
            write_ping_ack(reader.get_mut());
            return;
        }
        Some(ReceiveHeader::File(header)) => header,
        None => return,
    };

    if header.file_size < 0 {
        return;
    }

    let config = match state.config_snapshot() {
        Ok(config) => config,
        Err(_) => return,
    };

    let save_dir_text = if config.save_path.trim().is_empty() {
        state.data_dir.join("received").to_string_lossy().into_owned()
    } else {
        config.save_path.clone()
    };
    let save_dir = PathBuf::from(&save_dir_text);

    let peer_ip = peer_addr.ip().to_string();
    let mut peer_name = header.sender_name.trim().to_string();
    if peer_name.is_empty() {
        peer_name = peer_ip.clone();
    }

    let transfer_id = Uuid::new_v4().to_string();
    let incoming_name = safe_file_name(&header.file_name);

    let mut ensure_error: Option<String> = None;
    if let Err(err) = fs::create_dir_all(&save_dir) {
        ensure_error = Some(format!(
            "Gagal membuat folder penyimpanan '{save_dir_text}': {err}"
        ));
    }

    // Cek ruang disk: tanpa batas ukuran tetap, tapi tolak bila berkas yang
    // diumumkan melebihi ruang tersedia (sisakan margin agar disk tidak penuh).
    if ensure_error.is_none() {
        match available_space(&save_dir) {
            Some(free) if !fits_on_disk(header.file_size, free, DISK_SAFETY_MARGIN) => {
                ensure_error = Some(format!(
                    "Ruang penyimpanan tidak cukup untuk menerima '{incoming_name}' \
                     ({butuh}). Ruang bebas di '{save_dir_text}': {bebas}. \
                     Sisakan minimal {margin} agar disk tidak penuh, lalu coba lagi.",
                    butuh = human_size(header.file_size as u64),
                    bebas = human_size(free),
                    margin = human_size(DISK_SAFETY_MARGIN),
                ));
                // Beri tahu pengirim (best-effort) sebelum menutup koneksi.
                write_transfer_ack(reader.get_mut(), false);
            }
            Some(_) => {}
            None => {
                // Info disk tidak terbaca: jangan blokir transfer (fail-open),
                // cukup catat ke log diagnostik.
                crate::diag_log(
                    &state.data_dir,
                    &format!("[transfer] gagal membaca ruang disk untuk '{save_dir_text}'"),
                );
            }
        }
    }

    // Berkas tujuan dibuka atomik (create_new): dua transfer bersamaan
    // dengan nama sama tidak saling menimpa, dan hanya berkas milik thread
    // ini yang boleh dihapus bila penerimaan gagal di tengah jalan.
    let mut opened: Option<(PathBuf, File)> = None;
    if ensure_error.is_none() {
        match open_unique_dest(&save_dir, &incoming_name) {
            Ok(pair) => opened = Some(pair),
            Err(err) => {
                ensure_error = Some(format!("Gagal membuat berkas hasil penerimaan: {err}"));
            }
        }
    }

    let dest_path = opened
        .as_ref()
        .map(|(path, _)| path.clone())
        .unwrap_or_else(|| save_dir.join(&incoming_name));
    let stored_file_name = dest_path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| incoming_name.clone());

    let mut record = TransferRecord {
        id: transfer_id.clone(),
        direction: "receive".to_string(),
        peer_name,
        peer_ip,
        file_name: stored_file_name,
        file_size: header.file_size,
        status: "active".to_string(),
        progress: 0,
        created_at: db::now_epoch(),
        finished_at: None,
        error: None,
        // Path final disimpan agar riwayat lama tetap bisa dibuka walau
        // folder simpan sudah diganti. None bila berkas gagal dibuat.
        dest_path: opened
            .as_ref()
            .map(|(path, _)| path.to_string_lossy().into_owned()),
    };

    if let Ok(conn) = state.db.lock() {
        if let Err(_err) = db::insert_transfer(&conn, &record) {
            // Tetap lanjut menerima agar pengirim tidak menggantung; kegagalan
            // pencatatan tidak menghentikan penulisan berkas.
        }
    }

    if let Some(message) = ensure_error {
        finish_record(&state, &transfer_id, "failed", 0, Some(message));
        emit_progress(&app, &transfer_id, 0, "failed");
        return;
    }

    // ensure_error sudah ditangani di atas, jadi berkas pasti sudah terbuka.
    let (dest_path, mut output) = match opened {
        Some(pair) => pair,
        None => return,
    };

    let cancel_flag = match state.register_cancel_flag(&transfer_id) {
        Ok(flag) => flag,
        Err(message) => {
            // Berkas dibuat thread ini: hapus supaya tidak tersisa kosong.
            drop(output);
            let _ = fs::remove_file(&dest_path);
            finish_record(&state, &transfer_id, "failed", 0, Some(message));
            emit_progress(&app, &transfer_id, 0, "failed");
            return;
        }
    };

    let mut received: i64 = 0;
    let mut buffer = vec![0u8; CHUNK_SIZE];
    let mut outcome: Option<(LoopKind, Option<String>)> = None;
    // Penghitung kegagalan baca sementara (WouldBlock/TimedOut) berturut-turut;
    // direset setiap kali data berhasil dibaca. Batas atasnya mencegah loop
    // tak-hingga bila soket benar-benar macet.
    let mut transient_retries: u32 = 0;

    while received < header.file_size {
        if cancel_flag.load(Ordering::SeqCst) {
            outcome = Some((LoopKind::Cancelled, None));
            break;
        }

        let remaining = header.file_size - received;
        let to_read = std::cmp::min(CHUNK_SIZE as i64, remaining) as usize;

        match reader.read(&mut buffer[..to_read]) {
            Ok(0) => {
                outcome = Some((
                    LoopKind::Failed,
                    Some(
                        "Koneksi terputus sebelum berkas selesai diterima.".to_string(),
                    ),
                ));
                break;
            }
            Ok(count) => {
                if cancel_flag.load(Ordering::SeqCst) {
                    outcome = Some((LoopKind::Cancelled, None));
                    break;
                }
                if let Err(err) = output.write_all(&buffer[..count]) {
                    outcome = Some((
                        LoopKind::Failed,
                        Some(format!("Gagal menulis berkas hasil penerimaan: {err}")),
                    ));
                    break;
                }
                received += count as i64;
                transient_retries = 0;
                let progress = percent(received, header.file_size);
                update_progress(&state, &transfer_id, progress);
                emit_progress(&app, &transfer_id, progress, "active");
            }
            Err(err)
                if matches!(
                    err.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                // Sementara: data chunk berikutnya belum tiba (atau batas
                // waktu baca tercapai sesaat). Jangan gagalkan transfer;
                // tunggu sebentar lalu coba baca lagi, dengan batas atas
                // agar tidak berputar selamanya.
                transient_retries += 1;
                if transient_retries >= MAX_TRANSIENT_RETRIES {
                    outcome = Some((
                        LoopKind::Failed,
                        Some(format!("Gagal membaca data berkas dari pengirim: {err}")),
                    ));
                    break;
                }
                thread::sleep(Duration::from_millis(10));
                continue;
            }
            Err(err) => {
                outcome = Some((
                    LoopKind::Failed,
                    Some(format!("Gagal membaca data berkas dari pengirim: {err}")),
                ));
                break;
            }
        }
    }

    drop(output);

    let (kind, error_message) = outcome.unwrap_or((LoopKind::Completed, None));
    let final_progress = percent(received, header.file_size);

    // Beri tahu pengirim hasil akhir agar bubble pengirim tidak
    // menandai "selesai" padahal berkas gagal disimpan di sini.
    write_transfer_ack(reader.get_mut(), matches!(&kind, LoopKind::Completed));

    match kind {
        LoopKind::Completed => {
            record.status = "completed".to_string();
            record.progress = 100;
            record.finished_at = Some(db::now_epoch());
            record.error = None;
            finish_record(&state, &transfer_id, "completed", 100, None);
            emit_progress(&app, &transfer_id, 100, "completed");
            let _ = app.emit("transfer-received", record);
        }
        LoopKind::Cancelled => {
            let _ = fs::remove_file(&dest_path);
            finish_record(
                &state,
                &transfer_id,
                "cancelled",
                final_progress,
                Some("Penerimaan dibatalkan oleh pengguna.".to_string()),
            );
            emit_progress(&app, &transfer_id, final_progress, "cancelled");
        }
        LoopKind::Failed => {
            let _ = fs::remove_file(&dest_path);
            finish_record(
                &state,
                &transfer_id,
                "failed",
                final_progress,
                error_message,
            );
            emit_progress(&app, &transfer_id, final_progress, "failed");
        }
    }

    state.remove_cancel_flag(&transfer_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_file_name_guards_reserved_and_long_names() {
        assert_eq!(safe_file_name("CON.txt"), "_CON.txt");
        assert_eq!(safe_file_name("con"), "_con");
        assert_eq!(safe_file_name("NUL"), "_NUL");
        assert_eq!(safe_file_name("foto.jpg"), "foto.jpg");
        assert_eq!(safe_file_name("../jahat.txt"), "jahat.txt");
        let long = format!("{}.{}", "a".repeat(300), "webp");
        let capped = safe_file_name(&long);
        assert!(capped.chars().count() <= 180);
        assert!(capped.ends_with(".webp"));
    }

    #[test]
    fn open_unique_dest_never_reuses_an_existing_name() {
        let dir = std::env::temp_dir().join(format!("kirimsu-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        let (first_path, first_file) = open_unique_dest(&dir, "data.txt").unwrap();
        let (second_path, second_file) = open_unique_dest(&dir, "data.txt").unwrap();
        let (third_path, third_file) = open_unique_dest(&dir, "data.txt").unwrap();

        assert_eq!(first_path.file_name().unwrap(), "data.txt");
        assert_eq!(second_path.file_name().unwrap(), "data (1).txt");
        assert_eq!(third_path.file_name().unwrap(), "data (2).txt");
        assert_ne!(first_path, second_path);

        drop(first_file);
        drop(second_file);
        drop(third_file);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn disk_space_check_leaves_safety_margin() {
        const MB: u64 = 1024 * 1024;
        assert!(fits_on_disk(10 * MB as i64, 1000 * MB, 256 * MB));
        // Tepat di batas: 744 MB + margin 256 MB = 1000 MB.
        assert!(fits_on_disk(744 * MB as i64, 1000 * MB, 256 * MB));
        assert!(!fits_on_disk(745 * MB as i64, 1000 * MB, 256 * MB));
        // Ruang di bawah margin: hanya berkas kosong yang lolos.
        assert!(!fits_on_disk(1, 100 * MB, 256 * MB));
        assert!(fits_on_disk(0, 100 * MB, 256 * MB));
        // Ukuran negatif tidak pernah dianggap kebutuhan raksasa.
        assert!(fits_on_disk(-1, 100 * MB, 256 * MB));
    }

    #[test]
    fn ack_failure_detection() {
        assert!(ack_indicates_failure("{\"status\":\"failed\"}"));
        assert!(!ack_indicates_failure("{\"status\":\"completed\"}"));
    }

    #[test]
    fn file_header_still_parses_as_file() {
        let line = r#"{"machineId":"m1","senderName":"Budi","fileName":"foto.jpg","fileSize":123}"#;
        match parse_receive_header(line) {
            Some(ReceiveHeader::File(header)) => {
                assert_eq!(header.machine_id, "m1");
                assert_eq!(header.file_name, "foto.jpg");
                assert_eq!(header.file_size, 123);
            }
            _ => panic!("header berkas harus terbaca sebagai transfer berkas"),
        }
    }

    #[test]
    fn join_request_is_classified_as_join() {
        let line = r#"{"kind":"joinRequest","groupId":"g1","machineId":"m1","name":"Budi","avatar":2,"port":53318}"#;
        match parse_receive_header(line) {
            Some(ReceiveHeader::Join(value)) => {
                assert_eq!(value_str(&value, "groupId"), "g1");
                assert_eq!(value_port(&value), 53318);
                assert_eq!(crate::state::normalize_avatar(value_i32(&value, "avatar", 1)), 2);
            }
            _ => panic!("joinRequest harus dikenali sebagai permintaan bergabung"),
        }
    }

    #[test]
    fn ping_header_is_classified_as_ping() {
        assert!(matches!(
            parse_receive_header(r#"{"kind":"ping"}"#),
            Some(ReceiveHeader::Ping)
        ));
        // Header berkas biasa tidak boleh dianggap ping.
        let file = r#"{"machineId":"m1","senderName":"Budi","fileName":"foto.jpg","fileSize":123}"#;
        assert!(matches!(
            parse_receive_header(file),
            Some(ReceiveHeader::File(_))
        ));
    }

    #[test]
    fn invalid_header_is_rejected() {
        assert!(parse_receive_header("bukan json").is_none());
        assert!(parse_receive_header(r#"{"kind":"lain"}"#).is_none());
        assert!(parse_receive_header(r#"{"machineId":"m1"}"#).is_none());
    }
}
