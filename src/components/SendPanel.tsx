import { useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  ChatMessage,
  GroupAnnounce,
  GroupInfo,
  GroupJoinRequest,
  PeerInfo,
} from "../types";
import { AVATAR_OPTIONS, Avatar } from "./Avatar";
import {
  FileTypeIcon,
  FolderIcon,
  SearchIcon,
  SendIcon,
  XIcon,
} from "./icons";
import { Button } from "./ui";
import {
  errorMessage,
  fileNameFromPath,
  formatBytes,
  normalizeProgress,
} from "./ui";
import { Radar } from "./send/Radar";

/**
 * Ubah satu content URI Android menjadi path filesystem TANPA memuat berkas
 * ke memori JavaScript:
 * 1) resolvePath — path asli bila tersedia (streaming langsung dari lokasi asal);
 * 2) copyToCacheAsync / copyToCache — salinan streaming chunked di sisi Kotlin.
 * Mengembalikan null bila bridge tidak ada atau kedua langkah gagal.
 */
async function resolveAndroidContentUri(uri: string): Promise<string | null> {
  const bridge =
    typeof window !== "undefined" ? window.ShareItAndroid : undefined;
  if (!bridge) return null;

  try {
    const resolved = bridge.resolvePath?.(uri);
    if (typeof resolved === "string" && resolved.trim() !== "") {
      return resolved;
    }
  } catch {
    /* Jatuh ke salinan cache. */
  }

  return copyToCacheAsync(uri);
}

/** Resolver yang menunggu hasil copyToCacheAsync dari bridge Kotlin. */
const pendingCopyResolvers = new Map<string, (path: string | null) => void>();

/* Handler global dipasang sekali di module scope; Kotlin memanggilnya
   dengan callbackId yang sama seperti saat salinan dimulai. */
if (typeof window !== "undefined") {
  window.__kirimsuCopyResult = (callbackId, path) => {
    const resolve = pendingCopyResolvers.get(callbackId);
    if (!resolve) return;
    pendingCopyResolvers.delete(callbackId);
    resolve(path);
  };
}

let copyCallbackSeq = 0;

/**
 * Salin content URI ke cache. Utamakan bridge async (Kotlin menyalin di
 * thread latar sehingga UI tidak membeku); bridge sync lama hanya dipakai
 * bila versi async tidak tersedia atau gagal dimulai.
 */
function copyToCacheAsync(uri: string): Promise<string | null> {
  const bridge =
    typeof window !== "undefined" ? window.ShareItAndroid : undefined;
  const fallbackSync = (): string | null => {
    try {
      const cached = bridge?.copyToCache?.(uri);
      return typeof cached === "string" && cached.trim() !== ""
        ? cached
        : null;
    } catch {
      return null;
    }
  };
  if (!bridge?.copyToCacheAsync) return Promise.resolve(fallbackSync());

  return new Promise<string | null>((resolve) => {
    const callbackId = `copy-${Date.now()}-${++copyCallbackSeq}`;
    pendingCopyResolvers.set(callbackId, resolve);
    try {
      const started = bridge.copyToCacheAsync?.(uri, callbackId);
      if (!started) {
        pendingCopyResolvers.delete(callbackId);
        resolve(fallbackSync());
      }
    } catch {
      pendingCopyResolvers.delete(callbackId);
      resolve(fallbackSync());
    }
  });
}

/** Nama berkas yang bisa ditampilkan dari content URI (segmen terakhir, didekode). */
function contentUriDisplayName(uri: string): string {
  const segment = uri.split("/").pop() ?? "";
  if (!segment) return fileNameFromPath(uri);
  try {
    const decoded = decodeURIComponent(segment);
    return decoded.trim() !== "" ? decoded : fileNameFromPath(uri);
  } catch {
    return segment;
  }
}

/**
 * Konversi daftar path terpilih: path biasa diteruskan apa adanya; content://
 * dirantai resolvePath → salinan cache (async bila tersedia). Kegagalan satu
 * berkas dilaporkan lewat onError (menyebut namanya) tanpa membatalkan
 * berkas lain; urutan hasil dipertahankan.
 */
async function convertPickedPaths(
  paths: string[],
  onError: (message: string) => void,
): Promise<string[]> {
  const converted = await Promise.all(
    paths.map(async (path) => {
      if (!path.startsWith("content://")) return path;
      const convertedPath = await resolveAndroidContentUri(path);
      if (convertedPath) return convertedPath;
      onError(
        `Berkas "${contentUriDisplayName(path)}" tidak dapat dibaca dari ponsel dan tidak dapat dikirim.`,
      );
      return null;
    }),
  );
  return converted.filter((path): path is string => path !== null);
}

const SCIENTIFIC_NAMES = [
  "Nebula Sage",
  "Quasar Terracotta",
  "Aurora Kirana",
  "Orion Moss",
  "Lumen Cobalt",
  "Vega Saffron",
  "Pulsar Hijau",
  "Nova Serambi",
];

function BackChevron() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

function timeLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function messageSummary(message: ChatMessage) {
  const total = message.targets.length;
  const done = message.targets.filter((t) => t.status === "done").length;
  const failed = message.targets.filter((t) => t.status === "failed").length;
  const sum = message.targets.reduce(
    (acc, t) => acc + (t.status === "done" ? 100 : normalizeProgress(t.progress)),
    0,
  );
  const percent = total > 0 ? Math.round(sum / total) : 0;
  const state =
    total > 0 && done === total
      ? "done"
      : total > 0 && failed + done === total
        ? failed > 0
          ? "partial"
          : "done"
        : "sending";
  return { total, done, failed, percent, state };
}

const TARGET_LABEL: Record<string, string> = {
  queued: "Menunggu",
  sending: "Mengirim",
  done: "Terkirim",
  failed: "Gagal",
};

function FileMessage({
  message,
  onCancelTransfer,
}: {
  message: ChatMessage;
  onCancelTransfer?: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const summary = messageSummary(message);
  const finished = summary.state !== "sending";
  const incoming = message.direction === "in";
  const activeTransferIds = message.targets
    .filter(
      (target) =>
        !!target.transferId &&
        target.status !== "done" &&
        target.status !== "failed",
    )
    .map((target) => target.transferId as string);
  const cancelKey = activeTransferIds.join("|");
  const canCancel = !finished && activeTransferIds.length > 0 && !!onCancelTransfer;

  useEffect(() => {
    setCancelling(false);
  }, [cancelKey]);

  return (
    <div
      className={`flex w-full flex-col ${incoming ? "items-start" : "items-end"}`}
    >
      {incoming ? (
        <span className="mb-0.5 flex items-center gap-1.5 pl-1 text-[10px] font-semibold text-ink/50">
          <Avatar variant={message.peerAvatar ?? 1} className="h-4 w-4" />
          {message.peerName || "Perangkat lain"}
        </span>
      ) : null}

      <div
        className={`w-full max-w-[88%] rounded-2xl px-3.5 py-2.5 shadow-soft sm:max-w-[75%] ${
          incoming
            ? "rounded-bl-md border border-sage-100 bg-white text-ink"
            : "rounded-br-md bg-sage-600 text-white"
        }`}
      >
        <div className="flex items-center gap-2">
          <span
            className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${
              incoming ? "bg-sage-50 text-sage-700" : "bg-white/15"
            }`}
          >
            <FileTypeIcon
              fileName={message.fileName ?? ""}
              className="h-4 w-4"
            />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold" title={message.fileName}>
              {message.fileName}
            </p>
            <p
              className={`text-[11px] ${
                incoming ? "text-ink/50" : "text-white/65"
              }`}
            >
              {message.fileSize ? `${formatBytes(message.fileSize)} · ` : ""}
              {timeLabel(message.createdAt)}
            </p>
          </div>
          {canCancel ? (
            <button
              type="button"
              onClick={() => {
                if (cancelling) return;
                setCancelling(true);
                activeTransferIds.forEach((id) => onCancelTransfer?.(id));
              }}
              disabled={cancelling}
              aria-label={`Batalkan ${incoming ? "penerimaan" : "pengiriman"} ${message.fileName ?? "berkas"}`}
              title="Batalkan"
              className={`grid h-9 w-9 shrink-0 place-items-center rounded-full transition disabled:opacity-50 ${
                incoming
                  ? "text-ink/45 hover:bg-clay-50 hover:text-clay-700"
                  : "text-white/75 hover:bg-white/15 hover:text-white"
              }`}
            >
              <XIcon className="h-4 w-4" />
            </button>
          ) : null}
        </div>

        <div
          className={`mt-2.5 h-[3px] overflow-hidden rounded-full ${
            incoming ? "bg-sage-100" : "bg-white/25"
          }`}
        >
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              incoming ? "bg-sage-500" : "bg-white"
            }`}
            style={{ width: `${summary.percent}%` }}
          />
        </div>

        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
          <span className={incoming ? "text-ink/60" : "text-white/80"}>
            {summary.state === "done"
              ? incoming
                ? "✓ Diterima"
                : summary.total === 1
                  ? "✓ Terkirim"
                  : `✓ Terkirim ${summary.done}/${summary.total}`
              : summary.state === "partial"
                ? `${summary.done}/${summary.total} selesai · ${summary.failed} gagal`
                : summary.total === 1
                  ? `${summary.percent}%`
                  : `${summary.percent}% · ${summary.done}/${summary.total} selesai`}
          </span>
          {summary.total > 1 ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className={`rounded-full px-1.5 py-0.5 font-semibold transition ${
                incoming
                  ? "text-ink/55 hover:bg-sage-50"
                  : "text-white/85 hover:bg-white/10"
              }`}
            >
              {summary.total} penerima {expanded ? "▴" : "▾"}
            </button>
          ) : null}
        </div>

        {expanded ? (
          <div
            className={`mt-2 space-y-1.5 border-t pt-2 ${
              incoming ? "border-sage-100" : "border-white/15"
            }`}
          >
            {message.targets.map((target) => (
              <div
                key={`${message.id}-${target.peerId}`}
                className="flex items-center gap-2 text-[11px]"
              >
                <Avatar variant={target.avatar} className="h-5 w-5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{target.name}</span>
                <span
                  className={`shrink-0 ${incoming ? "text-ink/55" : "text-white/75"}`}
                >
                  {target.status === "done"
                    ? "✓"
                    : target.status === "failed"
                      ? "gagal"
                      : target.status === "sending"
                        ? `${normalizeProgress(target.progress)}%`
                        : TARGET_LABEL[target.status]}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        {finished && summary.failed > 0 ? (
          <p
            className={`mt-1.5 text-[11px] leading-snug ${
              incoming ? "text-clay-700" : "text-white/75"
            }`}
          >
            {incoming
              ? "Penerimaan berkas ini terputus."
              : "Sebagian perangkat gagal menerima. Periksa jaringannya lalu coba kirim lagi."}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function SystemMessage({ message }: { message: ChatMessage }) {
  return (
    <p className="mx-auto max-w-[85%] rounded-full bg-sage-50 px-3 py-1 text-center text-[11px] leading-relaxed font-medium text-sage-800">
      {message.text}
    </p>
  );
}

export interface SendPanelProps {
  peers: PeerInfo[];
  selectedPeerIds: string[];
  onTogglePeer: (peer: PeerInfo) => void;
  onClearSelection: () => void;
  discovering: boolean;
  discoveryBusy: boolean;
  onToggleDiscovery: () => void;
  files: string[];
  onAddFiles: (paths: string[]) => void;
  onRemoveFile: (path: string) => void;
  onSend: () => Promise<void>;
  sending: boolean;
  messages: ChatMessage[];
  /** Berkas yang diterima dari perangkat lain (bubble kiri). */
  incomingMessages: ChatMessage[];
  /** Langkah halaman kirim: 1 = radar/pilih, 2 = ruang chat. */
  step: 1 | 2;
  onStepChange: (step: 1 | 2) => void;
  activeGroup: GroupInfo | null;
  groupRequests: GroupJoinRequest[];
  groups: GroupAnnounce[];
  joiningGroupId: string | null;
  joinedGroupIds: string[];
  ownAvatar: number;
  /** Status online per id perangkat (hasil ping berkala dari App). */
  onlinePeers: Record<string, boolean>;
  onEnterWorkspace: (
    peerIds: string[],
    draft: { name: string; avatar: number } | null,
  ) => Promise<boolean>;
  onLeaveWorkspace: () => void;
  onUpdateGroup: (name: string, avatar: number) => Promise<void>;
  onRespondGroupJoin: (requestId: string, accept: boolean) => Promise<void>;
  onJoinGroup: (group: GroupAnnounce) => Promise<void>;
  /** Batalkan transfer aktif per berkas (ikon X di bubble ruang kirim). */
  onCancelTransfer?: (id: string) => void;
  onError: (message: string) => void;
}

export function SendPanel({
  peers,
  selectedPeerIds,
  onTogglePeer,
  onClearSelection,
  discovering,
  discoveryBusy,
  onToggleDiscovery,
  files,
  onAddFiles,
  onRemoveFile,
  onSend,
  sending,
  messages,
  incomingMessages,
  step,
  onStepChange,
  activeGroup,
  groupRequests,
  groups,
  joiningGroupId,
  joinedGroupIds,
  ownAvatar,
  onlinePeers,
  onEnterWorkspace,
  onLeaveWorkspace,
  onUpdateGroup,
  onRespondGroupJoin,
  onJoinGroup,
  onCancelTransfer,
  onError,
}: SendPanelProps) {
  const [dragging, setDragging] = useState(false);
  const [picking, setPicking] = useState(false);
  const [selecting, setSelecting] = useState(false);
  /* Draf grup baru (langkah radar) dan isian editor grup aktif dipisah:
     draf lama tidak bocor ke grup berikutnya, dan editor tidak menimpa
     nama/avatar dengan sisa isian sebelumnya. */
  const [draftGroupName, setDraftGroupName] = useState("");
  const [draftGroupAvatar, setDraftGroupAvatar] = useState(1);
  const [editGroupName, setEditGroupName] = useState("");
  const [editGroupAvatar, setEditGroupAvatar] = useState(1);
  const [editingGroup, setEditingGroup] = useState(false);
  const [entering, setEntering] = useState(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const isAndroid =
    typeof navigator !== "undefined" && navigator.userAgent.includes("Android");

  const selectedPeers = useMemo(
    () => peers.filter((peer) => selectedPeerIds.includes(peer.id)),
    [peers, selectedPeerIds],
  );

  const isGroup = selectedPeers.length > 3;
  const autoNameRef = useRef<string | null>(null);
  if (isGroup && autoNameRef.current === null) {
    autoNameRef.current =
      SCIENTIFIC_NAMES[Math.floor(Math.random() * SCIENTIFIC_NAMES.length)] ??
      "Nebula Sage";
  }
  if (!isGroup) autoNameRef.current = null;
  const effectiveGroupName =
    draftGroupName.trim() || autoNameRef.current || "Grup";
  const targetCount = activeGroup
    ? activeGroup.members.length
    : selectedPeers.length;

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, files.length]);

  /* Mode pilih banyak berakhir otomatis saat pilihan terakhir dilepas.
     Masuk mode lewat tombol "Pilih banyak" (tanpa pilihan) tidak boleh
     langsung menutupnya, jadi hanya bereaksi saat jumlah menurun ke nol. */
  const prevSelectedCountRef = useRef(0);
  useEffect(() => {
    if (
      selecting &&
      selectedPeerIds.length === 0 &&
      prevSelectedCountRef.current > 0
    ) {
      setSelecting(false);
    }
    prevSelectedCountRef.current = selectedPeerIds.length;
  }, [selecting, selectedPeerIds.length]);

  /* Editor grup dibuka: isi dari grup aktif, bukan sisa isian lama.
     Hanya saat transisi tertutup → terbuka agar mengetik tidak ter-reset
     ketika data grup aktif diperbarui dari event lain. */
  const editingGroupRef = useRef(false);
  useEffect(() => {
    if (editingGroup && !editingGroupRef.current && activeGroup) {
      setEditGroupName(activeGroup.name);
      setEditGroupAvatar(activeGroup.avatar);
    }
    editingGroupRef.current = editingGroup;
  }, [editingGroup, activeGroup]);

  /* Kembali ke langkah radar (tombol kembali UI maupun back Android):
     tutup editor dan buang draf grup agar tidak terbawa sesi berikutnya. */
  useEffect(() => {
    if (step !== 1) return;
    setEditingGroup(false);
    setDraftGroupName("");
    setDraftGroupAvatar(1);
    autoNameRef.current = null;
  }, [step]);

  /* Drag & drop berkas dari Explorer melalui Webview Tauri. */
  useEffect(() => {
    if (
      typeof window === "undefined" ||
      !("__TAURI_INTERNALS__" in window)
    ) {
      return;
    }
    let cancelled = false;
    let unlisten: UnlistenFn | undefined;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "drop") {
          setDragging(false);
          if (payload.paths.length > 0) {
            /* content:// diproses rantai resolve→salin cache yang sama (tanpa fetch). */
            void convertPickedPaths(payload.paths, onError).then((converted) => {
              if (!cancelled && converted.length > 0) {
                onAddFiles(converted);
              }
            });
          }
        } else if (payload.type === "leave") {
          setDragging(false);
        } else {
          setDragging(true);
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        /* Drag & drop hanya tersedia di dalam aplikasi Tauri. */
      });

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [onAddFiles, onError]);

  /**
   * Dialog Tauri yang sama di desktop dan Android. Di Android dialog ini
   * mengembalikan content URI; tiap URI dirantai resolvePath → salinan cache
   * (streaming di Kotlin, tanpa memuat berkas ke memori JavaScript).
   */
  async function handlePickFiles() {
    setPicking(true);
    try {
      const selected = await open({ multiple: true, directory: false });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length === 0) return;
      const converted = await convertPickedPaths(paths, onError);
      if (converted.length > 0) {
        onAddFiles(converted);
      }
    } catch (err) {
      onError(errorMessage(err));
    } finally {
      setPicking(false);
    }
  }

  async function openWorkspace(
    peerIds: string[],
    draft: { name: string; avatar: number } | null,
  ) {
    if (peerIds.length === 0) return;
    setEntering(true);
    try {
      const ok = await onEnterWorkspace(peerIds, draft);
      if (ok) {
        setSelecting(false);
        // Grup sudah dibuat: kosongkan draf agar grup berikutnya mulai bersih.
        setDraftGroupName("");
        setDraftGroupAvatar(1);
        autoNameRef.current = null;
        onStepChange(2);
      }
    } finally {
      setEntering(false);
    }
  }

  function handleTapPeer(peer: PeerInfo) {
    if (selecting) {
      onTogglePeer(peer);
      return;
    }
    void openWorkspace([peer.id], null);
  }

  function handleLongPressPeer(peer: PeerInfo) {
    setSelecting(true);
    if (!selectedPeerIds.includes(peer.id)) onTogglePeer(peer);
  }

  function handleLeaveWorkspace() {
    if (sending) return;
    onLeaveWorkspace();
    onStepChange(1);
  }

  /* ---------- Langkah 1: radar, pilih perangkat, grup di sekitar ---------- */
  if (step === 1) {
    const fillIdle =
      !discovering && !activeGroup && groups.length === 0 && !selecting;
    return (
      <div
        className={`flex flex-col gap-4 ${
          fillIdle
            ? "min-h-[calc(100dvh-11rem)] md:min-h-[calc(100dvh-3.5rem)]"
            : ""
        }`}
      >
        <header className="mx-auto w-full max-w-md text-center sm:text-left">
          <h1 className="text-xl font-bold tracking-tight text-ink">
            Kirim berkas
          </h1>
          <p className="mt-0.5 text-xs leading-relaxed text-ink/55">
            {discovering
              ? "Ketuk perangkat untuk langsung mengirim, tahan untuk memilih beberapa perangkat sekaligus."
              : "Tekan Pindai perangkat untuk mencari perangkat di sekitar Anda."}
          </p>
        </header>

        <div
          className={`flex w-full flex-col items-center ${
            discovering ? "gap-4" : ""
          } ${fillIdle ? "flex-1 justify-center" : ""}`}
        >
          <button
            type="button"
            onClick={onToggleDiscovery}
            disabled={discoveryBusy}
            className={`inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold transition disabled:opacity-60 ${
              discovering
                ? "border border-sage-200 bg-white text-ink/70"
                : "bg-sage-600 text-white shadow-lift"
            }`}
          >
            <SearchIcon className="h-4 w-4" />
            {discoveryBusy
              ? "Memproses…"
              : discovering
                ? "Berhenti pindai"
                : "Pindai perangkat"}
          </button>

          {discovering ? (
            <div className="radar-in w-full max-w-md">
              <Radar
                peers={peers}
                selectedIds={selectedPeerIds}
                onTap={handleTapPeer}
                onLongPress={handleLongPressPeer}
                selecting={selecting}
                ownAvatar={ownAvatar}
                scanning={discovering}
              />
              {!selecting ? (
                <div className="mt-2 flex justify-center">
                  <button
                    type="button"
                    onClick={() => setSelecting(true)}
                    className="inline-flex min-h-9 items-center rounded-full border border-sage-200 bg-white px-3.5 py-1.5 text-[11px] font-semibold text-sage-700 shadow-soft transition hover:border-sage-300 hover:bg-sage-50"
                  >
                    Pilih banyak
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {activeGroup ? (
          <section className="mx-auto w-full max-w-md">
            <div className="flex items-center gap-2.5 rounded-2xl border border-sage-200 bg-sage-50 px-2.5 py-2">
              <Avatar variant={activeGroup.avatar} className="h-9 w-9 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink">
                  Grup {activeGroup.name} aktif
                </span>
                <span className="block truncate text-[10px] text-ink/50">
                  {activeGroup.members.length} anggota · sesi berlanjut
                </span>
              </span>
              <button
                type="button"
                onClick={() => onStepChange(2)}
                className="shrink-0 rounded-full bg-sage-600 px-3 py-1.5 text-[11px] font-bold text-white"
              >
                Lanjutkan
              </button>
            </div>
          </section>
        ) : null}

        {!selecting && groups.length > 0 ? (
          <section className="mx-auto w-full max-w-md space-y-1.5">
            <h2 className="text-[11px] font-bold tracking-wide text-sage-700 uppercase">
              Grup di sekitar
            </h2>
            {groups.map((group) => {              const joined = joinedGroupIds.includes(group.id);
              const joining = joiningGroupId === group.id;
              const full = group.memberCount >= group.maxMembers;
              return (
                <button
                  key={group.id}
                  type="button"
                  onClick={() => {
                    void onJoinGroup(group);
                  }}
                  disabled={
                    joined ||
                    joining ||
                    full ||
                    !group.joinOpen ||
                    group.port === 0
                  }
                  className="flex w-full items-center gap-2.5 rounded-2xl border border-sage-100 bg-white px-2.5 py-2 text-left transition enabled:hover:border-sage-300 disabled:opacity-70"
                >
                  <Avatar variant={group.avatar} className="h-9 w-9 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">
                      Grup {group.name}
                    </span>
                    <span className="block truncate text-[10px] text-ink/50">
                      {group.memberCount}/{group.maxMembers} anggota · oleh{" "}
                      {group.ownerName}
                    </span>
                  </span>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold ${
                      joined
                        ? "bg-sage-100 text-sage-800"
                        : "bg-sage-600 text-white"
                    }`}
                  >
                    {joined
                      ? "Sudah masuk"
                      : joining
                        ? "Menunggu…"
                        : full
                          ? "Penuh"
                          : !group.joinOpen
                            ? "Ditutup"
                            : "Masuk"}
                  </span>
                </button>
              );
            })}
          </section>
        ) : null}

        {selecting ? (
          <div className="sticky bottom-2 mx-auto flex w-full max-w-md items-center gap-2 rounded-2xl border border-sage-200 bg-white/95 px-3 py-2 shadow-lift backdrop-blur">
            <span className="min-w-0 flex-1 text-xs font-semibold text-ink">
              {selectedPeerIds.length} perangkat dipilih
              {isGroup ? " · grup" : ""}
            </span>
            <button
              type="button"
              onClick={() => {
                setSelecting(false);
                onClearSelection();
              }}
              aria-label="Batal memilih"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-ink/50 transition hover:bg-sage-50"
            >
              <XIcon className="h-4 w-4" />
            </button>
            <Button
              onClick={() => {
                void openWorkspace(
                  selectedPeerIds,
                  isGroup
                    ? { name: effectiveGroupName, avatar: draftGroupAvatar }
                    : null,
                );
              }}
              loading={entering}
              className="min-h-9 rounded-full px-3 py-1.5 text-xs"
            >
              Kirim
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  /* ---------- Ruang kerja kirim (ala chat) ---------- */
  const workspaceTitle = activeGroup
    ? activeGroup.name
    : selectedPeers.length === 1
      ? selectedPeers[0]?.name ?? "Ruang kirim"
      : `Kirim ke ${selectedPeers.length} perangkat`;
  const workspaceAvatar = activeGroup
    ? activeGroup.avatar
    : (selectedPeers[0]?.avatar ?? ownAvatar);
  const memberAvatars = activeGroup
    ? activeGroup.members.map((member) => member.avatar)
    : selectedPeers.map((peer) => peer.avatar);
  /* Indikator online: jumlah target yang menjawab ping terakhir. */
  const targetIds = activeGroup
    ? activeGroup.members.map((member) => member.machineId)
    : selectedPeers.map((peer) => peer.id);
  const onlineCount = targetIds.filter((id) => onlinePeers[id]).length;
  const timeline = [...incomingMessages, ...messages].sort(
    (a, b) => a.createdAt - b.createdAt,
  );

  return (
    <div className="mx-auto flex h-[calc(100dvh-10rem)] min-h-[420px] w-full max-w-4xl flex-col md:h-[calc(100dvh-5.5rem)]">
      {/* Header ruang */}
      <header className="flex items-center gap-2 border-b border-sage-100 px-2.5 py-2">
        <button
          type="button"
          onClick={handleLeaveWorkspace}
          disabled={sending}
          aria-label="Kembali ke pilihan perangkat"
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-ink/60 transition hover:bg-sage-50 disabled:opacity-40"
        >
          <BackChevron />
        </button>
        <span className="relative shrink-0">
          <Avatar variant={workspaceAvatar} className="h-9 w-9" />
          {memberAvatars.length > 1 ? (
            <span className="absolute -right-1 -bottom-1 rounded-full bg-white px-1 text-[9px] font-bold text-sage-800 ring-1 ring-sage-100">
              {activeGroup ? activeGroup.members.length : memberAvatars.length}
            </span>
          ) : null}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold text-ink" title={workspaceTitle}>
            {workspaceTitle}
          </p>
          <p className="flex min-w-0 items-center gap-1.5 text-[10px] text-ink/50">
            <span className="truncate">
              {activeGroup
                ? "Grup kirim"
                : selectedPeers.length > 1
                  ? "Kirim serentak ke beberapa perangkat"
                  : "Ruang kirim"}
            </span>
            {targetIds.length > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-1 font-semibold">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    onlineCount === targetIds.length
                      ? "bg-sage-500"
                      : onlineCount === 0
                        ? "bg-clay-500"
                        : "bg-clay-400"
                  }`}
                />
                {onlineCount}/{targetIds.length} online
              </span>
            ) : null}
          </p>
        </div>
        {activeGroup ? (
          <button
            type="button"
            onClick={() => setEditingGroup((v) => !v)}
            className="shrink-0 rounded-full px-2.5 py-1 text-[10px] font-bold text-sage-700 transition hover:bg-sage-50"
          >
            {editingGroup ? "Tutup" : "Ubah"}
          </button>
        ) : null}
      </header>

      {activeGroup && editingGroup ? (
        <div className="space-y-2 border-b border-sage-100 bg-sage-50/60 px-3 py-2.5">
          <input
            value={editGroupName}
            onChange={(event) => setEditGroupName(event.target.value)}
            maxLength={40}
            placeholder={activeGroup.name}
            className="min-h-9 w-full rounded-xl border border-sage-200 bg-white px-3 py-1.5 text-[16px] text-ink outline-none focus:border-sage-400 md:text-sm"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            {AVATAR_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setEditGroupAvatar(option.id)}
                aria-label={`Avatar grup ${option.label}`}
                className={`rounded-full p-0.5 transition ${
                  editGroupAvatar === option.id
                    ? "ring-2 ring-sage-600"
                    : "ring-1 ring-sage-200"
                }`}
              >
                <Avatar variant={option.id} className="h-7 w-7" />
              </button>
            ))}
            <Button
              variant="secondary"
              onClick={() => {
                void onUpdateGroup(
                  editGroupName.trim() || activeGroup.name,
                  editGroupAvatar,
                );
                setEditingGroup(false);
              }}
              className="ml-auto min-h-8 rounded-full px-3 py-1 text-[11px]"
            >
              Simpan
            </Button>
          </div>
        </div>
      ) : null}

      {/* Linimasa pesan */}
      <div className="flex-1 space-y-3 overflow-y-auto bg-cream/60 px-3 py-3 no-scrollbar">
        <SystemMessage
          message={{
            id: "welcome",
            kind: "system",
            direction: "out",
            createdAt: Date.now(),
            targets: [],
            text: activeGroup
              ? `Grup dibuat · ${activeGroup.members.length} anggota. Perangkat lain bisa bergabung dari radar.`
              : `Ruang kirim dengan ${selectedPeers.length} perangkat.`,
          }}
        />

        {groupRequests.map((request) => (
          <div
            key={request.id}
            className="mx-auto flex w-full max-w-[95%] items-center gap-2 rounded-2xl border border-sage-200 bg-white px-2.5 py-2 shadow-soft"
          >
            <Avatar variant={request.avatar} className="h-8 w-8 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-ink">
                {request.name} ingin bergabung
              </p>
              <p className="text-[10px] text-ink/50">{request.ip}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                void onRespondGroupJoin(request.id, true);
              }}
              className="shrink-0 rounded-full bg-sage-600 px-3 py-1.5 text-[11px] font-bold text-white"
            >
              Terima
            </button>
            <button
              type="button"
              onClick={() => {
                void onRespondGroupJoin(request.id, false);
              }}
              className="shrink-0 rounded-full border border-sage-200 px-3 py-1.5 text-[11px] font-bold text-ink/60"
            >
              Tolak
            </button>
          </div>
        ))}

        {timeline.map((message) =>
          message.kind === "system" ? (
            <SystemMessage key={message.id} message={message} />
          ) : (
            <FileMessage
              key={message.id}
              message={message}
              onCancelTransfer={onCancelTransfer}
            />
          ),
        )}

        {timeline.length === 0 ? (
          <p className="mx-auto max-w-[85%] pt-4 text-center text-[11px] leading-relaxed text-ink/40">
            Belum ada berkas terkirim. Tekan tombol di bawah untuk memilih
            berkas, lalu kirim seperti mengirim pesan.
          </p>
        ) : null}

        <div ref={chatEndRef} />
      </div>

      {/* Composer */}
      <div className="space-y-2 border-t border-sage-100 bg-white px-3 py-2.5">
        {files.length > 0 ? (
          <ul className="max-h-28 space-y-1 overflow-y-auto no-scrollbar">
            {files.map((path) => (
              <li
                key={path}
                className="flex items-center gap-2 rounded-xl bg-cream px-2.5 py-1"
              >
                <FileTypeIcon
                  fileName={fileNameFromPath(path)}
                  className="h-4 w-4 shrink-0"
                />
                <span
                  className="min-w-0 flex-1 truncate text-xs font-medium text-ink"
                  title={path}
                >
                  {fileNameFromPath(path)}
                </span>
                <button
                  type="button"
                  onClick={() => onRemoveFile(path)}
                  aria-label={`Hapus ${fileNameFromPath(path)}`}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink/45 transition hover:bg-white hover:text-clay-700"
                >
                  <XIcon className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {files.length === 0 ? (
          <Button
            onClick={() => {
              void handlePickFiles();
            }}
            loading={picking}
            className={`w-full ${dragging ? "ring-2 ring-sage-300" : ""}`}
          >
            <FolderIcon className="h-5 w-5" />
            Kirim berkas
          </Button>
        ) : (
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                void handlePickFiles();
              }}
              loading={picking}
              className="shrink-0"
            >
              +
            </Button>
            <Button
              onClick={() => {
                void onSend();
              }}
              loading={sending}
              className="min-w-0 flex-1"
            >
              <SendIcon className="h-4 w-4" />
              Kirim {files.length} berkas ke {targetCount} perangkat
            </Button>
          </div>
        )}
        <p className="text-center text-[10px] text-ink/35">
          {isAndroid
            ? "Berkas dipilih dari ponsel dan dikirim langsung antar perangkat."
            : "Seret & letakkan berkas ke jendela, atau tekan tombol di atas."}
        </p>
      </div>
    </div>
  );
}
