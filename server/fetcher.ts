// One HTTP GET: no automatic redirects (the crawler decides whether to follow, so a hop to
// another domain goes through that domain's own politeness budget), a timeout, and a byte cap.

export interface FetchResult {
  status: number;
  headers: Headers;
  location: string | null;
  contentType: string;
  body: string;
  bytes: number;
  truncated: boolean;
  ms: number;
}

export async function httpGet(
  url: string,
  opts: { userAgent: string; timeoutMs: number; maxBytes: number; accept?: string },
): Promise<FetchResult> {
  const start = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout after ${opts.timeoutMs} ms`)), opts.timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: "manual",
      signal: ctrl.signal,
      headers: {
        "user-agent": opts.userAgent,
        accept: opts.accept ?? "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        "accept-language": "en;q=1, *;q=0.5",
      },
    });
    const contentType = res.headers.get("content-type") ?? "";
    const location = res.headers.get("location");
    let bytes = 0;
    let truncated = false;
    const chunks: Uint8Array[] = [];
    // Only read bodies we might use.
    const wanted = res.status < 300 && (opts.accept !== undefined || isHtml(contentType) || contentType === "");
    if (res.body && wanted) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > opts.maxBytes) {
          truncated = true;
          chunks.push(value.subarray(0, value.byteLength - (bytes - opts.maxBytes)));
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
    } else {
      await res.body?.cancel();
    }
    const buf = Buffer.concat(chunks);
    return {
      status: res.status,
      headers: res.headers,
      location,
      contentType,
      body: decode(buf, contentType),
      bytes: Math.min(bytes, opts.maxBytes),
      truncated,
      ms: Math.round(performance.now() - start),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function isHtml(contentType: string) {
  return /text\/html|application\/xhtml\+xml/i.test(contentType);
}

function decode(buf: Buffer, contentType: string): string {
  let charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  if (!charset) {
    // <meta charset> in the first 2 KB.
    const head = buf.subarray(0, 2048).toString("latin1");
    charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder(charset ?? "utf-8").decode(buf);
  } catch {
    return new TextDecoder("utf-8").decode(buf);
  }
}

export function errorText(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as any).cause;
    const c = cause instanceof Error ? `: ${(cause as any).code ?? cause.message}` : "";
    return (err.message + c).slice(0, 300);
  }
  return String(err).slice(0, 300);
}
