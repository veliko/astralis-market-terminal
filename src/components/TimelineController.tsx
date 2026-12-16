import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bookmark,
  Gauge,
  ShieldAlert,
} from 'lucide-react';
import React from 'react';
import type { BodyId, EphemerisSnapshot, MacroBookmark } from '../lib/ephemeris';
import type { MarketRegimeBriefing, RegimeTone } from '../lib/marketRegime';

export type PlaybackSpeedDaysPerSec = 1 | 7 | 30;

interface TimelineControllerProps {
  currentDate: Date;
  referenceNow: Date;
  onChangeDate: (next: Date) => void;
  bookmarks: MacroBookmark[];
  snapshot: EphemerisSnapshot;
  briefing: MarketRegimeBriefing;
  onSelectBody: (id: BodyId | null) => void;
  onOpenHorizons: () => void;
}

const MS_PER_DAY = 86_400_000;
const FIVE_YEARS_MS = 5 * 365.25 * MS_PER_DAY;

const TONE_STYLES: Record<
  RegimeTone,
  { badge: string; accentBorder: string; glowText: string }
> = {
  BULLISH_RUNWAY: {
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/45',
    accentBorder: 'border-l-emerald-500',
    glowText: 'text-emerald-300',
  },
  AUDIT_CAUTION: {
    badge: 'bg-amber-500/15 text-amber-200 border-amber-500/45',
    accentBorder: 'border-l-amber-500',
    glowText: 'text-amber-300',
  },
  CHOP_FRICTION: {
    badge: 'bg-orange-500/15 text-orange-200 border-orange-500/45',
    accentBorder: 'border-l-orange-500',
    glowText: 'text-orange-300',
  },
  HIGH_INFLECTION: {
    badge: 'bg-rose-500/20 text-rose-200 border-rose-500/55',
    accentBorder: 'border-l-rose-500',
    glowText: 'text-rose-300',
  },
};

export const TimelineController: React.FC<TimelineControllerProps> = ({
  currentDate,
  referenceNow,
  onChangeDate,
  bookmarks,
  snapshot,
  briefing,
  onSelectBody,
  onOpenHorizons,
}) => {
  const minMs = referenceNow.getTime() - FIVE_YEARS_MS;
  const maxMs = referenceNow.getTime() + FIVE_YEARS_MS;
  const postureStyle = TONE_STYLES[briefing.postureTone];

  const categoryColorMap: Record<MacroBookmark['category'], string> = {
    RETROGRADE: 'border-red-500/40 text-red-200 bg-red-950/20 hover:border-red-400',
    CONJUNCTION: 'border-amber-500/40 text-amber-200 bg-amber-950/20 hover:border-amber-400',
    TENSION: 'border-rose-500/40 text-rose-200 bg-rose-950/20 hover:border-rose-400',
    STRUCTURAL: 'border-emerald-500/40 text-emerald-200 bg-emerald-950/20 hover:border-emerald-400',
    ECLIPSE: 'border-sky-500/40 text-sky-200 bg-sky-950/20 hover:border-sky-400',
  };

  return (
    <section
      id="timeline-scrubber-dock"
      aria-label="Command surface: live regime valuation posture and macro inflection bookmarks"
      className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-5"
    >
      {/* 1. LIVE REGIME POSTURE / VALUATION AUDIT & 2x2 KPI TELEMETRY SNAPSHOT */}
      <div
        id="executive-tape-posture"
        className={`terminal-panel rounded-lg border-l-4 ${postureStyle.accentBorder} p-4 space-y-3.5`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded border px-2 py-0.5 font-mono-tabular text-[10.5px] font-bold tracking-wider ${postureStyle.badge}`}
              >
                {briefing.postureCode}
              </span>
              {snapshot.lunar.eclipse && (
                <span className="animate-station-pulse rounded border border-rose-500/60 bg-rose-500/20 px-2 py-0.5 font-mono-tabular text-[10.5px] font-bold text-rose-200">
                  ⚡ {snapshot.lunar.eclipse.type.replace('_', ' ')}
                </span>
              )}
            </div>
            <h2 className="text-base sm:text-lg font-bold tracking-tight text-[#F3DC9F]">
              {briefing.postureLabel}
            </h2>
          </div>

          <button
            type="button"
            onClick={onOpenHorizons}
            className="flex items-center gap-1 rounded border border-[#C8A45D]/40 bg-[#111827] px-2.5 py-1 font-mono-tabular text-[10.5px] font-semibold text-[#E3C582] hover:border-[#F3DC9F] cursor-pointer"
          >
            Full Briefing <ArrowRight className="h-3 w-3" />
          </button>
        </div>

        <p className="text-xs leading-relaxed text-slate-300">
          {briefing.executiveSummary}
        </p>

        <div className="grid grid-cols-2 gap-2.5">
          {/* Tension Score */}
          <div className="rounded-md border border-slate-800/90 bg-[#080C14] p-3">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <Gauge className="h-3.5 w-3.5 text-[#C8A45D]" /> Tension Score
            </div>
            <div className={`mt-1 font-mono-tabular text-xl font-bold ${postureStyle.glowText}`}>
              {briefing.tensionIndex}
              <span className="text-xs text-slate-500 font-normal">/100</span>
            </div>
            <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
              <div
                style={{ width: `${briefing.tensionIndex}%` }}
                className={`h-full ${
                  briefing.tensionIndex >= 65
                    ? 'bg-rose-500'
                    : briefing.tensionIndex >= 42
                      ? 'bg-amber-400'
                      : 'bg-emerald-400'
                }`}
              />
            </div>
          </div>

          {/* Active Rx */}
          <div className="rounded-md border border-slate-800/90 bg-[#080C14] p-3">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <Activity className="h-3.5 w-3.5 text-red-400" /> Active Rx
            </div>
            <div className="mt-1 font-mono-tabular text-xl font-bold text-[#E6ECF5]">
              {briefing.activeRxBodies.length}
              <span className="text-xs text-slate-500 font-normal"> / 8</span>
            </div>
            <div className="mt-1 flex flex-wrap gap-1.5 font-mono-tabular text-xs text-red-300">
              {briefing.activeRxBodies.length > 0
                ? briefing.activeRxBodies.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => onSelectBody(b.id)}
                      title={`${b.name} Rx at ${b.formattedDMS}`}
                      className="hover:text-white cursor-pointer"
                    >
                      {b.glyph}
                    </button>
                  ))
                : 'None (All Direct)'}
            </div>
          </div>

          {/* Stations */}
          <div className="rounded-md border border-slate-800/90 bg-[#080C14] p-3">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <ShieldAlert className="h-3.5 w-3.5 text-rose-400" /> Stations (±3d)
            </div>
            <div className="mt-1 font-mono-tabular text-xl font-bold text-[#E6ECF5]">
              {briefing.stationingBodies.length}
            </div>
            <div className="mt-1 font-mono-tabular text-[11px] text-rose-300 truncate">
              {briefing.stationingBodies.length > 0
                ? briefing.stationingBodies
                    .map((b) => `${b.glyph} ${b.stationState}`)
                    .join(', ')
                : 'No Immediate Station'}
            </div>
          </div>

          {/* Peak Applying */}
          <div className="rounded-md border border-slate-800/90 bg-[#080C14] p-3">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" /> Peak Applying
            </div>
            {briefing.tightestApplyingHard ? (
              <>
                <div className="mt-1 font-mono-tabular text-base font-bold text-[#F3DC9F]">
                  {snapshot.bodies[briefing.tightestApplyingHard.bodyA].glyph}{' '}
                  {briefing.tightestApplyingHard.symbol}{' '}
                  {snapshot.bodies[briefing.tightestApplyingHard.bodyB].glyph}{' '}
                  <span className="text-xs text-amber-300">
                    {briefing.tightestApplyingHard.orb.toFixed(2)}°
                  </span>
                </div>
                <div className="mt-1 text-[11px] text-slate-400 truncate">
                  {briefing.tightestApplyingHard.label}
                </div>
              </>
            ) : (
              <div className="mt-2 font-mono-tabular text-xs text-slate-500">
                No Applying Hard Vector
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 2. MACRO INFLECTION BOOKMARKS (±5Y) */}
      <div className="terminal-panel rounded-lg p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
          <div className="flex items-center gap-1.5 font-mono-tabular text-[10.5px] font-semibold uppercase tracking-wider text-[#C8A45D]">
            <Bookmark className="h-3.5 w-3.5" /> Macro Inflection Bookmarks (±5Y)
          </div>
          <span className="font-mono-tabular text-[10.5px] text-slate-400">
            {new Date(minMs).getUTCFullYear()} — {new Date(maxMs).getUTCFullYear()}
          </span>
        </div>

        <div className="grid grid-cols-1 2xl:grid-cols-2 gap-2">
          {bookmarks.map((bm) => {
            const isNear =
              Math.abs(currentDate.getTime() - bm.date.getTime()) <= 2.5 * MS_PER_DAY;
            return (
              <button
                key={bm.id}
                id={bm.id}
                type="button"
                onClick={() => onChangeDate(bm.date)}
                title={bm.description}
                className={`flex flex-col gap-1 rounded-md border px-3 py-2.5 text-left text-xs transition cursor-pointer ${
                  isNear
                    ? 'border-[#F3DC9F] bg-[#C8A45D]/25 text-[#FFF6DC] shadow-[0_0_12px_rgba(227,197,130,0.3)]'
                    : categoryColorMap[bm.category]
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="font-semibold truncate">{bm.shortLabel}</span>
                  <span className="shrink-0 rounded bg-black/45 px-1.5 py-0.5 font-mono-tabular text-[9.5px] uppercase tracking-tight opacity-95">
                    {bm.regimeTag}
                  </span>
                </div>
                <p className="text-[11px] leading-snug text-slate-300/80 line-clamp-2">
                  {bm.description}
                </p>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
};
