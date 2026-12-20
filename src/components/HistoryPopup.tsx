import { useCallback, useEffect, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  cancelTransfer,
  closeHistoryPopup,
  listTransfers,
  onTransferProgress,
  onTransferReceived,
  openMainWindow,
} from "../api";
import type { TransferRecord } from "../types";
import { BackIcon, XIcon } from "./icons";
import { TransferList } from "./TransferList";
import { errorMessage, getStatusMeta } from "./ui";

/**
 * Jendela popup riwayat (Windows): daftar transfer ringkas yang bisa
 * di-scroll dan diperbarui langsung saat ada progress/berkas masuk.
 */
export function HistoryPopup() {
  const [transfers, setTransfers] = useState<TransferRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const transfersRef = useRef<TransferRecord[]>([]);

  useEffect(() => {
    transfersRef.current = transfers;
  }, [transfers]);

  const refresh = useCallback(async () => {
    try {
      const data = await listTransfers(50);
      setTransfers(data);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    let cancelled = false;
    const unlisteners: UnlistenFn[] = [];
    const track = (promise: Promise<UnlistenFn>) => {
      promise
        .then((fn) => {
          if (cancelled) fn();
          else unlisteners.push(fn);
        })
        .catch(() => {
          /* Event opsional; popup tetap bisa dimuat ulang manual. */
        });
    };

    track(
      onTransferProgress((event) => {
        if (!transfersRef.current.some((item) => item.id === event.id)) {
          void refresh();
          return;
        }
        setTransfers((prev) =>
          prev.map((item) =>
            item.id === event.id
              ? { ...item, progress: event.progress, status: event.status }
              : item,
          ),
        );
        if (getStatusMeta(event.status).key !== "ongoing") {
          void refresh();
        }
      }),
    );
    track(
      onTransferReceived(() => {
        void refresh();
      }),
    );

    const onFocus = () => {
      void refresh();
    };
    window.addEventListener("focus", onFocus);

    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      unlisteners.forEach((fn) => fn());
    };
  }, [refresh]);

  async function handleBack() {
    try {
      await openMainWindow();
    } catch {
      /* Tetap coba tutup popup meski jendela utama gagal difokuskan. */
    }
    try {
      await closeHistoryPopup();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleClose() {
    try {
      await closeHistoryPopup();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function handleCancel(id: string) {
    try {
      await cancelTransfer(id);
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-cream font-sans text-ink">
      <header
        data-tauri-drag-region
        className="flex shrink-0 items-center gap-1.5 border-b border-sage-100 bg-white px-2.5 py-2"
      >
        <button
          type="button"
          onClick={() => void handleBack()}
          className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs font-semibold text-ink/70 transition hover:bg-sage-50 hover:text-ink"
        >
          <BackIcon className="h-4 w-4" />
          Kembali
        </button>
        <h1
          data-tauri-drag-region
          className="min-w-0 flex-1 truncate text-center text-sm font-bold text-ink"
        >
          Riwayat
        </h1>
        <button
          type="button"
          onClick={() => void handleClose()}
          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-sage-200 bg-white px-3.5 text-xs font-semibold text-ink/70 transition hover:border-sage-300 hover:bg-sage-50 hover:text-ink"
        >
          Tutup
        </button>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {error ? (
          <div
            role="alert"
            className="mb-3 flex items-start gap-2 rounded-2xl border border-clay-200 bg-clay-50 px-3 py-2 text-xs font-medium text-clay-800"
          >
            <p className="min-w-0 flex-1 leading-snug break-words">{error}</p>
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

        {loading && transfers.length === 0 ? (
          <p className="px-2 py-8 text-center text-xs text-ink/50">
            Memuat riwayat…
          </p>
        ) : (
          <TransferList
            transfers={transfers}
            onCancel={(id) => {
              void handleCancel(id);
            }}
            emptyTitle="Riwayat masih kosong"
            emptyHint="Transfer yang dikirim atau diterima akan muncul di sini."
          />
        )}
      </main>
    </div>
  );
}
