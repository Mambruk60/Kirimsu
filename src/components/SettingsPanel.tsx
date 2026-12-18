import { useEffect, useState } from "react";
import type { AppInfo, Config } from "../types";
import { AVATAR_OPTIONS, Avatar, normalizeAvatar } from "./Avatar";
import { MonitorIcon } from "./icons";
import {
  Button,
  Card,
  Field,
  SavePathEditor,
  Toggle,
  errorMessage,
  inputClass,
} from "./ui";

export interface SettingsPanelProps {
  config: Config | null;
  appInfo: AppInfo | null;
  onSaveConfig: (config: Config) => Promise<void>;
  /** Satu tombol folder penyimpanan: pilihan langsung jadi default. */
  onPickSaveFolder: () => void;
  pickingFolder: boolean;
  onToggleReceive: (on: boolean) => void;
  receiverBusy: boolean;
  /** Status penerima yang sebenarnya (bisa dinyalakan implisit oleh fitur lain). */
  receiverOn: boolean;
  /** Android: minta ulang izin aplikasi lewat bridge Kotlin. */
  onRequestPermissions?: () => void;
  /** Pesan galat saat konfigurasi gagal termuat, bila ada. */
  loadError: string | null;
  onRetryConfig: () => void;
}

export function SettingsPanel({
  config,
  appInfo,
  onSaveConfig,
  onPickSaveFolder,
  pickingFolder,
  onToggleReceive,
  receiverBusy,
  receiverOn,
  onRequestPermissions,
  loadError,
  onRetryConfig,
}: SettingsPanelProps) {
  const [userName, setUserName] = useState("");
  const [draftAvatar, setDraftAvatar] = useState(1);
  const [copied, setCopied] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** Isi nama/bahasa sekali saat konfigurasi pertama termuat, agar ketikan
   * yang belum disimpan tidak tertimpa saat avatar/folder disimpan. */
  const [profileInitialized, setProfileInitialized] = useState(false);

  const isAndroid =
    typeof navigator !== "undefined" && navigator.userAgent.includes("Android");

  useEffect(() => {
    if (config && !profileInitialized) {
      setUserName(config.userName);
      setDraftAvatar(normalizeAvatar(config.avatar));
      setProfileInitialized(true);
    }
  }, [config, profileInitialized]);

  async function handleSave() {
    if (!config) return;
    const trimmed = userName.trim();
    if (!trimmed) {
      setLocalError("Nama perangkat tidak boleh kosong.");
      return;
    }
    setLocalError(null);
    setSaving(true);
    try {
      await onSaveConfig({
        ...config,
        userName: trimmed,
        avatar: normalizeAvatar(draftAvatar),
      });
    } catch (err) {
      setLocalError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  if (!config) {
    return loadError ? (
      <Card className="p-4 sm:p-6">
        <p className="text-center text-sm font-semibold text-ink">
          Pengaturan belum termuat
        </p>
        <p className="mt-1.5 text-center text-sm leading-relaxed break-words text-clay-700">
          {loadError}
        </p>
        <Button onClick={onRetryConfig} className="mx-auto mt-4">
          Coba Lagi
        </Button>
      </Card>
    ) : (
      <Card className="p-4 sm:p-6">
        <p className="flex items-center justify-center gap-2.5 text-center text-sm text-ink/60">
          <span
            aria-hidden="true"
            className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-sage-300 border-t-sage-600"
          />
          Memuat pengaturan perangkat…
        </p>
      </Card>
    );
  }

  const currentAvatar = normalizeAvatar(config.avatar);
  const isDirty =
    userName.trim() !== config.userName || draftAvatar !== currentAvatar;

  const machineId = config.machineId;

  async function copyMachineId() {
    try {
      await navigator.clipboard.writeText(machineId);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* Papan klip tidak tersedia; abaikan. */
    }
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-bold tracking-tight text-ink md:text-2xl">
          Pengaturan
        </h1>
        <p className="mt-1 hidden max-w-xl text-sm leading-relaxed text-ink/60 sm:block">
          Atur profil perangkat ini, folder penyimpanan berkas yang diterima,
          dan penerimaan berkas.
        </p>
      </header>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        <Card className="p-4 sm:p-6">
          <h2 className="text-base font-bold text-ink">Profil Perangkat</h2>

          <div className="mt-4 space-y-5">
            <Field
              label="Nama Perangkat"
              hint="Nama ini terlihat oleh perangkat lain saat Anda mengirim berkas."
            >
              <input
                className={inputClass}
                value={userName}
                onChange={(event) => setUserName(event.target.value)}
                placeholder="Contoh: Laptop Saya"
                autoComplete="off"
              />
              {localError ? (
                <p className="mt-1.5 text-xs font-medium text-clay-700">
                  {localError}
                </p>
              ) : null}
            </Field>

            <Field
              label="Avatar Profil"
              hint="Ketuk untuk memilih. Avatar ini tampil di aplikasi dan terlihat oleh perangkat lain."
            >
              <div className="flex flex-wrap gap-3 pt-1">
                {AVATAR_OPTIONS.map((option) => {
                  const selected = option.id === draftAvatar;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setDraftAvatar(option.id)}
                      aria-pressed={selected}
                      aria-label={`Pilih avatar ${option.label}`}
                      className="flex flex-col items-center gap-1.5 disabled:opacity-60"
                    >
                      <span
                        className={`rounded-full transition ${
                          selected
                            ? "ring-2 ring-sage-600 ring-offset-2 ring-offset-white"
                            : "ring-1 ring-sage-100 hover:ring-sage-300"
                        }`}
                      >
                        <Avatar
                          variant={option.id}
                          className="block h-12 w-12"
                        />
                      </span>
                      <span
                        className={`text-[11px] ${
                          selected
                            ? "font-bold text-sage-700"
                            : "font-medium text-ink/55"
                        }`}
                      >
                        {option.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </Field>

          </div>

          <Button
            loading={saving}
            disabled={!isDirty || saving}
            onClick={() => {
              void handleSave();
            }}
            className="mt-5 w-full"
          >
            Simpan Profil
          </Button>
        </Card>

        <Card className="p-4 sm:p-6">
          <h2 className="text-base font-bold text-ink">
            Penyimpanan &amp; Penerimaan
          </h2>

          <div className="mt-4 space-y-4">
            <Field
              label="Folder Penyimpanan"
              hint={
                isAndroid
                  ? "Folder default di Download penyimpanan internal. Tekan tombol untuk membuka pengaturan izin akses semua file bila perlu — folder yang tampil adalah folder penyimpanan aktif dan berkas dapat dilihat lewat aplikasi File."
                  : "Tekan tombol, pilih folder — pilihan langsung menjadi folder penyimpanan default. Tidak ada langkah menyimpan terpisah."
              }
            >
              <SavePathEditor
                currentPath={config.savePath}
                onPickFolder={onPickSaveFolder}
                pickingFolder={pickingFolder}
              />
              {isAndroid ? (
                <button
                  type="button"
                  onClick={onRequestPermissions}
                  disabled={!onRequestPermissions}
                  className="mt-2 rounded-full border border-sage-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-sage-700 transition hover:border-sage-300 hover:bg-sage-50 disabled:opacity-50"
                >
                  Izin Aplikasi
                </button>
              ) : null}
            </Field>

            <div className="flex items-start justify-between gap-4 rounded-2xl bg-cream px-4 py-3.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-ink">
                  Aktifkan Server Penerima
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-ink/55">
                  Saat aktif, perangkat ini siap menerima berkas dari perangkat
                  lain di jaringan lokal.
                </p>
              </div>
              <Toggle
                label="Aktifkan server penerima"
                checked={receiverOn}
                disabled={receiverBusy}
                onChange={onToggleReceive}
              />
            </div>
          </div>
        </Card>
      </div>

      <Card className="p-4 sm:p-6">
        <div className="flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-xl bg-sage-50 text-sage-700">
            <MonitorIcon className="h-5 w-5" />
          </span>
          <h2 className="text-base font-bold text-ink">Tentang Aplikasi</h2>
        </div>
        <div className="mt-4 flex flex-col gap-1 border-b border-sage-50 pb-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <span className="text-sm font-medium text-ink/60">
            Versi aplikasi
          </span>
          <span className="text-sm font-medium text-ink sm:text-right">
            {appInfo?.version ?? "Memuat…"}
          </span>
        </div>
        <div className="mt-4 flex flex-col gap-1 border-b border-sage-50 pb-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <span className="text-sm font-medium text-ink/60">ID Mesin</span>
          <span className="flex min-w-0 items-start gap-2 sm:max-w-[60%] sm:justify-end">
            <span
              className="font-mono text-xs break-all text-ink"
              title={config.machineId}
            >
              {config.machineId}
            </span>
            <button
              type="button"
              onClick={() => void copyMachineId()}
              className="shrink-0 rounded-full border border-sage-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-sage-700 transition hover:bg-sage-50"
            >
              {copied ? "Tersalin" : "Salin"}
            </button>
          </span>
        </div>
        <p className="mt-4 text-xs leading-relaxed text-ink/50">
          Kirimsu bekerja sepenuhnya di jaringan lokal: tanpa internet,
          tanpa kuota, tanpa pairing. Tidak ada berkas yang diunggah ke
          cloud dan tidak ada telemetri.
        </p>
        <p className="mt-3 border-t border-sage-50 pt-3 text-xs font-semibold text-ink/60">
          Hak cipta © 2026 Naonao
        </p>
      </Card>
    </div>
  );
}
