export interface Config {
  userName: string;
  /** Avatar profil 1–5 (lihat komponen Avatar). */
  avatar: number;
  savePath: string;
  language: string;
  receiveEnabled: boolean;
  autoAcceptTrusted: boolean;
  machineId: string;
}

export interface TransferRecord {
  id: string;
  direction: string;
  peerName: string;
  peerIp: string;
  fileName: string;
  fileSize: number;
  status: string;
  progress: number;
  createdAt: number;
  finishedAt: number | null;
  error: string | null;
  /** Path lengkap berkas hasil terima (baru); null/absen untuk catatan lama. */
  destPath?: string | null;
}

export interface PeerInfo {
  id: string;
  name: string;
  /** Avatar profil peer 1–5; peer lama tanpa field ini dianggap 1. */
  avatar: number;
  ip: string;
  port: number;
  machineId: string;
  lastSeen: number;
}

/* ---------- Grup kirim ---------- */

export interface GroupMember {
  machineId: string;
  name: string;
  avatar: number;
  ip: string;
  port: number;
}

/** Grup aktif yang dibuat perangkat ini (dikelola backend). */
export interface GroupInfo {
  id: string;
  name: string;
  /** Avatar grup 1–5 (memakai palet Avatar). */
  avatar: number;
  members: GroupMember[];
}

/** Grup milik perangkat lain yang terlihat lewat discovery. */
export interface GroupAnnounce {
  id: string;
  name: string;
  avatar: number;
  ownerMachineId: string;
  ownerName: string;
  ownerAvatar: number;
  ip: string;
  port: number;
  memberCount: number;
  maxMembers: number;
  joinOpen: boolean;
  lastSeen: number;
}

/** Hasil permintaan bergabung (dijawab pemilik grup). */
export interface GroupJoinResult {
  accepted: boolean;
  reason: string;
}

/** Permintaan bergabung yang menunggu persetujuan pembuat grup. */
export interface GroupJoinRequest {
  id: string;
  groupId: string;
  machineId: string;
  name: string;
  avatar: number;
  ip: string;
  port: number;
  createdAt: number;
}

/* ---------- Ruang kirim (chat) ---------- */

export type ChatTargetStatus = "queued" | "sending" | "done" | "failed";

export interface ChatTarget {
  peerId: string;
  name: string;
  avatar: number;
  ip: string;
  port: number;
  /** Id transfer dari backend setelah perintah send_file dimulai. */
  transferId: string | null;
  progress: number;
  status: ChatTargetStatus;
  error?: string | null;
}

export interface ChatMessage {
  id: string;
  kind: "file" | "system";
  /** "in" = berkas diterima (bubble kiri), "out" = dikirim (bubble kanan). */
  direction: "in" | "out";
  /** Teks untuk pesan sistem; nama berkas untuk pesan berkas. */
  text?: string;
  fileName?: string;
  fileSize?: number;
  /** Pengirim untuk pesan masuk. */
  peerName?: string;
  peerAvatar?: number;
  createdAt: number;
  targets: ChatTarget[];
}

export interface NetworkInfo {
  hostname: string;
  ips: string[];
}

export interface AppInfo {
  version: string;
  dataDir: string;
  dbPath: string;
  receiverPort: number;
}

export interface TransferProgressEvent {
  id: string;
  progress: number;
  status: string;
}

export interface UpdateInfo {
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  downloadUrl: string;
  androidDownloadUrl?: string;
  releaseUrl: string;
  notes?: string | null;
}

/** Fase pemasangan pembaruan yang ditampilkan banner. */
export type UpdatePhase =
  | "idle"
  | "downloading"
  | "installing"
  | "ready"
  | "error";

/**
 * Jembatan Android yang disediakan MainActivity.kt lewat JavascriptInterface.
 * Hanya ada di Android; di desktop/web bernilai undefined sehingga pemanggil
 * wajib memakai optional chaining. Semua transfer berkasnya streaming di sisi
 * Kotlin — frontend tidak pernah memuat isi berkas ke memori.
 */
export interface ShareItAndroidBridge {
  /** Ubah content URI menjadi path filesystem asli tanpa menyalin; null bila tidak bisa. */
  resolvePath(uri: string): string | null;
  /** Salin streaming (chunked) dari content URI ke cache; mengembalikan path cache, atau null. */
  copyToCache(uri: string): string | null;
  /**
   * Salin streaming di latar belakang: hasil dikirim lewat
   * window.__kirimsuCopyResult(callbackId, path). true bila salinan dimulai.
   */
  copyToCacheAsync?(uri: string, callbackId: string): boolean;
  /** true bila task Android dihapus dari Recents (pengguna menutup aplikasi). */
  wasTaskRemoved?(): boolean;
  /** Buka halaman pengaturan izin "Akses semua file". */
  openManageStorageSettings(): void;
  /** Buka berkas dengan aplikasi terkait via Intent VIEW; "ok" bila berhasil dimulai. */
  openFile(path: string): string | null;
  /** Tahan/lepas WifiLock + WakeLock selama transfer aktif agar Wi-Fi tidak tidur saat layar mati. */
  setTransferActive(active: boolean): void;
  /**
   * Beri tahu sisi Android bahwa pemindaian aktif/berhenti: foreground
   * service (dan notifikasinya) hanya hidup saat memindai atau ada
   * transfer, sehingga tidak ada notifikasi menetap saat menganggur.
   */
  setDiscoveryActive?(active: boolean): void;
  /**
   * Minta ulang izin yang dibutuhkan: "ok" bila sudah lengkap, "requested"
   * bila dialog izin runtime diminta, "settings" bila pengguna harus
   * mengaktifkan manual di pengaturan (akses semua file / pengaturan aplikasi).
   */
  requestPermissionsAgain?(): string;
  /** Daftarkan berkas hasil terima ke MediaStore agar terlihat di Galeri/Files. */
  scanFile?(path: string): void;
  /** Ambil berkas yang dibagikan lewat share sheet (JSON array path). */
  takeSharedFiles?(): string;
  /** Bagikan APK aplikasi ini; "ok" bila berhasil, "error:..." bila gagal. */
  shareAppApk?(): string;
  /** Mulai unduh/pasang APK pembaruan; "started", "settings", atau "error:...". */
  startApkUpdate?(url: string): string;
}

declare global {
  interface Window {
    ShareItAndroid?: ShareItAndroidBridge;
    /** Callback hasil copyToCacheAsync dari bridge Kotlin (dipasang frontend). */
    __kirimsuCopyResult?: (callbackId: string, path: string | null) => void;
    /** Callback dari bridge Kotlin saat ada berkas dibagikan ke aplikasi. */
    __kirimsuOnSharedFiles?: () => void;
    /** Penanda jendela popup yang disuntikkan Tauri (mis. "history"). */
    __kirimsuPopup?: string;
    /** Callback event pembaruan APK dari bridge Kotlin. */
    __kirimsuUpdateEvent?: (event: string) => void;
  }
}
