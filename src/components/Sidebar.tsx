import type { ComponentType } from "react";
import type { NetworkInfo } from "../types";
import { Avatar } from "./Avatar";
import {
  HistoryIcon,
  LogoIcon,
  SendIcon,
  SettingsIcon,
  ShareIcon,
} from "./icons";
import type { IconProps } from "./icons";

export type TabId = "send" | "history" | "settings";

interface NavItem {
  id: TabId;
  label: string;
  desc: string;
  Icon: ComponentType<IconProps>;
}

const NAV_ITEMS: NavItem[] = [
  { id: "send", label: "Kirim", desc: "Kirim berkas ke perangkat lain", Icon: SendIcon },
  { id: "history", label: "Riwayat", desc: "Semua transfer sebelumnya", Icon: HistoryIcon },
];

export interface SidebarProps {
  activeTab: TabId;
  onChange: (tab: TabId) => void;
  network: NetworkInfo | null;
  userName: string;
  /** Avatar profil perangkat ini (1–5). */
  ownAvatar: number;
  discovering: boolean;
  receiverOn: boolean;
  receiverPort: number | null;
  /** Bagikan berkas APK aplikasi (opsional). */
  onShare?: () => void;
}

function StatusDot({ active }: { active: boolean }) {
  return (
    <span
      className={`h-2 w-2 shrink-0 rounded-full ${
        active ? "animate-pulse bg-sage-500" : "bg-ink/25"
      }`}
    />
  );
}

export function Sidebar({
  activeTab,
  onChange,
  network,
  userName,
  ownAvatar,
  discovering,
  receiverOn,
  receiverPort,
  onShare,
}: SidebarProps) {
  const localIp = network && network.ips.length > 0 ? network.ips[0] : null;
  const extraIpCount = network ? Math.max(0, network.ips.length - 1) : 0;
  const profileName = userName.trim() ? userName : "Saya";
  const hostnameText = network?.hostname.trim() ?? "";
  const networkLine = !network
    ? "Memuat…"
    : [
        hostnameText && hostnameText !== profileName ? hostnameText : null,
        localIp ?? "Alamat IP belum tersedia",
      ]
        .filter(Boolean)
        .join(" · ") +
      (localIp && extraIpCount > 0 ? ` (+${extraIpCount} lainnya)` : "");
  const settingsActive = activeTab === "settings";

  return (
    <aside className="hidden w-72 shrink-0 flex-col gap-6 overflow-y-auto border-r border-sage-100 bg-white p-5 md:flex">
      <div className="flex items-center gap-3 px-1">
        <div className="h-11 w-11 shrink-0">
          <LogoIcon className="h-11 w-11" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-lg font-bold tracking-tight text-ink">
            Kirimsu
          </p>
          <p className="text-xs leading-snug text-ink/55">
            Kirim file ke semua orang — tanpa internet
          </p>
        </div>
        {onShare ? (
          <button
            type="button"
            onClick={onShare}
            aria-label="Bagikan aplikasi Kirimsu"
            title="Bagikan aplikasi Kirimsu"
            className="-mr-2 grid h-11 w-11 shrink-0 place-items-center rounded-2xl text-ink/50 transition hover:bg-sage-50 hover:text-sage-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sage-500 active:bg-sage-100"
          >
            <ShareIcon className="h-5 w-5" />
          </button>
        ) : null}
      </div>

      <nav aria-label="Menu utama" className="space-y-1.5">
        {NAV_ITEMS.map((item) => {
          const active = item.id === activeTab;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChange(item.id)}
              aria-current={active ? "page" : undefined}
              className={`flex w-full items-center gap-3 rounded-2xl px-3.5 py-3 text-left transition ${
                active
                  ? "bg-sage-600 text-white shadow-soft"
                  : "text-ink/70 hover:bg-sage-50 hover:text-ink"
              }`}
            >
              <item.Icon className="h-5 w-5 shrink-0" />
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{item.label}</span>
                <span
                  className={`block truncate text-[11px] ${
                    active ? "text-white/75" : "text-ink/45"
                  }`}
                >
                  {item.desc}
                </span>
              </span>
            </button>
          );
        })}
      </nav>

      <div className="mt-auto">
        <button
          type="button"
          onClick={() => onChange("settings")}
          aria-label="Buka pengaturan"
          aria-current={settingsActive ? "page" : undefined}
          title={profileName}
          className={`block w-full rounded-2xl border p-3.5 text-left shadow-soft transition ${
            settingsActive
              ? "border-sage-300 bg-sage-50 ring-1 ring-sage-300"
              : "border-sage-100 bg-white hover:border-sage-200 hover:bg-sage-50"
          }`}
        >
          <span className="flex items-center gap-3">
            <Avatar variant={ownAvatar} className="h-10 w-10 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-ink">
                {profileName}
              </span>
              <span
                className="block truncate text-xs text-ink/60"
                title={hostnameText || undefined}
              >
                {networkLine}
              </span>
            </span>
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
              className="h-4 w-4 shrink-0 text-ink/35"
            >
              <path d="m9 18 6-6-6-6" />
            </svg>
          </span>
          <span className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-sage-100 pt-2.5 text-[11px] font-medium text-ink/70">
            <span className="flex items-center gap-1.5">
              <StatusDot active={discovering} />
              Penemuan: {discovering ? "aktif memindai" : "nonaktif"}
            </span>
            <span className="flex items-center gap-1.5">
              <StatusDot active={receiverOn} />
              Penerima:{" "}
              {receiverOn ? `aktif · port ${receiverPort ?? "-"}` : "nonaktif"}
            </span>
          </span>
        </button>
      </div>
    </aside>
  );
}

export interface MobileHeaderProps {
  receiverOn: boolean;
  activeTab: TabId;
  /** Bagikan berkas APK aplikasi (opsional). */
  onShare?: () => void;
}

export function MobileHeader({
  receiverOn,
  activeTab,
  onShare,
}: MobileHeaderProps) {
  const pageTitle =
    activeTab === "history"
      ? "Riwayat"
      : activeTab === "settings"
        ? "Pengaturan"
        : "Kirim";

  return (
    <header className="border-b border-sage-100 bg-white">
      <div className="flex h-16 items-center gap-1 px-2">
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <LogoIcon className="h-10 w-10 shrink-0" />
          <span className="min-w-0">
            <span className="block truncate text-sm leading-tight font-bold text-ink">
              Kirimsu
            </span>
            <span className="block truncate text-[10px] leading-tight text-ink/50">
              {activeTab !== "send"
                ? pageTitle
                : receiverOn
                  ? "Penerima aktif"
                  : "Penerima nonaktif"}
            </span>
          </span>
        </span>
        {onShare ? (
          <button
            type="button"
            onClick={onShare}
            aria-label="Bagikan aplikasi Kirimsu"
            title="Bagikan aplikasi Kirimsu"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl text-ink/60 transition hover:bg-sage-50 hover:text-sage-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sage-500 active:bg-sage-100"
          >
            <ShareIcon className="h-5 w-5" />
          </button>
        ) : null}

      </div>
    </header>
  );
}

const MOBILE_NAV_ITEMS: NavItem[] = [
  { id: "send", label: "Kirim", desc: "", Icon: SendIcon },
  { id: "history", label: "Riwayat", desc: "", Icon: HistoryIcon },
  { id: "settings", label: "Pengaturan", desc: "", Icon: SettingsIcon },
];

export interface MobileBottomNavProps {
  activeTab: TabId;
  onChange: (tab: TabId) => void;
}

/** Navigasi bawah mobile: Kirim, Riwayat, Pengaturan dalam bilah kompak. */
export function MobileBottomNav({
  activeTab,
  onChange,
}: MobileBottomNavProps) {
  return (
    <nav
      aria-label="Navigasi utama"
      className="border-t border-sage-100 bg-white md:hidden"
    >
      <div className="flex h-16 items-stretch gap-1 px-2 pb-1">
        {MOBILE_NAV_ITEMS.map((item) => {
          const active = item.id === activeTab;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChange(item.id)}
              aria-current={active ? "page" : undefined}
              className="flex min-h-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl transition active:bg-sage-50"
            >
              <span
                className={`rounded-full px-4 py-0.5 transition ${
                  active ? "bg-sage-100 text-sage-700" : "text-ink/50"
                }`}
              >
                <item.Icon className="h-5 w-5" />
              </span>
              <span
                className={`text-[11px] font-semibold ${
                  active ? "text-sage-800" : "text-ink/55"
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
