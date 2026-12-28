"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Activity01Icon,
  AlertCircleIcon,
  ArrowRight01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  CommandIcon,
  CpuIcon,
  DashboardSquare01Icon,
  Menu01Icon,
  RefreshIcon,
  ShieldEnergyIcon,
  SidebarLeft01Icon,
  Tick02Icon,
  UserCircleIcon,
} from "@hugeicons/core-free-icons";
import {
  controller,
  type HubState,
  type InputSource,
  type NocaController,
  type SessionItem,
} from "@/lib/brainhub";
import { UserCursor } from "@/components/react-bits/user-cursor";

const cx = (...c: (string | false | null | undefined)[]) =>
  c.filter(Boolean).join(" ");

// React Bits Pro App UI design tokens (WCAG AA/AAA high-contrast tuned)
const topBarCls = "border-b border-neutral-900/10 bg-white";
const sidebarSurface = "border-e border-neutral-900/10 bg-white";
const panel =
  "relative flex min-w-0 flex-col overflow-hidden rounded-[var(--rb-r-lg,10px)] border border-neutral-900/12 bg-neutral-50 text-neutral-900";
const panelBody =
  "mx-1 mb-1 flex min-w-0 flex-col overflow-hidden rounded-[var(--rb-r-sm,6px)] border border-neutral-900/10 bg-white";
const primaryButton =
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap select-none transition-[color,background-color,border-color,box-shadow,outline-color,scale,filter] duration-[120ms] ease-[cubic-bezier(0.2,0,0,1)] active:scale-[0.98] disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 bg-[linear-gradient(180deg,color-mix(in_oklab,var(--rb-accent,oklch(20.5%_0_0))_84%,white),color-mix(in_oklab,var(--rb-accent,oklch(20.5%_0_0))_94%,black))] text-[var(--rb-accent-fg,oklch(100%_0_0))] shadow-[inset_0_2px_0_-1px_rgb(255_255_255/0.2),inset_0_-2px_0_-1px_rgb(0_0_0/0.3),inset_0_0_0_1px_color-mix(in_oklab,var(--rb-accent,oklch(20.5%_0_0))_88%,black),0_1px_1px_rgb(0_0_0/0.22),0_2px_5px_-2px_rgb(0_0_0/0.3)] hover:not-disabled:brightness-110 disabled:opacity-45 disabled:shadow-none";
const secondaryButton =
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap select-none transition-[color,background-color,border-color,box-shadow,outline-color,scale,filter] duration-[120ms] ease-[cubic-bezier(0.2,0,0,1)] active:scale-[0.98] disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 border border-neutral-900/15 bg-white text-neutral-900 shadow-[0_1px_2px_-1px_rgb(0_0_0/0.1)] hover:not-disabled:border-neutral-900/35 hover:not-disabled:bg-neutral-50 disabled:border-neutral-900/10 disabled:text-neutral-500 disabled:shadow-none";
const ghostButton =
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center whitespace-nowrap select-none transition-[background-color,color,scale] duration-[120ms] active:scale-[0.98] disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 bg-transparent text-neutral-700 hover:not-disabled:bg-neutral-900/6 hover:not-disabled:text-neutral-900";
const navItemCls =
  "flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[var(--rb-r-sm,6px)] px-2.5 text-start text-[13.5px]/[18px] font-medium text-neutral-700 transition-[background-color,color] duration-[120ms] hover:bg-neutral-900/6 hover:text-neutral-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-neutral-900";
const inkSlot =
  "inline-flex h-5 min-w-5 shrink-0 items-center justify-center whitespace-nowrap rounded-[var(--rb-r-xs,4px)] border border-neutral-900/20 bg-neutral-100 px-1.5 font-mono text-[11px]/[14px] font-semibold tabular-nums text-neutral-900";
const inkSlotPrimary =
  "inline-flex h-5 min-w-5 shrink-0 items-center justify-center whitespace-nowrap rounded-[var(--rb-r-xs,4px)] border border-white/30 bg-white/15 px-1.5 font-mono text-[11px]/[14px] font-semibold tabular-nums text-white";
const runningArc =
  "inline-block size-2.5 shrink-0 rounded-full border-[1.5px] border-current border-t-transparent animate-spin motion-reduce:animate-none";

const ORIGINAL_HELP =
  "Beri netral di antara dua pilihan. Saat pratinjau terbuka, pilih Konfirmasi untuk mengirim atau Kembali untuk membatalkan.";

const JOURNEY_STEPS = [
  {
    id: "neutral",
    title: "Beri netral",
    subtitle: "Tekan S untuk membuka kunci kontrol",
  },
  {
    id: "choose",
    title: "Pilih aksi",
    subtitle: "Geser A, aktifkan pilihan dengan D",
  },
  {
    id: "confirm",
    title: "Pratinjau & konfirmasi",
    subtitle: "Tinjau detail perintah sebelum dikirim",
  },
  {
    id: "review",
    title: "Pantau & setujui",
    subtitle: "Baca diff, review, dan terima hasil",
  },
] as const;

type NavSection = "console" | "monitor" | "journal";

function getJourneyIndex(s: HubState | null, session: SessionItem | undefined): number {
  if (!s || !session) return 0;
  if (s.pending) return 2;
  if (
    session.status === "berjalan" ||
    session.status === "menunggu izin" ||
    session.revision > 0 ||
    session.role === "reviewer" ||
    s.patch
  ) {
    return 3;
  }
  return s.armed ? 1 : 0;
}

function getDisplayNote(s: HubState | null, noteOverride: string | null): {
  text: string;
  tone: "ready" | "wait" | "error";
} {
  if (noteOverride) {
    const isErr = noteOverride.includes("terputus");
    return { text: noteOverride, tone: isErr ? "error" : "wait" };
  }
  if (!s) return { text: "Menyambungkan ke server lokal…", tone: "wait" };
  if (s.stream?.recording) {
    const names: Record<string, string> = {
      select: "Pilih",
      next: "Berikutnya",
      neutral: "Netral",
    };
    return {
      text: `Kalibrasi per orang ${s.stream.recording.trial}/${s.stream.recording.total} · lihat ${names[s.stream.recording.cue] || s.stream.recording.cue}. Esc membatalkan.`,
      tone: "wait",
    };
  }
  if (s.unresolved === "reconnect") {
    return {
      text: "Status sesi belum terverifikasi. Coba Sambung ulang.",
      tone: "error",
    };
  }
  if (s.inflight) {
    return {
      text: "Perintah dikirim, menunggu hasil AO…",
      tone: "wait",
    };
  }
  if (s.unresolved) {
    return {
      text: "Hasil AO belum diketahui. Pengiriman dibekukan untuk mencegah tugas ganda. Pilih Sambung ulang untuk mencocokkan status di AO.",
      tone: "error",
    };
  }
  if (s.offline) {
    return { text: s.note, tone: "error" };
  }
  return { text: s.note, tone: s.armed ? "ready" : "wait" };
}

function SidebarContent({
  state,
  collapsed,
  activeNav,
  onNavigate,
  onToggleCollapse,
  onCloseMobile,
}: {
  state: HubState | null;
  collapsed: boolean;
  activeNav: NavSection;
  onNavigate: (section: NavSection) => void;
  onToggleCollapse?: () => void;
  onCloseMobile?: () => void;
}) {
  const sessions = state?.sessions ?? [];
  const modeLabel = state?.codex
    ? "AGENT ORCHESTRATOR · CODEX TERSEDIA"
    : state?.ao_lab
      ? "AGENT ORCHESTRATOR · ACP TIRUAN"
      : "SIMULATOR · TIM LOKAL";
  const syncLabel = state?.ao_lab
    ? state.offline
      ? "Menyambungkan ulang…"
      : "SSE · " + (state.ao_cursor ?? "menunggu event")
    : "Simulasi lokal";

  const navLinks: {
    id: NavSection;
    label: string;
    icon: typeof DashboardSquare01Icon;
  }[] = [
    { id: "console", label: "Kendali agent", icon: DashboardSquare01Icon },
    { id: "monitor", label: "Monitor sinyal", icon: CpuIcon },
    { id: "journal", label: "Jurnal tindakan", icon: Clock01Icon },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Zone 1: Brand & Sidebar Collapse Control */}
      <div
        className={cx(
          "flex h-14 shrink-0 items-center border-b border-neutral-900/10",
          collapsed ? "justify-center px-2" : "justify-between gap-2 px-3.5",
        )}
      >
        {!collapsed && (
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-[var(--rb-r-sm,6px)] bg-[var(--rb-accent,oklch(20.5%_0_0))] text-[var(--rb-accent-fg,oklch(100%_0_0))]"
            >
              <HugeiconsIcon icon={Activity01Icon} size={17} strokeWidth={2} />
            </span>
            <div className="min-w-0">
              <div className="truncate text-[14px]/[17px] font-semibold tracking-[-0.015em] text-neutral-900">
                b&apos;OS
              </div>
              <div className="truncate text-[11.5px]/[15px] text-neutral-600">
                Brain Operating System
              </div>
            </div>
          </div>
        )}

        {onCloseMobile ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Tutup sidebar"
            className={cx(ghostButton, "size-11 rounded-[var(--rb-r-sm,6px)]")}
          >
            <HugeiconsIcon icon={Cancel01Icon} size={18} />
          </button>
        ) : (
          onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label={collapsed ? "Perluas sidebar" : "Ciutkan sidebar"}
              aria-expanded={!collapsed}
              title={collapsed ? "Perluas sidebar" : "Ciutkan sidebar"}
              className={cx(ghostButton, "size-11 rounded-[var(--rb-r-sm,6px)]")}
            >
              <HugeiconsIcon icon={SidebarLeft01Icon} size={18} />
            </button>
          )
        )}
      </div>

      {/* Zone 2 & 3: Scrollable Primary Nav + Project Sessions */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3">
        <nav aria-label="Menu utama" className="flex flex-col gap-1">
          {!collapsed && (
            <div className="px-2.5 pb-1 text-[11px]/[16px] font-semibold tracking-[0.05em] text-neutral-600 uppercase">
              Ruang kerja
            </div>
          )}
          {navLinks.map((item) => {
            const isActive = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                aria-current={isActive ? "page" : undefined}
                title={collapsed ? item.label : undefined}
                className={cx(
                  navItemCls,
                  collapsed && "justify-center px-0",
                  isActive && "bg-neutral-900/8 font-semibold text-neutral-900",
                )}
              >
                <HugeiconsIcon
                  icon={item.icon}
                  size={17}
                  className="shrink-0"
                />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </button>
            );
          })}
        </nav>

        <div className="my-3 border-t border-neutral-900/8" />

        {/* Project Sessions Group */}
        <div>
          {!collapsed && (
            <div className="flex items-center justify-between px-2.5 pb-1.5">
              <span className="text-[11px]/[16px] font-semibold tracking-[0.05em] text-neutral-600 uppercase">
                Sesi proyek
              </span>
              <span
                id="count"
                className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-neutral-900/8 px-1.5 font-mono text-[11px] font-semibold tabular-nums text-neutral-800"
              >
                {sessions.length}
              </span>
            </div>
          )}

          <ol id="sessions" className="flex flex-col gap-1">
            {sessions.map((item) => {
              const active = item.id === state?.selected;
              const src = sessions.find((o) => o.id === item.source);
              const stale =
                item.role === "reviewer" &&
                src &&
                src.revision !== item.source_revision;
              const subText =
                item.status +
                (stale ? " · review lama" : "") +
                (item.accepted ? " · disetujui" : "");
              return (
                <li
                  key={item.id}
                  title={collapsed ? `${item.title} (${subText})` : undefined}
                  className={cx(
                    "flex rounded-[var(--rb-r-sm,6px)] border transition-colors",
                    collapsed
                      ? "h-10 items-center justify-center px-0"
                      : "flex-col gap-0.5 px-2.5 py-2 text-[13px]/[18px]",
                    active
                      ? "border-neutral-900/15 bg-neutral-900/7 font-semibold text-neutral-900"
                      : "border-transparent text-neutral-700 hover:bg-neutral-900/4",
                  )}
                  aria-current={active ? "true" : undefined}
                >
                  {collapsed ? (
                    <span className="relative inline-flex items-center justify-center">
                      <HugeiconsIcon icon={UserCircleIcon} size={18} />
                      {item.status === "berjalan" && (
                        <span className="absolute -end-1 -top-1 size-2 rounded-full bg-sky-600" />
                      )}
                    </span>
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate">{item.title}</span>
                        {item.status === "berjalan" && (
                          <span
                            aria-hidden="true"
                            className={cx(runningArc, "text-sky-700")}
                          />
                        )}
                        {item.accepted && (
                          <HugeiconsIcon
                            icon={CheckmarkCircle02Icon}
                            size={14}
                            className="shrink-0 text-emerald-700"
                          />
                        )}
                      </div>
                      <small className="font-mono text-[11px]/[15px] text-neutral-600">
                        {subText}
                      </small>
                    </>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      {/* Zone 4: Pinned System Footer */}
      <div className="shrink-0 border-t border-neutral-900/10 p-2.5">
        {collapsed ? (
          <div className="flex flex-col items-center gap-1.5">
            <span
              id="sync"
              title={`Sinkronisasi AO: ${syncLabel}`}
              className="inline-flex size-8 items-center justify-center rounded-full bg-emerald-50 text-emerald-800"
            >
              <HugeiconsIcon icon={Activity01Icon} size={15} />
            </span>
            <span id="mode" className="sr-only">
              {modeLabel}
            </span>
          </div>
        ) : (
          <div className="rounded-[var(--rb-r-sm,6px)] border border-neutral-900/10 bg-neutral-50 px-3 py-2.5">
            <div className="text-[10.5px]/[14px] font-semibold tracking-[0.06em] text-neutral-600 uppercase">
              Sinkronisasi AO
            </div>
            <p
              id="sync"
              className="mt-1 font-mono text-[12px]/[16px] font-semibold text-emerald-800"
            >
              {syncLabel}
            </p>
            <p
              id="mode"
              className="mt-1 truncate font-mono text-[10.5px]/[14px] text-neutral-600"
            >
              {modeLabel}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export default function BrainApp() {
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [activeNav, setActiveNav] = useState<NavSection>("console");

  useEffect(() => {
    controller.init();
  }, []);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileNavOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileNavOpen]);

  const handleNavigate = (section: NavSection) => {
    setActiveNav(section);
    setMobileNavOpen(false);
    if (section === "monitor" && snap.source === "intent") {
      controller.setSource("stream");
    }
    const targetId =
      section === "console"
        ? "section-console"
        : section === "monitor"
          ? "section-decoder"
          : "section-journal";
    setTimeout(() => {
      document
        .getElementById(targetId)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 30);
  };

  const s = snap.state;
  const session = s?.sessions.find((item) => item.id === s.selected);
  const sourceSession = session
    ? s?.sessions.find((other) => other.id === session.source)
    : undefined;

  const contextParts: string[] = [];
  if (session?.worker) contextParts.push(session.worker);
  if (session?.revision) {
    contextParts.push(
      "Patch r" + session.revision,
      session.test_result ||
        (session.role === "codex"
          ? "Laporan agent"
          : "Tes kode belum dijalankan"),
    );
  }
  if (session?.role === "reviewer" && sourceSession) {
    contextParts.push(sourceSession.title + " · r" + session.source_revision);
    if (sourceSession.revision !== session.source_revision) {
      contextParts.push("Review lama");
    }
  }
  if (session?.status === "menunggu izin") {
    contextParts.push("Izin baca ledger.py");
  }

  const briefText =
    session?.finding ||
    (session?.role === "reviewer"
      ? "Tinjau patch r" + session.source_revision + " dari builder asal."
      : s?.brief || "Memuat brief tugas…");

  const statusText = session
    ? session.accepted
      ? "disetujui"
      : session.status
    : "memuat";

  const isStreaming = snap.source === "stream" || snap.source === "bioamp";
  const showDecoder = snap.source !== "intent";
  const activeNocaController: NocaController =
    s?.noca_controller ||
    (s?.noca?.cursor?.controller as NocaController | undefined) ||
    "computer";
  const nocaCursor = s?.noca?.cursor;
  const agentCursorLeft = nocaCursor
    ? `${Math.min(94, Math.max(2, nocaCursor.x * 100)).toFixed(1)}%`
    : "50%";
  const agentCursorTop = nocaCursor
    ? `${Math.min(92, Math.max(4, nocaCursor.y * 100)).toFixed(1)}%`
    : "50%";
  const controlsDisabled =
    snap.busy ||
    !snap.online ||
    Boolean(s?.unresolved) ||
    Boolean(s?.offline) ||
    snap.paused;

  const activeJourneyIdx = getJourneyIndex(s, session);
  const note = getDisplayNote(s, snap.noteOverride);

  const scores = s?.stream?.scores || s?.scores || {};
  const nextScore = scores.next;
  const selectScore = scores.select;
  const profile = s?.calibration;

  const metricsText = profile
    ? `${profile.correct}/${profile.total}${
        profile.source === "personal"
          ? " percobaan benar pada uji silang per orang · ambang "
          : " jendela uji sintetis benar · ambang "
      }${profile.threshold.toFixed(2)} · margin ${profile.margin.toFixed(2)}`
    : s?.decoder?.name === "universal-brain"
      ? "Belum dikalibrasi. Jalankan Kalibrasi sintetis untuk melatih probe linear Universal Brain."
      : "30 jendela latih dan 24 jendela uji sintetis.";

  const focusNames: Record<string, string> = {
    select: "Pilih",
    next: "Berikutnya",
    neutral: "Netral",
  };

  return (
    <UserCursor
      name="Anda · EEG"
      color="#15803d"
      textColor="#ffffff"
      fullScreen
      hideNativeCursor={false}
      trigger="hover"
      size={22}
    >
      <div className="flex h-dvh w-full overflow-hidden bg-neutral-50 text-neutral-900">
        {/* Agent Cursor Overlay (NVIDIA NOCA) */}
        {nocaCursor?.active && (
          <div
            id="agent-cursor-overlay"
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-40 overflow-hidden"
          >
            <div
              className="absolute flex items-start gap-1.5 transition-[left,top] duration-500 ease-out"
              style={{ left: agentCursorLeft, top: agentCursorTop }}
            >
              <svg
                width={22}
                height={22}
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
                className="shrink-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.28)]"
              >
                <path
                  d="M5.2 3.4c-.7-.3-1.5.4-1.2 1.1l5.7 14.8c.3.8 1.5.8 1.8 0l2.4-6 6-2.4c.8-.3.8-1.5 0-1.8L5.2 3.4Z"
                  fill="#0369a1"
                  stroke="#ffffff"
                  strokeWidth={1.8}
                  strokeLinejoin="round"
                />
              </svg>
              <div className="mt-3 flex flex-col gap-0.5 rounded-lg border border-white/80 bg-[#0369a1] px-2.5 py-1 text-white shadow-md">
                <span className="font-mono text-[11px]/[14px] font-semibold whitespace-nowrap">
                  Agent · NOCA ({nocaCursor.controller || activeNocaController})
                </span>
                {nocaCursor.action && (
                  <span className="max-w-[220px] truncate text-[11px]/[14px] text-sky-50">
                    {nocaCursor.action}
                  </span>
                )}
              </div>
            </div>
          </div>
        )}
      {/* Persistent Desktop/Tablet Sidebar (visible from md: 768px+, collapsible rail) */}
      <aside
        aria-label="Navigasi sidebar"
        className={cx(
          sidebarSurface,
          "hidden shrink-0 transition-[width] duration-200 md:flex md:flex-col",
          sidebarCollapsed ? "w-[64px]" : "w-[252px]",
        )}
      >
        <SidebarContent
          state={s}
          collapsed={sidebarCollapsed}
          activeNav={activeNav}
          onNavigate={handleNavigate}
          onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        />
      </aside>

      {/* Mobile Slide-Over Sidebar Drawer (zero inline styles for strict CSP) */}
      {mobileNavOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigasi sidebar"
          className="fixed inset-0 z-50 flex md:hidden"
        >
          <button
            type="button"
            aria-label="Tutup overlay sidebar"
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 bg-neutral-900/35"
          />
          <div className="relative z-10 flex h-full w-[272px] max-w-[85vw] flex-col bg-white shadow-xl">
            <SidebarContent
              state={s}
              collapsed={false}
              activeNav={activeNav}
              onNavigate={handleNavigate}
              onCloseMobile={() => setMobileNavOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Bar */}
        <header
          className={cx(
            topBarCls,
            "flex h-14 shrink-0 items-center justify-between gap-3 px-4 lg:px-6",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Buka navigasi sidebar"
              className={cx(
                ghostButton,
                "size-11 rounded-[var(--rb-r-sm,6px)] md:hidden",
              )}
            >
              <HugeiconsIcon icon={Menu01Icon} size={19} />
            </button>

            <nav
              aria-label="Breadcrumb"
              className="flex min-w-0 items-center gap-2 text-[13.5px]/[18px]"
            >
              <span className="hidden truncate text-neutral-600 sm:inline">
                Kendali tim agent
              </span>
              <span
                aria-hidden="true"
                className="hidden text-neutral-400 sm:inline"
              >
                /
              </span>
              <span className="truncate font-semibold text-neutral-900">
                {session?.title || "Memuat sesi…"}
              </span>
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            <label className="flex items-center gap-2">
              <span className="hidden text-[12.5px] font-medium text-neutral-600 lg:inline">
                Sumber input
              </span>
              <select
                id="source"
                value={snap.source}
                disabled={snap.busy}
                onChange={(e) => {
                  e.currentTarget.blur();
                  controller.setSource(e.target.value as InputSource);
                }}
                className="h-11 rounded-[var(--rb-r-sm,6px)] border border-neutral-900/15 bg-white px-3 py-0 text-[13px] leading-none font-medium text-neutral-900 shadow-[0_1px_2px_-1px_rgb(0_0_0/0.08)] outline-none transition-colors hover:border-neutral-900/35 focus-visible:border-neutral-900 disabled:opacity-50"
              >
                <option value="intent">Intent simulasi</option>
                <option value="samples">
                  {s?.decoder?.name === "universal-brain"
                    ? "Sampel sintetis · UBM"
                    : "Sampel sintetis · CCA"}
                </option>
                <option value="stream">Streaming sintetis · 250 Hz</option>
                <option value="bioamp">BioAmp EXG Pill · 250 Hz</option>
              </select>
            </label>

            <span
              id="connection"
              role="status"
              className={cx(
                "inline-flex h-8 items-center rounded-full border px-3 font-mono text-[11.5px]/[14px] font-semibold whitespace-nowrap",
                snap.online
                  ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                  : "border-rose-300 bg-rose-50 text-rose-900",
              )}
            >
              {snap.online ? "● Terhubung lokal" : "○ Kontrol terputus"}
            </span>
          </div>
        </header>

        {/* Scrollable Workspace */}
        <main className="min-h-0 flex-1 overflow-y-auto px-4 py-5 lg:px-6">
          <div className="mx-auto flex max-w-[1120px] flex-col gap-4">
            {/* 1. Live User Journey Stepper (React Bits Agent Plan pattern) */}
            <section className={panel} aria-label="Alur kendali">
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <div className="flex items-center gap-2 text-[12.5px]/[16px] font-semibold text-neutral-800">
                  <HugeiconsIcon icon={CommandIcon} size={15} />
                  <span>Alur kendali BCI · 2 pilihan + netral</span>
                </div>
                <span className="font-mono text-[11.5px]/[16px] font-medium tabular-nums text-neutral-600">
                  Tahap {activeJourneyIdx + 1} / {JOURNEY_STEPS.length}
                </span>
              </div>
              <div className={panelBody}>
                <div className="h-1 w-full bg-neutral-900/8">
                  <div
                    className={cx(
                      "h-full bg-neutral-900 transition-[width] duration-200",
                      activeJourneyIdx === 0
                        ? "w-1/4"
                        : activeJourneyIdx === 1
                          ? "w-2/4"
                          : activeJourneyIdx === 2
                            ? "w-3/4"
                            : "w-full",
                    )}
                  />
                </div>
                <ol className="grid grid-cols-1 divide-y divide-neutral-900/8 sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
                  {JOURNEY_STEPS.map((step, idx) => {
                    const isDone = idx < activeJourneyIdx;
                    const isCurrent = idx === activeJourneyIdx;
                    return (
                      <li
                        key={step.id}
                        className={cx(
                          "flex items-center gap-2.5 px-3.5 py-3 transition-colors",
                          isCurrent && "bg-neutral-900/[0.03]",
                        )}
                      >
                        <span
                          className={cx(
                            "grid size-6 shrink-0 place-items-center rounded-[var(--rb-r-sm,6px)] border font-mono text-[11.5px] font-semibold tabular-nums",
                            isDone
                              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                              : isCurrent
                                ? "border-neutral-900 bg-neutral-900 text-white"
                                : "border-neutral-900/15 bg-white text-neutral-600",
                          )}
                        >
                          {isDone ? (
                            <HugeiconsIcon
                              icon={Tick02Icon}
                              size={13}
                              strokeWidth={2.2}
                            />
                          ) : (
                            idx + 1
                          )}
                        </span>
                        <div className="min-w-0">
                          <div
                            className={cx(
                              "truncate text-[13px]/[17px] font-semibold",
                              isCurrent ? "text-neutral-900" : "text-neutral-700",
                            )}
                          >
                            {step.title}
                          </div>
                          <div className="truncate text-[11.5px]/[15px] text-neutral-600">
                            {step.subtitle}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            </section>

            {/* 2. Main 2-Column App Grid */}
            <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
              {/* Left/Center: Session Control Console */}
              <section id="section-console" className={panel}>
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-[11px]/[14px] font-semibold tracking-[0.06em] text-neutral-600 uppercase">
                      Sesi terpilih
                    </div>
                    <h1
                      id="title"
                      className="mt-0.5 text-[21px]/[26px] font-semibold tracking-[-0.02em] text-neutral-900"
                    >
                      {session?.title || "Memuat sesi…"}
                    </h1>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      id="status"
                      className={cx(
                        "inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 font-mono text-[11px] font-semibold uppercase",
                        statusText === "berjalan"
                          ? "border-sky-300 bg-sky-50 text-sky-900"
                          : statusText === "menunggu izin"
                            ? "border-amber-300 bg-amber-50 text-amber-900"
                            : statusText === "dihentikan"
                              ? "border-rose-300 bg-rose-50 text-rose-900"
                              : "border-emerald-300 bg-emerald-50 text-emerald-900",
                      )}
                    >
                      {statusText === "berjalan" && (
                        <span aria-hidden="true" className={runningArc} />
                      )}
                      {statusText}
                    </span>
                  </div>
                </div>

                <div className={cx(panelBody, "p-4 sm:p-5")}>
                  {/* Brief & Revision Context */}
                  <div className="rounded-[var(--rb-r-sm,6px)] border border-neutral-900/10 bg-neutral-50 px-3.5 py-3">
                    <p
                      id="brief"
                      className="text-[14px]/[21px] whitespace-pre-wrap text-neutral-800 [overflow-wrap:anywhere]"
                    >
                      {briefText}
                    </p>
                    <p
                      id="revision"
                      className={cx(
                        "font-mono text-[12px]/[17px] text-sky-900 [overflow-wrap:anywhere]",
                        contextParts.length > 0 &&
                          "mt-2 border-t border-neutral-900/10 pt-2",
                      )}
                    >
                      {contextParts.join("  /  ")}
                    </p>
                  </div>

                  {/* Human-in-the-loop Approval Gate */}
                  <div
                    id="preview"
                    hidden={!s?.pending}
                    className="mt-4 overflow-hidden rounded-[var(--rb-r-md,8px)] border border-amber-300 bg-amber-50"
                  >
                    <div className="flex items-center gap-2 border-b border-amber-300/80 bg-amber-100/70 px-3.5 py-2 text-amber-950">
                      <HugeiconsIcon icon={ShieldEnergyIcon} size={15} />
                      <span className="font-mono text-[11px] font-semibold tracking-[0.05em] uppercase">
                        Pratinjau perintah · Konfirmasi diperlukan
                      </span>
                    </div>
                    <p
                      id="detail"
                      className="px-3.5 py-3 text-[13.5px]/[20px] text-neutral-900"
                    >
                      {s?.pending?.detail || ""}
                    </p>
                  </div>

                  {/* Diff Viewer */}
                  <pre
                    id="diff"
                    hidden={!s?.diff}
                    className="mt-4 max-h-72 overflow-y-auto rounded-[var(--rb-r-md,8px)] border border-neutral-800 bg-neutral-950 p-3.5 font-mono text-[12px]/[18px] whitespace-pre-wrap text-emerald-200 [overflow-wrap:anywhere]"
                  >
                    {s?.diff || ""}
                  </pre>

                  {/* Action Menu */}
                  <div className="mt-5">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h2
                        id="menu-title"
                        className="text-[12px]/[16px] font-semibold tracking-[0.04em] text-neutral-700 uppercase"
                      >
                        {s?.picker
                          ? "Pilih sesi tujuan"
                          : s?.pending
                            ? "Keputusan"
                            : "Menu sesi"}
                      </h2>
                      <span
                        className={cx(
                          "inline-flex h-6 items-center rounded-full border px-2.5 font-mono text-[11px] font-semibold",
                          s?.unresolved || s?.offline
                            ? "border-rose-300 bg-rose-50 text-rose-900"
                            : s?.armed
                              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                              : "border-amber-300 bg-amber-50 text-amber-900",
                        )}
                      >
                        {s?.unresolved || s?.offline
                          ? "Terkunci"
                          : s?.armed
                            ? "Siap pilih (D)"
                            : "Perlu netral (S)"}
                      </span>
                    </div>

                    <ol id="menu" className="flex flex-col gap-1.5">
                      {(s?.menu ?? []).map((m, i) => {
                        const isCursor = i === s?.cursor;
                        const label =
                          s?.codex && m.id === "delegate"
                            ? "Delegasikan brief · simulasi"
                            : m.label;
                        return (
                          <li
                            key={m.id}
                            className={cx(
                              "flex min-h-11 items-center justify-between gap-3 rounded-[var(--rb-r-sm,6px)] border px-3 py-2 text-[14px]/[18px] transition-colors",
                              isCursor
                                ? "border-neutral-900/25 bg-neutral-900/[0.05] font-semibold text-neutral-900"
                                : "border-neutral-900/10 bg-white text-neutral-700",
                            )}
                            aria-current={isCursor ? "true" : undefined}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <HugeiconsIcon
                                icon={ArrowRight01Icon}
                                size={14}
                                className={cx(
                                  "shrink-0 transition-opacity",
                                  isCursor ? "opacity-100" : "opacity-0",
                                )}
                              />
                              <span className="truncate">{label}</span>
                            </div>
                            {isCursor && (
                              <span className="font-mono text-[11.5px] font-medium text-neutral-600">
                                {s?.armed ? "Tekan D" : "Tekan S dulu"}
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </div>

                  {/* Live Guidance Banner */}
                  <div
                    id="note"
                    role="status"
                    className={cx(
                      "mt-4 flex min-h-11 items-center gap-2.5 rounded-[var(--rb-r-sm,6px)] border px-3.5 py-2.5 text-[13.5px]/[19px] font-medium",
                      note.tone === "ready"
                        ? "border-emerald-300 bg-emerald-50 text-emerald-950"
                        : note.tone === "error"
                          ? "border-rose-300 bg-rose-50 text-rose-950"
                          : "border-amber-300 bg-amber-50 text-amber-950",
                    )}
                  >
                    <HugeiconsIcon
                      icon={
                        note.tone === "ready"
                          ? CheckmarkCircle02Icon
                          : AlertCircleIcon
                      }
                      size={16}
                      className="shrink-0"
                    />
                    <span>{note.text}</span>
                  </div>

                  {/* Streaming Progress & Stimulus Visual */}
                  <section
                    id="stream-controls"
                    hidden={!isStreaming}
                    className="mt-4 rounded-[var(--rb-r-sm,6px)] border border-neutral-900/10 bg-neutral-50 p-3"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[12px]/[16px] text-neutral-700">
                      <span id="focus">
                        {focusNames[s?.stream?.focus || ""] || "Menunggu"}
                      </span>
                      <span id="packet">
                        {(s?.stream?.samples ?? 0) + " sampel"}
                      </span>
                    </div>
                    <progress
                      max={1}
                      id="window"
                      value={s?.stream?.fill ?? 0}
                      className="mt-2 block h-2 w-full overflow-hidden rounded-full accent-neutral-900"
                    />
                    <div
                      id="visual"
                      hidden={!snap.visualOpen}
                      className="mt-3 flex items-center justify-evenly rounded-[var(--rb-r-sm,6px)] bg-neutral-950 px-3 py-3 font-mono text-[12px] text-neutral-100"
                    >
                      <span>13 Hz</span>
                      <canvas width={54} height={54} id="left" />
                      <canvas width={54} height={54} id="right" />
                      <span>15 Hz</span>
                    </div>
                  </section>

                  {/* Primary 3-Button BCI Control Bar (48px tap targets) */}
                  <div
                    className={cx(
                      "targets mt-4 grid grid-cols-3 gap-2.5",
                      !s?.armed && "release",
                    )}
                  >
                    {(
                      [
                        { signal: "next", key: "A", label: "Berikutnya" },
                        { signal: "select", key: "D", label: "Pilih" },
                        { signal: "neutral", key: "S", label: "Netral" },
                      ] as const
                    ).map((btn) => {
                      const isPrimary =
                        (s?.armed && btn.signal === "select") ||
                        (!s?.armed && btn.signal === "neutral");
                      return (
                        <button
                          key={btn.signal}
                          type="button"
                          data-signal={btn.signal}
                          disabled={controlsDisabled}
                          onPointerDown={(e) => {
                            if (controller.streaming() && !snap.paused) {
                              e.currentTarget.setPointerCapture(e.pointerId);
                              controller.setFocus(btn.signal);
                            }
                          }}
                          onLostPointerCapture={() => controller.release()}
                          onClick={() => {
                            if (!controller.streaming()) {
                              controller.input(btn.signal);
                            }
                          }}
                          className={cx(
                            isPrimary ? primaryButton : secondaryButton,
                            "min-h-12 gap-2 rounded-[var(--rb-r-sm,6px)] px-2 text-[13.5px]/[16px] font-semibold touch-none sm:px-4",
                          )}
                        >
                          <kbd className={isPrimary ? inkSlotPrimary : inkSlot}>
                            {btn.key}
                          </kbd>
                          <span className="truncate">{btn.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <p
                    id="help"
                    className="mt-3 text-[13px]/[19px] text-neutral-600"
                  >
                    {snap.source === "bioamp"
                      ? "Streaming langsung dari BioAmp EXG Pill (250 Hz). Tahan fokus sekitar 2,2 detik atau gunakan tombol untuk uji kendali."
                      : isStreaming
                        ? "Tahan A atau D sekitar 2,2 detik. Lepaskan sampai netral terdeteksi sebelum memilih lagi. Sinyal berasal dari simulator."
                        : ORIGINAL_HELP}
                  </p>

                  {/* Progressive Disclosure Accordions (44px+ tap target summary) */}
                  <div className="mt-4 divide-y divide-neutral-900/10 border-t border-neutral-900/10">
                    <details
                      id="experiment"
                      hidden={!isStreaming}
                      onToggle={(e) => {
                        if (!(e.currentTarget as HTMLDetailsElement).open) {
                          controller.stopStimulus();
                        }
                      }}
                      className="text-[13.5px]"
                    >
                      <summary className="flex min-h-11 cursor-pointer items-center font-medium text-neutral-800 select-none hover:text-neutral-900">
                        Stimulus visual eksperimental
                      </summary>
                      <div className="pb-3 pt-1">
                        <p className="text-[13px]/[19px] text-neutral-600">
                          Dua titik berdenyut pada 13 dan 15 Hz selama maksimal
                          15 detik. Hindari bila sensitif terhadap kilatan.
                          Tekan Esc untuk berhenti.
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            id="stimulus"
                            type="button"
                            onClick={() => controller.toggleStimulus()}
                            className={cx(
                              secondaryButton,
                              "min-h-11 rounded-[var(--rb-r-sm,6px)] px-3.5 text-[13px] font-medium",
                            )}
                          >
                            {snap.visualOpen
                              ? "Hentikan stimulus"
                              : "Mulai stimulus"}
                          </button>
                          <button
                            id="rest"
                            type="button"
                            onClick={() => controller.toggleRest()}
                            className={cx(
                              secondaryButton,
                              "min-h-11 rounded-[var(--rb-r-sm,6px)] px-3.5 text-[13px] font-medium",
                            )}
                          >
                            {snap.paused ? "Lanjutkan" : "Jeda baca"}
                          </button>
                        </div>
                        <output
                          id="timing"
                          className="mt-2.5 block font-mono text-[12px] text-neutral-600"
                        >
                          {snap.timingText}
                        </output>
                      </div>
                    </details>

                    <details
                      id="troubleshoot"
                      open={snap.troubleshootOpen}
                      onToggle={(e) =>
                        controller.setTroubleshootOpen(
                          (e.currentTarget as HTMLDetailsElement).open,
                        )
                      }
                      className="text-[13.5px]"
                    >
                      <summary className="flex min-h-11 cursor-pointer items-center font-medium text-neutral-800 select-none hover:text-neutral-900">
                        Uji gangguan input &amp; pemulihan
                      </summary>
                      <div className="flex flex-wrap gap-2 pb-3 pt-1">
                        <button
                          id="fault"
                          type="button"
                          disabled={controlsDisabled}
                          onClick={() => controller.triggerFault()}
                          className={cx(
                            secondaryButton,
                            "min-h-11 rounded-[var(--rb-r-sm,6px)] px-3.5 text-[13px] font-medium",
                          )}
                        >
                          Sinyal buruk
                        </button>
                        <button
                          id="reconnect"
                          type="button"
                          onClick={() => controller.resume()}
                          className={cx(
                            secondaryButton,
                            "min-h-11 gap-1.5 rounded-[var(--rb-r-sm,6px)] px-3.5 text-[13px] font-medium",
                          )}
                        >
                          <HugeiconsIcon icon={RefreshIcon} size={15} />
                          <span>Sambung ulang</span>
                        </button>
                      </div>
                    </details>
                  </div>
                </div>
              </section>

              {/* Right Rail: Signal Monitor & Activity Journal */}
              <div className="flex min-w-0 flex-col gap-4">
                <section
                  id="section-decoder"
                  className={cx(panel, "decoder")}
                  hidden={!showDecoder}
                >
                  <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <HugeiconsIcon
                        icon={CpuIcon}
                        size={15}
                        className="shrink-0 text-neutral-700"
                      />
                      <h2
                        id="decoder-title"
                        className="truncate text-[13.5px]/[16px] font-semibold text-neutral-900"
                      >
                        {s?.decoder?.label || "Decoder CCA"}
                      </h2>
                    </div>
                  </div>
                  <div className={cx(panelBody, "p-3.5")}>
                    <p
                      id="decoder-meta"
                      className="font-mono text-[11.5px]/[16px] text-neutral-600"
                    >
                      {s?.decoder?.meta || "2 kanal · 250 Hz · 2 detik"}
                    </p>

                    <div id="monitor" hidden={!isStreaming} className="mt-3">
                      <canvas
                        width={480}
                        height={160}
                        id="scope"
                        aria-label="Dua kanal sinyal sintetis"
                        className="block w-full rounded-[var(--rb-r-sm,6px)] border border-neutral-800 bg-neutral-950"
                      />
                      <p
                        id="health"
                        className="mt-1.5 font-mono text-[11.5px]/[16px] text-neutral-600"
                      >
                        {(s?.stream?.dropped ?? 0) +
                          " gangguan · " +
                          (s?.stream?.candidate
                            ? "stabil"
                            : "mengumpulkan sampel")}
                      </p>
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-2.5">
                      <div>
                        <label className="flex items-center justify-between text-[12.5px]/[16px] text-neutral-700">
                          <span>Berikutnya · 13 Hz</span>
                          <output
                            id="next-score"
                            className="font-mono font-semibold tabular-nums text-neutral-900"
                          >
                            {nextScore !== undefined
                              ? nextScore.toFixed(3)
                              : "—"}
                          </output>
                        </label>
                        <meter
                          id="next-meter"
                          min={0}
                          max={1}
                          value={nextScore ?? 0}
                          className="mt-1 block h-2 w-full accent-neutral-900"
                        />
                      </div>

                      <div>
                        <label className="flex items-center justify-between text-[12.5px]/[16px] text-neutral-700">
                          <span>Pilih · 15 Hz</span>
                          <output
                            id="select-score"
                            className="font-mono font-semibold tabular-nums text-neutral-900"
                          >
                            {selectScore !== undefined
                              ? selectScore.toFixed(3)
                              : "—"}
                          </output>
                        </label>
                        <meter
                          id="select-meter"
                          min={0}
                          max={1}
                          value={selectScore ?? 0}
                          className="mt-1 block h-2 w-full accent-neutral-900"
                        />
                      </div>
                    </div>

                    <div
                      id="profile"
                      hidden={!isStreaming}
                      className="mt-3.5 border-t border-neutral-900/10 pt-3"
                    >
                      <div className="grid grid-cols-1 gap-2">
                        <button
                          id="calibrate"
                          type="button"
                          disabled={snap.busy || !snap.online}
                          onClick={() => controller.calibrate(false)}
                          className={cx(
                            primaryButton,
                            "min-h-11 w-full rounded-[var(--rb-r-sm,6px)] px-3 text-[13px] font-semibold",
                          )}
                        >
                          Kalibrasi sintetis
                        </button>
                        <button
                          id="personal"
                          type="button"
                          hidden={s?.decoder?.name !== "cca"}
                          disabled={snap.busy || !snap.online}
                          onClick={() => controller.calibrate(true)}
                          className={cx(
                            secondaryButton,
                            "min-h-11 w-full rounded-[var(--rb-r-sm,6px)] px-3 text-[13px] font-medium",
                          )}
                        >
                          Kalibrasi per orang
                        </button>
                      </div>
                      <p
                        id="metrics"
                        className="mt-2.5 text-[12.5px]/[18px] text-neutral-600"
                      >
                        {metricsText}
                      </p>
                    </div>
                  </div>
                </section>

                {/* Perangkat & Agent (BioAmp + NOCA) */}
                <section
                  id="section-devices"
                  aria-label="Perangkat dan Agent BioAmp serta NOCA"
                  className={panel}
                >
                  <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <HugeiconsIcon
                        icon={Activity01Icon}
                        size={15}
                        className="shrink-0 text-neutral-700"
                      />
                      <h2 className="truncate text-[13.5px]/[16px] font-semibold text-neutral-900">
                        Perangkat &amp; Agent
                      </h2>
                    </div>
                    <span className="font-mono text-[11px] font-semibold text-neutral-600">
                      BioAmp + NOCA
                    </span>
                  </div>

                  <div className={cx(panelBody, "divide-y divide-neutral-900/10")}>
                    {/* Legenda Kursor */}
                    <div className="p-3.5">
                      <div className="text-[11px]/[14px] font-semibold tracking-[0.05em] text-neutral-600 uppercase">
                        Legenda Kursor
                      </div>
                      <div className="mt-2 flex flex-col gap-1.5 text-[12.5px]/[17px]">
                        <div className="flex items-center gap-2 text-neutral-800">
                          <span
                            aria-hidden="true"
                            className="inline-block size-2.5 shrink-0 rounded-full bg-[#15803d]"
                          />
                          <span className="font-medium">
                            Kursor Anda (EEG · Hijau)
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-neutral-800">
                          <span
                            aria-hidden="true"
                            className="inline-block size-2.5 shrink-0 rounded-full bg-[#0369a1]"
                          />
                          <span className="font-medium">
                            Kursor Agent (NOCA · Biru)
                          </span>
                        </div>
                      </div>
                      <p className="mt-2 rounded-[var(--rb-r-xs,4px)] border border-neutral-900/10 bg-neutral-50 px-2.5 py-1.5 font-mono text-[11.5px]/[16px] text-neutral-700">
                        {nocaCursor?.active
                          ? `Aksi agent: ${nocaCursor.action || nocaCursor.label}`
                          : "Aksi agent: Siaga (menunggu tugas NOCA)"}
                      </p>
                    </div>

                    {/* BioAmp EXG Pill */}
                    <div className="p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px]/[16px] font-semibold text-neutral-900">
                          BioAmp EXG Pill
                        </span>
                        <span
                          className={cx(
                            "inline-flex h-5 items-center rounded-full border px-2 font-mono text-[10.5px] font-semibold",
                            s?.bioamp?.connected
                              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                              : "border-neutral-900/15 bg-neutral-100 text-neutral-700",
                          )}
                        >
                          {s?.bioamp?.connected
                            ? "Terhubung"
                            : s?.bioamp?.enabled
                              ? "Menunggu"
                              : "Simulasi"}
                        </span>
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11.5px]/[16px]">
                        <div>
                          <dt className="text-neutral-600">Port</dt>
                          <dd className="truncate font-semibold text-neutral-900">
                            {s?.bioamp?.port || "sim"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-neutral-600">Sampel</dt>
                          <dd className="font-semibold tabular-nums text-neutral-900">
                            {s?.bioamp?.samples ?? 0}
                          </dd>
                        </div>
                      </dl>
                      {s?.bioamp?.error && (
                        <p className="mt-2 text-[11.5px]/[16px] font-medium text-rose-800">
                          {s.bioamp.error}
                        </p>
                      )}
                    </div>

                    {/* NVIDIA NOCA */}
                    <div className="p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12.5px]/[16px] font-semibold text-neutral-900">
                          NVIDIA NOCA
                        </span>
                        <span
                          className={cx(
                            "inline-flex h-5 items-center rounded-full border px-2 font-mono text-[10.5px] font-semibold",
                            s?.noca?.installed
                              ? "border-sky-300 bg-sky-50 text-sky-900"
                              : "border-neutral-900/15 bg-neutral-100 text-neutral-700",
                          )}
                        >
                          {s?.noca?.installed ? "CLI aktif" : "Simulasi"}
                        </span>
                      </div>
                      <dl className="mt-2 grid grid-cols-1 gap-1 font-mono text-[11.5px]/[16px]">
                        <div className="flex items-center justify-between gap-2">
                          <dt className="text-neutral-600">Target</dt>
                          <dd className="truncate font-semibold text-neutral-900">
                            {s?.noca?.target || "local"}
                          </dd>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <dt className="text-neutral-600">Model</dt>
                          <dd className="truncate font-semibold text-neutral-900">
                            {s?.noca?.model || "ollama/lfm3-omni:latest"}
                          </dd>
                        </div>
                      </dl>

                      <div
                        role="group"
                        aria-label="Pilih kontroler NVIDIA NOCA"
                        className="mt-3 grid grid-cols-3 gap-1.5"
                      >
                        {(
                          [
                            { id: "computer", label: "Desktop" },
                            { id: "browser", label: "Browser" },
                            { id: "terminal", label: "Terminal" },
                          ] as const
                        ).map((ctrl) => {
                          const pressed = activeNocaController === ctrl.id;
                          return (
                            <button
                              key={ctrl.id}
                              type="button"
                              aria-pressed={pressed}
                              aria-label={`Kontroler NOCA ${ctrl.label}`}
                              disabled={snap.busy || !snap.online}
                              onClick={() =>
                                controller.setNocaController(ctrl.id)
                              }
                              className={cx(
                                pressed ? primaryButton : secondaryButton,
                                "min-h-11 rounded-[var(--rb-r-sm,6px)] px-2 text-[12px]/[15px] font-semibold",
                              )}
                            >
                              {ctrl.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </section>

                {/* Activity Journal */}
                <section id="section-journal" className={panel}>
                  <div className="flex items-center justify-between px-3.5 py-2.5">
                    <h2 className="text-[13.5px]/[16px] font-semibold text-neutral-900">
                      Jurnal tindakan
                    </h2>
                    <span className="font-mono text-[11.5px] font-semibold tabular-nums text-neutral-600">
                      {s?.history?.length ?? 0}
                    </span>
                  </div>
                  <div
                    className={cx(
                      panelBody,
                      "max-h-[420px] overflow-y-auto px-3.5 py-2",
                    )}
                  >
                    <ol id="history" className="divide-y divide-neutral-900/10">
                      {s?.history?.length ? (
                        [...s.history].reverse().map((entry, idx) => (
                          <li
                            key={`${idx}-${entry}`}
                            className="flex items-start gap-2.5 py-2.5 text-[13px]/[19px] text-neutral-800"
                          >
                            <span
                              aria-hidden="true"
                              className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-neutral-600"
                            >
                              <HugeiconsIcon icon={Tick02Icon} size={13} />
                            </span>
                            <span className="min-w-0 [overflow-wrap:anywhere]">
                              {entry}
                            </span>
                          </li>
                        ))
                      ) : (
                        <li className="py-4 text-center text-[13px]/[19px] text-neutral-600">
                          Belum ada tindakan.
                        </li>
                      )}
                    </ol>
                  </div>
                </section>
              </div>
            </div>
          </div>
        </main>
      </div>
    </div>
    </UserCursor>
  );
}
