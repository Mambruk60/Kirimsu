import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { AVATAR_OPTIONS, Avatar, normalizeAvatar } from "./Avatar";
import { XIcon } from "./icons";
import { Button, errorMessage } from "./ui";

export interface OnboardingProfileProps {
  initialName: string;
  initialAvatar: number;
  /** Simpan nama + avatar ke konfigurasi; melempar error bila gagal. */
  onSave: (name: string, avatar: number) => Promise<void>;
}

/**
 * Onboarding profil sekali saat pertama kali: pilih avatar besar (ketuk
 * untuk membuka pemilih 5 avatar), isi nama perangkat, lalu mulai.
 */
export function OnboardingProfile({
  initialName,
  initialAvatar,
  onSave,
}: OnboardingProfileProps) {
  const [name, setName] = useState(initialName);
  const [avatar, setAvatar] = useState(() => normalizeAvatar(initialAvatar));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!pickerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPickerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pickerOpen]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Nama perangkat tidak boleh kosong.");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSave(trimmed, normalizeAvatar(avatar));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-[100dvh] w-full items-center justify-center overflow-y-auto bg-cream px-5 py-8 font-sans text-ink">
      <div className="onboarding-card-in w-full max-w-sm rounded-3xl border border-sage-100 bg-white p-6 shadow-soft sm:p-7">
        <header className="text-center">
          <h1 className="text-xl font-bold tracking-tight text-ink">
            Kenalan dulu, yuk
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-ink/55">
            Pilih avatar dan isi nama perangkat agar mudah dikenali perangkat
            lain di sekitar.
          </p>
        </header>

        <div className="mt-6 flex flex-col items-center">
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            aria-label="Ganti avatar profil"
            aria-haspopup="dialog"
            aria-expanded={pickerOpen}
            className="group relative rounded-full transition active:scale-[0.97]"
          >
            <span className="block rounded-full ring-4 ring-sage-100 transition group-hover:ring-sage-200">
              <Avatar variant={avatar} className="block h-28 w-28" />
            </span>
            <span className="absolute right-0 bottom-0 grid h-9 w-9 place-items-center rounded-full border-2 border-white bg-sage-600 text-xs font-bold text-white shadow-soft">
              ✎
            </span>
          </button>
          <p className="mt-2.5 text-[11px] font-medium text-ink/45">
            Ketuk avatar untuk mengganti
          </p>
        </div>

        <form className="mt-6 space-y-4" onSubmit={(event) => void handleSubmit(event)}>
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-ink">
              Nama perangkat
            </span>
            <input
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                if (error) setError(null);
              }}
              maxLength={40}
              autoComplete="off"
              autoFocus
              placeholder="Contoh: Laptop Saya"
              className="min-h-11 w-full rounded-2xl border border-sage-200 bg-white px-4 py-2.5 text-[16px] text-ink placeholder:text-ink/35 outline-none transition focus:border-sage-400 focus:ring-4 focus:ring-sage-100"
            />
            <span className="mt-1.5 block text-xs leading-relaxed text-ink/50">
              Nama ini terlihat oleh perangkat lain saat Anda mengirim berkas.
            </span>
          </label>

          {error ? (
            <p
              role="alert"
              className="rounded-xl border border-clay-200 bg-clay-50 px-3 py-2 text-xs leading-snug font-medium text-clay-800"
            >
              {error}
            </p>
          ) : null}

          <Button
            type="submit"
            loading={saving}
            disabled={saving || name.trim().length === 0}
            className="w-full"
          >
            Simpan &amp; Mulai
          </Button>
        </form>
      </div>

      {pickerOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/30 p-4 backdrop-blur-sm sm:items-center"
          role="presentation"
          onClick={() => setPickerOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Pilih avatar"
            className="avatar-picker-in w-full max-w-xs rounded-3xl border border-sage-100 bg-white p-4 shadow-lift"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 px-1">
              <p className="text-sm font-bold text-ink">Pilih avatar</p>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                aria-label="Tutup pemilih avatar"
                className="grid h-9 w-9 place-items-center rounded-full text-ink/50 transition hover:bg-sage-50 hover:text-ink"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 grid grid-cols-5 gap-2">
              {AVATAR_OPTIONS.map((option) => {
                const selected = option.id === avatar;
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => {
                      setAvatar(option.id);
                      setPickerOpen(false);
                    }}
                    aria-label={`Pilih avatar ${option.label}`}
                    aria-pressed={selected}
                    className="flex flex-col items-center gap-1 rounded-2xl p-1 transition hover:bg-sage-50"
                  >
                    <span
                      className={`block rounded-full transition ${
                        selected
                          ? "ring-2 ring-sage-600 ring-offset-2"
                          : "ring-1 ring-sage-100"
                      }`}
                    >
                      <Avatar
                        variant={option.id}
                        className="block h-11 w-11"
                      />
                    </span>
                    <span className="text-[10px] font-medium text-ink/55">
                      {option.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
