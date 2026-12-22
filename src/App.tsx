import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  addGroupMember,
  cancelTransfer,
  checkForUpdate,
  clearTransfers,
  closeGroup,
  createGroup,
  ensureSaveDir,
  getAppInfo,
  getConfig,
  getGroup,
  getNetworkInfo,
  getProcessToken,
  getReceiverPort,
  installUpdate,
  listGroupJoinRequests,
  listTransfers,
  onAlwaysReceiveChanged,
  onGroupFound,
  onGroupJoinRequest,
  onPeerFound,
  onShareRequest,
  onTransferProgress,
  onTransferReceived,
  onUpdateStatus,
  openExternalUrl,
  openFile,
  pingPeer,
  refreshDiscovery,
  requestGroupJoin,
  respondGroupJoin,
  revealInExplorer,
  saveConfig as saveConfigApi,
  sendFile,
  startDiscovery,
  startReceiver,
  stopDiscovery,
  stopReceiver,
  takeLaunchShare,
  updateGroup,
} from "./api";
import type {
  AppInfo,
  ChatMessage,
  ChatTarget,
  ChatTargetStatus,
  Config,
  GroupAnnounce,
  GroupInfo,
  GroupJoinRequest,
  NetworkInfo,
  PeerInfo,
  TransferRecord,
  UpdateInfo,
  UpdatePhase,
} from "./types";
import {
  normalizeTransferStatus,
  toTargetStatus,
} from "./lib/transferStatus";
import {
  MobileBottomNav,
  MobileHeader,
  Sidebar,
} from "./components/Sidebar";
import type { TabId } from "./components/Sidebar";
import { SendPanel } from "./components/SendPanel";
import { HistoryPanel } from "./components/HistoryPanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { SplashScreen } from "./components/SplashScreen";
import { OnboardingProfile } from "./components/OnboardingProfile";
import { UpdateBanner } from "./components/UpdateBanner";
import { XIcon } from "./components/icons";
import {
  errorMessage,
  fileNameFromPath,
  getStatusMeta,
  isReceiveDirection,
  joinPath,
  normalizeProgress,
  toDate,
} from "./components/ui";

/** Kunci localStorage penanda onboarding profil sudah diselesaikan. */
const PROFILE_ONBOARDED_KEY = "kirimsu.profileOnboarded.v1";
const RELEASE_LATEST_URL =
  "https://github.com/Mambruk60/Kirimsu/releases/latest";
const SPLASH_MIN_MS = 900;
/** Batas tunggu data inti saat start; splash tidak boleh menunggu selamanya. */
const INITIAL_LOAD_TIMEOUT_MS = 8000;
/** Batas tunggu data pelengkap (jaringan, info aplikasi, riwayat). */
const INITIAL_EXTRA_TIMEOUT_MS = 5000;
/** Batas tunggu menyalakan pemindaian/penerima saat start. */
const STARTUP_START_TIMEOUT_MS = 8000;

/**
 * Batasi satu panggilan backend dengan waktu tunggu. Promise aslinya tidak
 * dibatalkan (backend tetap menyelesaikan kerjanya); hanya hasilnya yang
 * diabaikan bila terlambat, supaya splash bisa berakhir dengan error inline.
 */
function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message = "Memuat terlalu lama. Coba lagi.",
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function hasProfileOnboarded(): boolean {
  try {
    return window.localStorage.getItem(PROFILE_ONBOARDED_KEY) !== null;
  } catch {
    // Penyimpanan tidak tersedia: lewati onboarding agar tidak macet.
    return true;
  }
}

function isDefaultProfileName(name: string | null | undefined): boolean {
  const trimmed = (name ?? "").trim();
  return trimmed === "" || trimmed.toLowerCase() === "saya";
}

/* ---------- Ruang kirim tersimpan ----------
   Bertahan saat jendela disembunyikan ke tray dan saat activity/WebView
   dibuat ulang dalam proses yang sama (sessionStorage ikut bertahan),
   tetapi berakhir saat proses aplikasi benar-benar berhenti: penanda
   hidup di sessionStorage hilang, sehingga cold start berikutnya tidak
   memulihkan ruang lama. Ruang juga berakhir bila pengguna keluar
   eksplisit atau menutup aplikasi (task dihapus dari Recents). */

const ROOM_STORAGE_KEY = "kirimsu.room.v1";
/** Penanda sesi hidup: ada hanya selama proses aplikasi masih berjalan. */
const ROOM_ALIVE_KEY = "kirimsu.room.alive.v1";

interface SavedRoom {
  step: 1 | 2;
  selectedPeerIds: string[];
  activeGroupId: string | null;
  savedAt: number;
  /** Token proses saat ruang disimpan; pembeda cold start vs reload WebView. */
  processToken?: string;
}

function readSavedRoom(): SavedRoom | null {
  try {
    const raw = window.localStorage.getItem(ROOM_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedRoom> | null;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      step: parsed.step === 2 ? 2 : 1,
      selectedPeerIds: Array.isArray(parsed.selectedPeerIds)
        ? parsed.selectedPeerIds.filter(
            (id): id is string => typeof id === "string",
          )
        : [],
      activeGroupId:
        typeof parsed.activeGroupId === "string"
          ? parsed.activeGroupId
          : null,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
      processToken:
        typeof parsed.processToken === "string" && parsed.processToken !== ""
          ? parsed.processToken
          : undefined,
    };
  } catch {
    // JSON rusak / penyimpanan diblokir: anggap tidak ada ruang tersimpan.
    return null;
  }
}

function isRoomAlive(): boolean {
  try {
    return window.sessionStorage.getItem(ROOM_ALIVE_KEY) === "1";
  } catch {
    // sessionStorage diblokir: anggap sesi hidup agar tidak menghapus room
    // hanya karena penanda tidak bisa dibaca.
    return true;
  }
}

function writeSavedRoom(room: SavedRoom) {
  try {
    window.localStorage.setItem(ROOM_STORAGE_KEY, JSON.stringify(room));
  } catch {
    /* Penyimpanan penuh/diblokir: ruang kirim tetap berjalan tanpa restore. */
  }
  try {
    // Sesi hidup selama proses ini berjalan; hilang saat aplikasi ditutup.
    window.sessionStorage.setItem(ROOM_ALIVE_KEY, "1");
  } catch {
    /* sessionStorage diblokir: restore setelah reload tidak dijamin. */
  }
}

function clearSavedRoom() {
  try {
    window.localStorage.removeItem(ROOM_STORAGE_KEY);
  } catch {
    /* Abaikan. */
  }
  try {
    window.sessionStorage.removeItem(ROOM_ALIVE_KEY);
  } catch {
    /* Abaikan. */
  }
}

export default function App() {
  const [tab, setTab] = useState<TabId>("send");
  const [config, setConfig] = useState<Config | null>(null);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [splashMinElapsed, setSplashMinElapsed] = useState(false);
  const [onboarded, setOnboarded] = useState(() => hasProfileOnboarded());
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updatePhase, setUpdatePhase] = useState<UpdatePhase>("idle");

  const [peers, setPeers] = useState<PeerInfo[]>([]);
  const [selectedPeerIds, setSelectedPeerIds] = useState<string[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [discoveryBusy, setDiscoveryBusy] = useState(false);

  const [files, setFiles] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [incomingMessages, setIncomingMessages] = useState<ChatMessage[]>([]);
  const [sendStep, setSendStep] = useState<1 | 2>(1);
  /** Status online per id target (hasil ping berkala selama ruang kirim). */
  const [onlinePeers, setOnlinePeers] = useState<Record<string, boolean>>({});
  /** Restore ruang kirim selesai: efek simpan menunggu ini agar tidak
   *  menimpa data tersimpan dengan state awal sebelum dipulihkan. */
  const [roomReady, setRoomReady] = useState(false);
  const roomSaveSuppressedRef = useRef(false);
  const [activeGroup, setActiveGroup] = useState<GroupInfo | null>(null);
  const [groupRequests, setGroupRequests] = useState<GroupJoinRequest[]>([]);
  const [groups, setGroups] = useState<GroupAnnounce[]>([]);
  const [joiningGroupId, setJoiningGroupId] = useState<string | null>(null);
  const [joinedGroupIds, setJoinedGroupIds] = useState<string[]>([]);

  const [receiverOn, setReceiverOn] = useState(false);
  const [receiverPort, setReceiverPort] = useState<number | null>(null);
  const [receiverBusy, setReceiverBusy] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);

  const [transfers, setTransfers] = useState<TransferRecord[]>([]);

  const isAndroid =
    typeof navigator !== "undefined" && navigator.userAgent.includes("Android");
  const isWindowsDesktop =
    !isAndroid &&
    typeof navigator !== "undefined" &&
    /Windows/i.test(navigator.userAgent);

  const discoveringRef = useRef(false);
  const discoveryBusyRef = useRef(false);
  /** Token proses aplikasi; kosong bila gagal didapat (fallback sessionStorage). */
  const processTokenRef = useRef<string | null>(null);
  /** Cegah klik ganda memicu dua unduhan/instalasi pembaruan. */
  const updateBusyRef = useRef(false);
  const receiverOnRef = useRef(false);
  const receiverPortRef = useRef<number | null>(null);
  const receiverStartPromiseRef = useRef<Promise<number> | null>(null);
  const transfersRef = useRef<Set<string>>(new Set());
  /** Pemetaan id transfer backend → pesan chat & perangkat tujuannya. */
  const chatBindingsRef = useRef<Map<string, { messageId: string; peerId: string }>>(
    new Map(),
  );
  /** Event progres terakhir yang tiba sebelum binding chat terdaftar
   *  (race untuk berkas kecil yang selesai sangat cepat). */
  const pendingProgressRef = useRef<
    Map<string, { progress: number; status: ChatTargetStatus }>
  >(new Map());
  /** Pemetaan id transfer masuk → id pesan chat (bubble kiri). */
  const incomingBindingsRef = useRef<Map<string, string>>(new Map());
  const incomingPendingRef = useRef<Set<string>>(new Set());
  const peersRef = useRef<PeerInfo[]>([]);
  /** Konfigurasi terbaru: dasar penggabungan patch saat menyimpan berurutan. */
  const configRef = useRef<Config | null>(null);

  useEffect(() => {
    transfersRef.current = new Set(transfers.map((t) => t.id));
  }, [transfers]);

  useEffect(() => {
    peersRef.current = peers;
  }, [peers]);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  discoveringRef.current = discovering;
  discoveryBusyRef.current = discoveryBusy;

  /* Splash minimal ±900 ms; tetap menunggu loadInitial selesai. */
  useEffect(() => {
    const timer = window.setTimeout(() => setSplashMinElapsed(true), SPLASH_MIN_MS);
    return () => window.clearTimeout(timer);
  }, []);

  /* Pulihkan ruang kirim saat aplikasi/WebView dibuat ulang. Task yang
     dihapus dari Recents berarti pengguna menutup aplikasi: ruang berakhir.
     Token proses membedakan cold start (proses baru) dari reload WebView
     dalam proses yang sama; penanda sessionStorage lama tetap menjadi
     fallback bila token gagal didapat. */
  useEffect(() => {
    let cancelled = false;

    const restore = async () => {
      let token: string | null = null;
      try {
        const rawToken = await getProcessToken();
        if (typeof rawToken === "string" && rawToken.trim() !== "") {
          token = rawToken;
        }
      } catch {
        token = null;
      }
      if (cancelled) return;
      processTokenRef.current = token;

      const bridge =
        typeof window !== "undefined" ? window.ShareItAndroid : undefined;
      let taskRemoved = false;
      try {
        taskRemoved = bridge?.wasTaskRemoved?.() === true;
      } catch {
        /* Bridge tidak tersedia / gagal: anggap task masih hidup. */
      }
      if (taskRemoved) {
        clearSavedRoom();
        setRoomReady(true);
        return;
      }

      const saved = readSavedRoom();
      if (!saved) {
        setRoomReady(true);
        return;
      }
      if (token && saved.processToken) {
        if (saved.processToken !== token) {
          // Cold start setelah proses aplikasi benar-benar berakhir: token
          // proses berubah, jadi sesi ruang kirim lama tidak dipulihkan.
          clearSavedRoom();
          setRoomReady(true);
          return;
        }
        // Token sama: reload WebView dalam proses yang sama → pulihkan.
      } else if (!isRoomAlive()) {
        // Fallback penanda lama / token gagal didapat: cold start.
        clearSavedRoom();
        setRoomReady(true);
        return;
      }

      let group: GroupInfo | null = null;
      if (saved.step === 2 && saved.activeGroupId) {
        try {
          group = await getGroup();
        } catch {
          group = null;
        }
      }
      if (cancelled) return;

      if (saved.selectedPeerIds.length > 0) {
        // Peer yang sudah tidak terlihat disaring belakangan oleh TTL radar.
        setSelectedPeerIds(saved.selectedPeerIds);
      }
      if (saved.step === 2) {
        if (saved.activeGroupId) {
          // Grup hanya dipulihkan bila backend masih mengingatnya; setelah
          // proses mati memori grup hilang dan pengguna kembali ke radar.
          if (group) {
            setActiveGroup(group);
            setSendStep(2);
          }
        } else if (saved.selectedPeerIds.length > 0) {
          // Ruang 1:1 / beberapa perangkat tanpa grup: cukup pilihan peer.
          setSendStep(2);
        }
      }
      setRoomReady(true);
    };

    void restore();

    return () => {
      cancelled = true;
    };
  }, []);

  /* Simpan ruang kirim setiap berubah (hanya saat ada isi yang berarti). */
  useEffect(() => {
    if (!roomReady) return;
    if (roomSaveSuppressedRef.current) {
      if (sendStep !== 2) {
        // Setelah keluar eksplisit: sisa pilihan di radar tidak disimpan ulang.
        clearSavedRoom();
        return;
      }
      roomSaveSuppressedRef.current = false;
    }
    if (sendStep === 2 || activeGroup || selectedPeerIds.length > 0) {
      writeSavedRoom({
        step: sendStep,
        selectedPeerIds,
        activeGroupId: activeGroup?.id ?? null,
        savedAt: Date.now(),
        processToken: processTokenRef.current ?? undefined,
      });
    } else {
      clearSavedRoom();
    }
  }, [roomReady, sendStep, selectedPeerIds, activeGroup]);

  /* Indikator online: selama ruang kirim terbuka, ping tiap target 5 detik
     sekali; kegagalan dicoba lagi pada tick berikutnya. */
  useEffect(() => {
    if (sendStep !== 2) {
      setOnlinePeers((prev) =>
        Object.keys(prev).length === 0 ? prev : {},
      );
      return;
    }
    const targets = activeGroup
      ? activeGroup.members
          .filter((member) => member.port > 0)
          .map((member) => ({
            id: member.machineId,
            ip: member.ip,
            port: member.port,
          }))
      : peers
          .filter(
            (peer) => selectedPeerIds.includes(peer.id) && peer.port > 0,
          )
          .map((peer) => ({ id: peer.id, ip: peer.ip, port: peer.port }));
    if (targets.length === 0) {
      setOnlinePeers((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }

    let cancelled = false;
    const check = () => {
      for (const target of targets) {
        void pingPeer(target.ip, target.port)
          .then(() => {
            if (cancelled) return;
            setOnlinePeers((prev) =>
              prev[target.id] ? prev : { ...prev, [target.id]: true },
            );
          })
          .catch(() => {
            if (cancelled) return;
            setOnlinePeers((prev) =>
              prev[target.id] === false
                ? prev
                : { ...prev, [target.id]: false },
            );
          });
      }
    };
    check();
    const timer = window.setInterval(check, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sendStep, activeGroup, peers, selectedPeerIds]);

  /* Navigasi back Android (tombol sistem): halaman Riwayat/Pengaturan
     dan ruang kirim (langkah 2) didorong sebagai entri history; saat
     tombol back sistem ditekan, WebView memanggil goBack() sehingga
     `popstate` mengembalikan ke Kirim / langkah radar. Tombol back UI
     memakai jalur history yang sama (satu sumber kebenaran). */
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const sendStepRef = useRef(sendStep);
  sendStepRef.current = sendStep;
  const popHandledRef = useRef(false);

  useEffect(() => {
    if (popHandledRef.current) {
      popHandledRef.current = false;
      return;
    }
    if (tab !== "send" || sendStep === 2) {
      window.history.pushState({ kirimsuSub: true }, "", window.location.href);
    }
  }, [tab, sendStep]);

  useEffect(() => {
    const onPopState = () => {
      if (tabRef.current === "send" && sendStepRef.current === 2) {
        popHandledRef.current = true;
        setSendStep(1);
      } else if (tabRef.current !== "send") {
        popHandledRef.current = true;
        setTab("send");
      }
      // Sudah di beranda: biarkan perilaku bawaan (potensi keluar aplikasi).
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  /* Kembali dari ruang kirim ke radar (tombol UI atau back Android):
     minta backend memancarkan ulang peer yang sudah dikenal dan mengirim
     discover segera, supaya kedua perangkat langsung saling menemukan
     tanpa harus menghentikan lalu memulai pemindaian. Ruang tersimpan
     juga dihapus: keluar dari ruang (jalur mana pun) mengakhiri sesi,
     jadi aplikasi tidak membuka kembali ruang yang sudah ditinggalkan. */
  const prevSendStepRef = useRef(sendStep);
  useEffect(() => {
    const previous = prevSendStepRef.current;
    prevSendStepRef.current = sendStep;
    if (previous === 2 && sendStep === 1) {
      clearSavedRoom();
      if (discovering) {
        void refreshDiscovery().catch(() => {
          /* Penemuan mungkin sudah berhenti; abaikan. */
        });
      }
    }
  }, [sendStep, discovering]);

  const handleStepChange = useCallback((next: 1 | 2) => {
    if (
      next === 1 &&
      sendStepRef.current === 2 &&
      window.history.state?.kirimsuSub
    ) {
      window.history.back();
    } else {
      setSendStep(next);
    }
  }, []);

  /* Android: tahan WifiLock/WakeLock Kotlin selama ada transfer aktif
     agar Wi-Fi tidak tidur di tengah transfer besar saat layar mati.
     Di desktop bridge tidak ada (no-op). */
  const transferLockRef = useRef(false);
  useEffect(() => {
    const active = transfers.some(
      (t) => getStatusMeta(t.status).key === "ongoing",
    );
    if (active !== transferLockRef.current) {
      transferLockRef.current = active;
      try {
        window.ShareItAndroid?.setTransferActive?.(active);
      } catch {
        /* Bridge tidak tersedia; abaikan. */
      }
    }
  }, [transfers]);

  const showError = useCallback((message: string) => {
    setError(message);
  }, []);

  /* Pesan sukses tidak lagi ditampilkan sebagai notifikasi. */
  const showNotice = useCallback((_message: string) => {
    /* No-op: tidak ada toast/notifikasi sukses. */
  }, []);

  /* Banner galat inline hilang sendiri setelah cukup lama. */
  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(null), 12000);
    return () => window.clearTimeout(timer);
  }, [error]);

  /* Buang pengumuman grup yang sudah tidak terdengar (TTL 25 detik). */
  useEffect(() => {
    const timer = setInterval(() => {
      const cutoff = Date.now() / 1000 - 25;
      setGroups((prev) => prev.filter((group) => group.lastSeen >= cutoff));
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  /* Buang perangkat yang sudah tidak terlihat (TTL 30 detik) agar radar
     tidak menyisakan perangkat yang sudah pergi; id yang terbuang ikut
     dilepas dari pilihan supaya kirim tidak gagal ke perangkat hilang.
     lastSeen dari backend bisa detik epoch, jadi dibaca lewat toDate(). */
  useEffect(() => {
    const timer = setInterval(() => {
      const cutoff = Date.now() - 30_000;
      const alive = peersRef.current.filter(
        (peer) => toDate(peer.lastSeen).getTime() >= cutoff,
      );
      if (alive.length === peersRef.current.length) return;
      setPeers(alive);
      const aliveIds = new Set(alive.map((peer) => peer.id));
      setSelectedPeerIds((prev) => prev.filter((id) => aliveIds.has(id)));
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  /* Sinkronkan state penerima dari backend; kegagalan diabaikan (best effort). */
  const syncReceiverState = useCallback(async () => {
    try {
      const port = await getReceiverPort();
      if (port > 0) {
        receiverOnRef.current = true;
        receiverPortRef.current = port;
        setReceiverOn(true);
        setReceiverPort(port);
      } else {
        receiverOnRef.current = false;
        receiverPortRef.current = null;
        setReceiverOn(false);
        setReceiverPort(null);
      }
    } catch {
      /* Abaikan: sinkronisasi tidak boleh membatalkan operasi yang berhasil. */
    }
  }, []);

  /* Pastikan server penerima berjalan; idempoten dan aman dipanggil
     bersamaan (memakai ref + promise in-flight) tanpa menyimpan preferensi
     "Selalu Terima". Mengembalikan port penerima (0 bila tidak diketahui). */
  const ensureReceiverRunning = useCallback(async (): Promise<number> => {
    if (receiverOnRef.current) {
      if (receiverPortRef.current !== null) return receiverPortRef.current;
      try {
        const port = await getReceiverPort();
        if (port > 0) {
          receiverPortRef.current = port;
          setReceiverPort(port);
          return port;
        }
      } catch {
        /* Abaikan: pemanggil tetap bisa melanjutkan. */
      }
      return 0;
    }
    if (!receiverStartPromiseRef.current) {
      const promise = startReceiver()
        .then((port) => {
          receiverOnRef.current = true;
          receiverPortRef.current = port;
          setReceiverOn(true);
          setReceiverPort(port);
          return port;
        })
        .finally(() => {
          receiverStartPromiseRef.current = null;
        });
      receiverStartPromiseRef.current = promise;
    }
    return receiverStartPromiseRef.current;
  }, []);

  const refreshTransfers = useCallback(async () => {
    try {
      const data = await listTransfers(200);
      setTransfers(data);
      const byId = new Map(data.map((item) => [item.id, item]));
      // Event progres untuk transfer masuk yang sudah termaterialisasi
      // tidak perlu lagi disimpan sebagai pending.
      for (const id of Array.from(pendingProgressRef.current.keys())) {
        if (byId.has(id) && incomingBindingsRef.current.has(id)) {
          pendingProgressRef.current.delete(id);
        }
      }
      // Sinkronkan bubble chat dari catatan transfer: lengkapi ukuran
      // berkas dan samakan status/progres tiap target dengan record
      // terbaru — memperbaiki bubble yang event akhirnya terlewat
      // karena race registrasi binding.
      setMessages((prev) =>
        prev.map((message) => {
          let changed = false;
          const targets = message.targets.map((target) => {
            const record = target.transferId
              ? byId.get(target.transferId)
              : undefined;
            if (!record) return target;
            const status = toTargetStatus(normalizeTransferStatus(record.status));
            if (
              target.progress !== record.progress ||
              target.status !== status
            ) {
              changed = true;
            }
            return {
              ...target,
              progress: record.progress,
              status,
              error: record.error ?? target.error,
            };
          });
          const record = message.targets
            .map((target) =>
              target.transferId ? byId.get(target.transferId) : undefined,
            )
            .find((item): item is TransferRecord => !!item);
          const fileSize = message.fileSize || record?.fileSize || 0;
          if (!changed && fileSize === message.fileSize) return message;
          return { ...message, fileSize, targets };
        }),
      );
      setIncomingMessages((prev) =>
        prev.map((message) => {
          const targets = message.targets.map((target) => {
            const record = target.transferId
              ? byId.get(target.transferId)
              : undefined;
            if (!record) return target;
            return {
              ...target,
              progress: record.progress,
              status: toTargetStatus(normalizeTransferStatus(record.status)),
              error: record.error ?? target.error,
            };
          });
          return targets.some((t, i) => t !== message.targets[i])
            ? { ...message, targets }
            : message;
        }),
      );
    } catch (err) {
      showError(errorMessage(err));
    }
  }, [showError]);

  /** Buat/perbarui bubble kiri untuk berkas yang sedang/masuk diterima. */
  const upsertIncomingMessage = useCallback(
    (record: TransferRecord, progress: number, backendStatus: string) => {
      const status: ChatTargetStatus = toTargetStatus(
        normalizeTransferStatus(backendStatus),
      );
      const messageId = `in-${record.id}`;
      incomingBindingsRef.current.set(record.id, messageId);

      const peer = peersRef.current.find((item) => item.ip === record.peerIp);
      const avatar = peer?.avatar ?? 1;
      const percent = status === "done" ? 100 : normalizeProgress(progress);

      setIncomingMessages((prev) => {
        const target: ChatTarget = {
          peerId: record.peerIp || record.peerName,
          name: record.peerName || record.peerIp || "Perangkat lain",
          avatar,
          ip: record.peerIp,
          port: 0,
          transferId: record.id,
          progress: percent,
          status,
        };
        const existing = prev.find((message) => message.id === messageId);
        if (existing) {
          return prev.map((message) =>
            message.id === messageId
              ? { ...message, targets: [target] }
              : message,
          );
        }
        const next: ChatMessage = {
          id: messageId,
          kind: "file",
          direction: "in",
          fileName: record.fileName,
          fileSize: record.fileSize,
          peerName: record.peerName || record.peerIp,
          peerAvatar: avatar,
          createdAt: Date.now(),
          targets: [target],
        };
        return [next, ...prev].slice(0, 100);
      });
    },
    [],
  );

  /** Lengkapi bubble masuk dari catatan transfer saat progress pertama tiba. */
  const materializeIncoming = useCallback(
    async (id: string, progress: number, backendStatus: string) => {
      if (
        incomingBindingsRef.current.has(id) ||
        incomingPendingRef.current.has(id)
      ) {
        return;
      }
      incomingPendingRef.current.add(id);
      try {
        const data = await listTransfers(200);
        setTransfers(data);
        const record = data.find((item) => item.id === id);
        if (record && isReceiveDirection(record.direction)) {
          upsertIncomingMessage(record, progress, backendStatus);
        }
      } catch {
        /* Abaikan: progress tetap tampil lewat daftar transfer. */
      } finally {
        incomingPendingRef.current.delete(id);
      }
    },
    [upsertIncomingMessage],
  );

  /* Muat konfigurasi, info jaringan, info aplikasi, dan riwayat awal.
     Setiap panggilan diberi batas waktu agar backend yang menggantung
     (mis. setup jaringan lambat) tidak menahan splash selamanya: loadInitial
     selalu selesai, gagal sekalipun, dan error tampil inline di aplikasi. */
  const loadInitial = useCallback(async () => {
    const [cfgResult, netResult, appResult, transfersResult] =
      await Promise.allSettled([
        withTimeout(getConfig(), INITIAL_LOAD_TIMEOUT_MS),
        withTimeout(getNetworkInfo(), INITIAL_EXTRA_TIMEOUT_MS),
        withTimeout(getAppInfo(), INITIAL_EXTRA_TIMEOUT_MS),
        withTimeout(listTransfers(200), INITIAL_EXTRA_TIMEOUT_MS),
      ]);

    if (cfgResult.status === "fulfilled") {
      configRef.current = cfgResult.value;
      setConfig(cfgResult.value);
      setConfigError(null);
    } else {
      setConfigError(errorMessage(cfgResult.reason));
      showError(
        `Gagal memuat pengaturan: ${errorMessage(cfgResult.reason)}`,
      );
    }

    if (netResult.status === "fulfilled") {
      setNetwork(netResult.value);
    } else {
      showError(
        `Gagal memuat info jaringan: ${errorMessage(netResult.reason)}`,
      );
    }

    if (appResult.status === "fulfilled") {
      setAppInfo(appResult.value);
    }

    if (transfersResult.status === "fulfilled") {
      setTransfers(transfersResult.value);
    }

    if (cfgResult.status === "fulfilled") {
      /* Non-kritis: backend sudah membuat folder simpan saat startup
         (create_dir_all di setup). Jangan tahan splash untuk operasi
         disk ini; jalankan best-effort setelah data inti termuat. */
      void ensureSaveDir().catch((err: unknown) => {
        showError(`Folder penyimpanan belum siap: ${errorMessage(err)}`);
      });

      /* "Selalu Terima" aktif saat start: backend menyalakan penerima,
         dan UI harus ikut memindai agar radar mencerminkan mode siap
         dikirimi. start_discovery juga menyalakan penerima (idempoten),
         jadi satu panggilan ini cukup; konfigurasi tidak disimpan ulang. */
      if (cfgResult.value.receiveEnabled && !discoveringRef.current) {
        try {
          try {
            await withTimeout(
              ensureReceiverRunning(),
              STARTUP_START_TIMEOUT_MS,
            );
          } catch {
            /* Sinkronisasi penerima di bawah akan merekonsiliasi state. */
          }
          await withTimeout(startDiscovery(), STARTUP_START_TIMEOUT_MS);
          discoveringRef.current = true;
          setDiscovering(true);
          try {
            window.ShareItAndroid?.setDiscoveryActive?.(true);
          } catch {
            /* Bridge tidak tersedia; abaikan. */
          }
        } catch (err) {
          showError(
            `Pemindaian perangkat gagal dimulai: ${errorMessage(err)}`,
          );
        }
      }
    }

    /* Sinkronkan status penerima sekali (best effort, tidak menahan
       splash). Bila pemindaian menyala, penerima sudah aktif di backend. */
    void syncReceiverState();
  }, [ensureReceiverRunning, showError, syncReceiverState]);

  useEffect(() => {
    let cancelled = false;
    void loadInitial()
      .catch((err: unknown) => {
        // Pengaman: loadInitial dirancang tidak melempar, tetapi bila
        // terjadi, splash tetap berakhir dan error tampil inline.
        if (!cancelled) showError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setInitialLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [loadInitial, showError]);

  /* Dengarkan event peer, kemajuan transfer, dan berkas masuk. */
  useEffect(() => {
    let cancelled = false;
    const unlisteners: UnlistenFn[] = [];

    function track(promise: Promise<UnlistenFn>) {
      promise
        .then((fn) => {
          if (cancelled) {
            fn();
          } else {
            unlisteners.push(fn);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            showError(
              `Gagal mendengarkan perubahan: ${errorMessage(err)}`,
            );
          }
        });
    }

    track(
      onPeerFound((peer) => {
        setPeers((prev) => {
          const index = prev.findIndex(
            (item) =>
              item.id === peer.id ||
              (item.ip === peer.ip && item.port === peer.port),
          );
          if (index >= 0) {
            const next = [...prev];
            next[index] = peer;
            return next;
          }
          return [...prev, peer];
        });
      }),
    );

    track(
      onTransferProgress((event) => {
        const binding = chatBindingsRef.current.get(event.id);
        if (binding) {
          const nextStatus = toTargetStatus(normalizeTransferStatus(event.status));
          setMessages((prev) =>
            prev.map((message) =>
              message.id === binding.messageId
                ? {
                    ...message,
                    targets: message.targets.map((target) =>
                      target.peerId === binding.peerId
                        ? {
                            ...target,
                            progress: normalizeProgress(event.progress),
                            status: nextStatus,
                          }
                        : target,
                    ),
                  }
                : message,
            ),
          );
        }

        const incomingMessageId = incomingBindingsRef.current.get(event.id);
        if (incomingMessageId) {
          setIncomingMessages((prev) =>
            prev.map((message) =>
              message.id === incomingMessageId
                ? {
                    ...message,
                    targets: message.targets.map((target) =>
                      target.transferId === event.id
                        ? {
                            ...target,
                            progress: normalizeProgress(event.progress),
                            status: toTargetStatus(normalizeTransferStatus(event.status)),
                          }
                        : target,
                    ),
                  }
                : message,
            ),
          );
        } else if (!binding) {
          // Event tiba sebelum binding chat terdaftar (race send_file
          // untuk berkas kecil yang selesai sangat cepat): simpan yang
          // terakhir agar diterapkan begitu binding dibuat.
          pendingProgressRef.current.set(event.id, {
            progress: event.progress,
            status: toTargetStatus(normalizeTransferStatus(event.status)),
          });
          void materializeIncoming(event.id, event.progress, event.status);
        }

        if (!transfersRef.current.has(event.id)) {
          void refreshTransfers();
          return;
        }
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === event.id
              ? { ...item, progress: event.progress, status: event.status }
              : item,
          ),
        );
      }),
    );

    track(
      onGroupFound((group) => {
        setGroups((prev) => {
          const index = prev.findIndex((item) => item.id === group.id);
          if (index >= 0) {
            const next = [...prev];
            next[index] = group;
            return next;
          }
          return [...prev, group];
        });
      }),
    );

    track(
      onGroupJoinRequest((request) => {
        setGroupRequests((prev) => [
          ...prev.filter((item) => item.id !== request.id),
          request,
        ]);
      }),
    );

    track(
      onTransferReceived((record) => {
        void refreshTransfers();
        if (record && record.fileName) {
          upsertIncomingMessage(record, 100, "completed");
          try {
            const bridge =
              typeof window !== "undefined"
                ? window.ShareItAndroid
                : undefined;
            if (bridge?.scanFile) {
              const scanPath =
                record.destPath ||
                joinPath(
                  configRef.current?.savePath ?? "",
                  record.fileName,
                );
              if (scanPath) bridge.scanFile(scanPath);
            }
          } catch {
            /* Bridge MediaStore tidak tersedia; abaikan. */
          }
        }
      }),
    );

    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [
    materializeIncoming,
    refreshTransfers,
    showError,
    upsertIncomingMessage,
  ]);

  /* Antrean simpan berurutan: setiap patch digabung ke konfigurasi
     TERBARU (configRef), bukan snapshot closure yang mungkin basi,
     sehingga aksi hampir bersamaan tidak saling menimpa (lost update). */
  const persistQueueRef = useRef<Promise<unknown>>(Promise.resolve());

  const persistConfig = useCallback(
    (patch: Partial<Config>): Promise<boolean> => {
      const run = persistQueueRef.current.then(async () => {
        const base = configRef.current;
        if (!base) return false;
        try {
          const saved = await saveConfigApi({ ...base, ...patch });
          // Pakai hasil normalisasi backend, bukan objek sebelum normalisasi.
          configRef.current = saved;
          setConfig(saved);
          return true;
        } catch (err) {
          showError(errorMessage(err));
          return false;
        }
      });
      persistQueueRef.current = run;
      return run;
    },
    [showError],
  );

  const handleSaveConfig = useCallback(
    async (next: Config) => {
      if (await persistConfig(next)) {
        if (!isDefaultProfileName(next.userName)) {
          try {
            window.localStorage.setItem(PROFILE_ONBOARDED_KEY, "1");
          } catch {
            /* Abaikan: penyimpanan lokal tidak tersedia. */
          }
          setOnboarded(true);
        }
        showNotice("Pengaturan berhasil disimpan.");
      }
    },
    [persistConfig, showNotice],
  );

  /** Simpan profil dari onboarding pertama kali. */
  const handleOnboardingSave = useCallback(
    async (name: string, avatar: number) => {
      const base = configRef.current;
      if (!base) throw new Error("Pengaturan belum termuat.");
      const saved = await saveConfigApi({
        ...base,
        userName: name.trim(),
        avatar,
      });
      configRef.current = saved;
      setConfig(saved);
      try {
        window.localStorage.setItem(PROFILE_ONBOARDED_KEY, "1");
      } catch {
        /* Tetap lanjut meski localStorage diblokir. */
      }
      setOnboarded(true);
    },
    [],
  );

  const handleToggleReceiver = useCallback(
    async (on: boolean) => {
      if (!config) return;
      setReceiverBusy(true);
      try {
        if (on) {
          const port = await ensureReceiverRunning();
          const saved = await persistConfig({ receiveEnabled: true });
          if (saved) {
            showNotice(`Server penerima aktif di port ${port}.`);
          }
        } else {
          await stopReceiver();
          receiverOnRef.current = false;
          receiverPortRef.current = null;
          setReceiverOn(false);
          setReceiverPort(null);
          const saved = await persistConfig({ receiveEnabled: false });
          if (saved) {
            showNotice("Server penerima dihentikan.");
          }
        }
      } catch (err) {
        showError(errorMessage(err));
      } finally {
        setReceiverBusy(false);
      }
    },
    [config, ensureReceiverRunning, persistConfig, showError, showNotice],
  );

  /** Android: minta ulang izin lewat bridge Kotlin (dialog / pengaturan). */
  const handleRequestPermissions = useCallback(() => {
    const bridge =
      typeof window !== "undefined" ? window.ShareItAndroid : undefined;
    try {
      const status = bridge?.requestPermissionsAgain?.();
      if (status === "ok") {
        showNotice("Semua izin aplikasi sudah aktif.");
      } else if (status === "requested") {
        showNotice(
          "Permintaan izin dikirim. Izinkan akses berkas agar transfer berjalan.",
        );
      } else if (status === "settings") {
        showNotice(
          "Izin ditolak permanen. Aktifkan izin di pengaturan aplikasi yang terbuka.",
        );
      } else {
        showNotice("Fitur izin tidak tersedia di perangkat ini.");
      }
    } catch (err) {
      showError(errorMessage(err));
    }
  }, [showError, showNotice]);

  const startDiscoveryFlow = useCallback(async () => {
    if (discoveringRef.current || discoveryBusyRef.current) return;
    discoveryBusyRef.current = true;
    setDiscoveryBusy(true);
    try {
      await startDiscovery();
      discoveringRef.current = true;
      setDiscovering(true);
      try {
        // Jaga proses tetap hidup di background selama memindai.
        window.ShareItAndroid?.setDiscoveryActive?.(true);
      } catch {
        /* Bridge tidak tersedia; abaikan. */
      }
      await syncReceiverState();
      // start_discovery juga menyalakan penerima (idempoten), tetapi
      // receiveEnabled TIDAK disimpan otomatis di sini: preferensi
      // "Selalu Terima" hanya berubah lewat aksi eksplisit pengguna
      // (toggle tray atau toggle Server Penerima di Pengaturan).
    } catch (err) {
      showError(errorMessage(err));
    } finally {
      discoveryBusyRef.current = false;
      setDiscoveryBusy(false);
    }
  }, [showError, syncReceiverState]);

  const handleToggleDiscovery = useCallback(async () => {
    if (!discoveringRef.current) {
      await startDiscoveryFlow();
      return;
    }
    if (discoveryBusyRef.current) return;
    discoveryBusyRef.current = true;
    setDiscoveryBusy(true);
    try {
      await stopDiscovery();
      discoveringRef.current = false;
      setDiscovering(false);
      setPeers([]);
      setGroups([]);
      await syncReceiverState();
      try {
        // Foreground service (dan notifikasinya) tidak diperlukan lagi.
        window.ShareItAndroid?.setDiscoveryActive?.(false);
      } catch {
        /* Bridge tidak tersedia; abaikan. */
      }
      showNotice("Penemuan perangkat dihentikan.");
    } catch (err) {
      showError(errorMessage(err));
    } finally {
      discoveryBusyRef.current = false;
      setDiscoveryBusy(false);
    }
  }, [showError, showNotice, startDiscoveryFlow, syncReceiverState]);

  /* Berkas dari share sheet Android / context menu Windows: masukkan ke
     daftar kirim, buka tab Kirim langkah radar, lalu mulai pindai. */
  const ingestSharedPaths = useCallback(
    (paths: string[], startScan = true) => {
      const clean = Array.from(
        new Set(paths.map((path) => path.trim()).filter((path) => path !== "")),
      );
      if (clean.length === 0) return;
      setFiles((prev) => Array.from(new Set([...prev, ...clean])));
      setTab("send");
      setSendStep(1);
      handleStepChange(1);
      if (startScan && !discoveringRef.current) {
        void startDiscoveryFlow();
      }
    },
    [handleStepChange, startDiscoveryFlow],
  );

  const readAndroidSharedFiles = useCallback(() => {
    const bridge =
      typeof window !== "undefined" ? window.ShareItAndroid : undefined;
    if (!bridge?.takeSharedFiles) return;
    try {
      const raw = bridge.takeSharedFiles();
      if (!raw) return;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      const paths = parsed.filter(
        (item): item is string => typeof item === "string",
      );
      if (paths.length > 0) ingestSharedPaths(paths, true);
    } catch {
      /* Data bridge bukan JSON valid: abaikan. */
    }
  }, [ingestSharedPaths]);

  /* Android: callback share sheet, plus cek ulang saat aplikasi kembali
     terlihat/fokus untuk menangkap race saat penyalinan belum selesai. */
  useEffect(() => {
    const handler = () => {
      readAndroidSharedFiles();
    };
    window.__kirimsuOnSharedFiles = handler;
    const onVisibility = () => {
      if (document.visibilityState === "visible") readAndroidSharedFiles();
    };
    const onFocus = () => readAndroidSharedFiles();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    return () => {
      if (window.__kirimsuOnSharedFiles === handler) {
        delete window.__kirimsuOnSharedFiles;
      }
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, [readAndroidSharedFiles]);

  /* Setelah data awal termuat: ambil berkas dari context menu Windows
     dan sekali baca berkas share sheet Android yang tertunda. */
  useEffect(() => {
    if (!initialLoaded) return;
    let cancelled = false;
    void takeLaunchShare()
      .then((path) => {
        if (!cancelled && typeof path === "string" && path.trim() !== "") {
          ingestSharedPaths([path], true);
        }
      })
      .catch(() => {
        /* Bukan Windows / tidak ada berkas peluncuran: abaikan. */
      });
    readAndroidSharedFiles();
    return () => {
      cancelled = true;
    };
  }, [initialLoaded, ingestSharedPaths, readAndroidSharedFiles]);

  /* Event context menu Windows + sakelar "terima selalu" dari tray. */
  useEffect(() => {
    let cancelled = false;
    const unlisteners: UnlistenFn[] = [];
    const track = (promise: Promise<UnlistenFn>) => {
      promise
        .then((fn) => {
          if (cancelled) fn();
          else unlisteners.push(fn);
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            showError(
              `Gagal mendengarkan event sistem: ${errorMessage(err)}`,
            );
          }
        });
    };

    track(
      onShareRequest((path) => {
        if (typeof path === "string" && path.trim() !== "") {
          ingestSharedPaths([path], true);
        }
      }),
    );
    track(
      onAlwaysReceiveChanged((on) => {
        // Tray "Selalu Terima": backend sudah menyalakan/mematikan
        // discovery + penerima. UI hanya mencerminkan hasilnya; tanpa toast.
        setConfig((prev) => (prev ? { ...prev, receiveEnabled: on } : prev));
        configRef.current = configRef.current
          ? { ...configRef.current, receiveEnabled: on }
          : configRef.current;

        discoveringRef.current = on;
        setDiscovering(on);
        try {
          // Android: foreground service mengikuti mode pindai.
          window.ShareItAndroid?.setDiscoveryActive?.(on);
        } catch {
          /* Bridge tidak tersedia; abaikan. */
        }

        if (on) {
          // Jangan panggil startDiscovery lagi: backend tray sudah
          // memulainya dan panggilan kedua bisa balapan. Cukup segarkan
          // agar peer langsung dipancarkan.
          void refreshDiscovery().catch(() => {
            /* Discovery mungkin belum siap; state tetap aktif dari backend. */
          });
        } else {
          // Discovery dihentikan backend: radar tidak boleh tampak aktif.
          setPeers([]);
          setGroups([]);
        }
        void syncReceiverState();
      }),
    );

    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [ingestSharedPaths, showError, syncReceiverState]);

  /* Cek pembaruan otomatis setelah aplikasi siap; kegagalan jaringan diam. */
  useEffect(() => {
    if (!initialLoaded || !splashMinElapsed) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      checkForUpdate()
        .then((info) => {
          if (!cancelled && info?.available) setUpdateInfo(info);
        })
        .catch(() => {
          /* Offline / pemeriksaan tidak tersedia: abaikan diam-diam. */
        });
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [initialLoaded, splashMinElapsed]);

  const handleShareApp = useCallback(() => {
    const bridge =
      typeof window !== "undefined" ? window.ShareItAndroid : undefined;
    if (isAndroid && typeof bridge?.shareAppApk === "function") {
      try {
        const result = bridge.shareAppApk();
        if (typeof result === "string" && result.startsWith("error:")) {
          showError(
            result.slice("error:".length).trim() ||
              "Gagal membagikan aplikasi.",
          );
        }
      } catch (err) {
        showError(errorMessage(err));
      }
      return;
    }
    void openExternalUrl(RELEASE_LATEST_URL).catch((err: unknown) => {
      showError(`Gagal membuka halaman rilis: ${errorMessage(err)}`);
    });
  }, [isAndroid, showError]);

  /* Event fase pemasangan pembaruan Windows ("downloading"/"installing"). */
  useEffect(() => {
    let cancelled = false;
    let unlisten: UnlistenFn | null = null;
    onUpdateStatus((phase) => {
      if (phase === "downloading" || phase === "installing") {
        setUpdatePhase(phase);
      }
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* Bukan desktop / event tidak tersedia: abaikan. */
      });
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  /* Android: callback hasil unduh/pasang APK dari bridge Kotlin. */
  useEffect(() => {
    const handler = (event: string) => {
      if (typeof event !== "string") return;
      if (event === "ready") {
        updateBusyRef.current = false;
        setUpdatePhase("ready");
        showNotice("APK siap dipasang.");
      } else if (event === "settings") {
        updateBusyRef.current = false;
        setUpdatePhase("idle");
        showError(
          "Izinkan pemasangan aplikasi dari sumber ini di pengaturan, lalu coba lagi.",
        );
      } else if (event.startsWith("error:")) {
        updateBusyRef.current = false;
        setUpdatePhase("error");
        const detail = event.slice("error:".length).trim();
        showError(detail || "Gagal memasang pembaruan.");
      }
    };
    window.__kirimsuUpdateEvent = handler;
    return () => {
      if (window.__kirimsuUpdateEvent === handler) {
        delete window.__kirimsuUpdateEvent;
      }
    };
  }, [showError, showNotice]);

  const handleInstallUpdate = useCallback(async () => {
    const info = updateInfo;
    if (!info) return;
    if (updateBusyRef.current) return;

    if (isWindowsDesktop) {
      updateBusyRef.current = true;
      setUpdatePhase("downloading");
      try {
        await installUpdate(info.downloadUrl);
        // Biarkan status "installing": pemasang biasanya memicu keluar
        // aplikasi; jangan tutup banner atau reset fase di sini.
        setUpdatePhase("installing");
      } catch (err) {
        updateBusyRef.current = false;
        setUpdatePhase("error");
        showError(`Gagal memasang pembaruan: ${errorMessage(err)}`);
      }
      return;
    }

    if (isAndroid) {
      const bridge =
        typeof window !== "undefined" ? window.ShareItAndroid : undefined;
      if (typeof bridge?.startApkUpdate === "function") {
        updateBusyRef.current = true;
        try {
          const url = info.androidDownloadUrl || info.releaseUrl;
          const result = bridge.startApkUpdate(url);
          if (result === "started") {
            setUpdatePhase("downloading");
            return;
          }
          updateBusyRef.current = false;
          if (result === "settings") {
            setUpdatePhase("idle");
            showError(
              "Izinkan pemasangan aplikasi dari sumber ini di pengaturan, lalu coba lagi.",
            );
          } else if (
            typeof result === "string" &&
            result.startsWith("error:")
          ) {
            setUpdatePhase("error");
            showError(
              result.slice("error:".length).trim() ||
                "Gagal memasang pembaruan.",
            );
          } else {
            setUpdatePhase("error");
            showError("Gagal memulai pemasangan pembaruan.");
          }
        } catch (err) {
          updateBusyRef.current = false;
          setUpdatePhase("error");
          showError(`Gagal memasang pembaruan: ${errorMessage(err)}`);
        }
        return;
      }
    }

    const url = isAndroid
      ? info.androidDownloadUrl || info.releaseUrl
      : info.downloadUrl || info.releaseUrl;
    try {
      await openExternalUrl(url);
      setUpdatePhase("idle");
      setUpdateInfo(null);
    } catch (err) {
      setUpdatePhase("idle");
      showError(`Gagal membuka tautan pembaruan: ${errorMessage(err)}`);
    }
  }, [isAndroid, isWindowsDesktop, showError, updateInfo]);

  const handleAddFiles = useCallback((paths: string[]) => {
    setFiles((prev) => Array.from(new Set([...prev, ...paths])));
  }, []);

  const handleRemoveFile = useCallback((path: string) => {
    setFiles((prev) => prev.filter((item) => item !== path));
  }, []);

  const handleTogglePeer = useCallback(
    (peer: PeerInfo) => {
      if (
        !selectedPeerIds.includes(peer.id) &&
        selectedPeerIds.length >= 32
      ) {
        showError("Maksimum 32 perangkat dalam satu grup kirim.");
        return;
      }
      setSelectedPeerIds((prev) =>
        prev.includes(peer.id)
          ? prev.filter((id) => id !== peer.id)
          : [...prev, peer.id],
      );
    },
    [selectedPeerIds, showError],
  );

  const handleClearSelection = useCallback(() => {
    setSelectedPeerIds([]);
  }, []);

  /**
   * Masuk ke ruang kirim. Bila lebih dari 3 perangkat dipilih, backend
   * membuat grup (nama + avatar) dan mendaftarkan semua perangkat sebagai
   * anggota, lalu grup diumumkan lewat discovery agar bisa digabung.
   */
  const handleEnterWorkspace = useCallback(
    async (
      peerIds: string[],
      draft: { name: string; avatar: number } | null,
    ): Promise<boolean> => {
      if (peerIds.length > 32) {
        showError("Maksimum 32 perangkat dalam satu grup kirim.");
        return false;
      }
      setSelectedPeerIds(peerIds);
      try {
        if (peerIds.length > 3) {
          if (!draft) return false;
          let info = await createGroup(draft.name, draft.avatar);
          for (const peerId of peerIds) {
            info = await addGroupMember(peerId);
          }
          setActiveGroup(info);
          setGroupRequests(await listGroupJoinRequests());
        } else {
          // Masuk ruang 1:1 / dua perangkat: grup besar yang masih hidup
          // dari sesi sebelumnya ditutup agar tidak mengumumkan diri terus.
          if (activeGroup && activeGroup.members.length > 2) {
            void closeGroup().catch(() => {
              /* Grup mungkin sudah tidak ada; abaikan. */
            });
          }
          setActiveGroup(null);
          setGroupRequests([]);
        }

        // Penerima harus aktif agar permintaan bergabung bisa masuk.
        try {
          await ensureReceiverRunning();
          // Tidak menyimpan receiveEnabled: penerima dinyalakan implisit
          // untuk menerima permintaan bergabung, bukan untuk mengubah
          // preferensi "Selalu Terima".
        } catch {
          /* Bukan kegagalan fatal: grup tetap bisa dibuat tanpa join. */
        }

        setMessages([]);
        chatBindingsRef.current.clear();
        // Ruang kirim baru: buang bubble masuk dari peer/sesi lama agar tidak
        // ikut tampil di timeline dan binding tidak menumpuk seumur aplikasi.
        setIncomingMessages([]);
        incomingBindingsRef.current.clear();
        pendingProgressRef.current.clear();
        return true;
      } catch (err) {
        showError(errorMessage(err));
        return false;
      }
    },
    [activeGroup, ensureReceiverRunning, showError],
  );

  const handleLeaveWorkspace = useCallback(() => {
    // Keluar eksplisit: ruang kirim tersimpan tidak dipulihkan lagi.
    roomSaveSuppressedRef.current = true;
    clearSavedRoom();
    // Grup dengan lebih dari 2 perangkat tetap hidup saat satu orang
    // keluar: anggota lain melanjutkan sesi dan bisa mengundang lagi.
    // Backend baru ditutup untuk ruang 1:1 / dua perangkat.
    const groupContinues = !!activeGroup && activeGroup.members.length > 2;
    if (!groupContinues) {
      void closeGroup().catch(() => {
        /* Grup mungkin belum dibuat; abaikan. */
      });
      setActiveGroup(null);
      setGroupRequests([]);
    }
    setMessages([]);
    chatBindingsRef.current.clear();
    // Keluar ruang: bersihkan state masuk juga supaya tidak terbawa ke ruang
    // berikutnya dan event progres lama tidak lagi memperbarui bubble lama.
    setIncomingMessages([]);
    incomingBindingsRef.current.clear();
    pendingProgressRef.current.clear();
  }, [activeGroup]);

  const handleUpdateGroup = useCallback(
    async (name: string, avatar: number) => {
      try {
        const info = await updateGroup(name, avatar);
        setActiveGroup(info);
        showNotice("Grup diperbarui.");
      } catch (err) {
        showError(errorMessage(err));
      }
    },
    [showError, showNotice],
  );

  const handleRespondGroupJoin = useCallback(
    async (requestId: string, accept: boolean) => {
      try {
        const info = await respondGroupJoin(requestId, accept);
        setGroupRequests((prev) => prev.filter((item) => item.id !== requestId));
        if (info) setActiveGroup(info);
        showNotice(
          accept
            ? "Anggota baru bergabung ke grup."
            : "Permintaan bergabung ditolak.",
        );
      } catch (err) {
        showError(errorMessage(err));
      }
    },
    [showError, showNotice],
  );

  const handleJoinGroup = useCallback(
    async (group: GroupAnnounce) => {
      setJoiningGroupId(group.id);
      try {
        // Penerima harus aktif agar berkas grup bisa diterima setelah disetujui.
        try {
          await ensureReceiverRunning();
          // Tidak menyimpan receiveEnabled: penerima dinyalakan implisit
          // agar berkas grup bisa diterima, bukan untuk mengubah
          // preferensi "Selalu Terima".
        } catch {
          /* Tetap coba kirim permintaan; pengguna bisa menyalakan nanti. */
        }
        const result = await requestGroupJoin(group.id, group.ip, group.port);
        if (result.accepted) {
          setJoinedGroupIds((prev) =>
            prev.includes(group.id) ? prev : [...prev, group.id],
          );
          showNotice(`Anda bergabung ke grup "${group.name}".`);
        } else {
          showError(result.reason || "Permintaan bergabung ditolak.");
        }
      } catch (err) {
        showError(errorMessage(err));
      } finally {
        setJoiningGroupId(null);
      }
    },
    [ensureReceiverRunning, showError, showNotice],
  );

  /**
   * Kirim berkas sebagai pesan chat: satu bubble per berkas, satu target
   * per perangkat. `send_file` langsung mengembalikan id transfer sehingga
   * progress event bisa dipetakan ke target yang tepat.
   */
  const handleSend = useCallback(async () => {
    if (files.length === 0) return;

    const targets = activeGroup
      ? activeGroup.members.map((member) => ({
          peerId: member.machineId,
          name: member.name,
          avatar: member.avatar,
          ip: member.ip,
          port: member.port,
        }))
      : peers
          .filter((peer) => selectedPeerIds.includes(peer.id))
          .map((peer) => ({
            peerId: peer.id,
            name: peer.name,
            avatar: peer.avatar,
            ip: peer.ip,
            port: peer.port,
          }));

    if (targets.length === 0) {
      showError("Pilih perangkat tujuan terlebih dahulu.");
      return;
    }

    const targetFiles = [...files];
    setSending(true);
    try {
      for (const filePath of targetFiles) {
        const messageId =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const message: ChatMessage = {
          id: messageId,
          kind: "file",
          direction: "out",
          fileName: fileNameFromPath(filePath),
          createdAt: Date.now(),
          targets: targets.map((target) => ({
            ...target,
            transferId: null,
            progress: 0,
            status: "queued",
          })),
        };
        setMessages((prev) => [...prev, message]);

        await Promise.all(
          targets.map(async (target) => {
            try {
              const transferId = await sendFile(
                target.ip,
                target.port,
                filePath,
              );
              const pending = pendingProgressRef.current.get(transferId);
              if (pending) pendingProgressRef.current.delete(transferId);
              chatBindingsRef.current.set(transferId, {
                messageId,
                peerId: target.peerId,
              });
              setMessages((prev) =>
                prev.map((item) =>
                  item.id === messageId
                    ? {
                        ...item,
                        targets: item.targets.map((t) =>
                          t.peerId === target.peerId
                            ? {
                                ...t,
                                transferId,
                                progress: pending?.progress ?? t.progress,
                                status: pending?.status ?? "sending",
                              }
                            : t,
                        ),
                      }
                    : item,
                ),
              );
            } catch (err) {
              const detail = errorMessage(err);
              setMessages((prev) =>
                prev.map((item) =>
                  item.id === messageId
                    ? {
                        ...item,
                        targets: item.targets.map((t) =>
                          t.peerId === target.peerId
                            ? { ...t, status: "failed", error: detail }
                            : t,
                        ),
                      }
                    : item,
                ),
              );
            }
          }),
        );
      }

      setFiles([]);
      await refreshTransfers();
    } finally {
      setSending(false);
    }
  }, [
    activeGroup,
    files,
    peers,
    selectedPeerIds,
    refreshTransfers,
    showError,
  ]);

  const handleCancelTransfer = useCallback(
    async (id: string) => {
      try {
        await cancelTransfer(id);
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === id ? { ...item, status: "cancelled" } : item,
          ),
        );
        showNotice("Transfer dibatalkan.");
        void refreshTransfers();
      } catch (err) {
        showError(errorMessage(err));
      }
    },
    [refreshTransfers, showError, showNotice],
  );

  /**
   * Satu tombol folder penyimpanan. Desktop: dialog folder, pilihan langsung
   * disimpan sebagai savePath default lalu folder disiapkan. Android: buka
   * pengaturan izin akses semua file (izin itu memungkinkan penulisan ke
   * folder default Download/Kirimsu yang sudah menjadi savePath bawaan).
   */
  const handlePickSaveFolder = useCallback(async () => {
    if (!config) return;
    if (isAndroid) {
      const bridge =
        typeof window !== "undefined" ? window.ShareItAndroid : undefined;
      if (typeof bridge?.openManageStorageSettings === "function") {
        try {
          bridge.openManageStorageSettings();
        } catch (err) {
          showError(errorMessage(err));
        }
      } else {
        showNotice(
          "Pengaturan izin penyimpanan tidak tersedia di perangkat ini. Berkas tersimpan di: " +
            config.savePath,
        );
      }
      return;
    }
    setPickingFolder(true);
    try {
      const selected = await open({ directory: true, multiple: false });
      if (!selected) return;
      const folder = Array.isArray(selected) ? selected[0] : selected;
      if (!folder) return;

      const saved = await persistConfig({ savePath: folder });
      if (saved) {
        try {
          const ensuredPath = await ensureSaveDir();
          showNotice(`Folder penyimpanan siap: ${ensuredPath}`);
        } catch (err) {
          showError(
            `Folder dipilih, tetapi belum dapat disiapkan: ${errorMessage(err)}`,
          );
          return;
        }
      }
    } catch (err) {
      showError(errorMessage(err));
    } finally {
      setPickingFolder(false);
    }
  }, [config, isAndroid, persistConfig, showError, showNotice]);

  const handleRevealTransfer = useCallback(
    async (transfer: TransferRecord) => {
      // Catatan baru menyimpan path lengkap; catatan lama (destPath NULL)
      // memakai folder simpan saat ini seperti sebelumnya.
      const path =
        transfer.destPath ??
        (isReceiveDirection(transfer.direction) && config?.savePath
          ? joinPath(config.savePath, transfer.fileName)
          : transfer.fileName);
      if (isAndroid) {
        showNotice("Berkas tersimpan di: " + path);
        return;
      }
      try {
        await revealInExplorer(path);
      } catch (err) {
        showError(errorMessage(err));
      }
    },
    [config, showError, showNotice],
  );

  /**
   * Buka berkas yang diterima dengan aplikasi terkait. Path asal berkas kirim
   * tidak disimpan, jadi tombol ini hanya untuk transfer receive.
   */
  const handleOpenTransfer = useCallback(
    async (transfer: TransferRecord) => {
      if (!isReceiveDirection(transfer.direction)) return;
      // Path asli dari catatan baru; catatan lama memakai folder simpan kini.
      const path =
        transfer.destPath ??
        (config?.savePath
          ? joinPath(config.savePath, transfer.fileName)
          : transfer.fileName);
      try {
        await openFile(path);
      } catch (err) {
        // Tipe tak dikenal / aplikasi terkait tidak ada: tampilkan
        // foldernya agar berkas tetap bisa dibuka manual dari sana.
        if (!isAndroid) {
          try {
            await revealInExplorer(path);
          } catch {
            /* Abaikan kegagalan kedua; pesan utama tetap ditampilkan. */
          }
        }
        showError(
          `Tidak dapat membuka "${transfer.fileName}": ${errorMessage(err)} Berkas tersimpan di: ${path}`,
        );
      }
    },
    [config, isAndroid, showError],
  );

  const handleClearTransfers = useCallback(async () => {
    try {
      await clearTransfers();
      setTransfers([]);
      showNotice("Riwayat transfer berhasil dibersihkan.");
    } catch (err) {
      showError(errorMessage(err));
    }
  }, [showError, showNotice]);

  const splashVisible = !initialLoaded || !splashMinElapsed;
  if (splashVisible) {
    return <SplashScreen />;
  }

  if (config && !onboarded && isDefaultProfileName(config.userName)) {
    return (
      <OnboardingProfile
        initialName=""
        initialAvatar={config.avatar}
        onSave={handleOnboardingSave}
      />
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-cream font-sans text-ink md:flex-row">
      <div className="shrink-0 md:hidden">
        <MobileHeader
          receiverOn={receiverOn}
          activeTab={tab}
          onShare={handleShareApp}
        />
      </div>

      <Sidebar
        activeTab={tab}
        onChange={setTab}
        network={network}
        userName={config?.userName ?? ""}
        ownAvatar={config?.avatar ?? 1}
        discovering={discovering}
        receiverOn={receiverOn}
        receiverPort={receiverPort}
        onShare={handleShareApp}
      />

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6 px-4 pt-6 pb-5 sm:px-6 sm:pt-8 md:pb-6 lg:px-10">
          {/* Pesan galat & pembaruan tampil inline di atas konten,
              bukan sebagai notifikasi mengambang. */}
          {error || updateInfo ? (
            <div className="space-y-2">
              {error ? (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-2xl border border-clay-200 bg-clay-50 px-3.5 py-2.5 text-clay-800"
                >
                  <span
                    aria-hidden="true"
                    className="mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full bg-clay-100 text-[11px] leading-none font-bold text-clay-700"
                  >
                    !
                  </span>
                  <p className="min-w-0 flex-1 text-[13px] leading-snug font-medium break-words">
                    {error}
                  </p>
                  <button
                    type="button"
                    onClick={() => setError(null)}
                    aria-label="Tutup pesan kesalahan"
                    className="-mt-0.5 -mr-1 grid h-7 w-7 shrink-0 place-items-center rounded-full text-clay-700 transition hover:bg-clay-100"
                  >
                    <XIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : null}
              {updateInfo ? (
                <UpdateBanner
                  info={updateInfo}
                  phase={updatePhase}
                  onInstall={handleInstallUpdate}
                  onDismiss={() => {
                    setUpdateInfo(null);
                    setUpdatePhase("idle");
                    updateBusyRef.current = false;
                  }}
                />
              ) : null}
            </div>
          ) : null}

          {/* Selalu ter-mount agar langkah wizard tidak kembali ke awal saat
              berpindah tab; disembunyikan dengan display:none. */}
          <div className={tab === "send" ? "" : "hidden"}>
            <SendPanel
              peers={peers}
              selectedPeerIds={selectedPeerIds}
              onTogglePeer={handleTogglePeer}
              onClearSelection={handleClearSelection}
              discovering={discovering}
              discoveryBusy={discoveryBusy}
              onToggleDiscovery={() => {
                void handleToggleDiscovery();
              }}
              files={files}
              onAddFiles={handleAddFiles}
              onRemoveFile={handleRemoveFile}
              onSend={handleSend}
              sending={sending}
              messages={messages}
              incomingMessages={incomingMessages}
              step={sendStep}
              onStepChange={handleStepChange}
              activeGroup={activeGroup}
              groupRequests={groupRequests}
              groups={groups}
              joiningGroupId={joiningGroupId}
              joinedGroupIds={joinedGroupIds}
              ownAvatar={config?.avatar ?? 1}
              onlinePeers={onlinePeers}
              onEnterWorkspace={handleEnterWorkspace}
              onLeaveWorkspace={handleLeaveWorkspace}
              onUpdateGroup={handleUpdateGroup}
              onRespondGroupJoin={handleRespondGroupJoin}
              onJoinGroup={handleJoinGroup}
              onCancelTransfer={(id) => {
                void handleCancelTransfer(id);
              }}
              onError={showError}
            />
          </div>

          {tab === "history" ? (
            <HistoryPanel
              transfers={transfers}
              onRefresh={refreshTransfers}
              onClear={handleClearTransfers}
              onCancelTransfer={(id) => {
                void handleCancelTransfer(id);
              }}
              onRevealTransfer={(transfer) => {
                void handleRevealTransfer(transfer);
              }}
              onOpenTransfer={(transfer) => {
                void handleOpenTransfer(transfer);
              }}
            />
          ) : null}

          {tab === "settings" ? (
            <SettingsPanel
              config={config}
              appInfo={appInfo}
              loadError={configError}
              onRetryConfig={() => {
                void loadInitial();
              }}
              onSaveConfig={handleSaveConfig}
              onPickSaveFolder={() => {
                void handlePickSaveFolder();
              }}
              pickingFolder={pickingFolder}
              onToggleReceive={(on) => {
                void handleToggleReceiver(on);
              }}
              receiverBusy={receiverBusy}
              receiverOn={receiverOn}
              onRequestPermissions={handleRequestPermissions}
            />
          ) : null}

          {tab !== "send" ? (
            <p className="hidden pt-2 text-center text-xs text-ink/40 md:block">
              Kirim file ke semua orang — tanpa internet, tanpa kuota, tanpa
              pairing.
            </p>
          ) : null}
        </div>
      </main>

      <MobileBottomNav activeTab={tab} onChange={setTab} />
    </div>
  );
}
