import { useEffect, useRef, useState } from "react";
import type { AppInfo, Config } from "../types";
import { AVATAR_OPTIONS, Avatar, normalizeAvatar } from "./Avatar";
import { MonitorIcon, XIcon } from "./icons";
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
  loadError,
  onRetryConfig,
}: SettingsPanelProps) {
  const [userName, setUserName] = useState("");
  const [draftAvatar, setDraftAvatar] = useState(1);
  const [localError, setLocalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const avatarTriggerRef = useRef<HTMLButtonElement | null>(null);
  const selectedAvatarRef = useRef<HTMLButtonElement | null>(null);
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

  function closeAvatarPicker() {
    setAvatarPickerOpen(false);
    avatarTriggerRef.current?.focus();
  }

  useEffect(() => {
    if (!avatarPickerOpen) return;
    selectedAvatarRef.current?.focus();
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setAvatarPickerOpen(false);
        avatarTriggerRef.current?.focus();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [avatarPickerOpen]);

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
  const selectedAvatar =
    AVATAR_OPTIONS.find((option) => option.id === draftAvatar) ??
    AVATAR_OPTIONS[0];

  return (
    <>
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

            <div className="mt-4 flex items-center gap-3">
              <button
                ref={avatarTriggerRef}
                type="button"
                onClick={() => setAvatarPickerOpen(true)}
                aria-label={`Ubah avatar (saat ini ${selectedAvatar.label})`}
                aria-haspopup="dialog"
                aria-expanded={avatarPickerOpen}
                title="Ganti avatar"
                className="group relative shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-sage-500 focus-visible:ring-offset-2"
              >
                <Avatar variant={draftAvatar} className="block h-12 w-12" />
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -bottom-0.5 grid h-5 w-5 place-items-center rounded-full border-2 border-white bg-sage-600 text-white shadow-sm"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-2.5 w-2.5"
                  >
                    <path d="M12 20h9" />
                    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
                  </svg>
                </span>
              </button>
              <div className="min-w-0 flex-1">
                <label htmlFor="device-name-input" className="sr-only">
                  Nama perangkat
                </label>
                <input
                  id="device-name-input"
                  className={inputClass}
                  value={userName}
                  onChange={(event) => {
                    setUserName(event.target.value);
                    if (localError) setLocalError(null);
                  }}
                  placeholder="Nama perangkat"
                  autoComplete="off"
                />
              </div>
            </div>
            {localError ? (
              <p
                role="alert"
                className="mt-2 text-xs font-medium text-clay-700"
              >
                {localError}
              </p>
            ) : null}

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
                    ? "Berkas diterima tersimpan di folder ini."
                    : "Pilih folder untuk menyimpan berkas yang diterima."
                }
              >
                <SavePathEditor
                  currentPath={config.savePath}
                  onPickFolder={onPickSaveFolder}
                  pickingFolder={pickingFolder}
                />
              </Field>

              <div className="flex items-center justify-between gap-4 rounded-2xl bg-cream px-4 py-2">
                <p className="text-sm font-semibold text-ink">Server Penerima</p>
                <Toggle
                  label="Server Penerima"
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
          <p className="mt-4 text-xs leading-relaxed text-ink/50">
            Kirimsu bekerja sepenuhnya di jaringan lokal: tanpa internet, tanpa
            kuota, tanpa pairing. Tidak ada berkas yang diunggah ke cloud dan
            tidak ada telemetri.
          </p>
          <p className="mt-3 border-t border-sage-50 pt-3 text-xs font-semibold text-ink/60">
            Hak cipta © 2026 Naonao
          </p>
        </Card>
      </div>

      {avatarPickerOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4 backdrop-blur-sm"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeAvatarPicker();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="avatar-picker-title"
            className="w-full max-w-sm rounded-3xl border border-sage-100 bg-white p-5 shadow-lift"
          >
            <div className="flex items-center justify-between gap-3">
              <h2
                id="avatar-picker-title"
                className="text-base font-bold text-ink"
              >
                Pilih Avatar
              </h2>
              <button
                type="button"
                onClick={closeAvatarPicker}
                aria-label="Tutup pemilih avatar"
                title="Tutup"
                className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl text-ink/55 transition hover:bg-sage-50 hover:text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-sage-500"
              >
                <XIcon className="h-5 w-5" />
              </button>
            </div>
            <div
              role="group"
              aria-label="Pilihan avatar"
              className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5"
            >
              {AVATAR_OPTIONS.map((option) => {
                const selected = option.id === draftAvatar;
                return (
                  <button
                    key={option.id}
                    ref={selected ? selectedAvatarRef : undefined}
                    type="button"
                    onClick={() => {
                      setDraftAvatar(option.id);
                      closeAvatarPicker();
                    }}
                    aria-pressed={selected}
                    aria-label={`Pilih avatar ${option.label}`}
                    className="flex min-h-11 flex-col items-center gap-1.5 rounded-2xl p-2 transition hover:bg-sage-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sage-500"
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
          </div>
        </div>
      ) : null}
    </>
  );
}
