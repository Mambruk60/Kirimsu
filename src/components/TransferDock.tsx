import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { TransferRecord } from "../types";
import { XIcon } from "./icons";
import {
  fileNameFromPath,
  getStatusMeta,
  isReceiveDirection,
  normalizeProgress,
} from "./ui";

export interface TransferDockProps {
  /** Seluruh transfer terbaru; dock hanya menampilkan yang berstatus berjalan. */
  transfers: TransferRecord[];
  onCancel: (id: string) => void;
}

interface DragState {
  pointerId: number;
  startX: number;
  lastX: number;
  startedOpen: boolean;
  moved: boolean;
}

const DRAG_THRESHOLD = 28;

/**
 * Dock transfer berjalan di tepi kanan tengah layar. Bentuk ciut berupa pill
 * tipis (handle, nama berkas aktif, persen, progress); pengguna dapat
 * menggeser ke kanan atau mengetuk untuk membuka daftar semua transfer
 * berjalan, lalu menggeser ke kiri atau mengetuk tombol tutup untuk menciut.
 * Status buka/ciut hanya untuk sesi ini (tidak disimpan).
 */
export function TransferDock({ transfers, onCancel }: TransferDockProps) {
  const [open, setOpen] = useState(false);
  const [dragX, setDragX] = useState(0);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);

  const ongoing = transfers.filter(
    (transfer) => getStatusMeta(transfer.status).key === "ongoing",
  );
  const ongoingCount = ongoing.length;

  useEffect(() => {
    if (ongoingCount === 0) setOpen(false);
  }, [ongoingCount]);

  function beginDrag(event: ReactPointerEvent<HTMLElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    const nestedButton = target?.closest("button");
    // Tombol di dalam panel (tutup/batal) tetap menerima klik biasa; pill
    // itu sendiri adalah <button> dan harus tetap bisa didrag.
    if (nestedButton && nestedButton !== event.currentTarget) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      lastX: event.clientX,
      startedOpen: open,
      moved: false,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* Pointer capture tidak tersedia; drag tetap jalan selama pointer di elemen. */
    }
  }

  function moveDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.lastX = event.clientX;
    const delta = drag.lastX - drag.startX;
    if (Math.abs(delta) > 6) drag.moved = true;
    if (drag.moved) setDragX(delta);
  }

  function endDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* Abaikan. */
    }
    const delta = drag.lastX - drag.startX;
    if (drag.moved) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);
      if (!drag.startedOpen && delta >= DRAG_THRESHOLD) {
        setOpen(true);
      } else if (drag.startedOpen && delta <= -DRAG_THRESHOLD) {
        setOpen(false);
      }
    }
    setDragX(0);
  }

  function cancelDrag(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragX(0);
  }

  if (ongoingCount === 0) return null;

  const active = ongoing[0];
  if (!active) return null;
  const activePercent = normalizeProgress(active.progress);
  const activeName = fileNameFromPath(active.fileName);
  const dragStyle =
    dragX !== 0
      ? { transform: `translateX(${Math.round(dragX * 0.35)}px)` }
      : undefined;

  return (
    <div className="transfer-dock" aria-label="Transfer berlangsung">
      {open ? (
        <div
          className="transfer-dock__panel"
          role="region"
          aria-label={`Transfer berlangsung (${ongoingCount})`}
          style={dragStyle}
          onPointerDown={beginDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={cancelDrag}
        >
          <div className="flex items-center gap-2 pb-2 pl-0.5">
            <span className="transfer-dock__grip" aria-hidden="true" />
            <p className="min-w-0 flex-1 truncate text-xs font-bold text-ink">
              Transfer berlangsung
              <span className="ml-1 font-semibold text-sage-700">
                {ongoingCount}
              </span>
            </p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Ciutkan panel transfer"
              className="-mr-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink/50 transition hover:bg-sage-50 hover:text-ink"
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="transfer-dock__list space-y-2 pr-2.5">
            {ongoing.map((transfer) => {
              const incoming = isReceiveDirection(transfer.direction);
              const percent = normalizeProgress(transfer.progress);
              const name = fileNameFromPath(transfer.fileName);
              return (
                <div
                  key={transfer.id}
                  className="rounded-xl border border-sage-100 bg-cream/80 px-2.5 py-2"
                >
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p
                        className="truncate text-xs font-semibold text-ink"
                        title={transfer.fileName}
                      >
                        {name}
                      </p>
                      <p className="mt-0.5 truncate text-[10px] text-ink/55">
                        {incoming ? "Masuk dari " : "Keluar ke "}
                        {transfer.peerName || "Perangkat lain"}
                      </p>
                    </div>
                    <span className="mt-0.5 shrink-0 text-[11px] font-bold text-sage-700 tabular-nums">
                      {percent}%
                    </span>
                    <button
                      type="button"
                      onClick={() => onCancel(transfer.id)}
                      aria-label={`Batalkan ${name}`}
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-clay-200 bg-white text-clay-700 transition hover:bg-clay-50"
                    >
                      <XIcon className="h-3 w-3" />
                    </button>
                  </div>
                  <div
                    role="progressbar"
                    aria-valuenow={percent}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-sage-100"
                  >
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-sage-400 to-sage-600 transition-all duration-300"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="transfer-dock__pill"
          style={dragStyle}
          aria-label={`Buka transfer berlangsung: ${activeName} ${activePercent}%`}
          aria-expanded={false}
          onPointerDown={beginDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={cancelDrag}
          onClick={() => {
            if (suppressClickRef.current) return;
            setOpen(true);
          }}
        >
          <span className="transfer-dock__grip" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-left text-xs font-semibold text-ink">
            {activeName}
          </span>
          <span className="shrink-0 text-[11px] font-bold text-sage-700 tabular-nums">
            {activePercent}%
          </span>
          <span className="transfer-dock__bar" aria-hidden="true">
            <span style={{ width: `${activePercent}%` }} />
          </span>
        </button>
      )}
    </div>
  );
}
