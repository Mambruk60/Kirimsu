use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};

/// Batas jumlah anggota satu grup kirim.
pub const MAX_GROUP_MEMBERS: usize = 32;
/// Batas jumlah permintaan bergabung yang menunggu keputusan sekaligus.
pub const MAX_PENDING_JOINS: usize = 8;
/// Batas panjang nama (grup/anggota) yang diterima dari jaringan.
pub const MAX_NAME_CHARS: usize = 64;

/// Avatar profil bawaan bila nilai tersimpan tidak ada/tidak valid.
pub fn default_avatar() -> i32 {
    1
}

/// Avatar hanya sah pada rentang 1–5; nilai lain dinormalisasi ke bawaan.
pub fn normalize_avatar(avatar: i32) -> i32 {
    if (1..=5).contains(&avatar) {
        avatar
    } else {
        default_avatar()
    }
}

/// Nama dari jaringan tidak dipercaya: rapikan spasi tepi dan potong
/// maksimum [`MAX_NAME_CHARS`] karakter agar aman ditampilkan/disimpan.
pub fn sanitize_name(value: &str) -> String {
    value.trim().chars().take(MAX_NAME_CHARS).collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub user_name: String,
    /// Avatar profil 1–5: 1 Tenang, 2 Ceria, 3 Ramah, 4 Kantuk, 5 Penasaran.
    #[serde(default = "default_avatar")]
    pub avatar: i32,
    pub save_path: String,
    pub language: String,
    pub receive_enabled: bool,
    pub auto_accept_trusted: bool,
    pub machine_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedDevice {
    pub id: String,
    pub name: String,
    pub avatar: i64,
    pub ip: String,
    pub port: u16,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferRecord {
    pub id: String,
    pub direction: String,
    pub peer_name: String,
    pub peer_ip: String,
    pub file_name: String,
    pub file_size: i64,
    pub status: String,
    pub progress: i64,
    pub created_at: i64,
    pub finished_at: Option<i64>,
    pub error: Option<String>,
    /// Path lengkap berkas hasil terima; None untuk transfer lama (sebelum
    /// kolom ini ada), transfer kirim, atau penerimaan yang gagal sebelum
    /// berkas tujuan dibuat. Disimpan agar riwayat lama tetap bisa dibuka
    /// walau folder simpan sudah diganti.
    pub dest_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerInfo {
    pub id: String,
    pub name: String,
    #[serde(default = "default_avatar")]
    pub avatar: i32,
    pub ip: String,
    pub port: u16,
    pub machine_id: String,
    pub last_seen: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInfo {
    pub hostname: String,
    pub ips: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: String,
    pub data_dir: String,
    pub db_path: String,
    pub receiver_port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub available: bool,
    pub current_version: String,
    pub latest_version: String,
    pub download_url: String,
    pub android_download_url: String,
    pub release_url: String,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgressEvent {
    pub id: String,
    pub progress: i64,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupMember {
    pub machine_id: String,
    pub name: String,
    pub avatar: i32,
    pub ip: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupInfo {
    pub id: String,
    pub name: String,
    pub avatar: i32,
    pub members: Vec<GroupMember>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupJoinRequest {
    pub id: String,
    pub group_id: String,
    pub machine_id: String,
    pub name: String,
    pub avatar: i32,
    pub ip: String,
    pub port: u16,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupJoinResult {
    pub accepted: bool,
    pub reason: String,
}

/// Permintaan bergabung yang menunggu keputusan pemilik grup. Thread penerima
/// TCP menunggu pada `decision`; command `respond_group_join` mengirim hasilnya.
pub struct PendingJoin {
    pub request: GroupJoinRequest,
    pub decision: Sender<GroupJoinResult>,
}

pub struct AppState {
    pub db: Mutex<Connection>,
    pub config: Mutex<Config>,
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
    pub receiver_port: Mutex<u16>,
    pub cancel_flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
    pub discovery_stop: Mutex<Option<Arc<AtomicBool>>>,
    /// Salinan soket discovery yang sedang berjalan, dipakai probe_peer
    /// untuk mengirim discover unicast dari port yang sama.
    pub discovery_socket: Mutex<Option<Arc<std::net::UdpSocket>>>,
    /// Join handle thread discovery; di-join saat berhenti agar soket
    /// benar-benar lepas sebelum mulai lagi.
    pub discovery_thread: Mutex<Option<std::thread::JoinHandle<()>>>,
    pub receiver_stop: Mutex<Option<Arc<AtomicBool>>>,
    /// Join handle thread penerima berkas; di-join saat berhenti agar
    /// listener benar-benar lepas sebelum port direset/rebind.
    pub receiver_thread: Mutex<Option<std::thread::JoinHandle<()>>>,
    pub peers: Mutex<HashMap<String, PeerInfo>>,
    /// Grup kirim aktif milik perangkat ini (satu per perangkat, in-memory).
    pub group: Mutex<Option<GroupInfo>>,
    /// Permintaan bergabung yang menunggu persetujuan, dikunci id permintaan.
    pub pending_joins: Mutex<HashMap<String, PendingJoin>>,
    /// Path dari argumen `--share` saat instance utama pertama kali diluncurkan.
    pub launch_share: Mutex<Option<String>>,
    /// Token unik per proses; dipakai frontend untuk mendeteksi restart/reset sesi.
    pub process_token: String,
}

impl AppState {
    pub fn new(
        db: Connection,
        config: Config,
        data_dir: PathBuf,
        db_path: PathBuf,
    ) -> Self {
        AppState {
            db: Mutex::new(db),
            config: Mutex::new(config),
            data_dir,
            db_path,
            receiver_port: Mutex::new(0),
            cancel_flags: Mutex::new(HashMap::new()),
            discovery_stop: Mutex::new(None),
            discovery_socket: Mutex::new(None),
            discovery_thread: Mutex::new(None),
            receiver_stop: Mutex::new(None),
            receiver_thread: Mutex::new(None),
            peers: Mutex::new(HashMap::new()),
            group: Mutex::new(None),
            pending_joins: Mutex::new(HashMap::new()),
            launch_share: Mutex::new(None),
            process_token: uuid::Uuid::new_v4().to_string(),
        }
    }

    pub fn config_snapshot(&self) -> Result<Config, String> {
        self.config
            .lock()
            .map(|guard| guard.clone())
            .map_err(|_| "Konfigurasi aplikasi sedang terkunci, coba lagi.".to_string())
    }

    pub fn replace_config(&self, config: Config) -> Result<(), String> {
        let mut guard = self
            .config
            .lock()
            .map_err(|_| "Konfigurasi aplikasi sedang terkunci, coba lagi.".to_string())?;
        *guard = config;
        Ok(())
    }

    pub fn receiver_port_value(&self) -> Result<u16, String> {
        self.receiver_port
            .lock()
            .map(|guard| *guard)
            .map_err(|_| "Port penerima sedang terkunci, coba lagi.".to_string())
    }

    pub fn set_receiver_port(&self, port: u16) -> Result<(), String> {
        let mut guard = self
            .receiver_port
            .lock()
            .map_err(|_| "Port penerima sedang terkunci, coba lagi.".to_string())?;
        *guard = port;
        Ok(())
    }

    pub fn register_cancel_flag(&self, id: &str) -> Result<Arc<AtomicBool>, String> {
        let flag = Arc::new(AtomicBool::new(false));
        let mut guard = self
            .cancel_flags
            .lock()
            .map_err(|_| "Penanda batal transfer sedang terkunci, coba lagi.".to_string())?;
        guard.insert(id.to_string(), Arc::clone(&flag));
        Ok(flag)
    }

    pub fn cancel_flag(&self, id: &str) -> Option<Arc<AtomicBool>> {
        let guard = self.cancel_flags.lock().ok()?;
        guard.get(id).map(Arc::clone)
    }

    pub fn remove_cancel_flag(&self, id: &str) {
        if let Ok(mut guard) = self.cancel_flags.lock() {
            guard.remove(id);
        }
    }

    /// Kosongkan semua permintaan bergabung yang menunggu dan kirim penolakan
    /// ke masing-masing thread penerima agar tidak menggantung sampai batas
    /// waktu. Dipakai saat grup diganti atau ditutup.
    pub fn drain_pending_joins(&self, reason: &str) {
        let drained: Vec<PendingJoin> = match self.pending_joins.lock() {
            Ok(mut guard) => guard.drain().map(|(_, pending)| pending).collect(),
            Err(_) => Vec::new(),
        };
        for pending in drained {
            let _ = pending.decision.send(GroupJoinResult {
                accepted: false,
                reason: reason.to_string(),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_name_trims_and_caps() {
        assert_eq!(sanitize_name("  Budi  "), "Budi");
        let long = "a".repeat(MAX_NAME_CHARS + 20);
        assert_eq!(sanitize_name(&long).chars().count(), MAX_NAME_CHARS);
    }

    #[test]
    fn avatar_is_normalized_to_valid_range() {
        assert_eq!(normalize_avatar(3), 3);
        assert_eq!(normalize_avatar(0), default_avatar());
        assert_eq!(normalize_avatar(99), default_avatar());
    }
}
