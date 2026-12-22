import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppInfo,
  Config,
  GroupAnnounce,
  GroupInfo,
  GroupJoinRequest,
  GroupJoinResult,
  NetworkInfo,
  PeerInfo,
  TransferProgressEvent,
  TransferRecord,
  UpdateInfo,
} from "./types";

/** Mengambil konfigurasi aplikasi yang tersimpan. */
export function getConfig(): Promise<Config> {
  return invoke<Config>("get_config");
}

/** Menyimpan konfigurasi aplikasi; backend mengembalikan konfigurasi
 *  yang sudah dinormalisasi (mis. savePath/avatar/machineId diisi). */
export function saveConfig(config: Config): Promise<Config> {
  return invoke<Config>("save_config", { config });
}

/** Informasi jaringan perangkat ini (hostname dan alamat IP lokal). */
export function getNetworkInfo(): Promise<NetworkInfo> {
  return invoke<NetworkInfo>("get_network_info");
}

/** Informasi aplikasi (versi, folder data, dan berkas database). */
export function getAppInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("get_app_info");
}

/** Mulai memindai perangkat lain di jaringan lokal. */
export function startDiscovery(): Promise<void> {
  return invoke<void>("start_discovery");
}

/** Berhenti memindai perangkat lain di jaringan lokal. */
export function stopDiscovery(): Promise<void> {
  return invoke<void>("stop_discovery");
}

/** Pancarkan ulang perangkat yang dikenal + kirim discover segera. */
export function refreshDiscovery(): Promise<void> {
  return invoke<void>("refresh_discovery");
}

/** Menyalakan server penerima dan mengembalikan port yang dipakai. */
export function startReceiver(): Promise<number> {
  return invoke<number>("start_receiver");
}

/** Mematikan server penerima. */
export function stopReceiver(): Promise<void> {
  return invoke<void>("stop_receiver");
}

/** Port server penerima saat ini, atau 0 bila sedang tidak berjalan. */
export function getReceiverPort(): Promise<number> {
  return invoke<number>("get_receiver_port");
}

/** Menyimpan byte berkas ke cache lokal dan mengembalikan path hasil cache. */
export function cacheFileBytes(
  fileName: string,
  data: number[],
): Promise<string> {
  return invoke<string>("cache_file_bytes", { fileName, data });
}

/** Mengirim satu berkas ke peer; mengembalikan id transfer. */
export function sendFile(
  peerIp: string,
  peerPort: number,
  filePath: string,
): Promise<string> {
  return invoke<string>("send_file", { peerIp, peerPort, filePath });
}

/** Cek singkat apakah peer masih menerima koneksi (indikator online). */
export function pingPeer(ip: string, port: number): Promise<void> {
  return invoke<void>("ping_peer", { ip, port });
}

/** Membatalkan transfer yang sedang berlangsung. */
export function cancelTransfer(id: string): Promise<void> {
  return invoke<void>("cancel_transfer", { id });
}

/** Riwayat transfer terbaru, dibatasi jumlahnya bila limit diberikan. */
export function listTransfers(limit?: number): Promise<TransferRecord[]> {
  return invoke<TransferRecord[]>(
    "list_transfers",
    limit === undefined ? {} : { limit },
  );
}

/** Menghapus seluruh riwayat transfer. */
export function clearTransfers(): Promise<void> {
  return invoke<void>("clear_transfers");
}

/** Membuka berkas/folder di Explorer (Windows) untuk ditampilkan. */
export function revealInExplorer(path: string): Promise<void> {
  return invoke<void>("reveal_in_explorer", { path });
}

/** Membuka berkas dengan aplikasi terkait di sistem. */
export async function openFile(path: string): Promise<void> {
  // Di Android plugin-opener gagal mem-parsing argumennya, jadi gunakan
  // jembatan Kotlin (Intent VIEW + FileProvider) bila tersedia.
  const bridge = window.ShareItAndroid;
  if (bridge?.openFile) {
    const result = bridge.openFile(path);
    if (result === "ok") return;
    throw new Error(
      result?.startsWith("error:")
        ? result.slice("error:".length)
        : "Berkas tidak ditemukan atau tidak dapat dibuka.",
    );
  }
  await openPath(path);
}

/** Memastikan folder penyimpanan dari konfigurasi sudah ada di disk;
 *  mengembalikan path folder yang dipastikan. */
export function ensureSaveDir(): Promise<string> {
  return invoke<string>("ensure_save_dir");
}

/** Berlangganan event perangkat yang ditemukan: "peer-found". */
export function onPeerFound(
  cb: (peer: PeerInfo) => void,
): Promise<UnlistenFn> {
  return listen<PeerInfo>("peer-found", (event) => {
    cb(event.payload);
  });
}

/** Berlangganan event kemajuan transfer: "transfer-progress". */
export function onTransferProgress(
  cb: (event: TransferProgressEvent) => void,
): Promise<UnlistenFn> {
  return listen<TransferProgressEvent>("transfer-progress", (event) => {
    cb(event.payload);
  });
}

/** Berlangganan event berkas baru diterima: "transfer-received". */
export function onTransferReceived(
  cb: (record: TransferRecord) => void,
): Promise<UnlistenFn> {
  return listen<TransferRecord>("transfer-received", (event) => {
    cb(event.payload);
  });
}

/* ---------- Grup kirim ---------- */

/** Grup aktif di perangkat ini, bila ada. */
export function getGroup(): Promise<GroupInfo | null> {
  return invoke<GroupInfo | null>("get_group");
}

/** Membuat grup kirim baru (menggantikan grup aktif bila ada). */
export function createGroup(name: string, avatar: number): Promise<GroupInfo> {
  return invoke<GroupInfo>("create_group", { name, avatar });
}

/** Mengubah nama/avatar grup aktif. */
export function updateGroup(name: string, avatar: number): Promise<GroupInfo> {
  return invoke<GroupInfo>("update_group", { name, avatar });
}

/** Menutup grup aktif dan berhenti mengumumkannya. */
export function closeGroup(): Promise<void> {
  return invoke<void>("close_group");
}

/** Menambah perangkat (dari hasil discovery) sebagai anggota grup. */
export function addGroupMember(peerId: string): Promise<GroupInfo> {
  return invoke<GroupInfo>("add_group_member", { peerId });
}

/** Mengeluarkan anggota grup berdasarkan machine id. */
export function removeGroupMember(machineId: string): Promise<GroupInfo> {
  return invoke<GroupInfo>("remove_group_member", { machineId });
}

/** Permintaan bergabung yang belum diputuskan. */
export function listGroupJoinRequests(): Promise<GroupJoinRequest[]> {
  return invoke<GroupJoinRequest[]>("list_group_join_requests");
}

/** Menyetujui atau menolak permintaan bergabung. */
export function respondGroupJoin(
  requestId: string,
  accept: boolean,
): Promise<GroupInfo | null> {
  return invoke<GroupInfo | null>("respond_group_join", {
    requestId,
    accept,
  });
}

/** Mengirim permintaan bergabung ke grup milik perangkat lain. */
export function requestGroupJoin(
  groupId: string,
  ownerIp: string,
  ownerPort: number,
): Promise<GroupJoinResult> {
  return invoke<GroupJoinResult>("request_group_join", {
    groupId,
    ownerIp,
    ownerPort,
  });
}

/** Berlangganan pengumuman grup dari perangkat lain: "group-found". */
export function onGroupFound(
  cb: (group: GroupAnnounce) => void,
): Promise<UnlistenFn> {
  return listen<GroupAnnounce>("group-found", (event) => {
    cb(event.payload);
  });
}

/** Berlangganan permintaan bergabung baru: "group-join-request". */
export function onGroupJoinRequest(
  cb: (request: GroupJoinRequest) => void,
): Promise<UnlistenFn> {
  return listen<GroupJoinRequest>("group-join-request", (event) => {
    cb(event.payload);
  });
}

/* ---------- Berbagi berkas & jendela ---------- */

/** Ambil path berkas dari context menu Windows saat aplikasi diluncurkan. */
export function takeLaunchShare(): Promise<string | null> {
  return invoke<string | null>("take_launch_share");
}

/** Berlangganan permintaan berbagi dari context menu Windows: "share-request". */
export function onShareRequest(
  cb: (path: string) => void,
): Promise<UnlistenFn> {
  return listen<string>("share-request", (event) => {
    cb(event.payload);
  });
}

/** Buka jendela popup riwayat (Windows). */
export function openHistoryPopup(): Promise<void> {
  return invoke<void>("open_history_popup");
}

/** Tutup jendela popup riwayat (Windows). */
export function closeHistoryPopup(): Promise<void> {
  return invoke<void>("close_history_popup");
}

/** Tampilkan/fokuskan jendela utama dari popup riwayat. */
export function openMainWindow(): Promise<void> {
  return invoke<void>("open_main_window");
}

/* ---------- Pembaruan aplikasi ---------- */

/** Cek apakah tersedia versi aplikasi yang lebih baru. */
export function checkForUpdate(): Promise<UpdateInfo> {
  return invoke<UpdateInfo>("check_for_update");
}

/** Pasang pembaruan dari URL pengunduh (Windows). */
export function installUpdate(url: string): Promise<void> {
  return invoke<void>("install_update", { url });
}

/** Token unik per proses aplikasi; berubah saat aplikasi ditutup & dibuka lagi. */
export function getProcessToken(): Promise<string> {
  return invoke<string>("get_process_token");
}

/** Berlangganan fase pemasangan pembaruan: "downloading" / "installing". */
export function onUpdateStatus(
  cb: (phase: string) => void,
): Promise<UnlistenFn> {
  return listen<string>("update-status", (event) => {
    cb(event.payload);
  });
}

/* ---------- Event sistem ---------- */

/** Berlangganan perubahan sakelar terima-selalu dari tray. */
export function onAlwaysReceiveChanged(
  cb: (enabled: boolean) => void,
): Promise<UnlistenFn> {
  return listen<boolean>("always-receive-changed", (event) => {
    cb(event.payload);
  });
}

/** Buka tautan eksternal yang aman (hanya http/https). */
export async function openExternalUrl(url: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Tautan tidak valid.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Tautan tidak valid.");
  }
  await openUrl(parsed.toString());
}
