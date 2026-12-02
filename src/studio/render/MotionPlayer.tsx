// motion_video: a Konva stage driven by one pure function, frameAt(t). The spec becomes a list of
// cues (time, what happens, which scenario said so); the player only scrubs t. Cue markers on the
// timeline point back at their scenario.
import Konva from "konva";
import { useEffect, useMemo, useRef, useState } from "react";
import { type RenderProps, cap, first, lines } from "./util.ts";

const COLORS: Record<string, string> = {
  "deep navy": "#0f1b3d", charcoal: "#1d1d1f", "warm cream": "#f3e9d6", slate: "#2f3a48", midnight: "#0b0d1a",
  coral: "#ff6f61", cyan: "#2bd4e6", amber: "#ffb627", emerald: "#2ecc8f", violet: "#9b6bff",
};
const colorOf = (name: string | undefined, dflt: string) => (name && COLORS[name.toLowerCase()]) || dflt;

type Cue =
  | { t: number; ms: number; scenario: number; kind: "enter"; layer: string; how: string }
  | { t: number; ms: number; scenario: number; kind: "layout"; place: Record<string, string> }
  | { t: number; ms: number; scenario: number; kind: "cross"; how: string }
  | { t: number; ms: number; scenario: number; kind: "highlight" }
  | { t: number; ms: number; scenario: number; kind: "zoom"; z0: number; z1: number }
  | { t: number; ms: number; scenario: number; kind: "exit" };

function cuesOf(ls: ReturnType<typeof lines>): Cue[] {
  const cues: Cue[] = [];
  const whenAt = new Map<number, number>();
  for (const l of ls) {
    if (l.m && /^w\./.test(l.m.key) && l.m.slots.time !== undefined) whenAt.set(l.scenario, Number(l.m.slots.time));
  }
  for (const l of ls) {
    const m = l.m;
    if (!m || !/^t_\./.test(m.key)) continue;
    const t = whenAt.get(l.scenario) ?? 0;
    const s = m.slots;
    const ms = Number(s.ms) || 600;
    const base = { t, ms, scenario: l.scenario };
    if (m.key === "t_.enter") cues.push({ ...base, kind: "enter", layer: s.layer, how: s.transition });
    else if (m.key === "t_.layout") cues.push({ ...base, ms: 0, kind: "layout", place: { [s.layer_a]: s.pos_a, [s.layer_b]: s.pos_b } });
    else if (m.key === "t_.cross") cues.push({ ...base, kind: "cross", how: s.transition });
    else if (m.key === "t_.highlight") cues.push({ ...base, ms: 900, kind: "highlight" });
    else if (m.key === "t_.zoom") cues.push({ ...base, kind: "zoom", z0: Number(s.z0) || 1, z1: Number(s.z1) || 1 });
    else if (m.key === "t_.exit") cues.push({ ...base, kind: "exit" });
  }
  return cues.sort((a, b) => a.t - b.t);
}

/** Normalized anchor for a position name. */
function anchor(pos: string | undefined): [number, number] {
  const p = (pos ?? "center").toLowerCase();
  const x = p.includes("left") ? 0.28 : p.includes("right") || p.includes("corner") ? 0.72 : 0.5;
  const y = p.includes("top") ? 0.28 : p.includes("bottom") ? 0.74 : 0.5;
  return [x, y];
}

const ease = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);

export function MotionPlayer({ spec, onPoint, still }: RenderProps) {
  const ls = useMemo(() => lines("motion_video", spec), [spec]);
  const canvas = first(ls, "g.canvas");
  const dur = Number(first(ls, "g.duration").dur) || 15;
  const palette = first(ls, "g.palette");
  const layer = first(ls, "g.layer");
  const font = first(ls, "g.font").font ?? "inter sans";
  const cues = useMemo(() => cuesOf(ls), [ls]);
  const [w, h] = (canvas.aspect ?? "16:9").split(":").map(Number);
  const host = useRef<HTMLDivElement>(null);
  const stageRef = useRef<{ stage: Konva.Stage; draw: (t: number) => void } | null>(null);
  // A still shows the frame just after the cards are in.
  const [t, setT] = useState(() => (still ? Math.min(dur, (cues.find((c) => c.kind === "enter")?.t ?? 0) + 1.2) : 0));
  const [playing, setPlaying] = useState(!still);
  const layerA = layer.layer_a ?? "headline text";
  const layerB = layer.layer_b ?? "logo badge";

  // Build the stage once per spec.
  useEffect(() => {
    const el = host.current!;
    const width = Math.min(el.clientWidth || 480, (w >= h ? 560 : 300));
    const height = Math.round((width * h) / w);
    const layers = [layerA, layerB];
    const stage = new Konva.Stage({ container: el, width, height });
    const L = new Konva.Layer();
    stage.add(L);
    const bg = colorOf(palette.bg_color, "#16161a");
    const accent = colorOf(palette.accent, "#ff6f61");
    const light = ["#f3e9d6"].includes(bg);
    const ink = light ? "#1d1d1f" : "#f5f5f2";
    const world = new Konva.Group();
    L.add(new Konva.Rect({ width, height, fill: bg }));
    L.add(world);
    const sweep = new Konva.Rect({ height: height * 0.12, fill: accent, opacity: 0.85, cornerRadius: 4 });
    world.add(sweep);
    const title = new Konva.Text({ text: cap(spec.title.replace(/ motion$/i, "")), fontSize: Math.round(width / 13), fontFamily: `${font}, system-ui, sans-serif`, fontStyle: "bold", fill: ink, width: width * 0.8, align: "center" });
    world.add(title);
    const cards = layers.map((name, i) => {
      const g = new Konva.Group();
      const cw = width * 0.34, ch = height * 0.22;
      g.add(new Konva.Rect({ width: cw, height: ch, cornerRadius: 10, fill: i === 0 ? accent : ink, opacity: i === 0 ? 0.92 : 0.14, stroke: ink, strokeWidth: i === 0 ? 0 : 1 }));
      g.add(new Konva.Text({ text: name, width: cw, height: ch, align: "center", verticalAlign: "middle", fontSize: Math.max(11, width / 36), fontFamily: "ui-monospace, monospace", fill: i === 0 ? bg : ink }));
      g.offset({ x: cw / 2, y: ch / 2 });
      world.add(g);
      return g;
    });
    const wipe = new Konva.Rect({ width, height, fill: accent, opacity: 0 });
    const fade = new Konva.Rect({ width, height, fill: bg, opacity: 0 });
    L.add(wipe, fade);

    const draw = (time: number) => {
      // Layout: the latest layout cue at or before t, else defaults.
      const place: Record<string, string> = {};
      for (const c of cues) if (c.kind === "layout" && c.t <= time) Object.assign(place, c.place);
      cards.forEach((g, i) => {
        const name = layers[i];
        const [ax, ay] = anchor(place[name] ?? (i === 0 ? "left half" : "right half"));
        const enter = cues.find((c) => c.kind === "enter" && c.layer === name);
        const p = enter ? ease((time - enter.t) / (enter.ms / 1000)) : 1;
        const how = enter && enter.kind === "enter" ? enter.how : "";
        g.position({ x: ax * width - (how.includes("left") ? (1 - p) * width * 0.4 : 0), y: ay * height + (how.includes("bottom") ? (1 - p) * height * 0.4 : 0) + height * 0.08 });
        g.opacity(enter ? p : 1);
        g.scale({ x: how.includes("scale") ? 0.6 + 0.4 * p : 1, y: how.includes("scale") ? 0.6 + 0.4 * p : 1 });
      });
      title.position({ x: width * 0.1, y: height * 0.16 });
      // Highlight: a sweep behind the title for 0.9 s after its cue.
      const hl = [...cues].reverse().find((c) => c.kind === "highlight" && c.t <= time);
      const hp = hl ? (time - hl.t) / 0.9 : 2;
      sweep.position({ x: width * 0.1, y: height * 0.16 });
      sweep.width(hp >= 0 && hp <= 1.6 ? width * 0.8 * ease(Math.min(1, hp)) : 0);
      // Zoom: the latest zoom cue, eased between z0 and z1.
      const z = [...cues].reverse().find((c) => c.kind === "zoom" && c.t <= time);
      const s = z && z.kind === "zoom" ? z.z0 + (z.z1 - z.z0) * ease((time - z.t) / (z.ms / 1000)) : 1;
      world.scale({ x: s, y: s });
      world.offset({ x: (width * (s - 1)) / (2 * s), y: (height * (s - 1)) / (2 * s) });
      // Cross-transition: an accent flash over its duration.
      const x = cues.find((c) => c.kind === "cross" && time >= c.t && time <= c.t + c.ms / 1000);
      wipe.opacity(x ? 0.6 * Math.sin(Math.PI * ((time - x.t) / (x.ms / 1000))) : 0);
      // Exit: fade everything to the background.
      const e = cues.find((c) => c.kind === "exit" && c.t <= time);
      fade.opacity(e ? ease((time - e.t) / (e.ms / 1000)) : 0);
      L.batchDraw();
    };
    stageRef.current = { stage, draw };
    draw(still ? t : 0);
    return () => {
      stage.destroy();
      stageRef.current = null;
    };
  }, [spec, cues, w, h, palette.bg_color, palette.accent, font, layerA, layerB]);

  // Playback clock.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      setT((prev) => {
        const next = prev + (now - last) / 1000;
        return next > dur ? 0 : next;
      });
      last = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, dur]);

  useEffect(() => stageRef.current?.draw(t), [t]);

  return (
    <div className="motion">
      <div ref={host} className="motion-stage" />
      {!still && <><div className="motion-bar">
        <button onClick={() => setPlaying((p) => !p)}>{playing ? "Pause" : "Play"}</button>
        <div className="motion-track">
          <input type="range" min={0} max={dur} step={0.01} value={t} onChange={(e) => (setPlaying(false), setT(Number(e.target.value)))} aria-label="Playhead" />
          {cues.map((c, k) => (
            <button key={k} className="cue" style={{ left: `${(c.t / dur) * 100}%` }} title={`${c.t}s ${c.kind}: ${cap(spec.scenarios[c.scenario]?.title ?? "")}`} onClick={() => (setPlaying(false), setT(c.t))} onMouseEnter={() => onPoint?.(c.scenario)} onMouseLeave={() => onPoint?.(null)} />
          ))}
        </div>
        <span className="motion-time">
          {t.toFixed(1)} / {dur}s
        </span>
      </div>
      <p className="motion-meta">
        {canvas.aspect ?? "16:9"} · {cues.length} cues · {font}
      </p></>}
    </div>
  );
}
