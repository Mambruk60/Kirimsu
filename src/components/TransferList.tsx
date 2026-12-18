import type { TransferRecord } from "../types";
import { FileIcon, FolderIcon } from "./icons";
import {
  Badge,
  ProgressLine,
  formatBytes,
  formatDateTime,
  getStatusMeta,
  isReceiveDirection,
  normalizeProgress,
} from "./ui";

export interface TransferListProps {
  transfers: TransferRecord[];
  onCancel?: (id: string) => void;
  onReveal?: (transfer: TransferRecord) => void;
  onOpenTransfer?: (transfer: TransferRecord) => void;
  emptyTitle?: string;
  emptyHint?: string;
}

/**
 * Daftar transfer ramping: satu baris per berkas dipisah garis halus.
 * Transfer berjalan hanya menampilkan nama berkas + garis progress tipis.
 */
export function TransferList({
  transfers,
  onCancel,
  onReveal,
  onOpenTransfer,
  emptyTitle = "Belum ada transfer",
  emptyHint = "Transfer yang Anda lakukan akan muncul di sini.",
}: TransferListProps) {
  if (transfers.length === 0) {
    return (
      <div className="rounded-2xl border-2 border-dashed border-sage-200 bg-white px-4 py-8 text-center">
        <div className="mx-auto mb-2.5 grid h-10 w-10 place-items-center rounded-full bg-sage-50 text-sage-400">
          <FileIcon className="h-5 w-5" />
        </div>
        <p className="text-sm font-semibold text-ink">{emptyTitle}</p>
        <p className="mt-1 text-xs leading-relaxed text-ink/55">{emptyHint}</p>
      </div>
    );
  }

  return (
    <div className="divide-y divide-sage-100 overflow-hidden rounded-2xl border border-sage-100 bg-white">
      {transfers.map((transfer) => {
        const meta = getStatusMeta(transfer.status);
        const ongoing = meta.key === "ongoing";
        const isReceive = isReceiveDirection(transfer.direction);
        const percent =
          meta.key === "done" ? 100 : normalizeProgress(transfer.progress);
        const showActions =
          (ongoing && !!onCancel) ||
          (meta.key === "done" &&
            isReceive &&
            (!!onReveal || !!onOpenTransfer));

        return (
          <div key={transfer.id} className="px-4 py-3.5">
            <div className="flex items-start gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-sage-50 text-sage-700">
                <FileIcon className="h-4.5 w-4.5" />
              </span>

              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2.5">
                  <p
                    className="min-w-0 flex-1 truncate text-sm font-semibold text-ink"
                    title={transfer.fileName}
                  >
                    {transfer.fileName}
                  </p>
                  <Badge tone={meta.tone}>{meta.label}</Badge>
                </div>

                <p className="mt-0.5 truncate text-xs text-ink/55">
                  {isReceive ? "Masuk dari " : "Keluar ke "}
                  {transfer.peerName || "Perangkat lain"}
                  {transfer.peerIp ? ` (${transfer.peerIp})` : ""} ·{" "}
                  {formatBytes(transfer.fileSize)} ·{" "}
                  {formatDateTime(transfer.createdAt)}
                </p>

                {ongoing ? (
                  <div className="mt-2 flex items-center gap-2.5">
                    <ProgressLine value={transfer.progress} />
                    <span className="shrink-0 text-xs font-semibold text-sage-700 tabular-nums">
                      {percent}%
                    </span>
                  </div>
                ) : null}

                {transfer.error ? (
                  <p className="mt-1.5 text-xs leading-relaxed break-words text-clay-700">
                    {transfer.error}
                  </p>
                ) : null}

                {showActions ? (
                  <div className="mt-2.5 flex flex-wrap justify-end gap-2">
                    {ongoing && onCancel ? (
                      <button
                        type="button"
                        onClick={() => onCancel(transfer.id)}
                        className="inline-flex min-h-9 items-center justify-center rounded-full border border-clay-200 bg-white px-3.5 text-xs font-semibold text-clay-700 transition hover:bg-clay-50"
                      >
                        Batalkan
                      </button>
                    ) : null}
                    {meta.key === "done" && isReceive && onOpenTransfer ? (
                      <button
                        type="button"
                        onClick={() => onOpenTransfer(transfer)}
                        className="inline-flex min-h-9 items-center justify-center rounded-full bg-sage-600 px-3.5 text-xs font-semibold text-white transition hover:bg-sage-700"
                      >
                        Buka
                      </button>
                    ) : null}
                    {meta.key === "done" && isReceive && onReveal ? (
                      <button
                        type="button"
                        onClick={() => onReveal(transfer)}
                        className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full border border-sage-200 bg-white px-3.5 text-xs font-semibold text-sage-700 transition hover:bg-sage-50"
                      >
                        <FolderIcon className="h-3.5 w-3.5" />
                        Tampilkan
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
