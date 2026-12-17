import { Line, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  Eye,
  FastForward,
  Focus,
  Globe,
  Layers,
  Moon,
  MousePointer2,
  Pause,
  Play,
  Rewind,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  SunMedium,
  Touchpad,
  X,
} from 'lucide-react';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import {
  buildAspectTooltipIntel,
  buildBodyTooltipIntel,
  type TooltipDirectionTone,
} from '../lib/astroTooltipIntel';
import {
  getNextIngressForBody,
  getNextStationForBody,
  normalizeDeg,
  ZODIAC_SIGNS,
  type ActiveAspect,
  type BodyId,
  type BodyTelemetry,
  type EphemerisSnapshot,
  type InfluenceScale,
  type MacroBookmark,
} from '../lib/ephemeris';
import {
  createDeepSpaceStarfieldAssets,
  createProceduralSolarSystemSuite,
  type ProceduralSolarSystemSuite,
  type TexturedPlanetId,
} from '../lib/proceduralCelestialAssets';
import type { PlaybackSpeedDaysPerSec } from './TimelineController';

export type AspectFilterMode = 'ALL' | 'HARD_ONLY' | 'NONE';
export type ViewCoordinateMode = 'GEOCENTRIC' | 'HELIOCENTRIC';
export type LabelDensityMode = 'FULL' | 'COMPACT' | 'OFF';
type PointerInputMode = 'TRACKPAD' | 'MOUSE';

type HoveredSceneTarget =
  | { kind: 'BODY'; bodyId: BodyId }
  | { kind: 'ASPECT'; aspectId: string };

const NODAL_AXIS_ASPECT_ID = '__NODAL_AXIS__';
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const FIVE_YEARS_MS = 5 * 365.25 * MS_PER_DAY;

function toUtcDatetimeLocalValue(date: Date): string {
  return date.toISOString().slice(0, 16);
}

function formatCompactOffset(deltaDays: number): string {
  if (Math.abs(deltaDays) < 0.05) return 'LIVE';
  const sign = deltaDays > 0 ? '+' : '-';
  const abs = Math.abs(deltaDays);
  if (abs >= 365.25) return `${sign}${(abs / 365.25).toFixed(1)}y`;
  if (abs >= 10) return `${sign}${Math.round(abs)}d`;
  return `${sign}${abs.toFixed(1)}d`;
}

interface CelestialArena3DProps {
  snapshot: EphemerisSnapshot;
  selectedBody: BodyId | null;
  onSelectBody: (body: BodyId | null) => void;
  onJumpToDate: (date: Date) => void;
  aspectFilter: AspectFilterMode;
  onChangeAspectFilter: (mode: AspectFilterMode) => void;
  showShadowZones: boolean;
  onToggleShadowZones: () => void;
  viewMode: ViewCoordinateMode;
  onChangeViewMode: (mode: ViewCoordinateMode) => void;
  currentDate: Date;
  referenceNow: Date;
  isPlaying: boolean;
  onTogglePlay: () => void;
  playbackSpeed: PlaybackSpeedDaysPerSec;
  onChangeSpeed: (speed: PlaybackSpeedDaysPerSec) => void;
  playbackReverse: boolean;
  onToggleReverse: () => void;
  bookmarks: MacroBookmark[];
  isSidebarCollapsed?: boolean;
}

const BEZEL_INNER = 22.0;
const BEZEL_OUTER = 27.2;
const ECLIPTIC_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const WORLD_UP = new THREE.Vector3(0, 1, 0);

// Shared module-level zero-allocation 3D raycast colliders for hover hit-testing
const UNIT_HIT_CYLINDER = new THREE.CylinderGeometry(1, 1, 1, 8, 1);
const UNIT_HIT_SPHERE = new THREE.SphereGeometry(1, 14, 14);
const INVISIBLE_HIT_MAT = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: 0,
  depthWrite: false,
});

function getDirectionToneStyle(tone: TooltipDirectionTone): {
  badge: string;
  accentText: string;
} {
  switch (tone) {
    case 'BULLISH':
      return {
        badge:
          'border-emerald-400/50 bg-emerald-500/15 text-emerald-200',
        accentText: 'text-emerald-300',
      };
    case 'BEARISH':
      return {
        badge: 'border-rose-400/50 bg-rose-500/15 text-rose-200',
        accentText: 'text-rose-300',
      };
    case 'VOLATILE':
      return {
        badge: 'border-amber-400/55 bg-amber-500/15 text-amber-200',
        accentText: 'text-amber-300',
      };
    case 'ROTATIONAL':
      return {
        badge: 'border-sky-400/50 bg-sky-500/15 text-sky-200',
        accentText: 'text-sky-300',
      };
  }
}

const ALL_SCALES_ACTIVE: Record<InfluenceScale, boolean> = {
  GRAND: true,
  CYCLICAL: true,
  SWING: true,
  DAILY: true,
};

/**
 * Convert ecliptic longitude (deg) + radius + ecliptic latitude (deg) into
 * Three.js world coordinates where 0° Aries sits at (-R, 0, 0) and angles
 * advance counterclockwise when viewed from +Y above the arena.
 */
function eclipticToWorld(
  elonDeg: number,
  radius: number,
  elatDeg = 0,
): [number, number, number] {
  const rad = (elonDeg * Math.PI) / 180;
  const x = -radius * Math.cos(rad);
  const z = radius * Math.sin(rad);
  const y = Math.sin((elatDeg * Math.PI) / 180) * 6.0;
  return [x, y, z];
}

/**
 * Build a crisp 2048x2048 procedural CanvasTexture for the 360° Brushed Bronze
 * & Obsidian Zodiac Bezel (1°/5°/10° degree ticks, 12x30° sign sectors,
 * elemental inner accents, sign glyphs, and architectural typography).
 */
function createZodiacBezelTexture(): THREE.CanvasTexture {
  const size = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const cx = size / 2;
  const cy = size / 2;
  const rOuterPx = size * 0.495;
  const rInnerPx = rOuterPx * (BEZEL_INNER / BEZEL_OUTER);

  ctx.clearRect(0, 0, size, size);

  const grad = ctx.createRadialGradient(cx, cy, rInnerPx, cx, cy, rOuterPx);
  grad.addColorStop(0, '#101622');
  grad.addColorStop(0.15, '#151C2B');
  grad.addColorStop(0.45, '#0D121D');
  grad.addColorStop(0.88, '#1A1610');
  grad.addColorStop(1, '#2C2213');

  ctx.beginPath();
  ctx.arc(cx, cy, rOuterPx, 0, Math.PI * 2);
  ctx.arc(cx, cy, rInnerPx, 0, Math.PI * 2, true);
  ctx.fillStyle = grad;
  ctx.fill();

  const elementColors: Record<string, string> = {
    Fire: '#D97706',
    Earth: '#A38350',
    Air: '#38BDF8',
    Water: '#0EA5E9',
  };

  const elonToCanvasAngle = (elonDeg: number) =>
    Math.PI - (elonDeg * Math.PI) / 180;

  // Mid-bezel divider ring separating Vernier degree track from Sign Name ring
  const rMidDivider = rInnerPx + (rOuterPx - rInnerPx) * 0.44;

  for (let s = 0; s < 12; s++) {
    const sign = ZODIAC_SIGNS[s];
    const aStart = elonToCanvasAngle(s * 30);
    const aEnd = elonToCanvasAngle((s + 1) * 30);

    ctx.beginPath();
    ctx.arc(cx, cy, rOuterPx - 4, aStart, aEnd, true);
    ctx.arc(cx, cy, rInnerPx + 4, aEnd, aStart, false);
    ctx.closePath();
    ctx.fillStyle =
      s % 2 === 0 ? 'rgba(200, 164, 93, 0.05)' : 'rgba(15, 23, 42, 0.30)';
    ctx.fill();

    // Elemental inner rim accent arc
    ctx.beginPath();
    ctx.arc(cx, cy, rInnerPx + 9, aStart - 0.006, aEnd + 0.006, true);
    ctx.strokeStyle = elementColors[sign.element];
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.globalAlpha = 1.0;

    // Crisp 30° brass sector divider line
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(aStart) * rInnerPx, cy + Math.sin(aStart) * rInnerPx);
    ctx.lineTo(cx + Math.cos(aStart) * rOuterPx, cy + Math.sin(aStart) * rOuterPx);
    ctx.strokeStyle = '#D6B46C';
    ctx.lineWidth = 3.2;
    ctx.stroke();

    // Sign glyph & uppercase architectural label centered at +15°
    const midAngle = elonToCanvasAngle(s * 30 + 15);
    const rText = rMidDivider + (rOuterPx - rMidDivider) * 0.5;
    const tx = cx + Math.cos(midAngle) * rText;
    const ty = cy + Math.sin(midAngle) * rText;

    ctx.save();
    ctx.translate(tx, ty);
    ctx.rotate(midAngle + Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = '#F3DC9F';
    ctx.font = 'bold 31px "Space Grotesk", sans-serif';
    ctx.fillText(`${sign.glyph} ${sign.name.toUpperCase()}`, 0, 0);
    ctx.restore();
  }

  // Mid-bezel hairline ring
  ctx.beginPath();
  ctx.arc(cx, cy, rMidDivider, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(200, 164, 93, 0.35)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Precision 1°, 5°, and 10° Vernier ticks + 10°/20° numerals
  for (let deg = 0; deg < 360; deg++) {
    const inSign = deg % 30;
    if (inSign === 0) continue;
    const angle = elonToCanvasAngle(deg);
    const isTen = inSign % 10 === 0;
    const isFive = inSign % 5 === 0;
    const tickLen = isTen ? 26 : isFive ? 17 : 9;

    ctx.beginPath();
    ctx.moveTo(
      cx + Math.cos(angle) * (rInnerPx + 13),
      cy + Math.sin(angle) * (rInnerPx + 13),
    );
    ctx.lineTo(
      cx + Math.cos(angle) * (rInnerPx + 13 + tickLen),
      cy + Math.sin(angle) * (rInnerPx + 13 + tickLen),
    );
    ctx.strokeStyle = isTen
      ? 'rgba(243, 220, 159, 0.90)'
      : isFive
        ? 'rgba(200, 164, 93, 0.65)'
        : 'rgba(148, 163, 184, 0.34)';
    ctx.lineWidth = isTen ? 2.4 : isFive ? 1.6 : 1.0;
    ctx.stroke();

    if (isTen) {
      const rNum = rInnerPx + 54;
      const nx = cx + Math.cos(angle) * rNum;
      const ny = cy + Math.sin(angle) * rNum;
      ctx.save();
      ctx.translate(nx, ny);
      ctx.rotate(angle + Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(226, 232, 240, 0.80)';
      ctx.font = '600 18px "JetBrains Mono", monospace';
      ctx.fillText(`${inSign}°`, 0, 0);
      ctx.restore();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

interface ProceduralEarthAssets {
  colorMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
  cloudMap: THREE.CanvasTexture;
  innerAtmosphereMat: THREE.ShaderMaterial;
  outerAtmosphereMat: THREE.ShaderMaterial;
  dispose: () => void;
}

function hash3i(x: number, y: number, z: number): number {
  let h =
    (Math.imul(x, 374761393) +
      Math.imul(y, 668265263) +
      Math.imul(z, 1442695041)) |
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise3D(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3i(ix, iy, iz);
  const n100 = hash3i(ix + 1, iy, iz);
  const n010 = hash3i(ix, iy + 1, iz);
  const n110 = hash3i(ix + 1, iy + 1, iz);
  const n001 = hash3i(ix, iy, iz + 1);
  const n101 = hash3i(ix + 1, iy, iz + 1);
  const n011 = hash3i(ix, iy + 1, iz + 1);
  const n111 = hash3i(ix + 1, iy + 1, iz + 1);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}

function fbmSphere3D(x: number, y: number, z: number, baseFreq: number): number {
  let sum = 0;
  let amp = 0.52;
  let freq = baseFreq;
  let norm = 0;
  for (let i = 0; i < 4; i++) {
    sum += amp * valueNoise3D(x * freq, y * freq, z * freq);
    norm += amp;
    freq *= 2.09;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Build seamless 1024x512 equirectangular Blue Marble textures (color, bump,
 * specular ocean roughness, glowing financial-hub city lights emissive, and
 * swirling trade-wind clouds) plus Rayleigh-style Fresnel atmosphere shaders.
 */
function createProceduralEarthAssets(): ProceduralEarthAssets {
  const W = 1024;
  const H = 512;

  const makeCanvas = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    return c;
  };

  const colorCanvas = makeCanvas();
  const bumpCanvas = makeCanvas();
  const roughCanvas = makeCanvas();
  const emissiveCanvas = makeCanvas();
  const cloudCanvas = makeCanvas();

  const colorCtx = colorCanvas.getContext('2d')!;
  const bumpCtx = bumpCanvas.getContext('2d')!;
  const roughCtx = roughCanvas.getContext('2d')!;
  const emissiveCtx = emissiveCanvas.getContext('2d')!;
  const cloudCtx = cloudCanvas.getContext('2d')!;

  const colorImg = colorCtx.createImageData(W, H);
  const bumpImg = bumpCtx.createImageData(W, H);
  const roughImg = roughCtx.createImageData(W, H);
  const emissiveImg = emissiveCtx.createImageData(W, H);
  const cloudImg = cloudCtx.createImageData(W, H);

  const cData = colorImg.data;
  const bData = bumpImg.data;
  const rData = roughImg.data;
  const eData = emissiveImg.data;
  const clData = cloudImg.data;

  // Precompute spherical trig lookup tables (zero trig inside 524k pixel loop)
  const lonDegArr = new Float32Array(W);
  const cosLonArr = new Float32Array(W);
  const sinLonArr = new Float32Array(W);
  for (let px = 0; px < W; px++) {
    const lonDeg = ((px + 0.5) / W) * 360 - 180;
    const rad = (lonDeg * Math.PI) / 180;
    lonDegArr[px] = lonDeg;
    cosLonArr[px] = Math.cos(rad);
    sinLonArr[px] = Math.sin(rad);
  }

  const latDegArr = new Float32Array(H);
  const cosLatArr = new Float32Array(H);
  const sinLatArr = new Float32Array(H);
  for (let py = 0; py < H; py++) {
    const latDeg = 90 - ((py + 0.5) / H) * 180;
    const rad = (latDeg * Math.PI) / 180;
    latDegArr[py] = latDeg;
    cosLatArr[py] = Math.cos(rad);
    sinLatArr[py] = Math.sin(rad);
  }

  // Recognizable world landmass primitives (lon, lat, rx, ry, rotRad, weight)
  const rawBlobs: Array<[number, number, number, number, number, number]> = [
    // North America & Greenland
    [-107, 47, 23, 15, -0.32, 0.92],
    [-83, 40, 16, 12, 0.28, 0.88],
    [-148, 63, 18, 7.5, 0.12, 0.82],
    [-98, 63, 22, 9.5, -0.08, 0.84],
    [-99, 22, 10.5, 9, -0.55, 0.8],
    [-85, 12, 8.5, 4.2, -0.45, 0.72],
    [-42, 73, 16.5, 8.5, 0.22, 0.88],
    // South America
    [-60, -8, 17, 15.5, -0.22, 0.94],
    [-66, -32, 8.8, 18.5, 0.12, 0.88],
    // Europe
    [9, 48, 17, 8.5, 0.16, 0.86],
    [17, 63, 12.5, 7.5, 0.42, 0.82],
    [-3, 54, 4.8, 4.8, 0.2, 0.74],
    [24, 41, 13.5, 6.2, -0.15, 0.8],
    // Africa & Madagascar
    [11, 20, 25, 13.5, -0.05, 0.95],
    [38, 6, 11.5, 11.5, 0.2, 0.86],
    [23, -13, 13, 18.5, 0.05, 0.92],
    [46.5, -19, 3.6, 6.8, 0.3, 0.76],
    // Eurasia, Middle East, India, East/SE Asia & Japan
    [68, 59, 40, 13.5, 0.05, 0.94],
    [126, 63, 33, 11, -0.1, 0.88],
    [46, 23, 10, 8.5, -0.35, 0.86],
    [76, 37, 25, 12.5, 0.05, 0.92],
    [78, 19, 9, 11.5, -0.08, 0.88],
    [110, 34, 17.5, 13.5, 0.15, 0.92],
    [103, 16, 7.8, 8.8, -0.2, 0.82],
    [113, -1, 14, 5.5, -0.14, 0.73],
    [139, 37, 4.0, 7.8, 0.45, 0.75],
    // Australia & New Zealand
    [134, -25, 17.5, 11.5, -0.1, 0.92],
    [173, -41, 3.6, 5.8, 0.45, 0.74],
  ];

  const blobs = rawBlobs.map(([lon, lat, rx, ry, rot, weight]) => ({
    lon,
    lat,
    invRx: 1 / rx,
    invRy: 1 / ry,
    cosR: Math.cos(rot),
    sinR: Math.sin(rot),
    boundLon: Math.max(rx, ry) * 1.45,
    boundLat: Math.max(rx, ry) * 1.45,
    weight,
  }));

  for (let py = 0; py < H; py++) {
    const latDeg = latDegArr[py];
    const absLat = Math.abs(latDeg);
    const cLat = cosLatArr[py];
    const sLat = sinLatArr[py];

    for (let px = 0; px < W; px++) {
      const idx = (py * W + px) * 4;
      const lonDeg = lonDegArr[px];
      const sx = cLat * cosLonArr[px];
      const sy = sLat;
      const sz = cLat * sinLonArr[px];

      // 1. Evaluate base continental field
      let baseLand = 0;
      if (latDeg < -68) {
        // Antarctica
        baseLand = Math.min(1, (-68 - latDeg) / 11) * 0.92;
      }
      for (let b = 0; b < blobs.length; b++) {
        const bl = blobs[b];
        const dLat = latDeg - bl.lat;
        if (dLat > bl.boundLat || dLat < -bl.boundLat) continue;
        let dLon = lonDeg - bl.lon;
        if (dLon > 180) dLon -= 360;
        else if (dLon < -180) dLon += 360;
        if (dLon > bl.boundLon || dLon < -bl.boundLon) continue;

        const rx = (dLon * bl.cosR + dLat * bl.sinR) * bl.invRx;
        const ry = (-dLon * bl.sinR + dLat * bl.cosR) * bl.invRy;
        const d2 = rx * rx + ry * ry;
        if (d2 < 1.35) {
          const t = Math.max(0, 1 - d2 / 1.35);
          const contrib = t * t * (3 - 2 * t) * bl.weight;
          if (contrib > baseLand) baseLand = contrib;
        }
      }

      // 2. Seamless 3D spherical FBM coastline & biome perturbation
      const coastNoise = fbmSphere3D(sx + 2.4, sy - 1.1, sz + 0.7, 3.6);
      const detailNoise = fbmSphere3D(sx - 4.2, sy + 3.3, sz - 1.9, 10.5);
      const moistureNoise = fbmSphere3D(sx + 7.1, sy + 2.6, sz - 5.4, 4.2);

      const elevation =
        baseLand + (coastNoise - 0.5) * 0.44 + (detailNoise - 0.5) * 0.16;

      let r = 0;
      let g = 0;
      let blCh = 0;
      let er = 0;
      let eg = 0;
      let eb = 0;
      let bumpVal = 40;
      let roughVal = 48;

      // Arctic & Antarctic polar ice caps
      const polarIceFactor =
        latDeg < -69
          ? Math.min(1, (-69 - latDeg + (coastNoise - 0.5) * 6) / 7)
          : latDeg > 76
            ? Math.min(1, (latDeg - 76 + (coastNoise - 0.5) * 7) / 8) *
              (elevation > 0.36 ? 0.95 : 0.55)
            : 0;

      if (elevation <= 0.44) {
        // VIBRANT JEWEL-TONE OCEANS: Abyssal sapphire -> Rich azure -> Electric turquoise coastal shelves
        const depthT = Math.max(0, Math.min(1, elevation / 0.44));
        const shelfT = Math.max(0, Math.min(1, (elevation - 0.31) / 0.13));
        const waveShimmer = (detailNoise - 0.5) * 16;

        // Deep cobalt-sapphire to bright azure
        r = 10 + depthT * 18 + shelfT * shelfT * 38 + waveShimmer * 0.4;
        g = 62 + depthT * 74 + shelfT * shelfT * 102 + waveShimmer * 0.7;
        blCh = 138 + depthT * 68 + shelfT * 42 + waveShimmer;

        // Self-luminous ocean glow so Earth stays jewel-bright on all sides
        er = 8 + depthT * 14 + shelfT * shelfT * 28;
        eg = 52 + depthT * 54 + shelfT * shelfT * 78;
        eb = 112 + depthT * 56 + shelfT * 44;

        bumpVal = 36 + Math.round(shelfT * 14);
        roughVal = 42 + Math.round((1 - shelfT) * 14); // Glossy specular water (~0.18 roughness)
      } else {
        // SCULPTED CONTINENTS: Coastal Emerald -> Temperate Jade -> Golden Subtropical Deserts -> Alpine Snow
        const landH = Math.min(1, (elevation - 0.44) / 0.48);

        // Subtropical arid belt (Sahara, Arabia, Outback, Southwest US) around |lat| ~ 23°
        const subtropicalBelt = Math.exp(-Math.pow((absLat - 23) / 11.5, 2));
        const aridity = Math.max(
          0,
          Math.min(1, subtropicalBelt * 0.92 + (0.52 - moistureNoise) * 0.85),
        );
        const boreality = Math.max(0, Math.min(1, (absLat - 48) / 22));

        // Lush emerald-jade vegetation
        const vegR = 24 + landH * 28 + boreality * 18;
        const vegG = 148 + (1 - landH) * 28 - boreality * 34;
        const vegB = 96 + (1 - landH) * 22 - boreality * 14;

        // Warm sunlit golden-amber desert & savanna (echoes Astrolabe brass palette)
        const desR = 214 + (detailNoise - 0.5) * 24;
        const desG = 166 + (detailNoise - 0.5) * 22;
        const desB = 84 + (detailNoise - 0.5) * 16;

        r = vegR + (desR - vegR) * aridity;
        g = vegG + (desG - vegG) * aridity;
        blCh = vegB + (desB - vegB) * aridity;

        // High mountain ridges & snow peaks
        if (landH > 0.62) {
          const mtnT = Math.min(1, (landH - 0.62) / 0.36);
          r = r + (236 - r) * mtnT * 0.82;
          g = g + (242 - g) * mtnT * 0.82;
          blCh = blCh + (248 - blCh) * mtnT * 0.85;
        }

        er = r * 0.34;
        eg = g * 0.36;
        eb = blCh * 0.34;

        bumpVal = 92 + Math.round(landH * 155 + (detailNoise - 0.5) * 24);
        roughVal = 162 + Math.round(aridity * 28); // Matte terrain (~0.68 roughness)
      }

      if (polarIceFactor > 0.01) {
        const p = Math.min(1, polarIceFactor);
        r = r + (238 - r) * p;
        g = g + (247 - g) * p;
        blCh = blCh + (255 - blCh) * p;
        er = er + (145 - er) * p;
        eg = eg + (175 - eg) * p;
        eb = eb + (205 - eb) * p;
        roughVal = Math.round(roughVal + (115 - roughVal) * p);
      }

      // Delicate celestial 30° lat/lon astrolabe graticule micro-shimmer
      const latMod = Math.abs(((latDeg + 90) % 30) - 15);
      const lonMod = Math.abs(((lonDeg + 180) % 30) - 15);
      const isEquator = absLat < 0.42;
      const isGrid = isEquator || latMod > 14.68 || lonMod > 14.65 * (1 / Math.max(0.25, cLat));
      if (isGrid && absLat < 78) {
        const boost = isEquator ? 26 : 11;
        er += boost;
        eg += boost * 0.92;
        eb += boost * 0.72;
      }

      cData[idx] = Math.max(0, Math.min(255, Math.round(r)));
      cData[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      cData[idx + 2] = Math.max(0, Math.min(255, Math.round(blCh)));
      cData[idx + 3] = 255;

      const bClamped = Math.max(0, Math.min(255, bumpVal));
      bData[idx] = bClamped;
      bData[idx + 1] = bClamped;
      bData[idx + 2] = bClamped;
      bData[idx + 3] = 255;

      const rClamped = Math.max(0, Math.min(255, roughVal));
      rData[idx] = rClamped;
      rData[idx + 1] = rClamped;
      rData[idx + 2] = rClamped;
      rData[idx + 3] = 255;

      eData[idx] = Math.max(0, Math.min(255, Math.round(er)));
      eData[idx + 1] = Math.max(0, Math.min(255, Math.round(eg)));
      eData[idx + 2] = Math.max(0, Math.min(255, Math.round(eb)));
      eData[idx + 3] = 255;

      // 3. Domain-warped swirling atmospheric cloud bands
      const warpX = fbmSphere3D(sx * 1.6 + 5.2, sy * 2.4 - 1.8, sz * 1.6 + 3.1, 2.8);
      const warpZ = fbmSphere3D(sx * 1.6 - 2.9, sy * 2.4 + 4.4, sz * 1.6 - 1.2, 2.8);
      const cloudField = fbmSphere3D(
        sx + (warpX - 0.5) * 0.52,
        sy * 1.35,
        sz + (warpZ - 0.5) * 0.52,
        5.2,
      );
      const tradeBand = 0.06 * Math.cos((latDeg * Math.PI) / 28);
      const cloudAlpha = Math.max(
        0,
        Math.min(1, (cloudField + tradeBand - 0.515) / 0.25),
      );
      const smoothCloud = cloudAlpha * cloudAlpha * (3 - 2 * cloudAlpha);
      clData[idx] = 244;
      clData[idx + 1] = 250;
      clData[idx + 2] = 255;
      clData[idx + 3] = Math.round(smoothCloud * 195);
    }
  }

  colorCtx.putImageData(colorImg, 0, 0);
  bumpCtx.putImageData(bumpImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  emissiveCtx.putImageData(emissiveImg, 0, 0);
  cloudCtx.putImageData(cloudImg, 0, 0);

  // Stamp glowing warm-gold pinpoints at major global financial & capital hubs
  const globalMarketHubs: Array<[number, number, number]> = [
    [-74.0, 40.7, 1.0], // New York
    [-87.6, 41.9, 0.75], // Chicago
    [-122.4, 37.8, 0.8], // San Francisco
    [-79.4, 43.7, 0.7], // Toronto
    [-99.1, 19.4, 0.72], // Mexico City
    [-46.6, -23.5, 0.85], // Sao Paulo
    [-58.4, -34.6, 0.68], // Buenos Aires
    [-0.1, 51.5, 1.0], // London
    [2.3, 48.9, 0.82], // Paris
    [8.7, 50.1, 0.85], // Frankfurt
    [8.5, 47.4, 0.78], // Zurich
    [-3.7, 40.4, 0.7], // Madrid
    [37.6, 55.8, 0.74], // Moscow
    [31.2, 30.0, 0.76], // Cairo
    [3.4, 6.5, 0.7], // Lagos
    [28.0, -26.2, 0.72], // Johannesburg
    [55.3, 25.2, 0.88], // Dubai
    [72.9, 19.1, 0.86], // Mumbai
    [103.8, 1.35, 0.95], // Singapore
    [114.2, 22.3, 0.96], // Hong Kong
    [121.5, 31.2, 0.95], // Shanghai
    [116.4, 39.9, 0.84], // Beijing
    [127.0, 37.6, 0.86], // Seoul
    [139.7, 35.7, 1.0], // Tokyo
    [151.2, -33.9, 0.82], // Sydney
  ];

  emissiveCtx.globalCompositeOperation = 'lighter';
  for (const [lon, lat, weight] of globalMarketHubs) {
    const cx = ((lon + 180) / 360) * W;
    const cy = ((90 - lat) / 180) * H;
    const rad = 4.5 + weight * 4.5;
    const gGlow = emissiveCtx.createRadialGradient(cx, cy, 0.4, cx, cy, rad);
    gGlow.addColorStop(0, `rgba(255, 244, 196, ${0.92 * weight})`);
    gGlow.addColorStop(0.35, `rgba(245, 188, 82, ${0.55 * weight})`);
    gGlow.addColorStop(1, 'rgba(200, 164, 93, 0)');
    emissiveCtx.fillStyle = gGlow;
    emissiveCtx.beginPath();
    emissiveCtx.arc(cx, cy, rad, 0, Math.PI * 2);
    emissiveCtx.fill();
  }
  emissiveCtx.globalCompositeOperation = 'source-over';

  const wrapTex = (canvas: HTMLCanvasElement, isSrgb: boolean) => {
    const t = new THREE.CanvasTexture(canvas);
    if (isSrgb) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  };

  const colorMap = wrapTex(colorCanvas, true);
  const bumpMap = wrapTex(bumpCanvas, false);
  const roughnessMap = wrapTex(roughCanvas, false);
  const emissiveMap = wrapTex(emissiveCanvas, true);
  const cloudMap = wrapTex(cloudCanvas, true);

  const vertexShader = `
    varying vec3 vNormalView;
    varying vec3 vViewDir;
    void main() {
      vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
      vNormalView = normalize(normalMatrix * normal);
      vViewDir = normalize(-mvPos.xyz);
      gl_Position = projectionMatrix * mvPos;
    }
  `;

  const innerAtmosphereMat = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: `
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        float ndv = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
        float rim = pow(1.0 - ndv, 2.45);
        vec3 col = mix(vec3(0.14, 0.68, 0.98), vec3(0.48, 0.92, 1.0), rim);
        gl_FragColor = vec4(col * 1.25, rim * 0.72);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    depthWrite: false,
  });

  const outerAtmosphereMat = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: `
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        float ndv = clamp(dot(-normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
        float halo = pow(ndv, 2.15) * smoothstep(0.0, 0.44, ndv);
        vec3 col = mix(vec3(0.06, 0.52, 0.96), vec3(0.38, 0.88, 1.0), ndv);
        gl_FragColor = vec4(col * 1.35, halo * 0.66);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    depthWrite: false,
  });

  return {
    colorMap,
    bumpMap,
    roughnessMap,
    emissiveMap,
    cloudMap,
    innerAtmosphereMat,
    outerAtmosphereMat,
    dispose: () => {
      colorMap.dispose();
      bumpMap.dispose();
      roughnessMap.dispose();
      emissiveMap.dispose();
      cloudMap.dispose();
      innerAtmosphereMat.dispose();
      outerAtmosphereMat.dispose();
    },
  };
}

function buildArcPoints(
  startLonDeg: number,
  spanDeg: number,
  radius: number,
  yOffset = 0.04,
  segments = 48,
): [number, number, number][] {
  const pts: [number, number, number][] = [];
  const count = Math.max(8, segments);
  for (let i = 0; i <= count; i++) {
    const lon = startLonDeg + (spanDeg * i) / count;
    const [x, , z] = eclipticToWorld(lon, radius, 0);
    pts.push([x, yOffset, z]);
  }
  return pts;
}

function buildCirclePoints(
  radius: number,
  segments = 128,
  y = 0,
): [number, number, number][] {
  return buildArcPoints(0, 360, radius, y, segments);
}

interface ProjectedAnchor {
  key: string;
  worldPos: [number, number, number];
}

/**
 * Zero-Portal 60fps 3D->2D Screen-Space HUD Projector.
 * Updates DOM badge transforms directly via refs inside `useFrame` without
 * creating separate ReactDOM roots or triggering React re-renders during pan/zoom/orbit.
 */
function ScreenSpaceProjector({
  anchors,
  domRefs,
}: {
  anchors: ProjectedAnchor[];
  domRefs: React.MutableRefObject<Record<string, HTMLDivElement | null>>;
}) {
  const { camera, size } = useThree();
  const scratchVec = useMemo(() => new THREE.Vector3(), []);

  useFrame(() => {
    for (const anchor of anchors) {
      const el = domRefs.current[anchor.key];
      if (!el) continue;
      scratchVec.set(anchor.worldPos[0], anchor.worldPos[1], anchor.worldPos[2]);
      scratchVec.project(camera);

      if (scratchVec.z > 1 || scratchVec.z < -1) {
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
        continue;
      }

      const px = (scratchVec.x * 0.5 + 0.5) * size.width;
      const py = (-scratchVec.y * 0.5 + 0.5) * size.height;
      el.style.opacity = '1';
      el.style.pointerEvents = 'auto';
      el.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;
    }
  });

  return null;
}

interface SafariGestureEvent extends Event {
  scale: number;
  clientX: number;
  clientY: number;
}

const SIDEBAR_TRANSITION_MS = 380;

/**
 * Analytic Newton-Raphson solver matching browser CSS compositor cubic-bezier(x1, y1, x2, y2)
 * so Three.js camera viewOffset glides in exact sub-pixel lockstep with the sliding drawer.
 */
function evalCubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  u: number,
): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  let s = u;
  for (let i = 0; i < 6; i++) {
    const x = ((ax * s + bx) * s + cx) * s - u;
    if (Math.abs(x) < 1e-6) break;
    const dx = (3 * ax * s + 2 * bx) * s + cx;
    if (Math.abs(dx) < 1e-6) break;
    s -= x / dx;
  }
  s = s < 0 ? 0 : s > 1 ? 1 : s;
  return ((ay * s + by) * s + cy) * s;
}

function computeDesktopDrawerOverlapPx(
  isSidebarCollapsed: boolean,
  canvasWidth: number,
): number {
  if (typeof window === 'undefined') return 0;
  const vw = window.innerWidth;
  if (vw < 1024 || isSidebarCollapsed) return 0;
  const railPx = Math.max(0, vw - canvasWidth);
  const totalExpandedPx = Math.min(vw / 3, 800);
  return Math.max(0, totalExpandedPx - railPx);
}

function applyCameraHorizontalCenterShift(
  camera: THREE.Camera,
  width: number,
  height: number,
  drawerOverlapPx: number,
): void {
  if (!(camera instanceof THREE.PerspectiveCamera)) return;
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  // Balance vertical projection center between flush top bezel (~31px) and 1-line flush bottom bezel (~41px)
  const bottomDockOffsetY = h >= 560 ? 6 : 4;
  camera.setViewOffset(w, h, -drawerOverlapPx * 0.5, bottomDockOffsetY, w, h);
}

/**
 * Apple MacBook ProMotion Trackpad & Precision Camera Rig:
 * - Two-finger trackpad glide (deltaX, deltaY): 1:1 natural 360° panning across the ecliptic plane
 * - Two-finger pinch (ctrlKey wheel + Safari GestureEvent) or Cmd/Alt + scroll: cursor-anchored zoom
 * - One-finger click-drag: 3D orbit/tilt (via OrbitControls)
 * - Shift + drag / right-click drag: ecliptic plane pan (via OrbitControls)
 * - Preset triggers: smooth damped glide to 3D Perspective, Top-Down, or Recenter (0,0,0)
 * - Sidebar drawer glide: smooth 380ms cubic-bezier frustum centering via camera.setViewOffset
 */
function TrackpadCameraRig({
  presetTrigger,
  controlsRef,
  inputMode,
  isSidebarCollapsed,
}: {
  presetTrigger: { mode: 'PERSPECTIVE' | 'TOPDOWN' | 'RECENTER'; seq: number };
  controlsRef: React.RefObject<OrbitControlsImpl | null>;
  inputMode: PointerInputMode;
  isSidebarCollapsed: boolean;
}) {
  const { camera, size, gl } = useThree();
  const targetCamPos = useRef<THREE.Vector3 | null>(null);
  const targetLookAt = useRef<THREE.Vector3 | null>(null);
  const didInitRef = useRef(false);
  const lastHandledPresetSeq = useRef(0);
  const isSidebarCollapsedRef = useRef(isSidebarCollapsed);
  isSidebarCollapsedRef.current = isSidebarCollapsed;

  const drawerAnimRef = useRef<{
    fromPx: number;
    toPx: number;
    currentPx: number;
    startMs: number;
    durationMs: number;
    isAnimating: boolean;
    initialized: boolean;
    lastCollapsed: boolean;
  }>({
    fromPx: 0,
    toPx: 0,
    currentPx: 0,
    startMs: 0,
    durationMs: SIDEBAR_TRANSITION_MS,
    isAnimating: false,
    initialized: false,
    lastCollapsed: isSidebarCollapsed,
  });

  // Zero-allocation trackpad velocity accumulators
  const pendingPan = useRef(new THREE.Vector3());
  const pendingLogZoom = useRef(0);
  const zoomCursorNDC = useRef(new THREE.Vector2(0, 0));
  const inSafariGesture = useRef(false);
  const lastGestureScale = useRef(1);

  const scratchRight = useMemo(() => new THREE.Vector3(), []);
  const scratchForward = useMemo(() => new THREE.Vector3(), []);
  const scratchStep = useMemo(() => new THREE.Vector3(), []);
  const scratchNextTarget = useMemo(() => new THREE.Vector3(), []);
  const scratchOffset = useMemo(() => new THREE.Vector3(), []);
  const scratchHit = useMemo(() => new THREE.Vector3(), []);
  const raycaster = useMemo(() => new THREE.Raycaster(), []);

  // Synchronize camera frustum center offset with the sliding side panel
  useLayoutEffect(() => {
    const anim = drawerAnimRef.current;
    const targetOverlap = computeDesktopDrawerOverlapPx(isSidebarCollapsed, size.width);

    if (!anim.initialized) {
      anim.initialized = true;
      anim.fromPx = targetOverlap;
      anim.toPx = targetOverlap;
      anim.currentPx = targetOverlap;
      anim.lastCollapsed = isSidebarCollapsed;
      anim.isAnimating = false;
      applyCameraHorizontalCenterShift(camera, size.width, size.height, targetOverlap);
      return;
    }

    if (anim.lastCollapsed !== isSidebarCollapsed) {
      const prefersReduced =
        typeof window !== 'undefined' &&
        (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
      anim.lastCollapsed = isSidebarCollapsed;
      anim.fromPx = anim.currentPx;
      anim.toPx = targetOverlap;
      anim.startMs = performance.now();
      anim.durationMs = prefersReduced ? 0 : SIDEBAR_TRANSITION_MS;
      if (anim.durationMs === 0 || Math.abs(anim.toPx - anim.fromPx) < 0.1) {
        anim.currentPx = targetOverlap;
        anim.isAnimating = false;
        applyCameraHorizontalCenterShift(camera, size.width, size.height, targetOverlap);
      } else {
        anim.isAnimating = true;
      }
      return;
    }

    // Window resize while stationary or mid-flight
    anim.toPx = targetOverlap;
    if (!anim.isAnimating) {
      anim.currentPx = targetOverlap;
      applyCameraHorizontalCenterShift(camera, size.width, size.height, targetOverlap);
    }
  }, [isSidebarCollapsed, size.width, size.height, camera]);

  useEffect(() => {
    const overlap = computeDesktopDrawerOverlapPx(
      isSidebarCollapsedRef.current,
      size.width,
    );
    const visibleWidth = Math.max(320, size.width - overlap);
    const aspect = Math.max(0.75, visibleWidth / Math.max(1, size.height));
    const scale = Math.max(1, 1.68 / aspect);
    if (!didInitRef.current) {
      didInitRef.current = true;
      camera.position.set(0, 31.5 * scale, 34.5 * scale);
      camera.updateProjectionMatrix();
      return;
    }
    if (
      presetTrigger.seq === 0 ||
      presetTrigger.seq === lastHandledPresetSeq.current
    ) {
      return;
    }
    lastHandledPresetSeq.current = presetTrigger.seq;

    pendingPan.current.set(0, 0, 0);
    pendingLogZoom.current = 0;
    targetLookAt.current = new THREE.Vector3(0, 0, 0);

    if (presetTrigger.mode === 'TOPDOWN') {
      const topY = 74 * Math.max(1, 1.05 / aspect);
      targetCamPos.current = new THREE.Vector3(0, topY, 0.01);
    } else if (presetTrigger.mode === 'RECENTER') {
      const curControls = controlsRef.current;
      if (curControls) {
        // Preserve current viewing angle if user only wants to recenter, or restore comfortable distance
        const curOffset = camera.position.clone().sub(curControls.target);
        const clampedLen = THREE.MathUtils.clamp(curOffset.length(), 22, 78);
        curOffset.setLength(clampedLen);
        targetCamPos.current = curOffset;
      } else {
        targetCamPos.current = new THREE.Vector3(0, 31.5 * scale, 34.5 * scale);
      }
    } else {
      targetCamPos.current = new THREE.Vector3(0, 31.5 * scale, 34.5 * scale);
    }
  }, [presetTrigger, size.width, size.height, camera, controlsRef]);

  useEffect(() => {
    const dom = gl.domElement;

    const updateCursorNDC = (clientX: number, clientY: number) => {
      const rect = dom.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        zoomCursorNDC.current.set(
          ((clientX - rect.left) / rect.width) * 2 - 1,
          -((clientY - rect.top) / rect.height) * 2 + 1,
        );
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      // Cancel any active preset animation immediately when user touches trackpad
      targetCamPos.current = null;
      targetLookAt.current = null;

      updateCursorNDC(e.clientX, e.clientY);

      const modeMult = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
      const dx = e.deltaX * modeMult;
      const dy = e.deltaY * modeMult;

      const isPinchOrModZoom = e.ctrlKey || e.metaKey || e.altKey;
      const isMouseWheelZoom = inputMode === 'MOUSE' && !e.shiftKey;

      if (isPinchOrModZoom || isMouseWheelZoom) {
        if (inSafariGesture.current && e.ctrlKey) return;
        const zoomSens = e.ctrlKey ? 0.0105 : 0.0024;
        const impulse = THREE.MathUtils.clamp(dy * zoomSens, -0.24, 0.24);
        pendingLogZoom.current += impulse;
        return;
      }

      // Two-finger MacBook Trackpad 360° Pan / Track along the ecliptic plane
      const controls = controlsRef.current;
      const dist = controls
        ? camera.position.distanceTo(controls.target)
        : camera.position.length();
      const panScale = Math.max(0.004, dist * 0.00145);

      // Singularity-free horizontal basis from camera.matrixWorld column 0 (screen right)
      scratchRight.setFromMatrixColumn(camera.matrixWorld, 0);
      scratchRight.y = 0;
      if (scratchRight.lengthSq() < 1e-6) {
        scratchRight.set(1, 0, 0);
      } else {
        scratchRight.normalize();
      }
      // Screen-up projected onto ecliptic floor: WORLD_UP x rightXZ
      scratchForward.crossVectors(WORLD_UP, scratchRight).normalize();

      pendingPan.current.addScaledVector(scratchRight, dx * panScale);
      pendingPan.current.addScaledVector(scratchForward, -dy * panScale);
    };

    const onGestureStart = (ev: Event) => {
      const e = ev as SafariGestureEvent;
      e.preventDefault();
      inSafariGesture.current = true;
      lastGestureScale.current = e.scale || 1;
      targetCamPos.current = null;
      targetLookAt.current = null;
      updateCursorNDC(e.clientX, e.clientY);
    };

    const onGestureChange = (ev: Event) => {
      const e = ev as SafariGestureEvent;
      e.preventDefault();
      updateCursorNDC(e.clientX, e.clientY);
      const curScale = Math.max(0.05, e.scale || 1);
      const ratio = lastGestureScale.current / curScale;
      lastGestureScale.current = curScale;
      pendingLogZoom.current += THREE.MathUtils.clamp(Math.log(ratio), -0.24, 0.24);
    };

    const onGestureEnd = (ev: Event) => {
      ev.preventDefault();
      inSafariGesture.current = false;
    };

    dom.addEventListener('wheel', onWheel, { passive: false });
    dom.addEventListener('gesturestart', onGestureStart, { passive: false });
    dom.addEventListener('gesturechange', onGestureChange, { passive: false });
    dom.addEventListener('gestureend', onGestureEnd, { passive: false });

    return () => {
      dom.removeEventListener('wheel', onWheel);
      dom.removeEventListener('gesturestart', onGestureStart);
      dom.removeEventListener('gesturechange', onGestureChange);
      dom.removeEventListener('gestureend', onGestureEnd);
    };
  }, [gl, camera, controlsRef, inputMode, scratchRight, scratchForward]);

  useFrame((_, delta) => {
    // 0. Sub-pixel horizontal frustum centering glide synchronized with sliding side panel
    const anim = drawerAnimRef.current;
    if (anim.isAnimating) {
      const u = (performance.now() - anim.startMs) / Math.max(1, anim.durationMs);
      if (u >= 1) {
        anim.currentPx = anim.toPx;
        anim.isAnimating = false;
      } else {
        const eased = evalCubicBezier(0.22, 1, 0.36, 1, u);
        anim.currentPx = anim.fromPx + (anim.toPx - anim.fromPx) * eased;
      }
      applyCameraHorizontalCenterShift(camera, size.width, size.height, anim.currentPx);
    }

    const controls = controlsRef.current;
    const dt = Math.min(0.1, delta);

    if (targetCamPos.current) {
      camera.position.lerp(targetCamPos.current, Math.min(1, dt * 6.0));
      if (controls && targetLookAt.current) {
        controls.target.lerp(targetLookAt.current, Math.min(1, dt * 6.5));
        controls.update();
      }
      if (
        camera.position.distanceTo(targetCamPos.current) < 0.12 &&
        (!controls || !targetLookAt.current || controls.target.distanceTo(targetLookAt.current) < 0.08)
      ) {
        targetCamPos.current = null;
        targetLookAt.current = null;
      }
      return;
    }

    if (!controls) return;

    // 1. Critically-damped two-finger Pan application
    if (pendingPan.current.lengthSq() > 1e-7) {
      const alpha = 1 - Math.exp(-dt * 28);
      scratchStep.copy(pendingPan.current).multiplyScalar(alpha);
      pendingPan.current.sub(scratchStep);

      scratchNextTarget.copy(controls.target).add(scratchStep);
      const r = Math.hypot(scratchNextTarget.x, scratchNextTarget.z);
      const maxPanR = 28.5;
      if (r > maxPanR) {
        scratchNextTarget.x *= maxPanR / r;
        scratchNextTarget.z *= maxPanR / r;
        scratchStep.copy(scratchNextTarget).sub(controls.target);
      }

      controls.target.add(scratchStep);
      camera.position.add(scratchStep);
      controls.update();
    }

    // 2. Critically-damped cursor-anchored Pinch / Modifier Zoom
    if (Math.abs(pendingLogZoom.current) > 1e-5) {
      const alpha = 1 - Math.exp(-dt * 24);
      const dLog = pendingLogZoom.current * alpha;
      pendingLogZoom.current -= dLog;

      scratchOffset.copy(camera.position).sub(controls.target);
      const curDist = scratchOffset.length();
      const nextDist = THREE.MathUtils.clamp(curDist * Math.exp(dLog), 4.8, 104);
      const scaleRatio = nextDist / Math.max(0.001, curDist);

      // Glide target toward hovered ecliptic point when zooming in
      if (dLog < 0 && curDist > 5.2) {
        raycaster.setFromCamera(zoomCursorNDC.current, camera);
        if (raycaster.ray.intersectPlane(ECLIPTIC_PLANE, scratchHit)) {
          const pull = (1 - scaleRatio) * 0.58;
          scratchStep.copy(scratchHit).sub(controls.target).multiplyScalar(pull);
          scratchStep.y = 0;
          controls.target.add(scratchStep);
          const tr = Math.hypot(controls.target.x, controls.target.z);
          if (tr > 28.5) {
            controls.target.x *= 28.5 / tr;
            controls.target.z *= 28.5 / tr;
          }
        }
      }

      scratchOffset.multiplyScalar(scaleRatio);
      camera.position.copy(controls.target).add(scratchOffset);
      controls.update();
    }
  });

  return null;
}

/**
 * 4-Tier Stratified 3D Aspect Chord Architecture:
 * - GRAND (1–5Y+): High vaulted arch, dual-layer halo + thick core beam, dual energy pulses
 * - CYCLICAL (3–12M / Nodal / Eclipse): Elevated structural arch, bold solid beam + pulse
 * - SWING (2–8W): Mid-height crisp tactical chord
 * - DAILY (Hours–Days / Lunar): Flat floor hairline dashed thread, zero clutter pulses
 */
function AspectBeam3D({
  aspect,
  posA,
  posB,
  dimmed,
  isFocusedBodyAspect,
  isHovered,
  isConnectedToHoveredBody,
  onHoverStart,
  onHoverEnd,
  onSelectAspect,
}: {
  aspect: ActiveAspect;
  posA: [number, number, number];
  posB: [number, number, number];
  dimmed: boolean;
  isFocusedBodyAspect: boolean;
  isHovered: boolean;
  isConnectedToHoveredBody: boolean;
  onHoverStart: (aspectId: string) => void;
  onHoverEnd: (aspectId: string, e: ThreeEvent<PointerEvent>) => void;
  onSelectAspect: (bodyId: BodyId) => void;
}) {
  const pulseARef = useRef<THREE.Mesh>(null);
  const pulseBRef = useRef<THREE.Mesh>(null);
  const scale = aspect.influenceScale;

  const { curve, points, hitSegments } = useMemo(() => {
    const vA = new THREE.Vector3(...posA);
    const vB = new THREE.Vector3(...posB);
    const mid = vA.clone().add(vB).multiplyScalar(0.5);
    const chordDist = vA.distanceTo(vB);

    // Stratified vault height so Grand & Cyclical arches tower cleanly above Daily floor threads
    const archPeak =
      scale === 'GRAND'
        ? Math.min(2.6, 0.55 + chordDist * 0.058)
        : scale === 'CYCLICAL'
          ? Math.min(1.85, 0.36 + chordDist * 0.044)
          : scale === 'SWING'
            ? Math.min(1.0, 0.16 + chordDist * 0.024)
            : 0.06;

    // Smoothly vault opposition chords cleanly over the enlarged r=1.48 Centerpiece Earth
    const originDistXZ = Math.hypot(mid.x, mid.z);
    const centerClearance =
      originDistXZ < 2.65 ? 3.88 * (1 - originDistXZ / 2.65) : 0;

    mid.y += Math.max(archPeak, centerClearance);
    const qCurve = new THREE.QuadraticBezierCurve3(vA, mid, vB);
    const sampled = qCurve
      .getPoints(scale === 'DAILY' ? 20 : 38)
      .map((p) => [p.x, p.y, p.z] as [number, number, number]);

    // 4-segment invisible curved cylinder collider (zero geometry allocations)
    const segCount = 4;
    const tMin = 0.07;
    const tSpan = 0.86;
    const hitRadius =
      scale === 'GRAND'
        ? 0.42
        : scale === 'CYCLICAL'
          ? 0.36
          : scale === 'SWING'
            ? 0.3
            : 0.25;
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const segments: Array<{
      pos: [number, number, number];
      quat: THREE.Quaternion;
      scale: [number, number, number];
    }> = [];

    for (let i = 0; i < segCount; i++) {
      const u0 = tMin + (tSpan * i) / segCount;
      const u1 = tMin + (tSpan * (i + 1)) / segCount;
      qCurve.getPoint(u0, p0);
      qCurve.getPoint(u1, p1);
      const len = p0.distanceTo(p1);
      if (len < 1e-3) continue;
      dir.subVectors(p1, p0).divideScalar(len);
      segments.push({
        pos: [(p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5, (p0.z + p1.z) * 0.5],
        quat: new THREE.Quaternion().setFromUnitVectors(WORLD_UP, dir),
        scale: [hitRadius, len * 1.04, hitRadius],
      });
    }

    return { curve: qCurve, points: sampled, hitSegments: segments };
  }, [posA, posB, scale]);

  const showPulses =
    !dimmed &&
    (isHovered ||
      scale === 'GRAND' ||
      scale === 'CYCLICAL' ||
      (scale === 'SWING' && aspect.intensity > 0.35 && aspect.state === 'APPLYING') ||
      isFocusedBodyAspect);

  useFrame(({ clock }) => {
    if (!showPulses) return;
    const speed = isHovered ? 0.55 : scale === 'GRAND' ? 0.28 : scale === 'CYCLICAL' ? 0.38 : 0.5;
    const t = (clock.getElapsedTime() * (speed + aspect.intensity * 0.35)) % 1;
    const u1 = aspect.state === 'APPLYING' ? t * 0.5 : 0.5 - t * 0.5;
    const u2 = aspect.state === 'APPLYING' ? 1 - t * 0.5 : 0.5 + t * 0.5;

    if (pulseARef.current) {
      pulseARef.current.position.copy(curve.getPoint(u1));
    }
    if (pulseBRef.current) {
      pulseBRef.current.position.copy(curve.getPoint(u2));
    }
  });

  // Strict visual weight hierarchy across the 4 timeframes
  let lineWidth = 1.0;
  let baseOpacity = 0.25;
  let glowWidth = 0;

  if (dimmed) {
    lineWidth = 0.55;
    baseOpacity = 0.045;
  } else if (scale === 'GRAND') {
    lineWidth = 2.8 + aspect.intensity * 2.4;
    baseOpacity = Math.min(0.98, 0.58 + aspect.intensity * 0.42);
    glowWidth = lineWidth * 2.3;
  } else if (scale === 'CYCLICAL') {
    lineWidth = 2.1 + aspect.intensity * 2.0;
    baseOpacity = Math.min(0.95, 0.46 + aspect.intensity * 0.48);
    glowWidth = aspect.isHard || aspect.isCriticalConjunction ? lineWidth * 2.0 : 0;
  } else if (scale === 'SWING') {
    lineWidth = 1.15 + aspect.intensity * 1.25;
    baseOpacity = Math.min(0.74, 0.24 + aspect.intensity * 0.46);
  } else {
    // DAILY / Lunar transient: whispered fine dashed chord unless explicitly inspecting body
    lineWidth = isFocusedBodyAspect ? 1.35 : 0.7 + aspect.intensity * 0.4;
    baseOpacity = isFocusedBodyAspect
      ? 0.62
      : Math.min(0.26, 0.09 + aspect.intensity * 0.17);
  }

  if (!dimmed && isHovered) {
    lineWidth = Math.max(3.4, lineWidth * 1.55);
    baseOpacity = 1.0;
    glowWidth = Math.max(lineWidth * 2.75, 7.8);
  } else if (!dimmed && isConnectedToHoveredBody) {
    lineWidth = Math.max(1.6, lineWidth * 1.18);
    baseOpacity = Math.min(0.96, baseOpacity + 0.26);
    glowWidth = Math.max(glowWidth, lineWidth * 1.85);
  }

  const isDashedDaily =
    scale === 'DAILY' && !isFocusedBodyAspect && !isHovered && !isConnectedToHoveredBody;
  const pulseRadius =
    isHovered
      ? 0.18
      : scale === 'GRAND'
        ? 0.14 + aspect.intensity * 0.09
        : scale === 'CYCLICAL'
          ? 0.11 + aspect.intensity * 0.08
          : 0.08 + aspect.intensity * 0.05;

  return (
    <group>
      {glowWidth > 0 && !dimmed && (
        <Line
          points={points}
          color={isHovered ? '#FFF3D6' : aspect.color}
          lineWidth={glowWidth}
          transparent
          opacity={isHovered ? 0.36 : baseOpacity * 0.24}
        />
      )}
      <Line
        points={points}
        color={aspect.color}
        lineWidth={lineWidth}
        dashed={isDashedDaily}
        dashSize={0.35}
        gapSize={0.28}
        transparent
        opacity={baseOpacity}
      />

      {/* Invisible 3D curved cylinder colliders for effortless line hover & click */}
      {!dimmed &&
        hitSegments.map((seg, idx) => (
          <mesh
            key={idx}
            position={seg.pos}
            quaternion={seg.quat}
            scale={seg.scale}
            geometry={UNIT_HIT_CYLINDER}
            material={INVISIBLE_HIT_MAT}
            userData={{ hoverKey: `aspect:${aspect.id}` }}
            onPointerOver={(e) => {
              e.stopPropagation();
              onHoverStart(aspect.id);
            }}
            onPointerMove={(e) => {
              e.stopPropagation();
              onHoverStart(aspect.id);
            }}
            onPointerOut={(e) => {
              onHoverEnd(aspect.id, e);
            }}
            onClick={(e) => {
              if (e.delta > 5) return;
              e.stopPropagation();
              onSelectAspect(aspect.bodyA);
            }}
          />
        ))}

      {aspect.type === 'CONJUNCTION' && !dimmed && (scale !== 'DAILY' || isHovered) && (
        <mesh
          position={[
            (posA[0] + posB[0]) * 0.5,
            (posA[1] + posB[1]) * 0.5 + 0.05,
            (posA[2] + posB[2]) * 0.5,
          ]}
          rotation={[-Math.PI / 2, 0, 0]}
        >
          <ringGeometry
            args={[
              scale === 'GRAND' ? 0.72 : 0.55,
              (scale === 'GRAND' ? 1.15 : 0.88) + aspect.intensity * 0.35 + (isHovered ? 0.22 : 0),
              36,
            ]}
          />
          <meshBasicMaterial
            color={aspect.isCriticalConjunction ? '#FB7185' : '#FACC15'}
            transparent
            opacity={isHovered ? 0.92 : 0.4 + aspect.intensity * 0.5}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}
      {showPulses && (
        <>
          <mesh ref={pulseARef}>
            <sphereGeometry args={[pulseRadius, 10, 10]} />
            <meshBasicMaterial
              color={isHovered ? '#FFF8E7' : aspect.color}
              transparent
              opacity={isHovered ? 1 : aspect.state === 'APPLYING' ? 0.95 : 0.55}
            />
          </mesh>
          {(scale === 'GRAND' || scale === 'CYCLICAL' || isHovered) && (
            <mesh ref={pulseBRef}>
              <sphereGeometry args={[pulseRadius, 10, 10]} />
              <meshBasicMaterial
                color={isHovered ? '#FFF8E7' : aspect.color}
                transparent
                opacity={isHovered ? 1 : aspect.state === 'APPLYING' ? 0.95 : 0.55}
              />
            </mesh>
          )}
        </>
      )}
    </group>
  );
}

const NOOP_RAYCAST: THREE.Object3D['raycast'] = () => {};

function DeepSpaceStarfield3D() {
  const celestialGroupRef = useRef<THREE.Group>(null);
  const starfield = useMemo(() => createDeepSpaceStarfieldAssets(), []);

  useEffect(() => {
    return () => {
      starfield.dispose();
    };
  }, [starfield]);

  useFrame(({ clock, gl }) => {
    const t = clock.getElapsedTime();
    const pr = Math.min(gl.getPixelRatio(), 2);
    starfield.update(t, pr);
    if (celestialGroupRef.current) {
      // Majestic sidereal drift across the 360° celestial sphere
      celestialGroupRef.current.rotation.y = t * 0.00085;
    }
  });

  return (
    <>
      <group ref={celestialGroupRef}>
        {/* Layer 1: Deep Galactic Star-Cloud & Dust-Reddened Background Starbed */}
        <points
          geometry={starfield.deepStarsGeometry}
          material={starfield.deepStarsMaterial}
          renderOrder={-18}
          frustumCulled={false}
          raycast={NOOP_RAYCAST}
        />
        {/* Layer 2: 3D Volumetric Interstellar Dust Lanes, Bok Globules & Nebula Quad Sheets */}
        <mesh
          geometry={starfield.volumetricNebulaGeometry}
          material={starfield.volumetricNebulaMaterial}
          renderOrder={-16}
          frustumCulled={false}
          raycast={NOOP_RAYCAST}
        />
        {/* Layer 3: Foreground 3D Parallax Stars, 14 Open Clusters & 4-Point Diffraction Beacons */}
        <points
          geometry={starfield.foregroundStarsGeometry}
          material={starfield.foregroundStarsMaterial}
          renderOrder={-14}
          frustumCulled={false}
          raycast={NOOP_RAYCAST}
        />
      </group>

      {/* Layer 4: Living 3D Cosmic & Zodiacal Space-Dust Simulation with Bokeh Discs */}
      <points
        geometry={starfield.cosmicDustGeometry}
        material={starfield.cosmicDustMaterial}
        renderOrder={-12}
        frustumCulled={false}
        raycast={NOOP_RAYCAST}
      />
    </>
  );
}

const EARTH_AXIAL_TILT_RAD = (23.44 * Math.PI) / 180;

function EarthCenterpiece3D({
  mode,
  earthAssets,
  onClearFocus,
}: {
  mode: 'GEOCENTRIC' | 'HELIOCENTRIC';
  earthAssets: ProceduralEarthAssets;
  onClearFocus?: () => void;
}) {
  const globeRef = useRef<THREE.Mesh>(null);
  const cloudsRef = useRef<THREE.Mesh>(null);
  const meridianGimbalRef = useRef<THREE.Mesh>(null);
  const [isHovered, setIsHovered] = useState(false);

  const helioLunarTrackPts = useMemo(() => buildCirclePoints(1.04, 56, 0), []);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (globeRef.current) {
      globeRef.current.rotation.y = 1.15 + t * 0.085;
    }
    if (cloudsRef.current) {
      cloudsRef.current.rotation.y = 1.4 + t * 0.12;
    }
    if (meridianGimbalRef.current) {
      meridianGimbalRef.current.rotation.y = t * 0.035;
    }
  });

  const isGeo = mode === 'GEOCENTRIC';
  const globeRadius = isGeo ? 1.48 : 0.5;
  const hoverScale = isHovered && isGeo ? 1.04 : 1.0;

  return (
    <group
      position={[0, 0, 0]}
      onPointerOver={
        isGeo
          ? (e) => {
              e.stopPropagation();
              setIsHovered(true);
            }
          : undefined
      }
      onPointerOut={
        isGeo
          ? () => {
              setIsHovered(false);
            }
          : undefined
      }
      onClick={
        isGeo && onClearFocus
          ? (e) => {
              if (e.delta <= 5) {
                e.stopPropagation();
                onClearFocus();
              }
            }
          : undefined
      }
    >
      {/* Dedicated crisp cool-daylight & ocean specular fill light for the centerpiece */}
      {isGeo && (
        <pointLight
          position={[2.5, 3.6, 3.0]}
          intensity={1.65}
          distance={10.2}
          decay={2}
          color="#E0F7FF"
        />
      )}

      {/* Heliocentric Lunar Satellite Mini-Orbit Ring around Earth */}
      {!isGeo && (
        <Line
          points={helioLunarTrackPts}
          color="#94A3B8"
          lineWidth={1.1}
          dashed
          dashSize={0.14}
          gapSize={0.11}
          transparent
          opacity={0.42}
        />
      )}

      {/* Ecliptic Sanctuary Plinth & Azure Floor Aura (Geocentric Origin) */}
      {isGeo && (
        <group position={[0, 0.008, 0]}>
          {/* Soft turquoise-azure radial aura anchoring Earth at the center */}
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[1.05, 2.56, 96]} />
            <meshBasicMaterial
              color="#0EA5E9"
              transparent
              opacity={isHovered ? 0.22 : 0.15}
              blending={THREE.AdditiveBlending}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
          {/* Inner brushed-gold vernier ring */}
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[2.04, 2.1, 96]} />
            <meshBasicMaterial
              color="#E3C582"
              transparent
              opacity={0.58}
              side={THREE.DoubleSide}
            />
          </mesh>
          {/* Outer sculpted brass sanctuary boundary meeting the 12 zodiac spokes */}
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[2.56, 2.65, 96]} />
            <meshBasicMaterial
              color="#C8A45D"
              transparent
              opacity={isHovered ? 0.92 : 0.72}
              side={THREE.DoubleSide}
            />
          </mesh>
          {/* 4 Cardinal Equinox / Solstice Brass Pips (0° Ari, 0° Can, 0° Lib, 0° Cap) */}
          {[0, 90, 180, 270].map((deg) => {
            const p = eclipticToWorld(deg, 2.605, 0);
            return (
              <mesh key={deg} position={[p[0], 0.03, p[2]]}>
                <sphereGeometry args={[0.07, 12, 12]} />
                <meshStandardMaterial
                  color="#F3DC9F"
                  emissive="#C8A45D"
                  emissiveIntensity={0.85}
                  metalness={0.85}
                  roughness={0.2}
                />
              </mesh>
            );
          })}
        </group>
      )}

      {/* Tilted 23.44° Axial Obliquity Group: Globe + Drifting Clouds + Atmosphere + Equatorial Ring */}
      <group scale={hoverScale} rotation={[0, 0, -EARTH_AXIAL_TILT_RAD]}>
        {/* Textured Blue Marble Globe (Vibrant Sapphire/Turquoise Oceans, Emerald/Gold Continents, City Lights) */}
        <mesh ref={globeRef}>
          <sphereGeometry args={[globeRadius, isGeo ? 64 : 40, isGeo ? 48 : 30]} />
          <meshStandardMaterial
            map={earthAssets.colorMap}
            bumpMap={earthAssets.bumpMap}
            bumpScale={isGeo ? 0.058 : 0.028}
            roughnessMap={earthAssets.roughnessMap}
            roughness={0.88}
            metalness={0.08}
            emissiveMap={earthAssets.emissiveMap}
            emissive="#FFFFFF"
            emissiveIntensity={isHovered ? 0.94 : 0.76}
          />
        </mesh>

        {/* Translucent Drifting Trade-Wind & Cyclone Cloud Shell */}
        <mesh ref={cloudsRef}>
          <sphereGeometry args={[globeRadius * 1.024, isGeo ? 48 : 32, isGeo ? 36 : 24]} />
          <meshStandardMaterial
            map={earthAssets.cloudMap}
            transparent
            opacity={0.82}
            roughness={0.55}
            metalness={0.0}
            emissive="#BAE6FD"
            emissiveMap={earthAssets.cloudMap}
            emissiveIntensity={0.28}
            depthWrite={false}
          />
        </mesh>

        {/* Inner Fresnel Horizon Sheen */}
        <mesh material={earthAssets.innerAtmosphereMat}>
          <sphereGeometry args={[globeRadius * 1.042, 48, 36]} />
        </mesh>

        {/* Outer Fresnel Cyan-Sapphire Atmospheric Corona (Catches Post-Processing Bloom) */}
        <mesh material={earthAssets.outerAtmosphereMat}>
          <sphereGeometry args={[globeRadius * 1.145, 48, 36]} />
        </mesh>

        {/* Sculpted Brushed-Gold Equatorial Ring */}
        <mesh rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry
            args={[globeRadius * 1.26, isGeo ? 0.034 : 0.017, 16, 84]}
          />
          <meshStandardMaterial
            color="#F3DC9F"
            emissive="#C8A45D"
            emissiveIntensity={isHovered ? 0.55 : 0.35}
            metalness={0.88}
            roughness={0.2}
          />
        </mesh>

        {/* Polar Axis Brass Finials (North & South Pole Pivots) */}
        {isGeo && (
          <>
            <mesh position={[0, globeRadius * 1.13, 0]}>
              <cylinderGeometry args={[0.022, 0.048, 0.3, 12]} />
              <meshStandardMaterial
                color="#F3DC9F"
                emissive="#C8A45D"
                emissiveIntensity={0.4}
                metalness={0.9}
                roughness={0.2}
              />
            </mesh>
            <mesh position={[0, -globeRadius * 1.13, 0]}>
              <cylinderGeometry args={[0.048, 0.022, 0.3, 12]} />
              <meshStandardMaterial
                color="#F3DC9F"
                emissive="#C8A45D"
                emissiveIntensity={0.4}
                metalness={0.9}
                roughness={0.2}
              />
            </mesh>
          </>
        )}
      </group>

      {/* Slowly Precessing Outer Prime-Meridian Armillary Gimbal Ring (Geocentric Only) */}
      {isGeo && (
        <mesh ref={meridianGimbalRef} rotation={[0.18, 0.4, 0]}>
          <torusGeometry args={[globeRadius * 1.34, 0.018, 14, 84]} />
          <meshStandardMaterial
            color="#C8A45D"
            emissive="#8B6C35"
            emissiveIntensity={0.28}
            metalness={0.86}
            roughness={0.26}
            transparent
            opacity={0.78}
          />
        </mesh>
      )}
    </group>
  );
}

const PLANET_PHASE_OFFSETS: Record<BodyId, number> = {
  Sun: 0.0,
  Moon: 0.7,
  Mercury: 1.4,
  Venus: 2.1,
  Mars: 2.9,
  Jupiter: 0.35,
  Saturn: 1.85,
  Uranus: 3.6,
  Neptune: 4.3,
  Pluto: 0.95,
  NorthNode: 0,
  SouthNode: 3.14,
};

function CelestialBodyMesh({
  body,
  solarSuite,
  position,
  orbitRadius,
  orbitLon,
  isSelected,
  isHovered,
  isAspectEndpointHovered,
  isDimmed,
  isVocMoon,
  hasActiveEclipse,
  stemHeight,
  showStem,
  viewMode,
  onSelect,
  onHoverStart,
  onHoverEnd,
}: {
  body: BodyTelemetry;
  solarSuite: ProceduralSolarSystemSuite;
  position: [number, number, number];
  orbitRadius: number;
  orbitLon: number;
  isSelected: boolean;
  isHovered: boolean;
  isAspectEndpointHovered: boolean;
  isDimmed: boolean;
  isVocMoon: boolean;
  hasActiveEclipse: boolean;
  stemHeight: number;
  showStem: boolean;
  viewMode: ViewCoordinateMode;
  onSelect: (id: BodyId) => void;
  onHoverStart: (id: BodyId) => void;
  onHoverEnd: (id: BodyId, e: ThreeEvent<PointerEvent>) => void;
}) {
  const rxHaloRef = useRef<THREE.Mesh>(null);
  const planetGlobeRef = useRef<THREE.Mesh>(null);
  const sunGimbalRef = useRef<THREE.Mesh>(null);
  const nodeInnerRingRef = useRef<THREE.Mesh>(null);
  const scale = body.influenceScale;

  const isHelioCenterSun = viewMode === 'HELIOCENTRIC' && body.id === 'Sun';
  const isHelioSatelliteMoon = viewMode === 'HELIOCENTRIC' && body.id === 'Moon';
  const isHighlighted = isSelected || isHovered || isAspectEndpointHovered;
  const isMutedVoc = isVocMoon && !hasActiveEclipse && !isHighlighted;

  const planetAsset =
    !body.isNode && body.id !== 'Sun'
      ? solarSuite.planets[body.id as TexturedPlanetId]
      : null;

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    if (rxHaloRef.current && (body.isRetrograde || body.stationState !== 'NONE')) {
      const pulse = 1 + Math.sin(t * 4.2) * 0.14;
      rxHaloRef.current.scale.set(pulse, pulse, 1);
    }
    if (body.id === 'Sun') {
      solarSuite.sun.photosphereMat.uniforms.uTime.value = t;
      solarSuite.sun.photosphereMat.uniforms.uBrightness.value = isHighlighted
        ? 1.18
        : isDimmed
          ? 0.45
          : 1.02;
      solarSuite.sun.photosphereMat.uniforms.uOpacity.value =
        isDimmed && !isHighlighted ? 0.34 : 1.0;

      solarSuite.sun.chromosphereMat.uniforms.uTime.value = t;
      solarSuite.sun.chromosphereMat.uniforms.uOpacity.value =
        isDimmed && !isHighlighted ? 0.2 : isHighlighted || hasActiveEclipse ? 1.0 : 0.85;

      solarSuite.sun.coronaMat.uniforms.uTime.value = t;
      solarSuite.sun.coronaMat.uniforms.uOpacity.value =
        isDimmed && !isHighlighted ? 0.16 : isHighlighted || hasActiveEclipse ? 1.0 : 0.84;

      if (planetGlobeRef.current) {
        planetGlobeRef.current.rotation.y = t * solarSuite.sun.spinSpeed;
      }
      if (sunGimbalRef.current) {
        sunGimbalRef.current.rotation.y = -t * 0.032;
      }
    } else if (planetAsset && planetGlobeRef.current) {
      planetGlobeRef.current.rotation.y =
        PLANET_PHASE_OFFSETS[body.id] + t * planetAsset.spinSpeed;
    } else if (body.isNode && nodeInnerRingRef.current) {
      nodeInnerRingRef.current.rotation.x = Math.PI * 0.35 + t * 0.45;
      nodeInnerRingRef.current.rotation.z = t * 0.28;
    }
  });

  const arrowDirSign = body.isNode ? -1 : body.isRetrograde ? -1 : 1;
  const arrowLon = orbitLon + arrowDirSign * (4.9 - orbitRadius * 0.09);
  const arrowPos = eclipticToWorld(arrowLon, orbitRadius, 0);
  const arrowRad = (arrowLon * Math.PI) / 180;
  const tx = arrowDirSign * Math.sin(arrowRad);
  const tz = arrowDirSign * Math.cos(arrowRad);
  const arrowQuat = useMemo(() => {
    const dir = new THREE.Vector3(tx, 0, tz).normalize();
    return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  }, [tx, tz]);

  const rxBadgeColor =
    body.stationState !== 'NONE'
      ? '#FB7185'
      : body.isRetrograde
        ? '#EF4444'
        : '#C8A45D';

  const ribbonSegments = useMemo(() => {
    if (viewMode !== 'GEOCENTRIC' || body.ribbon.length < 2) return null;
    return body.ribbon.map((s) => eclipticToWorld(s.elon, body.trackRadius, s.elat));
  }, [viewMode, body.ribbon, body.trackRadius]);

  const scaleVisualMultiplier = isHelioSatelliteMoon
    ? 0.72
    : scale === 'GRAND'
      ? 1.18
      : scale === 'CYCLICAL'
        ? 1.1
        : scale === 'SWING'
          ? 1.0
          : isVocMoon && !hasActiveEclipse
            ? 0.84
            : 0.92;

  const hoverSelectScale = isHelioCenterSun
    ? isHovered
      ? 1.04
      : 1.0
    : isSelected
      ? 1.2
      : isHovered
        ? 1.15
        : isAspectEndpointHovered
          ? 1.08
          : 1.0;

  const baseBodyRadius = isHelioCenterSun
    ? 1.56
    : body.sphereRadius * scaleVisualMultiplier;
  const activeSphereRadius = baseBodyRadius * hoverSelectScale;

  const hitSphereScale = isHelioCenterSun
    ? 2.35
    : Math.max(0.84, baseBodyRadius * 2.05);

  return (
    <group>
      {ribbonSegments && !isDimmed && (scale !== 'DAILY' || isHighlighted) && (
        <Line
          points={ribbonSegments}
          color={body.isRetrograde ? '#F43F5E' : body.accentColor}
          lineWidth={isSelected || isHovered ? 2.4 : scale === 'GRAND' ? 1.8 : 1.3}
          transparent
          opacity={isSelected || isHovered ? 0.72 : scale === 'GRAND' ? 0.42 : 0.28}
        />
      )}

      {Math.abs(position[1]) > 0.06 && (
        <Line
          points={[
            [position[0], 0, position[2]],
            [position[0], position[1], position[2]],
          ]}
          color={body.color}
          lineWidth={1}
          transparent
          opacity={isDimmed ? 0.12 : 0.45}
        />
      )}

      {orbitRadius > 0.5 && !isDimmed && (scale !== 'DAILY' || isHighlighted) && (
        <mesh position={[arrowPos[0], 0.04, arrowPos[2]]} quaternion={arrowQuat}>
          <coneGeometry args={[0.145, 0.42, 10]} />
          <meshBasicMaterial
            color={body.isRetrograde ? '#EF4444' : '#C8A45D'}
            transparent
            opacity={body.isRetrograde ? 0.95 : 0.62}
          />
        </mesh>
      )}

      <group
        position={position}
        onClick={(e) => {
          if (e.delta > 5) return;
          e.stopPropagation();
          onSelect(body.id);
        }}
      >
        {/* Invisible enlarged 3D hit-sphere so planet hover takes clean priority over chord endpoints */}
        <mesh
          scale={hitSphereScale}
          geometry={UNIT_HIT_SPHERE}
          material={INVISIBLE_HIT_MAT}
          userData={{ hoverKey: `body:${body.id}` }}
          onPointerOver={(e) => {
            e.stopPropagation();
            onHoverStart(body.id);
          }}
          onPointerMove={(e) => {
            e.stopPropagation();
            onHoverStart(body.id);
          }}
          onPointerOut={(e) => {
            onHoverEnd(body.id, e);
          }}
          onClick={(e) => {
            if (e.delta > 5) return;
            e.stopPropagation();
            onSelect(body.id);
          }}
        />

        {/* Heliocentric Solar Sanctuary Plinth & Golden Aura when Sun is the Centerpiece */}
        {isHelioCenterSun && (
          <group position={[0, 0.008, 0]}>
            <mesh rotation={[-Math.PI / 2, 0, 0]}>
              <ringGeometry args={[1.05, 2.56, 96]} />
              <meshBasicMaterial
                color="#F59E0B"
                transparent
                opacity={isHighlighted ? 0.28 : 0.19}
                blending={THREE.AdditiveBlending}
                side={THREE.DoubleSide}
                depthWrite={false}
              />
            </mesh>
            <mesh rotation={[-Math.PI / 2, 0, 0]}>
              <ringGeometry args={[2.04, 2.1, 96]} />
              <meshBasicMaterial
                color="#FDE68A"
                transparent
                opacity={0.68}
                side={THREE.DoubleSide}
              />
            </mesh>
            <mesh rotation={[-Math.PI / 2, 0, 0]}>
              <ringGeometry args={[2.56, 2.65, 96]} />
              <meshBasicMaterial
                color="#E3C582"
                transparent
                opacity={isHighlighted ? 0.96 : 0.78}
                side={THREE.DoubleSide}
              />
            </mesh>
            {[0, 90, 180, 270].map((deg) => {
              const p = eclipticToWorld(deg, 2.605, 0);
              return (
                <mesh key={deg} position={[p[0], 0.03, p[2]]}>
                  <sphereGeometry args={[0.072, 12, 12]} />
                  <meshStandardMaterial
                    color="#FEF08A"
                    emissive="#F59E0B"
                    emissiveIntensity={1.0}
                    metalness={0.82}
                    roughness={0.18}
                  />
                </mesh>
              );
            })}
          </group>
        )}

        {/* Architectural Ecliptic Plinth for GRAND & CYCLICAL Macro Bodies */}
        {!isHelioCenterSun && (scale === 'GRAND' || scale === 'CYCLICAL') && !isDimmed && (
          <mesh position={[0, -position[1] + 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry
              args={[
                baseBodyRadius * 1.32,
                baseBodyRadius * (scale === 'GRAND' ? 1.82 : 1.62),
                48,
              ]}
            />
            <meshBasicMaterial
              color={body.isNode ? body.color : scale === 'GRAND' ? '#E3C582' : body.accentColor}
              transparent
              opacity={isHovered ? 0.78 : scale === 'GRAND' ? 0.5 : 0.4}
              side={THREE.DoubleSide}
            />
          </mesh>
        )}

        {/* 1. LUNAR NODES (Dual Sculpted Armillary Gyro-Rings + Glowing Faceted Core) */}
        {body.isNode ? (
          <group scale={hoverSelectScale}>
            <mesh rotation={[0, ((orbitLon + 90) * Math.PI) / 180, 0]}>
              <torusGeometry args={[0.62, 0.088, 18, 48]} />
              <meshStandardMaterial
                color={body.color}
                emissive={body.accentColor}
                emissiveIntensity={isHighlighted ? 1.65 : isDimmed ? 0.25 : 0.95}
                metalness={0.86}
                roughness={0.18}
                transparent={isDimmed && !isHighlighted}
                opacity={isDimmed && !isHighlighted ? 0.3 : 1}
              />
            </mesh>
            <mesh ref={nodeInnerRingRef}>
              <torusGeometry args={[0.45, 0.042, 14, 40]} />
              <meshStandardMaterial
                color="#F3DC9F"
                emissive={body.accentColor}
                emissiveIntensity={isHighlighted ? 1.15 : 0.55}
                metalness={0.88}
                roughness={0.2}
                transparent={isDimmed && !isHighlighted}
                opacity={isDimmed && !isHighlighted ? 0.25 : 0.92}
              />
            </mesh>
            <mesh>
              <octahedronGeometry args={[0.27, 0]} />
              <meshStandardMaterial
                color="#FFFBEB"
                emissive={body.color}
                emissiveIntensity={isHighlighted ? 1.8 : 1.15}
                roughness={0.15}
                metalness={0.25}
                transparent={isDimmed && !isHighlighted}
                opacity={isDimmed && !isHighlighted ? 0.3 : 1}
              />
            </mesh>
          </group>
        ) : body.id === 'Sun' ? (
          /* 2. LIVING BLAZING SOLAR STAR (Heliocentric Centerpiece r=1.56 OR Geocentric Orbiting Star r=0.64) */
          <group>
            {/* Radial Warm Sunlight Casting Outward onto Planets */}
            <pointLight
              position={[0, isHelioCenterSun ? 0.85 : 0.25, 0]}
              intensity={isHelioCenterSun ? 2.45 : isDimmed ? 0.2 : 1.05}
              distance={isHelioCenterSun ? 38 : 9.5}
              decay={isHelioCenterSun ? 1.3 : 2}
              color="#FFE8A3"
            />

            <group rotation={[0, 0, -solarSuite.sun.axialTiltRad]}>
              {/* Animated 3D GLSL Solar Photosphere Granulation & Magnetic Sunspot Core */}
              <mesh ref={planetGlobeRef} material={solarSuite.sun.photosphereMat}>
                <sphereGeometry
                  args={[
                    activeSphereRadius,
                    isHelioCenterSun ? 64 : 44,
                    isHelioCenterSun ? 48 : 32,
                  ]}
                />
              </mesh>

              {/* Inner Animated Chromosphere Spicule & Prominence Rim */}
              <mesh material={solarSuite.sun.chromosphereMat}>
                <sphereGeometry
                  args={[
                    activeSphereRadius * 1.042,
                    isHelioCenterSun ? 48 : 36,
                    isHelioCenterSun ? 36 : 28,
                  ]}
                />
              </mesh>

              {/* Outer Blazing Fresnel Solar Corona (Catches Post-Processing Bloom) */}
              <mesh material={solarSuite.sun.coronaMat}>
                <sphereGeometry
                  args={[
                    activeSphereRadius * (isHelioCenterSun ? 1.19 : 1.22),
                    isHelioCenterSun ? 48 : 36,
                    isHelioCenterSun ? 36 : 28,
                  ]}
                />
              </mesh>

              {/* Heliocentric Centerpiece Sculpted Brushed-Gold Equatorial Ring & Polar Finials */}
              {isHelioCenterSun && (
                <>
                  <mesh rotation={[Math.PI / 2, 0, 0]}>
                    <torusGeometry args={[activeSphereRadius * 1.25, 0.034, 16, 84]} />
                    <meshStandardMaterial
                      color="#FEF08A"
                      emissive="#F59E0B"
                      emissiveIntensity={isHighlighted ? 0.72 : 0.46}
                      metalness={0.88}
                      roughness={0.18}
                    />
                  </mesh>
                  <mesh position={[0, activeSphereRadius * 1.14, 0]}>
                    <cylinderGeometry args={[0.022, 0.05, 0.32, 12]} />
                    <meshStandardMaterial
                      color="#FEF08A"
                      emissive="#F59E0B"
                      emissiveIntensity={0.55}
                      metalness={0.9}
                      roughness={0.18}
                    />
                  </mesh>
                  <mesh position={[0, -activeSphereRadius * 1.14, 0]}>
                    <cylinderGeometry args={[0.05, 0.022, 0.32, 12]} />
                    <meshStandardMaterial
                      color="#FEF08A"
                      emissive="#F59E0B"
                      emissiveIntensity={0.55}
                      metalness={0.9}
                      roughness={0.18}
                    />
                  </mesh>
                </>
              )}
            </group>

            {/* Slowly Precessing Outer Solar Armillary Gimbal (Heliocentric Centerpiece) vs Ecliptic Corona Ring (Geocentric) */}
            {isHelioCenterSun ? (
              <mesh ref={sunGimbalRef} rotation={[0.2, -0.35, 0]}>
                <torusGeometry args={[activeSphereRadius * 1.33, 0.018, 14, 84]} />
                <meshStandardMaterial
                  color="#E3C582"
                  emissive="#D97706"
                  emissiveIntensity={0.38}
                  metalness={0.86}
                  roughness={0.24}
                  transparent
                  opacity={0.8}
                />
              </mesh>
            ) : (
              <mesh rotation={[-Math.PI / 2, 0, 0]}>
                <ringGeometry
                  args={[activeSphereRadius * 1.24, activeSphereRadius * 1.72, 48]}
                />
                <meshBasicMaterial
                  color="#FBBF24"
                  transparent
                  opacity={
                    isDimmed && !isHighlighted
                      ? 0.1
                      : hasActiveEclipse || isHighlighted
                        ? 0.62
                        : 0.24
                  }
                  blending={THREE.AdditiveBlending}
                  side={THREE.DoubleSide}
                  depthWrite={false}
                />
              </mesh>
            )}
          </group>
        ) : (
          /* 3. TEXTURED PLANETARY GLOBES + FRESNEL ATMOSPHERES + CASSINI / EPSILON RING SYSTEMS */
          <group
            rotation={[
              body.id === 'Saturn' ? 0.32 : body.id === 'Uranus' ? 0.22 : 0.06,
              body.id === 'Saturn' ? 0.24 : 0,
              -(planetAsset?.axialTiltRad ?? 0),
            ]}
          >
            <mesh ref={planetGlobeRef}>
              <sphereGeometry args={[activeSphereRadius, 44, 32]} />
              <meshStandardMaterial
                map={planetAsset?.colorMap}
                bumpMap={planetAsset?.bumpMap}
                bumpScale={planetAsset?.bumpScale ?? 0.03}
                roughnessMap={planetAsset?.roughnessMap}
                roughness={planetAsset?.baseRoughness ?? 0.55}
                metalness={planetAsset?.metalness ?? 0.1}
                color={isMutedVoc ? '#94A3B8' : '#FFFFFF'}
                emissiveMap={planetAsset?.emissiveMap}
                emissive={isMutedVoc ? '#64748B' : '#FFFFFF'}
                emissiveIntensity={
                  isSelected || isHovered
                    ? 1.08
                    : isAspectEndpointHovered
                      ? 0.92
                      : isDimmed
                        ? 0.16
                        : isMutedVoc
                          ? 0.28
                          : 0.76
                }
                transparent={(isDimmed || isMutedVoc) && !isHighlighted}
                opacity={
                  isHighlighted
                    ? 1
                    : isDimmed
                      ? 0.28
                      : isMutedVoc
                        ? 0.72
                        : 1
                }
              />
            </mesh>

            {/* Dual Rayleigh-Style Fresnel Atmospheric Limb Sheen & Corona */}
            {planetAsset && !isDimmed && !isMutedVoc && (
              <>
                <mesh material={planetAsset.innerAtmoMat}>
                  <sphereGeometry args={[activeSphereRadius * 1.036, 36, 28]} />
                </mesh>
                <mesh material={planetAsset.outerAtmoMat}>
                  <sphereGeometry args={[activeSphereRadius * 1.12, 36, 28]} />
                </mesh>
              </>
            )}

            {/* Saturn Multi-Band Cassini Division Ring System (Aligned in Saturn's Equatorial Plane) */}
            {body.id === 'Saturn' && planetAsset?.ringMap && (
              <mesh rotation={[-Math.PI / 2, 0, 0]}>
                <ringGeometry
                  args={[activeSphereRadius * 1.36, activeSphereRadius * 2.42, 80]}
                />
                <meshStandardMaterial
                  map={planetAsset.ringMap}
                  emissiveMap={planetAsset.ringMap}
                  emissive="#F3DC9F"
                  emissiveIntensity={isHighlighted ? 0.62 : isDimmed ? 0.12 : 0.42}
                  roughness={0.42}
                  metalness={0.16}
                  side={THREE.DoubleSide}
                  transparent
                  opacity={isDimmed && !isHighlighted ? 0.22 : 0.96}
                  depthWrite={false}
                />
              </mesh>
            )}

            {/* Uranus Sideways Translucent Cyan-Ice Epsilon Ring System */}
            {body.id === 'Uranus' && planetAsset?.ringMap && (
              <mesh rotation={[-Math.PI / 2, 0, 0]}>
                <ringGeometry
                  args={[activeSphereRadius * 1.34, activeSphereRadius * 1.82, 64]}
                />
                <meshBasicMaterial
                  map={planetAsset.ringMap}
                  side={THREE.DoubleSide}
                  transparent
                  opacity={isDimmed && !isHighlighted ? 0.16 : isHighlighted ? 0.88 : 0.64}
                  depthWrite={false}
                />
              </mesh>
            )}
          </group>
        )}

        {/* Ecliptic Retrograde / Station / Focus Halo */}
        {!isHelioCenterSun &&
          (body.isRetrograde || body.stationState !== 'NONE' || isHighlighted) && (
            <mesh ref={rxHaloRef} rotation={[-Math.PI / 2, 0, 0]}>
              <ringGeometry
                args={[
                  baseBodyRadius + 0.18,
                  baseBodyRadius + (isSelected || isHovered ? 0.42 : 0.3),
                  40,
                ]}
              />
              <meshBasicMaterial
                color={isSelected || isHovered ? '#F3DC9F' : rxBadgeColor}
                transparent
                opacity={isSelected || isHovered ? 0.94 : 0.78}
                side={THREE.DoubleSide}
              />
            </mesh>
          )}

        {showStem && (
          <Line
            points={[
              [0, activeSphereRadius + 0.1, 0],
              [0, stemHeight, 0],
            ]}
            color={
              isSelected || isHovered
                ? '#F3DC9F'
                : scale === 'GRAND'
                  ? 'rgba(227, 197, 130, 0.7)'
                  : scale === 'CYCLICAL'
                    ? 'rgba(200, 164, 93, 0.58)'
                    : scale === 'SWING'
                      ? 'rgba(148, 163, 184, 0.42)'
                      : 'rgba(100, 116, 139, 0.26)'
            }
            lineWidth={
              isSelected || isHovered
                ? 1.9
                : scale === 'GRAND'
                  ? 1.35
                  : scale === 'CYCLICAL'
                    ? 1.15
                    : 0.85
            }
            transparent
            opacity={isSelected || isHovered ? 0.95 : scale === 'DAILY' ? 0.35 : 0.65}
          />
        )}
      </group>
    </group>
  );
}

interface ComputedSceneLayout {
  visibleBodies: BodyTelemetry[];
  bodyPositions: Record<
    BodyId,
    { pos: [number, number, number]; radius: number; lon: number }
  >;
  earthHelioPos: [number, number, number];
  labelTiers: Record<BodyId, number>;
  visibleAspects: ActiveAspect[];
  helioSightlines: Array<{
    id: BodyId;
    color: string;
    points: [number, number, number][];
    bezelHit: [number, number, number];
    isRx: boolean;
    glyph: string;
    dms: string;
  }>;
  projectedAnchors: ProjectedAnchor[];
}

function AstrolabeScene({
  snapshot,
  layout,
  selectedBody,
  onSelectBody,
  hoveredTarget,
  onHoverBodyStart,
  onHoverBodyEnd,
  onHoverAspectStart,
  onHoverAspectEnd,
  showShadowZones,
  viewMode,
  labelDensity,
  activeScales,
  activeScaleBodyIds,
  inputMode,
  cameraPreset,
  onDoubleClickFloor,
  hudDomRefs,
  isSidebarCollapsed,
}: {
  snapshot: EphemerisSnapshot;
  layout: ComputedSceneLayout;
  selectedBody: BodyId | null;
  onSelectBody: (id: BodyId | null) => void;
  hoveredTarget: HoveredSceneTarget | null;
  onHoverBodyStart: (id: BodyId) => void;
  onHoverBodyEnd: (id: BodyId, e: ThreeEvent<PointerEvent>) => void;
  onHoverAspectStart: (aspectId: string) => void;
  onHoverAspectEnd: (aspectId: string, e: ThreeEvent<PointerEvent>) => void;
  showShadowZones: boolean;
  viewMode: ViewCoordinateMode;
  labelDensity: LabelDensityMode;
  activeScales: Record<InfluenceScale, boolean>;
  activeScaleBodyIds: Set<BodyId>;
  inputMode: PointerInputMode;
  cameraPreset: { mode: 'PERSPECTIVE' | 'TOPDOWN' | 'RECENTER'; seq: number };
  onDoubleClickFloor: () => void;
  hudDomRefs: React.MutableRefObject<Record<string, HTMLDivElement | null>>;
  isSidebarCollapsed: boolean;
}) {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const bezelTexture = useMemo(() => createZodiacBezelTexture(), []);
  const earthAssets = useMemo(() => createProceduralEarthAssets(), []);
  const solarSuite = useMemo(() => createProceduralSolarSystemSuite(), []);

  useEffect(() => {
    return () => {
      bezelTexture.dispose();
      earthAssets.dispose();
      solarSuite.dispose();
    };
  }, [bezelTexture, earthAssets, solarSuite]);

  const trackRadii = useMemo(() => {
    if (viewMode === 'GEOCENTRIC') {
      return snapshot.bodyList
        .filter((b) => b.id !== 'SouthNode')
        .map((b) => ({
          id: b.id,
          r: b.trackRadius,
          scale: b.influenceScale,
          isZoneDivider: b.id === 'Sun' || b.id === 'NorthNode' || b.id === 'Pluto',
        }));
    }
    return [
      { id: 'Mercury', r: 3.9, scale: 'DAILY' as InfluenceScale, isZoneDivider: false },
      { id: 'Venus', r: 5.1, scale: 'SWING' as InfluenceScale, isZoneDivider: false },
      { id: 'Earth', r: 6.5, scale: 'SWING' as InfluenceScale, isZoneDivider: true },
      { id: 'Mars', r: 8.4, scale: 'SWING' as InfluenceScale, isZoneDivider: false },
      { id: 'Jupiter', r: 10.9, scale: 'CYCLICAL' as InfluenceScale, isZoneDivider: false },
      { id: 'Saturn', r: 13.5, scale: 'CYCLICAL' as InfluenceScale, isZoneDivider: true },
      { id: 'Uranus', r: 16.8, scale: 'GRAND' as InfluenceScale, isZoneDivider: false },
      { id: 'Neptune', r: 18.7, scale: 'GRAND' as InfluenceScale, isZoneDivider: false },
      { id: 'Pluto', r: 20.5, scale: 'GRAND' as InfluenceScale, isZoneDivider: true },
    ];
  }, [snapshot.bodyList, viewMode]);

  const { nodalAxisNorthRay, nodalAxisSouthRay, nodalAxisHitSegments } = useMemo(() => {
    const pN = layout.bodyPositions.NorthNode.pos;
    const pS = layout.bodyPositions.SouthNode.pos;
    const vN = new THREE.Vector3(...pN);
    const vS = new THREE.Vector3(...pS);
    const spans: Array<[number, number]> = [
      [0.09, 0.408],
      [0.592, 0.91],
    ];
    const segs: Array<{
      pos: [number, number, number];
      quat: THREE.Quaternion;
      scale: [number, number, number];
    }> = [];
    for (const [u0, u1] of spans) {
      const a = vN.clone().lerp(vS, u0);
      const b = vN.clone().lerp(vS, u1);
      const len = a.distanceTo(b);
      if (len < 1e-3) continue;
      const dir = b.clone().sub(a).divideScalar(len);
      segs.push({
        pos: [(a.x + b.x) * 0.5, (a.y + b.y) * 0.5, (a.z + b.z) * 0.5],
        quat: new THREE.Quaternion().setFromUnitVectors(WORLD_UP, dir),
        scale: [0.28, len, 0.28],
      });
    }
    const innerN = vN.clone().lerp(vS, 0.414);
    const innerS = vN.clone().lerp(vS, 0.586);
    return {
      nodalAxisNorthRay: [pN, [innerN.x, innerN.y, innerN.z]] as [number, number, number][],
      nodalAxisSouthRay: [[innerS.x, innerS.y, innerS.z], pS] as [number, number, number][],
      nodalAxisHitSegments: segs,
    };
  }, [layout.bodyPositions]);

  // 3–6M Nodal Eclipse-Season Impact Arcs (+-12° around South Node & North Node)
  const nodalCorridorArcs = useMemo(() => {
    const snLon = snapshot.bodies.SouthNode.elon;
    const nnLon = snapshot.bodies.NorthNode.elon;
    return {
      southTrackArc: buildArcPoints(normalizeDeg(snLon - 12), 24, 15.6, 0.04, 36),
      southBezelArc: buildArcPoints(normalizeDeg(snLon - 12), 24, BEZEL_INNER - 0.25, 0.08, 36),
      northTrackArc: buildArcPoints(normalizeDeg(nnLon - 12), 24, 15.6, 0.04, 36),
      northBezelArc: buildArcPoints(normalizeDeg(nnLon - 12), 24, BEZEL_INNER - 0.25, 0.08, 36),
    };
  }, [snapshot.bodies.SouthNode.elon, snapshot.bodies.NorthNode.elon]);

  const hoveredBodyId = hoveredTarget?.kind === 'BODY' ? hoveredTarget.bodyId : null;
  const hoveredAspectId =
    hoveredTarget?.kind === 'ASPECT' ? hoveredTarget.aspectId : null;
  const isNodalAxisHovered = hoveredAspectId === NODAL_AXIS_ASPECT_ID;
  const hoveredAspectPair = useMemo(() => {
    if (!hoveredAspectId) return null;
    if (hoveredAspectId === NODAL_AXIS_ASPECT_ID) {
      return { bodyA: 'NorthNode' as BodyId, bodyB: 'SouthNode' as BodyId };
    }
    const found = layout.visibleAspects.find((a) => a.id === hoveredAspectId);
    return found ? { bodyA: found.bodyA, bodyB: found.bodyB } : null;
  }, [hoveredAspectId, layout.visibleAspects]);

  return (
    <>
      <color attach="background" args={['#07090E']} />
      <fog attach="fog" args={['#07090E', 72, 165]} />

      {/* 360° Multi-Depth 3D Parallax Starfield & Galactic Stardust Band */}
      <DeepSpaceStarfield3D />

      <ambientLight intensity={0.68} />
      <pointLight position={[0, 18, 8]} intensity={1.8} color="#FFF3D6" />
      <directionalLight position={[-18, 26, 16]} intensity={1.15} color="#E3C582" />
      <directionalLight position={[20, 12, -16]} intensity={0.55} color="#38BDF8" />

      <TrackpadCameraRig
        presetTrigger={cameraPreset}
        controlsRef={controlsRef}
        inputMode={inputMode}
        isSidebarCollapsed={isSidebarCollapsed}
      />
      <ScreenSpaceProjector anchors={layout.projectedAnchors} domRefs={hudDomRefs} />

      <OrbitControls
        ref={controlsRef}
        enableZoom={false}
        enableRotate
        enablePan
        screenSpacePanning={false}
        panSpeed={1.1}
        rotateSpeed={0.78}
        enableDamping
        dampingFactor={0.065}
        minDistance={4.8}
        maxDistance={104}
        maxPolarAngle={Math.PI * 0.478}
        minPolarAngle={0.03}
      />

      <mesh
        position={[0, -0.25, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        onClick={(e) => {
          if (e.delta <= 4) onSelectBody(null);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onDoubleClickFloor();
        }}
      >
        <circleGeometry args={[48, 64]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>

      {/* Stratified Concentric Horizon Floor Bands (Geocentric Mode) */}
      {viewMode === 'GEOCENTRIC' && (
        <group position={[0, -0.04, 0]}>
          {/* Outer Grand Secular Band (16.5 - 21.8) */}
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[16.5, BEZEL_INNER - 0.15, 128]} />
            <meshBasicMaterial
              color="#0E2235"
              transparent
              opacity={0.22}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
          {/* Cyclical & Nodal Band (11.6 - 16.5) */}
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[11.6, 16.5, 128]} />
            <meshBasicMaterial
              color="#261D11"
              transparent
              opacity={0.2}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
          {/* Swing Tactical Band (6.5 - 11.6) */}
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[6.5, 11.6, 128]} />
            <meshBasicMaterial
              color="#111827"
              transparent
              opacity={0.14}
              side={THREE.DoubleSide}
              depthWrite={false}
            />
          </mesh>
        </group>
      )}

      {/* Radial 30° Sign Spokes (Meet both Geocentric Earth & Heliocentric Sun r=2.65 Sanctuary Plinths) */}
      <group>
        {ZODIAC_SIGNS.map((s) => {
          const inner = eclipticToWorld(s.startDeg, 2.66, 0);
          const outer = eclipticToWorld(s.startDeg, BEZEL_INNER, 0);
          return (
            <Line
              key={s.index}
              points={[
                [inner[0], -0.02, inner[2]],
                [outer[0], -0.02, outer[2]],
              ]}
              color="rgba(200, 164, 93, 0.22)"
              lineWidth={0.85}
              transparent
              opacity={0.22}
            />
          );
        })}
      </group>

      {/* Sculpted 360° Brushed-Bronze Zodiac Bezel */}
      <group>
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
          <ringGeometry args={[BEZEL_INNER, BEZEL_OUTER, 160, 1]} />
          <meshStandardMaterial
            map={bezelTexture}
            metalness={0.48}
            roughness={0.42}
            side={THREE.DoubleSide}
          />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, 0]}>
          <torusGeometry args={[BEZEL_INNER, 0.09, 16, 160]} />
          <meshStandardMaterial color="#C8A45D" metalness={0.85} roughness={0.24} />
        </mesh>
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.06, 0]}>
          <torusGeometry args={[BEZEL_OUTER, 0.13, 16, 160]} />
          <meshStandardMaterial color="#8B6C35" metalness={0.88} roughness={0.28} />
        </mesh>

        {snapshot.occupiedAnareticSigns.map((signIdx) => {
          const arcPts = buildArcPoints(
            signIdx * 30 + 28.4,
            1.6,
            (BEZEL_INNER + BEZEL_OUTER) * 0.5,
            0.09,
            12,
          );
          return (
            <Line
              key={`anaretic-${signIdx}`}
              points={arcPts}
              color="#F59E0B"
              lineWidth={5}
              transparent
              opacity={0.95}
            />
          );
        })}
      </group>

      {/* Concentric Timeframe Track Rings Stratified by Influence Scale */}
      <group>
        {trackRadii.map((tr) => {
          const isGrand = tr.scale === 'GRAND';
          const isCyclical = tr.scale === 'CYCLICAL';
          const isDaily = tr.scale === 'DAILY';
          const isLayerActive = activeScales[tr.scale];
          const baseOpacity = tr.isZoneDivider
            ? 0.44
            : isGrand
              ? 0.3
              : isCyclical
                ? 0.28
                : isDaily
                  ? 0.14
                  : 0.2;
          return (
            <Line
              key={tr.id}
              points={buildCirclePoints(tr.r, 128, -0.01)}
              color={
                tr.isZoneDivider
                  ? '#C8A45D'
                  : isGrand
                    ? '#38BDF8'
                    : isCyclical
                      ? '#B6924C'
                      : '#475569'
              }
              lineWidth={
                tr.isZoneDivider ? 1.55 : isGrand ? 1.15 : isCyclical ? 1.0 : 0.65
              }
              dashed={isDaily}
              dashSize={0.35}
              gapSize={0.3}
              transparent
              opacity={isLayerActive ? baseOpacity : baseOpacity * 0.22}
            />
          );
        })}
      </group>

      {/* 3–6M Nodal Impact Corridors & Active Solar/Lunar Eclipse Architecture */}
      {viewMode === 'GEOCENTRIC' &&
        (activeScales.CYCLICAL ||
          selectedBody === 'NorthNode' ||
          selectedBody === 'SouthNode') && (
        <group>
          {/* Nodal Axis Spine (North Node <-> Earth Sanctuary Plinth <-> South Node) + Hover Colliders */}
          <Line
            points={nodalAxisNorthRay}
            color={isNodalAxisHovered ? '#FFF3D6' : '#E3C582'}
            lineWidth={isNodalAxisHovered ? 3.2 : 1.6}
            dashed={!isNodalAxisHovered}
            dashSize={0.5}
            gapSize={0.3}
            transparent
            opacity={
              isNodalAxisHovered
                ? 0.96
                : selectedBody && selectedBody !== 'NorthNode' && selectedBody !== 'SouthNode'
                  ? 0.15
                  : 0.52
            }
          />
          <Line
            points={nodalAxisSouthRay}
            color={isNodalAxisHovered ? '#FFF3D6' : '#E3C582'}
            lineWidth={isNodalAxisHovered ? 3.2 : 1.6}
            dashed={!isNodalAxisHovered}
            dashSize={0.5}
            gapSize={0.3}
            transparent
            opacity={
              isNodalAxisHovered
                ? 0.96
                : selectedBody && selectedBody !== 'NorthNode' && selectedBody !== 'SouthNode'
                  ? 0.15
                  : 0.52
            }
          />
          {(!selectedBody ||
            selectedBody === 'NorthNode' ||
            selectedBody === 'SouthNode') &&
            nodalAxisHitSegments.map((seg, idx) => (
              <mesh
                key={`nodal-hit-${idx}`}
                position={seg.pos}
                quaternion={seg.quat}
                scale={seg.scale}
                geometry={UNIT_HIT_CYLINDER}
                material={INVISIBLE_HIT_MAT}
                userData={{ hoverKey: `aspect:${NODAL_AXIS_ASPECT_ID}` }}
                onPointerOver={(e) => {
                  e.stopPropagation();
                  onHoverAspectStart(NODAL_AXIS_ASPECT_ID);
                }}
                onPointerMove={(e) => {
                  e.stopPropagation();
                  onHoverAspectStart(NODAL_AXIS_ASPECT_ID);
                }}
                onPointerOut={(e) => {
                  onHoverAspectEnd(NODAL_AXIS_ASPECT_ID, e);
                }}
                onClick={(e) => {
                  if (e.delta > 5) return;
                  e.stopPropagation();
                  onSelectBody('SouthNode');
                }}
              />
            ))}

          {/* South Node 3–6M Valuation/Leverage Drain Corridor (+-12° Ecliptic Window) */}
          <Line
            points={nodalCorridorArcs.southTrackArc}
            color="#FB7185"
            lineWidth={snapshot.lunar.eclipse?.nearestNode === 'SouthNode' ? 5.2 : 3.0}
            transparent
            opacity={snapshot.lunar.eclipse?.nearestNode === 'SouthNode' ? 0.85 : 0.45}
          />
          <Line
            points={nodalCorridorArcs.southBezelArc}
            color="#FB7185"
            lineWidth={snapshot.lunar.eclipse?.nearestNode === 'SouthNode' ? 4.5 : 2.2}
            transparent
            opacity={snapshot.lunar.eclipse?.nearestNode === 'SouthNode' ? 0.82 : 0.35}
          />

          {/* North Node 3–6M Capital Inflow Corridor (+-12° Ecliptic Window) */}
          <Line
            points={nodalCorridorArcs.northTrackArc}
            color="#34D399"
            lineWidth={snapshot.lunar.eclipse?.nearestNode === 'NorthNode' ? 5.2 : 3.0}
            transparent
            opacity={snapshot.lunar.eclipse?.nearestNode === 'NorthNode' ? 0.85 : 0.45}
          />
          <Line
            points={nodalCorridorArcs.northBezelArc}
            color="#34D399"
            lineWidth={snapshot.lunar.eclipse?.nearestNode === 'NorthNode' ? 4.5 : 2.2}
            transparent
            opacity={snapshot.lunar.eclipse?.nearestNode === 'NorthNode' ? 0.82 : 0.35}
          />

          {/* Active Solar / Lunar Eclipse 3–6M Catalyst Beacon & Nodal Bridge */}
          {snapshot.lunar.eclipse && (
            <group>
              <Line
                points={[
                  layout.bodyPositions.Sun.pos,
                  layout.bodyPositions[snapshot.lunar.eclipse.nearestNode].pos,
                ]}
                color="#F43F5E"
                lineWidth={3.6}
                transparent
                opacity={0.85}
              />
              <mesh
                position={[
                  layout.bodyPositions.Sun.pos[0],
                  0.05,
                  layout.bodyPositions.Sun.pos[2],
                ]}
                rotation={[-Math.PI / 2, 0, 0]}
              >
                <ringGeometry args={[1.22, 1.78, 48]} />
                <meshBasicMaterial
                  color="#FB7185"
                  transparent
                  opacity={0.85}
                  side={THREE.DoubleSide}
                />
              </mesh>
            </group>
          )}
        </group>
      )}

      {/* Retrograde Shadow Zone Arcs */}
      {viewMode === 'GEOCENTRIC' &&
        showShadowZones &&
        layout.visibleBodies.map((b) => {
          const sz = b.shadowZone;
          if (!sz) return null;
          if (selectedBody && selectedBody !== b.id) return null;
          if (!activeScales[b.influenceScale] && selectedBody !== b.id) {
            return null;
          }

          const shadowPts = buildArcPoints(
            normalizeDeg(sz.lonSD),
            sz.arcSpanDeg,
            b.trackRadius,
            0.03,
            40,
          );
          const sdPin = eclipticToWorld(sz.lonSD, b.trackRadius, 0);
          const srxPin = eclipticToWorld(sz.lonSRx, b.trackRadius, 0);
          const isActiveRx = sz.phase === 'RETROGRADE';

          return (
            <group key={`shadow-${b.id}`}>
              <Line
                points={shadowPts}
                color={isActiveRx ? '#EF4444' : '#F59E0B'}
                lineWidth={selectedBody === b.id ? 5.5 : 3.6}
                transparent
                opacity={isActiveRx ? 0.65 : 0.38}
              />
              <mesh position={[sdPin[0], 0.06, sdPin[2]]}>
                <cylinderGeometry args={[0.08, 0.08, 0.24, 12]} />
                <meshBasicMaterial color="#10B981" />
              </mesh>
              <mesh position={[srxPin[0], 0.06, srxPin[2]]}>
                <cylinderGeometry args={[0.08, 0.08, 0.24, 12]} />
                <meshBasicMaterial color="#EF4444" />
              </mesh>
            </group>
          );
        })}

      {/* Center Origin: Geocentric Vibrant Textured Earth Centerpiece vs Heliocentric Earth + Sightlines */}
      {viewMode === 'GEOCENTRIC' ? (
        <EarthCenterpiece3D
          mode="GEOCENTRIC"
          earthAssets={earthAssets}
          onClearFocus={() => {
            if (selectedBody) onSelectBody(null);
          }}
        />
      ) : (
        <group>
          <group position={layout.earthHelioPos}>
            <EarthCenterpiece3D mode="HELIOCENTRIC" earthAssets={earthAssets} />
          </group>

          {layout.helioSightlines.map((sl) => (
            <group key={`sl-${sl.id}`}>
              <Line
                points={sl.points}
                color={sl.color}
                lineWidth={2.0}
                dashed
                dashSize={0.4}
                gapSize={0.22}
                transparent
                opacity={0.85}
              />
              <mesh position={sl.bezelHit}>
                <sphereGeometry args={[0.24, 16, 16]} />
                <meshBasicMaterial color={sl.color} />
              </mesh>
            </group>
          ))}
        </group>
      )}

      {/* 4-Tier Stratified 3D Aspect Laser / Chord Web */}
      {viewMode === 'GEOCENTRIC' &&
        layout.visibleAspects.map((asp) => {
          const isFocusedBodyAspect =
            selectedBody !== null &&
            (asp.bodyA === selectedBody || asp.bodyB === selectedBody);
          if (!isFocusedBodyAspect && !activeScales[asp.influenceScale]) {
            return null;
          }
          const pA = layout.bodyPositions[asp.bodyA].pos;
          const pB = layout.bodyPositions[asp.bodyB].pos;
          const dimmed = selectedBody !== null && !isFocusedBodyAspect;
          const isHovered = hoveredAspectId === asp.id;
          const isConnectedToHoveredBody =
            hoveredBodyId !== null &&
            (asp.bodyA === hoveredBodyId || asp.bodyB === hoveredBodyId);
          return (
            <AspectBeam3D
              key={asp.id}
              aspect={asp}
              posA={pA}
              posB={pB}
              dimmed={dimmed}
              isFocusedBodyAspect={isFocusedBodyAspect}
              isHovered={isHovered}
              isConnectedToHoveredBody={isConnectedToHoveredBody}
              onHoverStart={onHoverAspectStart}
              onHoverEnd={onHoverAspectEnd}
              onSelectAspect={(bId) => onSelectBody(selectedBody === bId ? null : bId)}
            />
          );
        })}

      {/* Celestial Bodies */}
      {layout.visibleBodies.map((b) => {
        const bp = layout.bodyPositions[b.id];
        const isSelected = selectedBody === b.id;
        const isHovered = hoveredBodyId === b.id;
        const isAspectEndpointHovered =
          hoveredAspectPair !== null &&
          (hoveredAspectPair.bodyA === b.id || hoveredAspectPair.bodyB === b.id);
        const isScaleMuted =
          !isSelected &&
          !isHovered &&
          !isAspectEndpointHovered &&
          !activeScaleBodyIds.has(b.id);
        const isConnectedToSelected =
          !isScaleMuted &&
          (selectedBody === null ||
            selectedBody === b.id ||
            layout.visibleAspects.some(
              (a) =>
                (a.bodyA === selectedBody && a.bodyB === b.id) ||
                (a.bodyB === selectedBody && a.bodyA === b.id),
            ));
        const tier = layout.labelTiers[b.id] ?? 0;
        const baseStem =
          viewMode === 'HELIOCENTRIC' && b.id === 'Sun'
            ? 1.72
            : viewMode === 'HELIOCENTRIC' && b.id === 'Moon'
              ? 0.48
              : b.influenceScale === 'GRAND'
                ? 1.26
                : b.influenceScale === 'CYCLICAL'
                  ? 1.06
                  : b.influenceScale === 'SWING'
                    ? 0.86
                    : 0.58;
        const stemHeight = baseStem + tier * 0.62;

        return (
          <CelestialBodyMesh
            key={b.id}
            body={b}
            solarSuite={solarSuite}
            position={bp.pos}
            orbitRadius={bp.radius}
            orbitLon={bp.lon}
            isSelected={isSelected}
            isHovered={isHovered}
            isAspectEndpointHovered={isAspectEndpointHovered}
            isDimmed={!isConnectedToSelected}
            isVocMoon={b.id === 'Moon' && snapshot.lunar.isVoidOfCourse}
            hasActiveEclipse={
              Boolean(snapshot.lunar.eclipse) && (b.id === 'Sun' || b.id === 'Moon')
            }
            stemHeight={stemHeight}
            showStem={labelDensity !== 'OFF' && isConnectedToSelected}
            viewMode={viewMode}
            onSelect={(id) => onSelectBody(selectedBody === id ? null : id)}
            onHoverStart={onHoverBodyStart}
            onHoverEnd={onHoverBodyEnd}
          />
        );
      })}

      <EffectComposer multisampling={0}>
        <Bloom
          mipmapBlur
          luminanceThreshold={0.56}
          luminanceSmoothing={0.25}
          intensity={0.58}
        />
      </EffectComposer>
    </>
  );
}

export const CelestialArena3D: React.FC<CelestialArena3DProps> = ({
  snapshot,
  selectedBody,
  onSelectBody,
  onJumpToDate,
  aspectFilter,
  onChangeAspectFilter,
  showShadowZones,
  onToggleShadowZones,
  viewMode,
  onChangeViewMode,
  currentDate,
  referenceNow,
  isPlaying,
  onTogglePlay,
  playbackSpeed,
  onChangeSpeed,
  playbackReverse,
  onToggleReverse,
  bookmarks,
  isSidebarCollapsed = false,
}) => {
  const [labelDensity, setLabelDensity] = useState<LabelDensityMode>('FULL');
  const [activeScales, setActiveScales] =
    useState<Record<InfluenceScale, boolean>>(ALL_SCALES_ACTIVE);
  const [opticsMenuOpen, setOpticsMenuOpen] = useState(false);
  const [hierarchyExpanded, setHierarchyExpanded] = useState(false);
  const [temporalExpanded, setTemporalExpanded] = useState(false);
  const [scrubberOpen, setScrubberOpen] = useState(false);
  const [playMenuOpen, setPlayMenuOpen] = useState(false);
  const [inputMode, setInputMode] = useState<PointerInputMode>('TRACKPAD');
  const [activeCameraView, setActiveCameraView] = useState<
    'PERSPECTIVE' | 'TOPDOWN' | 'FREE'
  >('PERSPECTIVE');
  const [cameraPreset, setCameraPreset] = useState<{
    mode: 'PERSPECTIVE' | 'TOPDOWN' | 'RECENTER';
    seq: number;
  }>({ mode: 'PERSPECTIVE', seq: 0 });
  const [hoveredTarget, setHoveredTarget] = useState<HoveredSceneTarget | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const hudDomRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const viewportRef = useRef<HTMLElement | null>(null);
  const bottomDockRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const pointerPosRef = useRef<{ x: number; y: number }>({ x: 260, y: 180 });
  const pointerDownRef = useRef<{ active: boolean; x: number; y: number }>({
    active: false,
    x: 0,
    y: 0,
  });

  const minMs = referenceNow.getTime() - FIVE_YEARS_MS;
  const maxMs = referenceNow.getTime() + FIVE_YEARS_MS;
  const clampedMs = Math.max(minMs, Math.min(maxMs, currentDate.getTime()));
  const deltaDaysFromNow = (currentDate.getTime() - referenceNow.getTime()) / MS_PER_DAY;

  const yearTicks = useMemo(() => {
    const startYear = new Date(minMs).getUTCFullYear() + 1;
    const endYear = new Date(maxMs).getUTCFullYear();
    const ticks: Array<{ year: number; pct: number }> = [];
    for (let y = startYear; y <= endYear; y++) {
      const t = Date.UTC(y, 0, 1);
      if (t >= minMs && t <= maxMs) {
        ticks.push({
          year: y,
          pct: ((t - minMs) / (maxMs - minMs)) * 100,
        });
      }
    }
    return ticks;
  }, [minMs, maxMs]);

  const monthMinorTicks = useMemo(() => {
    const startYear = new Date(minMs).getUTCFullYear();
    const endYear = new Date(maxMs).getUTCFullYear();
    const pcts: number[] = [];
    for (let y = startYear; y <= endYear; y++) {
      for (const m of [3, 6, 9]) {
        const t = Date.UTC(y, m, 1);
        if (t >= minMs && t <= maxMs) {
          pcts.push(((t - minMs) / (maxMs - minMs)) * 100);
        }
      }
    }
    return pcts;
  }, [minMs, maxMs]);

  const stepByMs = useCallback(
    (deltaMs: number) => {
      const nextMs = Math.max(minMs, Math.min(maxMs, currentDate.getTime() + deltaMs));
      onJumpToDate(new Date(nextMs));
    },
    [minMs, maxMs, currentDate, onJumpToDate],
  );

  const hasCustomOptics =
    viewMode !== 'GEOCENTRIC' ||
    aspectFilter !== 'ALL' ||
    !showShadowZones ||
    labelDensity !== 'FULL' ||
    activeCameraView === 'TOPDOWN';

  useEffect(() => {
    if (
      !opticsMenuOpen &&
      !hierarchyExpanded &&
      !temporalExpanded &&
      !scrubberOpen &&
      !playMenuOpen
    ) {
      return;
    }
    let outsideTapStart: { x: number; y: number } | null = null;
    const onPointerDown = (e: PointerEvent) => {
      if (
        bottomDockRef.current &&
        e.target instanceof Node &&
        !bottomDockRef.current.contains(e.target)
      ) {
        setOpticsMenuOpen(false);
        setHierarchyExpanded(false);
        setTemporalExpanded(false);
        outsideTapStart = { x: e.clientX, y: e.clientY };
      } else {
        outsideTapStart = null;
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      if (
        outsideTapStart &&
        Math.hypot(e.clientX - outsideTapStart.x, e.clientY - outsideTapStart.y) < 5
      ) {
        setPlayMenuOpen(false);
        setScrubberOpen(false);
      }
      outsideTapStart = null;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpticsMenuOpen(false);
        setHierarchyExpanded(false);
        setTemporalExpanded(false);
        setScrubberOpen(false);
        setPlayMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [opticsMenuOpen, hierarchyExpanded, temporalExpanded, scrubberOpen, playMenuOpen]);

  const handleHoverBodyStart = useCallback((bodyId: BodyId) => {
    setHoveredTarget((prev) =>
      prev?.kind === 'BODY' && prev.bodyId === bodyId ? prev : { kind: 'BODY', bodyId },
    );
  }, []);

  const handleHoverBodyEnd = useCallback(
    (bodyId: BodyId, e?: ThreeEvent<PointerEvent>) => {
      const key = `body:${bodyId}`;
      if (e?.intersections.some((hit) => hit.object.userData?.hoverKey === key)) {
        return;
      }
      setHoveredTarget((prev) =>
        prev?.kind === 'BODY' && prev.bodyId === bodyId ? null : prev,
      );
    },
    [],
  );

  const handleHoverAspectStart = useCallback((aspectId: string) => {
    setHoveredTarget((prev) =>
      prev?.kind === 'ASPECT' && prev.aspectId === aspectId
        ? prev
        : { kind: 'ASPECT', aspectId },
    );
  }, []);

  const handleHoverAspectEnd = useCallback(
    (aspectId: string, e?: ThreeEvent<PointerEvent>) => {
      const key = `aspect:${aspectId}`;
      if (e?.intersections.some((hit) => hit.object.userData?.hoverKey === key)) {
        return;
      }
      setHoveredTarget((prev) =>
        prev?.kind === 'ASPECT' && prev.aspectId === aspectId ? null : prev,
      );
    },
    [],
  );

  useEffect(() => {
    const clearDrag = () => {
      pointerDownRef.current.active = false;
      setIsDragging(false);
    };
    window.addEventListener('pointerup', clearDrag);
    window.addEventListener('pointercancel', clearDrag);
    window.addEventListener('blur', clearDrag);
    return () => {
      window.removeEventListener('pointerup', clearDrag);
      window.removeEventListener('pointercancel', clearDrag);
      window.removeEventListener('blur', clearDrag);
    };
  }, []);

  // Compute deterministic 3D layout + anti-overlap HUD anchors shared between Canvas and Overlay
  const layout = useMemo<ComputedSceneLayout>(() => {
    const visibleBodies = snapshot.bodyList;

    const earthHelioPos = eclipticToWorld(
      snapshot.earthHelio.elon,
      6.5,
      snapshot.earthHelio.elat,
    );

    const bodyPositions = {} as Record<
      BodyId,
      { pos: [number, number, number]; radius: number; lon: number }
    >;
    for (const b of snapshot.bodyList) {
      if (viewMode === 'GEOCENTRIC') {
        bodyPositions[b.id] = {
          pos: eclipticToWorld(b.elon, b.trackRadius, b.elat),
          radius: b.trackRadius,
          lon: b.elon,
        };
      } else if (b.id === 'Moon') {
        const moonOffset = eclipticToWorld(b.elon, 1.04, b.elat * 0.35);
        bodyPositions.Moon = {
          pos: [
            earthHelioPos[0] + moonOffset[0],
            earthHelioPos[1] + moonOffset[1],
            earthHelioPos[2] + moonOffset[2],
          ],
          radius: 0,
          lon: b.helioElon,
        };
      } else {
        const r = b.helioTrackRadius;
        const lon = b.id === 'Sun' ? 0 : b.helioElon;
        bodyPositions[b.id] = {
          pos: r === 0 ? [0, 0, 0] : eclipticToWorld(lon, r, b.helioElat),
          radius: r,
          lon,
        };
      }
    }

    const sorted = [...visibleBodies].sort(
      (a, b) => bodyPositions[a.id].lon - bodyPositions[b.id].lon,
    );
    const labelTiers: Partial<Record<BodyId, number>> = {};
    const occupiedSlots: Array<{ lon: number; tier: number }> = [];

    for (const b of sorted) {
      if (viewMode === 'HELIOCENTRIC' && b.id === 'Sun') {
        labelTiers[b.id] = 1;
        continue;
      }
      const lon = bodyPositions[b.id].lon;
      let chosenTier = 0;
      while (
        occupiedSlots.some((slot) => {
          const dLon = Math.abs(((lon - slot.lon + 540) % 360) - 180);
          return dLon < 16 && slot.tier === chosenTier;
        }) &&
        chosenTier < 4
      ) {
        chosenTier++;
      }
      labelTiers[b.id] = chosenTier;
      occupiedSlots.push({ lon, tier: chosenTier });
    }

    const visibleIds = new Set(visibleBodies.map((b) => b.id));
    const visibleAspects =
      aspectFilter === 'NONE'
        ? []
        : snapshot.aspects.filter((asp) => {
            if (!visibleIds.has(asp.bodyA) || !visibleIds.has(asp.bodyB)) {
              return false;
            }
            if (aspectFilter === 'HARD_ONLY' && !asp.isHard) return false;
            return true;
          });

    const helioSightlines =
      viewMode !== 'HELIOCENTRIC'
        ? []
        : (selectedBody
            ? [selectedBody]
            : (['Venus', 'Mars', 'Jupiter', 'Saturn'] as BodyId[])
          )
            .filter(
              (id) => id !== 'Sun' && id !== 'NorthNode' && id !== 'SouthNode',
            )
            .map((id) => {
              const b = snapshot.bodies[id];
              const pPlanet = bodyPositions[id].pos;
              const pBezel = eclipticToWorld(b.elon, BEZEL_INNER, 0);
              return {
                id,
                color: b.isRetrograde ? '#EF4444' : '#E3C582',
                points: [earthHelioPos, pPlanet, pBezel] as [
                  number,
                  number,
                  number,
                ][],
                bezelHit: pBezel,
                isRx: b.isRetrograde,
                glyph: b.glyph,
                dms: b.formattedCompact,
              };
            });

    const projectedAnchors: ProjectedAnchor[] = [];
    for (const b of visibleBodies) {
      const bp = bodyPositions[b.id].pos;
      const baseStem =
        viewMode === 'HELIOCENTRIC' && b.id === 'Sun'
          ? 1.72
          : viewMode === 'HELIOCENTRIC' && b.id === 'Moon'
            ? 0.48
            : b.influenceScale === 'GRAND'
              ? 1.26
              : b.influenceScale === 'CYCLICAL'
                ? 1.06
                : b.influenceScale === 'SWING'
                  ? 0.86
                  : 0.58;
      const stemH = baseStem + (labelTiers[b.id] ?? 0) * 0.62;
      projectedAnchors.push({
        key: `body-${b.id}`,
        worldPos: [bp[0], bp[1] + stemH + 0.08, bp[2]],
      });
    }
    if (viewMode === 'GEOCENTRIC' && snapshot.lunar.eclipse) {
      const sunP = bodyPositions.Sun.pos;
      projectedAnchors.push({
        key: 'eclipse-callout',
        worldPos: [sunP[0], sunP[1] + 2.6, sunP[2]],
      });
    }
    if (viewMode === 'HELIOCENTRIC') {
      projectedAnchors.push({
        key: 'helio-earth',
        worldPos: [earthHelioPos[0], earthHelioPos[1] + 0.88, earthHelioPos[2]],
      });
      for (const sl of helioSightlines) {
        projectedAnchors.push({
          key: `sight-${sl.id}`,
          worldPos: [sl.bezelHit[0], 0.76, sl.bezelHit[2]],
        });
      }
    }

    return {
      visibleBodies,
      bodyPositions,
      earthHelioPos,
      labelTiers: labelTiers as Record<BodyId, number>,
      visibleAspects,
      helioSightlines,
      projectedAnchors,
    };
  }, [snapshot, viewMode, aspectFilter, selectedBody]);

  const allScalesActive =
    activeScales.GRAND &&
    activeScales.CYCLICAL &&
    activeScales.SWING &&
    activeScales.DAILY;

  const activeScaleBodyIds = useMemo(() => {
    const ids = new Set<BodyId>();
    for (const b of snapshot.bodyList) {
      if (activeScales[b.influenceScale]) {
        ids.add(b.id);
      }
    }
    if (snapshot.lunar.eclipse && activeScales.CYCLICAL) {
      ids.add('Sun');
      ids.add('Moon');
      ids.add(snapshot.lunar.eclipse.nearestNode);
    }
    if (viewMode === 'GEOCENTRIC') {
      for (const asp of layout.visibleAspects) {
        if (activeScales[asp.influenceScale]) {
          ids.add(asp.bodyA);
          ids.add(asp.bodyB);
        }
      }
    }
    return ids;
  }, [snapshot.bodyList, snapshot.lunar.eclipse, activeScales, viewMode, layout.visibleAspects]);

  const resetAllScales = useCallback(() => {
    setActiveScales(ALL_SCALES_ACTIVE);
  }, []);

  const toggleScaleLayer = useCallback(
    (scale: InfluenceScale) => {
      setActiveScales((prev) => {
        const next = { ...prev, [scale]: !prev[scale] };
        if (!next.GRAND && !next.CYCLICAL && !next.SWING && !next.DAILY) {
          return ALL_SCALES_ACTIVE;
        }
        return next;
      });
      if (selectedBody && snapshot.bodies[selectedBody].influenceScale === scale) {
        onSelectBody(null);
      }
    },
    [selectedBody, snapshot.bodies, onSelectBody],
  );

  const selectScaleRow = useCallback(
    (scale: InfluenceScale, isMultiModifier: boolean) => {
      if (isMultiModifier) {
        toggleScaleLayer(scale);
        return;
      }
      setActiveScales((prev) => {
        const isOnlyThisActive =
          prev[scale] &&
          (['GRAND', 'CYCLICAL', 'SWING', 'DAILY'] as InfluenceScale[]).every(
            (s) => (s === scale ? prev[s] : !prev[s]),
          );
        if (isOnlyThisActive) {
          return ALL_SCALES_ACTIVE;
        }
        return {
          GRAND: scale === 'GRAND',
          CYCLICAL: scale === 'CYCLICAL',
          SWING: scale === 'SWING',
          DAILY: scale === 'DAILY',
        };
      });
      if (selectedBody && snapshot.bodies[selectedBody].influenceScale !== scale) {
        onSelectBody(null);
      }
    },
    [toggleScaleLayer, selectedBody, snapshot.bodies, onSelectBody],
  );

  // Ranked Active Drivers Summary across the 4 Timeframe Tiers
  const hierarchySummary = useMemo(() => {
    const byWeight = [...snapshot.aspects].sort(
      (a, b) => b.hierarchyWeight - a.hierarchyWeight,
    );
    const topGrand = byWeight.find((a) => a.influenceScale === 'GRAND') ?? null;
    const topCyclical = byWeight.find((a) => a.influenceScale === 'CYCLICAL') ?? null;
    const topSwing = byWeight.find((a) => a.influenceScale === 'SWING') ?? null;
    const sn = snapshot.bodies.SouthNode;
    return { topGrand, topCyclical, topSwing, southNode: sn };
  }, [snapshot]);

  const focusedDetail = useMemo(() => {
    if (!selectedBody) return null;
    const body = snapshot.bodies[selectedBody];
    const nextStation = getNextStationForBody(selectedBody, snapshot.date);
    const nextIngress = getNextIngressForBody(selectedBody, snapshot.date);
    const activeAspects = snapshot.aspects
      .filter((a) => a.bodyA === selectedBody || a.bodyB === selectedBody)
      .sort((a, b) => b.hierarchyWeight - a.hierarchyWeight);
    return { body, nextStation, nextIngress, activeAspects };
  }, [selectedBody, snapshot]);

  const nodalAxisAspect = useMemo<ActiveAspect>(() => {
    const nn = snapshot.bodies.NorthNode;
    const sn = snapshot.bodies.SouthNode;
    return {
      id: NODAL_AXIS_ASPECT_ID,
      bodyA: 'NorthNode',
      bodyB: 'SouthNode',
      type: 'OPPOSITION',
      symbol: '☍',
      label: 'Nodal Polarity Axis',
      targetAngle: 180,
      separation: 180,
      orb: 0,
      maxOrb: 12,
      intensity: 1,
      isHard: true,
      isCriticalConjunction: false,
      state: 'APPLYING',
      tier: 'SECULAR_MACRO',
      influenceScale: 'CYCLICAL',
      impactDurationLabel: '18.6Y Axis · 3–6M+',
      hierarchyWeight: 88,
      color: '#E3C582',
      marketImplication: `Structural 18.6-year nodal axis channels institutional inflows toward ☊ ${nn.signName} while auditing valuation multiples and leverage in ☋ ${sn.signName}.`,
    };
  }, [snapshot.bodies.NorthNode, snapshot.bodies.SouthNode]);

  const activeTooltipData = useMemo(() => {
    if (isDragging || !hoveredTarget) return null;
    if (hoveredTarget.kind === 'BODY') {
      const body = snapshot.bodies[hoveredTarget.bodyId];
      if (!body) return null;
      return {
        kind: 'BODY' as const,
        body,
        intel: buildBodyTooltipIntel(body, snapshot),
      };
    }
    const aspect =
      hoveredTarget.aspectId === NODAL_AXIS_ASPECT_ID
        ? nodalAxisAspect
        : (layout.visibleAspects.find((a) => a.id === hoveredTarget.aspectId) ?? null);
    if (!aspect) return null;
    return {
      kind: 'ASPECT' as const,
      aspect,
      bodyA: snapshot.bodies[aspect.bodyA],
      bodyB: snapshot.bodies[aspect.bodyB],
      intel: buildAspectTooltipIntel(aspect, snapshot),
    };
  }, [isDragging, hoveredTarget, snapshot, nodalAxisAspect, layout.visibleAspects]);

  const positionTooltipEl = useCallback(() => {
    const vp = viewportRef.current;
    const tt = tooltipRef.current;
    if (!vp || !tt) return;

    const vpW = vp.clientWidth;
    const vpH = vp.clientHeight;
    const ttW = tt.offsetWidth || 372;
    const ttH = tt.offsetHeight || 295;
    const pad = 14;
    const offsetX = 18;
    const offsetY = 18;

    const drawerOverlap = computeDesktopDrawerOverlapPx(isSidebarCollapsed, vpW);
    const minX = drawerOverlap + pad;

    let x = pointerPosRef.current.x + offsetX;
    let y = pointerPosRef.current.y + offsetY;

    if (x + ttW + pad > vpW) {
      x = Math.max(minX, pointerPosRef.current.x - ttW - offsetX);
    }

    // Flip tooltip cleanly upward if it would collide with the Bottom-Center Command Bar or bottom edge
    const dockEl = bottomDockRef.current;
    const dockClearance = dockEl ? dockEl.offsetHeight + 22 : 132;
    const visibleCenterX = drawerOverlap + (vpW - drawerOverlap) * 0.5;
    const dockHalfW = dockEl ? dockEl.offsetWidth * 0.5 + 16 : 536;
    const overlapsDockHorizontally =
      x + ttW > visibleCenterX - dockHalfW && x < visibleCenterX + dockHalfW;
    const bottomLimit = overlapsDockHorizontally ? vpH - dockClearance : vpH - pad;

    if (y + ttH > bottomLimit) {
      const flippedY = pointerPosRef.current.y - ttH - offsetY;
      y = flippedY >= pad ? flippedY : Math.max(pad, vpH - ttH - pad);
    }

    x = Math.max(minX, x);
    y = Math.max(pad, y);
    tt.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }, [isSidebarCollapsed]);

  useLayoutEffect(() => {
    if (activeTooltipData) {
      positionTooltipEl();
    }
  }, [activeTooltipData, positionTooltipEl]);

  const updatePointerCoords = useCallback(
    (clientX: number, clientY: number) => {
      const vp = viewportRef.current;
      if (!vp) return;
      const rect = vp.getBoundingClientRect();
      pointerPosRef.current = {
        x: clientX - rect.left,
        y: clientY - rect.top,
      };
      positionTooltipEl();
    },
    [positionTooltipEl],
  );

  return (
    <section
      ref={viewportRef}
      id="celestial-arena-viewport"
      aria-label="Interactive 3D Celestial Astrolabe"
      style={{ touchAction: 'none', overscrollBehavior: 'none' }}
      onPointerEnter={(e) => updatePointerCoords(e.clientX, e.clientY)}
      onPointerDown={(e) => {
        pointerDownRef.current = { active: true, x: e.clientX, y: e.clientY };
      }}
      onPointerMove={(e) => {
        updatePointerCoords(e.clientX, e.clientY);
        if (pointerDownRef.current.active && !isDragging) {
          const dist = Math.hypot(
            e.clientX - pointerDownRef.current.x,
            e.clientY - pointerDownRef.current.y,
          );
          if (dist > 4) {
            setIsDragging(true);
            setActiveCameraView('FREE');
          }
        }
      }}
      onPointerUp={() => {
        pointerDownRef.current.active = false;
        setIsDragging(false);
      }}
      onPointerLeave={() => {
        pointerDownRef.current.active = false;
        setIsDragging(false);
        setHoveredTarget(null);
      }}
      className={`relative w-full ${
        isSidebarCollapsed
          ? 'h-[calc(100vh-44px)] min-h-[460px]'
          : 'h-[65vh] min-h-[480px]'
      } max-lg:transition-[height] max-lg:duration-[360ms] max-lg:ease-[cubic-bezier(0.22,1,0.36,1)] lg:h-full lg:min-h-0 bg-[#07090E] overflow-hidden select-none ${
        hoveredTarget && !isDragging ? 'cursor-pointer' : ''
      }`}
    >
      {/* TOP-RIGHT PINNED INSPECTOR (Positioned cleanly below the flush Top-Center Bodies & Beams strip) */}
      {(focusedDetail || viewMode === 'HELIOCENTRIC') && (
        <div className="pointer-events-none absolute top-10 right-3 z-20 flex flex-col items-end gap-2 max-w-[calc(100vw-24px)]">
          {viewMode === 'HELIOCENTRIC' && (
            <div className="pointer-events-auto flex items-center gap-2 rounded-md border border-sky-500/40 bg-[#08111E]/92 px-2.5 py-1 text-[10.5px] text-sky-200 backdrop-blur-md shadow-xl">
              <SunMedium className="h-3 w-3 shrink-0 text-amber-400" />
              <span>
                Heliocentric + <span className="text-sky-300">⊕ Earth</span> Sightlines
              </span>
              <button
                type="button"
                onClick={() => onChangeViewMode('GEOCENTRIC')}
                className="ml-1 rounded bg-sky-500/20 px-1.5 py-0.5 font-mono-tabular text-[9px] font-semibold text-sky-100 hover:bg-sky-500/35 cursor-pointer"
              >
                Switch Geo
              </button>
            </div>
          )}

          {focusedDetail && (
            <aside className="pointer-events-auto relative z-20 w-80 max-w-[calc(100vw-24px)] max-h-[calc(100vh-195px)] overflow-y-auto rounded-lg border border-[#C8A45D]/55 bg-[#0B0F17]/96 p-3.5 backdrop-blur-md shadow-2xl animate-panel-tab-enter">
              <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xl" style={{ color: focusedDetail.body.color }}>
                      {focusedDetail.body.glyph}
                    </span>
                    <h2 className="text-sm font-bold tracking-wide text-[#F3DC9F]">
                      {focusedDetail.body.name.toUpperCase()}
                    </h2>
                    <span className="rounded border border-[#C8A45D]/40 bg-[#C8A45D]/15 px-1.5 py-0.5 font-mono-tabular text-[9.5px] font-semibold text-[#F3DC9F]">
                      {focusedDetail.body.horizonShort}
                    </span>
                    {focusedDetail.body.stationState !== 'NONE' && (
                      <span className="rounded bg-rose-500/25 px-1.5 py-0.5 font-mono-tabular text-[10px] font-bold text-rose-300 border border-rose-500/50">
                        {focusedDetail.body.stationState}
                      </span>
                    )}
                    {focusedDetail.body.isRetrograde && (
                      <span className="rounded bg-red-500/20 px-1.5 py-0.5 font-mono-tabular text-[10px] font-bold text-red-300 border border-red-500/40">
                        RETROGRADE
                      </span>
                    )}
                    {focusedDetail.body.id === 'Moon' && snapshot.lunar.isVoidOfCourse && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono-tabular text-[9.5px] font-semibold text-slate-300 border border-slate-600">
                        VOC ({snapshot.lunar.vocHoursRemaining?.toFixed(1)}h)
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    {focusedDetail.body.tierLabel}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectBody(null)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                  aria-label="Clear planet focus"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-2.5 grid grid-cols-2 gap-2 font-mono-tabular text-[11px]">
                <div className="rounded bg-[#101624] p-2 border border-slate-800/80">
                  <div className="text-[9.5px] uppercase text-slate-500">Ecliptic Pos</div>
                  <div className="mt-0.5 font-semibold text-[#E6ECF5]">
                    {focusedDetail.body.formattedDMS}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    λ {focusedDetail.body.elon.toFixed(3)}° · β{' '}
                    {focusedDetail.body.elat >= 0 ? '+' : ''}
                    {focusedDetail.body.elat.toFixed(2)}°
                  </div>
                </div>
                <div className="rounded bg-[#101624] p-2 border border-slate-800/80">
                  <div className="text-[9.5px] uppercase text-slate-500">Angular Velocity</div>
                  <div
                    className={`mt-0.5 font-semibold ${
                      focusedDetail.body.isRetrograde ? 'text-red-400' : 'text-emerald-400'
                    }`}
                  >
                    {focusedDetail.body.degPerDay >= 0 ? '+' : ''}
                    {focusedDetail.body.degPerDay.toFixed(4)}°/day
                  </div>
                  <div className="text-[10px] text-slate-400">
                    Dist {focusedDetail.body.distanceAu.toFixed(3)} AU
                  </div>
                </div>
              </div>

              {focusedDetail.body.shadowZone && (
                <div className="mt-2.5 rounded border border-rose-500/35 bg-rose-950/20 p-2.5 text-[11px]">
                  <div className="flex items-center justify-between font-semibold text-rose-300">
                    <span>
                      Active Shadow Zone (
                      {focusedDetail.body.shadowZone.phase.replace('_', '-')})
                    </span>
                    <span className="font-mono-tabular text-[10px]">
                      {focusedDetail.body.shadowZone.arcSpanDeg.toFixed(1)}° Arc
                    </span>
                  </div>
                  <div className="mt-1 font-mono-tabular text-[10.5px] text-slate-300">
                    Span: {focusedDetail.body.shadowZone.formattedSD} →{' '}
                    {focusedDetail.body.shadowZone.formattedSRx}
                  </div>
                  <div className="mt-1.5 grid grid-cols-2 gap-1 font-mono-tabular text-[10px] text-slate-400">
                    <button
                      type="button"
                      onClick={() => onJumpToDate(focusedDetail.body.shadowZone!.srxDate)}
                      className="rounded border border-slate-700/80 bg-[#0D1320] px-1.5 py-1 text-left hover:border-rose-400 cursor-pointer"
                    >
                      SRx: {focusedDetail.body.shadowZone.srxDate.toISOString().slice(0, 10)}
                    </button>
                    <button
                      type="button"
                      onClick={() => onJumpToDate(focusedDetail.body.shadowZone!.sdDate)}
                      className="rounded border border-slate-700/80 bg-[#0D1320] px-1.5 py-1 text-left hover:border-emerald-400 cursor-pointer"
                    >
                      SD: {focusedDetail.body.shadowZone.sdDate.toISOString().slice(0, 10)}
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-2.5 space-y-1.5 text-[11px]">
                {focusedDetail.nextStation && (
                  <button
                    type="button"
                    onClick={() => onJumpToDate(focusedDetail.nextStation!.date)}
                    className="flex w-full items-center justify-between rounded border border-slate-800 bg-[#101624] px-2.5 py-1.5 text-left hover:border-[#C8A45D]/70 cursor-pointer"
                  >
                    <span className="text-slate-400">
                      Next Station ({focusedDetail.nextStation.type})
                    </span>
                    <span className="font-mono-tabular font-medium text-[#F3DC9F]">
                      {focusedDetail.nextStation.date.toISOString().slice(0, 10)} ·{' '}
                      {focusedDetail.nextStation.formattedPos}
                    </span>
                  </button>
                )}
                {focusedDetail.nextIngress && (
                  <button
                    type="button"
                    onClick={() => onJumpToDate(focusedDetail.nextIngress!.date)}
                    className="flex w-full items-center justify-between rounded border border-slate-800 bg-[#101624] px-2.5 py-1.5 text-left hover:border-[#C8A45D]/70 cursor-pointer"
                  >
                    <span className="text-slate-400">Next Ingress</span>
                    <span className="font-mono-tabular font-medium text-[#E6ECF5]">
                      {focusedDetail.nextIngress.date.toISOString().slice(0, 10)} →{' '}
                      {focusedDetail.nextIngress.toSignGlyph}{' '}
                      {focusedDetail.nextIngress.toSign}
                    </span>
                  </button>
                )}
              </div>

              <div className="mt-2 text-[10px] text-slate-500">
                Showing {focusedDetail.activeAspects.length} active aspect beam(s), ranked by horizon.
              </div>
            </aside>
          )}
        </div>
      )}

      {/* FLUSH TOP-CENTER TELEMETRY BEZEL (Bodies · Beams)
          Sits flush with the top viewport edge (top-0, zero gap) to minimize vertical footprint */}
      <div
        className={`pointer-events-none absolute top-0 right-3 z-20 flex flex-col items-center justify-start left-3 lg:transition-[left] lg:duration-[380ms] lg:ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isSidebarCollapsed
            ? 'lg:left-3'
            : 'lg:left-[calc(min(33.3333vw,800px)-3.5rem+0.75rem)]'
        }`}
      >
        <div
          aria-label="Astrolabe Bodies and Aspect Beams Strip"
          className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-b-xl border-x border-b border-[#C8A45D]/35 bg-gradient-to-b from-[#0F1626]/95 to-[#070A12]/95 px-3.5 py-1 backdrop-blur-xl shadow-[0_10px_28px_rgba(0,0,0,0.78),inset_0_-1px_0_rgba(243,220,159,0.14)]"
        >
          {/* Quick Body Selector Strip (Outer Grand -> Inner Daily) */}
          <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto">
            <span className="shrink-0 font-mono-tabular text-[9px] font-semibold uppercase tracking-wider text-[#C8A45D]">
              Bodies
            </span>
            <div className="flex items-center gap-0.5">
              {[...snapshot.bodyList].reverse().map((b) => {
                const active = selectedBody === b.id;
                const isScaleVisible = active || activeScaleBodyIds.has(b.id);
                const isVoc =
                  b.id === 'Moon' &&
                  snapshot.lunar.isVoidOfCourse &&
                  !snapshot.lunar.eclipse;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => onSelectBody(active ? null : b.id)}
                    onMouseEnter={() => handleHoverBodyStart(b.id)}
                    onMouseLeave={() => handleHoverBodyEnd(b.id)}
                    title={`${b.name} (${b.formattedCompact})`}
                    className={`flex h-[22px] items-center gap-0.5 rounded px-1.5 font-mono-tabular text-[10.5px] transition cursor-pointer ${
                      !isScaleVisible ? 'opacity-35 hover:opacity-90 ' : ''
                    }${
                      active
                        ? 'bg-[#C8A45D]/25 text-[#F3DC9F] border border-[#F3DC9F]/70'
                        : b.isRetrograde
                          ? 'text-red-300 hover:bg-slate-800/80 border border-red-500/30'
                          : isVoc
                            ? 'text-slate-500 hover:bg-slate-800/80 border border-transparent'
                            : 'text-slate-300 hover:bg-slate-800/80 border border-transparent'
                    }`}
                  >
                    <span style={{ color: isVoc ? '#64748B' : b.color }}>
                      {b.glyph}
                    </span>
                    {b.isRetrograde && (
                      <span className="text-[8px] text-red-400">Rx</span>
                    )}
                    {isVoc && <span className="text-[8px] text-slate-500">voc</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="hidden md:block h-3 w-[1px] bg-slate-800" />

          {/* Aspect Beams Key */}
          <div
            className={`hidden md:flex items-center gap-2 font-mono-tabular text-[9.5px] text-slate-300 transition ${
              viewMode === 'HELIOCENTRIC' || aspectFilter === 'NONE'
                ? 'opacity-40'
                : ''
            }`}
          >
            <span className="shrink-0 text-[9px] font-semibold uppercase tracking-wider text-[#C8A45D]">
              Beams
            </span>
            <div className="flex items-center gap-2.5">
              <span className="flex items-center gap-1 whitespace-nowrap">
                <span className="h-2 w-2 rounded-full bg-[#EF4444]" /> 90° Sq
              </span>
              <span className="flex items-center gap-1 whitespace-nowrap">
                <span className="h-2 w-2 rounded-full bg-[#F59E0B]" /> 180° Opp
              </span>
              <span className="flex items-center gap-1 whitespace-nowrap">
                <span className="h-2 w-2 rounded-full bg-[#EAB308]" /> 0° Conj
              </span>
              <span
                className={`flex items-center gap-1 whitespace-nowrap transition ${
                  aspectFilter === 'HARD_ONLY' ? 'opacity-35' : ''
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-[#10B981]" /> 120° Tri
              </span>
              <span
                className={`flex items-center gap-1 whitespace-nowrap transition ${
                  aspectFilter === 'HARD_ONLY' ? 'opacity-35' : ''
                }`}
              >
                <span className="h-2 w-2 rounded-full bg-[#14B8A6]" /> 60° Sex
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* FLUSH SINGLE-LINE BOTTOM-CENTER TEMPORAL & SCENE CONTROLS BAR
          Sits flush with the bottom viewport edge (bottom-0, zero gap); ±5Y slider opens upward on demand */}
      <div
        className={`pointer-events-none absolute bottom-0 right-3 z-20 flex flex-col items-center justify-end left-3 lg:transition-[left] lg:duration-[380ms] lg:ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isSidebarCollapsed
            ? 'lg:left-3'
            : 'lg:left-[calc(min(33.3333vw,800px)-3.5rem+0.75rem)]'
        }`}
      >
        <div
          ref={bottomDockRef}
          aria-label="Astrolabe Temporal Transport, Hierarchy, and Optics Bar"
          className="pointer-events-auto relative w-fit max-w-full"
        >
          {/* UPWARD POPOVER 1: Precision UTC Datetime Picker & 8-Button Tactical Stepper */}
          {temporalExpanded && (
            <div
              role="region"
              aria-label="Precision UTC Date Picker and Tactical Stepper"
              className="absolute bottom-full left-0 mb-2 z-30 w-[390px] sm:w-[485px] max-w-full rounded-lg border border-[#C8A45D]/55 bg-[#090D16]/97 p-3 backdrop-blur-xl shadow-[0_-12px_40px_rgba(0,0,0,0.85)] animate-panel-tab-enter"
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-mono-tabular text-[10px] font-bold uppercase tracking-wider text-[#F3DC9F]">
                  <CalendarClock className="h-3.5 w-3.5 text-[#C8A45D]" />
                  Precision UTC Epoch &amp; Stepper
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="hidden sm:inline rounded border border-slate-800 bg-[#06090F] px-1.5 py-0.5 font-mono-tabular text-[9px] text-slate-400">
                    JD {snapshot.julianDay.toFixed(2)}
                  </span>
                  <div
                    title={snapshot.lunar.phaseName}
                    className="flex items-center gap-1 rounded border border-slate-800 bg-[#06090F] px-2 py-0.5 font-mono-tabular text-[9.5px] text-slate-300"
                  >
                    <Moon className="h-3 w-3 text-[#C8A45D]" />
                    <span>{snapshot.lunar.phaseName}</span>
                    <span className="font-semibold text-[#F3DC9F]">
                      {snapshot.lunar.illuminationPct.toFixed(0)}%
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTemporalExpanded(false)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                    aria-label="Close precision UTC drawer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <label
                htmlFor="utc-datetime-picker"
                className="flex w-full items-center justify-between gap-2 rounded border border-[#C8A45D]/35 bg-[#06090F] px-2.5 py-1.5 font-mono-tabular text-[11px] text-[#E6ECF5]"
              >
                <span className="text-[10px] text-slate-400 shrink-0">
                  Direct UTC Jump (±5Y)
                </span>
                <div className="flex items-center gap-1.5 min-w-0">
                  <input
                    id="utc-datetime-picker"
                    type="datetime-local"
                    value={toUtcDatetimeLocalValue(currentDate)}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      const parsed = new Date(`${e.target.value}:00Z`);
                      if (!Number.isNaN(parsed.getTime())) {
                        onJumpToDate(parsed);
                      }
                    }}
                    className="bg-transparent text-[11.5px] font-semibold text-[#F3DC9F] focus:outline-none min-w-0"
                  />
                  <span className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[9px] font-semibold text-slate-300">
                    UTC
                  </span>
                </div>
              </label>

              <div className="mt-2 grid grid-cols-8 gap-1 font-mono-tabular text-[10px]">
                {[
                  { id: 'step-m1m', label: '-1M', ms: -30 * MS_PER_DAY },
                  { id: 'step-m1w', label: '-1W', ms: -7 * MS_PER_DAY },
                  { id: 'step-m1d', label: '-1D', ms: -1 * MS_PER_DAY },
                  { id: 'step-m1h', label: '-1H', ms: -1 * MS_PER_HOUR },
                  { id: 'step-p1h', label: '+1H', ms: 1 * MS_PER_HOUR },
                  { id: 'step-p1d', label: '+1D', ms: 1 * MS_PER_DAY },
                  { id: 'step-p1w', label: '+1W', ms: 7 * MS_PER_DAY },
                  { id: 'step-p1m', label: '+1M', ms: 30 * MS_PER_DAY },
                ].map((btn) => (
                  <button
                    key={btn.id}
                    id={btn.id}
                    type="button"
                    onClick={() => stepByMs(btn.ms)}
                    className="rounded border border-slate-800 bg-[#0D1320] py-1.5 text-center font-medium text-slate-300 hover:border-[#C8A45D]/60 hover:text-[#F3DC9F] transition cursor-pointer"
                  >
                    {btn.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* UPWARD POPOVER 2: 4-Layer Influence Hierarchy Stack */}
          {hierarchyExpanded && (
            <div
              role="region"
              aria-label="Influence Hierarchy Layers"
              className="absolute bottom-full right-0 mb-2 z-30 w-[390px] sm:w-[440px] max-w-full rounded-lg border border-[#C8A45D]/55 bg-[#090D16]/97 p-3 backdrop-blur-xl shadow-[0_-12px_40px_rgba(0,0,0,0.85)] animate-panel-tab-enter"
            >
              <div className="mb-2 flex items-center justify-between font-mono-tabular text-[9.5px]">
                <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#F3DC9F]">
                  <Layers className="h-3.5 w-3.5 text-[#C8A45D]" />
                  Influence Hierarchy
                </span>
                <div className="flex items-center gap-2">
                  <span className="text-slate-400">
                    Click row to solo · Check to multi-select
                  </span>
                  {!allScalesActive && (
                    <button
                      type="button"
                      onClick={resetAllScales}
                      className="rounded border border-[#C8A45D]/60 bg-[#C8A45D]/20 px-1.5 py-0.5 font-semibold text-[#F3DC9F] hover:border-[#F3DC9F] cursor-pointer"
                    >
                      All 4
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setHierarchyExpanded(false)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                    aria-label="Close influence hierarchy drawer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="space-y-1 font-mono-tabular text-[10.5px]">
                {(
                  [
                    {
                      scale: 'GRAND' as InfluenceScale,
                      roman: 'I. GRAND',
                      horizon: '1–5Y+',
                      horizonColor: 'text-cyan-200/70',
                      titleColor: 'font-bold text-cyan-300',
                      readoutColor: 'font-semibold text-[#F3DC9F]',
                      activeRowClass: !allScalesActive
                        ? 'border border-cyan-400/75 bg-cyan-950/35 shadow-[0_0_14px_rgba(34,211,238,0.16)]'
                        : 'border border-transparent border-l-2 border-l-cyan-400 bg-[#0E1625]/90 hover:bg-[#142036]',
                      checkActiveClass:
                        'border-cyan-400 bg-cyan-400/25 text-cyan-200',
                      readout: hierarchySummary.topGrand
                        ? `${snapshot.bodies[hierarchySummary.topGrand.bodyA].glyph} ${hierarchySummary.topGrand.symbol} ${snapshot.bodies[hierarchySummary.topGrand.bodyB].glyph} (${hierarchySummary.topGrand.orb.toFixed(2)}°)`
                        : '♅ · ♆ · ♇ Secular Base',
                    },
                    {
                      scale: 'CYCLICAL' as InfluenceScale,
                      roman: 'II. CYCLICAL',
                      horizon: '3–12M',
                      horizonColor: 'text-amber-300/80',
                      titleColor: 'font-bold text-[#F3DC9F]',
                      readoutColor: 'font-semibold text-rose-200',
                      activeRowClass: !allScalesActive
                        ? 'border border-[#E3C582]/80 bg-[#1B1722]/95 shadow-[0_0_14px_rgba(227,197,130,0.18)]'
                        : 'border border-transparent border-l-2 border-l-[#E3C582] bg-[#14131D]/90 hover:bg-[#1D1B2A]',
                      checkActiveClass:
                        'border-[#E3C582] bg-[#C8A45D]/30 text-[#F3DC9F]',
                      readout: snapshot.lunar.eclipse
                        ? `⚡ ${snapshot.lunar.eclipse.type === 'SOLAR_ECLIPSE' ? 'Solar' : 'Lunar'} Eclipse · ☋ ${hierarchySummary.southNode.signShort}`
                        : hierarchySummary.topCyclical
                          ? `${snapshot.bodies[hierarchySummary.topCyclical.bodyA].glyph} ${hierarchySummary.topCyclical.symbol} ${snapshot.bodies[hierarchySummary.topCyclical.bodyB].glyph} (${hierarchySummary.topCyclical.orb.toFixed(2)}°) · ☋ ${hierarchySummary.southNode.signShort}`
                          : `☋ ${hierarchySummary.southNode.formattedCompact}`,
                    },
                    {
                      scale: 'SWING' as InfluenceScale,
                      roman: 'III. SWING',
                      horizon: '2–8W',
                      horizonColor: 'text-slate-400',
                      titleColor: 'font-semibold text-amber-200/95',
                      readoutColor: 'text-slate-200',
                      activeRowClass: !allScalesActive
                        ? 'border border-amber-400/75 bg-amber-950/30 shadow-[0_0_12px_rgba(245,158,11,0.15)]'
                        : 'border border-transparent border-l-2 border-l-amber-500/75 bg-[#0C111B]/85 hover:bg-[#131B2B]',
                      checkActiveClass:
                        'border-amber-400 bg-amber-500/25 text-amber-200',
                      readout: hierarchySummary.topSwing
                        ? `${snapshot.bodies[hierarchySummary.topSwing.bodyA].glyph} ${hierarchySummary.topSwing.symbol} ${snapshot.bodies[hierarchySummary.topSwing.bodyB].glyph} (${hierarchySummary.topSwing.orb.toFixed(2)}°)`
                        : `♂ ${snapshot.bodies.Mars.formattedCompact} · ♀ ${snapshot.bodies.Venus.signShort}`,
                    },
                    {
                      scale: 'DAILY' as InfluenceScale,
                      roman: 'IV. DAILY',
                      horizon: '1–3D',
                      horizonColor: 'text-slate-500',
                      titleColor: 'font-medium text-slate-300',
                      readoutColor: 'text-[10px] text-slate-400',
                      activeRowClass: !allScalesActive
                        ? 'border border-slate-400/70 bg-slate-800/55'
                        : 'border border-transparent border-l-2 border-l-slate-600/70 bg-[#080B12]/75 hover:bg-[#0E131F]',
                      checkActiveClass:
                        'border-slate-400 bg-slate-600/35 text-slate-200',
                      readout:
                        snapshot.lunar.isVoidOfCourse && !snapshot.lunar.eclipse
                          ? `☽ VOC (${snapshot.lunar.vocHoursRemaining?.toFixed(1)}h → ${snapshot.lunar.nextSignGlyph}${snapshot.lunar.nextSignShort})`
                          : `☽ ${snapshot.bodies.Moon.formattedCompact} · ${snapshot.lunar.phaseName}`,
                    },
                  ]
                ).map((tier) => {
                  const isOn = activeScales[tier.scale];
                  return (
                    <div
                      key={tier.scale}
                      className={`flex items-center gap-2 rounded px-2 py-1.5 transition ${
                        isOn
                          ? tier.activeRowClass
                          : 'border border-slate-800/50 bg-[#070A10]/55 opacity-45 hover:opacity-75'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleScaleLayer(tier.scale)}
                        aria-label={`Toggle ${tier.roman} layer`}
                        aria-pressed={isOn}
                        title={
                          isOn
                            ? `Hide ${tier.roman} layer in 3D Astrolabe`
                            : `Add ${tier.roman} layer to 3D Astrolabe`
                        }
                        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border transition cursor-pointer ${
                          isOn
                            ? tier.checkActiveClass
                            : 'border-slate-700 bg-[#05070B] text-transparent hover:border-slate-500'
                        }`}
                      >
                        <Check className="h-2.5 w-2.5 stroke-[3]" />
                      </button>

                      <button
                        type="button"
                        onClick={(e) =>
                          selectScaleRow(
                            tier.scale,
                            e.metaKey || e.ctrlKey || e.shiftKey,
                          )
                        }
                        title="Click to isolate this horizon (click again to show all · ⌘/Shift+Click to multi-select)"
                        className="flex flex-1 min-w-0 items-center justify-between gap-2 text-left cursor-pointer"
                      >
                        <span className={`shrink-0 ${tier.titleColor}`}>
                          {tier.roman}{' '}
                          <span className={`text-[9px] font-normal ${tier.horizonColor}`}>
                            {tier.horizon}
                          </span>
                        </span>
                        <span className={`truncate ${tier.readoutColor}`}>
                          {tier.readout}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* UPWARD POPOVER 3: View Selector, HUD Density & 3D Astrolabe Optics */}
          {opticsMenuOpen && (
            <div
              role="region"
              aria-label="View, HUD and 3D Astrolabe Optics"
              className="absolute bottom-full right-0 mb-2 z-30 w-[370px] sm:w-[415px] max-w-full rounded-lg border border-[#C8A45D]/55 bg-[#090D16]/97 p-3 backdrop-blur-xl shadow-[0_-12px_40px_rgba(0,0,0,0.85)] space-y-2.5 animate-panel-tab-enter"
            >
              <div className="flex items-center justify-between">
                <span className="font-mono-tabular text-[10px] font-bold uppercase tracking-wider text-[#F3DC9F]">
                  View, HUD &amp; 3D Astrolabe Optics
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    id="camera-reset-btn"
                    type="button"
                    onClick={() =>
                      setCameraPreset((p) => ({ mode: 'RECENTER', seq: p.seq + 1 }))
                    }
                    className="flex items-center gap-1 rounded border border-slate-800 bg-[#0D1320] px-1.5 py-0.5 font-mono-tabular text-[9px] font-semibold text-[#E3C582] hover:border-[#C8A45D]/60 hover:text-[#F3DC9F] cursor-pointer"
                    title="Recenter Pan Target to Origin (or double-click floor)"
                  >
                    <RotateCcw className="h-2.5 w-2.5" /> Center Origin
                  </button>
                  <button
                    type="button"
                    onClick={() => setOpticsMenuOpen(false)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                    aria-label="Close optics drawer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* 2-Column Row: Camera View | Coordinate Frame */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <div className="font-mono-tabular text-[9px] uppercase tracking-wider text-slate-400">
                    Camera View
                  </div>
                  <div className="grid grid-cols-2 gap-1 rounded border border-slate-800/90 bg-[#06090F] p-0.5 text-[10.5px]">
                    <button
                      id="camera-perspective-btn"
                      type="button"
                      onClick={() => {
                        setActiveCameraView('PERSPECTIVE');
                        setCameraPreset((p) => ({ mode: 'PERSPECTIVE', seq: p.seq + 1 }));
                      }}
                      className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 transition cursor-pointer ${
                        activeCameraView === 'PERSPECTIVE'
                          ? 'border border-[#C8A45D]/55 bg-[#141C2B] text-[#F3DC9F] font-semibold'
                          : 'border border-transparent text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Compass className="h-3 w-3 text-[#C8A45D]" /> 3D Tilt
                    </button>
                    <button
                      id="camera-topdown-btn"
                      type="button"
                      onClick={() => {
                        setActiveCameraView('TOPDOWN');
                        setCameraPreset((p) => ({ mode: 'TOPDOWN', seq: p.seq + 1 }));
                      }}
                      className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 transition cursor-pointer ${
                        activeCameraView === 'TOPDOWN'
                          ? 'border border-[#C8A45D]/55 bg-[#141C2B] text-[#F3DC9F] font-semibold'
                          : 'border border-transparent text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Focus className="h-3 w-3 text-[#C8A45D]" /> Top-Down
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="font-mono-tabular text-[9px] uppercase tracking-wider text-slate-400">
                    Coordinate Frame
                  </div>
                  <div className="grid grid-cols-2 gap-1 rounded border border-slate-800/90 bg-[#06090F] p-0.5 text-[10.5px]">
                    <button
                      type="button"
                      onClick={() => onChangeViewMode('GEOCENTRIC')}
                      className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 transition cursor-pointer ${
                        viewMode === 'GEOCENTRIC'
                          ? 'border border-[#C8A45D]/55 bg-[#141C2B] text-[#F3DC9F] font-semibold'
                          : 'border border-transparent text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Globe className="h-3 w-3 text-sky-400" /> Geo
                    </button>
                    <button
                      id="toggle-coordinate-view"
                      type="button"
                      onClick={() => onChangeViewMode('HELIOCENTRIC')}
                      className={`flex items-center justify-center gap-1 rounded px-1.5 py-1 transition cursor-pointer ${
                        viewMode === 'HELIOCENTRIC'
                          ? 'border border-sky-400/55 bg-sky-500/20 text-sky-200 font-semibold'
                          : 'border border-transparent text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <SunMedium className="h-3 w-3 text-amber-400" /> Helio
                    </button>
                  </div>
                </div>
              </div>

              {/* 2-Column Row: Aspect Chords | HUD Badge Density */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <div className="font-mono-tabular text-[9px] uppercase tracking-wider text-slate-400">
                    Aspect Chords
                  </div>
                  <div className="grid grid-cols-3 gap-0.5 rounded border border-slate-800/90 bg-[#06090F] p-0.5 text-[10px]">
                    <button
                      id="filter-all-aspects"
                      type="button"
                      onClick={() => onChangeAspectFilter('ALL')}
                      className={`rounded px-1.5 py-1 transition cursor-pointer ${
                        aspectFilter === 'ALL'
                          ? 'border border-[#C8A45D]/55 bg-[#C8A45D]/20 text-[#F3DC9F] font-semibold'
                          : 'border border-transparent text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      All
                    </button>
                    <button
                      id="filter-hard-aspects"
                      type="button"
                      onClick={() => onChangeAspectFilter('HARD_ONLY')}
                      className={`rounded px-1.5 py-1 transition cursor-pointer ${
                        aspectFilter === 'HARD_ONLY'
                          ? 'border border-rose-500/55 bg-rose-500/20 text-rose-200 font-semibold'
                          : 'border border-transparent text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Hard
                    </button>
                    <button
                      id="filter-none-aspects"
                      type="button"
                      onClick={() => onChangeAspectFilter('NONE')}
                      className={`rounded px-1.5 py-1 transition cursor-pointer ${
                        aspectFilter === 'NONE'
                          ? 'border border-slate-600 bg-slate-800 text-slate-200 font-semibold'
                          : 'border border-transparent text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Off
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center gap-1 font-mono-tabular text-[9px] uppercase tracking-wider text-slate-400">
                    <Eye className="h-3 w-3 text-slate-400" /> HUD Badges
                  </div>
                  <div
                    id="cycle-label-density-btn"
                    className="grid grid-cols-3 gap-0.5 rounded border border-slate-800/90 bg-[#06090F] p-0.5 text-[10px]"
                  >
                    {(['FULL', 'COMPACT', 'OFF'] as LabelDensityMode[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setLabelDensity(mode)}
                        className={`rounded px-1.5 py-1 font-mono-tabular transition cursor-pointer ${
                          labelDensity === mode
                            ? 'border border-[#C8A45D]/55 bg-[#141C2B] text-[#F3DC9F] font-semibold'
                            : 'border border-transparent text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {mode === 'FULL' ? 'Full' : mode === 'COMPACT' ? 'Compact' : 'Off'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* 2-Column Row: Shadow Arcs | Gesture Input */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                <button
                  id="filter-shadow-zones"
                  type="button"
                  onClick={onToggleShadowZones}
                  className="flex items-center justify-between gap-1.5 rounded border border-slate-800/90 bg-[#070B13] px-2 py-1.5 text-[10.5px] hover:border-slate-700 transition cursor-pointer"
                >
                  <span className="flex items-center gap-1.5 text-slate-200 truncate">
                    <Sparkles className="h-3 w-3 shrink-0 text-rose-400" />
                    <span className="truncate">Shadow Arcs</span>
                  </span>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 font-mono-tabular text-[9px] font-bold ${
                      showShadowZones
                        ? 'border border-rose-500/45 bg-rose-500/20 text-rose-200'
                        : 'border border-slate-700 bg-slate-800/80 text-slate-400'
                    }`}
                  >
                    {showShadowZones ? 'ON' : 'OFF'}
                  </span>
                </button>

                <button
                  id="toggle-input-mode-btn"
                  type="button"
                  onClick={() =>
                    setInputMode((m) => (m === 'TRACKPAD' ? 'MOUSE' : 'TRACKPAD'))
                  }
                  className="flex items-center justify-between gap-1.5 rounded border border-slate-800/90 bg-[#070B13] px-2 py-1.5 text-[10.5px] hover:border-slate-700 transition cursor-pointer"
                  title={
                    inputMode === 'TRACKPAD'
                      ? '2-finger glide = Pan/Track, Pinch = Zoom, Drag = Orbit'
                      : 'Wheel = Zoom, Right/Shift+drag = Pan, Left-drag = Orbit'
                  }
                >
                  <span className="flex items-center gap-1.5 text-slate-200 truncate">
                    {inputMode === 'TRACKPAD' ? (
                      <Touchpad className="h-3 w-3 shrink-0 text-[#C8A45D]" />
                    ) : (
                      <MousePointer2 className="h-3 w-3 shrink-0 text-sky-400" />
                    )}
                    <span className="truncate">Input</span>
                  </span>
                  <span className="shrink-0 rounded border border-[#C8A45D]/40 bg-[#C8A45D]/15 px-1.5 py-0.5 font-mono-tabular text-[9px] font-semibold text-[#F3DC9F]">
                    {inputMode === 'TRACKPAD' ? 'Trackpad' : 'Mouse'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* UPWARD POPOVER 4: On-Demand ±5Y (10-Year) Continuous Horological Timeline Scrubber */}
          {scrubberOpen && (
            <div
              role="region"
              aria-label="10-Year Ephemeris Timeline Scrubber"
              className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-30 w-[min(calc(100vw-24px),860px)] rounded-xl border border-[#C8A45D]/55 bg-[#090D16]/97 px-4 pt-2.5 pb-3.5 backdrop-blur-xl shadow-[0_-14px_44px_rgba(0,0,0,0.88)] animate-panel-tab-enter"
            >
              <div className="mb-2 flex items-center justify-between gap-3 font-mono-tabular text-[10px]">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-bold uppercase tracking-wider text-[#F3DC9F]">
                    ±5Y Ephemeris Timeline Scrubber
                  </span>
                  <span className="hidden md:inline text-slate-400">
                    · Click ◆ pins to jump to macro inflections
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="rounded border border-slate-800 bg-[#06090F] px-2 py-0.5 text-[9.5px] font-semibold text-[#E3C582]">
                    {snapshot.date.toISOString().slice(0, 10)} (
                    {formatCompactOffset(deltaDaysFromNow)})
                  </span>
                  <button
                    type="button"
                    onClick={() => setScrubberOpen(false)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                    aria-label="Close timeline scrubber"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <span className="shrink-0 pt-1.5 font-mono-tabular text-[10.5px] font-semibold text-slate-300">
                  {new Date(minMs).getUTCFullYear()}
                </span>

                <div className="relative flex-1">
                  {/* Spacious 28px track lane so the 24px brass slider thumb never collides with ticks or header */}
                  <div className="relative flex h-7 items-center">
                    <input
                      id="five-year-scrubber-slider"
                      type="range"
                      min={minMs}
                      max={maxMs}
                      step={MS_PER_HOUR}
                      value={clampedMs}
                      onChange={(e) => onJumpToDate(new Date(Number(e.target.value)))}
                      aria-label="Continuous 10-year ephemeris timeline slider"
                      className="astrolabe-scrubber relative z-10 m-0 block w-full"
                    />

                    {bookmarks.map((bm) => {
                      const pct = ((bm.date.getTime() - minMs) / (maxMs - minMs)) * 100;
                      return (
                        <button
                          key={`pin-${bm.id}`}
                          type="button"
                          onClick={() => onJumpToDate(bm.date)}
                          style={{ left: `${pct}%` }}
                          title={`${bm.date.toISOString().slice(0, 10)} — ${bm.shortLabel} (${bm.regimeTag})`}
                          aria-label={`Jump to ${bm.shortLabel}`}
                          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 z-20 h-2.5 w-2.5 rotate-45 border border-[#07090E] bg-[#F3DC9F] hover:scale-150 hover:bg-white shadow-[0_0_8px_rgba(243,220,159,0.8)] transition-transform cursor-pointer"
                        />
                      );
                    })}
                  </div>

                  {/* Graduated Horological Year & Quarter Ticks cleanly below the 24px thumb */}
                  <div className="relative mt-0.5 h-4">
                    {monthMinorTicks.map((pct, idx) => (
                      <span
                        key={idx}
                        style={{ left: `${pct}%` }}
                        className="pointer-events-none absolute top-0 h-1.5 w-[1px] bg-slate-700/75"
                      />
                    ))}
                    {yearTicks.map((yt) => (
                      <div
                        key={yt.year}
                        style={{ left: `${yt.pct}%` }}
                        className="pointer-events-none absolute top-0 -translate-x-1/2 flex flex-col items-center"
                      >
                        <span className="h-2 w-[1px] bg-[#C8A45D]/70" />
                        <span className="mt-0.5 font-mono-tabular text-[9.5px] leading-none text-slate-400">
                          &apos;{String(yt.year).slice(-2)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <span className="shrink-0 pt-1.5 font-mono-tabular text-[10.5px] font-semibold text-slate-300">
                  {new Date(maxMs).getUTCFullYear()}
                </span>
              </div>
            </div>
          )}

          {/* UPWARD POPOVER 5: Grouped Play Controls Popup (Play/Pause, FWD/REV, Speeds, Day/Week Steppers) */}
          {playMenuOpen && (
            <div
              role="region"
              aria-label="Time-Lapse Playback Controls and Day Stepper"
              className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 z-30 w-max max-w-[calc(100vw-24px)] rounded-xl border border-[#C8A45D]/55 bg-[#090D16]/97 px-3.5 py-2.5 backdrop-blur-xl shadow-[0_-14px_44px_rgba(0,0,0,0.88)] animate-panel-tab-enter"
            >
              <div className="mb-2 flex items-center justify-between gap-3 font-mono-tabular text-[10px]">
                <span className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-[#F3DC9F]">
                  {isPlaying ? (
                    <Pause className="h-3 w-3 text-amber-300" />
                  ) : (
                    <Play className="h-3 w-3 text-[#C8A45D]" />
                  )}
                  Time-Lapse Transport &amp; Stepper
                </span>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold ${
                      isPlaying
                        ? 'border-amber-400/60 bg-amber-500/20 text-[#FFF3D6]'
                        : 'border-slate-800 bg-[#06090F] text-slate-400'
                    }`}
                  >
                    {isPlaying ? 'PLAYING' : 'IDLE'} · {playbackReverse ? '-' : '+'}
                    {playbackSpeed}d/s
                  </span>
                  <button
                    type="button"
                    onClick={() => setPlayMenuOpen(false)}
                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
                    aria-label="Close playback controls popup"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5">
                <button
                  id="timeline-play-toggle"
                  type="button"
                  onClick={onTogglePlay}
                  title={isPlaying ? 'Pause Time-Lapse' : 'Start Time-Lapse'}
                  className={`flex h-7 items-center gap-1.5 rounded-md px-3 font-mono-tabular text-[10.5px] font-bold tracking-wider whitespace-nowrap transition cursor-pointer ${
                    isPlaying
                      ? 'border border-[#F3DC9F] bg-amber-500/30 text-[#FFF3D6] shadow-[0_0_12px_rgba(227,197,130,0.35)]'
                      : 'border border-[#C8A45D]/65 bg-gradient-to-b from-[#1B2436] to-[#111827] text-[#F3DC9F] hover:border-[#F3DC9F] shadow-[0_2px_10px_rgba(0,0,0,0.45)]'
                  }`}
                >
                  {isPlaying ? (
                    <Pause className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Play className="h-3.5 w-3.5 shrink-0 fill-[#F3DC9F]/25" />
                  )}
                  <span>{isPlaying ? 'PAUSE' : 'PLAY'}</span>
                </button>

                <button
                  id="timeline-direction-toggle"
                  type="button"
                  onClick={onToggleReverse}
                  title="Toggle Forward / Reverse Time-Lapse"
                  className={`flex h-7 items-center gap-1 rounded-md border px-2 font-mono-tabular text-[10px] font-semibold whitespace-nowrap transition cursor-pointer ${
                    playbackReverse
                      ? 'border-rose-500/65 bg-rose-500/20 text-rose-200'
                      : 'border-slate-700/85 bg-[#0E1422] text-slate-300 hover:border-[#C8A45D]/50 hover:text-[#F3DC9F]'
                  }`}
                >
                  {playbackReverse ? (
                    <>
                      <Rewind className="h-3 w-3 shrink-0" />
                      <span>REV</span>
                    </>
                  ) : (
                    <>
                      <FastForward className="h-3 w-3 shrink-0" />
                      <span>FWD</span>
                    </>
                  )}
                </button>

                <div
                  className="flex h-7 items-center rounded-md border border-slate-800 bg-[#06090F] p-0.5 font-mono-tabular text-[10px] whitespace-nowrap"
                  role="group"
                  aria-label="Playback speed selector"
                >
                  {([1, 7, 30] as PlaybackSpeedDaysPerSec[]).map((spd) => (
                    <button
                      key={spd}
                      id={`speed-${spd}d`}
                      type="button"
                      onClick={() => onChangeSpeed(spd)}
                      title={`${playbackReverse ? '-' : '+'}${spd} days/sec`}
                      className={`rounded px-2 py-0.5 transition cursor-pointer ${
                        playbackSpeed === spd
                          ? 'bg-[#C8A45D]/30 text-[#F3DC9F] font-bold shadow-[inset_0_0_0_1px_rgba(227,197,130,0.35)]'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {spd}d/s
                    </button>
                  ))}
                </div>

                <div className="hidden sm:block h-4 w-[1px] bg-slate-800 mx-0.5 shrink-0" />

                <div className="flex items-center gap-1 shrink-0 flex-nowrap">
                  <button
                    type="button"
                    onClick={() => stepByMs(-7 * MS_PER_DAY)}
                    title="Step Back 7 Days"
                    className="flex h-7 items-center rounded-md border border-slate-800 bg-[#0D1320] px-2 font-mono-tabular text-[10px] text-slate-300 hover:border-[#C8A45D]/60 hover:text-[#F3DC9F] whitespace-nowrap transition cursor-pointer"
                  >
                    -7D
                  </button>
                  <button
                    type="button"
                    onClick={() => stepByMs(-MS_PER_DAY)}
                    title="Step Back 1 Day"
                    className="flex h-7 items-center rounded-md border border-slate-800 bg-[#0D1320] px-2 font-mono-tabular text-[10px] text-slate-300 hover:border-[#C8A45D]/60 hover:text-[#F3DC9F] whitespace-nowrap transition cursor-pointer"
                  >
                    -1D
                  </button>
                  <button
                    type="button"
                    onClick={() => stepByMs(MS_PER_DAY)}
                    title="Step Forward 1 Day"
                    className="flex h-7 items-center rounded-md border border-slate-800 bg-[#0D1320] px-2 font-mono-tabular text-[10px] text-slate-300 hover:border-[#C8A45D]/60 hover:text-[#F3DC9F] whitespace-nowrap transition cursor-pointer"
                  >
                    +1D
                  </button>
                  <button
                    type="button"
                    onClick={() => stepByMs(7 * MS_PER_DAY)}
                    title="Step Forward 7 Days"
                    className="flex h-7 items-center rounded-md border border-slate-800 bg-[#0D1320] px-2 font-mono-tabular text-[10px] text-slate-300 hover:border-[#C8A45D]/60 hover:text-[#F3DC9F] whitespace-nowrap transition cursor-pointer"
                  >
                    +7D
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* MAIN FLUSH SINGLE-LINE TEMPORAL & SCENE CONTROLS BEZEL (bottom-0, zero gap, 1 clean row) */}
          <div className="flex max-w-full items-center gap-2.5 overflow-x-auto rounded-t-xl border-x border-t border-[#C8A45D]/45 bg-gradient-to-b from-[#111827]/96 via-[#0A0E18]/96 to-[#070A12]/97 px-3 sm:px-3.5 py-1.5 backdrop-blur-xl shadow-[0_-14px_44px_rgba(0,0,0,0.86),inset_0_1px_0_rgba(243,220,159,0.2)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {/* LEFT SECTION: [ Now + Epoch Readout ] + [ Play Menu | Slider Popup ] */}
            <div className="flex items-center gap-2.5 shrink-0 flex-nowrap">
              {/* Now Reset Button + Active Astrolabe Date & Precision Picker Trigger */}
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  id="timeline-reset-now"
                  type="button"
                  onClick={() => {
                    if (isPlaying) onTogglePlay();
                    if (playbackReverse) onToggleReverse();
                    onJumpToDate(new Date(referenceNow.getTime()));
                  }}
                  title="Reset Playback & Jump to Live Current UTC Epoch"
                  className={`flex h-7 items-center gap-1 rounded-md border px-2 font-mono-tabular text-[10px] font-bold whitespace-nowrap transition cursor-pointer ${
                    Math.abs(deltaDaysFromNow) < 0.05 && !isPlaying
                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                      : 'border-[#C8A45D]/50 bg-[#121826] text-[#F3DC9F] hover:border-[#F3DC9F]'
                  }`}
                >
                  <RotateCcw className="h-3 w-3 shrink-0" />
                  <span>NOW</span>
                </button>

                <button
                  id="toggle-temporal-expand-btn"
                  type="button"
                  onClick={() => {
                    setTemporalExpanded((open) => {
                      const next = !open;
                      if (next) {
                        setHierarchyExpanded(false);
                        setOpticsMenuOpen(false);
                        setScrubberOpen(false);
                        setPlayMenuOpen(false);
                      }
                      return next;
                    });
                  }}
                  aria-expanded={temporalExpanded}
                  title="Open Precision UTC Date Picker & Tactical Step Grid"
                  className={`group flex h-7 items-center gap-1.5 rounded-md border px-2 text-left transition cursor-pointer ${
                    temporalExpanded
                      ? 'border-[#F3DC9F]/80 bg-[#151E30] shadow-[0_0_12px_rgba(227,197,130,0.2)]'
                      : 'border-[#C8A45D]/40 bg-[#0D1322]/90 hover:border-[#F3DC9F]/70 hover:bg-[#131B2E]'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5 shrink-0 text-[#E3C582]" />
                  <span className="font-mono-tabular text-[12.5px] xl:text-[13.5px] leading-none font-bold tracking-wide text-[#FFF3D6] whitespace-nowrap">
                    {snapshot.date.toISOString().replace('T', ' ').slice(0, 16)} UTC
                  </span>
                  {temporalExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#F3DC9F]" />
                  ) : (
                    <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[#C8A45D]/85 group-hover:text-[#F3DC9F]" />
                  )}
                </button>

                <span
                  title={
                    Math.abs(deltaDaysFromNow) < 0.05
                      ? 'Live Real-Time Epoch'
                      : `${deltaDaysFromNow > 0 ? '+' : ''}${deltaDaysFromNow.toFixed(1)} days vs Now`
                  }
                  className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 font-mono-tabular text-[9.5px] leading-none font-bold tracking-wide ${
                    Math.abs(deltaDaysFromNow) < 0.05
                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                      : 'border-[#C8A45D]/45 bg-[#C8A45D]/15 text-[#F3DC9F]'
                  }`}
                >
                  {formatCompactOffset(deltaDaysFromNow)}
                </span>

                <span
                  title="Julian Day (JD) — continuous astronomical day count since 12:00 UTC on Jan 1, 4713 BC used by JPL / VSOP87 ephemeris calculations"
                  className="hidden md:inline font-mono-tabular text-[10px] leading-none text-slate-400 whitespace-nowrap cursor-help"
                >
                  JD {snapshot.julianDay.toFixed(2)}
                </span>
              </div>

              {/* Streamlined Temporal Actions: Play Menu Button · Slider Popup Button */}
              <div className="flex items-center gap-1.5 shrink-0 flex-nowrap">
                {/* 1. Play Menu Button (opens Play Controls Popup) */}
                <button
                  id="toggle-play-menu-btn"
                  type="button"
                  onClick={() => {
                    setPlayMenuOpen((open) => {
                      const next = !open;
                      if (next) {
                        setTemporalExpanded(false);
                        setScrubberOpen(false);
                        setHierarchyExpanded(false);
                        setOpticsMenuOpen(false);
                      }
                      return next;
                    });
                  }}
                  aria-expanded={playMenuOpen}
                  title="Open Time-Lapse Play Controls & Day Stepper"
                  className={`flex h-7 items-center gap-1.5 rounded-md border px-2.5 font-mono-tabular text-[10.5px] font-bold tracking-wider whitespace-nowrap transition cursor-pointer ${
                    isPlaying
                      ? 'border-[#F3DC9F] bg-amber-500/30 text-[#FFF3D6] shadow-[0_0_12px_rgba(227,197,130,0.35)]'
                      : playMenuOpen
                        ? 'border-[#F3DC9F]/80 bg-[#151E30] text-[#F3DC9F] shadow-[0_0_12px_rgba(227,197,130,0.2)]'
                        : 'border-[#C8A45D]/65 bg-gradient-to-b from-[#1B2436] to-[#111827] text-[#F3DC9F] hover:border-[#F3DC9F] shadow-[0_2px_10px_rgba(0,0,0,0.45)]'
                  }`}
                >
                  {isPlaying ? (
                    <Pause className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Play className="h-3.5 w-3.5 shrink-0 fill-[#F3DC9F]/25" />
                  )}
                  <span>{isPlaying ? 'PLAYING' : 'PLAY'}</span>
                  {isPlaying && (
                    <span className="rounded bg-[#070A12]/70 px-1 py-[0.5px] text-[9px] font-semibold text-[#F3DC9F]">
                      {playbackReverse ? '-' : '+'}
                      {playbackSpeed}d/s
                    </span>
                  )}
                  {playMenuOpen ? (
                    <ChevronDown className="h-3 w-3 shrink-0 text-[#F3DC9F]" />
                  ) : (
                    <ChevronUp className="h-3 w-3 shrink-0 text-[#C8A45D]/90" />
                  )}
                </button>

                {/* 2. Slider Popup Icon Button (opens ±5Y Timeline Scrubber) */}
                <button
                  id="toggle-timeline-scrubber-btn"
                  type="button"
                  onClick={() => {
                    setScrubberOpen((open) => {
                      const next = !open;
                      if (next) {
                        setPlayMenuOpen(false);
                        setTemporalExpanded(false);
                        setHierarchyExpanded(false);
                        setOpticsMenuOpen(false);
                      }
                      return next;
                    });
                  }}
                  aria-expanded={scrubberOpen}
                  aria-label="Toggle ±5Y Timeline Slider"
                  title={
                    scrubberOpen
                      ? 'Hide ±5Y Timeline Slider'
                      : 'Show ±5Y Timeline Slider'
                  }
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition cursor-pointer ${
                    scrubberOpen
                      ? 'border-[#F3DC9F]/80 bg-[#151E30] text-[#F3DC9F] shadow-[0_0_12px_rgba(227,197,130,0.22)]'
                      : 'border-slate-800 bg-[#0D1320] text-[#E3C582] hover:border-[#C8A45D]/60 hover:text-[#F3DC9F]'
                  }`}
                >
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  >
                    <line
                      x1="1.5"
                      y1="7"
                      x2="14.5"
                      y2="7"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                      opacity="0.65"
                    />
                    <line
                      x1="3"
                      y1="11"
                      x2="3"
                      y2="13"
                      stroke="currentColor"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                      opacity="0.55"
                    />
                    <line
                      x1="8"
                      y1="11"
                      x2="8"
                      y2="13"
                      stroke="currentColor"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                      opacity="0.55"
                    />
                    <line
                      x1="13"
                      y1="11"
                      x2="13"
                      y2="13"
                      stroke="currentColor"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                      opacity="0.55"
                    />
                    <rect
                      x="8.2"
                      y="2.5"
                      width="3.2"
                      height="9"
                      rx="0.8"
                      fill="currentColor"
                    />
                  </svg>
                </button>
              </div>
            </div>

            {/* Vertical Brass Separator between Temporal Controls and Scene Controls */}
            <div
              aria-hidden="true"
              className="h-5 w-[1px] shrink-0 bg-gradient-to-b from-[#C8A45D]/15 via-[#C8A45D]/45 to-[#C8A45D]/15"
            />

            {/* RIGHT SECTION: Full-Text Hierarchy Button (zero ellipsis) + Icon-Only Optics Button */}
            <div className="flex items-center gap-1.5 shrink-0 flex-nowrap">
              <button
                id="influence-hierarchy-dropdown-btn"
                type="button"
                onClick={() => {
                  setHierarchyExpanded((open) => {
                    const next = !open;
                    if (next) {
                      setOpticsMenuOpen(false);
                      setTemporalExpanded(false);
                      setScrubberOpen(false);
                      setPlayMenuOpen(false);
                    }
                    return next;
                  });
                }}
                aria-expanded={hierarchyExpanded}
                title="Toggle Influence Hierarchy Layers"
                className={`flex h-7 shrink-0 items-center gap-2 rounded-md border px-2.5 font-mono-tabular text-[10.5px] font-semibold whitespace-nowrap transition cursor-pointer ${
                  hierarchyExpanded
                    ? 'border-[#F3DC9F]/80 bg-[#131B2C] text-[#F3DC9F] shadow-[0_0_12px_rgba(227,197,130,0.18)]'
                    : !allScalesActive
                      ? 'border-[#C8A45D]/60 bg-[#C8A45D]/15 text-[#F3DC9F]'
                      : 'border-slate-800 bg-[#0D1320] text-slate-200 hover:border-[#C8A45D]/60 hover:text-[#F3DC9F]'
                }`}
              >
                <Layers className="h-3.5 w-3.5 shrink-0 text-[#C8A45D]" />
                <span>Hierarchy</span>
                <span
                  className={`rounded px-1.5 py-[1px] text-[9px] whitespace-nowrap ${
                    !allScalesActive
                      ? 'bg-[#C8A45D]/30 text-[#FFF3D6]'
                      : 'bg-[#070A12] text-slate-400'
                  }`}
                >
                  {!allScalesActive
                    ? (() => {
                        const activeList = (
                          ['GRAND', 'CYCLICAL', 'SWING', 'DAILY'] as InfluenceScale[]
                        ).filter((s) => activeScales[s]);
                        if (activeList.length === 1) {
                          const labelMap: Record<InfluenceScale, string> = {
                            GRAND: 'Grand',
                            CYCLICAL: 'Cyclical',
                            SWING: 'Swing',
                            DAILY: 'Daily',
                          };
                          return labelMap[activeList[0]];
                        }
                        return `${activeList.length} / 4`;
                      })()
                    : 'All 4'}
                </span>
                {hierarchyExpanded ? (
                  <ChevronDown className="h-3 w-3 shrink-0 text-[#F3DC9F]" />
                ) : (
                  <ChevronUp className="h-3 w-3 shrink-0 text-slate-400" />
                )}
              </button>

              <button
                id="astrolabe-optics-dropdown-btn"
                type="button"
                onClick={() => {
                  setOpticsMenuOpen((open) => {
                    const next = !open;
                    if (next) {
                      setHierarchyExpanded(false);
                      setTemporalExpanded(false);
                      setScrubberOpen(false);
                      setPlayMenuOpen(false);
                    }
                    return next;
                  });
                }}
                aria-expanded={opticsMenuOpen}
                aria-label={`View, HUD & 3D Astrolabe Optics (${viewMode === 'GEOCENTRIC' ? 'Geocentric' : 'Heliocentric'})`}
                title={`View, HUD & 3D Astrolabe Optics (${viewMode === 'GEOCENTRIC' ? 'Geocentric' : 'Heliocentric'})`}
                className={`relative flex h-7 w-7 shrink-0 items-center justify-center rounded-md border transition cursor-pointer ${
                  opticsMenuOpen
                    ? 'border-[#F3DC9F]/80 bg-[#131B2C] text-[#F3DC9F] shadow-[0_0_12px_rgba(227,197,130,0.18)]'
                    : 'border-slate-800 bg-[#0D1320] text-slate-300 hover:border-[#C8A45D]/60 hover:text-[#F3DC9F]'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-[#C8A45D]" />
                {hasCustomOptics && (
                  <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-sky-400 ring-2 ring-[#07090E]" />
                )}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Zero-Portal Floating 3D HUD Badges Stratified by Timeframe Scale */}
      {labelDensity !== 'OFF' && (
        <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
          {layout.visibleBodies.map((body) => {
            const isSelected = selectedBody === body.id;
            if (!isSelected && !activeScaleBodyIds.has(body.id)) {
              return null;
            }
            const isConnected =
              selectedBody === null ||
              selectedBody === body.id ||
              layout.visibleAspects.some(
                (a) =>
                  (a.bodyA === selectedBody && a.bodyB === body.id) ||
                  (a.bodyB === selectedBody && a.bodyA === body.id),
              );
            if (!isConnected) return null;

            const scale = body.influenceScale;
            const isVocMoon =
              body.id === 'Moon' &&
              snapshot.lunar.isVoidOfCourse &&
              !snapshot.lunar.eclipse;

            // Stratified badge styling: GRAND & CYCLICAL command clear visual authority over DAILY/VOC
            const tierFrameClass = isSelected
              ? 'border-[#F3DC9F] bg-[#131A29]/96 px-2.5 py-1 shadow-[0_0_18px_rgba(227,197,130,0.5)]'
              : body.stationState !== 'NONE'
                ? 'border-rose-500/85 bg-[#160D16]/94 px-2 py-0.5 shadow-[0_0_12px_rgba(244,63,94,0.4)]'
                : scale === 'GRAND'
                  ? 'border-cyan-400/65 bg-[#0A1422]/94 px-2.5 py-1 shadow-[0_0_14px_rgba(34,211,238,0.2)] hover:border-cyan-300'
                  : scale === 'CYCLICAL'
                    ? body.isNode
                      ? 'border-rose-400/65 bg-[#150F1A]/94 px-2.5 py-1 shadow-[0_0_14px_rgba(251,113,133,0.22)] hover:border-rose-300'
                      : 'border-[#E3C582]/65 bg-[#111520]/94 px-2.5 py-1 shadow-[0_0_12px_rgba(227,197,130,0.18)] hover:border-[#F3DC9F]'
                    : scale === 'SWING'
                      ? body.isRetrograde
                        ? 'border-red-500/55 bg-[#0E121C]/90 px-2 py-0.5 hover:border-red-400'
                        : 'border-slate-600/65 bg-[#0A0E17]/88 px-2 py-0.5 hover:border-[#C8A45D]/70'
                      : isVocMoon
                        ? 'border-slate-800/80 bg-[#080B11]/65 px-1.5 py-[1px] opacity-60 hover:opacity-95'
                        : 'border-slate-700/60 bg-[#080C14]/75 px-1.5 py-[1px] opacity-75 hover:opacity-100';

            return (
              <div
                key={`hud-${body.id}`}
                ref={(el) => {
                  hudDomRefs.current[`body-${body.id}`] = el;
                }}
                style={{ left: 0, top: 0, opacity: 0 }}
                className="absolute will-change-transform"
              >
                <button
                  type="button"
                  onClick={() => onSelectBody(isSelected ? null : body.id)}
                  onMouseEnter={() => handleHoverBodyStart(body.id)}
                  onMouseLeave={() => handleHoverBodyEnd(body.id)}
                  className={`flex items-center gap-1.5 whitespace-nowrap rounded border text-left transition-all cursor-pointer ${tierFrameClass}`}
                >
                  <span
                    className={
                      scale === 'GRAND' || scale === 'CYCLICAL'
                        ? 'text-sm leading-none'
                        : 'text-xs leading-none'
                    }
                    style={{ color: isVocMoon ? '#94A3B8' : body.color }}
                  >
                    {body.glyph}
                  </span>

                  {labelDensity === 'FULL' && scale !== 'DAILY' && (
                    <span
                      className={`font-semibold tracking-tight ${
                        scale === 'GRAND' || scale === 'CYCLICAL'
                          ? 'text-[11.5px] text-[#F8FAFC]'
                          : 'text-[10.5px] text-slate-200'
                      }`}
                    >
                      {body.name}
                    </span>
                  )}

                  <span
                    className={`font-mono-tabular ${
                      scale === 'GRAND' || scale === 'CYCLICAL'
                        ? 'text-[10.5px] font-semibold text-[#F3DC9F]'
                        : scale === 'SWING'
                          ? 'text-[10px] text-[#C8A45D]'
                          : 'text-[9.5px] text-slate-400'
                    }`}
                  >
                    {labelDensity === 'FULL' && scale !== 'DAILY'
                      ? `${String(body.deg).padStart(2, '0')}°${String(body.min).padStart(2, '0')}' ${body.signGlyph}${body.signShort}`
                      : `${String(body.deg).padStart(2, '0')}°${body.signGlyph}`}
                  </span>

                  {/* Explicit Horizon Scale Badge on GRAND & CYCLICAL bodies */}
                  {labelDensity === 'FULL' && (scale === 'GRAND' || scale === 'CYCLICAL') && (
                    <span
                      className={`rounded px-1 py-[0.5px] font-mono-tabular text-[8.5px] font-bold uppercase ${
                        scale === 'GRAND'
                          ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/40'
                          : body.isNode
                            ? 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                            : 'bg-[#C8A45D]/20 text-[#F3DC9F] border border-[#C8A45D]/40'
                      }`}
                    >
                      {body.horizonShort}
                    </span>
                  )}

                  {/* Muted VOC Tag on Intraday Moon */}
                  {isVocMoon && (
                    <span className="rounded bg-slate-800/90 px-1 py-[0.5px] font-mono-tabular text-[8px] font-medium text-slate-400">
                      VOC
                    </span>
                  )}

                  {body.stationState !== 'NONE' ? (
                    <span className="animate-station-pulse rounded bg-rose-500/25 px-1 py-[1px] font-mono-tabular text-[9px] font-bold text-rose-300 border border-rose-500/50">
                      {body.stationState}
                    </span>
                  ) : body.isRetrograde ? (
                    <span className="rounded bg-red-500/20 px-1 py-[1px] font-mono-tabular text-[9px] font-bold text-red-300 border border-red-500/40">
                      Rx
                    </span>
                  ) : null}

                  {body.isAnaretic && (
                    <span className="rounded bg-amber-500/25 px-1 py-[1px] font-mono-tabular text-[9px] font-bold text-amber-300 border border-amber-400/50">
                      29°
                    </span>
                  )}
                </button>
              </div>
            );
          })}

          {/* Floating 3–6M Solar/Lunar Eclipse Catalyst Banner in 3D Space */}
          {viewMode === 'GEOCENTRIC' && snapshot.lunar.eclipse && activeScales.CYCLICAL && (
            <div
              ref={(el) => {
                hudDomRefs.current['eclipse-callout'] = el;
              }}
              style={{ left: 0, top: 0, opacity: 0 }}
              className="pointer-events-auto absolute will-change-transform"
            >
              <button
                type="button"
                onClick={() => onSelectBody(snapshot.lunar.eclipse!.nearestNode)}
                onMouseEnter={() =>
                  handleHoverBodyStart(snapshot.lunar.eclipse!.nearestNode)
                }
                onMouseLeave={() =>
                  handleHoverBodyEnd(snapshot.lunar.eclipse!.nearestNode)
                }
                className="flex items-center gap-1.5 whitespace-nowrap rounded-md border-2 border-rose-400/90 bg-[#1B0B14]/95 px-2.5 py-1 font-mono-tabular text-[10.5px] font-bold text-rose-100 shadow-[0_0_22px_rgba(244,63,94,0.55)] cursor-pointer"
              >
                <span className="text-amber-300">⚡</span>
                <span>
                  {snapshot.lunar.eclipse.type === 'SOLAR_ECLIPSE'
                    ? 'SOLAR ECLIPSE'
                    : 'LUNAR ECLIPSE'}{' '}
                  · {snapshot.bodies.Sun.signShort}
                </span>
                <span className="rounded bg-rose-500/30 px-1.5 py-[1px] text-[9px] text-rose-200 border border-rose-400/50">
                  3–6M IMPACT
                </span>
              </button>
            </div>
          )}

          {viewMode === 'HELIOCENTRIC' && (
            <>
              <div
                ref={(el) => {
                  hudDomRefs.current['helio-earth'] = el;
                }}
                style={{ left: 0, top: 0, opacity: 0 }}
                className="pointer-events-none absolute will-change-transform"
              >
                <div className="rounded border border-sky-400/60 bg-[#08111D]/92 px-1.5 py-0.5 font-mono-tabular text-[10px] font-semibold text-sky-200 whitespace-nowrap">
                  ⊕ EARTH (Observer)
                </div>
              </div>
              {layout.helioSightlines.map((sl) => (
                <div
                  key={`sight-hud-${sl.id}`}
                  ref={(el) => {
                    hudDomRefs.current[`sight-${sl.id}`] = el;
                  }}
                  style={{ left: 0, top: 0, opacity: 0 }}
                  className="pointer-events-none absolute will-change-transform"
                >
                  <div className="rounded border border-[#E3C582]/60 bg-[#0B0F17]/92 px-1.5 py-0.5 font-mono-tabular text-[9.5px] text-[#F3DC9F] whitespace-nowrap">
                    Apparent {sl.glyph} {sl.dms} {sl.isRx ? '(Rx Loop)' : ''}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {/* Floating 3D Hover Intelligence Tooltip (Aspect Chords & Celestial Bodies) */}
      {activeTooltipData && (
        <div
          ref={tooltipRef}
          id="astrolabe-hover-tooltip"
          role="tooltip"
          style={{ left: 0, top: 0 }}
          className="pointer-events-none absolute z-40 w-[348px] sm:w-[384px] will-change-transform rounded-md border border-[#C8A45D]/55 bg-[#080C15]/96 backdrop-blur-md shadow-[0_18px_48px_rgba(0,0,0,0.82)] overflow-hidden"
        >
          {activeTooltipData.kind === 'ASPECT' ? (
            (() => {
              const { aspect, bodyA, bodyB, intel } = activeTooltipData;
              const toneStyle = getDirectionToneStyle(intel.directionTone);
              const isNodalAxis = aspect.id === NODAL_AXIS_ASPECT_ID;
              const scaleBadgeClass =
                aspect.influenceScale === 'GRAND'
                  ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                  : aspect.influenceScale === 'CYCLICAL'
                    ? 'border-[#E3C582]/60 bg-[#C8A45D]/20 text-[#F3DC9F]'
                    : aspect.influenceScale === 'SWING'
                      ? 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                      : 'border-slate-600 bg-slate-800/80 text-slate-300';

              return (
                <div>
                  <div
                    className="h-1 w-full"
                    style={{ backgroundColor: aspect.color }}
                  />
                  <div className="p-3 space-y-2.5">
                    {/* Pair Header & Horizon Tier */}
                    <div className="flex items-start justify-between gap-2 border-b border-slate-800/90 pb-2">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className="text-base leading-none"
                            style={{ color: bodyA.color }}
                          >
                            {bodyA.glyph}
                          </span>
                          <span className="text-xs font-bold text-[#F8FAFC]">
                            {bodyA.name}
                          </span>
                          <span
                            className="px-1 font-mono-tabular text-sm font-bold"
                            style={{ color: aspect.color }}
                          >
                            {aspect.symbol}
                          </span>
                          <span
                            className="text-base leading-none"
                            style={{ color: bodyB.color }}
                          >
                            {bodyB.glyph}
                          </span>
                          <span className="text-xs font-bold text-[#F8FAFC]">
                            {bodyB.name}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-[10px] text-slate-400">
                          {bodyA.formattedCompact} · {aspect.label.toUpperCase()} (
                          {aspect.targetAngle}°) · {bodyB.formattedCompact}
                        </div>
                      </div>

                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 font-mono-tabular text-[9px] font-bold uppercase ${scaleBadgeClass}`}
                      >
                        {aspect.impactDurationLabel}
                      </span>
                    </div>

                    {/* Exact Orb, Applying/Separating Motion & Alignment Strength */}
                    <div className="flex items-center justify-between gap-2 rounded border border-slate-800/90 bg-[#0D1320]/90 px-2.5 py-1.5 font-mono-tabular text-[10px]">
                      <div className="flex items-center gap-2">
                        <span className="text-slate-400">
                          {isNodalAxis ? 'Separation:' : 'Orb:'}{' '}
                          <strong className="text-[#F3DC9F]">
                            {isNodalAxis ? '180.00°' : `${aspect.orb.toFixed(2)}°`}
                          </strong>
                        </span>
                        {!isNodalAxis && (
                          <span
                            className={`rounded px-1.5 py-[1px] text-[9px] font-semibold ${
                              aspect.state === 'APPLYING'
                                ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
                                : 'bg-slate-800 text-slate-300 border border-slate-700'
                            }`}
                          >
                            {aspect.state}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[9px] text-slate-500">Force</span>
                        <div className="h-1.5 w-14 rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${Math.max(12, Math.round(aspect.intensity * 100))}%`,
                              backgroundColor: aspect.color,
                            }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Directional Bias & Rationale */}
                    <div className="space-y-1">
                      <div
                        className={`inline-flex items-center rounded border px-2 py-0.5 font-mono-tabular text-[9.5px] font-bold tracking-tight ${toneStyle.badge}`}
                      >
                        {intel.directionBadge}
                      </div>
                      <p className="text-[11px] leading-snug text-slate-200">
                        {intel.directionRationale}
                      </p>
                      <p className="text-[10.5px] leading-snug text-slate-400">
                        {intel.geometryMechanism}
                      </p>
                    </div>

                    {/* Impacted Market Sectors */}
                    <div>
                      <div className="font-mono-tabular text-[9px] font-semibold uppercase tracking-wider text-[#C8A45D]">
                        Impacted Sectors & Assets
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {intel.sectors.map((sec) => (
                          <span
                            key={sec}
                            className="rounded border border-slate-700/90 bg-[#101726] px-1.5 py-0.5 text-[10px] font-medium text-slate-200"
                          >
                            {sec}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Key Institutional Market Actors */}
                    <div>
                      <div className="font-mono-tabular text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                        Key Market Actors
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {intel.actors.map((actor) => (
                          <span
                            key={actor}
                            className="rounded border border-[#C8A45D]/30 bg-[#141824] px-1.5 py-0.5 font-mono-tabular text-[9.5px] text-[#F3DC9F]"
                          >
                            {actor}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Desk Synthesis */}
                    <div className="border-t border-slate-800/90 pt-1.5 flex items-center justify-between gap-2 text-[9.5px] text-slate-500 font-mono-tabular">
                      <span className="truncate">{intel.implication}</span>
                    </div>
                  </div>
                </div>
              );
            })()
          ) : (
            (() => {
              const { body, intel } = activeTooltipData;
              const toneStyle = getDirectionToneStyle(intel.directionTone);
              const isVocMoon =
                body.id === 'Moon' &&
                snapshot.lunar.isVoidOfCourse &&
                !snapshot.lunar.eclipse;
              const scaleBadgeClass =
                body.influenceScale === 'GRAND'
                  ? 'border-cyan-400/50 bg-cyan-500/15 text-cyan-200'
                  : body.influenceScale === 'CYCLICAL'
                    ? body.isNode
                      ? 'border-rose-400/50 bg-rose-500/15 text-rose-200'
                      : 'border-[#E3C582]/60 bg-[#C8A45D]/20 text-[#F3DC9F]'
                    : body.influenceScale === 'SWING'
                      ? 'border-amber-400/45 bg-amber-500/15 text-amber-200'
                      : 'border-slate-600 bg-slate-800/80 text-slate-300';

              return (
                <div>
                  <div
                    className="h-1 w-full"
                    style={{ backgroundColor: body.color }}
                  />
                  <div className="p-3 space-y-2.5">
                    {/* Body Header & Status Badges */}
                    <div className="flex items-start justify-between gap-2 border-b border-slate-800/90 pb-2">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className="text-lg leading-none"
                            style={{ color: body.color }}
                          >
                            {body.glyph}
                          </span>
                          <span className="text-xs font-bold tracking-wide text-[#F8FAFC]">
                            {body.name.toUpperCase()}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-[1px] font-mono-tabular text-[9px] font-bold uppercase ${scaleBadgeClass}`}
                          >
                            {body.influenceScale} · {body.horizonShort}
                          </span>
                          {body.stationState !== 'NONE' && (
                            <span className="rounded border border-rose-400/60 bg-rose-500/25 px-1.5 py-[1px] font-mono-tabular text-[9px] font-bold text-rose-200">
                              {body.stationState}
                            </span>
                          )}
                          {body.isRetrograde && (
                            <span className="rounded border border-red-500/45 bg-red-500/20 px-1.5 py-[1px] font-mono-tabular text-[9px] font-bold text-red-300">
                              Rx
                            </span>
                          )}
                          {body.isAnaretic && (
                            <span className="rounded border border-amber-400/50 bg-amber-500/20 px-1.5 py-[1px] font-mono-tabular text-[9px] font-bold text-amber-200">
                              29° ANARETIC
                            </span>
                          )}
                          {isVocMoon && (
                            <span className="rounded border border-slate-600 bg-slate-800 px-1.5 py-[1px] font-mono-tabular text-[9px] text-slate-300">
                              VOC
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-slate-400">
                          {intel.archetypeRole}
                        </div>
                      </div>
                    </div>

                    {/* 3-Cell Precision Telemetry Grid */}
                    <div className="grid grid-cols-3 gap-1.5 font-mono-tabular text-[10px]">
                      <div className="rounded border border-slate-800/90 bg-[#0D1320]/90 px-2 py-1.5">
                        <div className="text-[8.5px] uppercase text-slate-500">
                          Ecliptic
                        </div>
                        <div className="mt-0.5 font-semibold text-[#F3DC9F]">
                          {body.formattedCompact}
                        </div>
                        <div className="text-[9px] text-slate-400">
                          {body.signName} · {body.signElement}
                        </div>
                      </div>
                      <div className="rounded border border-slate-800/90 bg-[#0D1320]/90 px-2 py-1.5">
                        <div className="text-[8.5px] uppercase text-slate-500">
                          Velocity
                        </div>
                        <div
                          className={`mt-0.5 font-semibold ${
                            body.isRetrograde ? 'text-red-400' : 'text-emerald-400'
                          }`}
                        >
                          {body.degPerDay >= 0 ? '+' : ''}
                          {body.degPerDay.toFixed(3)}°/d
                        </div>
                        <div className="truncate text-[9px] text-slate-400">
                          {body.isNode ? 'Mean Node' : `${body.distanceAu.toFixed(2)} AU`}
                        </div>
                      </div>
                      <div className="rounded border border-slate-800/90 bg-[#0D1320]/90 px-2 py-1.5">
                        <div className="text-[8.5px] uppercase text-slate-500">
                          Cycle / State
                        </div>
                        <div className="mt-0.5 truncate font-semibold text-slate-200">
                          {body.shadowZone
                            ? body.shadowZone.phase.replace('_', '-')
                            : body.id === 'Moon'
                              ? snapshot.lunar.phaseName.split(' ')[0]
                              : body.isRetrograde
                                ? 'Retrograde'
                                : 'Direct'}
                        </div>
                        <div className="truncate text-[9px] text-slate-400">
                          {intel.cyclePeriod.split(' ')[0]} Orbit
                        </div>
                      </div>
                    </div>

                    {/* Directional Posture & Sign Regime Read */}
                    <div className="space-y-1">
                      <div
                        className={`inline-flex items-center rounded border px-2 py-0.5 font-mono-tabular text-[9.5px] font-bold tracking-tight ${toneStyle.badge}`}
                      >
                        {intel.directionBadge}
                      </div>
                      <p className="text-[11px] leading-snug text-slate-200">
                        {intel.signRegimeRead}
                      </p>
                    </div>

                    {/* Sectors & Institutional Actors */}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <div className="font-mono-tabular text-[9px] font-semibold uppercase tracking-wider text-[#C8A45D]">
                          Sectors
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {intel.sectors.slice(0, 3).map((sec) => (
                            <span
                              key={sec}
                              className="rounded border border-slate-700/90 bg-[#101726] px-1.5 py-0.5 text-[9.5px] text-slate-200"
                            >
                              {sec}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div className="font-mono-tabular text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                          Market Actors
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {intel.actors.slice(0, 3).map((actor) => (
                            <span
                              key={actor}
                              className="rounded border border-[#C8A45D]/30 bg-[#141824] px-1.5 py-0.5 font-mono-tabular text-[9px] text-[#F3DC9F]"
                            >
                              {actor}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Active Connected Chords Summary */}
                    {intel.topAspects.length > 0 && (
                      <div className="border-t border-slate-800/90 pt-2">
                        <div className="font-mono-tabular text-[9px] font-semibold uppercase tracking-wider text-slate-400">
                          Top Active Connections ({intel.topAspects.length})
                        </div>
                        <div className="mt-1 space-y-1 font-mono-tabular text-[9.5px]">
                          {intel.topAspects.map((asp) => {
                            const partnerId =
                              asp.bodyA === body.id ? asp.bodyB : asp.bodyA;
                            const partner = snapshot.bodies[partnerId];
                            return (
                              <div
                                key={asp.id}
                                className="flex items-center justify-between rounded bg-[#0D1320]/80 px-2 py-0.5"
                              >
                                <span className="text-slate-200">
                                  <span style={{ color: asp.color }}>
                                    {asp.symbol}
                                  </span>{' '}
                                  <span style={{ color: partner.color }}>
                                    {partner.glyph}
                                  </span>{' '}
                                  {partner.name}
                                </span>
                                <span className="text-slate-400">
                                  {asp.orb.toFixed(2)}° · {asp.impactDurationLabel}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="border-t border-slate-800/90 pt-1 text-[9.5px] font-mono-tabular text-slate-500">
                      Click planet to pin inspector & station/ingress dates
                    </div>
                  </div>
                </div>
              );
            })()
          )}
        </div>
      )}

      {/* Three.js WebGL Viewport */}
      <Canvas
        camera={{ position: [0, 31.5, 34.5], fov: 42, near: 0.1, far: 950 }}
        dpr={[1, 2]}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
      >
        <AstrolabeScene
          snapshot={snapshot}
          layout={layout}
          selectedBody={selectedBody}
          onSelectBody={onSelectBody}
          hoveredTarget={hoveredTarget}
          onHoverBodyStart={handleHoverBodyStart}
          onHoverBodyEnd={handleHoverBodyEnd}
          onHoverAspectStart={handleHoverAspectStart}
          onHoverAspectEnd={handleHoverAspectEnd}
          showShadowZones={showShadowZones}
          viewMode={viewMode}
          labelDensity={labelDensity}
          activeScales={activeScales}
          activeScaleBodyIds={activeScaleBodyIds}
          inputMode={inputMode}
          cameraPreset={cameraPreset}
          onDoubleClickFloor={() =>
            setCameraPreset((p) => ({ mode: 'RECENTER', seq: p.seq + 1 }))
          }
          hudDomRefs={hudDomRefs}
          isSidebarCollapsed={isSidebarCollapsed}
        />
      </Canvas>
    </section>
  );
};
