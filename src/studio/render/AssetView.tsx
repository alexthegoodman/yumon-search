// asset_3d. Grammar v4 (yumon-pet scripts/gherkin/asset_3d_v4.ts, copied here as asset4.ts) has no
// numbers: "Scenario: Add the hull" names a Three.js object in the checkpoint's library (grammar.json
// `library`), "make it big and long in primary" scales it, rotation words turn it and "put it on the
// top of the deck, far left" places it against an earlier part. asset4.ts lays it out (the same code
// the importer wrote the data with); this file only builds the meshes.
//
// Grammar v3 (yumon-pet scripts/gherkin/asset_3d_ir.mjs; most v2 lines still read, not
// v2's "turn it d degrees around x"): one part
// per scenario. A part is a primitive with its local size (x = width, y = height, z = depth before
// rotation), a material slot from the Background, and a position: "place it 12 left, 3 front, 0 up"
// (center offsets, then the height of its lowest point; zero offsets left out) or "set it on the
// <side> of the <parent>, 4 right and 2 up" (centered on that face, touching it, then offset).
// Offsets are a number and a word: right/left = x, up/down = y, front/back = z. Turns rotate it about
// its own center, in order: tilt forward = +x, turn right = +y, lean left = +z. Repeats copy it (along an axis, or around the vertical axis through the
// origin), then mirrors reflect all copies through x = 0 / z = 0. v3 lengths are whole units
// (hundredths of the largest side); v2 used world units. The renderer does not care which. The
// dashed box is the Background's size, and any part reaching outside it is flagged in the list.
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { libraryOf } from "../grammar.ts";
import { type Geo, type Laid, type Library, type PartSpec, ORDINALS, applyStep, layout, lookText, newPart } from "./asset4.ts";
import { type Line, type RenderProps, cap, first, lines } from "./util.ts";

// Keep in sync with yumon-pet scripts/gherkin/asset_3d_ir.mjs (COLORS, FINISHES).
const COLORS: Record<string, string> = {
  white: "#f2f2ee", ivory: "#efe8d6", cream: "#e8dcb8", sand: "#d8c39a", peach: "#f0c0a0",
  tan: "#c09a6b", oak: "#b07a45", walnut: "#6b4428", brown: "#7a4a2a", rust: "#9a4a26",
  charcoal: "#2b2b2e", black: "#141416", slate: "#4a5563", grey: "#8a8d93", silver: "#c4c8cc",
  gold: "#d4a72c", brass: "#b89545", copper: "#c0703a", crimson: "#a8202f", red: "#d63a2f",
  orange: "#e8772e", amber: "#f0a020", yellow: "#f2d03b", lime: "#9ccf3a", green: "#3f9a4a",
  sage: "#8fa98a", olive: "#6b7a3a", forest: "#2f5a36", teal: "#2a8c8c", cyan: "#3cc8e0",
  sky: "#7db8e8", cobalt: "#2f5fd0", navy: "#1f2d5a", purple: "#7a3fb0", violet: "#a07ae0",
  pink: "#ec8fb8", rose: "#d0607a",
};
const FINISHES: Record<string, { roughness: number; metalness: number; transmission?: number; emissive?: number }> = {
  matte: { roughness: 0.9, metalness: 0 },
  satin: { roughness: 0.55, metalness: 0 },
  glossy: { roughness: 0.2, metalness: 0 },
  metallic: { roughness: 0.4, metalness: 0.9 },
  polished: { roughness: 0.12, metalness: 1 },
  glassy: { roughness: 0.1, metalness: 0, transmission: 0.7 },
  glowing: { roughness: 0.5, metalness: 0, emissive: 1.5 },
  wooden: { roughness: 0.7, metalness: 0 },
  stone: { roughness: 0.95, metalness: 0 },
};
const LIGHTS: Record<string, [number, number, number, string, number][]> = {
  "three-point studio": [[3, 4, 3, "#ffffff", 2], [-3, 2, 2, "#c8d4ff", 0.8], [0, 3, -3, "#ffffff", 1]],
  "soft daylight": [[2, 5, 2, "#fff6e8", 1.6], [-2, 3, 2, "#e8f0ff", 0.8]],
  "warm rim": [[-3, 3, -2, "#ffb066", 2], [3, 1.5, 2, "#ffd9a8", 1]],
  "cool night": [[2, 4, 2, "#9fb8ff", 1.2], [-3, 2, -2, "#5a6cff", 0.8]],
};

type V3 = [number, number, number];
export interface Part {
  name: string;
  scenario: number;
  prim: string;
  size: V3;
  slot: string;
  taper?: number;
  /** v2: the center. */
  at?: V3;
  /** v3 "place it": center x/z and the height of its lowest point. */
  place?: { x: number; z: number; base: number };
  mount?: { side: string; parent: string };
  /** v3: offset from the mounted center. */
  offset?: V3;
  turns: [string, number][];
  bevel?: number;
  hollow?: number;
  radial?: number;
  linear?: { count: number; axis: string; step: number };
  mirror: string[];
}

const n = (s: string | undefined, d = 0) => (Number.isFinite(Number(s)) ? Number(s) : d);
const AXES = ["x", "y", "z"];
const axisOf = (a: string | undefined) => (AXES.includes((a ?? "").trim().toLowerCase()) ? (a as string).trim().toLowerCase() : "y");
/** v3 direction words -> [axis index, sign]. */
const DIR: Record<string, [number, number]> = { right: [0, 1], left: [0, -1], up: [1, 1], down: [1, -1], front: [2, 1], back: [2, -1] };
/** v3 rotation keys -> [axis, slot, word that means +deg]. */
const TURN: Record<string, [string, string, string]> = { "t_.tilt": ["x", "tilt", "forward"], "t_.spin": ["y", "spin", "right"], "t_.lean": ["z", "lean", "left"] };
/** The a/adir, b/bdir, c/cdir offset pairs of a v3 line as a vector (unknown words are dropped). */
function offsetOf(s: Record<string, string>): V3 {
  const v: V3 = [0, 0, 0];
  for (const k of ["a", "b", "c"]) {
    const d = DIR[(s[`${k}dir`] ?? "").trim().toLowerCase()];
    if (d && s[k] !== undefined) v[d[0]] += d[1] * Math.abs(n(s[k]));
  }
  return v;
}

/** The spec as parts, in scenario order. Pure, so the list beside the view is exactly what was built. */
export function partsOf(ls: Line[]): Part[] {
  const parts: Part[] = [];
  const named = new Map<number, string>();
  let cur: Part | null = null;
  for (const l of ls) {
    const m = l.m;
    if (!m || l.scenario < 0) continue;
    const s = m.slots;
    if (m.key === "w.add") {
      named.set(l.scenario, s.part.trim().toLowerCase());
      continue;
    }
    if (m.key === "t_.shape") {
      cur = {
        name: named.get(l.scenario) ?? `part ${parts.length + 1}`, scenario: l.scenario, prim: s.prim.trim().toLowerCase(),
        size: [Math.max(0.01, n(s.sx, 0.5)), Math.max(0.01, n(s.sy, 0.5)), Math.max(0.01, n(s.sz, 0.5))],
        slot: s.slot.trim().toLowerCase(), turns: [], mirror: [],
      };
      parts.push(cur);
      continue;
    }
    if (!cur || cur.scenario !== l.scenario) continue;
    if (m.key === "t_.taper") cur.taper = s.pct !== undefined ? Math.max(0, n(s.pct, 100)) / 100 : Math.max(0, n(s.taper, 1));
    else if (m.key === "t_.place" && s.x !== undefined) cur.at = [n(s.x), n(s.y), n(s.z)];
    else if (/^t_\.place\d?$/.test(m.key)) {
      const o = offsetOf(s);
      cur.place = { x: o[0], z: o[2], base: Math.max(0, n(s.y)) };
    } else if (/^t_\.mount\d?$/.test(m.key)) {
      cur.mount = { side: s.side.trim().toLowerCase(), parent: s.parent.trim().toLowerCase() };
      const o = offsetOf(s);
      if (o.some((v) => v)) cur.offset = o;
    } else if (TURN[m.key]) {
      const [axis, slot, pos] = TURN[m.key];
      cur.turns.push([axis, (s[slot] ?? "").trim().toLowerCase() === pos ? Math.abs(n(s.deg)) : -Math.abs(n(s.deg))]);
    }
    else if (m.key === "t_.bevel") cur.bevel = Math.max(0, n(s.bevel));
    else if (m.key === "t_.hollow") cur.hollow = Math.max(0, n(s.wall));
    else if (m.key === "t_.radial") cur.radial = Math.max(1, Math.min(64, Math.round(n(s.count, 1))));
    else if (m.key === "t_.linear") {
      const count = Math.max(1, Math.min(64, Math.round(n(s.count, 1))));
      const d = DIR[(s.dir ?? "").trim().toLowerCase()];
      cur.linear = d ? { count, axis: AXES[d[0]], step: d[1] * Math.abs(n(s.step)) } : { count, axis: axisOf(s.axis), step: n(s.step) };
    }
    else if (m.key === "t_.mirror") cur.mirror.push(axisOf(s.axis));
  }
  return parts;
}

/** Background materials by slot. */
export function materialsOf(ls: Line[]): Record<string, { finish: string; color: string }> {
  const out: Record<string, { finish: string; color: string }> = {};
  for (const l of ls) if (l.m?.key === "g.material") out[l.m.slots.slot.trim().toLowerCase()] = { finish: l.m.slots.finish.trim().toLowerCase(), color: l.m.slots.color.trim().toLowerCase() };
  return out;
}

function geometry(p: Part): THREE.BufferGeometry {
  const [x, y, z] = p.size;
  const t = p.taper ?? 1;
  let g: THREE.BufferGeometry;
  switch (p.prim) {
    case "cylinder":
      g = new THREE.CylinderGeometry(0.5 * t, 0.5, 1, 32).scale(x, y, z);
      break;
    case "cone":
      g = new THREE.ConeGeometry(0.5, 1, 32).scale(x, y, z);
      break;
    case "sphere":
      if (p.hollow) {
        // An open bowl (the top cut away), stretched so it still fills its size box.
        g = new THREE.SphereGeometry(0.5, 32, 16, 0, Math.PI * 2, Math.PI * 0.32, Math.PI * 0.68);
        g.computeBoundingBox();
        const { min, max } = g.boundingBox!;
        g.translate(0, -(min.y + max.y) / 2, 0).scale(1, 1 / (max.y - min.y), 1);
      } else g = new THREE.SphereGeometry(0.5, 32, 16);
      g.scale(x, y, z);
      break;
    case "capsule": {
      const r = Math.min(x, z) / 2;
      g = new THREE.CapsuleGeometry(r, Math.max(0.001, y - 2 * r), 8, 24).scale(x / (2 * r), 1, z / (2 * r));
      break;
    }
    case "torus": {
      // Ring in the x-y plane: outer diameter x (y scales it), tube thickness z.
      const tube = Math.min(z, x / 2) / 2;
      g = new THREE.TorusGeometry(Math.max(0.001, x / 2 - tube), tube, 16, 48).scale(1, y / x, 1);
      break;
    }
    default:
      g = p.bevel ? new RoundedBoxGeometry(x, y, z, 2, Math.min(p.bevel, x / 2, y / 2, z / 2)) : new THREE.BoxGeometry(x, y, z);
      if (t !== 1) {
        // Taper: scale the top face (and everything above the middle, proportionally).
        const pos = g.getAttribute("position");
        for (let i = 0; i < pos.count; i++) {
          const k = 1 + (t - 1) * (pos.getY(i) / y + 0.5);
          pos.setX(i, pos.getX(i) * k);
          pos.setZ(i, pos.getZ(i) * k);
        }
        g.computeVertexNormals();
      }
  }
  return g;
}

/** Hollow boxes and cylinders lose their top face (group 2 of a box, the top cap of a cylinder). */
function openTop(p: Part, g: THREE.BufferGeometry, mat: THREE.Material): THREE.Material | THREE.Material[] {
  if (!p.hollow || !(p.prim === "box" || p.prim === "cylinder")) return mat;
  const hidden = new THREE.MeshBasicMaterial({ visible: false });
  const inner = (mat as THREE.MeshPhysicalMaterial).clone();
  inner.side = THREE.DoubleSide;
  const top = p.prim === "box" ? 2 : 1;
  if (p.prim === "box" && p.bevel) return inner; // RoundedBoxGeometry has no face groups
  return g.groups.map((_, i) => (i === top ? hidden : inner));
}

function quat(turns: [string, number][]): THREE.Quaternion {
  const q = new THREE.Quaternion();
  for (const [axis, deg] of turns) {
    const v = new THREE.Vector3(axis === "x" ? 1 : 0, axis === "y" ? 1 : 0, axis === "z" ? 1 : 0);
    q.premultiply(new THREE.Quaternion().setFromAxisAngle(v, (deg * Math.PI) / 180));
  }
  return q;
}

/** Half extents of a part's world-axis box: |R| times half its size (the generator's rule). */
function half(p: Part, q: THREE.Quaternion): V3 {
  const e = new THREE.Matrix4().makeRotationFromQuaternion(q).elements;
  const k = (p.prim === "box" || p.prim === "cylinder") && (p.taper ?? 1) > 1 ? p.taper! : 1;
  const h = [(p.size[0] / 2) * k, p.size[1] / 2, (p.size[2] / 2) * k];
  return [0, 1, 2].map((i) => Math.abs(e[i]) * h[0] + Math.abs(e[4 + i]) * h[1] + Math.abs(e[8 + i]) * h[2]) as V3;
}

// ---------- grammar v4 ----------

/** v4 when parts are made from library names ("make it ... in <slot>"). */
export const isV4 = (ls: Line[]) => ls.some((l) => l.m?.key === "t_.made" || l.m?.key === "t_.made1");

/** v4: each scenario's part (named by its "Add the <name>" title) and the scenario it came from. */
export function specsOf(ls: Line[]): { specs: PartSpec[]; scenarios: number[] } {
  const specs: PartSpec[] = [], scenarios: number[] = [];
  let cur: PartSpec | null = null;
  let at = -1;
  for (const l of ls) {
    const m = l.m;
    if (!m || l.scenario < 0) continue;
    if (m.key === "t_.made" || m.key === "t_.made1") {
      const name = /^add the (.+)$/i.exec(l.where.trim())?.[1] ?? `part ${specs.length + 1}`;
      cur = newPart(name, m.key, m.slots);
      at = l.scenario;
      specs.push(cur);
      scenarios.push(l.scenario);
    } else if (cur && at === l.scenario) applyStep(cur, m.key, m.slots);
  }
  return { specs, scenarios };
}

const TAU = Math.PI * 2;
/** A library object's geometry, centered and scaled to fill `size` (its own axes). */
function geometry4(geo: Geo, size: [number, number, number]): THREE.BufferGeometry {
  const p = geo.p ?? {};
  let g: THREE.BufferGeometry;
  switch (geo.g) {
    case "Sphere":
      g = new THREE.SphereGeometry(1, p.widthSegments ?? 32, p.heightSegments ?? 16, p.phiStart ?? 0, p.phiLength ?? TAU, p.thetaStart ?? 0, p.thetaLength ?? Math.PI);
      break;
    case "Cylinder":
      g = new THREE.CylinderGeometry(p.radiusTop ?? 1, p.radiusBottom ?? 1, 1, p.radialSegments ?? 32, 1, false, 0, p.thetaLength ?? TAU);
      break;
    case "Cone":
      g = new THREE.ConeGeometry(1, 1, p.radialSegments ?? 32, 1, false, 0, p.thetaLength ?? TAU);
      break;
    case "Capsule":
      g = new THREE.CapsuleGeometry(p.radius ?? 1, p.length ?? 1, 6, 16);
      break;
    case "Torus":
      g = new THREE.TorusGeometry(p.radius ?? 1, p.tube ?? 0.4, p.radialSegments ?? 12, p.tubularSegments ?? 48, p.arc ?? TAU);
      break;
    case "Icosahedron":
      g = new THREE.IcosahedronGeometry(1, p.detail ?? 0);
      break;
    case "Dodecahedron":
      g = new THREE.DodecahedronGeometry(1, p.detail ?? 0);
      break;
    case "Octahedron":
      g = new THREE.OctahedronGeometry(1, p.detail ?? 0);
      break;
    case "Tetrahedron":
      g = new THREE.TetrahedronGeometry(1, p.detail ?? 0);
      break;
    default:
      g = new THREE.BoxGeometry(1, 1, 1);
  }
  g.computeBoundingBox();
  const b = g.boundingBox!;
  const c = b.getCenter(new THREE.Vector3()), e = b.getSize(new THREE.Vector3());
  return g.translate(-c.x, -c.y, -c.z).scale(size[0] / Math.max(e.x, 1e-6), size[1] / Math.max(e.y, 1e-6), size[2] / Math.max(e.z, 1e-6));
}

interface Built4 extends Built {
  laid: Laid[];
  scenarios: number[];
  /** The layout's world box (asset4.ts halfBox rule). */
  bounds: [number[], number[]];
}

function build4(specs: PartSpec[], scenarios: number[], mats: ReturnType<typeof materialsOf>, lib: Library): Built4 {
  const root = new THREE.Group();
  const { parts: laid, bounds } = layout(specs, lib);
  const cache = new Map<string, THREE.MeshPhysicalMaterial>();
  const material = (slot: string) => {
    const m = mats[slot] ?? mats.primary ?? Object.values(mats)[0];
    const key = m ? `${m.finish} ${m.color}` : "default";
    let mat = cache.get(key);
    if (!mat) {
      const f = FINISHES[m?.finish ?? ""] ?? FINISHES.satin;
      const color = new THREE.Color(COLORS[m?.color ?? ""] ?? "#b8b2a6");
      // Double sided: library objects include open arcs (half cylinders, domes, arches).
      mat = new THREE.MeshPhysicalMaterial({ color, roughness: f.roughness, metalness: f.metalness, transmission: f.transmission ?? 0, thickness: f.transmission ? 0.3 : 0, side: THREE.DoubleSide });
      if (f.emissive) {
        mat.emissive = color;
        mat.emissiveIntensity = f.emissive;
      }
      cache.set(key, mat);
    }
    return mat;
  };
  for (const p of laid) {
    const mesh = new THREE.Mesh(geometry4(p.geo, p.size), material(p.spec.slot));
    const m = p.m;
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().set(m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, 0, 0, 0, 1));
    mesh.position.set(...p.at);
    // Copies as asset4.ts copiesOf: linear, then radial about the vertical axis, then mirrors.
    let copies: THREE.Object3D[] = [mesh];
    const lin = p.spec.linear;
    if (lin) {
      const step = lin.sign * lin.spacing * 2 * p.half[lin.axis];
      const axis = (["x", "y", "z"] as const)[lin.axis];
      copies = copies.flatMap((c) => Array.from({ length: lin.count }, (_, k) => {
        const o = k ? c.clone() : c;
        o.position[axis] += k * step;
        return o;
      }));
    }
    const n = p.spec.radial ?? 1;
    if (n > 1) {
      copies = copies.flatMap((c) => Array.from({ length: n }, (_, k) => {
        const g = new THREE.Group();
        g.rotation.y = (k * TAU) / n;
        g.add(k ? c.clone() : c);
        return g;
      }));
    }
    for (const a of p.spec.mirror) {
      copies = copies.flatMap((c) => {
        const g = new THREE.Group();
        g.scale[a === 0 ? "x" : "z"] = -1;
        g.add(c.clone());
        return [c, g];
      });
    }
    const group = new THREE.Group();
    group.name = p.spec.name;
    group.add(...copies);
    root.add(group);
  }
  return { group: root, outside: new Set(), orphans: new Set(laid.filter((p) => p.orphan).map((p) => p.spec.name)), frame: null, laid, scenarios, bounds };
}

/** How a v4 part reads in the list: its look, where its shape came from, and where it sits. */
function describe4(p: Laid): string {
  const look = lookText(p.spec.look);
  const own = p.spec.name.split(" ").filter((w, i) => i || !ORDINALS.includes(w)).join(" ");
  const from = p.key === null ? "default box" : p.key === own ? p.geo.g.toLowerCase() : `${p.geo.g.toLowerCase()} from "${p.key}"`;
  const put = p.spec.put;
  const where = !put ? "at the center" : put.side === null ? `inside the ${put.parent}` : `${["into", "on", "off", "far off"][put.depth]} the ${put.side} of the ${put.parent}`;
  return `${look ? `${look} ` : ""}${from}, ${where}`;
}

interface Built {
  group: THREE.Group;
  /** Names of parts that reach outside the Background's box, or whose parent is missing. */
  outside: Set<string>;
  orphans: Set<string>;
  /** The Background's box as drawn, or null when it has none. */
  frame: THREE.Box3 | null;
}

function build(parts: Part[], mats: ReturnType<typeof materialsOf>, box: { w: number; h: number; d: number } | null): Built {
  const root = new THREE.Group();
  const placed = new Map<string, { at: V3; half: V3 }>();
  const outside = new Set<string>();
  const orphans = new Set<string>();
  const cache = new Map<string, THREE.MeshPhysicalMaterial>();
  const material = (slot: string) => {
    const m = mats[slot] ?? mats.primary ?? Object.values(mats)[0];
    const key = m ? `${m.finish} ${m.color}` : "default";
    let mat = cache.get(key);
    if (!mat) {
      const f = FINISHES[m?.finish ?? ""] ?? FINISHES.satin;
      const color = new THREE.Color(COLORS[m?.color ?? ""] ?? "#b8b2a6");
      mat = new THREE.MeshPhysicalMaterial({ color, roughness: f.roughness, metalness: f.metalness, transmission: f.transmission ?? 0, thickness: f.transmission ? 0.3 : 0 });
      if (f.emissive) {
        mat.emissive = color;
        mat.emissiveIntensity = f.emissive;
      }
      cache.set(key, mat);
    }
    return mat;
  };
  for (const p of parts) {
    const q = quat(p.turns);
    const h = half(p, q);
    let at: V3 = p.place ? [p.place.x, p.place.base + h[1], p.place.z] : p.at ?? [0, h[1], 0];
    if (p.mount) {
      const parent = placed.get(p.mount.parent);
      if (!parent) orphans.add(p.name);
      else {
        at = [...parent.at];
        const s = p.mount.side;
        if (s === "top") at[1] = parent.at[1] + parent.half[1] + h[1];
        else if (s === "bottom") at[1] = parent.at[1] - parent.half[1] - h[1];
        else if (s === "front") at[2] = parent.at[2] + parent.half[2] + h[2];
        else if (s === "back") at[2] = parent.at[2] - parent.half[2] - h[2];
        else if (s === "right") at[0] = parent.at[0] + parent.half[0] + h[0];
        else at[0] = parent.at[0] - parent.half[0] - h[0];
        if (p.offset) at = at.map((v, i) => v + p.offset![i]) as V3;
      }
    }
    placed.set(p.name, { at, half: h });
    const geo = geometry(p);
    const mesh = new THREE.Mesh(geo, openTop(p, geo, material(p.slot)));
    mesh.quaternion.copy(q);
    mesh.position.set(...at);
    let copies: THREE.Object3D[] = [mesh];
    if (p.linear) {
      const { count, axis, step } = p.linear;
      copies = copies.flatMap((c) => Array.from({ length: count }, (_, k) => {
        const o = k ? c.clone() : c;
        o.position[axis as "x" | "y" | "z"] += k * step;
        return o;
      }));
    }
    if (p.radial && p.radial > 1) {
      const count = p.radial;
      copies = copies.flatMap((c) => Array.from({ length: count }, (_, k) => {
        const g = new THREE.Group();
        g.rotation.y = (k * Math.PI * 2) / count;
        g.add(k ? c.clone() : c);
        return g;
      }));
    }
    for (const axis of p.mirror) {
      if (axis === "y") continue;
      copies = copies.flatMap((c) => {
        const g = new THREE.Group();
        g.scale[axis as "x" | "z"] = -1;
        g.add(c.clone());
        return [c, g];
      });
    }
    const group = new THREE.Group();
    group.name = p.name;
    group.add(...copies);
    root.add(group);
  }
  // The Background's box stands on the ground, centered on the model's footprint.
  const all = new THREE.Box3().setFromObject(root);
  const frame = box && !all.isEmpty()
    ? new THREE.Box3(new THREE.Vector3((all.min.x + all.max.x) / 2 - box.w / 2, 0, (all.min.z + all.max.z) / 2 - box.d / 2), new THREE.Vector3((all.min.x + all.max.x) / 2 + box.w / 2, box.h, (all.min.z + all.max.z) / 2 + box.d / 2))
    : null;
  if (frame) {
    // 1% of the largest side (v2 world units ~0.05, v3's whole units ~1: its sizes are rounded).
    const tol = Math.max(0.05, 0.01 * Math.max(box!.w, box!.h, box!.d));
    for (const g of root.children) {
      const b = new THREE.Box3().setFromObject(g);
      if (b.min.x < frame.min.x - tol || b.max.x > frame.max.x + tol || b.min.z < frame.min.z - tol || b.max.z > frame.max.z + tol || b.min.y < -tol || b.max.y > frame.max.y + tol) outside.add(g.name);
    }
  }
  return { group: root, outside, orphans, frame };
}

/** What the view would build from a spec, for tests: parts, and the ones it would flag. */
export function assetReport(spec: RenderProps["spec"]) {
  const ls = lines("asset_3d", spec);
  if (isV4(ls)) {
    const { specs, scenarios } = specsOf(ls);
    const b = build4(specs, scenarios, materialsOf(ls), libraryOf("asset_3d"));
    const mesh = new THREE.Box3().setFromObject(b.group);
    b.group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    return {
      parts: specs.map((p) => p.name),
      unmatched: ls.filter((l) => !l.m).map((l) => l.step.text),
      outside: [] as string[],
      orphans: [...b.orphans],
      box: null,
      bounds: { min: mesh.min.toArray(), max: mesh.max.toArray() },
      layout: { min: b.bounds[0], max: b.bounds[1] },
      defaults: b.laid.filter((p) => p.key === null).length,
    };
  }
  const parts = partsOf(ls);
  const size = first(ls, "g.size");
  const box = Number(size.w) > 0 ? { w: Number(size.w), h: Number(size.h), d: Number(size.d) } : null;
  const b = build(parts, materialsOf(ls), box);
  const bounds = new THREE.Box3().setFromObject(b.group);
  b.group.traverse((o) => {
    if (o instanceof THREE.Mesh) o.geometry.dispose();
  });
  return {
    parts: parts.map((p) => p.name),
    unmatched: ls.filter((l) => !l.m).map((l) => l.step.text),
    outside: [...b.outside],
    orphans: [...b.orphans],
    box,
    bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() },
  };
}

export function AssetView({ spec, onPoint, still }: RenderProps) {
  const ls = useMemo(() => lines("asset_3d", spec), [spec]);
  const v4 = useMemo(() => (isV4(ls) ? specsOf(ls) : null), [ls]);
  const parts = useMemo(() => (v4 ? [] : partsOf(ls)), [ls, v4]);
  const mats = useMemo(() => materialsOf(ls), [ls]);
  const size = first(ls, "g.size");
  const light = first(ls, "g.light").light?.trim().toLowerCase() ?? "three-point studio";
  const box = useMemo(() => (Number(size.w) > 0 && Number(size.h) > 0 && Number(size.d) > 0 ? { w: Number(size.w), h: Number(size.h), d: Number(size.d) } : null), [size.w, size.h, size.d]);
  const built: Built | Built4 = useMemo(() => (v4 ? build4(v4.specs, v4.scenarios, mats, libraryOf("asset_3d")) : build(parts, mats, box)), [v4, parts, mats, box]);
  // One list for both grammars: name, what it is, how it repeats.
  const items = useMemo(() => {
    if ("laid" in built) {
      const b = built as Built4;
      return b.laid.map((p, i) => ({
        key: `${b.scenarios[i]}-${p.spec.name}`, scenario: b.scenarios[i], name: p.spec.name, parent: p.spec.put?.parent, desc: describe4(p),
        extra: [
          ...(p.spec.linear ? [`x${p.spec.linear.count} in a row`] : []),
          ...(p.spec.radial ? [`x${p.spec.radial} around the center`] : []),
          ...(p.spec.mirror.length ? [`mirrored on ${p.spec.mirror.map((a) => "xyz"[a]).join(" and ")}`] : []),
        ],
      }));
    }
    return parts.map((p) => ({
      key: `${p.scenario}-${p.name}`, scenario: p.scenario, name: p.name, parent: p.mount?.parent, desc: `${p.prim} ${p.size.join(" x ")}`,
      extra: [
        ...(p.mount ? [`on the ${p.mount.side} of the ${p.mount.parent}`] : []),
        ...(p.linear ? [`x${p.linear.count} along ${p.linear.axis}`] : []),
        ...(p.radial ? [`x${p.radial} around the center`] : []),
        ...(p.mirror.length ? [`mirrored on ${p.mirror.join(" and ")}`] : []),
      ],
    }));
  }, [built, parts]);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current!;
    const width = el.clientWidth || 480;
    const height = Math.round(width * 0.72);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.35;

    const model = built.group.clone();
    scene.add(model);
    const fit = new THREE.Box3().setFromObject(model);
    if (built.frame) fit.union(built.frame);
    if (fit.isEmpty()) fit.set(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1));
    const center = fit.getCenter(new THREE.Vector3());
    const span = Math.max(0.5, fit.getSize(new THREE.Vector3()).length());
    const camera = new THREE.PerspectiveCamera(35, width / height, span / 100, span * 20);
    camera.position.set(center.x + span * 0.95, center.y + span * 0.6, center.z + span * 1.25);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(center);
    controls.autoRotate = !still;
    controls.autoRotateSpeed = 1.4;
    controls.enableDamping = true;

    scene.add(new THREE.HemisphereLight("#ffffff", "#333344", 0.6));
    for (const [x, y, z, c, i] of LIGHTS[light] ?? LIGHTS["three-point studio"]) {
      const dl = new THREE.DirectionalLight(c, i);
      dl.position.set(center.x + x * span, center.y + y * span, center.z + z * span);
      scene.add(dl);
    }
    const grid = new THREE.GridHelper(span * 2, 12, "#555", "#333");
    (grid.material as THREE.Material).opacity = 0.35;
    (grid.material as THREE.Material).transparent = true;
    scene.add(grid);
    if (built.frame) {
      const s = built.frame.getSize(new THREE.Vector3());
      const frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(s.x, s.y, s.z)), new THREE.LineDashedMaterial({ color: "#888", dashSize: span / 60, gapSize: span / 90 }));
      frame.computeLineDistances();
      built.frame.getCenter(frame.position);
      scene.add(frame);
    }

    const dispose = () => {
      renderer.dispose();
      pmrem.dispose();
      env.dispose();
      grid.geometry.dispose();
      scene.traverse((o) => {
        if (o instanceof THREE.LineSegments && o !== grid) o.geometry.dispose();
      });
    };
    if (still) {
      // One frame copied to an <img>, then the context is released: sixteen of these fit in a grid.
      controls.update();
      renderer.render(scene, camera);
      const img = document.createElement("img");
      img.src = renderer.domElement.toDataURL("image/png");
      img.alt = `${spec.title}: ${items.length} parts`;
      controls.dispose();
      dispose();
      el.replaceChild(img, renderer.domElement);
      return () => img.remove();
    }

    let raf = 0;
    const loop = () => {
      controls.update();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => {
      cancelAnimationFrame(raf);
      controls.dispose();
      dispose();
      el.removeChild(renderer.domElement);
    };
  }, [still, spec.title, built, light, items.length]);

  // Meshes are shared with every clone of the group; release them with the build.
  useEffect(() => () => built.group.traverse((o) => {
    if (o instanceof THREE.Mesh) o.geometry.dispose();
  }), [built]);

  return (
    <div className="asset">
      <div ref={host} className="asset-view" />
      {!still && <ul className="asset-parts">
        {items.map((p) => (
          <li key={p.key} onMouseEnter={() => onPoint?.(p.scenario)} onMouseLeave={() => onPoint?.(null)} className={built.outside.has(p.name) || built.orphans.has(p.name) ? "asset-part-warn" : undefined}>
            <b>{cap(p.name)}</b> {p.desc}
            {p.extra.map((x) => <i key={x}> {x}</i>)}
            {built.orphans.has(p.name) && <em> no part named {p.parent} before it</em>}
            {built.outside.has(p.name) && <em> outside the bounding box</em>}
          </li>
        ))}
        {!items.length && <li>No geometry lines yet.</li>}
      </ul>}
    </div>
  );
}
