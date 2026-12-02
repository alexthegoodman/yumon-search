// The twelve stations: what each one does, the brief it asks for, and the exact opening Yumon
// continues. Openings follow the Feature headers of the generators the specialists were trained on
// (yumon-pet scripts/gherkin/*.mjs), with a first Background/Scenario line where that keeps the
// model on the requested subject.
import type { Brief } from "./repair.ts";
import { singularize } from "./repair.ts";

export type StationId =
  | "router" | "summarizer" | "extractor" | "categorizer"
  | "idea" | "ml_arch" | "game_logic" | "crud_api" | "ui_logic" | "short_article" | "motion_video" | "asset_3d";

export interface Field {
  key: string;
  label: string;
  /** Choices the model was trained on; free text when absent. */
  options?: string[];
  long?: boolean;
}

export interface Station {
  id: StationId;
  name: string;
  /** One line: what you get. */
  does: string;
  /** What the renderer makes of it. */
  output: string;
  accent: string;
  mode: "gherkin" | "text";
  fields: Field[];
  example: Brief;
  /** Gherkin stations: the text Yumon continues. */
  opening?: (b: Brief) => string;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const art = (w: string) => (/^[aeiou]/i.test(w) ? "an" : "a");
const clean = (s: string | undefined) => (s ?? "").trim().replace(/\s+/g, " ");

/** idea.mjs: the title is the first five words longer than two letters. */
export function ideaTitle(pitch: string) {
  const w = pitch.replace(/[^A-Za-z0-9\s-]/g, " ").trim().split(/\s+/).filter((x) => x.length > 2).slice(0, 5);
  return cap(w.join(" ").toLowerCase()) || "Smart workflow tool";
}

const CODENAME_A = ["lumen", "crest", "petal", "ember", "tidal", "quill", "halo", "fern"];
const CODENAME_B = ["net", "block", "former", "flow", "stack", "mind"];
function codename(task: string) {
  let h = 0;
  for (const c of task) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return cap(CODENAME_A[h % CODENAME_A.length]) + cap(CODENAME_B[(h >>> 8) % CODENAME_B.length]);
}

const ARTICLE_TITLE: Record<string, (t: string) => string> = {
  explainer: (t) => `Understanding ${t}`,
  howto: (t) => `How to approach ${t}`,
  opinion: (t) => `Why ${t} matters now`,
  breakdown: (t) => `A practical look at ${t}`,
};

export const STATIONS: Station[] = [
  {
    id: "idea", name: "Idea", accent: "#ff6b3d", mode: "gherkin",
    does: "Turns a one-line pitch into a product spec", output: "A one-page pitch: user, loop, v1 scope, revenue",
    fields: [{ key: "pitch", label: "Pitch", long: true }],
    example: { pitch: "An app that connects busy dog owners with trusted local walkers" },
    opening: (b) => `Feature: ${ideaTitle(clean(b.pitch))}\n  ${clean(b.pitch)}\n\n`,
  },
  {
    id: "ui_logic", name: "UI Logic", accent: "#4c8dff", mode: "gherkin",
    does: "Writes screen behaviour as scenarios", output: "Wireframe storyboard, one frame per scenario",
    fields: [{ key: "entity", label: "Things (plural)" }, { key: "role", label: "Who uses it" }],
    example: { entity: "recipes", role: "home cook" },
    opening: (b) => {
      const many = clean(b.entity).toLowerCase() || "items";
      const one = singularize(many);
      const role = clean(b.role).toLowerCase() || "user";
      return `Feature: ${cap(one)} editor\n  As ${art(role)} ${role}\n  I want to keep ${many} together\n  So that I can find them later\n\n  Background:\n    Given I am logged in as ${art(role)} ${role}\n\n  Scenario: Create ${art(one)} ${one}\n    Given I am on the new ${one} page\n`;
    },
  },
  {
    id: "crud_api", name: "CRUD API", accent: "#22c39a", mode: "gherkin",
    does: "Specs REST endpoints and their errors", output: "Endpoint table with every status it promises",
    fields: [{ key: "resource", label: "Resource (plural)" }],
    example: { resource: "recipes" },
    opening: (b) => {
      const many = clean(b.resource).toLowerCase() || "items";
      return `Feature: ${cap(many)} API\n  As an API client\n  I want to create, read, update and delete ${many} over HTTP\n  So that other systems can work with ${many}\n\n  Scenario: List ${many} one page at a time\n    Given the API is running\n`;
    },
  },
  {
    id: "game_logic", name: "Game Logic", accent: "#f5c518", mode: "gherkin",
    does: "Defines a small 2D game as rules", output: "A playable game, compiled from the rules",
    fields: [{ key: "title", label: "Game title" }, { key: "pitch", label: "One-line goal", long: true }],
    example: { title: "Comet Catcher", pitch: "Catch falling comets before they hit the ground" },
    opening: (b) => `Feature: ${cap(clean(b.title) || "Untitled game")}\n  ${cap(clean(b.pitch))}\n\n  Background:\n`,
  },
  {
    id: "motion_video", name: "Motion", accent: "#c86bff", mode: "gherkin",
    does: "Storyboards a short motion piece", output: "A playable, scrubbable motion preview",
    fields: [
      { key: "kind", label: "Kind", options: ["promo", "explainer", "social reel", "title sequence"] },
      { key: "subject", label: "Subject" },
      { key: "duration", label: "Seconds", options: ["8", "12", "15", "20", "30"] },
    ],
    example: { kind: "promo", subject: "bakery launch", duration: "15" },
    opening: (b) => {
      const subject = clean(b.subject).toLowerCase() || "product launch";
      const dur = Number(b.duration) || 15;
      const kind = b.kind || "promo";
      const aspect = kind === "social reel" ? "9:16" : "16:9";
      return `Feature: ${cap(subject)} Motion\n  A ${dur}s ${kind} composition for ${subject}\n\n  Background:\n    Given the canvas is ${aspect} at 30 fps\n    And the total duration is ${dur} seconds\n`;
    },
  },
  {
    id: "asset_3d", name: "3D Asset", accent: "#ff4f8b", mode: "gherkin",
    does: "Composes an object from primitives", output: "A 3D model built step by step",
    // The procedural kinds plus the ones the ThreeJS-3D-GLB-Assets import adds (yumon-pet asset_3d_import.mjs KINDS).
    fields: [{ key: "kind", label: "Kind", options: ["furniture", "prop", "vehicle", "instrument", "character", "enemy", "creature", "weapon", "item", "building", "nature", "machine"] }, { key: "object", label: "Object" }],
    example: { kind: "prop", object: "teapot" },
    opening: (b) => {
      const o = clean(b.object).toLowerCase() || "lantern post";
      return `Feature: ${cap(o)}\n  A 3D ${b.kind || "prop"} model of ${art(o)} ${o}\n\n`;
    },
  },
  {
    id: "short_article", name: "Article", accent: "#e8e2d0", mode: "gherkin",
    does: "Plans a short article section by section", output: "An article blueprint with a word budget",
    fields: [{ key: "kind", label: "Kind", options: ["explainer", "howto", "opinion", "breakdown"] }, { key: "topic", label: "Topic" }],
    example: { kind: "explainer", topic: "tiny language models" },
    opening: (b) => {
      const t = clean(b.topic).toLowerCase() || "small teams";
      const kind = b.kind || "explainer";
      return `Feature: ${cap((ARTICLE_TITLE[kind] ?? ARTICLE_TITLE.explainer)(t))}\n  A short ${kind} article on ${t}\n\n`;
    },
  },
  {
    id: "ml_arch", name: "ML Arch", accent: "#7ee0ff", mode: "gherkin",
    does: "Sketches a neural network", output: "A layer stack with shapes and training plan",
    fields: [
      { key: "family", label: "Family", options: ["mlp", "cnn", "transformer dec", "transformer enc", "moe loop", "vae", "diffusion unet", "gnn"] },
      { key: "task", label: "Task" },
    ],
    example: { family: "cnn", task: "flower classification" },
    opening: (b) => {
      const task = clean(b.task).toLowerCase() || "image classification";
      return `Feature: ${codename(task)}\n  ${b.family || "mlp"} architecture for ${task}\n\n  Background:\n    Given the task is ${task}\n`;
    },
  },
  {
    id: "router", name: "Router", accent: "#ffffff", mode: "text",
    does: "Reads a request and picks the station", output: "A station, a topic, and a second opinion",
    fields: [{ key: "text", label: "Request", long: true }],
    example: { text: "make a promo video for my bakery launch" },
  },
  {
    id: "summarizer", name: "Summarizer", accent: "#b8f15a", mode: "text",
    does: "Pulls the lead sentence or three bullets", output: "Summary lines tied to their source sentences",
    fields: [{ key: "style", label: "Style", options: ["1-sentence", "3-bullets"] }, { key: "text", label: "Text", long: true }],
    example: {
      style: "3-bullets",
      text: "The Great Barrier Reef is the world's largest coral reef system. It is composed of over 2,900 individual reefs and 900 islands. The reef is located in the Coral Sea, off the coast of Queensland, Australia. It can be seen from outer space.",
    },
  },
  {
    id: "extractor", name: "Extractor", accent: "#ffa94d", mode: "text",
    does: "Fills a fixed schema from prose", output: "Fields, each checked against the text",
    fields: [
      { key: "fields", label: "Schema", options: ["name, role, company, city, email", "invoice_id, vendor, amount, due_date", "event, host, city, time", "plan, price, seats"] },
      { key: "text", label: "Text", long: true },
    ],
    example: { fields: "name, role, company, city, email", text: "Rosa Diaz works as head of growth at Pinecone Works in Denver. Reach them at rosa@pineconeworks.com." },
  },
  {
    id: "categorizer", name: "Categorizer", accent: "#9aa4ff", mode: "text",
    does: "Files an idea under one of seven markets", output: "A category, tags, and the words behind them",
    fields: [{ key: "text", label: "Text", long: true }],
    example: { text: "A budgeting app that helps freelancers send invoices and track payments." },
  },
];

export const STATION = Object.fromEntries(STATIONS.map((s) => [s.id, s])) as Record<StationId, Station>;
