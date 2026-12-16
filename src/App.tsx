import {
  ArrowDownUp,
  ChevronRight,
  Compass,
  Layers,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  Radio,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CelestialArena3D,
  type AspectFilterMode,
  type ViewCoordinateMode,
} from './components/CelestialArena3D';
import { MarketBriefing, type IntelligenceTab } from './components/MarketBriefing';
import {
  TimelineController,
  type PlaybackSpeedDaysPerSec,
} from './components/TimelineController';
import {
  computeEphemerisSnapshot,
  computeUpcoming90DayRadar,
  getMacroInflectionBookmarks,
  type BodyId,
} from './lib/ephemeris';
import { translateSnapshotToMarketRegime } from './lib/marketRegime';

const MS_PER_DAY = 86_400_000;
const FIVE_YEARS_MS = 5 * 365.25 * MS_PER_DAY;

type WorkspaceTab = 'CONTROLS' | IntelligenceTab;

export function App() {
  const [referenceNow] = useState<Date>(() => new Date());
  const [currentDate, setCurrentDate] = useState<Date>(() => new Date());
  const [selectedBody, setSelectedBody] = useState<BodyId | null>(null);
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('CONTROLS');
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);

  // Time-lapse simulation transport state
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeedDaysPerSec>(7);
  const [playbackReverse, setPlaybackReverse] = useState(false);

  // Lifted 3D Astrolabe scene filter & coordinate state (controlled from left 1/3 pane)
  const [aspectFilter, setAspectFilter] = useState<AspectFilterMode>('ALL');
  const [showShadowZones, setShowShadowZones] = useState(true);
  const [viewMode, setViewMode] = useState<ViewCoordinateMode>('GEOCENTRIC');

  const clampDate = useCallback(
    (d: Date) => {
      const minMs = referenceNow.getTime() - FIVE_YEARS_MS;
      const maxMs = referenceNow.getTime() + FIVE_YEARS_MS;
      return new Date(Math.max(minMs, Math.min(maxMs, d.getTime())));
    },
    [referenceNow],
  );

  const handleSetDate = useCallback(
    (next: Date) => {
      setCurrentDate(clampDate(next));
    },
    [clampDate],
  );

  // 60fps rAF Time-Lapse Simulation Loop
  const lastFrameRef = useRef<number | null>(null);
  useEffect(() => {
    if (!isPlaying) {
      lastFrameRef.current = null;
      return;
    }

    let rafId = 0;
    const minMs = referenceNow.getTime() - FIVE_YEARS_MS;
    const maxMs = referenceNow.getTime() + FIVE_YEARS_MS;
    const dir = playbackReverse ? -1 : 1;

    const tick = (nowPerf: number) => {
      if (lastFrameRef.current !== null) {
        const dtSec = Math.min(0.1, (nowPerf - lastFrameRef.current) / 1000);
        const deltaSimMs = dir * playbackSpeed * MS_PER_DAY * dtSec;
        setCurrentDate((prev) => {
          const nextMs = prev.getTime() + deltaSimMs;
          if (nextMs <= minMs || nextMs >= maxMs) {
            setIsPlaying(false);
            return new Date(Math.max(minMs, Math.min(maxMs, nextMs)));
          }
          return new Date(nextMs);
        });
      }
      lastFrameRef.current = nowPerf;
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, playbackSpeed, playbackReverse, referenceNow]);

  // Real-time 60fps client-side Ephemeris Snapshot & Market Cycle Briefing
  const snapshot = useMemo(
    () => computeEphemerisSnapshot(currentDate),
    [currentDate],
  );

  const briefing = useMemo(
    () => translateSnapshotToMarketRegime(snapshot),
    [snapshot],
  );

  const bookmarks = useMemo(
    () => getMacroInflectionBookmarks(referenceNow),
    [referenceNow],
  );

  // Debounce 90-day radar anchor slightly during rapid scrubbing/playback so 3D viewport stays locked at 60fps
  const [radarAnchorDate, setRadarAnchorDate] = useState<Date>(currentDate);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setRadarAnchorDate(currentDate);
    }, 110);
    return () => window.clearTimeout(timer);
  }, [currentDate]);

  const radarEvents = useMemo(
    () => computeUpcoming90DayRadar(radarAnchorDate, 90),
    [radarAnchorDate],
  );

  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  const toggleSidebar = useCallback(() => {
    setIsSidebarCollapsed((prev) => !prev);
  }, []);

  // Keyboard shortcuts: Cmd/Ctrl + B or '[' (outside form inputs) toggles the side panel
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setIsSidebarCollapsed((prev) => !prev);
        return;
      }
      if (e.key === '[' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target?.isContentEditable
        ) {
          return;
        }
        e.preventDefault();
        setIsSidebarCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleNavTabClick = useCallback(
    (tabId: WorkspaceTab) => {
      if (isSidebarCollapsed) {
        setWorkspaceTab(tabId);
        setIsSidebarCollapsed(false);
      } else if (workspaceTab === tabId) {
        setIsSidebarCollapsed(true);
      } else {
        setWorkspaceTab(tabId);
      }
    },
    [isSidebarCollapsed, workspaceTab],
  );

  const navItems: Array<{
    id: WorkspaceTab;
    shortLabel: string;
    title: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string | number;
    dot?: boolean;
  }> = [
    {
      id: 'CONTROLS',
      shortLabel: 'CTRL',
      title: 'Command Surface & Timeline Controls',
      icon: SlidersHorizontal,
    },
    {
      id: 'HORIZONS',
      shortLabel: 'TIDES',
      title: 'Executive Synthesis & Three-Horizon Breakdown',
      icon: Layers,
    },
    {
      id: 'BODIES',
      shortLabel: 'BODIES',
      title: '12-Body Live Geocentric Ephemeris',
      icon: TrendingUp,
      dot: Boolean(selectedBody),
    },
    {
      id: 'ASPECTS',
      shortLabel: 'ASPECT',
      title: `Live Active Aspects (${snapshot.aspects.length})`,
      icon: ArrowDownUp,
      badge: snapshot.aspects.length,
    },
    {
      id: 'RADAR',
      shortLabel: '90D',
      title: `Upcoming 90-Day Inflection Radar (${radarEvents.length})`,
      icon: Radio,
      badge: radarEvents.length,
    },
  ];

  const speedLabel = `${playbackReverse ? '-' : '+'}${playbackSpeed}d/s`;

  const activeNavMeta = navItems.find((n) => n.id === workspaceTab) ?? navItems[0];

  return (
    <div className="min-h-screen lg:h-screen lg:w-screen lg:overflow-hidden bg-[#07090E] text-[#E6ECF5] flex flex-col lg:flex-row relative">
      {/* 1. PERSISTENT ACTIVITY RAIL: 44px top strip on mobile, permanently docked 56px vertical rail on desktop */}
      <aside
        aria-label="Workspace Navigation Rail"
        className="relative z-40 w-full lg:w-14 lg:h-screen shrink-0 flex flex-row lg:flex-col items-center justify-between px-2.5 py-1.5 lg:px-0 lg:py-0 gap-2 lg:gap-0 border-b lg:border-b-0 lg:border-r border-[#C8A45D]/25 bg-[#06080E] select-none"
      >
        {/* Top / Left Cell: Combined Compass + Rotating Chevron Toggle & Collapsible Quick Play/Pause */}
        <div className="flex flex-row lg:flex-col items-center gap-1.5 lg:gap-0 shrink-0 lg:w-full">
          <div className="lg:h-11 lg:w-full lg:px-1.5 lg:border-b lg:border-[#C8A45D]/25 flex items-center justify-center">
            <button
              id="logo-toggle-sidebar-btn"
              type="button"
              onClick={toggleSidebar}
              aria-expanded={!isSidebarCollapsed}
              aria-label={isSidebarCollapsed ? 'Expand side panel' : 'Collapse side panel'}
              title={
                isSidebarCollapsed
                  ? 'Expand Side Panel (⌘B or [)'
                  : 'Collapse Side Panel for Full Astrolabe View (⌘B or [)'
              }
              className="group flex h-8 w-9 lg:w-full items-center justify-center gap-0.5 rounded-md border border-[#C8A45D]/60 bg-[#121826] text-[#F3DC9F] hover:border-[#F3DC9F] hover:bg-[#192236] shadow-[0_0_12px_rgba(200,164,93,0.18)] transition-all duration-200 cursor-pointer"
            >
              <Compass className="h-3.5 w-3.5 text-[#F3DC9F] group-hover:hidden" />
              {isSidebarCollapsed ? (
                <PanelLeftOpen className="hidden h-3.5 w-3.5 text-[#F3DC9F] group-hover:block" />
              ) : (
                <PanelLeftClose className="hidden h-3.5 w-3.5 text-[#F3DC9F] group-hover:block" />
              )}
              <ChevronRight
                className={`h-2.5 w-2.5 text-[#C8A45D]/90 group-hover:text-[#F3DC9F] transition-transform duration-[380ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                  isSidebarCollapsed ? 'rotate-0' : 'rotate-180'
                }`}
              />
            </button>
          </div>

          {/* Quick Play/Pause pill in rail (always visible on mobile; smoothly unfurls on desktop when drawer is collapsed) */}
          <div
            className={`lg:w-full lg:px-1.5 lg:overflow-hidden lg:transition-all lg:duration-300 lg:ease-[cubic-bezier(0.22,1,0.36,1)] ${
              isSidebarCollapsed
                ? 'lg:max-h-11 lg:opacity-100 lg:pt-2'
                : 'lg:max-h-0 lg:opacity-0 lg:pt-0 lg:pointer-events-none'
            }`}
          >
            <button
              type="button"
              onClick={() => setIsPlaying((p) => !p)}
              title={
                isPlaying
                  ? `Pause Time-Lapse (${speedLabel})`
                  : 'Start Time-Lapse Simulation'
              }
              aria-label={isPlaying ? 'Pause Time-Lapse' : 'Start Time-Lapse'}
              className={`flex h-8 w-8 lg:w-full flex-col items-center justify-center rounded-md border text-[8px] font-mono-tabular font-semibold transition cursor-pointer ${
                isPlaying
                  ? 'border-[#F3DC9F]/80 bg-amber-500/25 text-[#F3DC9F]'
                  : 'border-slate-800 bg-[#0D1320] text-slate-300 hover:border-[#C8A45D]/50 hover:text-[#F3DC9F]'
              }`}
            >
              {isPlaying ? (
                <Pause className="h-3 w-3" />
              ) : (
                <Play className="h-3 w-3" />
              )}
            </button>
          </div>
        </div>

        {/* Center Cell: 5 Workspace Icons — permanently anchored in place during open/close */}
        <nav
          aria-label="Workspace Tabs"
          className="flex flex-row lg:flex-col items-center gap-1 lg:gap-1.5 lg:w-full lg:px-1.5 overflow-x-auto lg:overflow-visible"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const isSelectedTab = workspaceTab === item.id;
            const isActiveOpen = isSelectedTab && !isSidebarCollapsed;
            return (
              <button
                key={item.id}
                id={`nav-tab-${item.id.toLowerCase()}`}
                type="button"
                onClick={() => handleNavTabClick(item.id)}
                title={
                  isActiveOpen
                    ? `${item.title} (Click to collapse panel)`
                    : isSidebarCollapsed
                      ? `Open ${item.title}`
                      : item.title
                }
                className={`relative flex lg:w-full flex-col items-center justify-center gap-1 rounded-md py-1.5 px-2 lg:py-2 lg:px-1 border transition-all duration-200 cursor-pointer ${
                  isActiveOpen
                    ? 'bg-[#131B2C] text-[#F3DC9F] border-[#C8A45D]/60 shadow-[0_0_12px_rgba(200,164,93,0.18)]'
                    : isSelectedTab
                      ? 'bg-[#101726] text-[#F3DC9F] border-[#C8A45D]/35 hover:border-[#F3DC9F]'
                      : 'text-slate-400 border-transparent hover:bg-[#0D1320] hover:text-slate-200'
                }`}
              >
                <span
                  className={`hidden lg:block absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r bg-[#F3DC9F] transition-opacity duration-200 ${
                    isActiveOpen ? 'opacity-100' : 'opacity-0'
                  }`}
                />
                <Icon
                  className={`h-4 w-4 transition-colors duration-200 ${
                    isActiveOpen ? 'text-[#F3DC9F]' : 'text-[#C8A45D]/85'
                  }`}
                />
                <span className="hidden lg:inline font-mono-tabular text-[8.5px] font-semibold tracking-tight leading-none">
                  {item.shortLabel}
                </span>
                {item.badge !== undefined && (
                  <span className="hidden lg:inline font-mono-tabular text-[8px] leading-none text-slate-400">
                    {item.badge}
                  </span>
                )}
                {item.dot && (
                  <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-[#F3DC9F]" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom / Right Cell: Mobile UTC + Fullscreen Toggle + Lunar Illumination */}
        <div className="flex flex-row lg:flex-col items-center gap-1.5 shrink-0 lg:w-full lg:px-1.5 lg:pb-2.5">
          <div className="flex sm:hidden items-center gap-1 rounded border border-[#C8A45D]/35 bg-[#101624] px-1.5 py-0.5 font-mono-tabular text-[9.5px] text-[#F3DC9F]">
            <span>{currentDate.toISOString().slice(0, 10)}</span>
          </div>

          <button
            id="toggle-fullscreen-btn"
            type="button"
            onClick={toggleFullscreen}
            title={isFullscreen ? 'Exit Browser Fullscreen' : 'Enter Browser Fullscreen'}
            aria-label="Toggle Browser Fullscreen"
            className={`flex h-8 w-8 lg:h-auto lg:w-full flex-col items-center justify-center gap-1 rounded-md lg:py-2 lg:px-1 border transition cursor-pointer ${
              isFullscreen
                ? 'border-[#C8A45D]/60 bg-[#131B2C] text-[#F3DC9F]'
                : 'border-slate-800/90 bg-[#0A0E17] text-slate-300 hover:border-[#C8A45D]/50 hover:text-[#F3DC9F]'
            }`}
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5 text-[#F3DC9F]" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5 text-[#C8A45D]" />
            )}
            <span className="hidden lg:inline font-mono-tabular text-[8.5px] font-semibold tracking-tight leading-none">
              {isFullscreen ? 'EXIT' : 'FULL'}
            </span>
          </button>

          <div
            title={`${snapshot.lunar.phaseName} (${snapshot.lunar.illuminationPct.toFixed(0)}% Illumination)`}
            className="hidden lg:flex flex-col items-center gap-0.5 rounded border border-slate-800/80 bg-[#0A0E17] px-1.5 py-1.5 text-center w-full"
          >
            <Moon className="h-3 w-3 text-[#C8A45D]" />
            <span className="font-mono-tabular text-[8.5px] font-semibold text-[#F3DC9F] leading-none">
              {snapshot.lunar.illuminationPct.toFixed(0)}%
            </span>
          </div>
        </div>
      </aside>

      {/* 2. ANIMATED CONTROL & TELEMETRY DRAWER:
          - Desktop (lg): Fixed-width GPU-composited sliding drawer (left-14, width = min(33.333vw, 800px) - 56px)
            that glides smoothly without text reflow or WebGL FBO reallocation.
          - Mobile (<lg): Smooth CSS Grid 0fr <-> 1fr vertical accordion drawer. */}
      <section
        aria-label="Control Pane and Market Cycle Telemetry"
        aria-hidden={isSidebarCollapsed}
        className={`max-lg:grid max-lg:w-full max-lg:border-b max-lg:border-[#C8A45D]/25 max-lg:transition-[grid-template-rows,opacity] max-lg:duration-[360ms] max-lg:ease-[cubic-bezier(0.22,1,0.36,1)] lg:flex lg:flex-col lg:absolute lg:top-0 lg:bottom-0 lg:left-14 lg:z-30 lg:w-[calc(min(33.3333vw,800px)-3.5rem)] lg:border-r lg:border-[#C8A45D]/30 lg:bg-[#080B12]/94 lg:backdrop-blur-xl lg:will-change-transform lg:transition-[transform,box-shadow] lg:duration-[380ms] lg:ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isSidebarCollapsed
            ? 'max-lg:grid-rows-[0fr] max-lg:opacity-0 max-lg:pointer-events-none lg:-translate-x-full lg:shadow-none lg:pointer-events-none'
            : 'max-lg:grid-rows-[1fr] max-lg:opacity-100 lg:translate-x-0 lg:shadow-[22px_0_52px_-12px_rgba(0,0,0,0.85)] lg:pointer-events-auto'
        }`}
      >
        {/* Tactile Vertical Divider Seam Handle (Desktop) — rides drawer edge smoothly & docks at 56px */}
        <button
          id="seam-toggle-sidebar-btn"
          type="button"
          onClick={toggleSidebar}
          aria-label={isSidebarCollapsed ? 'Expand side panel' : 'Collapse side panel'}
          title={
            isSidebarCollapsed
              ? 'Expand Side Panel (⌘B or [)'
              : 'Collapse Side Panel for Full Astrolabe View (⌘B or [)'
          }
          className="hidden lg:flex pointer-events-auto absolute top-1/2 -right-3.5 -translate-y-1/2 z-40 h-16 w-3.5 items-center justify-center rounded-r-md border border-l-0 border-[#C8A45D]/45 bg-[#0A0F1A]/95 text-[#C8A45D] hover:w-4 hover:-right-4 hover:border-[#F3DC9F] hover:bg-[#131B2C] hover:text-[#F3DC9F] shadow-[4px_0_16px_rgba(0,0,0,0.65)] transition-[width,right,background-color,border-color,color] duration-150 cursor-pointer"
        >
          <ChevronRight
            className={`h-3.5 w-3.5 transition-transform duration-[380ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
              isSidebarCollapsed ? 'rotate-0' : 'rotate-180'
            }`}
          />
        </button>

        {/* Single Inner Content Surface (preserves scroll state & adds subtle micro-parallax fade on slide) */}
        <div
          className={`overflow-hidden min-h-0 max-lg:max-h-[48vh] lg:flex-1 flex flex-col bg-[#080B12] lg:bg-transparent lg:transition-[opacity,transform] lg:duration-[320ms] lg:ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isSidebarCollapsed
              ? 'lg:opacity-0 lg:-translate-x-3 lg:pointer-events-none'
              : 'lg:opacity-100 lg:translate-x-0'
          }`}
        >
          <header className="shrink-0 h-11 border-b border-[#C8A45D]/25 bg-[#090C14]/95 px-3.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="truncate text-xs font-bold tracking-wider text-[#F3DC9F]">
                ASTRALIS <span className="text-[#C8A45D]/60">//</span> TERMINAL
              </h1>
              <span className="hidden xl:inline-flex items-center rounded border border-[#C8A45D]/25 bg-[#101624] px-1.5 py-0.5 font-mono-tabular text-[9px] font-semibold uppercase tracking-wider text-[#C8A45D]">
                {activeNavMeta.shortLabel}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setIsPlaying((p) => !p)}
              title={isPlaying ? 'Pause Time-Lapse' : 'Start Time-Lapse'}
              className={`shrink-0 flex items-center gap-1.5 rounded border px-2.5 py-1 font-mono-tabular text-[10px] font-semibold transition cursor-pointer ${
                isPlaying
                  ? 'border-[#F3DC9F]/80 bg-amber-500/25 text-[#F3DC9F]'
                  : 'border-slate-800 bg-[#0D1320] text-slate-300 hover:border-[#C8A45D]/50 hover:text-[#F3DC9F]'
              }`}
            >
              {isPlaying ? (
                <Pause className="h-2.5 w-2.5" />
              ) : (
                <Play className="h-2.5 w-2.5" />
              )}
              <span>{isPlaying ? speedLabel : 'IDLE'}</span>
            </button>
          </header>

          <div
            key={workspaceTab}
            className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden animate-panel-tab-enter"
          >
            {workspaceTab === 'CONTROLS' ? (
              <TimelineController
                currentDate={currentDate}
                referenceNow={referenceNow}
                onChangeDate={handleSetDate}
                bookmarks={bookmarks}
                snapshot={snapshot}
                briefing={briefing}
                onSelectBody={setSelectedBody}
                onOpenHorizons={() => setWorkspaceTab('HORIZONS')}
              />
            ) : (
              <MarketBriefing
                activeTab={workspaceTab}
                snapshot={snapshot}
                briefing={briefing}
                radarEvents={radarEvents}
                selectedBody={selectedBody}
                onSelectBody={setSelectedBody}
                onJumpToDate={handleSetDate}
              />
            )}
          </div>

          <footer className="shrink-0 border-t border-slate-800/80 bg-[#06080D]/95 px-3.5 py-1.5 text-center font-mono-tabular text-[9.5px] text-slate-500 truncate">
            VSOP87 / JPL DE405 Geocentric Ephemeris · Non-Horoscopic Cycle Analytics
          </footer>
        </div>
      </section>

      {/* 3. RIGHT PANE: Persistent Full-Width WebGL Viewport (calc(100vw - 56px))
          Never reallocates WebGL/Bloom FBOs on toggle; astrolabe glides smoothly via camera viewOffset */}
      <div className="min-w-0 flex-1 lg:h-screen relative z-10 bg-[#07090E]">
        <CelestialArena3D
          snapshot={snapshot}
          selectedBody={selectedBody}
          onSelectBody={setSelectedBody}
          onJumpToDate={handleSetDate}
          aspectFilter={aspectFilter}
          onChangeAspectFilter={setAspectFilter}
          showShadowZones={showShadowZones}
          onToggleShadowZones={() => setShowShadowZones((v) => !v)}
          viewMode={viewMode}
          onChangeViewMode={setViewMode}
          currentDate={currentDate}
          referenceNow={referenceNow}
          isPlaying={isPlaying}
          onTogglePlay={() => setIsPlaying((p) => !p)}
          playbackSpeed={playbackSpeed}
          onChangeSpeed={setPlaybackSpeed}
          playbackReverse={playbackReverse}
          onToggleReverse={() => setPlaybackReverse((r) => !r)}
          bookmarks={bookmarks}
          isSidebarCollapsed={isSidebarCollapsed}
        />
      </div>
    </div>
  );
}

export default App;
