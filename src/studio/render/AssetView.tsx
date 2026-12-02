// asset_3d: the spec built in Three.js, one part per scenario that creates geometry. A part is
// named by its When line ("the handle is positioned"), placed by "move it to" or "attach it to the
// <side> of the <parent>", and repeated by "repeat N copies" / "mirror". The dashed box is the
// Background's bounding box, so a part outside it is easy to see.
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { type RenderProps, cap, first, lines } from "./util.ts";

const COLORS: Record<string, string> = { oak: "#b07a45", charcoal: "#2b2b2e", cobalt: "#2f5fd0", amber: "#f0a020", ivory: "#efe8d6", copper: "#c0703a", sage: "#8fa98a", crimson: "#c0283c" };
const MATS: Record<string, Partial<THREE.MeshPhysicalMaterialParameters>> = {
  matte: { roughness: 0.9, metalness: 0 },
  "brushed metal": { roughness: 0.35, metalness: 0.9 },
  "glossy plastic": { roughness: 0.15, metalness: 0, clearcoat: 1 },
  "painted wood": { roughness: 0.7, metalness: 0 },
  "frosted glass": { roughness: 0.4, metalness: 0, transmission: 0.6, thickness: 0.5 },
};

export interface Part {
  name: string;
  scenario: number;
  prim: string;
  size: [number, number, number];
  pos: [number, number, number];
  rot: [number, number, number];
  mount?: { side: string; parent: string };
  copies?: { count: number; axis: string };
  mirror?: string;
}

/** The spec as parts. Pure, so the list beside the view is exactly what was built. */
export function partsOf(ls: ReturnType<typeof lines>): Part[] {
  const parts = new Map<string, Part>();
  const byScenario = new Map<number, string>();
  for (const l of ls) {
    const m = l.m;
    if (!m || l.scenario < 0) continue;
    const s = m.slots;
    if (m.key === "w.build" || m.key === "w.place") byScenario.set(l.scenario, s.part);
    const name = byScenario.get(l.scenario);
    if (!name) continue;
    const ax = (a: string) => (a === "x" ? 0 : a === "y" ? 1 : 2);
    if (m.key === "t_.prim") {
      parts.set(name, { name, scenario: l.scenario, prim: s.prim, size: [Number(s.sx) || 0.5, Number(s.sy) || 0.5, Number(s.sz) || 0.5], pos: [0, 0.5, 0], rot: [0, 0, 0] });
      continue;
    }
    const p = parts.get(name);
    if (!p) continue;
    if (m.key === "t_.move") p.pos = [Number(s.x) || 0, Number(s.y) || 0, Number(s.z) || 0];
    else if (m.key === "t_.mount") p.mount = { side: s.side, parent: s.parent };
    else if (m.key === "t_.rot") p.rot[ax(s.axis)] = ((Number(s.deg) || 0) * Math.PI) / 180;
    else if (m.key === "t_.radial") p.copies = { count: Number(s.count) || 1, axis: s.axis };
    else if (m.key === "t_.mirror") p.mirror = s.axis;
  }
  // Attachments: sit the part against its parent's side.
  for (const p of parts.values()) {
    const parent = p.mount && parts.get(p.mount.parent);
    if (!p.mount || !parent) continue;
    const [px, py, pz] = parent.pos;
    const half = (v: Part, i: number) => v.size[i] / 2;
    const side = p.mount.side;
    p.pos =
      side === "top" ? [px, py + half(parent, 1) + half(p, 1), pz]
      : side === "bottom" ? [px, Math.max(half(p, 1), py - half(parent, 1) - half(p, 1)), pz]
      : side === "front" ? [px, py, pz + half(parent, 2) + half(p, 2)]
      : [px + half(parent, 0) + half(p, 0), py, pz];
  }
  return [...parts.values()];
}

function geometry(prim: string, [x, y, z]: [number, number, number]): THREE.BufferGeometry {
  switch (prim) {
    case "cylinder": return new THREE.CylinderGeometry(x / 2, x / 2, y, 32);
    case "sphere": return new THREE.SphereGeometry(0.5, 32, 16).scale(x, y, z);
    case "cone": return new THREE.ConeGeometry(x / 2, y, 32);
    case "torus": return new THREE.TorusGeometry(x / 2, Math.max(0.03, Math.min(y, z) / 4), 16, 48).rotateX(Math.PI / 2);
    case "capsule": return new THREE.CapsuleGeometry(Math.min(x, z) / 2, Math.max(0.01, y - Math.min(x, z)), 8, 16);
    default: return new THREE.BoxGeometry(x, y, z);
  }
}

const LIGHTS: Record<string, [number, number, string][]> = {
  "three-point studio": [[3, 4, "#ffffff"], [-3, 2, "#c8d4ff"], [0, 3, "#ffffff"]],
  "soft daylight": [[2, 5, "#fff6e8"], [-2, 3, "#e8f0ff"]],
  "warm rim": [[-3, 3, "#ffb066"], [3, 1.5, "#ffd9a8"]],
};

export function AssetView({ spec, onPoint, still }: RenderProps) {
  const ls = useMemo(() => lines("asset_3d", spec), [spec]);
  const parts = useMemo(() => partsOf(ls), [ls]);
  const bounds = first(ls, "g.bounds");
  const palette = first(ls, "g.palette");
  const light = first(ls, "g.light").light ?? "three-point studio";
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current!;
    const width = el.clientWidth || 480;
    const height = Math.round(width * 0.72);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    renderer.setSize(width, height);
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const w = Number(bounds.w) || 2, d = Number(bounds.d) || 2, h = Number(bounds.h) || 2;
    const span = Math.max(w, d, h);
    const camera = new THREE.PerspectiveCamera(35, width / height, 0.01, 100);
    camera.position.set(span * 1.6, span * 1.2, span * 1.9);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, h / 2, 0);
    controls.autoRotate = true;
    controls.autoRotateSpeed = 1.4;
    controls.enableDamping = true;

    scene.add(new THREE.HemisphereLight("#ffffff", "#333344", 0.9));
    for (const [x, y, c] of LIGHTS[light] ?? LIGHTS["three-point studio"]) {
      const dl = new THREE.DirectionalLight(c, 1.6);
      dl.position.set(x * span, y * span, span * 2);
      scene.add(dl);
    }
    const grid = new THREE.GridHelper(span * 3, 12, "#555", "#333");
    (grid.material as THREE.Material).opacity = 0.35;
    (grid.material as THREE.Material).transparent = true;
    scene.add(grid);
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d)), new THREE.LineDashedMaterial({ color: "#888", dashSize: 0.08, gapSize: 0.06 }));
    box.computeLineDistances();
    box.position.y = h / 2;
    scene.add(box);

    const matFor = (i: number) =>
      new THREE.MeshPhysicalMaterial({
        color: COLORS[(i === 0 ? palette.color_a : palette.color_b) ?? ""] ?? (i === 0 ? "#d8d2c4" : "#8a8a90"),
        ...(MATS[(i === 0 ? palette.mat_a : palette.mat_b) ?? ""] ?? MATS.matte),
      });
    parts.forEach((p, i) => {
      const geo = geometry(p.prim, p.size);
      const mat = matFor(i === 0 ? 0 : 1);
      const one = () => {
        const mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.set(...p.rot);
        return mesh;
      };
      const group = new THREE.Group();
      const n = p.copies?.count ?? 1;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        const mesh = one();
        const [x, y, z] = p.pos;
        if (p.copies && n > 1) {
          // Around the axis through the origin (y = vertical).
          const r = Math.hypot(x, p.copies.axis === "y" ? z : y) || Math.max(...p.size);
          if (p.copies.axis === "y") mesh.position.set(Math.cos(a) * r, y, Math.sin(a) * r);
          else if (p.copies.axis === "x") mesh.position.set(x, h / 2 + Math.cos(a) * r, Math.sin(a) * r);
          else mesh.position.set(Math.cos(a) * r, h / 2 + Math.sin(a) * r, z);
        } else mesh.position.set(x, y, z);
        group.add(mesh);
        if (p.mirror) {
          const mirror = mesh.clone();
          const idx = p.mirror === "x" ? "x" : p.mirror === "y" ? "y" : "z";
          mirror.position[idx] = idx === "y" ? h - mesh.position.y : -mesh.position[idx];
          group.add(mirror);
        }
      }
      scene.add(group);
    });

    const dispose = () => {
      renderer.dispose();
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose();
      });
    };
    if (still) {
      // One frame copied to an <img>, then the context is released: sixteen of these fit in a grid.
      controls.update();
      renderer.render(scene, camera);
      const img = document.createElement("img");
      img.src = renderer.domElement.toDataURL("image/png");
      img.alt = `${spec.title}: ${parts.length} parts`;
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
  }, [still, spec.title, parts, bounds.w, bounds.d, bounds.h, palette.color_a, palette.color_b, palette.mat_a, palette.mat_b, light]);

  return (
    <div className="asset">
      <div ref={host} className="asset-view" />
      {!still && <ul className="asset-parts">
        {parts.map((p) => (
          <li key={p.name} onMouseEnter={() => onPoint?.(p.scenario)} onMouseLeave={() => onPoint?.(null)}>
            <b>{cap(p.name)}</b> {p.prim} {p.size.join(" x ")}
            {p.copies && <i> x{p.copies.count} around {p.copies.axis}</i>}
            {p.mirror && <i> mirrored on {p.mirror}</i>}
            {p.mount && <i> on the {p.mount.side} of the {p.mount.parent}</i>}
          </li>
        ))}
        {!parts.length && <li>No geometry lines yet.</li>}
      </ul>}
    </div>
  );
}
