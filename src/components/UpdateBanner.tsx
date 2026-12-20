import { useState } from "react";
import type { UpdateInfo } from "../types";
import { XIcon } from "./icons";

export interface UpdateBannerProps {
  info: UpdateInfo;
  onInstall: () => Promise<void> | void;
  onDismiss: () => void;
}

/**
 * Banner pembaruan inline di atas konten utama (bukan toast mengambang).
 * Pengguna memilih sendiri kapan memperbarui; tidak ada pemasangan otomatis.
 */
export function UpdateBanner({ info, onInstall, onDismiss }: UpdateBannerProps) {
  const [installing, setInstalling] = useState(false);
  const notes = info.notes?.trim();

  async function handleInstall() {
    if (installing) return;
    setInstalling(true);
    try {
      await onInstall();
    } finally {
      setInstalling(false);
    }
  }

  return (
    <div
      role="status"
      className="update-banner flex items-start gap-2.5 rounded-2xl border border-sage-200 bg-white px-3.5 py-2.5 shadow-soft sm:items-center"
    >
      <span
        aria-hidden="true"
        className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-sage-50 text-sm font-bold text-sage-700 sm:mt-0"
      >
        ↑
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] leading-snug font-bold text-ink">
          Versi baru {info.latestVersion} tersedia
        </p>
        <p className="line-clamp-2 text-[11px] leading-snug text-ink/55">
          {notes
            ? notes
            : `Anda memakai versi ${info.currentVersion}. Perbarui untuk mendapatkan fitur terbaru.`}
        </p>
      </div>
      <button
        type="button"
        onClick={() => void handleInstall()}
        disabled={installing}
        className="inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-sage-600 px-3.5 text-xs font-bold text-white transition hover:bg-sage-700 disabled:opacity-60"
      >
        {installing ? (
          <span
            aria-hidden="true"
            className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white"
          />
        ) : null}
        Perbarui
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Tutup pemberitahuan pembaruan"
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-ink/50 transition hover:bg-sage-50 hover:text-ink"
      >
        <XIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
