import type { ReactNode } from "react";
import { FolderIcon } from "./icons";

/* ---------- Tombol ---------- */

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  loading?: boolean;
  variant?: ButtonVariant;
  type?: "button" | "submit";
  className?: string;
}

const buttonVariants: Record<ButtonVariant, string> = {
  primary:
    "bg-sage-600 text-white shadow-soft hover:bg-sage-700 disabled:bg-sage-200 disabled:text-ink/45",
  secondary:
    "bg-white text-ink border border-sage-200 shadow-soft hover:bg-sage-50 hover:border-sage-300 disabled:text-ink/40",
  ghost:
    "text-sage-700 hover:bg-sage-50 disabled:text-ink/40",
  danger:
    "bg-clay-600 text-white shadow-soft hover:bg-clay-700 disabled:opacity-50",
};

export function Button({
  children,
  onClick,
  disabled,
  loading,
  variant = "primary",
  type = "button",
  className,
}: ButtonProps) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || loading}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:shadow-none ${buttonVariants[variant]} ${className ?? ""}`}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      ) : null}
      {children}
    </button>
  );
}

/* ---------- Kartu ---------- */

export function Card({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`min-w-0 rounded-3xl border border-sage-100 bg-white shadow-soft ${className ?? ""}`}
    >
      {children}
    </div>
  );
}

/* ---------- Badge ---------- */

export type BadgeTone = "sage" | "clay" | "claySolid" | "neutral";

const badgeTones: Record<BadgeTone, string> = {
  sage: "bg-sage-100 text-sage-800 border-sage-200",
  clay: "bg-clay-100 text-clay-800 border-clay-200",
  claySolid: "bg-clay-600 text-white border-clay-600",
  neutral: "bg-white text-ink/60 border-sage-200",
};

export function Badge({
  children,
  tone = "sage",
  className,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${badgeTones[tone]} ${className ?? ""}`}
    >
      {children}
    </span>
  );
}

/* ---------- Bilah kemajuan ---------- */

/**
 * Progress dari backend selalu berupa persen bulat 0..100
 * (lihat `percent()` di transfer.rs). Clamp saja ke rentang itu —
 * nilai 1 berarti 1%, bukan 100%.
 */
export function normalizeProgress(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(100, Math.round(value));
}

/**
 * Garis progress tipis untuk transfer berjalan — cukup satu garis halus dan
 * teks persen kecil di sampingnya, tanpa kotak/bilah besar.
 */
export function ProgressLine({
  value,
  done,
  className,
}: {
  value: number;
  done?: boolean;
  className?: string;
}) {
  const percent = done ? 100 : normalizeProgress(value);
  return (
    <div
      role="progressbar"
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className={`h-[3px] flex-1 overflow-hidden rounded-full bg-sage-100 ${className ?? ""}`}
    >
      <div
        className="h-full rounded-full bg-gradient-to-r from-sage-400 to-sage-600 transition-all duration-300"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/** Alias lama; tampilannya kini garis progress tipis yang sama. */
export function ProgressBar({
  value,
  done,
  className,
}: {
  value: number;
  done?: boolean;
  className?: string;
}) {
  return (
    <ProgressLine value={value} done={done} className={className} />
  );
}

/* ---------- Sakelar (toggle) ---------- */

export function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="grid h-11 w-12 shrink-0 place-items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span
        className={`relative h-7 w-12 rounded-full transition ${
          checked ? "bg-sage-600" : "bg-sage-200"
        }`}
      >
        <span
          className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${
            checked ? "left-6" : "left-1"
          }`}
        />
      </span>
    </button>
  );
}

/* ---------- Formulir ---------- */

export const inputClass =
  "min-h-11 w-full rounded-2xl border border-sage-200 bg-white px-4 py-2.5 text-[16px] text-ink placeholder:text-ink/35 outline-none transition focus:border-sage-400 focus:ring-4 focus:ring-sage-100 disabled:bg-cream disabled:text-ink/50 md:text-sm";

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 block text-sm font-semibold text-ink">
        {label}
      </span>
      {children}
      {hint ? (
        <span className="mt-1.5 block text-xs leading-relaxed text-ink/55">
          {hint}
        </span>
      ) : null}
    </label>
  );
}

/* ---------- Editor folder penyimpanan ---------- */

export interface SavePathEditorProps {
  /** Folder penyimpanan saat ini (config.savePath); hanya ditampilkan, tidak bisa diedit di sini. */
  currentPath: string;
  /**
   * Satu-satunya aksi: di desktop membuka dialog folder dan pilihan langsung
   * disimpan pemanggil sebagai folder default; di Android membuka pengaturan
   * izin akses semua file. Sekali pilih berarti langsung jadi default.
   */
  onPickFolder: () => void;
  disabled?: boolean;
  pickingFolder?: boolean;
}

/**
 * Satu tombol "Pilih Folder Penyimpanan" + teks path saat ini (read-only,
 * hanya informasi). Tidak ada input manual, preset, maupun tombol simpan
 * terpisah — hasil pilihan onPickFolder langsung menjadi default.
 */
export function SavePathEditor({
  currentPath,
  onPickFolder,
  disabled,
  pickingFolder,
}: SavePathEditorProps) {
  return (
    <div className="space-y-2">
      <p
        className="min-w-0 rounded-2xl border border-sage-200 bg-cream px-4 py-2.5 font-mono text-xs break-all text-ink/70"
        title={currentPath || undefined}
      >
        {currentPath || "Folder penyimpanan belum dipilih"}
      </p>
      <Button
        onClick={onPickFolder}
        loading={pickingFolder}
        disabled={disabled}
        className="w-full sm:w-auto"
      >
        <FolderIcon className="h-4 w-4" />
        Pilih Folder Penyimpanan
      </Button>
    </div>
  );
}

/* ---------- Status transfer ---------- */

export type StatusKey = "ongoing" | "done" | "failed" | "cancelled";

export interface StatusMeta {
  key: StatusKey;
  label: string;
  tone: BadgeTone;
}

export function getStatusMeta(status: string): StatusMeta {
  const s = status.toLowerCase();
  if (
    s.includes("fail") ||
    s.includes("error") ||
    s.includes("gagal")
  ) {
    return { key: "failed", label: "Gagal", tone: "claySolid" };
  }
  if (s.includes("cancel") || s.includes("batal")) {
    return { key: "cancelled", label: "Dibatalkan", tone: "neutral" };
  }
  if (
    s.includes("complet") ||
    s.includes("done") ||
    s.includes("success") ||
    s.includes("selesai")
  ) {
    return { key: "done", label: "Selesai", tone: "sage" };
  }
  return { key: "ongoing", label: "Berlangsung", tone: "clay" };
}

/** Arah transfer dari backend bisa beragam penulisannya; normalisasi di sini. */
export function isReceiveDirection(direction: string): boolean {
  const d = direction.toLowerCase();
  return (
    d.includes("receiv") ||
    d === "in" ||
    d.includes("incoming") ||
    d.includes("download") ||
    d.includes("masuk")
  );
}

/* ---------- Pemformatan ---------- */

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string" && err.trim() !== "") return err;
  return "Terjadi kesalahan yang tidak terduga. Silakan coba lagi.";
}

/** Timestamp backend bisa dalam detik atau milidetik; deteksi dari besarnya nilai. */
export function toDate(ts: number): Date {
  const ms = ts < 100_000_000_000 ? ts * 1000 : ts;
  return new Date(ms);
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text =
    unit === 0 ? `${Math.round(value)}` : value.toFixed(value >= 10 ? 1 : 2);
  return `${text} ${units[unit]}`;
}

export function formatDateTime(ts: number | null | undefined): string {
  if (ts === null || ts === undefined || ts <= 0) return "-";
  return toDate(ts).toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatRelativeSeen(ts: number): string {
  if (!ts || ts <= 0) return "belum diketahui";
  const diffMs = Date.now() - toDate(ts).getTime();
  if (diffMs < 0) return "baru saja";
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "baru saja";
  if (minutes < 60) return `${minutes} menit lalu`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} jam lalu`;
  return formatDateTime(ts);
}

export function fileNameFromPath(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.length > 0 ? (parts[parts.length - 1] ?? path) : path;
}

export function dirFromPath(path: string): string {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx >= 0 ? path.slice(0, idx) : "";
}

export function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  const separator = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  const trimmedDir = dir.replace(/[\\/]+$/, "");
  if (!trimmedDir) return `${separator}${name}`;
  return `${trimmedDir}${separator}${name}`;
}
