import { getDomain } from "tldts";

const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|ref_src|_hsenc|_hsmi|igshid|yclid)$/i;

// Things that are never an HTML page worth fetching.
const SKIP_EXT =
  /\.(?:pdf|zip|gz|tgz|bz2|xz|7z|rar|tar|dmg|exe|msi|deb|rpm|apk|iso|bin|png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|mp[34]|m4[av]|mov|avi|mkv|webm|wav|ogg|flac|css|js|mjs|map|json|xml|rss|atom|woff2?|ttf|otf|eot|csv|xlsx?|docx?|pptx?|wasm)$/i;

/** Canonical form used as the frontier key: no fragment, no tracking params, no default port. */
export function normalizeUrl(raw: string, base?: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim(), base);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  u.hash = "";
  u.hostname = u.hostname.toLowerCase().replace(/\.$/, "");
  if ((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443")) u.port = "";
  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key);
  if ([...u.searchParams.keys()].length === 0) u.search = "";
  u.pathname = u.pathname.replace(/\/{2,}/g, "/");
  return u.toString();
}

/** Registrable domain (eTLD+1) - the unit every politeness limit applies to. */
export function domainOf(url: string): string {
  const host = new URL(url).hostname;
  return getDomain(host, { allowPrivateDomains: true }) ?? host;
}

export function hostOf(url: string): string {
  return new URL(url).hostname;
}

/** Cheap structural filter: obvious non-pages and crawler traps. Returns a reason or null. */
export function skipReason(url: string): string | null {
  const u = new URL(url);
  if (SKIP_EXT.test(u.pathname)) return "file extension";
  if (url.length > 600) return "url too long";
  if (u.search.length > 200) return "query too long";
  if (u.pathname.split("/").length > 14) return "path too deep";
  const segs = u.pathname.split("/").filter(Boolean);
  // /a/b/a/b/a/b style loops
  if (segs.length >= 6 && new Set(segs).size <= segs.length / 3) return "repeating path";
  return null;
}
