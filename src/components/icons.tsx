import logoUrl from "../assets/logo.svg";

export interface IconProps {
  className?: string;
}

function baseProps(className: string | undefined) {
  return {
    className,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
}

/** Logo aplikasi: lingkaran gradien biru dengan pesawat kertas putih
 *  (berkas `src/assets/logo.svg`; kanvasnya portrait sehingga pemanggil
 *  menampilkan dalam kotak persegi dengan `object-cover`). */
export function LogoIcon({ className }: IconProps) {
  return (
    <img
      src={logoUrl}
      alt=""
      aria-hidden
      draggable={false}
      className={`${className ?? ""} object-cover select-none`}
    />
  );
}

/** Panah kembali (navigasi mobile). */
export function BackIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="m12 19-7-7 7-7" />
      <path d="M19 12H5" />
    </svg>
  );
}

export function SendIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="m22 2-7 20-4-9-9-4Z" />
      <path d="M22 2 11 13" />
    </svg>
  );
}

/** Ikon bagikan (share) untuk membagikan APK aplikasi. */
export function ShareIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <circle cx="18" cy="5" r="3" />
      <circle cx="6" cy="12" r="3" />
      <circle cx="18" cy="19" r="3" />
      <path d="m8.59 13.51 6.83 3.98" />
      <path d="m15.41 6.51-6.82 3.98" />
    </svg>
  );
}

export function ReceiveIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m7 10 5 5 5-5" />
      <path d="M12 15V3" />
    </svg>
  );
}

export function ShieldIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

export function HistoryIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 2" />
    </svg>
  );
}

export function SettingsIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M4 21v-7" />
      <path d="M4 10V3" />
      <path d="M12 21v-9" />
      <path d="M12 8V3" />
      <path d="M20 21v-5" />
      <path d="M20 12V3" />
      <path d="M2 14h4" />
      <path d="M10 8h4" />
      <path d="M18 16h4" />
    </svg>
  );
}

export function FolderIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </svg>
  );
}

export function FileIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </svg>
  );
}

export function TrashIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}

export function XIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

export function CheckIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export function SearchIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

export function MonitorIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8" />
      <path d="M12 17v4" />
    </svg>
  );
}

export function PlusIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </svg>
  );
}

export function RefreshIcon({ className }: IconProps) {
  return (
    <svg {...baseProps(className)}>
      <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

/* ---------- Ikon tipe berkas ---------- */

export type FileTypeKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "document"
  | "spreadsheet"
  | "presentation"
  | "archive"
  | "apk"
  | "code"
  | "other";

const EXTENSION_TO_KIND: Record<string, FileTypeKind> = {
  jpg: "image",
  jpeg: "image",
  png: "image",
  gif: "image",
  webp: "image",
  heic: "image",
  svg: "image",
  mp4: "video",
  mkv: "video",
  mov: "video",
  avi: "video",
  webm: "video",
  mp3: "audio",
  wav: "audio",
  m4a: "audio",
  flac: "audio",
  ogg: "audio",
  pdf: "pdf",
  doc: "document",
  docx: "document",
  rtf: "document",
  txt: "document",
  md: "document",
  xls: "spreadsheet",
  xlsx: "spreadsheet",
  csv: "spreadsheet",
  ppt: "presentation",
  pptx: "presentation",
  zip: "archive",
  rar: "archive",
  "7z": "archive",
  tar: "archive",
  gz: "archive",
  apk: "apk",
  xapk: "apk",
  js: "code",
  ts: "code",
  tsx: "code",
  json: "code",
  html: "code",
  css: "code",
  rs: "code",
  kt: "code",
  java: "code",
  py: "code",
  sh: "code",
};

/** Tentukan kategori ikon dari ekstensi nama berkas. */
export function fileTypeKind(fileName: string): FileTypeKind {
  const base = fileName.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "other";
  const ext = base.slice(dot + 1).toLowerCase();
  return EXTENSION_TO_KIND[ext] ?? "other";
}

const FILE_TYPE_STYLES: Record<FileTypeKind, string> = {
  image: "bg-sage-100 text-sage-700",
  video: "bg-clay-100 text-clay-700",
  audio: "bg-[#f1e7f6] text-[#76578f]",
  pdf: "bg-[#fbe7e2] text-[#b04a33]",
  document: "bg-[#e8eef5] text-[#4a6278]",
  spreadsheet: "bg-[#e2f2e7] text-[#2e7a4e]",
  presentation: "bg-[#faeed8] text-[#a06c42]",
  archive: "bg-[#efe9dd] text-[#6b4731]",
  apk: "bg-[#dff3ee] text-[#237a66]",
  code: "bg-[#e4e8f4] text-[#4c5c99]",
  other: "bg-sage-50 text-sage-700",
};

function FileTypeGlyph({ kind }: { kind: FileTypeKind }) {
  switch (kind) {
    case "image":
      return (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="m21 16-5-5-8 8" />
        </>
      );
    case "video":
      return (
        <>
          <rect x="3" y="5" width="18" height="14" rx="3" />
          <path d="m10 9 5 3-5 3Z" fill="currentColor" />
        </>
      );
    case "audio":
      return (
        <>
          <path d="M9 18V5l10-2v13" />
          <circle cx="6.5" cy="18" r="2.5" />
          <circle cx="16.5" cy="16" r="2.5" />
        </>
      );
    case "pdf":
      return (
        <>
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <path d="M14 2v4a2 2 0 0 0 2 2h4" />
          <text
            x="12"
            y="18.5"
            textAnchor="middle"
            fontSize="6.5"
            fontWeight="700"
            fill="currentColor"
            stroke="none"
          >
            PDF
          </text>
        </>
      );
    case "document":
      return (
        <>
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <path d="M14 2v4a2 2 0 0 0 2 2h4" />
          <path d="M8 13h8" />
          <path d="M8 17h6" />
        </>
      );
    case "spreadsheet":
      return (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 10h18" />
          <path d="M3 15h18" />
          <path d="M9 4v16" />
        </>
      );
    case "presentation":
      return (
        <>
          <rect x="3" y="4" width="18" height="12" rx="2" />
          <path d="M12 16v4" />
          <path d="M8 21h8" />
          <path d="m8 12 3-3 2 2 3-4" />
        </>
      );
    case "archive":
      return (
        <>
          <path d="M4 8h16v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z" />
          <path d="M3 4h18v4H3Z" />
          <path d="M10 12h4" />
        </>
      );
    case "apk":
      return (
        <>
          <path d="M6 15a6 6 0 0 1 12 0Z" />
          <path d="M9 9.7 7.5 6.5" />
          <path d="m15 9.7 1.5-3.2" />
          <circle cx="9.5" cy="12.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="14.5" cy="12.5" r="1" fill="currentColor" stroke="none" />
        </>
      );
    case "code":
      return (
        <>
          <path d="m8 8-4 4 4 4" />
          <path d="m16 8 4 4-4 4" />
          <path d="m13.5 5-3 14" />
        </>
      );
    default:
      return (
        <>
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <path d="M14 2v4a2 2 0 0 0 2 2h4" />
        </>
      );
  }
}

/**
 * Ikon tipe berkas berwarna dalam kotak rounded, dipilih dari ekstensi nama
 * berkas. `className` mengatur ukuran kotak (default h-9 w-9).
 */
export function FileTypeIcon({
  fileName,
  className,
}: {
  fileName: string;
  className?: string;
}) {
  const kind = fileTypeKind(fileName);
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center rounded-xl ${FILE_TYPE_STYLES[kind]} ${className ?? "h-9 w-9"}`}
    >
      <svg {...baseProps("h-1/2 w-1/2")}>
        <FileTypeGlyph kind={kind} />
      </svg>
    </span>
  );
}
