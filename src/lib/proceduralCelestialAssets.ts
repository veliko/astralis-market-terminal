import * as THREE from 'three';

export type TexturedPlanetId =
  | 'Moon'
  | 'Mercury'
  | 'Venus'
  | 'Mars'
  | 'Jupiter'
  | 'Saturn'
  | 'Uranus'
  | 'Neptune'
  | 'Pluto';

export interface ProceduralPlanetAsset {
  colorMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
  ringMap?: THREE.CanvasTexture;
  innerAtmoMat: THREE.ShaderMaterial;
  outerAtmoMat: THREE.ShaderMaterial;
  axialTiltRad: number;
  spinSpeed: number;
  bumpScale: number;
  metalness: number;
  baseRoughness: number;
  dispose: () => void;
}

export interface ProceduralSunAssets {
  photosphereMat: THREE.ShaderMaterial;
  chromosphereMat: THREE.ShaderMaterial;
  coronaMat: THREE.ShaderMaterial;
  axialTiltRad: number;
  spinSpeed: number;
  dispose: () => void;
}

export interface DeepSpaceStarfieldAssets {
  starsGeometry: THREE.BufferGeometry;
  starsMaterial: THREE.ShaderMaterial;
  nebulaGeometry: THREE.BufferGeometry;
  nebulaMaterial: THREE.ShaderMaterial;
  dispose: () => void;
}

export interface ProceduralSolarSystemSuite {
  planets: Record<TexturedPlanetId, ProceduralPlanetAsset>;
  sun: ProceduralSunAssets;
  dispose: () => void;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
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

function fbm3D(x: number, y: number, z: number, baseFreq: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.52;
  let freq = baseFreq;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise3D(x * freq, y * freq, z * freq);
    norm += amp;
    freq *= 2.07;
    amp *= 0.5;
  }
  return sum / norm;
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ATMO_VERTEX_GLSL = `
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

function createFresnelAtmospherePair(
  innerColorA: [number, number, number],
  innerColorB: [number, number, number],
  outerColorA: [number, number, number],
  outerColorB: [number, number, number],
  innerOpacity = 0.65,
  outerOpacity = 0.55,
): { innerAtmoMat: THREE.ShaderMaterial; outerAtmoMat: THREE.ShaderMaterial } {
  const f3 = (c: [number, number, number]) =>
    `vec3(${c[0].toFixed(3)}, ${c[1].toFixed(3)}, ${c[2].toFixed(3)})`;

  const innerAtmoMat = new THREE.ShaderMaterial({
    vertexShader: ATMO_VERTEX_GLSL,
    fragmentShader: `
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        float ndv = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
        float rim = pow(1.0 - ndv, 2.55);
        vec3 col = mix(${f3(innerColorA)}, ${f3(innerColorB)}, rim);
        gl_FragColor = vec4(col * 1.22, rim * ${innerOpacity.toFixed(3)});
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    depthWrite: false,
  });

  const outerAtmoMat = new THREE.ShaderMaterial({
    vertexShader: ATMO_VERTEX_GLSL,
    fragmentShader: `
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        float ndv = clamp(dot(-normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
        float halo = pow(ndv, 2.2) * smoothstep(0.0, 0.45, ndv);
        vec3 col = mix(${f3(outerColorA)}, ${f3(outerColorB)}, ndv);
        gl_FragColor = vec4(col * 1.32, halo * ${outerOpacity.toFixed(3)});
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    depthWrite: false,
  });

  return { innerAtmoMat, outerAtmoMat };
}

interface SphericalGrid {
  W: number;
  H: number;
  lonDeg: Float32Array;
  cosLon: Float32Array;
  sinLon: Float32Array;
  latDeg: Float32Array;
  cosLat: Float32Array;
  sinLat: Float32Array;
}

function buildSphericalGrid(W: number, H: number): SphericalGrid {
  const lonDeg = new Float32Array(W);
  const cosLon = new Float32Array(W);
  const sinLon = new Float32Array(W);
  for (let px = 0; px < W; px++) {
    const deg = ((px + 0.5) / W) * 360 - 180;
    const rad = (deg * Math.PI) / 180;
    lonDeg[px] = deg;
    cosLon[px] = Math.cos(rad);
    sinLon[px] = Math.sin(rad);
  }

  const latDeg = new Float32Array(H);
  const cosLat = new Float32Array(H);
  const sinLat = new Float32Array(H);
  for (let py = 0; py < H; py++) {
    const deg = 90 - ((py + 0.5) / H) * 180;
    const rad = (deg * Math.PI) / 180;
    latDeg[py] = deg;
    cosLat[py] = Math.cos(rad);
    sinLat[py] = Math.sin(rad);
  }

  return { W, H, lonDeg, cosLon, sinLon, latDeg, cosLat, sinLat };
}

function wrapPlanetCanvasTexture(
  canvas: HTMLCanvasElement,
  isSrgb: boolean,
): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  if (isSrgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

interface CraterSeed {
  nx: number;
  ny: number;
  nz: number;
  radiusChord: number;
  depth: number;
  hasRays: boolean;
}

function buildCraterSeeds(seed: number, count: number): CraterSeed[] {
  const rand = createMulberry32(seed);
  const list: CraterSeed[] = [];
  for (let i = 0; i < count; i++) {
    const u = rand() * 2 - 1;
    const theta = rand() * Math.PI * 2;
    const rXY = Math.sqrt(Math.max(0, 1 - u * u));
    list.push({
      nx: rXY * Math.cos(theta),
      ny: u,
      nz: rXY * Math.sin(theta),
      radiusChord: 0.08 + Math.pow(rand(), 1.8) * 0.24,
      depth: 0.45 + rand() * 0.55,
      hasRays: i < 3,
    });
  }
  return list;
}

/**
 * Procedural 512x512 planar ring texture for Saturn's Cassini Ring System.
 * Matches Three.js RingGeometry default planar UVs (centered at 0.5, 0.5, outerR -> 1.0).
 */
function createSaturnCassiniRingTexture(innerRatio: number): THREE.CanvasTexture {
  const S = 512;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const d = img.data;
  const half = S * 0.5;

  for (let py = 0; py < S; py++) {
    const dy = (py + 0.5 - half) / half;
    for (let px = 0; px < S; px++) {
      const dx = (px + 0.5 - half) / half;
      const r = Math.hypot(dx, dy);
      const idx = (py * S + px) * 4;

      if (r < innerRatio || r > 1.0) {
        d[idx] = 0;
        d[idx + 1] = 0;
        d[idx + 2] = 0;
        d[idx + 3] = 0;
        continue;
      }

      // Normalized radial coordinate across the ring width [0..1]
      const u = (r - innerRatio) / (1.0 - innerRatio);

      // Fine high-frequency concentric ringlets
      const fine1 = Math.sin(u * 145.0) * 0.5 + 0.5;
      const fine2 = Math.sin(u * 340.0 + 1.3) * 0.5 + 0.5;
      const ringlet = 0.72 + 0.18 * fine1 + 0.1 * fine2;

      let rr = 228;
      let gg = 198;
      let bb = 142;
      let alpha = 0.0;

      if (u < 0.17) {
        // Inner C Crepe Ring (translucent dusky bronze-taupe)
        const t = smoothstep(0.0, 0.17, u);
        rr = lerp(138, 178, t);
        gg = lerp(116, 148, t);
        bb = lerp(88, 108, t);
        alpha = lerp(0.05, 0.34, t) * ringlet;
      } else if (u < 0.54) {
        // Main Brilliant B-Ring (ivory champagne & warm gold ringlets)
        const t = (u - 0.17) / 0.37;
        const band = 0.85 + 0.15 * Math.sin(t * Math.PI * 5.0);
        rr = lerp(232, 252, band * fine1);
        gg = lerp(198, 232, band * fine1);
        bb = lerp(138, 184, band * fine1);
        alpha = (0.78 + 0.18 * band) * ringlet * smoothstep(0.545, 0.51, u);
      } else if (u < 0.615) {
        // Cassini Division (distinct dark gap!)
        const edge =
          smoothstep(0.54, 0.558, u) * (1.0 - smoothstep(0.598, 0.615, u));
        rr = 96;
        gg = 82;
        bb = 62;
        alpha = lerp(0.24, 0.035, edge);
      } else if (u < 0.91) {
        // Outer A-Ring with Encke Gap around u = 0.835
        const t = (u - 0.615) / 0.295;
        const enckeDip = 1.0 - 0.76 * Math.exp(-Math.pow((u - 0.835) / 0.011, 2));
        rr = lerp(224, 204, t);
        gg = lerp(196, 176, t);
        bb = lerp(148, 136, t);
        alpha = 0.66 * ringlet * enckeDip * (1.0 - 0.22 * t);
      } else {
        // Narrow outer F-Ring shepherd thread
        const fPeak = Math.exp(-Math.pow((u - 0.962) / 0.014, 2));
        rr = 248;
        gg = 224;
        bb = 172;
        alpha = 0.58 * fPeak;
      }

      // Subtle azimuthal optical sheen
      const azim = 0.93 + 0.07 * ((dx * 0.7 + dy * 0.7) * 0.5 + 0.5);

      d[idx] = clampByte(rr * azim);
      d[idx + 1] = clampByte(gg * azim);
      d[idx + 2] = clampByte(bb * azim);
      d[idx + 3] = clampByte(clamp01(alpha) * 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Delicate translucent cyan-ice Epsilon Ring disc texture for Uranus.
 */
function createUranusEpsilonRingTexture(innerRatio: number): THREE.CanvasTexture {
  const S = 256;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const d = img.data;
  const half = S * 0.5;

  for (let py = 0; py < S; py++) {
    const dy = (py + 0.5 - half) / half;
    for (let px = 0; px < S; px++) {
      const dx = (px + 0.5 - half) / half;
      const r = Math.hypot(dx, dy);
      const idx = (py * S + px) * 4;
      if (r < innerRatio || r > 1.0) {
        d[idx + 3] = 0;
        continue;
      }
      const u = (r - innerRatio) / (1.0 - innerRatio);
      const r1 = Math.exp(-Math.pow((u - 0.25) / 0.055, 2)) * 0.32;
      const r2 = Math.exp(-Math.pow((u - 0.58) / 0.045, 2)) * 0.42;
      const eps = Math.exp(-Math.pow((u - 0.88) / 0.038, 2)) * 0.72;
      const alpha = clamp01(r1 + r2 + eps);

      d[idx] = 165;
      d[idx + 1] = 243;
      d[idx + 2] = 252;
      d[idx + 3] = clampByte(alpha * 255);
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function buildPlanetMapsOnGrid(
  id: TexturedPlanetId,
  grid: SphericalGrid,
): ProceduralPlanetAsset {
  const { W, H, lonDeg, cosLon, sinLon, latDeg, cosLat, sinLat } = grid;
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

  const colorCtx = colorCanvas.getContext('2d')!;
  const bumpCtx = bumpCanvas.getContext('2d')!;
  const roughCtx = roughCanvas.getContext('2d')!;
  const emissiveCtx = emissiveCanvas.getContext('2d')!;

  const cImg = colorCtx.createImageData(W, H);
  const bImg = bumpCtx.createImageData(W, H);
  const rImg = roughCtx.createImageData(W, H);
  const eImg = emissiveCtx.createImageData(W, H);

  const cData = cImg.data;
  const bData = bImg.data;
  const rData = rImg.data;
  const eData = eImg.data;

  const moonCraters = id === 'Moon' ? buildCraterSeeds(0x9001cafe, 20) : null;
  const mercuryCraters = id === 'Mercury' ? buildCraterSeeds(0x44e2c117, 22) : null;

  for (let py = 0; py < H; py++) {
    const lat = latDeg[py];
    const absLat = Math.abs(lat);
    const cLat = cosLat[py];
    const sLat = sinLat[py];
    const latRad = (lat * Math.PI) / 180;

    for (let px = 0; px < W; px++) {
      const lon = lonDeg[px];
      const sx = cLat * cosLon[px];
      const sy = sLat;
      const sz = cLat * sinLon[px];
      const idx = (py * W + px) * 4;

      let cr = 180;
      let cg = 180;
      let cb = 180;
      let bumpVal = 0.5;
      let roughVal = 0.55;
      let emScale = 0.55;

      if (id === 'Moon') {
        // Pearlescent silver highlands vs dark basaltic lunar maria + rayed craters
        const mareNoise = fbm3D(sx + 4.2, sy - 2.1, sz + 7.4, 2.2, 4);
        const detail = fbm3D(sx - 9.1, sy + 5.5, sz - 3.3, 11.5, 4);
        const mareMask = smoothstep(0.49, 0.64, mareNoise) * (1.0 - smoothstep(55, 82, absLat) * 0.65);

        let craterDelta = 0;
        let rayBright = 0;
        for (let ci = 0; ci < moonCraters!.length; ci++) {
          const c = moonCraters![ci];
          const dx = sx - c.nx;
          const dy = sy - c.ny;
          const dz = sz - c.nz;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist < c.radiusChord * 2.5) {
            const q = dist / c.radiusChord;
            if (q < 0.82) {
              craterDelta -= (1.0 - (q / 0.82) * (q / 0.82)) * 0.34 * c.depth;
            } else if (q < 1.22) {
              const rim = 1.0 - Math.abs(q - 1.0) / 0.22;
              craterDelta += rim * 0.28 * c.depth;
              rayBright += rim * 0.22;
            }
            if (c.hasRays && q >= 0.9 && q < 2.5) {
              const az = Math.atan2(dy + 0.001, dx + dz * 0.7);
              const rays = Math.pow(Math.sin(az * 7.0) * 0.5 + 0.5, 3.0);
              rayBright += rays * (1.0 - (q - 0.9) / 1.6) * 0.35;
            }
          }
        }

        const highlandLum = 0.78 + detail * 0.2;
        const mareLum = 0.31 + detail * 0.14;
        const lum = clamp01(lerp(highlandLum, mareLum, mareMask) + rayBright + craterDelta * 0.25);

        cr = lerp(74, 236, lum);
        cg = lerp(88, 242, lum);
        cb = lerp(112, 252, lum);
        bumpVal = clamp01(0.5 + detail * 0.24 - mareMask * 0.16 + craterDelta);
        roughVal = lerp(0.84, 0.7, mareMask);
        emScale = 0.54;
      } else if (id === 'Mercury') {
        // Sun-scorched quicksilver-cyan & metallic pewter regolith with impact basins & lobate scarps
        const basin = fbm3D(sx - 6.4, sy + 3.8, sz + 2.1, 2.7, 4);
        const scarp = Math.abs(fbm3D(sx + 11.2, sy - 4.7, sz + 8.9, 6.5, 3) - 0.5) * 2.0;
        const fine = fbm3D(sx * 1.4, sy * 1.4, sz * 1.4, 14.0, 3);

        let craterRim = 0;
        let craterBowl = 0;
        for (let ci = 0; ci < mercuryCraters!.length; ci++) {
          const c = mercuryCraters![ci];
          const dx = sx - c.nx;
          const dy = sy - c.ny;
          const dz = sz - c.nz;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (dist < c.radiusChord * 1.4) {
            const q = dist / c.radiusChord;
            if (q < 0.84) {
              craterBowl += (1.0 - q / 0.84) * 0.32 * c.depth;
            } else if (q < 1.25) {
              craterRim += (1.0 - Math.abs(q - 1.02) / 0.23) * 0.34 * c.depth;
            }
          }
        }

        const mineralCyan = smoothstep(0.42, 0.76, basin);
        const brightRay = clamp01(craterRim * 0.9 + (1.0 - scarp) * 0.18);
        cr = lerp(74, 142, mineralCyan) + brightRay * 96 + fine * 24 - craterBowl * 42;
        cg = lerp(102, 206, mineralCyan) + brightRay * 98 + fine * 26 - craterBowl * 45;
        cb = lerp(128, 248, mineralCyan) + brightRay * 88 + fine * 28 - craterBowl * 38;
        bumpVal = clamp01(0.48 + fine * 0.22 + craterRim * 0.5 - craterBowl * 0.45 + (1.0 - scarp) * 0.14);
        roughVal = clamp01(0.52 - mineralCyan * 0.2 - craterRim * 0.12);
        emScale = 0.58;
      } else if (id === 'Venus') {
        // Super-rotating golden sulfuric cloud veil with characteristic equatorial Y-wave chevrons
        const chevronShift = Math.pow(absLat / 90, 1.55) * 2.4;
        const rotLon = ((lon * Math.PI) / 180) + chevronShift;
        const vx = cLat * Math.cos(rotLon);
        const vz = cLat * Math.sin(rotLon);

        const warp = fbm3D(vx + 3.1, sy * 1.6 - 1.8, vz + 5.2, 2.6, 4);
        const cloudStream = fbm3D(
          vx + warp * 0.55,
          sy * 2.4 + warp * 0.28,
          vz - warp * 0.55,
          4.2,
          4,
        );
        const yWave = Math.sin(rotLon * 2.0 + Math.cos(latRad * 2.2) * 1.8) * 0.5 + 0.5;
        const polarCollar = smoothstep(58, 84, absLat);
        const vMix = clamp01(cloudStream * 0.68 + yWave * 0.24 + polarCollar * 0.26);

        // Warm amber troughs -> rich honey gold -> luminous champagne-ivory cloud tops
        if (vMix < 0.48) {
          const t = vMix / 0.48;
          cr = lerp(212, 248, t);
          cg = lerp(124, 198, t);
          cb = lerp(34, 88, t);
        } else {
          const t = (vMix - 0.48) / 0.52;
          cr = lerp(248, 255, t);
          cg = lerp(198, 245, t);
          cb = lerp(88, 204, t);
        }
        bumpVal = clamp01(0.46 + cloudStream * 0.16);
        roughVal = lerp(0.42, 0.24, vMix);
        emScale = 0.64;
      } else if (id === 'Mars') {
        // Rust-oxide terracotta deserts, dark Syrtis Major basalt, Valles Marineris canyon, & polar ice caps
        const continent = fbm3D(sx - 2.7, sy + 6.1, sz - 4.8, 2.3, 4);
        const dust = fbm3D(sx + 8.3, sy - 3.4, sz + 1.9, 6.8, 4);
        const fine = fbm3D(sx - 5.1, sy + 2.2, sz + 9.4, 14.0, 3);

        // Dark basaltic albedo feature (Syrtis Major / Acidalia style)
        const basaltMask = smoothstep(0.56, 0.74, continent) * (1.0 - smoothstep(52, 74, absLat));
        // Equatorial Valles Marineris tectonic scar around lon [-75..-25], lat [-14..-4]
        const canyonLon = Math.exp(-Math.pow((lon + 50) / 22, 2));
        const canyonLat = Math.exp(-Math.pow((lat + 8 + Math.sin(lon * 0.08) * 2.5) / 3.2, 2));
        const canyon = canyonLon * canyonLat;

        // Bright golden-terracotta Tharsis/Arabia dust vs deep rust oxide vs dark basalt
        const ochreMix = smoothstep(0.25, 0.65, dust);
        cr = lerp(208, 248, ochreMix);
        cg = lerp(72, 134, ochreMix);
        cb = lerp(44, 78, ochreMix);

        // Darken basaltic plains & Valles Marineris depth
        const darkFactor = clamp01(basaltMask * 0.58 + canyon * 0.68);
        cr = lerp(cr, 96, darkFactor);
        cg = lerp(cg, 38, darkFactor);
        cb = lerp(cb, 30, darkFactor);

        // North & South polar CO2/H2O ice caps
        const iceEdge = 73.5 + (dust - 0.5) * 9.0;
        const iceCap = smoothstep(iceEdge, iceEdge + 4.2, absLat);
        cr = lerp(cr, 248, iceCap);
        cg = lerp(cg, 246, iceCap);
        cb = lerp(cb, 252, iceCap);

        bumpVal = clamp01(0.5 + dust * 0.25 + fine * 0.14 - canyon * 0.42 - basaltMask * 0.1);
        roughVal = lerp(0.78, 0.28, iceCap);
        emScale = 0.6;
      } else if (id === 'Jupiter') {
        // Majestic turbulent zonal belts & zones + swirling Great Red Spot anticyclone
        const jetTurb = fbm3D(sx * 1.4 + 5.2, sy * 3.2 - 2.4, sz * 1.4 + 3.7, 3.6, 4);
        const festoon = fbm3D(sx * 2.2 - 3.9, sy * 5.5 + 1.1, sz * 2.2 + 6.4, 7.2, 4);
        const warpedLat = lat + (jetTurb - 0.5) * 11.5 + (festoon - 0.5) * 4.5;

        // Multi-harmonic alternating belts & zones
        const zoneWave =
          Math.cos((warpedLat * Math.PI) / 14.5) * 0.55 +
          Math.sin((warpedLat * Math.PI) / 7.8 + 0.6) * 0.3 +
          (festoon - 0.5) * 0.32;
        const bandT = clamp01(zoneWave * 0.5 + 0.52);

        if (bandT < 0.34) {
          // Deep mahogany / burnt sienna equatorial belts
          const t = bandT / 0.34;
          cr = lerp(124, 192, t);
          cg = lerp(62, 112, t);
          cb = lerp(38, 62, t);
        } else if (bandT < 0.68) {
          // Warm brass-ochre & golden-tan transition zones
          const t = (bandT - 0.34) / 0.34;
          cr = lerp(192, 236, t);
          cg = lerp(112, 198, t);
          cb = lerp(62, 132, t);
        } else {
          // Creamy ammonia-ice high zones
          const t = (bandT - 0.68) / 0.32;
          cr = lerp(236, 253, t);
          cg = lerp(198, 244, t);
          cb = lerp(132, 218, t);
        }

        // Polar vortex shading
        const polarShade = smoothstep(60, 88, absLat);
        cr = lerp(cr, 136, polarShade * 0.55);
        cg = lerp(cg, 118, polarShade * 0.5);
        cb = lerp(cb, 108, polarShade * 0.35);

        // Great Red Spot at lon = 24°, lat = -21°
        let dLon = lon - 24;
        if (dLon > 180) dLon -= 360;
        if (dLon < -180) dLon += 360;
        const dLat = lat + 21;
        const grsR = Math.hypot(dLon / 16.5, dLat / 9.2);
        if (grsR < 1.45) {
          const angle = Math.atan2(dLat / 9.2, dLon / 16.5);
          const swirl = Math.sin(angle * 3.0 + grsR * 7.5 + festoon * 3.0) * 0.5 + 0.5;
          if (grsR < 1.0) {
            const core = 1.0 - grsR;
            const grsMix = smoothstep(1.0, 0.55, grsR);
            const spotR = lerp(218, 244, swirl * 0.6 + core * 0.4);
            const spotG = lerp(62, 104, swirl * 0.7);
            const spotB = lerp(42, 64, swirl * 0.5);
            cr = lerp(cr, spotR, grsMix);
            cg = lerp(cg, spotG, grsMix);
            cb = lerp(cb, spotB, grsMix);
          } else {
            // Pale ivory turbulent collar around the Great Red Spot
            const collar = Math.sin(((grsR - 1.0) / 0.45) * Math.PI) * 0.55;
            cr = lerp(cr, 252, collar);
            cg = lerp(cg, 242, collar);
            cb = lerp(cb, 216, collar);
          }
        }

        bumpVal = clamp01(0.48 + bandT * 0.14 + festoon * 0.1);
        roughVal = 0.36;
        emScale = 0.62;
      } else if (id === 'Saturn') {
        // Silky pale champagne-gold, butterscotch, and caramel zonal bands + north-polar hexagon tint
        const shear = fbm3D(sx * 1.1 - 4.4, sy * 3.5 + 2.2, sz * 1.1 - 1.7, 3.2, 4);
        const fineWave = fbm3D(sx * 1.8 + 2.1, sy * 6.0 - 3.1, sz * 1.8 + 4.5, 6.0, 3);
        const wLat = lat + (shear - 0.5) * 6.2;

        const wave =
          Math.cos((wLat * Math.PI) / 17.0) * 0.52 +
          Math.cos((wLat * Math.PI) / 8.5 + 1.1) * 0.3 +
          (fineWave - 0.5) * 0.18;
        const bandT = clamp01(wave * 0.5 + 0.54);

        cr = lerp(168, 250, bandT);
        cg = lerp(134, 232, bandT);
        cb = lerp(92, 186, bandT);

        // Subtle smoky gold-teal polar vortex above 72°
        const polarHex = smoothstep(70, 88, absLat);
        cr = lerp(cr, 146, polarHex * 0.52);
        cg = lerp(cg, 144, polarHex * 0.42);
        cb = lerp(cb, 132, polarHex * 0.32);

        bumpVal = clamp01(0.5 + bandT * 0.09);
        roughVal = 0.34;
        emScale = 0.62;
      } else if (id === 'Uranus') {
        // Luminous Tiffany-cyan & electric aquamarine methane ice giant with bright polar hood
        const drift = fbm3D(sx + 7.2, sy * 2.5 - 3.6, sz - 5.1, 2.8, 3);
        const wLat = lat + (drift - 0.5) * 5.0;
        const band = Math.cos((wLat * Math.PI) / 26.0) * 0.5 + 0.5;
        const polarHood = smoothstep(42, 82, lat); // Bright northern/sideways methane hood
        const uMix = clamp01(band * 0.48 + drift * 0.22 + polarHood * 0.42);

        cr = lerp(22, 198, uMix);
        cg = lerp(168, 248, uMix);
        cb = lerp(198, 255, uMix);
        bumpVal = 0.5 + band * 0.05;
        roughVal = 0.26;
        emScale = 0.66;
      } else if (id === 'Neptune') {
        // Electric cobalt-sapphire bands, high-altitude white-cyan methane cirrus streaks, & Great Dark Spot
        const jet = fbm3D(sx * 1.3 - 8.1, sy * 3.4 + 4.2, sz * 1.3 + 2.9, 3.5, 4);
        const streakNoise = fbm3D(sx * 0.9 + 3.3, sy * 8.5 - 1.4, sz * 0.9 - 6.2, 7.5, 4);
        const wLat = lat + (jet - 0.5) * 8.5;
        const band = Math.cos((wLat * Math.PI) / 19.0) * 0.5 + 0.5;

        // Deep royal cobalt -> vibrant electric azure
        cr = lerp(22, 76, band);
        cg = lerp(56, 152, band);
        cb = lerp(168, 252, band);

        // High-altitude bright cyan-white methane-ice cirrus streaks
        const cirrus = smoothstep(0.68, 0.84, streakNoise) * (1.0 - smoothstep(58, 82, absLat));
        cr = lerp(cr, 224, cirrus * 0.85);
        cg = lerp(cg, 246, cirrus * 0.88);
        cb = lerp(cb, 255, cirrus * 0.92);

        // Great Dark Spot at lon = -36°, lat = -20° + bright white companion cloud
        let dLon = lon + 36;
        if (dLon > 180) dLon -= 360;
        if (dLon < -180) dLon += 360;
        const dLat = lat + 20;
        const gdsR = Math.hypot(dLon / 15.0, dLat / 8.2);
        if (gdsR < 1.05) {
          const spot = smoothstep(1.05, 0.35, gdsR);
          cr = lerp(cr, 14, spot * 0.82);
          cg = lerp(cg, 28, spot * 0.82);
          cb = lerp(cb, 108, spot * 0.72);
        }
        const compR = Math.hypot((dLon - 4) / 11.5, (dLat - 7.5) / 2.6);
        if (compR < 1.0) {
          const comp = smoothstep(1.0, 0.2, compR) * 0.85;
          cr = lerp(cr, 236, comp);
          cg = lerp(cg, 250, comp);
          cb = lerp(cb, 255, comp);
        }

        bumpVal = clamp01(0.48 + cirrus * 0.22 + band * 0.08);
        roughVal = lerp(0.26, 0.42, cirrus);
        emScale = 0.68;
      } else if (id === 'Pluto') {
        // Crimson-tholin Cthulhu Macula contrasted against luminous rose-ivory Tombaugh Regio ("Heart")
        const terrain = fbm3D(sx + 5.7, sy - 7.3, sz + 3.1, 3.0, 4);
        const detail = fbm3D(sx - 4.2, sy + 2.9, sz - 8.6, 9.5, 4);

        // Bilobed Tombaugh Regio nitrogen-ice heart around lon = 18°, lat = 16°
        let dLonL = lon - 8;
        if (dLonL > 180) dLonL -= 360;
        if (dLonL < -180) dLonL += 360;
        const lobeLeft = Math.hypot(dLonL / 18, (lat - 16) / 21);
        const lobeRight = Math.hypot((dLonL - 21) / 16, (lat - 20) / 16);
        const heartField =
          Math.exp(-lobeLeft * lobeLeft * 1.45) +
          Math.exp(-lobeRight * lobeRight * 1.55) * 0.88 +
          (terrain - 0.5) * 0.24;
        const heartMask = smoothstep(0.46, 0.68, heartField);

        // Dark crimson-espresso equatorial Cthulhu Macula band
        const tholinBand =
          smoothstep(0.36, 0.66, terrain) *
          (1.0 - smoothstep(18, 46, Math.abs(lat + 8))) *
          (1.0 - heartMask);

        // Base rose-terracotta uplands
        const upMix = clamp01(terrain * 0.65 + detail * 0.35);
        cr = lerp(196, 246, upMix);
        cg = lerp(54, 118, upMix);
        cb = lerp(82, 136, upMix);

        // Dark crimson-burgundy tholin macula
        cr = lerp(cr, 92, tholinBand * 0.85);
        cg = lerp(cg, 18, tholinBand * 0.88);
        cb = lerp(cb, 38, tholinBand * 0.85);

        // Luminous ivory-rose Sputnik Planitia nitrogen-ice heart
        cr = lerp(cr, 254, heartMask);
        cg = lerp(cg, 228, heartMask);
        cb = lerp(cb, 234, heartMask);

        bumpVal = clamp01(0.5 + detail * 0.28 * (1.0 - heartMask * 0.82) - heartMask * 0.14);
        roughVal = lerp(0.74, 0.2, heartMask);
        emScale = 0.64;
      }

      cData[idx] = clampByte(cr);
      cData[idx + 1] = clampByte(cg);
      cData[idx + 2] = clampByte(cb);
      cData[idx + 3] = 255;

      const bByte = clampByte(bumpVal * 255);
      bData[idx] = bByte;
      bData[idx + 1] = bByte;
      bData[idx + 2] = bByte;
      bData[idx + 3] = 255;

      const rByte = clampByte(roughVal * 255);
      rData[idx] = rByte;
      rData[idx + 1] = rByte;
      rData[idx + 2] = rByte;
      rData[idx + 3] = 255;

      eData[idx] = clampByte(cr * emScale);
      eData[idx + 1] = clampByte(cg * emScale);
      eData[idx + 2] = clampByte(cb * emScale);
      eData[idx + 3] = 255;
    }
  }

  colorCtx.putImageData(cImg, 0, 0);
  bumpCtx.putImageData(bImg, 0, 0);
  roughCtx.putImageData(rImg, 0, 0);
  emissiveCtx.putImageData(eImg, 0, 0);

  const colorMap = wrapPlanetCanvasTexture(colorCanvas, true);
  const bumpMap = wrapPlanetCanvasTexture(bumpCanvas, false);
  const roughnessMap = wrapPlanetCanvasTexture(roughCanvas, false);
  const emissiveMap = wrapPlanetCanvasTexture(emissiveCanvas, true);

  let ringMap: THREE.CanvasTexture | undefined;
  if (id === 'Saturn') {
    // innerR / outerR = 1.36 / 2.42 = 0.562
    ringMap = createSaturnCassiniRingTexture(0.562);
  } else if (id === 'Uranus') {
    // innerR / outerR = 1.34 / 1.82 = 0.736
    ringMap = createUranusEpsilonRingTexture(0.736);
  }

  const atmoConfigs: Record<
    TexturedPlanetId,
    {
      inA: [number, number, number];
      inB: [number, number, number];
      outA: [number, number, number];
      outB: [number, number, number];
      inOp: number;
      outOp: number;
      tiltDeg: number;
      spin: number;
      bumpScale: number;
      metalness: number;
      baseRoughness: number;
    }
  > = {
    Moon: {
      inA: [0.68, 0.78, 0.92],
      inB: [0.92, 0.96, 1.0],
      outA: [0.48, 0.6, 0.78],
      outB: [0.82, 0.9, 0.98],
      inOp: 0.36,
      outOp: 0.26,
      tiltDeg: 6.68,
      spin: 0.042,
      bumpScale: 0.048,
      metalness: 0.06,
      baseRoughness: 0.88,
    },
    Mercury: {
      inA: [0.28, 0.76, 0.98],
      inB: [0.72, 0.92, 1.0],
      outA: [0.18, 0.62, 0.92],
      outB: [0.56, 0.88, 1.0],
      inOp: 0.44,
      outOp: 0.34,
      tiltDeg: 2.04,
      spin: 0.036,
      bumpScale: 0.045,
      metalness: 0.34,
      baseRoughness: 0.72,
    },
    Venus: {
      inA: [0.96, 0.68, 0.14],
      inB: [1.0, 0.93, 0.65],
      outA: [0.92, 0.54, 0.08],
      outB: [1.0, 0.88, 0.52],
      inOp: 0.72,
      outOp: 0.58,
      tiltDeg: 177.36,
      spin: -0.058,
      bumpScale: 0.018,
      metalness: 0.05,
      baseRoughness: 0.45,
    },
    Mars: {
      inA: [0.96, 0.38, 0.24],
      inB: [1.0, 0.72, 0.54],
      outA: [0.9, 0.26, 0.18],
      outB: [0.98, 0.6, 0.42],
      inOp: 0.58,
      outOp: 0.44,
      tiltDeg: 25.19,
      spin: 0.085,
      bumpScale: 0.052,
      metalness: 0.08,
      baseRoughness: 0.82,
    },
    Jupiter: {
      inA: [0.88, 0.66, 0.32],
      inB: [1.0, 0.9, 0.68],
      outA: [0.78, 0.54, 0.22],
      outB: [0.96, 0.82, 0.54],
      inOp: 0.62,
      outOp: 0.5,
      tiltDeg: 3.13,
      spin: 0.135,
      bumpScale: 0.02,
      metalness: 0.06,
      baseRoughness: 0.48,
    },
    Saturn: {
      inA: [0.85, 0.7, 0.44],
      inB: [0.99, 0.91, 0.72],
      outA: [0.74, 0.58, 0.32],
      outB: [0.94, 0.84, 0.6],
      inOp: 0.58,
      outOp: 0.46,
      tiltDeg: 26.73,
      spin: 0.118,
      bumpScale: 0.015,
      metalness: 0.06,
      baseRoughness: 0.44,
    },
    Uranus: {
      inA: [0.08, 0.78, 0.92],
      inB: [0.65, 0.98, 1.0],
      outA: [0.04, 0.64, 0.84],
      outB: [0.45, 0.94, 1.0],
      inOp: 0.68,
      outOp: 0.56,
      tiltDeg: 97.77,
      spin: -0.095,
      bumpScale: 0.01,
      metalness: 0.05,
      baseRoughness: 0.36,
    },
    Neptune: {
      inA: [0.16, 0.48, 0.98],
      inB: [0.56, 0.84, 1.0],
      outA: [0.1, 0.34, 0.92],
      outB: [0.42, 0.72, 1.0],
      inOp: 0.72,
      outOp: 0.6,
      tiltDeg: 28.32,
      spin: 0.108,
      bumpScale: 0.018,
      metalness: 0.06,
      baseRoughness: 0.38,
    },
    Pluto: {
      inA: [0.94, 0.28, 0.46],
      inB: [1.0, 0.74, 0.82],
      outA: [0.82, 0.16, 0.34],
      outB: [0.98, 0.58, 0.7],
      inOp: 0.54,
      outOp: 0.42,
      tiltDeg: 57.5,
      spin: -0.052,
      bumpScale: 0.046,
      metalness: 0.08,
      baseRoughness: 0.76,
    },
  };

  const cfg = atmoConfigs[id];
  const { innerAtmoMat, outerAtmoMat } = createFresnelAtmospherePair(
    cfg.inA,
    cfg.inB,
    cfg.outA,
    cfg.outB,
    cfg.inOp,
    cfg.outOp,
  );

  return {
    colorMap,
    bumpMap,
    roughnessMap,
    emissiveMap,
    ringMap,
    innerAtmoMat,
    outerAtmoMat,
    axialTiltRad: (cfg.tiltDeg * Math.PI) / 180,
    spinSpeed: cfg.spin,
    bumpScale: cfg.bumpScale,
    metalness: cfg.metalness,
    baseRoughness: cfg.baseRoughness,
    dispose: () => {
      colorMap.dispose();
      bumpMap.dispose();
      roughnessMap.dispose();
      emissiveMap.dispose();
      ringMap?.dispose();
      innerAtmoMat.dispose();
      outerAtmoMat.dispose();
    },
  };
}

/**
 * Living GPU GLSL 3D Solar Photosphere, Chromosphere Spicule Shell, & Blazing Bloom Corona.
 * Infinite resolution whether orbiting at r=0.64 (Geocentric) or magnified to r=1.56 (Heliocentric Centerpiece).
 */
export function createProceduralSunAssets(): ProceduralSunAssets {
  const glslNoise3D = `
    float hash31(vec3 p) {
      p = fract(p * vec3(443.897, 441.423, 437.195));
      p += dot(p, p.yzx + 19.19);
      return fract((p.x + p.y) * p.z);
    }
    float vnoise(vec3 p) {
      vec3 i = floor(p);
      vec3 f = fract(p);
      vec3 u = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(mix(hash31(i + vec3(0,0,0)), hash31(i + vec3(1,0,0)), u.x),
            mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), u.x), u.y),
        mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), u.x),
            mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), u.x), u.y),
        u.z
      );
    }
    float solarFbm(vec3 p) {
      float s = 0.0;
      float a = 0.52;
      for (int i = 0; i < 4; i++) {
        s += a * vnoise(p);
        p = p * 2.12 + vec3(1.7, -2.3, 3.1);
        a *= 0.5;
      }
      return s;
    }
  `;

  const photosphereMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uBrightness: { value: 1.0 },
      uOpacity: { value: 1.0 },
    },
    vertexShader: `
      varying vec3 vObjPos;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        vObjPos = normalize(position);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uBrightness;
      uniform float uOpacity;
      varying vec3 vObjPos;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      ${glslNoise3D}
      void main() {
        float t = uTime * 0.22;
        vec3 p = vObjPos * 4.2;
        vec3 warp = vec3(
          solarFbm(p + vec3(t, -t * 0.7, 0.0)),
          solarFbm(p + vec3(-t * 0.6, t * 0.9, 2.4)),
          solarFbm(p + vec3(1.9, -t * 0.5, t * 0.8))
        );
        float granules = solarFbm(p * 2.15 + warp * 1.45 + vec3(0.0, t * 0.4, 0.0));
        float fineCells = vnoise(vObjPos * 22.0 + warp * 2.2 - vec3(t * 1.3));
        float activeRegion = solarFbm(vObjPos * 2.8 - warp * 0.8);

        float heat = clamp(granules * 0.74 + fineCells * 0.28, 0.0, 1.0);
        // Sunspot magnetic pores in low-activeRegion pockets near mid-latitudes
        float latMask = 1.0 - smoothstep(0.18, 0.72, abs(vObjPos.y));
        float spotMask = smoothstep(0.32, 0.19, activeRegion) * latMask;

        vec3 deepOrange = vec3(0.88, 0.28, 0.04);
        vec3 richGold = vec3(0.99, 0.64, 0.08);
        vec3 hotYellow = vec3(1.0, 0.89, 0.42);
        vec3 whiteCore = vec3(1.0, 0.98, 0.86);

        vec3 col = mix(deepOrange, richGold, smoothstep(0.18, 0.52, heat));
        col = mix(col, hotYellow, smoothstep(0.48, 0.76, heat));
        col = mix(col, whiteCore, smoothstep(0.74, 0.96, heat));
        // Darken sunspot umbra/penumbra while keeping fiery rim
        col = mix(col, vec3(0.36, 0.09, 0.02), spotMask * 0.78);

        // Physical photospheric limb darkening + fiery chromosphere rim flash
        float ndv = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
        float limbDark = mix(0.62, 1.08, pow(ndv, 0.48));
        float rimFlash = pow(1.0 - ndv, 3.2) * 0.55;
        col = col * limbDark + vec3(1.0, 0.48, 0.08) * rimFlash;

        gl_FragColor = vec4(col * (1.28 * uBrightness), uOpacity);
      }
    `,
    transparent: true,
  });

  const chromosphereMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 1.0 },
    },
    vertexShader: `
      varying vec3 vObjPos;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        vObjPos = normalize(position);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      varying vec3 vObjPos;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      ${glslNoise3D}
      void main() {
        float ndv = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
        float flareNoise = solarFbm(vObjPos * 6.5 + vec3(uTime * 0.45, -uTime * 0.35, uTime * 0.25));
        float rim = pow(1.0 - ndv, 2.2) * (0.72 + 0.55 * flareNoise);
        vec3 col = mix(vec3(0.98, 0.44, 0.06), vec3(1.0, 0.92, 0.48), rim);
        gl_FragColor = vec4(col * 1.45, clamp(rim * 0.82 * uOpacity, 0.0, 1.0));
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
    depthWrite: false,
  });

  const coronaMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 1.0 },
    },
    vertexShader: `
      varying vec3 vObjPos;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        vObjPos = normalize(position);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      varying vec3 vObjPos;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      ${glslNoise3D}
      void main() {
        float ndv = clamp(dot(-normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
        float streamer = solarFbm(vObjPos * 4.0 + vec3(-uTime * 0.28, uTime * 0.22, 0.0));
        float halo = pow(ndv, 2.05) * smoothstep(0.0, 0.48, ndv) * (0.78 + 0.44 * streamer);
        vec3 col = mix(vec3(0.96, 0.36, 0.05), vec3(1.0, 0.84, 0.34), ndv);
        gl_FragColor = vec4(col * 1.55, clamp(halo * 0.76 * uOpacity, 0.0, 1.0));
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    depthWrite: false,
  });

  return {
    photosphereMat,
    chromosphereMat,
    coronaMat,
    axialTiltRad: (7.25 * Math.PI) / 180,
    spinSpeed: 0.048,
    dispose: () => {
      photosphereMat.dispose();
      chromosphereMat.dispose();
      coronaMat.dispose();
    },
  };
}

/**
 * Build the complete cached procedural texture & shader suite for all planets + Sun.
 * Precomputes shared spherical trig grids once so startup generation runs in ~30ms total.
 */
export function createProceduralSolarSystemSuite(): ProceduralSolarSystemSuite {
  const stdGrid = buildSphericalGrid(384, 192);
  const giantGrid = buildSphericalGrid(512, 256);

  const planets: Record<TexturedPlanetId, ProceduralPlanetAsset> = {
    Moon: buildPlanetMapsOnGrid('Moon', stdGrid),
    Mercury: buildPlanetMapsOnGrid('Mercury', stdGrid),
    Venus: buildPlanetMapsOnGrid('Venus', stdGrid),
    Mars: buildPlanetMapsOnGrid('Mars', stdGrid),
    Jupiter: buildPlanetMapsOnGrid('Jupiter', giantGrid),
    Saturn: buildPlanetMapsOnGrid('Saturn', giantGrid),
    Uranus: buildPlanetMapsOnGrid('Uranus', stdGrid),
    Neptune: buildPlanetMapsOnGrid('Neptune', stdGrid),
    Pluto: buildPlanetMapsOnGrid('Pluto', stdGrid),
  };

  const sun = createProceduralSunAssets();

  return {
    planets,
    sun,
    dispose: () => {
      for (const p of Object.values(planets)) {
        p.dispose();
      }
      sun.dispose();
    },
  };
}

/**
 * 3D Multi-Depth Celestial Starfield & Galactic Stardust Band surrounding the 360° Astrolabe.
 * Uses fog-exempt Retina Airy-disk point shaders across r=[72..340] for true 3D orbital parallax.
 */
export function createDeepSpaceStarfieldAssets(): DeepSpaceStarfieldAssets {
  const rand = createMulberry32(0xa572a115);
  const starCount = 3800;

  const positions = new Float32Array(starCount * 3);
  const colors = new Float32Array(starCount * 3);
  const sizes = new Float32Array(starCount);
  const phases = new Float32Array(starCount);
  const twinkleSpeeds = new Float32Array(starCount);

  // Galactic plane rotation matrix (~29° inclination, 38° azimuth) for natural Milky Way band
  const galTilt = new THREE.Euler(0.51, 0.66, 0.19, 'YXZ');
  const galQuat = new THREE.Quaternion().setFromEuler(galTilt);
  const tmpVec = new THREE.Vector3();

  // Authentic O/B/A/F/G/K/M spectral palette harmonized with ASTRALIS obsidian & brass
  const spectralPalette: Array<[number, number, number]> = [
    [0.64, 0.84, 1.0], // O/B Sapphire-Ice
    [0.82, 0.93, 1.0], // A Blue-White
    [0.97, 0.98, 1.0], // F Pure Diamond-White
    [1.0, 0.95, 0.82], // G Solar Ivory-Champagne
    [0.96, 0.84, 0.58], // K Warm Astrolabe Brass-Gold
    [0.99, 0.72, 0.52], // M Warm Coral-Amber
  ];

  for (let i = 0; i < starCount; i++) {
    const inGalacticBand = rand() < 0.38;
    const theta = rand() * Math.PI * 2;
    let sinLat: number;
    if (inGalacticBand) {
      // Concentrated Gaussian-like band along galactic equator
      const signedPow = (rand() < 0.5 ? -1 : 1) * Math.pow(rand(), 2.35);
      sinLat = Math.sin(signedPow * 0.34);
    } else {
      // Isotropic full 4-pi sphere (above, around, and below the astrolabe)
      sinLat = rand() * 2 - 1;
    }
    const cosLat = Math.sqrt(Math.max(0, 1 - sinLat * sinLat));

    // Multi-shell radial depth [72..340] for genuine 3D parallax during trackpad pan/orbit
    const depthT = rand();
    const radius = 72 + Math.pow(depthT, 0.85) * 268;

    tmpVec.set(cosLat * Math.cos(theta), sinLat, cosLat * Math.sin(theta));
    if (inGalacticBand) {
      tmpVec.applyQuaternion(galQuat);
    }
    tmpVec.multiplyScalar(radius);

    positions[i * 3] = tmpVec.x;
    positions[i * 3 + 1] = tmpVec.y;
    positions[i * 3 + 2] = tmpVec.z;

    // Power-law stellar magnitude distribution: crisp pinpoints + ~60 1st-magnitude beacons
    const magRoll = rand();
    const isBeacon = magRoll > 0.982;
    const isBright = magRoll > 0.9;
    const baseSize = isBeacon
      ? 4.4 + rand() * 2.4
      : isBright
        ? 2.4 + rand() * 1.55
        : 1.05 + Math.pow(rand(), 1.6) * 1.35;
    sizes[i] = baseSize;

    const specRoll = rand();
    const specIdx =
      specRoll < 0.18
        ? 0
        : specRoll < 0.42
          ? 1
          : specRoll < 0.68
            ? 2
            : specRoll < 0.84
              ? 3
              : specRoll < 0.95
                ? 4
                : 5;
    const [sr, sg, sb] = spectralPalette[specIdx];
    const lum = isBeacon ? 1.05 : isBright ? 0.84 : 0.48 + rand() * 0.34;
    colors[i * 3] = sr * lum;
    colors[i * 3 + 1] = sg * lum;
    colors[i * 3 + 2] = sb * lum;

    phases[i] = rand() * Math.PI * 2;
    twinkleSpeeds[i] = 0.65 + rand() * 1.85;
  }

  const starsGeometry = new THREE.BufferGeometry();
  starsGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  starsGeometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  starsGeometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  starsGeometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  starsGeometry.setAttribute('aTwinkleSpeed', new THREE.BufferAttribute(twinkleSpeeds, 1));

  const starsMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: {
        value: typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1,
      },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aPhase;
      attribute float aTwinkleSpeed;
      uniform float uTime;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vTwinkle;
      void main() {
        vColor = aColor;
        vTwinkle = 0.83 + 0.17 * sin(uTime * aTwinkleSpeed + aPhase);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        float dist = max(20.0, -mvPos.z);
        gl_PointSize = clamp(aSize * uPixelRatio * (165.0 / dist), 1.15, 13.5);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vTwinkle;
      void main() {
        vec2 uv = gl_PointCoord - vec2(0.5);
        float d = length(uv) * 2.0;
        if (d > 1.0) discard;
        // Crisp Airy-disk stellar core + soft atmospheric diffraction halo
        float core = exp(-d * d * 8.5);
        float halo = pow(1.0 - d, 2.4) * 0.42;
        float alpha = clamp((core + halo) * vTwinkle, 0.0, 1.0);
        vec3 col = vColor * (0.75 + core * 0.65);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });

  // Layer 2: Subtle Galactic Stardust & Deep-Space Nebula Motes along the inclined Milky Way band
  const nebulaCount = 780;
  const nebPos = new Float32Array(nebulaCount * 3);
  const nebCol = new Float32Array(nebulaCount * 3);
  const nebSize = new Float32Array(nebulaCount);

  const nebulaPalette: Array<[number, number, number]> = [
    [0.08, 0.24, 0.58], // Deep Midnight Sapphire
    [0.06, 0.36, 0.52], // Celestial Teal-Cyan
    [0.44, 0.32, 0.16], // Warm Antique Astrolabe Gold Dust
    [0.24, 0.16, 0.46], // Subtle Deep Indigo-Violet
  ];

  for (let i = 0; i < nebulaCount; i++) {
    const theta = rand() * Math.PI * 2;
    const signedPow = (rand() < 0.5 ? -1 : 1) * Math.pow(rand(), 1.9);
    const sinLat = Math.sin(signedPow * 0.28);
    const cosLat = Math.sqrt(Math.max(0, 1 - sinLat * sinLat));
    const radius = 135 + rand() * 175;

    tmpVec
      .set(cosLat * Math.cos(theta), sinLat, cosLat * Math.sin(theta))
      .applyQuaternion(galQuat)
      .multiplyScalar(radius);

    nebPos[i * 3] = tmpVec.x;
    nebPos[i * 3 + 1] = tmpVec.y;
    nebPos[i * 3 + 2] = tmpVec.z;

    const [nr, ng, nb] = nebulaPalette[Math.floor(rand() * nebulaPalette.length)];
    nebCol[i * 3] = nr;
    nebCol[i * 3 + 1] = ng;
    nebCol[i * 3 + 2] = nb;
    nebSize[i] = 18 + rand() * 28;
  }

  const nebulaGeometry = new THREE.BufferGeometry();
  nebulaGeometry.setAttribute('position', new THREE.BufferAttribute(nebPos, 3));
  nebulaGeometry.setAttribute('aColor', new THREE.BufferAttribute(nebCol, 3));
  nebulaGeometry.setAttribute('aSize', new THREE.BufferAttribute(nebSize, 1));

  const nebulaMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uPixelRatio: {
        value: typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1,
      },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      uniform float uPixelRatio;
      varying vec3 vColor;
      void main() {
        vColor = aColor;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        float dist = max(40.0, -mvPos.z);
        gl_PointSize = clamp(aSize * uPixelRatio * (180.0 / dist), 4.0, 44.0);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      void main() {
        vec2 uv = gl_PointCoord - vec2(0.5);
        float d = length(uv) * 2.0;
        if (d > 1.0) discard;
        float puff = pow(1.0 - d * d, 2.6) * 0.042;
        gl_FragColor = vec4(vColor, puff);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });

  return {
    starsGeometry,
    starsMaterial,
    nebulaGeometry,
    nebulaMaterial,
    dispose: () => {
      starsGeometry.dispose();
      starsMaterial.dispose();
      nebulaGeometry.dispose();
      nebulaMaterial.dispose();
    },
  };
}
