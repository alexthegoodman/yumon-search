// Game-logic Gherkin -> a playable game (/free-ai/game-logic). The Background is the world (arena,
// view, player, the things in it and how they move); each Scenario is one rule: a trigger (When),
// guards (Given) and effects (Then). Every line is matched against the templates Yumon was trained
// on (templates.ts, copied from yumon-pet scripts/gherkin/game_logic.mjs) and becomes either a
// field of the GameSpec or a line of TypeScript inside the rule's handler. The output is real code:
// `setup(game)` registers one handler per Scenario on the runtime in runtime.ts.
//
// Lines are matched lowercase. A line no template knows is reported (and left out), never guessed.
import { COLORS, DIRS, EDGES, KEYS, PLACES, SHAPES, SINGULAR, SIZES, STEP_TEMPLATES, STRENGTHS, singularize } from "./templates.ts";
import type { GameSpec, KindSpec, MoveType, Size } from "./runtime.ts";

export type Section = "setup" | "guard" | "trigger" | "effect";
export type Match = { key: string; slots: Record<string, string> };
export type LineReport = { line: number; text: string; section: Section; key?: string; note?: string };
/** What one Scenario became: its trigger, the thing kinds it names, its guard and effect templates. */
export type RuleInfo = { title: string; trigger: string; on: Match; kinds: string[]; guards: Match[]; effects: Match[] };

export type CompiledGame = {
  title: string;
  spec: GameSpec;
  kinds: Map<string, Partial<KindSpec>>;
  /** setup(game) as TypeScript and as JavaScript (same code without the type annotation). */
  setupTs: string;
  setupJs: string;
  rules: number;
  ruleList: RuleInfo[];
  lines: LineReport[];
  /** Lines that matched nothing, or matched in a place they do nothing. */
  unmatched: LineReport[];
  notes: string[];
};

// ---------------------------------------------------------------------------------------------
// Templates -> matchers.

const alt = (xs: readonly string[]) => `(${xs.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
const NOUN = "([a-z][a-z' -]*?)";
const SLOT: Record<string, string> = {
  n: "(\\d+)", m: "(\\d+)",
  thing: NOUN, things: NOUN, thing2: NOUN,
  a_thing: `(?:an?|the) ${NOUN}`, a_thing2: `(?:an?|the) ${NOUN}`,
  color: alt(COLORS), a_color: `an? ${alt(COLORS)}`, shape: alt(SHAPES), place: alt(PLACES), edge: alt(EDGES), key: alt(KEYS),
  size: alt(SIZES), strength: alt(STRENGTHS), dir: alt(DIRS),
  sound: '([^"]*)', text: '([^"]*)',
};
const SECTION_OF = (key: string): Section[] =>
  key.startsWith("w.") ? ["trigger"] : key.startsWith("t_.") ? ["effect"] : GUARDS.has(key) ? ["guard"] : ["setup"];
const GUARDS = new Set(["g.carrying", "g.not_carrying", "g.powered", "g.not_powered", "g.score_least", "g.on_ground"]);

type Matcher = { key: string; re: RegExp; slots: string[]; literal: number; sections: Section[] };
let MATCHERS: Matcher[] | null = null;
function matchers(): Matcher[] {
  if (MATCHERS) return MATCHERS;
  const out: Matcher[] = [];
  for (const [key, tpl] of Object.entries(STEP_TEMPLATES)) {
    let one = tpl;
    for (const [many, single] of SINGULAR) one = one.replace(many, single);
    for (const t of new Set([tpl, one])) {
      const slots: string[] = [];
      const src = t.toLowerCase().split(/(\{\w+\})/).map((part) => {
        const m = /^\{(\w+)\}$/.exec(part);
        if (!m) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        slots.push(m[1]);
        return SLOT[m[1]] ?? NOUN;
      }).join("");
      out.push({ key, re: new RegExp(`^${src}$`), slots, literal: t.replace(/\{\w+\}/g, "").length, sections: SECTION_OF(key) });
    }
  }
  // Most literal text first, so "the player is carrying the key" is never read as a looser template.
  MATCHERS = out.sort((a, b) => b.literal - a.literal);
  return MATCHERS;
}

/** The template a step line (without its keyword) matches in `section`, with its slot values. */
export function matchLine(text: string, section: Section): Match | null {
  const clean = text.toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").replace(/[.!]$/, "").trim();
  for (const m of matchers()) {
    if (!m.sections.includes(section)) continue;
    const r = m.re.exec(clean);
    if (!r) continue;
    const slots: Record<string, string> = {};
    m.slots.forEach((s, i) => (slots[s] = r[i + 1].trim()));
    return { key: m.key, slots };
  }
  return null;
}

/** Template keys a line could belong to in any section (for reports). */
export function matchAnySection(text: string): Match | null {
  for (const s of ["setup", "guard", "trigger", "effect"] as Section[]) {
    const m = matchLine(text, s);
    if (m) return m;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Parsing: Feature, description, Background, Scenarios, steps. Keyword And/But continue the last.

type Step = { line: number; kw: "given" | "when" | "then"; text: string };
type Block = { title: string; line: number; background: boolean; steps: Step[] };

function parse(src: string) {
  let title = "";
  const blocks: Block[] = [];
  const notes: string[] = [];
  let cur: Block | null = null;
  let last: Step["kw"] | null = null;
  src.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("@")) return;
    const head = /^(feature|background|scenario outline|scenario|example|rule|examples)\s*:\s*(.*)$/i.exec(line);
    if (head) {
      const kw = head[1].toLowerCase();
      if (kw === "feature") title = head[2].trim();
      else if (kw === "background" || kw === "scenario" || kw === "example") {
        cur = { title: head[2].trim(), line: i + 1, background: kw === "background", steps: [] };
        blocks.push(cur);
        last = null;
      } else notes.push(`line ${i + 1}: "${line}" is not part of game logic; skipped`);
      return;
    }
    const st = /^(given|when|then|and|but|\*)\s+(.*)$/i.exec(line);
    if (st && cur) {
      const w = st[1].toLowerCase();
      const kw = w === "given" || w === "when" || w === "then" ? w : last;
      if (!kw) { notes.push(`line ${i + 1}: "${line}" has no Given/When/Then before it; skipped`); return; }
      last = kw;
      (cur as Block).steps.push({ line: i + 1, kw, text: st[2] });
      return;
    }
    if (line.startsWith("|")) notes.push(`line ${i + 1}: tables are not part of game logic; skipped`);
    // Anything else before the first block is the feature's description.
  });
  return { title, blocks, notes };
}

// ---------------------------------------------------------------------------------------------
// Compiling.

const str = (s: string) => JSON.stringify(s);
const num = (s: string) => Number(s);
const kindName = (m: Match, plural: boolean, second = false) => {
  const s = second ? "thing2" : "thing";
  if (plural && m.slots.things !== undefined) return singularize(m.slots.things);
  return (m.slots[s] ?? m.slots[`a_${s}`] ?? "").trim();
};

const MOVES: Record<string, MoveType> = {
  "g.still": "still", "g.patrol": "patrol", "g.patrol_v": "patrol_v", "g.chase": "chase", "g.flee": "flee",
  "g.wander": "wander", "g.fall": "fall", "g.bounce": "bounce", "g.fly": "fly",
};

function defaultSpec(title: string): GameSpec {
  return {
    title: title || "untitled game", w: 20, h: 14, view: "top", gravity: "normal", background: "default", walls: "none", floor: false,
    player: { color: "white", shape: "square", size: "normal", start: "the center", speed: 6, keys: "both", onlyX: false, jump: 3, lives: null, health: null },
    score: 0, timer: null,
  };
}

/** Compiles one game-logic feature. Input is matched lowercase. */
export function compileGame(src: string): CompiledGame {
  const { title, blocks, notes } = parse(src);
  const spec = defaultSpec(title);
  const kinds = new Map<string, Partial<KindSpec>>();
  const places: string[] = [];
  const lines: LineReport[] = [];
  const unmatched: LineReport[] = [];
  const kind = (name: string) => {
    if (!kinds.has(name)) kinds.set(name, {});
    return kinds.get(name)!;
  };
  const sawKind = new Set<string>();

  // Setup lines: anywhere a Given matches a setup template (the Background, or a scenario's Given).
  const setupLine = (m: Match, rep: LineReport) => {
    const s = m.slots;
    const k = (plural = true) => { const n = kindName(m, plural); sawKind.add(n); return kind(n); };
    switch (m.key) {
      case "g.arena": spec.w = Math.max(6, Math.min(64, num(s.n))); spec.h = Math.max(6, Math.min(40, num(s.m))); break;
      case "g.view_top": spec.view = "top"; break;
      case "g.view_side": spec.view = "side"; break;
      case "g.gravity": spec.gravity = s.strength as GameSpec["gravity"]; break;
      case "g.background": spec.background = s.color; break;
      case "g.walls": spec.walls = "all"; break;
      case "g.walls_open": spec.walls = "open"; break;
      case "g.floor": spec.floor = true; break;
      case "g.player_looks": spec.player.color = s.a_color; spec.player.shape = s.shape as GameSpec["player"]["shape"]; break;
      case "g.player_size": spec.player.size = s.size as Size; break;
      case "g.player_start": spec.player.start = s.place; break;
      case "g.player_speed": spec.player.speed = Math.max(1, Math.min(30, num(s.n))); break;
      case "g.keys_arrows": spec.player.keys = "arrows"; break;
      case "g.keys_wasd": spec.player.keys = "wasd"; break;
      case "g.left_right": spec.player.onlyX = true; break;
      case "g.jump_height": spec.player.jump = Math.max(1, Math.min(12, num(s.n))); break;
      case "g.lives": spec.player.lives = Math.max(1, Math.min(99, num(s.n))); break;
      case "g.health": spec.player.health = Math.max(1, Math.min(1000, num(s.n))); break;
      case "g.score_start": spec.score = num(s.n); break;
      case "g.timer": spec.timer = Math.max(1, num(s.n)); break;
      case "g.n_random": k(); places.push(`game.place(${str(kindName(m, true))}, ${Math.min(200, num(s.n))}, "random");`); break;
      case "g.n_row": k(); places.push(`game.place(${str(kindName(m, true))}, ${Math.min(64, num(s.n))}, { row: ${str(s.edge)} });`); break;
      case "g.n_grid": k(); places.push(`game.place(${str(kindName(m, true))}, 0, { grid: [${Math.min(12, num(s.n))}, ${Math.min(32, num(s.m))}] });`); break;
      case "g.one_at": k(false); places.push(`game.place(${str(kindName(m, false))}, 1, { place: ${str(s.place)} });`); break;
      case "g.none_yet": k(); break;
      case "g.looks": case "g.looks_one": Object.assign(k(m.key === "g.looks"), { color: s.a_color, shape: s.shape }); break;
      case "g.size": k().size = s.size as Size; break;
      case "g.solid": k().solid = true; break;
      case "g.solid_one": k(false).solid = true; break;
      default:
        if (MOVES[m.key]) { Object.assign(k(), { move: MOVES[m.key], speed: s.n ? Math.min(40, num(s.n)) : 0 }); break; }
        rep.note = "setup template with no meaning here";
        unmatched.push(rep);
    }
  };

  const rules: string[] = [];
  const ruleList: RuleInfo[] = [];
  let ruleCount = 0;
  for (const b of blocks) {
    if (b.background) {
      for (const st of b.steps) {
        const rep: LineReport = { line: st.line, text: st.text, section: "setup" };
        lines.push(rep);
        const m = st.kw === "given" ? matchLine(st.text, "setup") : null;
        if (!m) { rep.note = st.kw === "given" ? "no setup template matches" : "only Given lines belong in the Background"; unmatched.push(rep); continue; }
        rep.key = m.key;
        setupLine(m, rep);
      }
      continue;
    }
    // A rule.
    const guards: string[] = [];
    const guardMatches: Match[] = [];
    let trigger: Match | null = null;
    let triggerLine = 0;
    const effects: Match[] = [];
    const effectLines: LineReport[] = [];
    for (const st of b.steps) {
      const section: Section = st.kw === "given" ? "guard" : st.kw === "when" ? "trigger" : "effect";
      const rep: LineReport = { line: st.line, text: st.text, section };
      lines.push(rep);
      let m = matchLine(st.text, section);
      if (!m && section === "guard") {
        const setup = matchLine(st.text, "setup");
        if (setup) { rep.key = setup.key; rep.section = "setup"; setupLine(setup, rep); continue; }
      }
      if (!m) {
        const elsewhere = matchAnySection(st.text);
        rep.note = elsewhere ? `matches ${elsewhere.key}, which does not belong under ${st.kw}` : "no template matches";
        unmatched.push(rep);
        continue;
      }
      rep.key = m.key;
      if (section === "guard") { guards.push(guardCode(m)); guardMatches.push(m); }
      else if (section === "trigger") {
        if (trigger) { rep.note = "a rule has one trigger; this extra When is left out"; unmatched.push(rep); continue; }
        trigger = m; triggerLine = st.line;
      } else { effects.push(m); effectLines.push(rep); }
    }
    if (!trigger) {
      if (effects.length) notes.push(`"${b.title || `scenario at line ${b.line}`}" has no When, so its Then lines never run`);
      continue;
    }
    const ctx = triggerContext(trigger);
    for (const k of ctx.kinds) sawKind.add(k);
    const body: string[] = [];
    if (guards.length) body.push(`if (!(${guards.join(" && ")})) return;`);
    effects.forEach((e, i) => {
      const code = effectCode(e, ctx);
      for (const k of code.kinds) sawKind.add(k);
      if (code.line) body.push(code.line);
      else { effectLines[i].note = "no effect in this rule's context"; unmatched.push(effectLines[i]); }
    });
    ruleCount++;
    ruleList.push({ title: b.title, trigger: trigger.key, on: trigger, kinds: ctx.kinds, guards: guardMatches, effects });
    rules.push(`// Scenario: ${b.title || "(untitled)"} (line ${b.line}; When on line ${triggerLine})`, `${ctx.open}`, ...body.map((l) => "  " + l), ctx.close, "");
  }

  // Every named thing gets a kind, even if only a rule mentions it.
  const kindLines: string[] = [];
  for (const name of sawKind) {
    if (!name || name === "player") continue;
    const k = kind(name);
    const fields = Object.entries(k).map(([f, v]) => `${f}: ${typeof v === "string" ? str(v) : v}`);
    kindLines.push(`game.kind(${str(name)}, { ${fields.join(", ")} });`.replace("{  }", "{}"));
  }
  for (const name of kinds.keys()) if (!sawKind.has(name)) kinds.delete(name);

  const bodyLines = ["// Things", ...kindLines, "", "// Starting positions", ...places, "", "// Rules", ...rules];
  const fn = (ts: boolean) => [`function setup(game${ts ? ": Game" : ""}) {`, ...bodyLines.map((l) => (l ? "  " + l : l)), "}"].join("\n");
  return { title: spec.title, spec, kinds, setupTs: fn(true), setupJs: fn(false), rules: ruleCount, ruleList, lines, unmatched, notes };
}

function guardCode(m: Match): string {
  switch (m.key) {
    case "g.carrying": return `game.carrying(${str(m.slots.thing)})`;
    case "g.not_carrying": return `!game.carrying(${str(m.slots.thing)})`;
    case "g.powered": return "game.powered";
    case "g.not_powered": return "!game.powered";
    case "g.score_least": return `game.score >= ${num(m.slots.n)}`;
    default: return "game.onGround()";
  }
}

type Ctx = { open: string; close: string; one?: string; a?: string; b?: string; kinds: string[] };
function triggerContext(m: Match): Ctx {
  const s = m.slots;
  const close = "});";
  switch (m.key) {
    case "w.touch": { const k = kindName(m, false); return { open: `game.onTouch(${str(k)}, (it) => {`, close, one: k, kinds: [k] }; }
    case "w.hit": {
      const a = kindName(m, false), b = kindName(m, false, true);
      return { open: `game.onHit(${str(a)}, ${str(b)}, (a, b) => {`, close, a, b, kinds: [a, b] };
    }
    case "w.edge": { const k = kindName(m, false); return { open: `game.onEdge(${str(k)}, ${str(s.edge)}, (it) => {`, close, one: k, kinds: [k] }; }
    case "w.press": return { open: `game.onKey(${str(s.key)}, () => {`, close, kinds: [] };
    case "w.every": return { open: `game.every(${num(s.n)}, () => {`, close, kinds: [] };
    case "w.start": return { open: "game.onStart(() => {", close, kinds: [] };
    case "w.timer_out": return { open: "game.onTimerOut(() => {", close, kinds: [] };
    case "w.score": return { open: `game.onScore(${num(s.n)}, () => {`, close, kinds: [] };
    case "w.none_left": { const k = kindName(m, true); return { open: `game.onNoneLeft(${str(k)}, () => {`, close, kinds: [k] }; }
    case "w.health_zero": return { open: "game.onHealthZero(() => {", close, kinds: [] };
    case "w.no_lives": return { open: "game.onNoLives(() => {", close, kinds: [] };
    case "w.player_edge": return { open: `game.onPlayerEdge(${str(s.edge)}, () => {`, close, kinds: [] };
    default: { const k = kindName(m, true); return { open: `game.onCollected(${str(k)}, ${num(s.n)}, () => {`, close, kinds: [k] }; }
  }
}

/** The entity variable a rule's context has for `kind`, if any. */
function entity(ctx: Ctx, kind: string): string | null {
  if (ctx.one === kind) return "it";
  if (ctx.a === kind) return "a";
  if (ctx.b === kind) return "b";
  return null;
}

function effectCode(m: Match, ctx: Ctx): { line: string | null; kinds: string[] } {
  const s = m.slots;
  const one = (line: string | null, ...kinds: string[]) => ({ line, kinds });
  const k = kindName(m, false);
  const ks = kindName(m, true);
  switch (m.key) {
    case "t_.gone": { const e = entity(ctx, k); return one(e ? `game.remove(${e});` : `game.removeAll(${str(k)});`, k); }
    case "t_.score_up": return one(`game.addScore(${num(s.n)});`);
    case "t_.score_down": return one(`game.addScore(-${num(s.n)});`);
    case "t_.lose_life": return one("game.loseLife();");
    case "t_.gain_life": return one("game.gainLife();");
    case "t_.lose_health": return one(`game.loseHealth(${num(s.n)});`);
    case "t_.gain_health": return one(`game.gainHealth(${num(s.n)});`);
    case "t_.win": return one("game.win();");
    case "t_.over": return one("game.gameOver();");
    case "t_.to_start": return one("game.toStart();");
    case "t_.carry": return one(`game.carry(${str(s.thing)});`);
    case "t_.drop": return one(`game.drop(${str(s.thing)});`);
    case "t_.power": return one(`game.powerUp(${num(s.n)});`);
    case "t_.shoot": return one(`game.shoot(${str(k)}, ${str(s.dir)});`, k);
    case "t_.spawn_random": return one(`game.spawn(${str(k)}, "random");`, k);
    case "t_.spawn_edge": return one(`game.spawn(${str(k)}, { edge: ${str(s.edge)} });`, k);
    case "t_.spawn_at": return one(`game.spawn(${str(k)}, { place: ${str(s.place)} });`, k);
    case "t_.spawn_n": return one(`game.spawnMany(${str(ks)}, ${Math.min(50, num(s.n))});`, ks);
    case "t_.jump": return one("game.jump();");
    case "t_.dash": return one("game.dash();");
    case "t_.faster": return one(`game.faster(${str(ks)});`, ks);
    case "t_.timer_add": return one(`game.addTime(${num(s.n)});`);
    case "t_.sound": return one(`game.sound(${str(s.sound)});`);
    case "t_.message": return one(`game.message(${str(s.text)});`);
    case "t_.shake": return one("game.shake();");
    case "t_.bounce": {
      const e = entity(ctx, k);
      if (e === "it") return one("game.bounce(it);", k);
      if (e === "a" || e === "b") return one(`game.bounce(${e}, ${e === "a" ? "b" : "a"});`, k);
      return one(`game.reverse(${str(k)});`, k);
    }
    case "t_.push": return one(ctx.one ? "game.pushBack(it);" : "game.pushBack();");
    case "t_.move_random": { const e = entity(ctx, k); return one(e ? `game.moveRandom(${e});` : `game.moveAllRandom(${str(k)});`, k); }
    default: return one(null);
  }
}

