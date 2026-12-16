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
  milkyWayDomeGeometry: THREE.SphereGeometry;
  milkyWayDomeMaterial: THREE.ShaderMaterial;
  deepStarsGeometry: THREE.BufferGeometry;
  deepStarsMaterial: THREE.ShaderMaterial;
  volumetricNebulaGeometry: THREE.BufferGeometry;
  volumetricNebulaMaterial: THREE.ShaderMaterial;
  foregroundStarsGeometry: THREE.BufferGeometry;
  foregroundStarsMaterial: THREE.ShaderMaterial;
  cosmicDustGeometry: THREE.BufferGeometry;
  cosmicDustMaterial: THREE.ShaderMaterial;
  update: (elapsedTime: number, pixelRatio: number) => void;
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
 * Convert stellar effective temperature (2,600 K M-giant -> 30,000 K O-star)
 * into linear RGB along the Planckian blackbody locus.
 */
function kelvinToStarRgb(tempK: number): [number, number, number] {
  const t = Math.max(26, Math.min(300, tempK / 100));
  const rSrgb =
    t <= 66 ? 1.0 : clamp01(1.292936186 * Math.pow(t - 60, -0.1332047592));
  const gSrgb =
    t <= 66
      ? clamp01(0.3900815788 * Math.log(t) - 0.6318414438)
      : clamp01(1.129890861 * Math.pow(t - 60, -0.0755148492));
  const bSrgb =
    t >= 66
      ? 1.0
      : clamp01(0.5432067891 * Math.log(Math.max(1.5, t - 10)) - 1.196254089);

  // Subtle desaturation + linear curve for authentic astro-photographic chromaticity under ACES tonemapping
  const r = Math.pow(lerp(rSrgb, 1.0, 0.14), 1.32);
  const g = Math.pow(lerp(gSrgb, 1.0, 0.14), 1.32);
  const b = Math.pow(lerp(bSrgb, 1.0, 0.14), 1.32);
  return [r, g, b];
}

const MW_NOISE_GLSL = `
  const mat3 MW_OCT_ROT = mat3(
     0.00,  0.80,  0.60,
    -0.80,  0.36, -0.48,
    -0.60, -0.48,  0.64
  );

  float mwHash3(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float mwNoise3(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    // Quintic C2-continuous interpolation prevents grid creases on low-contrast sky gradients
    vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float n000 = mwHash3(i + vec3(0.0, 0.0, 0.0));
    float n100 = mwHash3(i + vec3(1.0, 0.0, 0.0));
    float n010 = mwHash3(i + vec3(0.0, 1.0, 0.0));
    float n110 = mwHash3(i + vec3(1.0, 1.0, 0.0));
    float n001 = mwHash3(i + vec3(0.0, 0.0, 1.0));
    float n101 = mwHash3(i + vec3(1.0, 0.0, 1.0));
    float n011 = mwHash3(i + vec3(0.0, 1.0, 1.0));
    float n111 = mwHash3(i + vec3(1.0, 1.0, 1.0));
    float nx00 = mix(n000, n100, u.x);
    float nx10 = mix(n010, n110, u.x);
    float nx01 = mix(n001, n101, u.x);
    float nx11 = mix(n011, n111, u.x);
    float nxy0 = mix(nx00, nx10, u.y);
    float nxy1 = mix(nx01, nx11, u.y);
    return mix(nxy0, nxy1, u.z);
  }

  float mwFbm4(vec3 p) {
    float s = 0.0;
    float a = 0.53;
    for (int i = 0; i < 4; i++) {
      s += a * mwNoise3(p);
      p = MW_OCT_ROT * p * 2.04;
      a *= 0.5;
    }
    return s;
  }

  float mwFbm5(vec3 p) {
    float s = 0.0;
    float a = 0.52;
    for (int i = 0; i < 5; i++) {
      s += a * mwNoise3(p);
      p = MW_OCT_ROT * p * 2.05;
      a *= 0.5;
    }
    return s;
  }

  float mwRidged4(vec3 p) {
    float sum = 0.0;
    float amp = 0.54;
    float weight = 1.0;
    for (int i = 0; i < 4; i++) {
      float n = 1.0 - abs(mwNoise3(p) * 2.0 - 1.0);
      n = n * n * weight;
      weight = clamp(n * 1.65, 0.0, 1.0);
      sum += n * amp;
      p = MW_OCT_ROT * p * 2.12;
      amp *= 0.5;
    }
    return clamp(sum, 0.0, 1.0);
  }
`;

/**
 * 5-Layer Astronomical Deep-Space Environment:
 *  1. 360° Volumetric Milky Way Sky-Dome with Sagittarius Bulge, Spiral Star-Clouds,
 *     Great Rift wavelength-dependent Mie dust extinction, H-II emission knots & M31 companion galaxy.
 *  2. Deep Galactic Star-Cloud & Background Starbed (8,200 resolved pinpoint stars with dust reddening).
 *  3. 3D Volumetric Interstellar Dust & Nebula Cloud Sheets (Premultiplied-Alpha dark Bok globules
 *     that physically occlude background stars + luminous emission & Pleiades reflection filaments).
 *  4. Foreground/Midground Parallax Star Catalog (3,800 Planckian blackbody stars, 14 Plummer Open
 *     Star Clusters, multi-harmonic scintillation & 4-point spider-vane diffraction spikes).
 *  5. Living 3D Cosmic & Zodiacal Space-Dust Simulation (1,280 GPU curl-advected micro-grains & bokeh motes).
 */
export function createDeepSpaceStarfieldAssets(): DeepSpaceStarfieldAssets {
  const rand = createMulberry32(0xa572a115);
  const initialDpr =
    typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

  // Orthonormal Galactic coordinate frame oriented so the Milky Way & Sagittarius Great Rift
  // sweep diagonally across the upper horizon behind the Astrolabe while keeping the centerpiece
  // and bottom command bar framed against deep obsidian velvet sky.
  const galY = new THREE.Vector3(0.46, 0.8, -0.386).normalize(); // Galactic North Pole (+b)
  const coreSeed = new THREE.Vector3(0.32, -0.39, -0.86).normalize();
  const galX = coreSeed
    .clone()
    .addScaledVector(galY, -coreSeed.dot(galY))
    .normalize(); // Galactic Center (l=0°, Sagittarius Core)
  const galZ = new THREE.Vector3().crossVectors(galX, galY).normalize(); // Cygnus Arm (l=+90°)

  // Row-major Matrix3 mapping celestial local vector -> Galactic (gx, gy, gz)
  const galInvMat3 = new THREE.Matrix3().set(
    galX.x,
    galX.y,
    galX.z,
    galY.x,
    galY.y,
    galY.z,
    galZ.x,
    galZ.y,
    galZ.z,
  );

  const galacticToLocal = (
    gx: number,
    gy: number,
    gz: number,
    radius: number,
    out: THREE.Vector3,
  ): THREE.Vector3 => {
    out.set(
      (galX.x * gx + galY.x * gy + galZ.x * gz) * radius,
      (galX.y * gx + galY.y * gy + galZ.y * gz) * radius,
      (galX.z * gx + galY.z * gy + galZ.z * gz) * radius,
    );
    return out;
  };

  // CPU Great Rift optical depth approximation so starbed density & reddening align with GPU sky-dome
  const evalCpuDustTau = (gx: number, gy: number, gz: number): number => {
    const meander = (fbm3D(gx * 2.4 + 1.7, gy * 5.0 + 3.2, gz * 2.4 - 2.1, 1.0, 3) - 0.5) * 0.065;
    const latBand = Math.exp(-Math.pow((gy - meander) / 0.062, 2));
    if (latBand < 0.04) return 0;
    const dustNoise = fbm3D(gx * 4.1 - 2.3, gy * 11.5 + 0.9, gz * 4.1 + 1.6, 1.0, 4);
    const sector = 0.52 + 0.65 * smoothstep(-0.55, 0.85, gx + 0.35 * gz);
    return latBand * smoothstep(0.38, 0.78, dustNoise) * sector * 2.1;
  };

  // ============================================================================
  // LAYER 1: 360° Volumetric Milky Way, Great Rift Extinction & M31 Sky-Dome
  // ============================================================================
  const milkyWayDomeGeometry = new THREE.SphereGeometry(420, 64, 40);
  const milkyWayDomeMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uGalInvMatrix: { value: galInvMat3 },
    },
    vertexShader: `
      varying vec3 vCelestialDir;
      void main() {
        vCelestialDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform mat3 uGalInvMatrix;
      varying vec3 vCelestialDir;
      ${MW_NOISE_GLSL}

      void main() {
        vec3 dir = normalize(vCelestialDir);
        vec3 galDir = normalize(uGalInvMatrix * dir);
        float absLat = abs(galDir.y);

        vec3 galCol = vec3(0.0);
        float darkAlpha = 0.0;

        // Early latitude gate skips multi-octave 3D FBM on ~50% of polar sky pixels
        if (absLat < 0.56) {
          float bandEnvelope = smoothstep(0.56, 0.02, absLat);

          // Anisotropic domain-warped Galactic coordinates stretched along galactic longitude
          vec3 warpBase = galDir * vec3(2.75, 7.4, 2.75);
          vec3 q = vec3(
            mwFbm4(warpBase + vec3(1.7, 3.2, -2.1)),
            mwFbm4(warpBase + vec3(-4.1, 1.3, 2.8)),
            mwFbm4(warpBase + vec3(2.4, -2.7, 1.5))
          );

          float cloudField = mwFbm5(warpBase * 1.35 + (q - 0.5) * 1.55);
          float fineGranule = mwFbm4(warpBase * 3.8 + (q - 0.5) * 2.1);

          // Sagittarius / Scorpius Galactic Core Bulge (warm Population II stellar bulge)
          float lonDist = 1.0 - max(0.0, galDir.x);
          float bulgeWidth = 0.024 + 0.016 * max(0.0, galDir.x);
          float bulge = exp(-lonDist * 3.6 - (galDir.y * galDir.y) / bulgeWidth);
          float nuclearCore = exp(-lonDist * 9.2 - (galDir.y * galDir.y) / 0.0085);

          // Spiral-Arm Star-Clouds & Outer Galactic Halo
          float armBias = 0.44 + 0.56 * smoothstep(-0.85, 0.9, galDir.x * 0.65 + galDir.z * 0.35);
          float thinDisk = exp(-absLat * 9.4) * armBias;
          float thickHalo = exp(-absLat * 3.85) * 0.34;

          float starCloudLum =
            thinDisk * smoothstep(0.24, 0.83, cloudField) * (0.82 + 0.48 * fineGranule) +
            thickHalo * (0.52 + 0.48 * cloudField);

          // Population I sapphire-silver spiral arms + Population II champagne-gold galactic bulge
          vec3 spiralArmCol = mix(
            vec3(0.011, 0.020, 0.042),
            vec3(0.032, 0.043, 0.068),
            smoothstep(0.32, 0.84, cloudField * 0.7 + fineGranule * 0.3)
          );
          galCol += spiralArmCol * starCloudLum * bandEnvelope;
          galCol += vec3(0.064, 0.044, 0.026) * bulge * (0.72 + 0.45 * cloudField);
          galCol += vec3(0.044, 0.030, 0.017) * nuclearCore * (0.8 + 0.35 * fineGranule);

          // Localized H-II Emission (H-alpha rose) & O-III / Reflection (cyan-sapphire) knots
          if (absLat < 0.25) {
            float innerMask = smoothstep(0.25, 0.02, absLat);
            float hiiField = mwFbm4(warpBase * 3.3 + q * 2.2 + vec3(5.4, -2.2, 3.7));
            float hiiKnots = pow(smoothstep(0.57, 0.88, hiiField), 2.1) * exp(-absLat * 13.0) * innerMask;

            float reflField = mwFbm4(warpBase * 2.7 - q * 1.85 + vec3(-3.3, 4.1, -1.9));
            float reflKnots = pow(smoothstep(0.54, 0.86, reflField), 1.95) * exp(-absLat * 11.0) * innerMask;

            galCol += vec3(0.044, 0.010, 0.021) * hiiKnots * (0.55 + 0.65 * armBias);
            galCol += vec3(0.009, 0.033, 0.056) * reflKnots;
          }

          // The Great Rift Dark Molecular Dust Lanes (wavelength-dependent Beer-Lambert Mie extinction)
          float riftMeander = (q.x - 0.5) * 0.072;
          float riftLatProfile = exp(-pow((galDir.y - riftMeander) / 0.058, 2.0));
          // Secondary spurred dust branch (Aquila / Pipe Nebula style dark spur)
          float spurLatProfile = exp(-pow((galDir.y + riftMeander * 1.15 - 0.048) / 0.042, 2.0)) * 0.62;

          float primaryRift = mwRidged4(galDir * vec3(4.2, 13.5, 4.2) + q * 1.85);
          float fineTendrils = mwRidged4(galDir * vec3(9.4, 25.0, 9.4) - q * 2.35);
          float dustStruct = primaryRift * 0.68 + fineTendrils * 0.42;

          float riftSector = 0.50 + 0.68 * smoothstep(-0.55, 0.85, galDir.x + 0.35 * galDir.z);
          float dustTau =
            (riftLatProfile + spurLatProfile) *
            smoothstep(0.33, 0.85, dustStruct) *
            riftSector *
            2.45;

          // Blue light extinguishes ~2.2x faster than red/NIR -> natural rusty-bronze interstellar reddening
          vec3 transmittance = exp(-vec3(1.32, 2.08, 2.95) * dustTau);
          galCol *= transmittance;

          // Subtle warm forward-scattered starlight along translucent dust lane edges
          float dustRim = dustTau * exp(-dustTau * 1.2) * (0.35 + 0.85 * bulge);
          galCol += vec3(0.010, 0.006, 0.0032) * dustRim;

          // Gently deepen sky velvet inside dense Coalsack / Bok-globule molecular cores
          darkAlpha = clamp((1.0 - transmittance.g) * 0.36 * riftLatProfile, 0.0, 0.34);
          galCol += vec3(0.0008, 0.0011, 0.0019) * darkAlpha;
        }

        // Distant Andromeda (M31)-style inclined spiral companion galaxy in the high-latitude dark sky
        const vec3 M31_CENTER = vec3(-0.360201, -0.440246, 0.822459);
        float m31Cos = dot(galDir, M31_CENTER);
        if (m31Cos > 0.989) {
          vec3 m31U = normalize(cross(vec3(0.24, 0.92, 0.31), M31_CENTER));
          vec3 m31V = cross(M31_CENTER, m31U);
          // 73-degree inclined galactic disk projection
          float uCoord = dot(galDir, m31U) / 0.072;
          float vCoord = dot(galDir, m31V) / 0.021;
          float rDisk = sqrt(uCoord * uCoord + vCoord * vCoord);
          if (rDisk < 1.6) {
            float ang = atan(vCoord, uCoord);
            float spiral = 0.5 + 0.5 * cos(ang * 2.0 - log(max(0.08, rDisk)) * 4.6);
            float coreGlow = exp(-rDisk * 5.2);
            float outerDisk = exp(-rDisk * 2.25) * smoothstep(1.55, 0.15, rDisk) * (0.68 + 0.42 * spiral);
            galCol += vec3(0.042, 0.032, 0.020) * coreGlow + vec3(0.014, 0.022, 0.038) * outerDisk;
          }
        }

        // Faint Magellanic irregular dwarf star-cloud in southern galactic hemisphere
        const vec3 LMC_CENTER = vec3(0.220060, -0.580158, -0.784213);
        float lmcCos = dot(galDir, LMC_CENTER);
        if (lmcCos > 0.978) {
          float lmcFalloff = smoothstep(0.978, 0.998, lmcCos);
          float lmcTex = mwFbm4(galDir * 18.0 + vec3(3.1, -1.7, 2.4));
          galCol += vec3(0.011, 0.017, 0.030) * lmcFalloff * smoothstep(0.32, 0.82, lmcTex);
        }

        // Screen-space stochastic micro-dither prevents 8-bit Mach banding on dark sky gradients
        float dither =
          (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) *
          (0.85 / 255.0);
        galCol = max(vec3(0.0), galCol + vec3(dither));

        gl_FragColor = vec4(galCol, darkAlpha);
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    depthTest: true,
    depthWrite: false,
    fog: false,
  });

  // ============================================================================
  // LAYER 2: Deep Galactic Star-Cloud & Background Starbed (r = 215..395)
  // ============================================================================
  const deepStarCount = 8200;
  const deepPos = new Float32Array(deepStarCount * 3);
  const deepCol = new Float32Array(deepStarCount * 3);
  const deepSize = new Float32Array(deepStarCount);
  const deepPhase = new Float32Array(deepStarCount);

  const tmpVec = new THREE.Vector3();

  for (let i = 0; i < deepStarCount; i++) {
    const inMilkyWay = rand() < 0.74;
    let gx: number;
    let gy: number;
    let gz: number;

    if (inMilkyWay) {
      // Concentrate longitude toward Sagittarius Bulge & spiral arms + clumpy star-clouds
      let lon = rand() * Math.PI * 2;
      if (rand() < 0.34) {
        lon = (rand() - 0.5) * 1.65; // Sagittarius-Scutum-Cygnus enrichment
      }
      const isBulgeStar = Math.abs(lon) < 0.58 && rand() < 0.36;
      const latSpread = isBulgeStar ? 0.28 : 0.21;
      const signedPow = (rand() < 0.5 ? -1 : 1) * Math.pow(rand(), isBulgeStar ? 1.75 : 2.35);
      gy = Math.sin(signedPow * latSpread);
      const cosLat = Math.sqrt(Math.max(0, 1 - gy * gy));
      gx = cosLat * Math.cos(lon);
      gz = cosLat * Math.sin(lon);
    } else {
      const lon = rand() * Math.PI * 2;
      gy = rand() * 2 - 1;
      const cosLat = Math.sqrt(Math.max(0, 1 - gy * gy));
      gx = cosLat * Math.cos(lon);
      gz = cosLat * Math.sin(lon);
    }

    const radius = 215 + Math.pow(rand(), 0.9) * 180;
    galacticToLocal(gx, gy, gz, radius, tmpVec);
    deepPos[i * 3] = tmpVec.x;
    deepPos[i * 3 + 1] = tmpVec.y;
    deepPos[i * 3 + 2] = tmpVec.z;

    // Clump luminosity inside spiral star-clouds and extinguish/redden behind Great Rift dust
    const cloudMod = fbm3D(gx * 3.2 + 1.1, gy * 7.5 - 0.6, gz * 3.2 + 2.3, 1.0, 3);
    const dustTau = inMilkyWay ? evalCpuDustTau(gx, gy, gz) : 0;

    // IMF temperature sampling (bulge enriched in K/M giants; spiral arms enriched in B/A/F stars)
    const tempRoll = rand();
    const bulgeBias = Math.max(0, gx) * Math.exp(-Math.abs(gy) * 6.0);
    const tempK =
      tempRoll < 0.14 + bulgeBias * 0.14
        ? 2900 + rand() * 1100
        : tempRoll < 0.36 + bulgeBias * 0.12
          ? 4100 + rand() * 1400
          : tempRoll < 0.66
            ? 5600 + rand() * 1900
            : tempRoll < 0.88
              ? 7800 + rand() * 4200
              : 12500 + rand() * 15500;

    const [sr, sg, sb] = kelvinToStarRgb(tempK);
    const magRoll = rand();
    const baseLum =
      (magRoll > 0.96 ? 0.76 + rand() * 0.26 : 0.24 + Math.pow(magRoll, 1.5) * 0.48) *
      (inMilkyWay ? 0.62 + 0.68 * smoothstep(0.28, 0.76, cloudMod) : 0.85);

    // Wavelength-dependent dust extinction on deep stars behind the Great Rift
    const extR = Math.exp(-0.95 * dustTau);
    const extG = Math.exp(-1.55 * dustTau);
    const extB = Math.exp(-2.25 * dustTau);

    deepCol[i * 3] = sr * baseLum * extR;
    deepCol[i * 3 + 1] = sg * baseLum * extG;
    deepCol[i * 3 + 2] = sb * baseLum * extB;

    deepSize[i] = magRoll > 0.965 ? 2.1 + rand() * 1.1 : 0.85 + Math.pow(rand(), 1.8) * 1.15;
    deepPhase[i] = rand() * Math.PI * 2;
  }

  const deepStarsGeometry = new THREE.BufferGeometry();
  deepStarsGeometry.setAttribute('position', new THREE.BufferAttribute(deepPos, 3));
  deepStarsGeometry.setAttribute('aColor', new THREE.BufferAttribute(deepCol, 3));
  deepStarsGeometry.setAttribute('aSize', new THREE.BufferAttribute(deepSize, 1));
  deepStarsGeometry.setAttribute('aPhase', new THREE.BufferAttribute(deepPhase, 1));

  const deepStarsMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: initialDpr },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aPhase;
      uniform float uTime;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vTwinkle;
      void main() {
        vColor = aColor;
        vTwinkle = 0.88 + 0.12 * sin(uTime * 0.95 + aPhase);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        float dist = max(60.0, -mvPos.z);
        gl_PointSize = clamp(aSize * uPixelRatio * (255.0 / dist), 0.95, 5.2);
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
        float core = exp(-d * d * 7.2);
        float halo = pow(1.0 - d, 2.2) * 0.28;
        vec3 col = mix(vColor, vec3(1.0), core * 0.32);
        gl_FragColor = vec4(col, clamp((core + halo) * vTwinkle, 0.0, 1.0));
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthTest: true,
    depthWrite: false,
    fog: false,
  });

  // ============================================================================
  // Pre-generate 14 Open Star Cluster Centers (shared by Layer 3 cocoons & Layer 4 stars)
  // ============================================================================
  interface OpenClusterSpec {
    center: THREE.Vector3;
    coreRadius: number;
    starCount: number;
    isYoungOb: boolean;
  }

  const openClusters: OpenClusterSpec[] = [];
  const clusterVec = new THREE.Vector3();
  for (let c = 0; c < 14; c++) {
    const isYoungOb = c < 8;
    // Distribute along galactic band and mid-latitudes (like Pleiades at b=-24°, Double Cluster at b=-3°)
    const lon = (c / 14) * Math.PI * 2 + (rand() - 0.5) * 0.36;
    const sinLat = isYoungOb
      ? (rand() - 0.5) * 0.34
      : (rand() - 0.5) * 0.62;
    const cosLat = Math.sqrt(Math.max(0, 1 - sinLat * sinLat));
    const dist = 88 + rand() * 102;
    galacticToLocal(cosLat * Math.cos(lon), sinLat, cosLat * Math.sin(lon), dist, clusterVec);
    openClusters.push({
      center: clusterVec.clone(),
      coreRadius: isYoungOb ? 2.1 + rand() * 1.7 : 2.6 + rand() * 2.1,
      starCount: isYoungOb ? 38 + Math.floor(rand() * 16) : 32 + Math.floor(rand() * 14),
      isYoungOb,
    });
  }

  // ============================================================================
  // LAYER 3: 3D Volumetric Interstellar Dust & Nebula Cloud Sheets (r = 126..222)
  // ============================================================================
  interface CloudSheetSpec {
    pos: [number, number, number];
    size: number;
    rotation: number;
    color: [number, number, number];
    seed: [number, number, number];
    kind: number; // 0 = luminous H-II/reflection wisp, 1 = dark molecular dust cloud, 2 = Pleiades cluster cocoon
    opacity: number;
  }

  const cloudSpecs: CloudSheetSpec[] = [];

  // 3A. Dark Absorbing Molecular Dust Clouds & Bok Globules along the Great Rift (64 sheets)
  for (let i = 0; i < 64; i++) {
    const lon = rand() * Math.PI * 2;
    const sinLat = (rand() - 0.5) * 0.14;
    const cosLat = Math.sqrt(Math.max(0, 1 - sinLat * sinLat));
    const radius = 132 + rand() * 84;
    galacticToLocal(cosLat * Math.cos(lon), sinLat, cosLat * Math.sin(lon), radius, tmpVec);

    const nearCore = Math.max(0, Math.cos(lon));
    // Warm amber-bronze or cool silver starlight rim scattering tint
    const rimColor: [number, number, number] =
      rand() < 0.58 + nearCore * 0.25
        ? [0.026 + nearCore * 0.016, 0.017 + nearCore * 0.01, 0.01]
        : [0.012, 0.02, 0.034];

    cloudSpecs.push({
      pos: [tmpVec.x, tmpVec.y, tmpVec.z],
      size: 24 + rand() * 36,
      rotation: rand() * Math.PI * 2,
      color: rimColor,
      seed: [rand() * 31.7, rand() * 31.7, rand() * 31.7],
      kind: 1.0,
      opacity: 0.22 + rand() * 0.22,
    });
  }

  // 3B. Luminous H-II Emission & Galactic Reflection Nebula Filaments (84 sheets)
  const luminousNebulaPalette: Array<{ col: [number, number, number]; weight: number }> = [
    { col: [0.016, 0.044, 0.082], weight: 0.34 }, // Sapphire Reflection Dust (NGC 7023 / Witch Head)
    { col: [0.012, 0.056, 0.068], weight: 0.24 }, // O-III Teal-Cyan Ionization Veil (Veil / Carina)
    { col: [0.062, 0.015, 0.029], weight: 0.22 }, // H-Alpha Rose-Crimson Emission (Lagoon / Orion)
    { col: [0.052, 0.037, 0.019], weight: 0.2 }, // Rho Ophiuchi Warm Golden Proto-Stellar Dust
  ];

  for (let i = 0; i < 84; i++) {
    const lon = rand() * Math.PI * 2;
    const signedPow = (rand() < 0.5 ? -1 : 1) * Math.pow(rand(), 1.85);
    const sinLat = Math.sin(signedPow * 0.26);
    const cosLat = Math.sqrt(Math.max(0, 1 - sinLat * sinLat));
    const radius = 128 + rand() * 92;
    galacticToLocal(cosLat * Math.cos(lon), sinLat, cosLat * Math.sin(lon), radius, tmpVec);

    let pick = rand();
    let chosen = luminousNebulaPalette[0].col;
    for (const entry of luminousNebulaPalette) {
      if (pick <= entry.weight) {
        chosen = entry.col;
        break;
      }
      pick -= entry.weight;
    }

    cloudSpecs.push({
      pos: [tmpVec.x, tmpVec.y, tmpVec.z],
      size: 22 + rand() * 40,
      rotation: rand() * Math.PI * 2,
      color: chosen,
      seed: [rand() * 47.3, rand() * 47.3, rand() * 47.3],
      kind: 0.0,
      opacity: 0.32 + rand() * 0.34,
    });
  }

  // 3C. Pleiades / Merope-Style Striated Reflection Nebulosity Cocoons around Young OB Clusters (8 sheets)
  for (const cluster of openClusters) {
    if (!cluster.isYoungOb) continue;
    // Place reflection sheet slightly behind cluster center so cluster stars gleam crisp in front
    tmpVec.copy(cluster.center).multiplyScalar(1.04);
    cloudSpecs.push({
      pos: [tmpVec.x, tmpVec.y, tmpVec.z],
      size: cluster.coreRadius * 5.4,
      rotation: rand() * Math.PI * 2,
      color: [0.024, 0.064, 0.115],
      seed: [rand() * 23.1, rand() * 23.1, rand() * 23.1],
      kind: 2.0,
      opacity: 0.48 + rand() * 0.18,
    });
  }

  // Sort cloud sheets back-to-front by radial distance so overlapping dark/bright sheets layer cleanly
  cloudSpecs.sort((a, b) => {
    const da = a.pos[0] * a.pos[0] + a.pos[1] * a.pos[1] + a.pos[2] * a.pos[2];
    const db = b.pos[0] * b.pos[0] + b.pos[1] * b.pos[1] + b.pos[2] * b.pos[2];
    return db - da;
  });

  const quadCount = cloudSpecs.length;
  const quadVertCount = quadCount * 4;
  const nebQuadPos = new Float32Array(quadVertCount * 3);
  const nebQuadCorner = new Float32Array(quadVertCount * 2);
  const nebQuadSize = new Float32Array(quadVertCount);
  const nebQuadRot = new Float32Array(quadVertCount);
  const nebQuadCol = new Float32Array(quadVertCount * 3);
  const nebQuadSeed = new Float32Array(quadVertCount * 3);
  const nebQuadKind = new Float32Array(quadVertCount);
  const nebQuadOpacity = new Float32Array(quadVertCount);
  const nebQuadIndices = new Uint16Array(quadCount * 6);

  const cornerOffsets: Array<[number, number]> = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];

  for (let i = 0; i < quadCount; i++) {
    const spec = cloudSpecs[i];
    const baseV = i * 4;
    for (let k = 0; k < 4; k++) {
      const vi = baseV + k;
      nebQuadPos[vi * 3] = spec.pos[0];
      nebQuadPos[vi * 3 + 1] = spec.pos[1];
      nebQuadPos[vi * 3 + 2] = spec.pos[2];
      nebQuadCorner[vi * 2] = cornerOffsets[k][0];
      nebQuadCorner[vi * 2 + 1] = cornerOffsets[k][1];
      nebQuadSize[vi] = spec.size;
      nebQuadRot[vi] = spec.rotation;
      nebQuadCol[vi * 3] = spec.color[0];
      nebQuadCol[vi * 3 + 1] = spec.color[1];
      nebQuadCol[vi * 3 + 2] = spec.color[2];
      nebQuadSeed[vi * 3] = spec.seed[0];
      nebQuadSeed[vi * 3 + 1] = spec.seed[1];
      nebQuadSeed[vi * 3 + 2] = spec.seed[2];
      nebQuadKind[vi] = spec.kind;
      nebQuadOpacity[vi] = spec.opacity;
    }
    const baseI = i * 6;
    nebQuadIndices[baseI] = baseV;
    nebQuadIndices[baseI + 1] = baseV + 1;
    nebQuadIndices[baseI + 2] = baseV + 2;
    nebQuadIndices[baseI + 3] = baseV;
    nebQuadIndices[baseI + 4] = baseV + 2;
    nebQuadIndices[baseI + 5] = baseV + 3;
  }

  const volumetricNebulaGeometry = new THREE.BufferGeometry();
  volumetricNebulaGeometry.setAttribute('position', new THREE.BufferAttribute(nebQuadPos, 3));
  volumetricNebulaGeometry.setAttribute('aCorner', new THREE.BufferAttribute(nebQuadCorner, 2));
  volumetricNebulaGeometry.setAttribute('aCloudSize', new THREE.BufferAttribute(nebQuadSize, 1));
  volumetricNebulaGeometry.setAttribute('aRotation', new THREE.BufferAttribute(nebQuadRot, 1));
  volumetricNebulaGeometry.setAttribute('aColor', new THREE.BufferAttribute(nebQuadCol, 3));
  volumetricNebulaGeometry.setAttribute('aSeed', new THREE.BufferAttribute(nebQuadSeed, 3));
  volumetricNebulaGeometry.setAttribute('aCloudKind', new THREE.BufferAttribute(nebQuadKind, 1));
  volumetricNebulaGeometry.setAttribute('aOpacity', new THREE.BufferAttribute(nebQuadOpacity, 1));
  volumetricNebulaGeometry.setIndex(new THREE.BufferAttribute(nebQuadIndices, 1));
  volumetricNebulaGeometry.computeBoundingSphere();

  const volumetricNebulaMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: `
      attribute vec2 aCorner;
      attribute float aCloudSize;
      attribute float aRotation;
      attribute vec3 aColor;
      attribute vec3 aSeed;
      attribute float aCloudKind;
      attribute float aOpacity;
      varying vec2 vCorner;
      varying vec3 vColor;
      varying vec3 vSeed;
      varying float vCloudKind;
      varying float vOpacity;
      void main() {
        vCorner = aCorner;
        vColor = aColor;
        vSeed = aSeed;
        vCloudKind = aCloudKind;
        vOpacity = aOpacity;
        vec4 mvCenter = modelViewMatrix * vec4(position, 1.0);
        float c = cos(aRotation);
        float s = sin(aRotation);
        vec2 rotated = mat2(c, -s, s, c) * aCorner;
        mvCenter.xy += rotated * aCloudSize;
        gl_Position = projectionMatrix * mvCenter;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vCorner;
      varying vec3 vColor;
      varying vec3 vSeed;
      varying float vCloudKind;
      varying float vOpacity;
      ${MW_NOISE_GLSL}

      void main() {
        float r2 = dot(vCorner, vCorner);
        if (r2 > 1.0) discard;
        float r = sqrt(r2);
        float radialFalloff = pow(1.0 - smoothstep(0.08, 1.0, r), 1.85);

        vec3 p = vec3(vCorner * vec2(1.85, 2.75), uTime * 0.015) + vSeed;
        vec3 warp = vec3(
          mwFbm4(p * 0.95 + vec3(2.1, -1.4, 0.7)),
          mwFbm4(p * 0.95 + vec3(-3.2, 2.5, -1.1)),
          0.0
        );
        float fbmVal = mwFbm4(p * 1.45 + (warp - 0.5) * 1.65);
        float ridgeVal = mwRidged4(p * 1.62 + (warp - 0.5) * 1.35);

        if (vCloudKind > 0.5 && vCloudKind < 1.5) {
          // Dark Molecular Dust / Bok Globule (Premultiplied Alpha occludes stars & galaxy behind)
          float dustShape = smoothstep(0.28, 0.78, fbmVal * 0.54 + ridgeVal * 0.62) * radialFalloff;
          float alpha = clamp(dustShape * vOpacity, 0.0, 0.45);
          float thinRim = dustShape * (1.0 - dustShape * 0.86) * radialFalloff;
          vec3 coldCore = vec3(0.0009, 0.0012, 0.0021) * alpha;
          vec3 scatterRim = vColor * thinRim * vOpacity * 0.95;
          gl_FragColor = vec4(coldCore + scatterRim, alpha);
        } else if (vCloudKind >= 1.5) {
          // Pleiades / Merope striated reflection dust filaments around young OB clusters
          float striation = mwRidged4(vec3(vCorner.x * 4.3, vCorner.y * 1.55, uTime * 0.012) + vSeed);
          float wisp = smoothstep(0.22, 0.86, fbmVal * 0.56 + striation * 0.54) * radialFalloff;
          gl_FragColor = vec4(vColor * wisp * vOpacity, 0.0);
        } else {
          // Luminous H-II Emission & Reflection Nebula Filaments
          float wisp = smoothstep(0.30, 0.85, fbmVal * 0.62 + ridgeVal * 0.48) * radialFalloff;
          float ionizationFront = pow(max(0.0, ridgeVal * radialFalloff), 2.5) * 0.45;
          gl_FragColor = vec4(vColor * (wisp + ionizationFront) * vOpacity, 0.0);
        }
      }
    `,
    side: THREE.DoubleSide,
    transparent: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
    depthTest: true,
    depthWrite: false,
    fog: false,
  });

  // ============================================================================
  // LAYER 4: Foreground/Midground Parallax Stars, 14 Open Clusters & Diffraction Spikes
  // ============================================================================
  const clusterStarTotal = openClusters.reduce((acc, c) => acc + c.starCount, 0);
  const fieldStarCount = 3250;
  const fgStarCount = clusterStarTotal + fieldStarCount;

  const fgPos = new Float32Array(fgStarCount * 3);
  const fgCol = new Float32Array(fgStarCount * 3);
  const fgSize = new Float32Array(fgStarCount);
  const fgPhase = new Float32Array(fgStarCount);
  const fgTwinkleSpeed = new Float32Array(fgStarCount);
  const fgSpike = new Float32Array(fgStarCount);

  let cursor = 0;

  // 4A. Populate 14 Plummer-profile Open Star Clusters (Pleiades, Double Cluster, Jewel Box style)
  for (const cluster of openClusters) {
    for (let s = 0; s < cluster.starCount; s++) {
      // Astrophysical Plummer radial profile: r = a / sqrt(u^(-2/3) - 1)
      const u = 0.045 + rand() * 0.875;
      const rPlummer = cluster.coreRadius / Math.sqrt(Math.pow(u, -2 / 3) - 1);
      const phi = rand() * Math.PI * 2;
      const cosTheta = rand() * 2 - 1;
      const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));

      fgPos[cursor * 3] = cluster.center.x + rPlummer * sinTheta * Math.cos(phi);
      fgPos[cursor * 3 + 1] = cluster.center.y + rPlummer * cosTheta;
      fgPos[cursor * 3 + 2] = cluster.center.z + rPlummer * sinTheta * Math.sin(phi);

      const isClusterLeader = s < 3;
      let tempK: number;
      if (cluster.isYoungOb) {
        // Hot blue-white OB/A main-sequence stars (9,500 K -> 26,000 K)
        tempK = isClusterLeader ? 14500 + rand() * 11500 : 8800 + rand() * 12000;
      } else {
        // Evolved cluster: 1-2 red/golden K/M giants in core + F/G/A turnoff stars
        tempK = s === 0 ? 3200 + rand() * 950 : 5400 + rand() * 5200;
      }

      const [sr, sg, sb] = kelvinToStarRgb(tempK);
      const lum = isClusterLeader ? 1.08 + rand() * 0.22 : 0.56 + Math.pow(rand(), 1.3) * 0.44;
      fgCol[cursor * 3] = sr * lum;
      fgCol[cursor * 3 + 1] = sg * lum;
      fgCol[cursor * 3 + 2] = sb * lum;

      if (isClusterLeader) {
        fgSize[cursor] = 10.5 + rand() * 4.5;
        fgSpike[cursor] = 0.65 + rand() * 0.35;
      } else {
        fgSize[cursor] = 1.45 + Math.pow(rand(), 1.6) * 2.15;
        fgSpike[cursor] = 0.0;
      }
      fgPhase[cursor] = rand() * Math.PI * 2;
      fgTwinkleSpeed[cursor] = 0.8 + rand() * 1.7;
      cursor++;
    }
  }

  // 4B. Populate Foreground/Midground 3D Parallax Field Stars & 1st-Magnitude Navigational Beacons
  for (let i = 0; i < fieldStarCount; i++) {
    const inGalacticPlane = rand() < 0.36;
    const lon = rand() * Math.PI * 2;
    const sinLat = inGalacticPlane
      ? Math.sin((rand() < 0.5 ? -1 : 1) * Math.pow(rand(), 2.1) * 0.35)
      : rand() * 2 - 1;
    const cosLat = Math.sqrt(Math.max(0, 1 - sinLat * sinLat));
    const radius = 72 + Math.pow(rand(), 0.82) * 133;

    if (inGalacticPlane) {
      galacticToLocal(cosLat * Math.cos(lon), sinLat, cosLat * Math.sin(lon), radius, tmpVec);
    } else {
      tmpVec.set(
        cosLat * Math.cos(lon) * radius,
        sinLat * radius,
        cosLat * Math.sin(lon) * radius,
      );
    }

    fgPos[cursor * 3] = tmpVec.x;
    fgPos[cursor * 3 + 1] = tmpVec.y;
    fgPos[cursor * 3 + 2] = tmpVec.z;

    // Realistic stellar temperature mix (Betelgeuse M-giants, Aldebaran K-giants, Sun G, Vega A, Rigel B)
    const tRoll = rand();
    const tempK =
      tRoll < 0.13
        ? 2750 + rand() * 1050
        : tRoll < 0.3
          ? 3900 + rand() * 1300
          : tRoll < 0.55
            ? 5300 + rand() * 1800
            : tRoll < 0.82
              ? 7400 + rand() * 4400
              : 12500 + rand() * 16500;

    const [sr, sg, sb] = kelvinToStarRgb(tempK);

    const magRoll = rand();
    const isFirstMagBeacon = magRoll > 0.981; // ~62 1st-magnitude spiked beacons across 360° sky
    const isSecondMagBright = magRoll > 0.915;

    const lum = isFirstMagBeacon
      ? 1.12 + rand() * 0.24
      : isSecondMagBright
        ? 0.82 + rand() * 0.2
        : 0.44 + Math.pow(rand(), 1.35) * 0.4;

    fgCol[cursor * 3] = sr * lum;
    fgCol[cursor * 3 + 1] = sg * lum;
    fgCol[cursor * 3 + 2] = sb * lum;

    if (isFirstMagBeacon) {
      // Larger point sprite envelope gives 4-point spider-vane diffraction spikes room to taper cleanly
      fgSize[cursor] = 11.5 + rand() * 6.5;
      fgSpike[cursor] = 0.72 + rand() * 0.28;
    } else if (isSecondMagBright) {
      fgSize[cursor] = 2.7 + rand() * 1.6;
      fgSpike[cursor] = 0.0;
    } else {
      fgSize[cursor] = 1.15 + Math.pow(rand(), 1.65) * 1.45;
      fgSpike[cursor] = 0.0;
    }

    fgPhase[cursor] = rand() * Math.PI * 2;
    fgTwinkleSpeed[cursor] = 0.65 + rand() * 1.95;
    cursor++;
  }

  const foregroundStarsGeometry = new THREE.BufferGeometry();
  foregroundStarsGeometry.setAttribute('position', new THREE.BufferAttribute(fgPos, 3));
  foregroundStarsGeometry.setAttribute('aColor', new THREE.BufferAttribute(fgCol, 3));
  foregroundStarsGeometry.setAttribute('aSize', new THREE.BufferAttribute(fgSize, 1));
  foregroundStarsGeometry.setAttribute('aPhase', new THREE.BufferAttribute(fgPhase, 1));
  foregroundStarsGeometry.setAttribute(
    'aTwinkleSpeed',
    new THREE.BufferAttribute(fgTwinkleSpeed, 1),
  );
  foregroundStarsGeometry.setAttribute('aSpike', new THREE.BufferAttribute(fgSpike, 1));

  const foregroundStarsMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: initialDpr },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aPhase;
      attribute float aTwinkleSpeed;
      attribute float aSpike;
      uniform float uTime;
      uniform float uPixelRatio;
      varying vec3 vColor;
      varying float vTwinkle;
      varying float vSpike;
      void main() {
        vColor = aColor;
        vSpike = aSpike;
        // Multi-harmonic atmospheric/interstellar scintillation
        float s1 = sin(uTime * aTwinkleSpeed + aPhase);
        float s2 = cos(uTime * (aTwinkleSpeed * 0.63) + aPhase * 1.71);
        vTwinkle = 0.85 + 0.15 * (s1 * 0.65 + s2 * 0.35);

        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        float dist = max(22.0, -mvPos.z);
        float maxPt = aSpike > 0.05 ? 26.0 * uPixelRatio : 8.5 * uPixelRatio;
        gl_PointSize = clamp(aSize * uPixelRatio * (155.0 / dist), 1.15, maxPt);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vTwinkle;
      varying float vSpike;
      void main() {
        vec2 uv = gl_PointCoord - vec2(0.5);
        float d = length(uv) * 2.0;
        if (d > 1.0) discard;

        // Spiked beacon sprites use a wider canvas for diffraction rays while keeping a razor-sharp Airy core
        float isSpiked = step(0.05, vSpike);
        float coreFalloff = mix(9.2, 46.0, isSpiked);
        float haloRadius = mix(1.0, 0.55, isSpiked);

        float core = exp(-d * d * coreFalloff);
        float haloD = clamp(d / haloRadius, 0.0, 1.0);
        float halo = pow(1.0 - haloD, 2.45) * mix(0.42, 0.52, isSpiked);

        // 4-point spider-vane optical diffraction spikes + delicate 45-degree secondary rays
        float spikes = 0.0;
        if (vSpike > 0.05) {
          float axX = exp(-abs(uv.y) * 38.0) * pow(max(0.0, 1.0 - abs(uv.x) * 2.0), 2.15);
          float axY = exp(-abs(uv.x) * 38.0) * pow(max(0.0, 1.0 - abs(uv.y) * 2.0), 2.15);
          vec2 diag = vec2(uv.x + uv.y, uv.x - uv.y) * 0.70710678;
          float diagRays =
            (exp(-abs(diag.y) * 54.0) * pow(max(0.0, 1.0 - abs(diag.x) * 2.7), 2.8) +
             exp(-abs(diag.x) * 54.0) * pow(max(0.0, 1.0 - abs(diag.y) * 2.7), 2.8)) *
            0.26;
          spikes = (axX + axY + diagRays) * vSpike * 0.92;
        }

        float intensity = clamp((core + halo + spikes) * vTwinkle, 0.0, 1.0);
        // Incandescent white-hot stellar center transitioning to true blackbody chromatic halo & spikes
        vec3 col = mix(vColor, vec3(1.0), clamp(core * 0.72, 0.0, 0.85)) * (0.88 + core * 0.55);
        gl_FragColor = vec4(col, intensity);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthTest: true,
    depthWrite: false,
    fog: false,
  });

  // ============================================================================
  // LAYER 5: Living 3D Cosmic & Zodiacal Space-Dust Simulation (r = 25..116)
  // ============================================================================
  const dustCount = 1280;
  const dustPos = new Float32Array(dustCount * 3);
  const dustCol = new Float32Array(dustCount * 3);
  const dustSize = new Float32Array(dustCount);
  const dustPhase = new Float32Array(dustCount);
  const dustOrbitSpeed = new Float32Array(dustCount);
  const dustDriftAmp = new Float32Array(dustCount);
  const dustBokeh = new Float32Array(dustCount);

  const dustPalette: Array<[number, number, number]> = [
    [0.58, 0.46, 0.26], // Zodiacal Antique Gold Silicate
    [0.68, 0.62, 0.48], // Solar Champagne Micron Grain
    [0.34, 0.58, 0.82], // Ice-Crystal Sapphire Mote
    [0.52, 0.66, 0.78], // Cool Interstellar Silver-Slate
  ];

  for (let i = 0; i < dustCount; i++) {
    const isZodiacalBelt = rand() < 0.56;
    const theta = rand() * Math.PI * 2;
    let x: number;
    let y: number;
    let z: number;
    let rWorld: number;

    if (isZodiacalBelt) {
      // Flaring interplanetary zodiacal dust torus around the outer Astrolabe (r = 25.5..78)
      rWorld = 25.5 + Math.pow(rand(), 1.15) * 52.5;
      const verticalSigma = (2.4 + rWorld * 0.17) * (rand() - 0.5) * (rand() + 0.35);
      x = Math.cos(theta) * rWorld;
      y = verticalSigma;
      z = Math.sin(theta) * rWorld;
    } else {
      // Full 3D ambient cosmic dust volume suspended around the camera orbit envelope (r = 29..116)
      rWorld = 29 + Math.pow(rand(), 0.95) * 87;
      const sinLat = rand() * 2 - 1;
      const cosLat = Math.sqrt(Math.max(0, 1 - sinLat * sinLat));
      x = cosLat * Math.cos(theta) * rWorld;
      y = sinLat * rWorld;
      z = cosLat * Math.sin(theta) * rWorld;
    }

    dustPos[i * 3] = x;
    dustPos[i * 3 + 1] = y;
    dustPos[i * 3 + 2] = z;

    const isSoftBokeh = rand() < 0.14; // 14% subtle out-of-focus optical lens bokeh motes
    dustBokeh[i] = isSoftBokeh ? 1.0 : 0.0;

    const paletteIdx = isZodiacalBelt
      ? rand() < 0.68
        ? rand() < 0.55
          ? 0
          : 1
        : 3
      : Math.floor(rand() * dustPalette.length);
    const [dr, dg, db] = dustPalette[paletteIdx];
    const lum = isSoftBokeh ? 0.16 + rand() * 0.14 : 0.34 + rand() * 0.36;

    dustCol[i * 3] = dr * lum;
    dustCol[i * 3 + 1] = dg * lum;
    dustCol[i * 3 + 2] = db * lum;

    dustSize[i] = isSoftBokeh ? 4.8 + rand() * 4.6 : 1.15 + Math.pow(rand(), 1.5) * 1.85;
    dustPhase[i] = rand() * Math.PI * 2;
    // Differential Keplerian-inspired angular drift (faster closer to astrolabe, slower further out)
    dustOrbitSpeed[i] = (0.045 + rand() * 0.055) / Math.sqrt(Math.max(25, rWorld));
    dustDriftAmp[i] = 0.55 + rand() * 1.35;
  }

  const cosmicDustGeometry = new THREE.BufferGeometry();
  cosmicDustGeometry.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  cosmicDustGeometry.setAttribute('aColor', new THREE.BufferAttribute(dustCol, 3));
  cosmicDustGeometry.setAttribute('aSize', new THREE.BufferAttribute(dustSize, 1));
  cosmicDustGeometry.setAttribute('aPhase', new THREE.BufferAttribute(dustPhase, 1));
  cosmicDustGeometry.setAttribute('aOrbitSpeed', new THREE.BufferAttribute(dustOrbitSpeed, 1));
  cosmicDustGeometry.setAttribute('aDriftAmp', new THREE.BufferAttribute(dustDriftAmp, 1));
  cosmicDustGeometry.setAttribute('aBokeh', new THREE.BufferAttribute(dustBokeh, 1));

  const cosmicDustMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uPixelRatio: { value: initialDpr },
      uGalCoreDir: { value: galX.clone() },
    },
    vertexShader: `
      attribute vec3 aColor;
      attribute float aSize;
      attribute float aPhase;
      attribute float aOrbitSpeed;
      attribute float aDriftAmp;
      attribute float aBokeh;
      uniform float uTime;
      uniform float uPixelRatio;
      uniform vec3 uGalCoreDir;
      varying vec3 vColor;
      varying float vAlpha;
      varying float vBokeh;

      void main() {
        vBokeh = aBokeh;

        // Differential orbital swirl around Y + smooth 3D curl-wave turbulence
        float ang = aOrbitSpeed * uTime;
        float ca = cos(ang);
        float sa = sin(ang);
        vec3 orbited = vec3(
          position.x * ca - position.z * sa,
          position.y,
          position.x * sa + position.z * ca
        );

        vec3 curlDrift = vec3(
          sin(uTime * 0.19 + aPhase) * cos(orbited.y * 0.08 + uTime * 0.11),
          sin(uTime * 0.14 + aPhase * 1.37) * 0.85,
          cos(uTime * 0.17 + aPhase * 0.83) * sin(orbited.x * 0.08 + uTime * 0.13)
        ) * aDriftAmp;

        vec3 finalPos = orbited + curlDrift;
        float rCenter = length(finalPos);

        vec4 mvPos = modelViewMatrix * vec4(finalPos, 1.0);
        float viewDist = max(1.0, -mvPos.z);

        // Keep inner Astrolabe dial (r < 23.5) 100% clear & smoothly fade near camera lens
        float innerSanctuary = smoothstep(23.5, 29.5, rCenter);
        float nearLensFade = smoothstep(3.8, 14.5, viewDist);
        float farEnvelopeFade = 1.0 - smoothstep(95.0, 128.0, viewDist);

        // Mie forward-scattering glint when viewing toward Galactic Core or oblique grazing angles
        vec3 worldPos = (modelMatrix * vec4(finalPos, 1.0)).xyz;
        vec3 viewRay = normalize(worldPos - cameraPosition);
        float mieForward = 0.72 + 0.48 * pow(max(0.0, dot(viewRay, uGalCoreDir)), 3.0);
        float shimmer = 0.76 + 0.24 * sin(uTime * 1.15 + aPhase * 2.1);

        vColor = aColor * mieForward;
        vAlpha = innerSanctuary * nearLensFade * farEnvelopeFade * shimmer;

        float maxPt = aBokeh > 0.5 ? 18.0 * uPixelRatio : 5.5 * uPixelRatio;
        gl_PointSize = clamp(aSize * uPixelRatio * (52.0 / viewDist), 0.95, maxPt);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      varying float vBokeh;

      void main() {
        if (vAlpha <= 0.004) discard;
        vec2 uv = gl_PointCoord - vec2(0.5);
        float d = length(uv) * 2.0;
        if (d > 1.0) discard;

        float shape;
        if (vBokeh > 0.5) {
          // Soft out-of-focus telescope bokeh disc with subtle Airy rim
          float disc = smoothstep(1.0, 0.72, d);
          float rim = 0.66 + 0.34 * smoothstep(0.32, 0.82, d);
          shape = disc * rim * 0.22;
        } else {
          // Crisp glinting micro-silicate / ice grain
          shape = exp(-d * d * 6.8) * 0.72 + pow(1.0 - d, 2.2) * 0.26;
        }

        gl_FragColor = vec4(vColor, clamp(shape * vAlpha, 0.0, 1.0));
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthTest: true,
    depthWrite: false,
    fog: false,
  });

  return {
    milkyWayDomeGeometry,
    milkyWayDomeMaterial,
    deepStarsGeometry,
    deepStarsMaterial,
    volumetricNebulaGeometry,
    volumetricNebulaMaterial,
    foregroundStarsGeometry,
    foregroundStarsMaterial,
    cosmicDustGeometry,
    cosmicDustMaterial,
    update: (elapsedTime: number, pixelRatio: number) => {
      deepStarsMaterial.uniforms.uTime.value = elapsedTime;
      deepStarsMaterial.uniforms.uPixelRatio.value = pixelRatio;
      volumetricNebulaMaterial.uniforms.uTime.value = elapsedTime;
      foregroundStarsMaterial.uniforms.uTime.value = elapsedTime;
      foregroundStarsMaterial.uniforms.uPixelRatio.value = pixelRatio;
      cosmicDustMaterial.uniforms.uTime.value = elapsedTime;
      cosmicDustMaterial.uniforms.uPixelRatio.value = pixelRatio;
    },
    dispose: () => {
      milkyWayDomeGeometry.dispose();
      milkyWayDomeMaterial.dispose();
      deepStarsGeometry.dispose();
      deepStarsMaterial.dispose();
      volumetricNebulaGeometry.dispose();
      volumetricNebulaMaterial.dispose();
      foregroundStarsGeometry.dispose();
      foregroundStarsMaterial.dispose();
      cosmicDustGeometry.dispose();
      cosmicDustMaterial.dispose();
    },
  };
}
