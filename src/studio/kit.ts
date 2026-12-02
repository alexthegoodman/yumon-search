// Launch kit: one pitch becomes a brief for each station. The guesses here (name, resource, role)
// are shown in the kit form and can be edited before anything runs.
import type { Brief } from "./repair.ts";
import { singularize } from "./repair.ts";
import { type StationId, ideaTitle } from "./stations.ts";

export interface KitBrief {
  pitch: string;
  name: string;
  resource: string;
  role: string;
}

const NOT_PLURAL = new Set(["this", "its", "was", "has", "does", "is", "as", "us", "plus", "less", "across", "news", "always", "lets", "helps", "connects", "turns", "makes", "gives", "keeps", "tracks", "finds", "sends", "shares", "lists", "matches", "books"]);

const plurals = (pitch: string) =>
  pitch
    .toLowerCase()
    .replace(/[^a-z\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3 && /[^s]s$/.test(w) && !NOT_PLURAL.has(w));

export function guessKit(pitch: string): KitBrief {
  const words = pitch.toLowerCase().replace(/[^a-z\s-]/g, " ").split(/\s+/).filter(Boolean);
  const ps = plurals(pitch);
  const resource = ps[ps.length - 1] ?? "items";
  // Role: the first plural noun with the word before it when that word is not a stop word ("dog owners").
  const first = ps[0];
  let role = first ? singularize(first) : "user";
  const at = first ? words.indexOf(first) : -1;
  if (at > 0 && !/^(the|a|an|of|for|with|and|to|busy|local|small|new|their|your|my)$/.test(words[at - 1])) role = `${words[at - 1]} ${role}`;
  return { pitch, name: ideaTitle(pitch).split(" ").slice(0, 3).join(" "), resource, role };
}

export const KIT_STATIONS: { id: StationId; on: boolean }[] = [
  { id: "categorizer", on: true },
  { id: "idea", on: true },
  { id: "ui_logic", on: true },
  { id: "crud_api", on: true },
  { id: "motion_video", on: true },
  { id: "asset_3d", on: true },
  { id: "short_article", on: true },
  { id: "game_logic", on: true },
  { id: "ml_arch", on: false },
];

/** What each station receives. */
export function kitBriefs(k: KitBrief): Record<string, Brief> {
  const name = k.name.trim() || ideaTitle(k.pitch);
  const lc = name.toLowerCase();
  const one = singularize(k.resource);
  return {
    categorizer: { text: k.pitch },
    idea: { pitch: k.pitch },
    ui_logic: { entity: k.resource, role: k.role },
    crud_api: { resource: k.resource },
    motion_video: { kind: "promo", subject: `${lc} launch`, duration: "15" },
    asset_3d: { kind: "prop", object: `${lc} trophy` },
    short_article: { kind: "opinion", topic: lc },
    game_logic: { title: `${name} Rush`, pitch: `Collect every ${one} before the timer runs out` },
    ml_arch: { family: "transformer enc", task: `${one} recommendation` },
  };
}
