use crate::db::now_epoch;
use crate::state::{AppState, PeerInfo};
use crate::transfer::DEFAULT_RECEIVER_PORT;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub const DISCOVERY_PORT: u16 = 53317;

/// Kandidat port discovery: bila 53317 gagal di-bind (terpakai aplikasi
/// Kirimsu lain / rentang ter-exclude Windows), coba +1000 dst. Pengirim
/// mengumumkan ke SEMUA kandidat sehingga peer di port berbeda tetap
/// saling menemukan, dan balasan "offer" ditujukan ke port sumber paket.
pub const DISCOVERY_PORTS: [u16; 5] = [53317, 54317, 55317, 56317, 57317];

/// Batas entri cache peer per sesi penemuan. Saat terlampaui, peer dengan
/// `last_seen` paling lama dibuang agar satu paket UDP nakal (ratusan baris
/// dengan machineId acak) tidak membuat peta membengkak tanpa batas.
const MAX_CACHED_PEERS: usize = 256;
/// Batas baris JSON yang diproses dari satu paket UDP; sisa baris diabaikan
/// agar satu paket tidak membanjiri event peer-found/group-found ke webview.
const MAX_LINES_PER_PACKET: usize = 64;

fn dlog(state: &AppState, message: String) {
    crate::diag_log(&state.data_dir, &format!("[discovery] {message}"));
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Hello {
    kind: String,
    machine_id: String,
    name: String,
    /// Avatar profil pengirim (1–5); peer lama tanpa field ini dianggap 1.
    #[serde(default = "crate::state::default_avatar")]
    avatar: i32,
    ip: String,
    port: u16,
    /// Pengumuman grup kirim (opsional; peer versi lama tidak mengirimnya).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    group: Option<HelloGroup>,
}

/// Ringkasan grup yang diumumkan lewat UDP. Daftar anggota TIDAK pernah
/// dikirim di sini agar muat dalam buffer penerima 8192 byte.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct HelloGroup {
    #[serde(default)]
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default = "crate::state::default_avatar")]
    avatar: i32,
    #[serde(default)]
    member_count: u32,
    #[serde(default)]
    max_members: u32,
    #[serde(default)]
    join_open: bool,
}

/// Payload event `group-found`: ringkasan grup milik perangkat lain.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct GroupFoundEvent {
    id: String,
    name: String,
    avatar: i32,
    owner_machine_id: String,
    owner_name: String,
    owner_avatar: i32,
    ip: String,
    port: u16,
    member_count: u32,
    max_members: u32,
    join_open: bool,
    last_seen: i64,
}

pub fn primary_local_ip() -> Option<Ipv4Addr> {
    for target in ["8.8.8.8:80", "192.168.1.1:80"] {
        if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
            if socket.connect(target).is_ok() {
                if let Ok(local_addr) = socket.local_addr() {
                    if let IpAddr::V4(ip) = local_addr.ip() {
                        if !ip.is_loopback() && !ip.is_unspecified() {
                            return Some(ip);
                        }
                    }
                }
            }
        }
    }

    if let Ok(addresses) = ("localhost", 0).to_socket_addrs() {
        for addr in addresses {
            if let IpAddr::V4(ip) = addr.ip() {
                if !ip.is_loopback() && !ip.is_unspecified() {
                    return Some(ip);
                }
            }
        }
    }

    None
}

/// Semua alamat IPv4 lokal non-loopback dari setiap antarmuka jaringan.
///
/// Penting saat ponsel menjadi hotspot: IP utama hasil UDP-connect bisa
/// berasal dari antarmuka data seluler (rute default), bukan dari subnet
/// hotspot, sehingga enumerasi semua antarmuka diperlukan agar broadcast
/// menjangkau subnet yang benar. Bila enumerasi gagal/kosong, jatuh ke
/// `primary_local_ip()` sebagai cadangan.
pub fn local_ipv4_addrs() -> Vec<Ipv4Addr> {
    let mut result: Vec<Ipv4Addr> = Vec::new();

    if let Ok(interfaces) = local_ip_address::list_afinet_netifas() {
        for (_name, addr) in interfaces {
            if let IpAddr::V4(ip) = addr {
                if !ip.is_loopback() && !ip.is_unspecified() && !result.contains(&ip) {
                    result.push(ip);
                }
            }
        }
    }

    if result.is_empty() {
        if let Some(ip) = primary_local_ip() {
            if !result.contains(&ip) {
                result.push(ip);
            }
        }
    }

    result
}

pub fn local_ips() -> Vec<String> {
    let mut ips: Vec<String> = local_ipv4_addrs()
        .iter()
        .map(|ip| ip.to_string())
        .collect();

    if let Ok(addresses) = ("localhost", 0).to_socket_addrs() {
        for addr in addresses {
            let text = addr.ip().to_string();
            if !ips.contains(&text) {
                ips.push(text);
            }
        }
    }

    if !ips.iter().any(|ip| ip == "127.0.0.1") {
        ips.push("127.0.0.1".to_string());
    }

    ips
}

fn directed_broadcast(ip: Ipv4Addr) -> Ipv4Addr {
    let octets = ip.octets();
    Ipv4Addr::new(octets[0], octets[1], octets[2], 255)
}

fn gateway(ip: Ipv4Addr) -> Ipv4Addr {
    let octets = ip.octets();
    Ipv4Addr::new(octets[0], octets[1], octets[2], 1)
}

#[allow(dead_code)]
pub fn is_running(state: &AppState) -> Result<bool, String> {
    let guard = state
        .discovery_stop
        .lock()
        .map_err(|_| "Penanda penemuan perangkat sedang terkunci, coba lagi.".to_string())?;
    Ok(match guard.as_ref() {
        Some(flag) => !flag.load(Ordering::SeqCst),
        None => false,
    })
}

pub fn start_discovery(app: AppHandle, state: Arc<AppState>) -> Result<(), String> {
    let mut slot = state
        .discovery_stop
        .lock()
        .map_err(|_| "Penanda penemuan perangkat sedang terkunci, coba lagi.".to_string())?;

    if let Some(flag) = slot.as_ref() {
        if !flag.load(Ordering::SeqCst) {
            return Ok(());
        }
    }

    let mut socket = None;
    let mut last_err: Option<std::io::Error> = None;
    for port in DISCOVERY_PORTS {
        match UdpSocket::bind(("0.0.0.0", port)) {
            Ok(bound) => {
                dlog(&state, format!("bind UDP {port} berhasil"));
                socket = Some(bound);
                break;
            }
            Err(err) => {
                dlog(&state, format!("bind UDP {port} gagal: {err}"));
                last_err = Some(err);
            }
        }
    }
    let socket = socket.ok_or_else(|| {
        format!(
            "Gagal membuka port penemuan UDP ({}): {}. Port mungkin sudah digunakan aplikasi lain.",
            DISCOVERY_PORTS.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(", "),
            last_err.map(|e| e.to_string()).unwrap_or_else(|| "tidak ada port".into())
        )
    })?;
    socket
        .set_nonblocking(true)
        .map_err(|err| format!("Gagal mengatur soket penemuan: {err}"))?;
    socket
        .set_broadcast(true)
        .map_err(|err| format!("Gagal mengaktifkan siaran penemuan: {err}"))?;

    // Kosongkan cache peer dari sesi sebelumnya (defense in depth di
    // samping clear setelah join di stop_discovery): peer yang sama
    // harus dianggap "berubah" oleh record_peer di sesi baru agar
    // peer-found dipancarkan ulang, karena frontend sudah mengosongkan
    // daftarnya saat sesi lama berakhir.
    if let Ok(mut peers) = state.peers.lock() {
        peers.clear();
    }

    // Simpan salinan soket agar probe_peer (hubungkan via IP) bisa
    // mengirim discover unicast dari port discovery yang sama;
    // balasan offer kemudian masuk ke soket ini.
    if let Ok(cloned) = socket.try_clone() {
        if let Ok(mut slot) = state.discovery_socket.lock() {
            *slot = Some(Arc::new(cloned));
        }
    }

    let stop = Arc::new(AtomicBool::new(false));
    *slot = Some(Arc::clone(&stop));
    drop(slot);

    let thread_state = Arc::clone(&state);
    let handle = thread::spawn(move || {
        run_discovery_loop(app, thread_state, socket, stop);
    });
    if let Ok(mut slot) = state.discovery_thread.lock() {
        *slot = Some(handle);
    }

    Ok(())
}

pub fn stop_discovery(state: &AppState) -> Result<(), String> {
    let flag = {
        let mut slot = state
            .discovery_stop
            .lock()
            .map_err(|_| "Penanda penemuan perangkat sedang terkunci, coba lagi.".to_string())?;
        slot.take()
    };
    if let Some(flag) = flag {
        flag.store(true, Ordering::SeqCst);
    }
    if let Ok(mut slot) = state.discovery_socket.lock() {
        *slot = None;
    }
    // Tunggu thread benar-benar berhenti agar soketnya lepas dan
    // restart berikutnya bisa mengikat port yang sama dengan bersih.
    let handle = state
        .discovery_thread
        .lock()
        .ok()
        .and_then(|mut slot| slot.take());
    if let Some(handle) = handle {
        let _ = handle.join();
    }
    // Lupakan peer yang ditemukan sesi ini agar penemuan berikutnya
    // memancarkan peer-found lagi (frontend juga mengosongkan daftarnya
    // saat berhenti; tanpa ini, peer yang tidak berubah tidak pernah
    // dipancarkan ulang sampai aplikasi dimulai ulang).
    // PENTING: clear harus SESUDAH join. Thread lama bisa saja masih
    // memproses satu paket terakhir selama shutdown dan menyisipkan
    // kembali peer yang identik; bila clear dilakukan sebelum join,
    // peer itu bertahan di cache, frontend tetap kosong, dan sesi
    // berikutnya menekan peer-found selamanya (record_peer hanya
    // memancarkan bila data berubah). Setelah join tidak ada lagi
    // penyisipan dari thread lama.
    if let Ok(mut peers) = state.peers.lock() {
        peers.clear();
    }
    Ok(())
}

/// Pancarkan ulang peer di cache yang masih segar ke UI sebagai
/// `peer-found`. Nilai di-clone lebih dulu agar lock cache peer hanya
/// dipegang sebentar dan emit ke webview tidak menahan `record_peer`.
fn emit_all_peers(app: &AppHandle, state: &AppState) {
    let peers: Vec<PeerInfo> = match state.peers.lock() {
        Ok(guard) => guard.values().cloned().collect(),
        Err(_) => return,
    };
    // TTL daftar peer di UI dihitung dari `lastSeen` payload, jadi hanya
    // peer yang benar-benar terdengar baru-baru ini yang dipancarkan ulang
    // (mis. sedang di ruang kirim tanpa paket UDP). Peer yang sudah pergi
    // dibiarkan kedaluwarsa di UI dan tidak dihidupkan kembali di sini.
    let now = now_epoch();
    const STALE_AFTER_SECS: i64 = 30;
    for peer in peers {
        if now - peer.last_seen <= STALE_AFTER_SECS {
            let _ = app.emit("peer-found", peer);
        }
    }
}

/// Segarkan penemuan yang sedang berjalan: pancarkan ulang semua peer
/// yang sudah dikenal ke UI dan kirim discover segera. Dipakai saat
/// kembali dari ruang kirim: tanpa ini, peer yang masih ada di cache
/// backend tidak pernah dipancarkan ulang (event hanya keluar bila data
/// berubah), sehingga radar tampak kosong sampai pemindaian dihentikan
/// dan dimulai ulang.
pub fn refresh_discovery(app: &AppHandle, state: &AppState) -> Result<(), String> {
    let running = {
        let guard = state
            .discovery_stop
            .lock()
            .map_err(|_| "Penanda penemuan perangkat sedang terkunci, coba lagi.".to_string())?;
        matches!(guard.as_ref(), Some(flag) if !flag.load(Ordering::SeqCst))
    };
    if !running {
        return Ok(());
    }

    emit_all_peers(app, state);

    let socket = {
        let slot = state
            .discovery_socket
            .lock()
            .map_err(|_| "Soket penemuan sedang terkunci, coba lagi.".to_string())?;
        slot.as_ref().cloned()
    };
    if let Some(socket) = socket {
        send_discover(&socket, state);
    }
    Ok(())
}

/// Kirim discover unicast ke satu alamat IPv4 (fallback bila broadcast
/// diblokir AP isolation, atau memeriksa IP tertentu secara manual).
/// Memakai soket discovery yang sedang berjalan agar balasan offer dari
/// peer masuk ke radar seperti biasa.
pub fn probe_peer(state: &AppState, ip_text: &str) -> Result<(), String> {
    let trimmed = ip_text.trim();
    let ip: Ipv4Addr = trimmed.parse().map_err(|_| {
        format!("Alamat IP '{trimmed}' tidak valid. Gunakan IPv4, mis. 192.168.1.42.")
    })?;
    if ip.is_unspecified() || ip == Ipv4Addr::new(255, 255, 255, 255) {
        return Err("Alamat IP tidak boleh kosong/broadcast.".to_string());
    }
    let socket = {
        let slot = state
            .discovery_socket
            .lock()
            .map_err(|_| "Soket penemuan sedang terkunci, coba lagi.".to_string())?;
        slot.as_ref().cloned()
    };
    let socket = socket.ok_or_else(|| {
        "Aktifkan pemindaian perangkat (Pindai perangkat) terlebih dahulu.".to_string()
    })?;
    let hello = own_hello(state, "discover");
    let targets: Vec<SocketAddr> = DISCOVERY_PORTS
        .iter()
        .map(|&port| SocketAddr::new(IpAddr::V4(ip), port))
        .collect();
    send_hello(&socket, &hello, &targets);
    Ok(())
}

fn own_hello(state: &AppState, kind: &str) -> Hello {
    let (machine_id, name, avatar) = match state.config_snapshot() {
        Ok(config) => {
            let display_name = if config.user_name.trim().is_empty() {
                "Saya".to_string()
            } else {
                config.user_name
            };
            (
                config.machine_id,
                display_name,
                crate::state::normalize_avatar(config.avatar),
            )
        }
        Err(_) => (String::new(), "Saya".to_string(), crate::state::default_avatar()),
    };

    // Ringkasan grup aktif (bila ada) untuk diumumkan; hanya potongan kecil,
    // bukan daftar anggota, agar satu baris JSON tetap muat di buffer UDP.
    let group = state.group.lock().ok().and_then(|guard| {
        guard.as_ref().map(|group| HelloGroup {
            id: group.id.clone(),
            name: group.name.clone(),
            avatar: crate::state::normalize_avatar(group.avatar),
            member_count: group.members.len() as u32,
            max_members: crate::state::MAX_GROUP_MEMBERS as u32,
            join_open: true,
        })
    });

    Hello {
        kind: kind.to_string(),
        machine_id,
        name,
        avatar,
        ip: primary_local_ip()
            .map(|ip| ip.to_string())
            .unwrap_or_else(|| "127.0.0.1".to_string()),
        // Port 0 tidak pernah valid untuk dikirim ke peer: bila penerima
        // belum berjalan, umumkan port default agar peer tetap bisa mencoba.
        port: match state.receiver_port_value() {
            Ok(port) if port != 0 => port,
            _ => DEFAULT_RECEIVER_PORT,
        },
        group,
    }
}

fn send_hello(socket: &UdpSocket, hello: &Hello, targets: &[SocketAddr]) {
    let payload = match serde_json::to_string(hello) {
        Ok(text) => format!("{text}\n"),
        Err(_) => return,
    };
    for target in targets {
        let _ = socket.send_to(payload.as_bytes(), target);
    }
}

fn send_discover(socket: &UdpSocket, state: &AppState) {
    let hello = own_hello(state, "discover");
    let mut targets: Vec<SocketAddr> = Vec::new();

    // Kirim ke directed-broadcast (/24) dan gateway (.1) dari SETIAP alamat
    // lokal non-loopback, bukan hanya IP utama. Saat ponsel menjadi hotspot,
    // IP utama bisa berasal dari antarmuka seluler sehingga hanya subnet
    // hotspot yang benar yang boleh dilewati.
    for ip in local_ipv4_addrs() {
        for target_ip in [directed_broadcast(ip), gateway(ip)] {
            for port in DISCOVERY_PORTS {
                let target = SocketAddr::new(IpAddr::V4(target_ip), port);
                if !targets.contains(&target) {
                    targets.push(target);
                }
            }
        }
    }
    for port in DISCOVERY_PORTS {
        let global_broadcast = SocketAddr::new(
            IpAddr::V4(Ipv4Addr::new(255, 255, 255, 255)),
            port,
        );
        if !targets.contains(&global_broadcast) {
            targets.push(global_broadcast);
        }
    }

    // Fallback unicast: AP isolation dapat memblokir broadcast, tetapi
    // unicast langsung ke IP peer yang pernah terlihat (sesi ini atau
    // perangkat tepercaya tersimpan) tetap bisa menjangkau mereka.
    let mut unicast_ips: Vec<Ipv4Addr> = Vec::new();
    if let Ok(peers) = state.peers.lock() {
        for peer in peers.values() {
            if let Ok(ip) = peer.ip.parse::<Ipv4Addr>() {
                if !unicast_ips.contains(&ip) {
                    unicast_ips.push(ip);
                }
            }
        }
    }
    if let Ok(conn) = state.db.lock() {
        if let Ok(devices) = crate::db::list_trusted_devices(&conn) {
            for device in devices {
                if let Ok(ip) = device.ip.parse::<Ipv4Addr>() {
                    if !unicast_ips.contains(&ip) {
                        unicast_ips.push(ip);
                    }
                }
            }
        }
    }
    for ip in unicast_ips {
        for port in DISCOVERY_PORTS {
            let target = SocketAddr::new(IpAddr::V4(ip), port);
            if !targets.contains(&target) {
                targets.push(target);
            }
        }
    }

    send_hello(socket, &hello, &targets);
}

/// Apakah data peer berubah dibanding cache sesi ini? Peer tidak ada
/// di cache (sesi baru / belum pernah terlihat) selalu dianggap berubah
/// agar `peer-found` dipancarkan. `last_seen` tidak ikut dibandingkan
/// (selalu berganti tiap paket), tetapi bila sudah cukup lama frontend
/// perlu pembaruan berkala: TTL daftar peer di UI membuang perangkat yang
/// tidak terdengar 30 detik, jadi peer yang stabil dipancarkan ulang
/// setiap kali usianya melewati `PEER_REFRESH_SECS`.
const PEER_REFRESH_SECS: i64 = 10;

/// Interval pancar-ulang seluruh cache peer dari loop discovery. TTL daftar
/// peer di UI 30 detik, jadi 15 detik memberi margin aman walau peer tidak
/// mengirim paket UDP (mis. sedang di ruang kirim).
const PEER_REANNOUNCE_SECS: u64 = 15;

fn peer_data_changed(old: Option<&PeerInfo>, peer: &PeerInfo) -> bool {
    match old {
        None => true,
        Some(old) => {
            old.name != peer.name
                || old.ip != peer.ip
                || old.port != peer.port
                || old.avatar != peer.avatar
                || peer.last_seen - old.last_seen >= PEER_REFRESH_SECS
        }
    }
}

/// Buang peer dengan `last_seen` paling lama sampai jumlah entri <= `max`.
/// `keep` (peer yang baru dimasukkan) tidak pernah dibuang agar event
/// peer-found tidak menunjuk peer yang langsung hilang dari cache.
fn evict_excess_peers(peers: &mut HashMap<String, PeerInfo>, max: usize, keep: &str) {
    while peers.len() > max {
        let oldest = peers
            .iter()
            .filter(|(id, _)| id.as_str() != keep)
            .min_by_key(|(_, peer)| peer.last_seen)
            .map(|(id, _)| id.clone());
        match oldest {
            Some(id) => {
                peers.remove(&id);
            }
            None => break,
        }
    }
}

fn record_peer(app: &AppHandle, state: &AppState, hello: &Hello, source: SocketAddr) {
    let config = match state.config_snapshot() {
        Ok(config) => config,
        Err(_) => return,
    };

    if hello.machine_id.trim().is_empty() || hello.machine_id == config.machine_id {
        dlog(
            state,
            format!(
                "peer dibuang (machineId kosong/diri sendiri): {:?} dari {source}",
                hello.machine_id
            ),
        );
        return;
    }

    // Alamat sumber UDP adalah alamat yang terbukti dapat dicapai peer pada
    // LAN yang sama. Nilai `hello.ip` hanya klaim dari pengirim dan bisa
    // menunjuk antarmuka lain (mis. IP seluler ponsel saat menjadi hotspot),
    // jadi sumber didahulukan kecuali loopback/unspecified.
    let source_ip = source.ip();
    let ip: String = if !source_ip.is_loopback() && !source_ip.is_unspecified() {
        source_ip.to_string()
    } else {
        match hello.ip.parse::<IpAddr>() {
            Ok(parsed) if !parsed.is_unspecified() => parsed.to_string(),
            _ => source_ip.to_string(),
        }
    };

    let trimmed_name = hello.name.trim();
    let name = if trimmed_name.is_empty() {
        ip.clone()
    } else {
        trimmed_name.to_string()
    };

    let port = if hello.port != 0 {
        hello.port
    } else {
        DEFAULT_RECEIVER_PORT
    };

    let peer = PeerInfo {
        id: hello.machine_id.clone(),
        name,
        avatar: crate::state::normalize_avatar(hello.avatar),
        ip,
        port,
        machine_id: hello.machine_id.clone(),
        last_seen: now_epoch(),
    };

    let changed = {
        let mut peers = match state.peers.lock() {
            Ok(guard) => guard,
            Err(_) => return,
        };
        let changed = peer_data_changed(peers.get(&peer.machine_id), &peer);
        let inserted_id = peer.machine_id.clone();
        peers.insert(inserted_id.clone(), peer.clone());
        // Jaga ukuran cache tetap terbatas; peer yang baru masuk tidak
        // pernah dibuang walau usianya paling tua (mis. jam mundur).
        evict_excess_peers(&mut peers, MAX_CACHED_PEERS, &inserted_id);
        changed
    };

    if changed {
        let _ = app.emit("peer-found", peer);
    }
}

/// Umumkan grup dari Hello yang diterima. Daftar anggota tidak disimpan di
/// backend penerima; frontend yang mengelola TTL dari `lastSeen`.
fn announce_group(
    app: &AppHandle,
    state: &AppState,
    hello: &Hello,
    source: SocketAddr,
) {
    // Jangan tampilkan grup milik perangkat ini sendiri di radar.
    let config = match state.config_snapshot() {
        Ok(config) => config,
        Err(_) => return,
    };
    if hello.machine_id.trim().is_empty() || hello.machine_id == config.machine_id {
        return;
    }

    let group = match hello.group.as_ref() {
        Some(group) if !group.id.trim().is_empty() => group,
        _ => return,
    };

    let payload = GroupFoundEvent {
        id: group.id.trim().to_string(),
        name: crate::state::sanitize_name(&group.name),
        avatar: crate::state::normalize_avatar(group.avatar),
        owner_machine_id: hello.machine_id.clone(),
        owner_name: crate::state::sanitize_name(&hello.name),
        owner_avatar: crate::state::normalize_avatar(hello.avatar),
        // Alamat sumber UDP adalah alamat yang terbukti terjangkau, bukan
        // klaim `hello.ip` dari pengirim.
        ip: source.ip().to_string(),
        port: hello.port,
        member_count: group.member_count,
        max_members: group.max_members,
        join_open: group.join_open,
        last_seen: now_epoch(),
    };
    let _ = app.emit("group-found", payload);
}

fn handle_packet(
    app: &AppHandle,
    state: &AppState,
    socket: &UdpSocket,
    buffer: &[u8],
    len: usize,
    source: SocketAddr,
) {
    let text = String::from_utf8_lossy(&buffer[..len]);
    // Satu paket UDP bisa berisi ratusan baris JSON. Batasi jumlah baris
    // yang diproses dan dedupe machineId yang sama agar satu paket nakal
    // tidak membanjiri event peer-found/group-found ke webview.
    let mut seen_machines: HashSet<String> = HashSet::new();
    // Hello balasan "offer" dihitung sekali per paket, bukan per baris
    // discover: own_hello memanggil primary_local_ip yang membuka
    // UdpSocket baru setiap kali dipanggil.
    let mut offer_hello: Option<Hello> = None;
    let mut processed = 0usize;

    for line in text.lines() {
        if processed >= MAX_LINES_PER_PACKET {
            dlog(
                state,
                format!(
                    "paket dari {source} melebihi {MAX_LINES_PER_PACKET} baris, sisa diabaikan"
                ),
            );
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        processed += 1;
        let hello: Hello = match serde_json::from_str(trimmed) {
            Ok(hello) => hello,
            Err(err) => {
                dlog(state, format!("paket dari {source} tidak valid, dibuang: {err}"));
                continue;
            }
        };

        if !seen_machines.insert(hello.machine_id.clone()) {
            continue;
        }

        dlog(
            state,
            format!(
                "recv kind={} machineId={} name={:?} dari {source}",
                hello.kind, hello.machine_id, hello.name
            ),
        );
        match hello.kind.as_str() {
            "discover" => {
                record_peer(app, state, &hello, source);
                announce_group(app, state, &hello, source);
                let offer = offer_hello.get_or_insert_with(|| own_hello(state, "offer"));
                send_hello(socket, offer, &[source]);
            }
            "offer" => {
                record_peer(app, state, &hello, source);
                announce_group(app, state, &hello, source);
            }
            _ => {}
        }
    }
}

fn run_discovery_loop(
    app: AppHandle,
    state: Arc<AppState>,
    socket: UdpSocket,
    stop: Arc<AtomicBool>,
) {
    dlog(
        &state,
        format!(
            "loop discovery mulai, soket lokal {:?}",
            socket.local_addr()
        ),
    );
    let mut last_sent: Option<Instant> = None;
    let mut last_reannounce: Option<Instant> = None;
    let mut buffer = [0u8; 8192];

    loop {
        if stop.load(Ordering::SeqCst) {
            break;
        }

        let now = Instant::now();
        let due = match last_sent {
            None => true,
            Some(previous) => now.duration_since(previous) >= Duration::from_secs(3),
        };
        if due {
            send_discover(&socket, &state);
            last_sent = Some(now);
        }

        // Setiap ~15 detik pancarkan ulang peer yang ada di cache: daftar
        // peer di UI dibuang setelah 30 detik tanpa kabar, sedangkan peer
        // yang sedang di ruang kirim tidak mengirim paket UDP.
        let reannounce_due = match last_reannounce {
            None => true,
            Some(previous) => {
                now.duration_since(previous) >= Duration::from_secs(PEER_REANNOUNCE_SECS)
            }
        };
        if reannounce_due {
            emit_all_peers(&app, &state);
            last_reannounce = Some(now);
        }

        match socket.recv_from(&mut buffer) {
            Ok((len, source)) => {
                handle_packet(&app, &state, &socket, &buffer, len, source);
            }
            Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(250));
            }
            Err(_) => {
                thread::sleep(Duration::from_millis(250));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn peer(name: &str, ip: &str, port: u16, avatar: i32) -> PeerInfo {
        PeerInfo {
            id: "peer-1".to_string(),
            name: name.to_string(),
            avatar,
            ip: ip.to_string(),
            port,
            machine_id: "peer-1".to_string(),
            last_seen: 100,
        }
    }

    #[test]
    fn peer_baru_di_cache_selalu_dianggap_berubah() {
        let peer = peer("Budi", "192.168.1.2", 53318, 2);
        assert!(peer_data_changed(None, &peer));
    }

    #[test]
    fn peer_identik_tidak_dianggap_berubah() {
        // last_seen berganti tiap paket, tetapi selisih kecil tidak memicu
        // event ulang.
        let old = peer("Budi", "192.168.1.2", 53318, 2);
        let mut same = old.clone();
        same.last_seen = old.last_seen + PEER_REFRESH_SECS - 1;
        assert!(!peer_data_changed(Some(&old), &same));
    }

    #[test]
    fn peer_stabil_dipancarkan_ulang_setelah_interval_refresh() {
        // Frontend membuang peer yang tidak terdengar 30 detik; heartbeat
        // backend memastikan last_seen di UI ikut diperbarui.
        let old = peer("Budi", "192.168.1.2", 53318, 2);
        let mut same = old.clone();
        same.last_seen = old.last_seen + PEER_REFRESH_SECS;
        assert!(peer_data_changed(Some(&old), &same));
    }

    #[test]
    fn perubahan_field_peer_dianggap_berubah() {
        let old = peer("Budi", "192.168.1.2", 53318, 2);
        assert!(peer_data_changed(Some(&old), &peer("Cici", "192.168.1.2", 53318, 2)));
        assert!(peer_data_changed(Some(&old), &peer("Budi", "192.168.1.9", 53318, 2)));
        assert!(peer_data_changed(Some(&old), &peer("Budi", "192.168.1.2", 53319, 2)));
        assert!(peer_data_changed(Some(&old), &peer("Budi", "192.168.1.2", 53318, 3)));
    }

    #[test]
    fn cache_peer_dibatasi_dengan_membuang_yang_paling_lama() {
        let mut peers: HashMap<String, PeerInfo> = HashMap::new();
        for i in 0..5 {
            let mut item = peer("Budi", "192.168.1.2", 53318, 1);
            item.id = format!("peer-{i}");
            item.machine_id = format!("peer-{i}");
            item.last_seen = i as i64;
            peers.insert(item.machine_id.clone(), item);
        }
        // Peer yang baru dimasukkan tidak boleh dibuang walau last_seen-nya
        // paling tua (mis. jam perangkat mundur).
        peers.get_mut("peer-0").unwrap().last_seen = -1;

        evict_excess_peers(&mut peers, 3, "peer-0");

        assert_eq!(peers.len(), 3);
        assert!(peers.contains_key("peer-0"));
        assert!(!peers.contains_key("peer-1"));
        assert!(!peers.contains_key("peer-2"));
        assert!(peers.contains_key("peer-3"));
        assert!(peers.contains_key("peer-4"));
    }
}
