import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { type Geo, type Laid, baseName } from "./asset4.ts";
import { type MaterialBank } from "./materials.ts";

const TAU = Math.PI * 2;

/** Wrap any Object3D in a centered Group whose local bounds fit `size` around (0,0,0). */
function normalizeToSize(obj: THREE.Object3D, size: [number, number, number]): THREE.Group {
  obj.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(obj);
  const wrap = new THREE.Group();
  wrap.add(obj);
  if (b.isEmpty()) return wrap;
  const c = b.getCenter(new THREE.Vector3());
  const e = b.getSize(new THREE.Vector3());
  const sx = size[0] / Math.max(e.x, 1e-6);
  const sy = size[1] / Math.max(e.y, 1e-6);
  const sz = size[2] / Math.max(e.z, 1e-6);
  obj.position.set(-c.x * sx, -c.y * sy, -c.z * sz);
  obj.scale.set(sx, sy, sz);
  return wrap;
}

function normalizeGeo(g: THREE.BufferGeometry, size: [number, number, number]): THREE.BufferGeometry {
  g.computeBoundingBox();
  const b = g.boundingBox!;
  const c = b.getCenter(new THREE.Vector3());
  const e = b.getSize(new THREE.Vector3());
  return g
    .translate(-c.x, -c.y, -c.z)
    .scale(size[0] / Math.max(e.x, 1e-6), size[1] / Math.max(e.y, 1e-6), size[2] / Math.max(e.z, 1e-6));
}

/** Chamfered cylinder via LatheGeometry for crisp specular rim highlights. */
function chamferedCylinderGeo(rt: number, rb: number, radialSegments: number): THREE.BufferGeometry {
  const rTop = Math.max(0.02, rt);
  const rBot = Math.max(0.02, rb);
  const ch = 0.04;
  const pts = [
    new THREE.Vector2(0, -0.5),
    new THREE.Vector2(Math.max(0.01, rBot - ch), -0.5),
    new THREE.Vector2(rBot, -0.5 + ch),
    new THREE.Vector2(rTop, 0.5 - ch),
    new THREE.Vector2(Math.max(0.01, rTop - ch), 0.5),
    new THREE.Vector2(0, 0.5),
  ];
  return new THREE.LatheGeometry(pts, radialSegments);
}

/** Upgraded base geometry for any library object without a custom multi-part builder. */
export function baseGeometry(geo: Geo, size: [number, number, number], faceted = false): THREE.BufferGeometry {
  const p = geo.p ?? {};
  let g: THREE.BufferGeometry;
  switch (geo.g) {
    case "Sphere":
      g = new THREE.SphereGeometry(1, p.widthSegments ?? 32, p.heightSegments ?? 18, p.phiStart ?? 0, p.phiLength ?? TAU, p.thetaStart ?? 0, p.thetaLength ?? Math.PI);
      return normalizeGeo(g, size);
    case "Cylinder": {
      const rt = p.radiusTop ?? 1;
      const rb = p.radiusBottom ?? 1;
      const thetaLen = p.thetaLength ?? TAU;
      if (Math.abs(thetaLen - TAU) < 1e-3 && rt > 0.15 && rb > 0.15) {
        g = chamferedCylinderGeo(rt, rb, p.radialSegments ?? 32);
      } else {
        g = new THREE.CylinderGeometry(rt, rb, 1, p.radialSegments ?? 32, 1, false, 0, thetaLen);
      }
      return normalizeGeo(g, size);
    }
    case "Cone":
      g = new THREE.ConeGeometry(1, 1, p.radialSegments ?? 32, 1, false, 0, p.thetaLength ?? TAU);
      return normalizeGeo(g, size);
    case "Capsule":
      g = new THREE.CapsuleGeometry(p.radius ?? 1, p.length ?? 1, 8, 20);
      return normalizeGeo(g, size);
    case "Torus":
      g = new THREE.TorusGeometry(p.radius ?? 1, p.tube ?? 0.4, p.radialSegments ?? 16, p.tubularSegments ?? 48, p.arc ?? TAU);
      return normalizeGeo(g, size);
    case "Icosahedron":
      g = new THREE.IcosahedronGeometry(1, p.detail ?? 0);
      return normalizeGeo(g, size);
    case "Dodecahedron":
      g = new THREE.DodecahedronGeometry(1, p.detail ?? 0);
      return normalizeGeo(g, size);
    case "Octahedron":
      g = new THREE.OctahedronGeometry(1, p.detail ?? 0);
      return normalizeGeo(g, size);
    case "Tetrahedron":
      g = new THREE.TetrahedronGeometry(1, p.detail ?? 0);
      return normalizeGeo(g, size);
    default: {
      if (faceted) {
        return new THREE.BoxGeometry(size[0], size[1], size[2]);
      }
      const minSide = Math.min(size[0], size[1], size[2]);
      const bevel = Math.min(minSide * 0.07, 0.04);
      if (bevel > 1e-4) {
        return new RoundedBoxGeometry(size[0], size[1], size[2], 2, bevel);
      }
      return new THREE.BoxGeometry(size[0], size[1], size[2]);
    }
  }
}

export interface PartContext {
  /** Asset kind from "A 3D {kind} model of {thing}", e.g. "furniture", "creature", "machine". */
  kind?: string;
}

const FURNITURE_PARENTS = new Set([
  "seat", "table", "desk", "bed", "frame", "sofa", "chair", "bench", "cabinet",
  "wardrobe", "bookshelf", "stand", "plinth", "base", "lower shelf", "shelf",
]);

function isFurnitureContext(p: Laid, ctx?: PartContext): boolean {
  if (ctx?.kind === "furniture") return true;
  const parent = p.spec.put?.parent ?? "";
  return FURNITURE_PARENTS.has(parent);
}

function isCreatureContext(p: Laid, ctx?: PartContext): boolean {
  if (ctx?.kind === "creature" || ctx?.kind === "character" || ctx?.kind === "enemy") return true;
  const name = baseName(p.spec.name);
  return hasAny(name, ["front leg", "hind leg", "limb", "lower limb", "upper limb"]);
}

function hasAny(name: string, words: string[]): boolean {
  const padded = ` ${name} `;
  return words.some((w) => name === w || padded.includes(` ${w} `) || name.endsWith(` ${w}`));
}

function axesSorted(size: [number, number, number]): [number, number, number] {
  const idx = [0, 1, 2];
  idx.sort((a, b) => size[a] - size[b]);
  return idx as [number, number, number]; // [thin, mid, long]
}

function buildWheel(size: [number, number, number], name: string, slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const isTire = hasAny(name, ["wheel", "roller"]);
  const tireMat = isTire ? bank.sub(slot, "dark") : bank.get(slot);
  const hubMat = isTire ? bank.sub(slot, "metal") : bank.get(slot);

  // Outer tire/rim in unit space (diameter 1, thickness 1 along Y).
  const tire = new THREE.Mesh(
    new THREE.LatheGeometry([
      new THREE.Vector2(0.32, -0.5),
      new THREE.Vector2(0.46, -0.5),
      new THREE.Vector2(0.5, -0.35),
      new THREE.Vector2(0.5, 0.35),
      new THREE.Vector2(0.46, 0.5),
      new THREE.Vector2(0.32, 0.5),
      new THREE.Vector2(0.32, 0.32),
      new THREE.Vector2(0.32, -0.32),
    ], 32),
    tireMat,
  );
  g.add(tire);

  // Inner hub disc.
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.68, 24), hubMat);
  g.add(hub);

  // Center axle cap.
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.86, 16), hubMat);
  g.add(cap);

  // 5 radial spokes.
  for (let i = 0; i < 5; i++) {
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.74, 0.34), hubMat);
    const a = (i * TAU) / 5;
    spoke.rotation.y = a;
    spoke.position.set(Math.sin(a) * 0.16, 0, Math.cos(a) * 0.16);
    g.add(spoke);
  }

  return normalizeToSize(g, size);
}

function buildBarrel(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const mainMat = bank.get(slot);
  const hoopMat = bank.sub(slot, "metal");

  const pts = [
    new THREE.Vector2(0, -0.5),
    new THREE.Vector2(0.38, -0.5),
    new THREE.Vector2(0.47, -0.25),
    new THREE.Vector2(0.5, 0),
    new THREE.Vector2(0.47, 0.25),
    new THREE.Vector2(0.38, 0.5),
    new THREE.Vector2(0.32, 0.5),
    new THREE.Vector2(0.32, 0.44),
    new THREE.Vector2(0, 0.44),
  ];
  const body = new THREE.Mesh(new THREE.LatheGeometry(pts, 28), mainMat);
  g.add(body);

  for (const y of [-0.28, 0.28]) {
    const hoop = new THREE.Mesh(new THREE.CylinderGeometry(0.475, 0.475, 0.075, 28, 1, true), hoopMat);
    hoop.position.y = y;
    g.add(hoop);
  }

  return normalizeToSize(g, size);
}

function buildBottle(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const mainMat = bank.get(slot);
  const pts = [
    new THREE.Vector2(0, -0.5),
    new THREE.Vector2(0.44, -0.5),
    new THREE.Vector2(0.5, -0.42),
    new THREE.Vector2(0.5, 0.08),
    new THREE.Vector2(0.34, 0.22),
    new THREE.Vector2(0.22, 0.28),
    new THREE.Vector2(0.22, 0.44),
    new THREE.Vector2(0.28, 0.46),
    new THREE.Vector2(0.28, 0.5),
    new THREE.Vector2(0.16, 0.5),
    new THREE.Vector2(0.16, 0.45),
  ];
  const mesh = new THREE.Mesh(new THREE.LatheGeometry(pts, 28), mainMat);
  g.add(mesh);
  return normalizeToSize(g, size);
}

function buildCup(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const pts = [
    new THREE.Vector2(0, -0.5),
    new THREE.Vector2(0.38, -0.5),
    new THREE.Vector2(0.5, 0.46),
    new THREE.Vector2(0.46, 0.5),
    new THREE.Vector2(0.41, 0.46),
    new THREE.Vector2(0.34, -0.4),
    new THREE.Vector2(0, -0.4),
  ];
  g.add(new THREE.Mesh(new THREE.LatheGeometry(pts, 28), bank.get(slot)));
  return normalizeToSize(g, size);
}

function buildFramedPanel(
  size: [number, number, number],
  kind: "window" | "screen" | "door" | "panel",
  slot: string,
  bank: MaterialBank,
): THREE.Object3D {
  const g = new THREE.Group();
  const [thin, mid, long] = axesSorted(size);
  const frameMat = bank.get(slot);
  const innerMat = kind === "window" ? bank.sub(slot, "glass") : bank.sub(slot, "dark");

  // Outer frame built from 4 beveled rails in unit space, then normalized to `size`.
  const outer = new THREE.Vector3(1, 1, 1);
  const t = 1;
  const borderU = 0.14;
  const borderV = 0.12;

  const makeBox = (uSize: number, vSize: number, dSize: number, uPos: number, vPos: number, dPos: number, mat: THREE.Material) => {
    const dim: [number, number, number] = [0, 0, 0];
    dim[thin] = dSize;
    dim[mid] = uSize;
    dim[long] = vSize;
    const pos: [number, number, number] = [0, 0, 0];
    pos[thin] = dPos;
    pos[mid] = uPos;
    pos[long] = vPos;
    const m = new THREE.Mesh(new THREE.BoxGeometry(dim[0], dim[1], dim[2]), mat);
    m.position.set(pos[0], pos[1], pos[2]);
    return m;
  };

  // Top & bottom rails along `long`, left & right rails along `mid`.
  g.add(makeBox(outer.x, borderV, t, 0, 0.5 - borderV / 2, 0, frameMat));
  g.add(makeBox(outer.x, borderV, t, 0, -0.5 + borderV / 2, 0, frameMat));
  g.add(makeBox(borderU, 1 - borderV * 2, t, -0.5 + borderU / 2, 0, 0, frameMat));
  g.add(makeBox(borderU, 1 - borderV * 2, t, 0.5 - borderU / 2, 0, 0, frameMat));

  // Recessed inner pane/panel.
  g.add(makeBox(1 - borderU * 1.8, 1 - borderV * 1.8, 0.45, 0, 0, 0, innerMat));

  if (kind === "window") {
    // Muntin crossbars.
    g.add(makeBox(0.05, 1 - borderV * 2, 0.62, 0, 0, 0, frameMat));
    g.add(makeBox(1 - borderU * 2, 0.05, 0.62, 0, 0, 0, frameMat));
  } else if (kind === "door") {
    // Inner raised wood/metal backing + door handle nub.
    g.add(makeBox(1 - borderU * 2.4, 1 - borderV * 2.4, 0.55, 0, 0, 0, frameMat));
    g.add(makeBox(0.08, 0.1, 0.96, 0.5 - borderU * 1.35, -0.05, 0, bank.sub(slot, "metal")));
  }

  return normalizeToSize(g, size);
}

function buildSpeaker(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const frameMat = bank.get(slot);
  const coneMat = bank.sub(slot, "dark");

  const ring = new THREE.Mesh(
    new THREE.LatheGeometry([
      new THREE.Vector2(0.36, 0.25),
      new THREE.Vector2(0.5, 0.25),
      new THREE.Vector2(0.5, 0.5),
      new THREE.Vector2(0.4, 0.5),
      new THREE.Vector2(0.36, 0.3),
      new THREE.Vector2(0.14, -0.35),
      new THREE.Vector2(0, -0.35),
      new THREE.Vector2(0, -0.5),
      new THREE.Vector2(0.45, -0.5),
      new THREE.Vector2(0.45, 0.25),
    ], 32),
    frameMat,
  );
  g.add(ring);

  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.36, 0.5, 28, 1, true), coneMat);
  cone.rotation.x = Math.PI;
  cone.position.y = 0.05;
  g.add(cone);

  const dustCap = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 10, 0, TAU, 0, Math.PI / 2), coneMat);
  dustCap.position.y = -0.14;
  g.add(dustCap);

  return normalizeToSize(g, size);
}

function buildBlade(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const [thin, mid, long] = axesSorted(size);
  const geo = new THREE.BoxGeometry(1, 1, 1, 2, 4, 2);
  const pos = geo.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const v = [pos.getX(i), pos.getY(i), pos.getZ(i)];
    // Taper thickness along the chord edges (`mid` extremes) to form a sharp edge.
    const edgeFactor = Math.abs(v[mid]) * 2; // 0 at center ridge, 1 at edge
    v[thin] *= 1 - 0.88 * edgeFactor;
    // Slight taper toward the tip along `long` (+0.5 end).
    const tipT = Math.max(0, (v[long] + 0.5) - 0.65) / 0.35;
    if (tipT > 0) {
      v[mid] *= 1 - 0.72 * tipT;
      v[thin] *= 1 - 0.5 * tipT;
    }
    pos.setXYZ(i, v[0], v[1], v[2]);
  }
  geo.computeVertexNormals();
  normalizeGeo(geo, size);
  return new THREE.Mesh(geo, bank.get(slot));
}

function buildKnob(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const mainMat = bank.get(slot);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.25, 24), bank.sub(slot, "dark"));
  base.position.y = -0.375;
  g.add(base);

  const cap = new THREE.Mesh(chamferedCylinderGeo(0.38, 0.42, 24), mainMat);
  cap.scale.set(1, 0.75, 1);
  cap.position.y = 0.125;
  g.add(cap);

  const marker = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, 0.22), bank.sub(slot, "metal"));
  marker.position.set(0, 0.48, 0.16);
  g.add(marker);

  return normalizeToSize(g, size);
}

function buildRockOrGem(size: [number, number, number], isGem: boolean, slot: string, bank: MaterialBank): THREE.Object3D {
  const geo = isGem ? new THREE.OctahedronGeometry(1, 0) : new THREE.IcosahedronGeometry(1, 1);
  if (!isGem) {
    const pos = geo.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const n = 0.86 + 0.24 * Math.abs(Math.sin(x * 7.3 + y * 5.1 + z * 11.7));
      pos.setXYZ(i, x * n, y * n, z * n);
    }
    geo.computeVertexNormals();
  }
  normalizeGeo(geo, size);
  return new THREE.Mesh(geo, bank.get(slot, true));
}

function buildCushion(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const minSide = Math.min(size[0], size[1], size[2]);
  const r = Math.min(minSide * 0.22, 0.14);
  const geo = new RoundedBoxGeometry(size[0], size[1], size[2], 3, r);
  return new THREE.Mesh(geo, bank.get(slot));
}

function buildFlame(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const outerGeo = new THREE.SphereGeometry(0.5, 20, 16);
  const pos = outerGeo.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = (y + 0.5); // 0 bottom -> 1 top
    const taper = Math.max(0.05, 1 - t * 0.72);
    pos.setX(i, pos.getX(i) * taper);
    pos.setZ(i, pos.getZ(i) * taper);
  }
  outerGeo.computeVertexNormals();
  g.add(new THREE.Mesh(outerGeo, bank.get(slot)));
  const core = new THREE.Mesh(outerGeo.clone(), bank.sub(slot, "glow"));
  core.scale.set(0.55, 0.6, 0.55);
  core.position.y = -0.1;
  g.add(core);
  return normalizeToSize(g, size);
}

function buildHeadboard(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const [thin, mid, long] = axesSorted(size);
  const mainMat = bank.get(slot);
  const insetMat = bank.sub(slot, "dark");

  const makeBox = (uSize: number, vSize: number, dSize: number, uPos: number, vPos: number, dPos: number, mat: THREE.Material) => {
    const dim: [number, number, number] = [0, 0, 0];
    dim[thin] = dSize;
    dim[mid] = uSize;
    dim[long] = vSize;
    const pos: [number, number, number] = [0, 0, 0];
    pos[thin] = dPos;
    pos[mid] = uPos;
    pos[long] = vPos;
    const m = new THREE.Mesh(new RoundedBoxGeometry(dim[0], dim[1], dim[2], 2, Math.min(dim[0], dim[1], dim[2]) * 0.12), mat);
    m.position.set(pos[0], pos[1], pos[2]);
    return m;
  };

  // Left & right vertical posts + finials.
  const postW = 0.1;
  g.add(makeBox(postW, 0.92, 1.0, -0.5 + postW / 2, -0.04, 0, mainMat));
  g.add(makeBox(postW, 0.92, 1.0, 0.5 - postW / 2, -0.04, 0, mainMat));
  for (const sx of [-1, 1]) {
    const fin = new THREE.Mesh(new THREE.SphereGeometry(postW * 0.52, 14, 10), mainMat);
    const fPos: [number, number, number] = [0, 0, 0];
    fPos[mid] = sx * (0.5 - postW / 2);
    fPos[long] = 0.45;
    fin.position.set(fPos[0], fPos[1], fPos[2]);
    g.add(fin);
  }

  // Top crown rail & bottom rail.
  g.add(makeBox(1 - postW * 1.4, 0.14, 0.92, 0, 0.34, 0, mainMat));
  g.add(makeBox(1 - postW * 1.4, 0.1, 0.85, 0, -0.35, 0, mainMat));

  // Recessed back panel + 5 vertical slats.
  g.add(makeBox(1 - postW * 1.8, 0.62, 0.38, 0, 0, 0, insetMat));
  for (let i = -2; i <= 2; i++) {
    g.add(makeBox(0.06, 0.6, 0.65, i * 0.15, 0, 0, mainMat));
  }

  return normalizeToSize(g, size);
}

function buildFurnitureLeg(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const mainMat = bank.get(slot);
  const footMat = bank.sub(slot, "metal");

  // Turned/tapered wood or metal leg along Y.
  const shaft = new THREE.Mesh(
    new THREE.LatheGeometry([
      new THREE.Vector2(0.01, -0.36),
      new THREE.Vector2(0.28, -0.36),
      new THREE.Vector2(0.32, -0.05),
      new THREE.Vector2(0.46, 0.22),
      new THREE.Vector2(0.38, 0.28),
      new THREE.Vector2(0.48, 0.34),
      new THREE.Vector2(0.48, 0.5),
      new THREE.Vector2(0, 0.5),
    ], 24),
    mainMat,
  );
  g.add(shaft);

  // Tapered metallic/dark ferrule foot at the bottom.
  const ferrule = new THREE.Mesh(
    new THREE.LatheGeometry([
      new THREE.Vector2(0, -0.5),
      new THREE.Vector2(0.26, -0.5),
      new THREE.Vector2(0.3, -0.36),
      new THREE.Vector2(0, -0.36),
    ], 20),
    footMat,
  );
  g.add(ferrule);

  return normalizeToSize(g, size);
}

function buildCreatureLeg(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const mainMat = bank.get(slot);
  const padMat = bank.sub(slot, "dark");

  // Upper thigh, knee bulge, tapered calf.
  const limb = new THREE.Mesh(
    new THREE.LatheGeometry([
      new THREE.Vector2(0, -0.38),
      new THREE.Vector2(0.28, -0.38),
      new THREE.Vector2(0.25, -0.1),
      new THREE.Vector2(0.36, 0.06),
      new THREE.Vector2(0.48, 0.34),
      new THREE.Vector2(0.42, 0.5),
      new THREE.Vector2(0, 0.5),
    ], 20),
    mainMat,
  );
  g.add(limb);

  // Subtle sculpted paw/foot pad at the base.
  const paw = new THREE.Mesh(new RoundedBoxGeometry(0.76, 0.16, 0.92, 2, 0.06), padMat);
  paw.position.set(0, -0.42, 0.06);
  g.add(paw);

  return normalizeToSize(g, size);
}

function buildFoot(size: [number, number, number], creature: boolean, slot: string, bank: MaterialBank): THREE.Object3D {
  if (!creature) {
    const minSide = Math.min(size[0], size[1], size[2]);
    return new THREE.Mesh(new RoundedBoxGeometry(size[0], size[1], size[2], 2, Math.min(minSide * 0.14, 0.05)), bank.get(slot));
  }
  const g = new THREE.Group();
  const mainMat = bank.get(slot);
  const soleMat = bank.sub(slot, "dark");
  const upper = new THREE.Mesh(new RoundedBoxGeometry(0.92, 0.78, 0.96, 2, 0.18), mainMat);
  upper.position.y = 0.11;
  g.add(upper);
  const sole = new THREE.Mesh(new RoundedBoxGeometry(0.98, 0.24, 1.0, 2, 0.06), soleMat);
  sole.position.y = -0.38;
  g.add(sole);
  return normalizeToSize(g, size);
}

function buildPaperTray(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const trayMat = bank.get(slot);
  const bedMat = bank.sub(slot, "dark");
  const paperMat = bank.sub(slot, "paper");

  // Outer tray base & side walls.
  const base = new THREE.Mesh(new RoundedBoxGeometry(1, 0.35, 1, 2, 0.06), trayMat);
  base.position.y = -0.325;
  g.add(base);

  const wallL = new THREE.Mesh(BoxGeometryWithBevel(0.08, 0.65, 1), trayMat);
  wallL.position.set(-0.46, 0, 0);
  const wallR = wallL.clone();
  wallR.position.x = 0.46;
  const wallB = new THREE.Mesh(BoxGeometryWithBevel(0.84, 0.65, 0.08), trayMat);
  wallB.position.set(0, 0, -0.46);
  g.add(wallL, wallR, wallB);

  // Recessed tray bed + paper stack.
  const bed = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.12, 0.84), bedMat);
  bed.position.set(0, -0.1, 0.04);
  g.add(bed);

  const stack = new THREE.Mesh(new RoundedBoxGeometry(0.76, 0.34, 0.78, 2, 0.02), paperMat);
  stack.position.set(0, 0.16, 0.06);
  g.add(stack);

  return normalizeToSize(g, size);
}

function BoxGeometryWithBevel(w: number, h: number, d: number): THREE.BufferGeometry {
  const m = Math.min(w, h, d);
  return new RoundedBoxGeometry(w, h, d, 2, Math.min(m * 0.12, 0.03));
}

function buildScannerLid(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const mainMat = bank.get(slot);
  const accentMat = bank.sub(slot, "dark");

  const slab = new THREE.Mesh(new RoundedBoxGeometry(1, 0.78, 1, 2, 0.08), mainMat);
  slab.position.y = 0.11;
  g.add(slab);

  // Recessed grip lip & top trim strip.
  const grip = new THREE.Mesh(new RoundedBoxGeometry(0.42, 0.24, 0.14, 2, 0.03), accentMat);
  grip.position.set(0, -0.32, 0.41);
  g.add(grip);

  const strip = new THREE.Mesh(new RoundedBoxGeometry(0.86, 0.1, 0.08, 2, 0.02), accentMat);
  strip.position.set(0, 0.46, -0.34);
  g.add(strip);

  return normalizeToSize(g, size);
}

function buildKeypad(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const [thin, mid, long] = axesSorted(size);
  const baseMat = bank.get(slot);
  const keyMat = bank.sub(slot, "metal");

  const baseDim: [number, number, number] = [0, 0, 0];
  baseDim[thin] = 0.65;
  baseDim[mid] = 1;
  baseDim[long] = 1;
  const base = new THREE.Mesh(BoxGeometryWithBevel(baseDim[0], baseDim[1], baseDim[2]), baseMat);
  g.add(base);

  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 3; c++) {
      const kDim: [number, number, number] = [0, 0, 0];
      kDim[thin] = 0.35;
      kDim[mid] = 0.2;
      kDim[long] = 0.15;
      const kPos: [number, number, number] = [0, 0, 0];
      kPos[thin] = 0.32;
      kPos[mid] = (c - 1) * 0.28;
      kPos[long] = (r - 1.5) * 0.21;
      const key = new THREE.Mesh(BoxGeometryWithBevel(kDim[0], kDim[1], kDim[2]), keyMat);
      key.position.set(kPos[0], kPos[1], kPos[2]);
      g.add(key);
    }
  }

  return normalizeToSize(g, size);
}

function buildControlPanel(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const [thin, mid, long] = axesSorted(size);
  const mainMat = bank.get(slot);
  const screenMat = bank.sub(slot, "dark");
  const btnMat = bank.sub(slot, "glow");

  const housingDim: [number, number, number] = [0, 0, 0];
  housingDim[thin] = 0.78;
  housingDim[mid] = 1;
  housingDim[long] = 1;
  g.add(new THREE.Mesh(BoxGeometryWithBevel(housingDim[0], housingDim[1], housingDim[2]), mainMat));

  const scrDim: [number, number, number] = [0, 0, 0];
  scrDim[thin] = 0.22;
  scrDim[mid] = 0.56;
  scrDim[long] = 0.44;
  const scrPos: [number, number, number] = [0, 0, 0];
  scrPos[thin] = 0.36;
  scrPos[mid] = -0.14;
  scrPos[long] = 0;
  const scr = new THREE.Mesh(BoxGeometryWithBevel(scrDim[0], scrDim[1], scrDim[2]), screenMat);
  scr.position.set(scrPos[0], scrPos[1], scrPos[2]);
  g.add(scr);

  for (let i = -1; i <= 1; i++) {
    const bDim: [number, number, number] = [0, 0, 0];
    bDim[thin] = 0.22;
    bDim[mid] = 0.14;
    bDim[long] = 0.14;
    const bPos: [number, number, number] = [0, 0, 0];
    bPos[thin] = 0.36;
    bPos[mid] = 0.3;
    bPos[long] = i * 0.24;
    const btn = new THREE.Mesh(BoxGeometryWithBevel(bDim[0], bDim[1], bDim[2]), i === 1 ? btnMat : bank.sub(slot, "metal"));
    btn.position.set(bPos[0], bPos[1], bPos[2]);
    g.add(btn);
  }

  return normalizeToSize(g, size);
}

function buildExhaust(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const pipeMat = bank.get(slot);
  const boreMat = bank.sub(slot, "dark");
  const collarMat = bank.sub(slot, "metal");

  const pipe = new THREE.Mesh(
    new THREE.LatheGeometry([
      new THREE.Vector2(0.32, -0.5),
      new THREE.Vector2(0.42, -0.5),
      new THREE.Vector2(0.42, 0.35),
      new THREE.Vector2(0.5, 0.46),
      new THREE.Vector2(0.44, 0.5),
      new THREE.Vector2(0.34, 0.46),
      new THREE.Vector2(0.34, 0.25),
      new THREE.Vector2(0, 0.25),
    ], 24),
    pipeMat,
  );
  g.add(pipe);

  const bore = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.22, 20), boreMat);
  bore.position.y = 0.36;
  g.add(bore);

  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.12, 24), collarMat);
  collar.position.y = -0.22;
  g.add(collar);

  return normalizeToSize(g, size);
}

function buildAntenna(size: [number, number, number], slot: string, bank: MaterialBank): THREE.Object3D {
  const g = new THREE.Group();
  const mat = bank.get(slot);
  const tipMat = bank.sub(slot, "metal");

  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.16, 18), bank.sub(slot, "dark"));
  base.position.y = -0.42;
  g.add(base);

  const lower = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, 0.42, 16), mat);
  lower.position.y = -0.14;
  g.add(lower);

  const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, 0.42, 14), tipMat);
  upper.position.y = 0.25;
  g.add(upper);

  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 10), tipMat);
  tip.position.y = 0.45;
  g.add(tip);

  return normalizeToSize(g, size);
}

/**
 * Build a detailed Three.js Object3D for a v4 part, strictly contained within `p.size`.
 */
export function buildPartObject(p: Laid, bank: MaterialBank, ctx?: PartContext): THREE.Object3D {
  const name = baseName(p.spec.name);
  const key = p.key ?? name;
  const slot = p.spec.slot;
  const gType = p.geo.g;

  // If the spec explicitly overrode the shape word (e.g. "faceted", "round"), respect the plain shape.
  if (!p.spec.look.shape) {
    if (gType === "Cylinder") {
      if (hasAny(name, ["wheel", "flywheel", "roller", "hub", "coin", "record", "cymbal"]) || hasAny(key, ["wheel", "flywheel", "roller"])) {
        return buildWheel(p.size, name, slot, bank);
      }
      if (hasAny(name, ["barrel", "tub", "bucket"]) || hasAny(key, ["barrel", "tub", "bucket"])) {
        return buildBarrel(p.size, slot, bank);
      }
      if (hasAny(name, ["bottle", "flask"]) || hasAny(key, ["bottle", "flask"])) {
        return buildBottle(p.size, slot, bank);
      }
      if (hasAny(name, ["cup", "mug"]) || hasAny(key, ["cup", "mug"])) {
        return buildCup(p.size, slot, bank);
      }
      if (hasAny(name, ["woofer", "tweeter", "speaker"]) || hasAny(key, ["woofer", "tweeter"])) {
        return buildSpeaker(p.size, slot, bank);
      }
      if (hasAny(name, ["knob", "dial", "button", "switch", "shutter button"]) || hasAny(key, ["knob", "dial", "button", "switch"])) {
        return buildKnob(p.size, slot, bank);
      }
      if (hasAny(name, ["exhaust", "smokestack", "chimney"]) || hasAny(key, ["exhaust"])) {
        return buildExhaust(p.size, slot, bank);
      }
      if (hasAny(name, ["antenna"]) || hasAny(key, ["antenna"])) {
        return buildAntenna(p.size, slot, bank);
      }
      if (hasAny(name, ["leg", "front leg"])) {
        if (isCreatureContext(p, ctx)) return buildCreatureLeg(p.size, slot, bank);
        if (isFurnitureContext(p, ctx)) return buildFurnitureLeg(p.size, slot, bank);
      }
    }

    if (gType === "Capsule" && hasAny(name, ["hind leg", "leg", "front leg"])) {
      return buildCreatureLeg(p.size, slot, bank);
    }

    if (gType === "Box") {
      if (hasAny(name, ["headboard"])) {
        return buildHeadboard(p.size, slot, bank);
      }
      if (hasAny(name, ["paper tray", "tray"])) {
        return buildPaperTray(p.size, slot, bank);
      }
      if (hasAny(name, ["scanner lid", "lid"])) {
        return buildScannerLid(p.size, slot, bank);
      }
      if (hasAny(name, ["keypad"])) {
        return buildKeypad(p.size, slot, bank);
      }
      if (hasAny(name, ["control panel"])) {
        return buildControlPanel(p.size, slot, bank);
      }
      if (hasAny(name, ["leg", "limb", "lower limb", "upper limb"])) {
        if (isCreatureContext(p, ctx)) return buildCreatureLeg(p.size, slot, bank);
        if (isFurnitureContext(p, ctx)) return buildFurnitureLeg(p.size, slot, bank);
      }
      if (hasAny(name, ["foot"])) {
        return buildFoot(p.size, isCreatureContext(p, ctx), slot, bank);
      }
      if (hasAny(name, ["window", "windshield"])) {
        return buildFramedPanel(p.size, "window", slot, bank);
      }
      if (hasAny(name, ["screen", "display", "marquee"])) {
        return buildFramedPanel(p.size, "screen", slot, bank);
      }
      if (hasAny(name, ["door", "coin door"])) {
        return buildFramedPanel(p.size, "door", slot, bank);
      }
      if (hasAny(name, ["back panel", "panel"])) {
        return buildFramedPanel(p.size, "panel", slot, bank);
      }
      if (hasAny(name, ["blade", "wing", "tail fin", "tailplane", "rotor blade", "propeller", "fin"])) {
        return buildBlade(p.size, slot, bank);
      }
      if (hasAny(name, ["cushion", "pillow", "mattress", "seat", "backrest", "armrest"])) {
        return buildCushion(p.size, slot, bank);
      }
    }

    if (hasAny(name, ["gem", "shard", "crystal", "rock", "stone", "ore", "boulder"])) {
      return buildRockOrGem(p.size, hasAny(name, ["gem", "shard", "crystal"]), slot, bank);
    }
    if (hasAny(name, ["flame", "ember"])) {
      return buildFlame(p.size, slot, bank);
    }
  }

  return new THREE.Mesh(
    baseGeometry(p.geo, p.size, p.spec.look.shape === "faceted"),
    bank.get(slot),
  );
}
