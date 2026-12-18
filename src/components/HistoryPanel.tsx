import { useEffect, useState } from "react";
import type { TransferRecord } from "../types";
import { RefreshIcon, TrashIcon } from "./icons";
import { Button, getStatusMeta, isReceiveDirection } from "./ui";
import { TransferList } from "./TransferList";

export interface HistoryPanelProps {
  transfers: TransferRecord[];
  onRefresh: () => Promise<void>;
  onClear: () => Promise<void>;
  onCancelTransfer: (id: string) => void;
  onRevealTransfer: (transfer: TransferRecord) => void;
  onOpenTransfer: (transfer: TransferRecord) => void;
}

type HistoryFilter = "all" | "in" | "out" | "ongoing" | "failed";

const FILTER_OPTIONS: { id: HistoryFilter; label: string }[] = [
  { id: "all", label: "Semua" },
  { id: "in", label: "Masuk" },
  { id: "out", label: "Keluar" },
  { id: "ongoing", label: "Berjalan" },
  { id: "failed", label: "Gagal" },
];

export function HistoryPanel({
  transfers,
  onRefresh,
  onClear,
  onCancelTransfer,
  onRevealTransfer,
  onOpenTransfer,
}: HistoryPanelProps) {
  const [refreshing, setRefreshing] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [filter, setFilter] = useState<HistoryFilter>("all");

  useEffect(() => {
    void onRefresh();
  }, [onRefresh]);

  const doneCount = transfers.filter(
    (t) => getStatusMeta(t.status).key === "done",
  ).length;
  const ongoingCount = transfers.filter(
    (t) => getStatusMeta(t.status).key === "ongoing",
  ).length;
  const failedCount = transfers.filter(
    (t) => getStatusMeta(t.status).key === "failed",
  ).length;

  const filteredTransfers = transfers.filter((transfer) => {
    switch (filter) {
      case "in":
        return isReceiveDirection(transfer.direction);
      case "out":
        return !isReceiveDirection(transfer.direction);
      case "ongoing":
        return getStatusMeta(transfer.status).key === "ongoing";
      case "failed":
        return getStatusMeta(transfer.status).key === "failed";
      default:
        return true;
    }
  });

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }

  async function handleClear() {
    setClearing(true);
    try {
      await onClear();
      setConfirmingClear(false);
    } finally {
      setClearing(false);
    }
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-ink md:text-2xl">
            Riwayat Transfer
          </h1>
          <p className="mt-1 hidden max-w-xl text-sm leading-relaxed text-ink/60 sm:block">
            Semua berkas yang pernah Anda kirim dan terima, terbaru di bagian
            atas.
          </p>
          <p className="mt-2 text-sm text-ink/60">
            <span className="font-bold text-ink">{transfers.length}</span>{" "}
            transfer ·{" "}
            <span className="font-bold text-sage-700">{doneCount}</span> selesai
            {ongoingCount > 0 ? (
              <>
                {" "}
                · <span className="font-bold text-sage-700">{ongoingCount}</span>{" "}
                berlangsung
              </>
            ) : null}
            {failedCount > 0 ? (
              <>
                {" "}
                · <span className="font-bold text-clay-700">{failedCount}</span>{" "}
                gagal
              </>
            ) : null}
          </p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Button
            variant="secondary"
            loading={refreshing}
            onClick={() => {
              void handleRefresh();
            }}
            className="flex-1 sm:flex-none"
          >
            <RefreshIcon className="h-4 w-4" />
            Muat Ulang
          </Button>
          <Button
            variant="danger"
            onClick={() => setConfirmingClear(true)}
            disabled={transfers.length === 0}
            className="flex-1 sm:flex-none"
          >
            <TrashIcon className="h-4 w-4" />
            Bersihkan
          </Button>
        </div>
      </header>

      {confirmingClear ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-clay-200 bg-clay-50 px-4 py-3"
        >
          <p className="min-w-0 flex-1 basis-full text-sm font-medium break-words text-clay-800 sm:basis-auto">
            Hapus seluruh riwayat transfer? Berkas yang sudah terkirim atau
            diterima tidak ikut terhapus.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="danger"
              loading={clearing}
              onClick={() => {
                void handleClear();
              }}
            >
              Ya, Hapus Semua
            </Button>
            <Button
              variant="secondary"
              disabled={clearing}
              onClick={() => setConfirmingClear(false)}
            >
              Batal
            </Button>
          </div>
        </div>
      ) : null}

      <div
        className="grid grid-cols-5 gap-1 rounded-full border border-sage-200 bg-white p-1 md:flex md:flex-wrap md:gap-2 md:rounded-none md:border-0 md:bg-transparent md:p-0"
        role="tablist"
        aria-label="Filter riwayat"
      >
        {FILTER_OPTIONS.map((option) => {
          const active = filter === option.id;
          return (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setFilter(option.id)}
              className={`min-w-0 truncate rounded-full px-1 py-2 text-[11px] font-semibold whitespace-nowrap transition md:px-4 md:text-xs ${
                active
                  ? "bg-sage-600 text-white shadow-soft"
                  : "text-ink/60 md:border md:border-sage-200 md:bg-white md:text-ink/65 md:hover:border-sage-300 md:hover:text-ink"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </div>

      <TransferList
        transfers={filteredTransfers}
        onCancel={onCancelTransfer}
        onReveal={onRevealTransfer}
        onOpenTransfer={onOpenTransfer}
        emptyTitle={
          filter === "all" ? "Riwayat masih kosong" : "Tidak ada transfer di filter ini"
        }
        emptyHint={
          filter === "all"
            ? "Belum ada transfer yang tercatat. Kirim atau terima berkas untuk mulai melihat riwayat di sini."
            : "Coba pilih filter lain untuk melihat transfer lainnya."
        }
      />
    </div>
  );
}
