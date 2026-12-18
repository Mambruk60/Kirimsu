use crate::state::{Config, TransferRecord, TrustedDevice};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub fn now_epoch() -> i64 {
    chrono::Utc::now().timestamp()
}

pub fn default_config(data_dir: &Path, save_path_override: Option<PathBuf>) -> Config {
    Config {
        user_name: "Saya".to_string(),
        avatar: crate::state::default_avatar(),
        save_path: save_path_override
            .unwrap_or_else(|| data_dir.join("received"))
            .to_string_lossy()
            .into_owned(),
        language: "id".to_string(),
        receive_enabled: false,
        auto_accept_trusted: true,
        machine_id: Uuid::new_v4().to_string(),
    }
}

pub fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS config (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS trusted_devices (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            avatar INTEGER NOT NULL,
            ip TEXT NOT NULL,
            port INTEGER NOT NULL,
            timestamp INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS transfers (
            id TEXT PRIMARY KEY,
            direction TEXT NOT NULL,
            peer_name TEXT NOT NULL,
            peer_ip TEXT NOT NULL,
            file_name TEXT NOT NULL,
            file_size INTEGER NOT NULL,
            status TEXT NOT NULL,
            progress INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            finished_at INTEGER,
            error TEXT,
            dest_path TEXT
        );",
    )
    .map_err(|err| format!("Gagal membuat skema basis data: {err}"))?;

    // Migrasi basis data lama: tambahkan kolom dest_path bila belum ada.
    // Baris lama dibiarkan NULL (path tujuan tidak diketahui lagi).
    let has_dest_path = {
        let mut stmt = conn
            .prepare("PRAGMA table_info(transfers)")
            .map_err(|err| format!("Gagal memeriksa skema transfers: {err}"))?;
        let mut rows = stmt
            .query([])
            .map_err(|err| format!("Gagal membaca skema transfers: {err}"))?;
        let mut found = false;
        while let Some(row) = rows
            .next()
            .map_err(|err| format!("Gagal membaca skema transfers: {err}"))?
        {
            let name: String = row
                .get(1)
                .map_err(|err| format!("Gagal membaca kolom transfers: {err}"))?;
            if name == "dest_path" {
                found = true;
                break;
            }
        }
        found
    };
    if !has_dest_path {
        conn.execute("ALTER TABLE transfers ADD COLUMN dest_path TEXT", [])
            .map_err(|err| format!("Gagal menambah kolom dest_path: {err}"))?;
    }

    Ok(())
}

fn config_value(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    conn.query_row("SELECT value FROM config WHERE key = ?1", params![key], |row| {
        row.get::<_, String>(0)
    })
    .optional()
    .map_err(|err| format!("Gagal membaca konfigurasi '{key}': {err}"))
}

fn parse_bool(value: &str) -> bool {
    matches!(value, "1" | "true" | "True" | "TRUE")
}

pub fn load_config(conn: &Connection, fallback: &Config) -> Result<Config, String> {
    let mut config = fallback.clone();

    if let Some(value) = config_value(conn, "userName")? {
        if !value.trim().is_empty() {
            config.user_name = value;
        }
    }
    if let Some(value) = config_value(conn, "avatar")? {
        if let Ok(parsed) = value.trim().parse::<i32>() {
            config.avatar = crate::state::normalize_avatar(parsed);
        }
    }
    if let Some(value) = config_value(conn, "savePath")? {
        if !value.trim().is_empty() {
            config.save_path = value;
        }
    }
    if let Some(value) = config_value(conn, "language")? {
        if !value.trim().is_empty() {
            config.language = value;
        }
    }
    if let Some(value) = config_value(conn, "receiveEnabled")? {
        config.receive_enabled = parse_bool(&value);
    }
    if let Some(value) = config_value(conn, "autoAcceptTrusted")? {
        config.auto_accept_trusted = parse_bool(&value);
    }
    if let Some(value) = config_value(conn, "machineId")? {
        if !value.trim().is_empty() {
            config.machine_id = value;
        }
    }

    Ok(config)
}

pub fn save_config(conn: &Connection, config: &Config) -> Result<(), String> {
    let entries: Vec<(&str, String)> = vec![
        ("userName", config.user_name.clone()),
        (
            "avatar",
            crate::state::normalize_avatar(config.avatar).to_string(),
        ),
        ("savePath", config.save_path.clone()),
        ("language", config.language.clone()),
        (
            "receiveEnabled",
            if config.receive_enabled { "1".to_string() } else { "0".to_string() },
        ),
        (
            "autoAcceptTrusted",
            if config.auto_accept_trusted { "1".to_string() } else { "0".to_string() },
        ),
        ("machineId", config.machine_id.clone()),
    ];

    // Satu transaksi agar crash di tengah penyimpanan tidak meninggalkan
    // konfigurasi campuran (sebagian kunci lama, sebagian nilai baru).
    let tx = conn
        .unchecked_transaction()
        .map_err(|err| format!("Gagal memulai transaksi konfigurasi: {err}"))?;

    for (key, value) in entries {
        tx.execute(
            "INSERT INTO config (key, value) VALUES (?1, ?2) \
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|err| format!("Gagal menyimpan konfigurasi '{key}': {err}"))?;
    }

    tx.commit()
        .map_err(|err| format!("Gagal menyimpan konfigurasi: {err}"))?;
    Ok(())
}

pub fn add_trusted_device(
    conn: &Connection,
    name: &str,
    ip: &str,
    port: u16,
) -> Result<TrustedDevice, String> {
    if name.trim().is_empty() {
        return Err("Nama perangkat tepercaya belum diisi.".to_string());
    }
    if ip.trim().is_empty() {
        return Err("Alamat IP perangkat tepercaya belum diisi.".to_string());
    }

    let device = TrustedDevice {
        id: Uuid::new_v4().to_string(),
        name: name.trim().to_string(),
        avatar: 0,
        ip: ip.trim().to_string(),
        port,
        timestamp: now_epoch(),
    };

    conn.execute(
        "INSERT INTO trusted_devices (id, name, avatar, ip, port, timestamp) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            device.id,
            device.name,
            device.avatar,
            device.ip,
            device.port as i64,
            device.timestamp
        ],
    )
    .map_err(|err| format!("Gagal menambahkan perangkat tepercaya: {err}"))?;

    Ok(device)
}

pub fn list_trusted_devices(conn: &Connection) -> Result<Vec<TrustedDevice>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, avatar, ip, port, timestamp FROM trusted_devices \
             ORDER BY timestamp DESC",
        )
        .map_err(|err| format!("Gagal menyiapkan daftar perangkat tepercaya: {err}"))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(TrustedDevice {
                id: row.get(0)?,
                name: row.get(1)?,
                avatar: row.get(2)?,
                ip: row.get(3)?,
                port: row.get::<_, i64>(4)? as u16,
                timestamp: row.get(5)?,
            })
        })
        .map_err(|err| format!("Gagal membaca daftar perangkat tepercaya: {err}"))?;

    let mut devices = Vec::new();
    for row in rows {
        devices.push(
            row.map_err(|err| format!("Gagal membaca perangkat tepercaya: {err}"))?,
        );
    }
    Ok(devices)
}

pub fn delete_trusted_device(conn: &Connection, id: &str) -> Result<(), String> {
    let affected = conn
        .execute("DELETE FROM trusted_devices WHERE id = ?1", params![id])
        .map_err(|err| format!("Gagal menghapus perangkat tepercaya: {err}"))?;

    if affected == 0 {
        return Err("Perangkat tepercaya tidak ditemukan.".to_string());
    }
    Ok(())
}

pub fn insert_transfer(conn: &Connection, record: &TransferRecord) -> Result<(), String> {
    conn.execute(
        "INSERT INTO transfers \
         (id, direction, peer_name, peer_ip, file_name, file_size, status, progress, created_at, finished_at, error, dest_path) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            record.id,
            record.direction,
            record.peer_name,
            record.peer_ip,
            record.file_name,
            record.file_size,
            record.status,
            record.progress,
            record.created_at,
            record.finished_at,
            record.error,
            record.dest_path
        ],
    )
    .map_err(|err| format!("Gagal mencatat transfer: {err}"))?;
    Ok(())
}

pub fn update_transfer_progress(
    conn: &Connection,
    id: &str,
    progress: i64,
) -> Result<(), String> {
    conn.execute(
        "UPDATE transfers SET progress = ?1 WHERE id = ?2",
        params![progress, id],
    )
    .map_err(|err| format!("Gagal memperbarui kemajuan transfer: {err}"))?;
    Ok(())
}

pub fn finish_transfer(
    conn: &Connection,
    id: &str,
    status: &str,
    progress: i64,
    error: Option<String>,
) -> Result<(), String> {
    conn.execute(
        "UPDATE transfers SET status = ?1, progress = ?2, finished_at = ?3, error = ?4 WHERE id = ?5",
        params![status, progress, now_epoch(), error, id],
    )
    .map_err(|err| format!("Gagal menyelesaikan catatan transfer: {err}"))?;
    Ok(())
}

/// Menandai transfer yang masih berstatus "active" sebagai gagal.
///
/// Dipanggil sekali saat startup: transfer yang tersisa aktif berarti proses
/// sebelumnya terhenti (aplikasi ditutup atau crash) sehingga tidak akan
/// pernah selesai. Status lain ("completed", "failed", "cancelled") tidak
/// disentuh, dan error yang sudah tercatat tidak ditimpa.
/// Mengembalikan jumlah baris yang diubah.
pub fn fail_stale_transfers(conn: &Connection) -> Result<usize, String> {
    let interrupted_message = "Transfer terputus karena aplikasi ditutup.";

    conn.execute(
        "UPDATE transfers \
         SET status = 'failed', finished_at = ?1, \
             error = COALESCE(NULLIF(TRIM(error), ''), ?2) \
         WHERE status = 'active'",
        params![now_epoch(), interrupted_message],
    )
    .map_err(|err| format!("Gagal menandai transfer yang terputus: {err}"))
}

pub fn list_transfers(conn: &Connection, limit: i64) -> Result<Vec<TransferRecord>, String> {
    let effective_limit = if limit <= 0 { 100 } else { limit };

    let mut stmt = conn
        .prepare(
            "SELECT id, direction, peer_name, peer_ip, file_name, file_size, status, progress, created_at, finished_at, error, dest_path \
             FROM transfers ORDER BY created_at DESC LIMIT ?1",
        )
        .map_err(|err| format!("Gagal menyiapkan riwayat transfer: {err}"))?;

    let rows = stmt
        .query_map(params![effective_limit], |row| {
            Ok(TransferRecord {
                id: row.get(0)?,
                direction: row.get(1)?,
                peer_name: row.get(2)?,
                peer_ip: row.get(3)?,
                file_name: row.get(4)?,
                file_size: row.get(5)?,
                status: row.get(6)?,
                progress: row.get(7)?,
                created_at: row.get(8)?,
                finished_at: row.get(9)?,
                error: row.get(10)?,
                dest_path: row.get(11)?,
            })
        })
        .map_err(|err| format!("Gagal membaca riwayat transfer: {err}"))?;

    let mut records = Vec::new();
    for row in rows {
        records.push(row.map_err(|err| format!("Gagal membaca catatan transfer: {err}"))?);
    }
    Ok(records)
}

pub fn clear_transfers(conn: &Connection) -> Result<(), String> {
    conn.execute("DELETE FROM transfers", [])
        .map_err(|err| format!("Gagal menghapus riwayat transfer: {err}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_record(id: &str, dest_path: Option<String>) -> TransferRecord {
        TransferRecord {
            id: id.to_string(),
            direction: "receive".to_string(),
            peer_name: "Budi".to_string(),
            peer_ip: "192.168.1.2".to_string(),
            file_name: "foto.jpg".to_string(),
            file_size: 123,
            status: "completed".to_string(),
            progress: 100,
            created_at: 1,
            finished_at: Some(2),
            error: None,
            dest_path,
        }
    }

    #[test]
    fn init_schema_migrates_old_transfers_table_with_dest_path() {
        let conn = Connection::open_in_memory().unwrap();
        // Tabel versi lama tanpa kolom dest_path.
        conn.execute_batch(
            "CREATE TABLE transfers (
                id TEXT PRIMARY KEY,
                direction TEXT NOT NULL,
                peer_name TEXT NOT NULL,
                peer_ip TEXT NOT NULL,
                file_name TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                status TEXT NOT NULL,
                progress INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                finished_at INTEGER,
                error TEXT
            );
            INSERT INTO transfers VALUES
                ('lama', 'receive', 'Budi', '192.168.1.2', 'foto.jpg', 123,
                 'completed', 100, 1, 2, NULL);",
        )
        .unwrap();

        init_schema(&conn).unwrap();
        // Idempoten: pemanggilan kedua tidak boleh gagal (kolom sudah ada).
        init_schema(&conn).unwrap();

        // Baris lama tetap ada dengan dest_path NULL.
        let records = list_transfers(&conn, 10).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].id, "lama");
        assert_eq!(records[0].dest_path, None);
    }

    #[test]
    fn transfer_dest_path_roundtrip() {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();

        let dest = "C:\\Users\\Budi\\Kirim\\foto.jpg".to_string();
        insert_transfer(&conn, &sample_record("baru", Some(dest.clone()))).unwrap();
        insert_transfer(&conn, &sample_record("tanpa-path", None)).unwrap();

        let records = list_transfers(&conn, 10).unwrap();
        let with_path = records.iter().find(|record| record.id == "baru").unwrap();
        let without_path = records
            .iter()
            .find(|record| record.id == "tanpa-path")
            .unwrap();
        assert_eq!(with_path.dest_path.as_deref(), Some(dest.as_str()));
        assert_eq!(without_path.dest_path, None);
    }
}
