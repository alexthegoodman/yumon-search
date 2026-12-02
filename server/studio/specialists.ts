// The Studio specialists: one fine-tuned Yumon checkpoint each (yumon-pet configs/studio), exported
// and quantized to int8 by Hyperfield, linked into models/ by `npm run link:studio`.
//
// Two prompt shapes, matching how the training caches were packed ([BOS] text [EOS], no chat turns):
// - "io": `INPUT: <task>:\n<text>\nTARGET:` (scripts/non_gherkin/generate.mjs). The server builds it.
// - "gherkin": a plain continuation of a Feature opening (scripts/gherkin/*.mjs). The client sends
//   the opening (or a whole spec cut at a `Scenario:` to reroll one), the model writes the rest.

export type SpecialistId =
  | "router" | "summarizer" | "extractor" | "categorizer"
  | "idea" | "ml_arch" | "game_logic" | "crud_api" | "ui_logic" | "short_article" | "motion_video" | "asset_3d";

export interface Specialist {
  id: SpecialistId;
  model: string;
  mode: "io" | "gherkin";
}

const studio = (id: SpecialistId, mode: Specialist["mode"]): Specialist => ({ id, model: `yumon-studio-${id.replace("_", "-")}`, mode });

export const SPECIALISTS: Record<SpecialistId, Specialist> = {
  router: studio("router", "io"),
  summarizer: studio("summarizer", "io"),
  extractor: studio("extractor", "io"),
  categorizer: studio("categorizer", "io"),
  idea: studio("idea", "gherkin"),
  ml_arch: studio("ml_arch", "gherkin"),
  game_logic: { id: "game_logic", model: "yumon-gherkin-game-maxfly", mode: "gherkin" },
  crud_api: studio("crud_api", "gherkin"),
  ui_logic: studio("ui_logic", "gherkin"),
  short_article: studio("short_article", "gherkin"),
  motion_video: studio("motion_video", "gherkin"),
  asset_3d: studio("asset_3d", "gherkin"),
};

/** The summary styles, extraction schemas and categories the models were trained on. */
export const SUMMARY_STYLES = ["1-sentence", "3-bullets"] as const;
export const EXTRACT_SCHEMAS = ["name, role, company, city, email", "invoice_id, vendor, amount, due_date", "event, host, city, time", "plan, price, seats"] as const;
export const CATEGORIES = "fintech, healthcare, edtech, ecommerce, devtools, creative, productivity";

export interface RunOptions {
  /** summarizer: one of SUMMARY_STYLES. */
  style?: string;
  /** extractor: one of EXTRACT_SCHEMAS. */
  fields?: string;
}

const bad = (msg: string) => Object.assign(new Error(msg), { status: 400 });

/** The exact text the model continues. Throws 400 on options it was not trained on. */
export function buildPrompt(s: Specialist, text: string, opts: RunOptions = {}): string {
  if (s.mode === "gherkin") {
    if (!/^feature:/i.test(text.trimStart())) throw bad(`${s.id} continues a Gherkin spec: text must start with "Feature:"`);
    return text.trimStart();
  }
  const body = text.trim();
  switch (s.id) {
    case "router":
      return `INPUT: route:\n${body}\nTARGET:`;
    case "summarizer": {
      const style = opts.style ?? "1-sentence";
      if (!(SUMMARY_STYLES as readonly string[]).includes(style)) throw bad(`style must be one of ${SUMMARY_STYLES.join(" / ")}`);
      return `INPUT: summarize (${style}):\n${body}\nTARGET:`;
    }
    case "extractor": {
      const fields = opts.fields ?? EXTRACT_SCHEMAS[0];
      if (!(EXTRACT_SCHEMAS as readonly string[]).includes(fields)) throw bad(`fields must be one of: ${EXTRACT_SCHEMAS.join(" / ")}`);
      return `INPUT: extract (${fields}):\n${body}\nTARGET:`;
    }
    case "categorizer":
      return `INPUT: categorize (${CATEGORIES}):\n${body}\nTARGET:`;
    default:
      throw bad(`no prompt for ${s.id}`);
  }
}
