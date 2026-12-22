import type { BadgeTone, StatusKey, StatusMeta } from "../components/ui";
import type { ChatTargetStatus } from "../types";

/** Status transfer kanonik di UI (satu-satunya parser string backend). */
export type TransferStatus =
  | "queued"
  | "sending"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * Normalisasi status mentah dari backend (atau event) ke status kanonik.
 * Backend memakai "active" untuk transfer berjalan; UI memetakannya ke
 * "sending". Nilai tak dikenal dianggap masih berjalan.
 */
export function normalizeTransferStatus(raw: string): TransferStatus {
  const s = (raw ?? "").toLowerCase();
  if (s.includes("queued")) return "queued";
  if (s.includes("fail") || s.includes("error") || s.includes("gagal")) {
    return "failed";
  }
  if (s.includes("cancel") || s.includes("batal")) return "cancelled";
  if (
    s.includes("complet") ||
    s.includes("done") ||
    s.includes("success") ||
    s.includes("selesai")
  ) {
    return "completed";
  }
  if (
    s.includes("active") ||
    s.includes("pending") ||
    s.includes("sending") ||
    s.includes("berjalan") ||
    s.includes("ongoing")
  ) {
    return "sending";
  }
  return "sending";
}

/** Metadata tampilan badge untuk status transfer kanonik. */
export function getTransferStatusMeta(status: TransferStatus): StatusMeta {
  switch (status) {
    case "completed":
      return { key: "done", label: "Selesai", tone: "sage" };
    case "failed":
      return { key: "failed", label: "Gagal", tone: "claySolid" };
    case "cancelled":
      return { key: "cancelled", label: "Dibatalkan", tone: "neutral" };
    case "queued":
    case "sending":
    default:
      return { key: "ongoing", label: "Berlangsung", tone: "clay" };
  }
}

/** Status transfer kanonik → status target bubble chat. */
export function toTargetStatus(status: TransferStatus): ChatTargetStatus {
  if (status === "completed") return "done";
  if (status === "failed" || status === "cancelled") return "failed";
  return "sending";
}

/** Key tampilan status (kompatibel dengan StatusKey di ui). */
export type TransferStatusKey = StatusKey;

/** Tone badge (kompatibel dengan BadgeTone di ui). */
export type TransferStatusTone = BadgeTone;
