import type { CSSProperties } from "react";
import { useId } from "react";

export interface AvatarOption {
  id: number;
  label: string;
  /** Warna gradasi awal/akhir untuk pemilih avatar. */
  from: string;
  to: string;
}

/** Lima avatar profil: cakram bulat bergradasi dengan sepasang mata saja. */
export const AVATAR_OPTIONS: AvatarOption[] = [
  { id: 1, label: "Tenang", from: "#B7D1AC", to: "#6E8F66" },
  { id: 2, label: "Ceria", from: "#F8CD9F", to: "#E08A5F" },
  { id: 3, label: "Ramah", from: "#F6DC9E", to: "#CF9F4E" },
  { id: 4, label: "Kantuk", from: "#A9D2CB", to: "#4E7E7A" },
  { id: 5, label: "Penasaran", from: "#D3B2E2", to: "#7A5C9E" },
];

/** Normalisasi nilai avatar dari backend/peer lama ke rentang 1–5. */
export function normalizeAvatar(value: number | null | undefined): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 5
    ? value
    : 1;
}

export interface AvatarProps {
  /** Nomor avatar 1–5; nilai lain dianggap 1 (Tenang). */
  variant?: number | null;
  className?: string;
  style?: CSSProperties;
}

/** Class animasi radar untuk varian avatar (1–5). */
export function avatarMotionClass(variant: number | null | undefined): string {
  return `avatar-motion-${normalizeAvatar(variant)}`;
}

/**
 * Avatar profil pengguna: lingkaran bergradasi pastel dengan dua mata.
 * Setiap varian berbeda warna dan ekspresi mata — tanpa mulut, tanpa badan,
 * bukan robot.
 */
export function Avatar({ variant, className, style }: AvatarProps) {
  const id = normalizeAvatar(variant ?? 1);
  const option = AVATAR_OPTIONS[id - 1] ?? AVATAR_OPTIONS[0];
  const gradientId = `avatar-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const eye = "#263020";

  return (
    <svg
      viewBox="0 0 64 64"
      className={className ?? "h-10 w-10 shrink-0"}
      style={style}
      role="img"
      aria-label={`Avatar ${option.label}`}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={option.from} />
          <stop offset="100%" stopColor={option.to} />
        </linearGradient>
      </defs>
      <circle cx="32" cy="32" r="30" fill={`url(#${gradientId})`} />
      <ellipse cx="22" cy="18" rx="14" ry="8" fill="#FFFFFF" opacity="0.16" />
      {id === 1 ? (
        <>
          <circle cx="24" cy="30" r="3.4" fill={eye} />
          <circle cx="40" cy="30" r="3.4" fill={eye} />
        </>
      ) : id === 2 ? (
        <>
          <path
            d="M19 31 Q24 25.5 29 31"
            fill="none"
            stroke={eye}
            strokeWidth="3.4"
            strokeLinecap="round"
          />
          <path
            d="M35 31 Q40 25.5 45 31"
            fill="none"
            stroke={eye}
            strokeWidth="3.4"
            strokeLinecap="round"
          />
        </>
      ) : id === 3 ? (
        <>
          <ellipse cx="24" cy="29" rx="3.2" ry="4.6" fill={eye} />
          <ellipse cx="40" cy="29" rx="3.2" ry="4.6" fill={eye} />
        </>
      ) : id === 4 ? (
        <>
          <path
            d="M18 31 H30"
            stroke={eye}
            strokeWidth="3.4"
            strokeLinecap="round"
          />
          <path
            d="M34 31 H46"
            stroke={eye}
            strokeWidth="3.4"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <circle cx="24" cy="30" r="4.8" fill="#FFFFFF" />
          <circle cx="40" cy="30" r="4.8" fill="#FFFFFF" />
          <circle cx="25.5" cy="30.5" r="2.7" fill={eye} />
          <circle cx="41.5" cy="30.5" r="2.7" fill={eye} />
        </>
      )}
    </svg>
  );
}
