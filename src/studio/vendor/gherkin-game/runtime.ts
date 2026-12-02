// The runtime every compiled game-logic feature runs on (/free-ai/game-logic). A compiled game is a
// GameSpec (the Background: arena, view, player) plus a setup(game) function (kinds, placements and
// one handler per Scenario); this file is copied into the game's TypeScript download, and its
// JavaScript (runtime.gen.ts, from scripts/build-gherkin-game-runtime.mjs) into the preview page.
//
// Units are tiles; x, y are an entity's center, y grows downward. `step(dt, input)` advances the
// game with no DOM, which the tests use; `Game.run(canvas, spec, setup)` adds the canvas, keyboard,
// sound and the frame loop. Behaviour the Gherkin does not say is a fixed default here: losing a
// life or health makes the player safe for a second, a lost life refills health, no lives left ends
// the game unless a rule handles it, and things that leave the arena are removed.

export type Shape = "square" | "circle" | "triangle" | "diamond" | "star";
export type Size = "tiny" | "small" | "normal" | "big" | "wide" | "tall";
export type Edge = "top" | "bottom" | "left" | "right";
export type Dir = "up" | "down" | "left" | "right" | "forward";
export type MoveType = "still" | "patrol" | "patrol_v" | "chase" | "flee" | "wander" | "fall" | "bounce" | "fly";
export type At = "random" | { edge: Edge } | { place: string };

export type KindSpec = { color: string; shape: Shape; size: Size; move: MoveType; speed: number; solid: boolean };

export type GameSpec = {
  title: string;
  w: number;
  h: number;
  view: "top" | "side";
  gravity: "weak" | "normal" | "strong";
  background: string;
  walls: "none" | "all" | "open";
  floor: boolean;
  player: {
    color: string;
    shape: Shape;
    size: Size;
    start: string;
    speed: number;
    keys: "arrows" | "wasd" | "both";
    onlyX: boolean;
    jump: number;
    /** null = not said: one hidden life. */
    lives: number | null;
    health: number | null;
  };
  score: number;
  timer: number | null;
};

export type Entity = {
  id: number;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  speed: number;
  alive: boolean;
  /** Wander: seconds until the next turn. */
  turn: number;
  /** Fired edges, so an edge rule runs once per entity. */
  edges: string[];
};

export type Input = { held: Set<string>; pressed: Set<string> };

type Handler = () => void;
type One = (it: Entity) => void;
type Two = (a: Entity, b: Entity) => void;

const SIZES: Record<Size, [number, number]> = {
  tiny: [0.4, 0.4],
  small: [0.6, 0.6],
  normal: [0.85, 0.85],
  big: [1.3, 1.3],
  wide: [2.6, 0.6],
  tall: [0.6, 2.2],
};
const PLAYER_SIZES: Record<Size, [number, number]> = { ...SIZES, wide: [3, 0.5] };
const GRAVITY = { weak: 14, normal: 28, strong: 45 };
export const PALETTE: Record<string, string> = {
  red: "#ef4444", orange: "#f97316", yellow: "#facc15", green: "#22c55e", blue: "#3b82f6", purple: "#a855f7",
  pink: "#ec4899", white: "#f1f5f9", gray: "#94a3b8", black: "#1e293b", brown: "#a16207", cyan: "#22d3ee",
};
/** Keyboard names as the Gherkin says them -> KeyboardEvent.key, lowercased. */
export const KEY_NAMES: Record<string, string> = { space: " ", enter: "enter", shift: "shift", "up arrow": "arrowup" };

export class Game {
  spec: GameSpec;
  setup: (game: Game) => void;
  kinds: Map<string, KindSpec> = new Map();
  things: Entity[] = [];
  player!: Entity;
  score = 0;
  lives = 1;
  health = 0;
  timer: number | null = null;
  time = 0;
  state: "playing" | "won" | "lost" = "playing";
  carried: Set<string> = new Set();
  poweredFor = 0;
  safeFor = 0;
  dashFor = 0;
  facing: [number, number] = [0, -1];
  onGroundNow = false;
  messageText = "";
  messageFor = 0;
  shakeFor = 0;
  sounds: string[] = [];
  collectedCount: Map<string, number> = new Map();
  /** Handlers by trigger, in Scenario order. */
  touch: [string, One][] = [];
  hit: [string, string, Two][] = [];
  keys: [string, Handler][] = [];
  timers: { every: number; next: number; fn: Handler }[] = [];
  starts: Handler[] = [];
  timerOut: Handler[] = [];
  scores: [number, Handler][] = [];
  noneLeft: [string, Handler][] = [];
  healthZero: Handler[] = [];
  noLives: Handler[] = [];
  edgesOf: [string, Edge, One][] = [];
  playerEdges: [Edge, Handler][] = [];
  collected: [string, number, Handler][] = [];
  /** Error from a handler (shown, not swallowed). */
  error = "";
  private nextId = 1;
  private contacts: Set<string> = new Set();
  private seenKinds: Set<string> = new Set();
  private wasEmpty: Map<string, boolean> = new Map();
  private seed = 1;
  private touching: Entity | null = null;
  private timerFired = false;

  constructor(spec: GameSpec, setup: (game: Game) => void, seed = 1) {
    this.spec = spec;
    this.setup = setup;
    this.seed = seed;
    this.reset();
  }

  /** Starts over: the Background, then setup (kinds, placements, rules), then "the game starts". */
  reset() {
    const s = this.spec;
    this.kinds = new Map();
    this.things = [];
    this.score = s.score;
    this.lives = s.player.lives ?? 1;
    this.health = s.player.health ?? 0;
    this.timer = s.timer;
    this.time = 0;
    this.state = "playing";
    this.carried = new Set();
    this.poweredFor = this.safeFor = this.dashFor = this.messageFor = this.shakeFor = 0;
    this.messageText = "";
    this.collectedCount = new Map();
    this.touch = []; this.hit = []; this.keys = []; this.timers = []; this.starts = []; this.timerOut = []; this.scores = [];
    this.noneLeft = []; this.healthZero = []; this.noLives = []; this.edgesOf = []; this.playerEdges = []; this.collected = [];
    this.contacts = new Set();
    this.seenKinds = new Set();
    this.wasEmpty = new Map();
    this.timerFired = false;
    this.error = "";
    const [pw, ph] = PLAYER_SIZES[s.player.size];
    const [px, py] = this.placeAt(s.player.start, pw, ph);
    this.player = { id: 0, kind: "player", x: px, y: py, w: pw, h: ph, vx: 0, vy: 0, speed: s.player.speed, alive: true, turn: 0, edges: [] };
    this.setup(this);
    this.fire(this.starts);
  }

  // ---------------------------------------------------------------------------------------------
  // Setup: kinds and placements.

  kind(name: string, spec: Partial<KindSpec>) {
    const prev = this.kinds.get(name);
    this.kinds.set(name, { color: "gray", shape: "square", size: "normal", move: "still", speed: 0, solid: false, ...prev, ...spec });
  }

  private spec_(name: string): KindSpec {
    if (!this.kinds.has(name)) this.kind(name, {});
    return this.kinds.get(name)!;
  }

  /** `count` things at random places, in a row along an edge, or in rows at the top. */
  place(name: string, count: number, how: "random" | { row: Edge } | { grid: [number, number] } | { place: string }) {
    const k = this.spec_(name);
    const [w, h] = SIZES[k.size];
    if (how === "random") for (let i = 0; i < count; i++) this.add(name, ...this.randomSpot(w, h, k.solid));
    else if ("row" in how) {
      const edge = how.row;
      for (let i = 0; i < count; i++) {
        const t = (i + 1) / (count + 1);
        const along = edge === "top" || edge === "bottom" ? this.spec.w * t : this.spec.h * t;
        const inset = 1 + (edge === "top" || edge === "bottom" ? h : w) / 2;
        if (edge === "top") this.add(name, along, inset);
        else if (edge === "bottom") this.add(name, along, this.spec.h - inset - (this.spec.floor ? 1 : 0));
        else if (edge === "left") this.add(name, inset, along);
        else this.add(name, this.spec.w - inset, along);
      }
    } else if ("grid" in how) {
      const [rows, cols] = how.grid;
      const gap = Math.min(this.spec.w / (cols + 1), w + 0.4);
      const x0 = this.spec.w / 2 - (gap * (cols - 1)) / 2;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) this.add(name, x0 + c * gap, 1.5 + r * (h + 0.4));
    } else for (let i = 0; i < count; i++) this.add(name, ...this.placeAt(how.place, w, h));
  }

  add(name: string, x: number, y: number): Entity {
    const k = this.spec_(name);
    const [w, h] = SIZES[k.size];
    const e: Entity = { id: this.nextId++, kind: name, x, y, w, h, vx: 0, vy: 0, speed: k.speed, alive: true, turn: 0, edges: [] };
    this.startMoving(e, k);
    this.things.push(e);
    this.seenKinds.add(name);
    return e;
  }

  private startMoving(e: Entity, k: KindSpec) {
    const s = e.speed;
    if (k.move === "patrol") e.vx = this.rand() < 0.5 ? s : -s;
    else if (k.move === "patrol_v") e.vy = this.rand() < 0.5 ? s : -s;
    else if (k.move === "fall") e.vy = s;
    else if (k.move === "bounce") {
      const a = (this.rand() * 0.5 + 0.25) * Math.PI * (this.rand() < 0.5 ? 1 : -1);
      // Mostly upward or downward so a ball never crawls sideways forever.
      e.vx = Math.cos(a) * s * 0.7;
      e.vy = -Math.abs(Math.sin(a) * s);
    }
  }

  // Places: inset 1.5 tiles from the walls; side-view "bottom" places stand on the floor.
  placeAt(place: string, w = 0.85, h = 0.85): [number, number] {
    const W = this.spec.w, H = this.spec.h;
    const left = 1 + w / 2, right = W - 1 - w / 2, top = 1 + h / 2;
    const bottom = H - (this.spec.floor ? 1 : 0.5) - h / 2 - (this.spec.walls === "all" && !this.spec.floor ? 0.5 : 0);
    switch (place) {
      case "the top left corner": return [left, top];
      case "the top right corner": return [right, top];
      case "the bottom left corner": return [left, bottom];
      case "the bottom right corner": return [right, bottom];
      case "the top middle": return [W / 2, top];
      case "the bottom middle": return [W / 2, bottom];
      case "the left side": return [left, this.spec.view === "side" ? bottom : H / 2];
      case "the right side": return [right, this.spec.view === "side" ? bottom : H / 2];
      default: return [W / 2, H / 2];
    }
  }

  private randomSpot(w: number, h: number, solid: boolean): [number, number] {
    // Keep clear of the player's start; side-view platforms stay off the floor and the top row.
    for (let tries = 0; tries < 40; tries++) {
      const x = 1 + w / 2 + this.rand() * Math.max(0.1, this.spec.w - 2 - w);
      const y = solid && this.spec.view === "side" ? 2.5 + this.rand() * Math.max(0.1, this.spec.h - 5) : 1 + h / 2 + this.rand() * Math.max(0.1, this.spec.h - 2 - h - (this.spec.floor ? 1 : 0));
      if (Math.hypot(x - this.player.x, y - this.player.y) < 3) continue;
      if (this.things.some((o) => o.alive && Math.abs(o.x - x) < (o.w + w) / 2 + 0.2 && Math.abs(o.y - y) < (o.h + h) / 2 + 0.2)) continue;
      return [x, y];
    }
    return [1 + this.rand() * (this.spec.w - 2), 1 + this.rand() * (this.spec.h - 2)];
  }

  // ---------------------------------------------------------------------------------------------
  // Rules: one registration per Scenario.

  onTouch(kind: string, fn: One) { this.touch.push([kind, fn]); }
  onHit(a: string, b: string, fn: Two) { this.hit.push([a, b, fn]); }
  onKey(key: string, fn: Handler) { this.keys.push([KEY_NAMES[key] ?? key, fn]); }
  every(seconds: number, fn: Handler) { this.timers.push({ every: Math.max(0.1, seconds), next: Math.max(0.1, seconds), fn }); }
  onStart(fn: Handler) { this.starts.push(fn); }
  onTimerOut(fn: Handler) { this.timerOut.push(fn); }
  onScore(n: number, fn: Handler) { this.scores.push([n, fn]); }
  onNoneLeft(kind: string, fn: Handler) { this.noneLeft.push([kind, fn]); }
  onHealthZero(fn: Handler) { this.healthZero.push(fn); }
  onNoLives(fn: Handler) { this.noLives.push(fn); }
  onEdge(kind: string, edge: Edge, fn: One) { this.edgesOf.push([kind, edge, fn]); }
  onPlayerEdge(edge: Edge, fn: Handler) { this.playerEdges.push([edge, fn]); }
  onCollected(kind: string, n: number, fn: Handler) { this.collected.push([kind, n, fn]); }

  // ---------------------------------------------------------------------------------------------
  // Effects.

  remove(e: Entity) {
    if (!e.alive) return;
    e.alive = false;
    // Removed while the player touches it: it was collected.
    if (this.touching === e) {
      const before = this.collectedCount.get(e.kind) ?? 0;
      this.collectedCount.set(e.kind, before + 1);
      for (const [k, n, fn] of this.collected) if (k === e.kind && before < n && before + 1 >= n) this.call(fn);
    }
  }
  removeAll(kind: string) { for (const e of this.all(kind)) this.remove(e); }
  all(kind: string): Entity[] { return this.things.filter((e) => e.alive && e.kind === kind); }
  count(kind: string): number { return this.all(kind).length; }

  addScore(n: number) {
    const before = this.score;
    this.score += n;
    for (const [t, fn] of this.scores) if (before < t && this.score >= t) this.call(fn);
  }
  loseLife() {
    if (this.safeFor > 0 || this.state !== "playing") return;
    this.lives = Math.max(0, this.lives - 1);
    this.safeFor = 1;
    if (this.spec.player.health !== null) this.health = this.spec.player.health;
    if (this.lives === 0) {
      if (this.noLives.length) this.fire(this.noLives); else this.gameOver();
    }
  }
  gainLife() { this.lives++; }
  loseHealth(n: number) {
    if (this.safeFor > 0 || this.state !== "playing") return;
    this.health = Math.max(0, this.health - n);
    if (this.health > 0) { this.safeFor = 1; return; }
    if (this.healthZero.length) this.fire(this.healthZero);
    else { this.safeFor = 0; this.loseLife(); }
    this.safeFor = Math.max(this.safeFor, 1);
  }
  gainHealth(n: number) { this.health = this.spec.player.health === null ? this.health + n : Math.min(this.spec.player.health, this.health + n); }
  win() { if (this.state === "playing") this.state = "won"; }
  gameOver() { if (this.state === "playing") this.state = "lost"; }
  toStart() {
    const [x, y] = this.placeAt(this.spec.player.start, this.player.w, this.player.h);
    Object.assign(this.player, { x, y, vx: 0, vy: 0 });
  }
  carry(name: string) { this.carried.add(name); }
  drop(name: string) { this.carried.delete(name); }
  carrying(name: string) { return this.carried.has(name); }
  powerUp(seconds: number) { this.poweredFor = seconds; }
  get powered() { return this.poweredFor > 0; }
  onGround() { return this.spec.view === "top" || this.onGroundNow; }

  /** A thing of `kind` leaves the player moving `dir` at the kind's speed (10 if it has none). */
  shoot(kind: string, dir: Dir) {
    const k = this.spec_(kind);
    const [dx, dy] = dir === "up" ? [0, -1] : dir === "down" ? [0, 1] : dir === "left" ? [-1, 0] : dir === "right" ? [1, 0] : this.facing;
    const e = this.add(kind, this.player.x + dx * (this.player.w / 2 + 0.3), this.player.y + dy * (this.player.h / 2 + 0.3));
    const s = k.speed || 10;
    e.vx = dx * s; e.vy = dy * s;
  }
  spawn(kind: string, at: At): Entity {
    const k = this.spec_(kind);
    const [w, h] = SIZES[k.size];
    if (at === "random") return this.add(kind, ...this.randomSpot(w, h, k.solid));
    if ("place" in at) return this.add(kind, ...this.placeAt(at.place, w, h));
    const r = this.rand();
    const e = at.edge === "top" ? this.add(kind, 1 + r * (this.spec.w - 2), h / 2)
      : at.edge === "bottom" ? this.add(kind, 1 + r * (this.spec.w - 2), this.spec.h - h / 2 - (this.spec.floor ? 1 : 0))
      : at.edge === "left" ? this.add(kind, w / 2, 1 + r * (this.spec.h - 2))
      : this.add(kind, this.spec.w - w / 2, 1 + r * (this.spec.h - 2));
    // Coming in from an edge counts as on screen already; only the far edge fires.
    return e;
  }
  spawnMany(kind: string, n: number) { for (let i = 0; i < n; i++) this.spawn(kind, "random"); }
  jump() {
    if (this.spec.view !== "side" || !this.onGroundNow) return;
    this.player.vy = -Math.sqrt(2 * GRAVITY[this.spec.gravity] * (this.spec.player.jump + 0.4));
    this.onGroundNow = false;
  }
  dash() { this.dashFor = 0.18; }
  /** Every thing of `kind` (now and later) moves 25% faster. */
  faster(kind: string) {
    const k = this.spec_(kind);
    k.speed = (k.speed || 3) * 1.25;
    for (const e of this.all(kind)) { e.vx *= 1.25; e.vy *= 1.25; e.speed = k.speed; }
  }
  addTime(n: number) { if (this.timer !== null) this.timer += n; }
  sound(name: string) { this.sounds.push(name); }
  message(text: string) { this.messageText = text; this.messageFor = 2.5; }
  shake() { this.shakeFor = 0.3; }

  /** `e` bounces off `off`: the shallower overlap axis flips; off the player it always goes up. */
  bounce(e: Entity, off: Entity = this.player) {
    if (off === this.player) {
      const s = Math.hypot(e.vx, e.vy) || e.speed || 5;
      const t = Math.max(-0.8, Math.min(0.8, (e.x - off.x) / (off.w / 2 + e.w / 2)));
      e.vx = s * t; e.vy = -Math.sqrt(Math.max(0.2, s * s - e.vx * e.vx));
      e.y = off.y - (off.h + e.h) / 2 - 0.01;
      return;
    }
    const ox = (e.w + off.w) / 2 - Math.abs(e.x - off.x);
    const oy = (e.h + off.h) / 2 - Math.abs(e.y - off.y);
    if (ox < oy) { e.vx = Math.sign(e.x - off.x || 1) * Math.abs(e.vx); }
    else { e.vy = Math.sign(e.y - off.y || 1) * Math.abs(e.vy); }
  }
  /** Things of `kind` turn around (a bounce with nothing to bounce off). */
  reverse(kind: string) { for (const e of this.all(kind)) { e.vx = -e.vx; e.vy = -e.vy; } }
  pushBack(from?: Entity) {
    const p = this.player;
    let dx = from ? p.x - from.x : -this.facing[0];
    let dy = from ? p.y - from.y : -this.facing[1];
    const d = Math.hypot(dx, dy) || 1;
    dx /= d; dy /= d;
    p.x += dx * 1.5; p.y += this.spec.view === "side" ? Math.min(0, dy * 1.5) : dy * 1.5;
    this.clampPlayer();
  }
  moveRandom(e: Entity) { [e.x, e.y] = this.randomSpot(e.w, e.h, this.spec_(e.kind).solid); }
  moveAllRandom(kind: string) { for (const e of this.all(kind)) this.moveRandom(e); }

  // ---------------------------------------------------------------------------------------------
  // The loop.

  step(dt: number, input: Input) {
    if (this.state !== "playing") return;
    dt = Math.min(dt, 0.05);
    this.time += dt;
    for (const name of [...input.pressed]) for (const [k, fn] of this.keys) if (k === name) this.call(fn);
    this.movePlayer(dt, input);
    for (const e of this.things) if (e.alive) this.moveThing(e, dt);
    this.collide();
    this.checkEdges();
    this.things = this.things.filter((e) => e.alive);
    for (const t of this.timers) {
      t.next -= dt;
      while (t.next <= 0 && this.state === "playing") { t.next += t.every; this.call(t.fn); }
    }
    if (this.timer !== null && !this.timerFired) {
      this.timer = Math.max(0, this.timer - dt);
      if (this.timer === 0) { this.timerFired = true; this.fire(this.timerOut); }
    }
    for (const [kind, fn] of this.noneLeft) {
      const empty = this.count(kind) === 0;
      // Fires when the last one goes, not for kinds that start empty ("there are no rocks yet").
      if (empty && this.wasEmpty.get(kind) === false) this.call(fn);
      this.wasEmpty.set(kind, empty);
    }
    this.poweredFor = Math.max(0, this.poweredFor - dt);
    this.safeFor = Math.max(0, this.safeFor - dt);
    this.messageFor = Math.max(0, this.messageFor - dt);
    this.shakeFor = Math.max(0, this.shakeFor - dt);
  }

  private keyDown(input: Input, names: string[]) { return names.some((n) => input.held.has(n)); }

  private movePlayer(dt: number, input: Input) {
    const p = this.player, s = this.spec.player;
    const arrows = s.keys !== "wasd", wasd = s.keys !== "arrows";
    const k = (arrow: string, letter: string) => this.keyDown(input, [...(arrows ? [arrow] : []), ...(wasd ? [letter] : [])]);
    let dx = (k("arrowright", "d") ? 1 : 0) - (k("arrowleft", "a") ? 1 : 0);
    let dy = this.spec.view === "side" || s.onlyX ? 0 : (k("arrowdown", "s") ? 1 : 0) - (k("arrowup", "w") ? 1 : 0);
    if (dx || dy) this.facing = [dx && dy ? dx / Math.SQRT2 : dx, dx && dy ? dy / Math.SQRT2 : dy];
    const d = Math.hypot(dx, dy) || 1;
    const boost = this.dashFor > 0 ? 3.5 : 1;
    if (this.dashFor > 0 && !dx && !dy) { dx = this.facing[0]; dy = this.spec.view === "side" ? 0 : this.facing[1]; }
    this.dashFor = Math.max(0, this.dashFor - dt);
    p.x += (dx / d) * s.speed * boost * dt;
    if (this.spec.view === "side") {
      p.vy += GRAVITY[this.spec.gravity] * dt;
      p.y += p.vy * dt;
    } else p.y += (dy / d) * s.speed * boost * dt;
    this.onGroundNow = false;
    this.solidsPush(p);
    this.clampPlayer();
  }

  private clampPlayer() {
    const p = this.player, W = this.spec.w, H = this.spec.h;
    p.x = Math.max(p.w / 2, Math.min(W - p.w / 2, p.x));
    if (p.y - p.h / 2 < 0) { p.y = p.h / 2; if (p.vy < 0) p.vy = 0; }
    const floorY = this.spec.floor ? H - 1 : H;
    const open = this.spec.view === "side" && !this.spec.floor;
    if (!open && p.y + p.h / 2 > floorY) { p.y = floorY - p.h / 2; p.vy = 0; this.onGroundNow = true; }
  }

  /** Pushes the player out of solid things along the shallower axis; landing on top grounds it. */
  private solidsPush(p: Entity) {
    for (const e of this.things) {
      if (!e.alive || !this.spec_(e.kind).solid) continue;
      const ox = (p.w + e.w) / 2 - Math.abs(p.x - e.x);
      const oy = (p.h + e.h) / 2 - Math.abs(p.y - e.y);
      if (ox <= 0 || oy <= 0) continue;
      if (ox < oy && this.spec.view === "top") p.x += Math.sign(p.x - e.x || 1) * ox;
      else if (ox < oy && Math.abs(p.vy) < 1) p.x += Math.sign(p.x - e.x || 1) * ox;
      else {
        const up = p.y < e.y;
        p.y += (up ? -1 : 1) * oy;
        if (up) { if (p.vy > 0) p.vy = 0; this.onGroundNow = true; } else if (p.vy < 0) p.vy = 0;
      }
    }
  }

  private moveThing(e: Entity, dt: number) {
    const k = this.spec_(e.kind), p = this.player, W = this.spec.w, H = this.spec.h;
    if (k.move === "chase" || k.move === "flee") {
      const dx = p.x - e.x, dy = p.y - e.y, d = Math.hypot(dx, dy) || 1;
      const sign = k.move === "chase" ? 1 : -1;
      e.x += (sign * dx / d) * e.speed * dt;
      e.y += (sign * dy / d) * e.speed * dt;
      e.x = Math.max(e.w / 2, Math.min(W - e.w / 2, e.x));
      e.y = Math.max(e.h / 2, Math.min(H - e.h / 2, e.y));
      return;
    }
    if (k.move === "wander") {
      e.turn -= dt;
      if (e.turn <= 0) {
        const a = this.rand() * Math.PI * 2;
        e.vx = Math.cos(a) * e.speed; e.vy = this.spec.view === "side" ? 0 : Math.sin(a) * e.speed;
        e.turn = 1 + this.rand() * 1.5;
      }
    }
    e.x += e.vx * dt;
    e.y += e.vy * dt;
    // Walkers and bouncers stay in; falling things and shots leave (and fire edge rules).
    if (k.move === "patrol" || k.move === "patrol_v" || k.move === "wander") {
      if (e.x - e.w / 2 < 0 || e.x + e.w / 2 > W) { e.vx = -e.vx; e.x = Math.max(e.w / 2, Math.min(W - e.w / 2, e.x)); }
      if (e.y - e.h / 2 < 0 || e.y + e.h / 2 > H) { e.vy = -e.vy; e.y = Math.max(e.h / 2, Math.min(H - e.h / 2, e.y)); }
    }
    if (k.move === "bounce") {
      const openBottom = this.spec.walls === "open";
      if (e.x - e.w / 2 < 0) { e.x = e.w / 2; e.vx = Math.abs(e.vx); }
      if (e.x + e.w / 2 > W) { e.x = W - e.w / 2; e.vx = -Math.abs(e.vx); }
      if (e.y - e.h / 2 < 0) { e.y = e.h / 2; e.vy = Math.abs(e.vy); }
      const floor = this.spec.floor ? H - 1 : H;
      if (!openBottom && e.y + e.h / 2 > floor) { e.y = floor - e.h / 2; e.vy = -Math.abs(e.vy); }
    }
  }

  private overlap(a: Entity, b: Entity, pad = 0) {
    return Math.abs(a.x - b.x) < (a.w + b.w) / 2 + pad && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + pad;
  }

  /** Touch and hit rules fire when contact starts, not every frame of it. */
  private collide() {
    const now = new Set<string>();
    const p = this.player;
    const things = this.things.slice();
    for (const e of things) {
      if (!e.alive || !this.overlap(p, e, 0.06)) continue;
      const key = `p:${e.id}`;
      now.add(key);
      if (this.contacts.has(key)) continue;
      this.touching = e;
      for (const [kind, fn] of this.touch) if (kind === e.kind && e.alive && this.state === "playing") this.call(() => fn(e));
      this.touching = null;
    }
    if (this.hit.length) {
      for (const a of things) for (const b of things) {
        if (a === b || !a.alive || !b.alive || !this.overlap(a, b)) continue;
        for (const [ka, kb, fn] of this.hit) {
          if (a.kind !== ka || b.kind !== kb) continue;
          const key = `h:${a.id}:${b.id}`;
          now.add(key);
          if (!this.contacts.has(key) && a.alive && b.alive) this.call(() => fn(a, b));
        }
      }
    }
    this.contacts = now;
  }

  private checkEdges() {
    const W = this.spec.w, H = this.spec.h;
    const past = (e: Entity, edge: Edge) => edge === "top" ? e.y < 0 : edge === "bottom" ? e.y > H : edge === "left" ? e.x < 0 : e.x > W;
    for (const e of this.things) {
      if (!e.alive) continue;
      for (const [kind, edge, fn] of this.edgesOf) {
        if (kind !== e.kind || e.edges.includes(edge)) continue;
        // A wall on that side keeps things in, so its edge cannot be reached... except the open bottom.
        if (past(e, edge)) { e.edges.push(edge); this.call(() => fn(e)); }
      }
      if (e.alive && (e.x < -e.w || e.x > W + e.w || e.y < -e.h || e.y > H + e.h)) e.alive = false;
    }
    const p = this.player;
    if (this.spec.view === "side" && !this.spec.floor && p.y - p.h / 2 > H) {
      const fns = this.playerEdges.filter(([edge]) => edge === "bottom").map(([, fn]) => fn);
      if (fns.length) this.fire(fns);
      if (p.y - p.h / 2 > H) this.toStart();
    }
  }

  private fire(fns: Handler[]) { for (const fn of fns) this.call(fn); }
  private call(fn: Handler) {
    if (this.error) return;
    try { fn(); } catch (e) { this.error = e instanceof Error ? e.message : String(e); this.state = "lost"; }
  }
  rand() {
    // mulberry32, so a seeded game (tests) plays the same way every time.
    let t = (this.seed = (this.seed + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  // ---------------------------------------------------------------------------------------------
  // Browser: canvas, keyboard, sound.

  static run(canvas: HTMLCanvasElement, spec: GameSpec, setup: (game: Game) => void): Game {
    const game = new Game(spec, setup, (Math.random() * 2 ** 31) | 0);
    const ctx = canvas.getContext("2d")!;
    const held = new Set<string>();
    let pressed = new Set<string>();
    const name = (e: KeyboardEvent) => e.key.toLowerCase();
    addEventListener("keydown", (e) => {
      const n = name(e);
      if (n === "r" && game.state !== "playing") { game.reset(); return; }
      if (!held.has(n)) pressed.add(n);
      held.add(n);
      if ([" ", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(n)) e.preventDefault();
    });
    addEventListener("keyup", (e) => held.delete(name(e)));
    addEventListener("blur", () => held.clear());
    let audio: AudioContext | null = null;
    const beep = (s: string) => {
      try {
        audio = audio ?? new AudioContext();
        let h = 0;
        for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
        const o = audio.createOscillator(), g = audio.createGain();
        o.type = (["square", "triangle", "sawtooth", "sine"] as OscillatorType[])[Math.abs(h) % 4];
        o.frequency.value = 220 + (Math.abs(h) % 660);
        g.gain.setValueAtTime(0.08, audio.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.18);
        o.connect(g).connect(audio.destination);
        o.start(); o.stop(audio.currentTime + 0.2);
      } catch { /* no audio device: silent */ }
    };
    const tile = Math.max(8, Math.floor(Math.min(960 / spec.w, 600 / spec.h)));
    const HUD = 28;
    canvas.width = spec.w * tile;
    canvas.height = spec.h * tile + HUD;
    let last = performance.now();
    const frame = (now: number) => {
      game.step((now - last) / 1000, { held, pressed });
      last = now;
      pressed = new Set();
      for (const s of game.sounds.splice(0)) beep(s);
      draw(ctx, game, tile, HUD);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    return game;
  }
}

function color(name: string) { return PALETTE[name] ?? name; }

function shape(ctx: CanvasRenderingContext2D, s: Shape, x: number, y: number, w: number, h: number) {
  ctx.beginPath();
  if (s === "circle") ctx.ellipse(x, y, w / 2, h / 2, 0, 0, Math.PI * 2);
  else if (s === "triangle") { ctx.moveTo(x, y - h / 2); ctx.lineTo(x + w / 2, y + h / 2); ctx.lineTo(x - w / 2, y + h / 2); ctx.closePath(); }
  else if (s === "diamond") { ctx.moveTo(x, y - h / 2); ctx.lineTo(x + w / 2, y); ctx.lineTo(x, y + h / 2); ctx.lineTo(x - w / 2, y); ctx.closePath(); }
  else if (s === "star") {
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 0.42 : 1, a = -Math.PI / 2 + (i * Math.PI) / 5;
      ctx.lineTo(x + Math.cos(a) * (w / 2) * r, y + Math.sin(a) * (h / 2) * r);
    }
    ctx.closePath();
  } else ctx.rect(x - w / 2, y - h / 2, w, h);
}

function draw(ctx: CanvasRenderingContext2D, g: Game, tile: number, hud: number) {
  const s = g.spec, W = s.w * tile, H = s.h * tile;
  ctx.save();
  ctx.fillStyle = "#0b0f17";
  ctx.fillRect(0, 0, W, H + hud);
  ctx.translate(g.shakeFor > 0 ? (Math.random() - 0.5) * 8 : 0, hud);
  ctx.fillStyle = s.background === "default" ? "#111827" : color(s.background);
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#475569";
  if (s.floor) ctx.fillRect(0, H - tile, W, tile);
  if (s.walls !== "none") {
    ctx.fillRect(0, 0, W, 3); ctx.fillRect(0, 0, 3, H); ctx.fillRect(W - 3, 0, 3, H);
    if (s.walls === "all") ctx.fillRect(0, H - 3, W, 3);
  }
  for (const e of g.things) {
    const k = g.kinds.get(e.kind)!;
    ctx.fillStyle = color(k.color);
    shape(ctx, k.shape, e.x * tile, e.y * tile, e.w * tile, e.h * tile);
    ctx.fill();
  }
  const p = g.player;
  if (!(g.safeFor > 0 && Math.floor(g.time * 12) % 2)) {
    ctx.fillStyle = color(s.player.color);
    shape(ctx, s.player.shape, p.x * tile, p.y * tile, p.w * tile, p.h * tile);
    ctx.fill();
    ctx.lineWidth = g.powered ? 4 : 2;
    ctx.strokeStyle = g.powered ? "#fde047" : "rgba(255,255,255,0.85)";
    ctx.stroke();
  }
  ctx.restore();
  // HUD
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "bold 14px ui-monospace, monospace";
  ctx.textBaseline = "middle";
  const parts = [s.title.toUpperCase(), `SCORE ${g.score}`];
  if (s.player.lives !== null) parts.push(`LIVES ${g.lives}`);
  if (s.player.health !== null) parts.push(`HEALTH ${g.health}`);
  if (g.timer !== null) parts.push(`TIME ${Math.ceil(g.timer)}`);
  if (g.carried.size) parts.push(`CARRYING ${[...g.carried].join(", ").toUpperCase()}`);
  if (g.powered) parts.push(`POWER ${Math.ceil(g.poweredFor)}`);
  ctx.fillText(parts.join("   "), 8, hud / 2);
  const center = (text: string, size: number, y: number) => {
    ctx.font = `bold ${size}px ui-monospace, monospace`;
    ctx.textAlign = "center";
    ctx.fillText(text, W / 2, y);
    ctx.textAlign = "left";
  };
  if (g.messageFor > 0) center(g.messageText.toUpperCase(), 22, hud + 40);
  if (g.state !== "playing") {
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    ctx.fillRect(0, hud, W, H);
    ctx.fillStyle = g.state === "won" ? "#86efac" : "#fca5a5";
    center(g.error ? "RULE ERROR" : g.state === "won" ? "YOU WIN" : "GAME OVER", 40, hud + H / 2 - 10);
    ctx.fillStyle = "#e2e8f0";
    center(g.error || "PRESS R TO PLAY AGAIN", 14, hud + H / 2 + 26);
  }
}
