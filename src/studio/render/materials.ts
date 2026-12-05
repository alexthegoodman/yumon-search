import * as THREE from "three";

// Keep in sync with yumon-pet scripts/gherkin/asset_3d_ir.mjs (COLORS, FINISHES).
export const COLORS: Record<string, string> = {
  white: "#f2f2ee", ivory: "#efe8d6", cream: "#e8dcb8", sand: "#d8c39a", peach: "#f0c0a0",
  tan: "#c09a6b", oak: "#b07a45", walnut: "#6b4428", brown: "#7a4a2a", rust: "#9a4a26",
  charcoal: "#2b2b2e", black: "#141416", slate: "#4a5563", grey: "#8a8d93", silver: "#c4c8cc",
  gold: "#d4a72c", brass: "#b89545", copper: "#c0703a", crimson: "#a8202f", red: "#d63a2f",
  orange: "#e8772e", amber: "#f0a020", yellow: "#f2d03b", lime: "#9ccf3a", green: "#3f9a4a",
  sage: "#8fa98a", olive: "#6b7a3a", forest: "#2f5a36", teal: "#2a8c8c", cyan: "#3cc8e0",
  sky: "#7db8e8", cobalt: "#2f5fd0", navy: "#1f2d5a", purple: "#7a3fb0", violet: "#a07ae0",
  pink: "#ec8fb8", rose: "#d0607a",
};

export interface FinishDef {
  roughness: number;
  metalness: number;
  transmission?: number;
  emissive?: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  ior?: number;
}

export const FINISHES: Record<string, FinishDef> = {
  matte: { roughness: 0.9, metalness: 0 },
  satin: { roughness: 0.55, metalness: 0 },
  glossy: { roughness: 0.18, metalness: 0, clearcoat: 0.5, clearcoatRoughness: 0.1 },
  metallic: { roughness: 0.36, metalness: 0.9 },
  polished: { roughness: 0.12, metalness: 1, clearcoat: 0.25, clearcoatRoughness: 0.08 },
  glassy: { roughness: 0.08, metalness: 0, transmission: 0.72, clearcoat: 1, clearcoatRoughness: 0.05, ior: 1.5 },
  glowing: { roughness: 0.45, metalness: 0, emissive: 1.45 },
  wooden: { roughness: 0.72, metalness: 0 },
  stone: { roughness: 0.94, metalness: 0 },
};

export const LIGHTS: Record<string, [number, number, number, string, number][]> = {
  "three-point studio": [[3, 4, 3, "#ffffff", 2], [-3, 2, 2, "#c8d4ff", 0.8], [0, 3, -3, "#ffffff", 1]],
  "soft daylight": [[2, 5, 2, "#fff6e8", 1.6], [-2, 3, 2, "#e8f0ff", 0.8]],
  "warm rim": [[-3, 3, -2, "#ffb066", 2], [3, 1.5, 2, "#ffd9a8", 1]],
  "cool night": [[2, 4, 2, "#9fb8ff", 1.2], [-3, 2, -2, "#5a6cff", 0.8]],
};

interface TextureBundle {
  map?: THREE.CanvasTexture;
  bumpMap?: THREE.CanvasTexture;
  roughnessMap?: THREE.CanvasTexture;
  emissiveMap?: THREE.CanvasTexture;
  bumpScale: number;
}

const TEX_SIZE = 192;
const textureCache = new Map<string, TextureBundle>();

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRng(seed: number) {
  let a = seed || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Tileable 2D value noise grid for fast procedural textures. */
function makeNoise2D(seed: number, grid = 32) {
  const rng = makeRng(seed);
  const g = new Float32Array(grid * grid);
  for (let i = 0; i < g.length; i++) g[i] = rng();
  return (u: number, v: number): number => {
    const x = ((u % 1) + 1) % 1 * grid;
    const y = ((v % 1) + 1) % 1 * grid;
    const x0 = Math.floor(x) % grid;
    const y0 = Math.floor(y) % grid;
    const x1 = (x0 + 1) % grid;
    const y1 = (y0 + 1) % grid;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const n00 = g[y0 * grid + x0];
    const n10 = g[y0 * grid + x1];
    const n01 = g[y1 * grid + x0];
    const n11 = g[y1 * grid + x1];
    return (n00 * (1 - sx) + n10 * sx) * (1 - sy) + (n01 * (1 - sx) + n11 * sx) * sy;
  };
}

function fbm(n1: (u: number, v: number) => number, n2: (u: number, v: number) => number, u: number, v: number): number {
  return 0.65 * n1(u, v) + 0.35 * n2(u * 2, v * 2);
}

function toCanvasTexture(data: Uint8ClampedArray, size: number, srgb: boolean): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = new ImageData(new Uint8ClampedArray(data), size, size);
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

function buildTextures(finish: string, colorName: string, baseColor: THREE.Color): TextureBundle {
  if (typeof document === "undefined") return { bumpScale: 0 };
  const key = `${finish}:${colorName}`;
  const cached = textureCache.get(key);
  if (cached) return cached;

  const S = TEX_SIZE;
  const n = S * S * 4;
  const albedo = new Uint8ClampedArray(n);
  const bump = new Uint8ClampedArray(n);
  const rough = new Uint8ClampedArray(n);
  const emissive = finish === "glowing" ? new Uint8ClampedArray(n) : null;

  const seed = hashSeed(key);
  const nCoarse = makeNoise2D(seed, 16);
  const nMid = makeNoise2D(seed ^ 0x9e3779b9, 32);
  const nFine = makeNoise2D(seed ^ 0x85ebca6b, 64);

  const r0 = baseColor.r * 255;
  const g0 = baseColor.g * 255;
  const b0 = baseColor.b * 255;

  const isWoodColor = colorName === "oak" || colorName === "walnut";
  const mode =
    finish === "wooden" || (isWoodColor && (finish === "matte" || finish === "satin")) ? "wood"
    : finish === "stone" ? "stone"
    : colorName === "rust" && (finish === "metallic" || finish === "matte") ? "rust"
    : finish === "metallic" || finish === "polished" ? "metal"
    : finish === "glowing" ? "glow"
    : finish === "glassy" ? "glass"
    : "grain";

  const baseRough = (FINISHES[finish] ?? FINISHES.satin).roughness;
  let bumpScale = 0.008;

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const idx = (y * S + x) * 4;
      let shade = 1;
      let h = 0.5;
      let rVal = baseRough;

      if (mode === "wood") {
        // Longitudinal wood grain with subtle ring distortion.
        const warp = fbm(nCoarse, nMid, u * 0.5, v * 2) * 0.35;
        const ring = Math.sin((u * 10 + warp * 8) * Math.PI * 2) * 0.5 + 0.5;
        const pore = nFine(u * 4, v * 0.4);
        const grain = ring * 0.65 + pore * 0.35;
        shade = 0.82 + grain * 0.3;
        h = 0.3 + grain * 0.55;
        rVal = Math.min(1, Math.max(0.35, baseRough + (0.5 - grain) * 0.22));
        bumpScale = 0.015;
      } else if (mode === "stone") {
        const m1 = fbm(nCoarse, nMid, u, v);
        const speck = nFine(u * 2, v * 2);
        const pit = speck < 0.22 ? 0.72 : speck > 0.84 ? 1.12 : 0.94 + m1 * 0.14;
        shade = pit * (0.9 + m1 * 0.18);
        h = m1 * 0.6 + speck * 0.4;
        rVal = Math.min(1, Math.max(0.7, baseRough + (0.5 - h) * 0.18));
        bumpScale = 0.025;
      } else if (mode === "rust") {
        const patch = fbm(nCoarse, nMid, u, v);
        const pit = nFine(u * 2, v * 2);
        shade = 0.75 + patch * 0.45;
        h = patch * 0.5 + pit * 0.5;
        rVal = Math.min(1, Math.max(0.4, 0.55 + (1 - patch) * 0.4));
        bumpScale = 0.02;
      } else if (mode === "metal") {
        // Directional brushed streaks along u.
        const streak = nFine(u * 0.25, v * 3.5);
        const broad = nCoarse(u, v);
        const amp = finish === "polished" ? 0.04 : 0.09;
        shade = 1 - amp * 0.5 + (streak * 0.7 + broad * 0.3) * amp;
        h = 0.4 + streak * 0.35;
        rVal = Math.min(1, Math.max(0.05, baseRough + (streak - 0.5) * (finish === "polished" ? 0.06 : 0.16)));
        bumpScale = finish === "polished" ? 0.002 : 0.006;
      } else if (mode === "glow") {
        const pulse = fbm(nCoarse, nMid, u, v);
        shade = 0.88 + pulse * 0.24;
        h = 0.5 + (pulse - 0.5) * 0.2;
        rVal = baseRough;
        bumpScale = 0.004;
        if (emissive) {
          const e = clampByte((0.72 + pulse * 0.28) * 255);
          emissive[idx] = clampByte(r0 * (e / 255));
          emissive[idx + 1] = clampByte(g0 * (e / 255));
          emissive[idx + 2] = clampByte(b0 * (e / 255));
          emissive[idx + 3] = 255;
        }
      } else if (mode === "glass") {
        const ripple = nCoarse(u, v);
        shade = 0.96 + ripple * 0.06;
        h = 0.48 + ripple * 0.04;
        rVal = Math.max(0.03, baseRough + (ripple - 0.5) * 0.04);
        bumpScale = 0.002;
      } else {
        // Matte / satin / glossy tactile micro-grain.
        const micro = nFine(u * 2, v * 2);
        const broad = nCoarse(u, v);
        const amp = finish === "glossy" ? 0.03 : finish === "satin" ? 0.06 : 0.1;
        shade = 1 - amp * 0.5 + (micro * 0.6 + broad * 0.4) * amp;
        h = 0.4 + micro * 0.3;
        rVal = Math.min(1, Math.max(0.08, baseRough + (micro - 0.5) * 0.1));
        bumpScale = finish === "glossy" ? 0.0015 : finish === "satin" ? 0.004 : 0.008;
      }

      albedo[idx] = clampByte(r0 * shade);
      albedo[idx + 1] = clampByte(g0 * shade);
      albedo[idx + 2] = clampByte(b0 * shade);
      albedo[idx + 3] = 255;

      const bByte = clampByte(h * 255);
      bump[idx] = bByte;
      bump[idx + 1] = bByte;
      bump[idx + 2] = bByte;
      bump[idx + 3] = 255;

      const rByte = clampByte(rVal * 255);
      rough[idx] = rByte;
      rough[idx + 1] = rByte;
      rough[idx + 2] = rByte;
      rough[idx + 3] = 255;
    }
  }

  const bundle: TextureBundle = {
    map: toCanvasTexture(albedo, S, true),
    bumpMap: toCanvasTexture(bump, S, false),
    roughnessMap: toCanvasTexture(rough, S, false),
    emissiveMap: emissive ? toCanvasTexture(emissive, S, true) : undefined,
    bumpScale,
  };
  textureCache.set(key, bundle);
  return bundle;
}

export interface MaterialBank {
  get(slot: string, flat?: boolean): THREE.MeshPhysicalMaterial;
  /** Secondary material for recessed panes, rubber tires, metal rims, etc. */
  sub(slot: string, role: "dark" | "glass" | "metal" | "glow" | "paper"): THREE.MeshPhysicalMaterial;
  dispose(): void;
}

export function createMaterialBank(
  mats: Record<string, { finish: string; color: string }>,
  doubleSided: boolean,
): MaterialBank {
  const cache = new Map<string, THREE.MeshPhysicalMaterial>();
  const subCache = new Map<string, THREE.MeshPhysicalMaterial>();

  const resolve = (slot: string) => mats[slot] ?? mats.primary ?? Object.values(mats)[0];

  const get = (slot: string, flat = false): THREE.MeshPhysicalMaterial => {
    const m = resolve(slot);
    const finish = m?.finish ?? "satin";
    const colorName = m?.color ?? "default";
    const key = `${finish}:${colorName}:${doubleSided ? "ds" : "ss"}:${flat ? "flat" : "smooth"}`;
    let mat = cache.get(key);
    if (!mat) {
      const f = FINISHES[finish] ?? FINISHES.satin;
      const color = new THREE.Color(COLORS[colorName] ?? "#b8b2a6");
      const tex = buildTextures(finish, colorName, color);
      // When a map is present, set material.color to white so the texture carries the exact hue & variation.
      mat = new THREE.MeshPhysicalMaterial({
        color: tex.map ? new THREE.Color("#ffffff") : color,
        map: tex.map ?? null,
        bumpMap: tex.bumpMap ?? null,
        bumpScale: tex.bumpScale,
        roughnessMap: tex.roughnessMap ?? null,
        roughness: tex.roughnessMap ? 1 : f.roughness,
        metalness: f.metalness,
        transmission: f.transmission ?? 0,
        thickness: f.transmission ? 0.35 : 0,
        ior: f.ior ?? 1.5,
        clearcoat: f.clearcoat ?? 0,
        clearcoatRoughness: f.clearcoatRoughness ?? 0.1,
        flatShading: flat,
        side: doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      });
      if (f.emissive) {
        mat.emissive = tex.emissiveMap ? new THREE.Color("#ffffff") : color;
        mat.emissiveMap = tex.emissiveMap ?? null;
        mat.emissiveIntensity = f.emissive;
      }
      cache.set(key, mat);
    }
    return mat;
  };

  const sub = (slot: string, role: "dark" | "glass" | "metal" | "glow" | "paper"): THREE.MeshPhysicalMaterial => {
    const m = resolve(slot);
    const key = `${role}:${m?.color ?? "default"}:${doubleSided ? "ds" : "ss"}`;
    let mat = subCache.get(key);
    if (!mat) {
      const baseHex = COLORS[m?.color ?? ""] ?? "#b8b2a6";
      const base = new THREE.Color(baseHex);
      const side = doubleSided ? THREE.DoubleSide : THREE.FrontSide;
      if (role === "dark") {
        const c = base.clone().multiplyScalar(0.32);
        mat = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.82, metalness: 0.05, side });
      } else if (role === "paper") {
        mat = new THREE.MeshPhysicalMaterial({ color: new THREE.Color("#f4f2ec"), roughness: 0.88, metalness: 0, side });
      } else if (role === "glass") {
        mat = new THREE.MeshPhysicalMaterial({
          color: new THREE.Color("#cce2f5"),
          roughness: 0.08,
          metalness: 0.05,
          transmission: 0.65,
          clearcoat: 1,
          ior: 1.5,
          thickness: 0.15,
          side,
        });
      } else if (role === "metal") {
        mat = new THREE.MeshPhysicalMaterial({
          color: new THREE.Color("#b4bac2"),
          roughness: 0.28,
          metalness: 0.9,
          side,
        });
      } else {
        mat = new THREE.MeshPhysicalMaterial({
          color: base,
          emissive: base,
          emissiveIntensity: 1.2,
          roughness: 0.35,
          side,
        });
      }
      subCache.set(key, mat);
    }
    return mat;
  };

  const dispose = () => {
    for (const m of cache.values()) m.dispose();
    for (const m of subCache.values()) m.dispose();
    cache.clear();
    subCache.clear();
  };

  return { get, sub, dispose };
}
