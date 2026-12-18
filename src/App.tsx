import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  addGroupMember,
  cancelTransfer,
  clearTransfers,
  closeGroup,
  createGroup,
  ensureSaveDir,
  getAppInfo,
  getConfig,
  getGroup,
  getNetworkInfo,
  getReceiverPort,
  listGroupJoinRequests,
  listTransfers,
  onGroupFound,
  onGroupJoinRequest,
  onPeerFound,
  onTransferProgress,
  onTransferReceived,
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
} from "./types";
import {
  MobileBottomNav,
  MobileHeader,
  Sidebar,
} from "./components/Sidebar";
import type { TabId } from "./components/Sidebar";
import { Avatar } from "./components/Avatar";
import { SendPanel } from "./components/SendPanel";
import { HistoryPanel } from "./components/HistoryPanel";
import { SettingsPanel } from "./components/SettingsPanel";
import { CheckIcon, XIcon } from "./components/icons";
import {
  ProgressLine,
  errorMessage,
  fileNameFromPath,
  getStatusMeta,
  isReceiveDirection,
  joinPath,
  normalizeProgress,
  toDate,
} from "./components/ui";

/** Status transfer backend → status target chat. */
function toChatStatus(status: string): ChatTargetStatus {
  const s = status.toLowerCase();
  if (s.includes("fail") || s.includes("cancel")) return "failed";
  if (s.includes("complet") || s.includes("done") || s.includes("success")) {
    return "done";
  }
  return "sending";
}

/* ---------- Ruang kirim tersimpan ----------
   Bertahan saat activity/WebView dibuat ulang dan saat proses dibunuh
   sistem; berakhir hanya bila pengguna keluar eksplisit atau menutup
   aplikasi (task dihapus dari Recents). */

const ROOM_STORAGE_KEY = "kirimsu.room.v1";

interface SavedRoom {
  step: 1 | 2;
  selectedPeerIds: string[];
  activeGroupId: string | null;
  savedAt: number;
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
    };
  } catch {
    // JSON rusak / penyimpanan diblokir: anggap tidak ada ruang tersimpan.
    return null;
  }
}

function writeSavedRoom(room: SavedRoom) {
  try {
    window.localStorage.setItem(ROOM_STORAGE_KEY, JSON.stringify(room));
  } catch {
    /* Penyimpanan penuh/diblokir: ruang kirim tetap berjalan tanpa restore. */
  }
}

function clearSavedRoom() {
  try {
    window.localStorage.removeItem(ROOM_STORAGE_KEY);
  } catch {
    /* Abaikan. */
  }
}

/**
 * Strip progress transfer berjalan: nama berkas + garis progress tipis +
 * persen + batal. Tanpa kotak besar, terlihat di semua menu.
 */
function ActiveTransferStrip({
  transfers,
  peers,
  onCancel,
}: {
  transfers: TransferRecord[];
  peers: PeerInfo[];
  onCancel: (id: string) => void;
}) {
  if (transfers.length === 0) return null;
  return (
    <section aria-label="Transfer berlangsung" className="space-y-2">
      {transfers.map((transfer) => {
        const incoming = isReceiveDirection(transfer.direction);
        const avatar =
          peers.find((peer) => peer.ip === transfer.peerIp)?.avatar ?? 1;
        return (
          <div
            key={transfer.id}
            className={`flex ${incoming ? "justify-start" : "justify-end"}`}
          >
            <div
              className={`w-full max-w-[92%] rounded-2xl px-3 py-2 shadow-soft sm:max-w-[70%] ${
                incoming
                  ? "rounded-bl-md border border-sage-100 bg-white text-ink"
                  : "rounded-br-md bg-sage-600 text-white"
              }`}
            >
              <div className="flex items-center gap-2">
                {incoming ? (
                  <Avatar variant={avatar} className="h-6 w-6 shrink-0" />
                ) : null}
                <p
                  className="min-w-0 flex-1 truncate text-xs font-semibold"
                  title={transfer.fileName}
                >
                  {transfer.fileName}
                </p>
                <button
                  type="button"
                  onClick={() => onCancel(transfer.id)}
                  aria-label={`Batalkan ${transfer.fileName}`}
                  className={`grid h-8 w-8 shrink-0 place-items-center rounded-full transition ${
                    incoming
                      ? "text-ink/45 hover:bg-clay-50 hover:text-clay-700"
                      : "text-white/70 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <XIcon className="h-3.5 w-3.5" />
                </button>
              </div>
              <p
                className={`mt-0.5 text-[10px] ${
                  incoming ? "text-ink/50" : "text-white/65"
                }`}
              >
                {incoming ? "Masuk dari " : "Keluar ke "}
                {transfer.peerName || "Perangkat lain"}
              </p>
              <div className="mt-1.5 flex items-center gap-2">
                <ProgressLine value={transfer.progress} className="flex-1" />
                <span
                  className={`w-9 shrink-0 text-right text-[11px] font-semibold tabular-nums ${
                    incoming ? "text-sage-700" : "text-white/85"
                  }`}
                >
                  {normalizeProgress(transfer.progress)}%
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </section>
  );
}

export default function App() {
  const [tab, setTab] = useState<TabId>("send");
  const [config, setConfig] = useState<Config | null>(null);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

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

  /* Pulihkan ruang kirim saat aplikasi/WebView dibuat ulang. Task yang
     dihapus dari Recents berarti pengguna menutup aplikasi: ruang berakhir. */
  useEffect(() => {
    let cancelled = false;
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

    void (async () => {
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
    })();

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
    setNotice(null);
  }, []);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    setError(null);
  }, []);

  /* Toast kecil overlay: kemunculan dianimasikan, layout halaman tidak
     bergeser. shownToast menyimpan snapshot terakhir agar animasi
     keluar bisa selesai sebelum elemen benar-benar dihapus. */
  const [shownToast, setShownToast] = useState<{
    kind: "error" | "notice";
    text: string;
    key: number;
  } | null>(null);
  const [toastLeaving, setToastLeaving] = useState(false);
  const dismissTimerRef = useRef<number | null>(null);

  const dismissToast = useCallback(() => {
    if (dismissTimerRef.current !== null) return;
    setToastLeaving(true);
    dismissTimerRef.current = window.setTimeout(() => {
      dismissTimerRef.current = null;
      setError(null);
      setNotice(null);
      setShownToast(null);
      setToastLeaving(false);
    }, 200);
  }, []);

  /* Notifikasi sukses hilang sendiri; pesan galat butuh perhatian lebih lama. */
  useEffect(() => {
    const current = error
      ? { kind: "error" as const, text: error }
      : notice
        ? { kind: "notice" as const, text: notice }
        : null;
    if (!current) {
      setShownToast(null);
      setToastLeaving(false);
      return;
    }
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    setShownToast((prev) =>
      prev && prev.kind === current.kind && prev.text === current.text
        ? prev
        : { ...current, key: Date.now() },
    );
    setToastLeaving(false);
    const timer = window.setTimeout(
      dismissToast,
      current.kind === "error" ? 10000 : 4500,
    );
    return () => window.clearTimeout(timer);
  }, [error, notice, dismissToast]);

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
        setReceiverOn(true);
        setReceiverPort(port);
      } else {
        setReceiverOn(false);
        setReceiverPort(null);
      }
    } catch {
      /* Abaikan: sinkronisasi tidak boleh membatalkan operasi yang berhasil. */
    }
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
            const status = toChatStatus(record.status);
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
              status: toChatStatus(record.status),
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
      const status: ChatTargetStatus =
        backendStatus === "completed" || backendStatus === "done"
          ? "done"
          : backendStatus === "failed" || backendStatus === "cancelled"
            ? "failed"
            : "sending";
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
     getConfig diberi timeout agar kegagalan/gantungan termuat sebagai
     error yang bisa dicoba lagi — bukan halaman Pengaturan yang
     memuat selamanya tanpa penjelasan. */
  const loadInitial = useCallback(async () => {
    const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
      Promise.race([
        p,
        new Promise<never>((_, reject) =>
          window.setTimeout(
            () => reject(new Error("Memuat terlalu lama. Coba lagi.")),
            ms,
          ),
        ),
      ]);
    const [cfgResult, netResult, appResult, transfersResult] =
      await Promise.allSettled([
        withTimeout(getConfig(), 8000),
        getNetworkInfo(),
        getAppInfo(),
        listTransfers(200),
      ]);

    if (cfgResult.status === "fulfilled") {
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
      try {
        await ensureSaveDir();
      } catch (err) {
        showError(
          `Folder penyimpanan belum siap: ${errorMessage(err)}`,
        );
      }

      if (cfgResult.value.receiveEnabled) {
        try {
          const port = await startReceiver();
          setReceiverOn(true);
          setReceiverPort(port);
        } catch (err) {
          showError(
            `Server penerima gagal dimulai: ${errorMessage(err)}`,
          );
        }
      }
    }

    /* Sinkronkan status penerima sekali (best effort, tidak memblokir). */
    await syncReceiverState();

    /* Penemuan perangkat TIDAK dinyalakan otomatis: radar hanya
       mulai memindai saat pengguna menekan "Pindai perangkat". */
  }, [showError, syncReceiverState]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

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
          const nextStatus = toChatStatus(event.status);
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
                            status: toChatStatus(event.status),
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
            status: toChatStatus(event.status),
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
          showNotice(`Berkas "${record.fileName}" telah diterima.`);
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
    showNotice,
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
        showNotice("Pengaturan berhasil disimpan.");
      }
    },
    [persistConfig, showNotice],
  );

  const handleToggleReceiver = useCallback(
    async (on: boolean) => {
      if (!config) return;
      setReceiverBusy(true);
      try {
        if (on) {
          const port = await startReceiver();
          setReceiverOn(true);
          setReceiverPort(port);
          const saved = await persistConfig({ receiveEnabled: true });
          if (saved) {
            showNotice(`Server penerima aktif di port ${port}.`);
          }
        } else {
          await stopReceiver();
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
    [config, persistConfig, showError, showNotice],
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

  const handleToggleDiscovery = useCallback(async () => {
    setDiscoveryBusy(true);
    try {
      if (discovering) {
        await stopDiscovery();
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
      } else {
        await startDiscovery();
        setDiscovering(true);
        try {
          // Jaga proses tetap hidup di background selama memindai.
          window.ShareItAndroid?.setDiscoveryActive?.(true);
        } catch {
          /* Bridge tidak tersedia; abaikan. */
        }
        await syncReceiverState();
        // start_discovery juga menyalakan penerima (idempoten): simpan status
        // agar konfigurasi mencerminkan kondisi sebenarnya.
        if (!configRef.current?.receiveEnabled) {
          void persistConfig({ receiveEnabled: true });
        }
      }
    } catch (err) {
      showError(errorMessage(err));
    } finally {
      setDiscoveryBusy(false);
    }
  }, [discovering, persistConfig, showError, showNotice, syncReceiverState]);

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
        if (!receiverOn) {
          try {
            const port = await startReceiver();
            setReceiverOn(true);
            setReceiverPort(port);
            // Mulai implisit: simpan status agar konfigurasi tidak basi.
            if (!configRef.current?.receiveEnabled) {
              void persistConfig({ receiveEnabled: true });
            }
          } catch {
            /* Bukan kegagalan fatal: grup tetap bisa dibuat tanpa join. */
          }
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
    [activeGroup, persistConfig, receiverOn, showError],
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
        if (!receiverOn) {
          try {
            const port = await startReceiver();
            setReceiverOn(true);
            setReceiverPort(port);
            // Mulai implisit: simpan status agar konfigurasi tidak basi.
            if (!configRef.current?.receiveEnabled) {
              void persistConfig({ receiveEnabled: true });
            }
          } catch {
            /* Tetap coba kirim permintaan; pengguna bisa menyalakan nanti. */
          }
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
    [persistConfig, receiverOn, showError, showNotice],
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

  const chatTransferIds = new Set<string>();
  for (const message of messages) {
    for (const target of message.targets) {
      if (target.transferId) chatTransferIds.add(target.transferId);
    }
  }
  const activeTransfers = transfers.filter(
    (transfer) =>
      getStatusMeta(transfer.status).key === "ongoing" &&
      !chatTransferIds.has(transfer.id),
  );

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-cream font-sans text-ink md:flex-row">
      <div className="shrink-0 md:hidden">
        <MobileHeader receiverOn={receiverOn} activeTab={tab} />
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
      />

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6 px-4 pt-6 pb-5 sm:px-6 sm:pt-8 md:pb-6 lg:px-10">
          {/* Notifikasi kini tampil sebagai toast overlay kecil (fixed)
              di akhir root agar layout halaman tidak bergeser. */}

          {/* Di Riwayat, progress sudah tampil di baris transfer. Saat ruang
              chat terbuka, semua progress tampil sebagai bubble di sana. */}
          {tab !== "history" && !(tab === "send" && sendStep === 2) ? (
            <ActiveTransferStrip
              transfers={activeTransfers}
              peers={peers}
              onCancel={(id) => {
                void handleCancelTransfer(id);
              }}
            />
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

      {/* Toast overlay kecil: muncul halus di kanan bawah, tidak
          menggeser layout halaman di belakangnya. */}
      {shownToast ? (
        <div className="pointer-events-none fixed right-4 bottom-20 z-50 sm:right-5 md:bottom-5">
          <div
            key={shownToast.key}
            role={shownToast.kind === "error" ? "alert" : "status"}
            className={`toast-in pointer-events-auto flex max-w-[min(92vw,340px)] items-start gap-2 rounded-2xl border px-3.5 py-2.5 shadow-lift ${
              shownToast.kind === "error"
                ? "border-clay-200 bg-clay-50 text-clay-800"
                : "border-sage-200 bg-white text-sage-800"
            } ${toastLeaving ? "toast-out" : ""}`}
          >
            {shownToast.kind === "error" ? (
              <span className="mt-px shrink-0 text-[13px] leading-none font-bold text-clay-700">
                !
              </span>
            ) : (
              <span className="mt-px shrink-0 text-sage-700">
                <CheckIcon className="h-3.5 w-3.5" />
              </span>
            )}
            <p className="min-w-0 flex-1 text-[13px] leading-snug font-medium break-words">
              {shownToast.text}
            </p>
            <button
              type="button"
              aria-label={
                shownToast.kind === "error"
                  ? "Tutup pesan kesalahan"
                  : "Tutup pemberitahuan"
              }
              onClick={dismissToast}
              className={`-mt-0.5 -mr-1 grid h-6 w-6 shrink-0 place-items-center rounded-full transition ${
                shownToast.kind === "error"
                  ? "text-clay-700 hover:bg-clay-100"
                  : "text-sage-700 hover:bg-sage-50"
              }`}
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
