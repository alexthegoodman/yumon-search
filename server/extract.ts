// HTML -> the record we index. Pure function, no I/O, so it is easy to test against fixtures.
import { createHash } from "node:crypto";
import { parse, type HTMLElement } from "node-html-parser";
import { normalizeUrl } from "./urls.ts";

export const BODY_WORDS = 1024;

export interface ExtractedLink {
  url: string;
  anchor: string;
  nofollow: boolean;
}

export interface Extracted {
  title: string | null;
  description: string | null;
  body: string;
  wordCount: number;
  canonical: string | null;
  lang: string | null;
  ogImage: string | null;
  ogTitle: string | null;
  ogType: string | null;
  siteName: string | null;
  favicon: string | null;
  faviconGuessed: boolean;
  tags: string[];
  author: string | null;
  publishedAt: string | null;
  modifiedAt: string | null;
  headings: { level: number; text: string }[];
  feeds: { url: string; type: string; title: string | null }[];
  jsonldTypes: string[];
  meta: Record<string, string>;
  noindex: boolean;
  nofollow: boolean;
  contentHash: string;
  links: ExtractedLink[];
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const clip = (s: string | null | undefined, n: number) => (s ? squash(s).slice(0, n) || null : null);

export function extract(html: string, pageUrl: string, robotsHeader = ""): Extracted {
  const root = parse(html, { comment: false, lowerCaseTagName: true });

  // <base href> changes how every relative link resolves.
  const baseHref = root.querySelector("base[href]")?.getAttribute("href");
  const base = (baseHref && normalizeUrl(baseHref, pageUrl)) || pageUrl;
  const abs = (href: string | undefined | null) => (href ? normalizeUrl(href, base) : null);

  // Every <meta>, keyed by name/property/itemprop (lowercased). First one wins.
  const meta: Record<string, string> = {};
  for (const m of root.querySelectorAll("meta")) {
    const key = (m.getAttribute("property") ?? m.getAttribute("name") ?? m.getAttribute("itemprop") ?? "").toLowerCase();
    const content = m.getAttribute("content");
    if (key && content != null && !(key in meta)) meta[key] = squash(content).slice(0, 1000);
  }
  // article:tag can repeat, so collect it separately.
  const articleTags = root
    .querySelectorAll('meta[property="article:tag"], meta[name="article:tag"]')
    .map((m) => m.getAttribute("content") ?? "");

  const robotsMeta = `${meta["robots"] ?? ""},${meta["yumonsearchbot"] ?? ""},${robotsHeader}`.toLowerCase();
  const noindex = /\b(noindex|none)\b/.test(robotsMeta);
  const nofollow = /\b(nofollow|none)\b/.test(robotsMeta);

  // JSON-LD: types, keywords, dates, author.
  const jsonldTypes = new Set<string>();
  const ld: { keywords: string[]; published?: string; modified?: string; author?: string } = { keywords: [] };
  for (const s of root.querySelectorAll('script[type="application/ld+json"]')) {
    let data: unknown;
    try {
      data = JSON.parse(s.rawText);
    } catch {
      continue;
    }
    walkLd(data, (node) => {
      const t = node["@type"];
      for (const v of Array.isArray(t) ? t : [t]) if (typeof v === "string") jsonldTypes.add(v);
      if (typeof node.keywords === "string") ld.keywords.push(...node.keywords.split(","));
      else if (Array.isArray(node.keywords)) ld.keywords.push(...node.keywords.filter((k: unknown) => typeof k === "string"));
      if (!ld.published && typeof node.datePublished === "string") ld.published = node.datePublished;
      if (!ld.modified && typeof node.dateModified === "string") ld.modified = node.dateModified;
      if (!ld.author) {
        const a = Array.isArray(node.author) ? node.author[0] : node.author;
        if (typeof a === "string") ld.author = a;
        else if (a && typeof a.name === "string") ld.author = a.name;
      }
    });
  }

  const tags = dedupe(
    [...(meta["keywords"] ?? "").split(","), ...articleTags, ...ld.keywords, ...(meta["news_keywords"] ?? "").split(",")]
      .map((t) => squash(t).toLowerCase())
      .filter((t) => t.length > 1 && t.length <= 60),
  ).slice(0, 40);

  // Favicon: prefer explicit icons, largest declared size, else /favicon.ico.
  const icons = root
    .querySelectorAll("link[rel][href]")
    .filter((l) => /(^|\s)(icon|shortcut icon|apple-touch-icon)(\s|$)/i.test(l.getAttribute("rel") ?? ""))
    .map((l) => ({
      href: abs(l.getAttribute("href")),
      size: Math.max(0, ...(l.getAttribute("sizes") ?? "").split(/\s+/).map((s) => parseInt(s, 10) || 0)),
      apple: /apple/i.test(l.getAttribute("rel") ?? ""),
    }))
    .filter((i) => i.href);
  icons.sort((a, b) => Number(a.apple) - Number(b.apple) || b.size - a.size);
  const favicon = icons[0]?.href ?? new URL("/favicon.ico", pageUrl).toString();

  const feeds = root
    .querySelectorAll('link[rel~="alternate"][href]')
    .filter((l) => /(rss|atom|feed)\+xml|application\/feed\+json/i.test(l.getAttribute("type") ?? ""))
    .map((l) => ({ url: abs(l.getAttribute("href"))!, type: l.getAttribute("type")!, title: clip(l.getAttribute("title"), 200) }))
    .filter((f) => f.url);

  const headings = root
    .querySelectorAll("h1, h2, h3")
    .map((h) => ({ level: Number(h.tagName.slice(1)), text: squash(h.text).slice(0, 200) }))
    .filter((h) => h.text)
    .slice(0, 30);

  // Links, before we start removing chrome for the body text.
  const seen = new Set<string>();
  const links: ExtractedLink[] = [];
  for (const a of root.querySelectorAll("a[href]")) {
    const url = abs(a.getAttribute("href"));
    if (!url || url === pageUrl || seen.has(url)) continue;
    seen.add(url);
    const rel = (a.getAttribute("rel") ?? "").toLowerCase();
    links.push({
      url,
      anchor: squash(a.text || a.getAttribute("title") || a.getAttribute("aria-label") || "").slice(0, 200),
      nofollow: /\b(nofollow|ugc|sponsored)\b/.test(rel),
    });
  }

  const body = bodyText(root);
  const words = body.split(" ").filter(Boolean);

  const title = clip(root.querySelector("title")?.text, 300) ?? clip(meta["og:title"], 300) ?? clip(meta["twitter:title"], 300);
  return {
    title,
    description: clip(meta["description"] ?? meta["og:description"] ?? meta["twitter:description"], 1000),
    body: words.slice(0, BODY_WORDS).join(" "),
    wordCount: words.length,
    canonical: abs(root.querySelector('link[rel="canonical"]')?.getAttribute("href")),
    lang: clip(root.querySelector("html")?.getAttribute("lang"), 20) ?? clip(meta["og:locale"], 20),
    ogImage: abs(meta["og:image"] ?? meta["og:image:url"] ?? meta["og:image:secure_url"] ?? meta["twitter:image"]),
    ogTitle: clip(meta["og:title"], 300),
    ogType: clip(meta["og:type"], 50),
    siteName: clip(meta["og:site_name"] ?? meta["application-name"], 200),
    favicon,
    faviconGuessed: icons.length === 0,
    tags,
    author: clip(meta["author"] ?? meta["article:author"] ?? ld.author, 200),
    publishedAt: clip(meta["article:published_time"] ?? meta["date"] ?? ld.published, 50),
    modifiedAt: clip(meta["article:modified_time"] ?? meta["og:updated_time"] ?? ld.modified, 50),
    headings,
    feeds,
    jsonldTypes: [...jsonldTypes].slice(0, 20),
    meta,
    noindex,
    nofollow,
    contentHash: createHash("sha1").update(body).digest("hex"),
    links,
  };
}

/** Readable text: <main>/<article> if the page has one, otherwise <body> minus site chrome. */
function bodyText(root: HTMLElement): string {
  for (const el of root.querySelectorAll("script, style, noscript, template, svg, iframe, object, canvas, form, button, select"))
    el.remove();
  const main = root.querySelector("main") ?? root.querySelector("article") ?? root.querySelector('[role="main"]');
  const scope = main ?? root.querySelector("body") ?? root;
  if (!main)
    for (const el of scope.querySelectorAll('nav, header, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"], [aria-hidden="true"]'))
      el.remove();
  return squash(scope.structuredText);
}

function walkLd(data: unknown, visit: (node: Record<string, any>) => void, depth = 0) {
  if (depth > 6 || !data || typeof data !== "object") return;
  if (Array.isArray(data)) {
    for (const d of data) walkLd(d, visit, depth + 1);
    return;
  }
  const node = data as Record<string, any>;
  visit(node);
  if (node["@graph"]) walkLd(node["@graph"], visit, depth + 1);
}

function dedupe<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}
