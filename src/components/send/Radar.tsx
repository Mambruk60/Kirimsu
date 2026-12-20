import { useRef } from "react";
import type { PeerInfo } from "../../types";
import { Avatar, avatarMotionClass } from "../Avatar";
import { CheckIcon } from "../icons";

/** Hash stabil dari id peer untuk mengatur delay animasi agar tidak serempak. */
function peerMotionDelayMs(id: string) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 33 + id.charCodeAt(i)) % 2400;
  }
  return hash;
}

/**
 * Radar perangkat: lingkaran bergaris dengan sapuan berputar dan gelembung
 * avatar perangkat yang ditemukan. Posisi setiap perangkat stabil (diturunkan
 * dari id) supaya tidak melompat-lompat saat daftar diperbarui.
 */
function peerPosition(id: string, index: number, total: number) {
  // Sudut stabil dari hash id, lalu disebar merata bila hanya sedikit peer.
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) % 360;
  }
  const base = total > 0 ? (360 / Math.max(total, 6)) * index : 0;
  const angle = ((hash + base) % 360) * (Math.PI / 180);
  // Jarak dari pusat: 30%–38% dari lebar kontainer, aman dari tepi.
  const radius = 30 + ((hash + index * 7) % 9);
  return {
    left: `${50 + Math.cos(angle) * radius}%`,
    top: `${50 + Math.sin(angle) * radius}%`,
  };
}

export interface RadarProps {
  peers: PeerInfo[];
  selectedIds: string[];
  /** Ketuk singkat: pilih satu perangkat / buka ruang kirim. */
  onTap: (peer: PeerInfo) => void;
  /** Tahan (±450 ms): masuk mode pilih banyak. */
  onLongPress: (peer: PeerInfo) => void;
  /** Mode pilih banyak: Enter/Space pada peer ter-fokus ikut men-toggle. */
  selecting?: boolean;
  ownAvatar: number;
  scanning: boolean;
}

export function Radar({
  peers,
  selectedIds,
  onTap,
  onLongPress,
  selecting = false,
  ownAvatar,
  scanning,
}: RadarProps) {
  const pressTimer = useRef<number | null>(null);
  const longPressFired = useRef(false);

  function clearPressTimer() {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  }

  function handlePointerDown(peer: PeerInfo, event: React.PointerEvent) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    longPressFired.current = false;
    clearPressTimer();
    pressTimer.current = window.setTimeout(() => {
      longPressFired.current = true;
      onLongPress(peer);
    }, 450);
  }

  function handleClick(peer: PeerInfo) {
    if (longPressFired.current) {
      longPressFired.current = false;
      return;
    }
    onTap(peer);
  }

  return (
    <div
      className={`relative mx-auto aspect-square w-full max-w-[320px] select-none md:max-w-[400px] ${
        scanning ? "radar-scanning" : ""
      }`}
    >
      {/* Cincin radar */}
      <div className="absolute inset-0 rounded-full border border-sage-200 bg-sage-50/60" />
      <div className="absolute inset-[15%] rounded-full border border-sage-200/80" />
      <div className="absolute inset-[30%] rounded-full border border-sage-200/80" />
      <div className="absolute inset-[45%] rounded-full border border-sage-200/60" />

      {/* Sapuan berputar */}
      <div
        aria-hidden="true"
        className={`absolute inset-0 overflow-hidden rounded-full transition-opacity duration-300 ${
          scanning ? "animate-spin opacity-100" : "opacity-0"
        }`}
        style={{ animationDuration: "3.6s" }}
      >
        <div
          className="h-full w-full"
          style={{
            background:
              "conic-gradient(from 0deg, rgba(61,139,232,0) 0deg, rgba(61,139,232,0) 300deg, rgba(61,139,232,0.35) 352deg, rgba(61,139,232,0.55) 360deg)",
          }}
        />
      </div>

      {/* Perangkat ini tepat di pusat: label diposisikan absolut di
          bawah avatar agar tidak menggeser avatar dari cincin tengah. */}
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
        <Avatar
          variant={ownAvatar}
          className={`block h-11 w-11 ${avatarMotionClass(ownAvatar)} radar-avatar radar-avatar-own`}
          style={{ animationDelay: "-900ms" }}
        />
        <span className="absolute top-full left-1/2 mt-1 -translate-x-1/2 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-bold whitespace-nowrap text-sage-800 shadow-sm">
          Anda
        </span>
      </div>

      {/* Gelembung perangkat lain */}
      {peers.map((peer, index) => {
        const selected = selectedIds.includes(peer.id);
        const position = peerPosition(peer.id, index, peers.length);
        return (
          <button
            key={peer.id}
            type="button"
            onPointerDown={(event) => handlePointerDown(peer, event)}
            onPointerUp={clearPressTimer}
            onPointerLeave={clearPressTimer}
            onPointerCancel={clearPressTimer}
            onClick={() => handleClick(peer)}
            onKeyDown={(event) => {
              // Alternatif keyboard untuk pilih banyak: Enter/Space men-toggle
              // saat mode pilih aktif (cegah click bawaan agar tidak dobel).
              if (!selecting) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onTap(peer);
              }
            }}
            onContextMenu={(event) => event.preventDefault()}
            aria-pressed={selected}
            aria-label={`Pilih ${peer.name}`}
            className="absolute flex -translate-x-1/2 -translate-y-1/2 touch-manipulation flex-col items-center rounded-2xl p-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-sage-500 focus-visible:ring-offset-2 focus-visible:ring-offset-cream"
            style={position}
          >
            <span
              className={`relative grid place-items-center rounded-full p-0.5 transition ${avatarMotionClass(
                peer.avatar,
              )} radar-avatar ${
                selected
                  ? "bg-sage-600 shadow-lift"
                  : "bg-white/80 shadow-soft"
              }`}
              style={{
                animationDelay: `-${peerMotionDelayMs(peer.id)}ms`,
              }}
            >
              <Avatar variant={peer.avatar} className="h-9 w-9" />
              {selected ? (
                <span className="absolute -right-1 -bottom-1 grid h-4 w-4 place-items-center rounded-full bg-sage-600 text-white ring-2 ring-white">
                  <CheckIcon className="h-2.5 w-2.5" />
                </span>
              ) : null}
            </span>
            <span
              className={`absolute top-full left-1/2 mt-0.5 max-w-20 -translate-x-1/2 truncate rounded-full px-1.5 text-[10px] leading-4 font-semibold whitespace-nowrap ${
                selected ? "text-sage-800" : "text-ink/70"
              }`}
              title={peer.name}
            >
              {peer.name}
            </span>
          </button>
        );
      })}
    </div>
  );
}
