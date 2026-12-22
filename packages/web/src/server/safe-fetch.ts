/**
 * Fetch for user-supplied URLs. On Workers, fetch cannot reach private networks
 * (compatibility flag `global_fetch_strictly_public`), so this adds the rest: scheme, port and
 * host rules on every redirect hop, a deadline, a size cap and a content-type check.
 */
export type SafeFetchCode = "bad_url" | "blocked_address" | "too_many_redirects" | "timeout" | "too_large" | "bad_content_type" | "http_status" | "network";

/** Carries a stable code and a message that is safe to show a user. */
export class SafeFetchError extends Error {
  constructor(
    public readonly code: SafeFetchCode,
    message: string,
    public readonly status?: number,
    public readonly contentType?: string,
  ) {
    super(message);
    this.name = "SafeFetchError";
  }
}

export interface SafeFetchOptions {
  maxBytes: number;
  expect: "html" | "json" | "xml";
  timeoutMs?: number;
}
export type SafeFetch = (url: string, options: SafeFetchOptions) => Promise<{ url: string; status: number; contentType: string; body: Buffer }>;

const TYPES = {
  html: /^(text\/html|application\/xhtml\+xml)\b/i,
  json: /^(application\/json|application\/[\w.+-]+\+json)\b/i,
  xml: /^(application\/xml|text\/xml|application\/[\w.+-]+\+xml)\b/i,
};
const INTERNAL = /(^|\.)(localhost|local|internal|home\.arpa)\.?$/;

/** Validate the URL itself, before any network access. IP addresses are refused outright. */
export function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeFetchError("bad_url", "That is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new SafeFetchError("bad_url", "Only http and https links are supported.");
  if (url.username || url.password) throw new SafeFetchError("bad_url", "Links with a username or password are not supported.");
  if (url.port !== "") throw new SafeFetchError("bad_url", "Only the standard web ports are supported.");
  const host = url.hostname.toLowerCase();
  // The URL parser writes every IPv4 spelling as four numbers, and IPv6 in brackets.
  if (host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host) || !host.includes(".") || INTERNAL.test(host)) {
    throw new SafeFetchError("blocked_address", "That address is not allowed.");
  }
  return url;
}

async function readCapped(res: Response, max: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > max) throw new SafeFetchError("too_large", "That page is too large to import.");
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

export const safeFetch: SafeFetch = async (rawUrl, options) => {
  const signal = AbortSignal.timeout(options.timeoutMs ?? 20_000);
  let current = checkUrl(rawUrl);
  try {
    for (let hop = 0; hop <= 5; hop++) {
      const res = await fetch(current.toString(), {
        redirect: "manual",
        signal,
        headers: { "user-agent": "CurateAI/1.0 (+reader; link import)" },
      });
      const location = res.headers.get("location");
      if ([301, 302, 303, 307, 308].includes(res.status) && location) {
        await res.body?.cancel();
        current = checkUrl(new URL(location, current).toString());
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new SafeFetchError("http_status", `The site answered with status ${res.status}.`, res.status);
      }
      const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (!TYPES[options.expect].test(contentType)) {
        await res.body?.cancel();
        throw new SafeFetchError("bad_content_type", "That link is not a type of page we can read.", undefined, contentType);
      }
      return { url: current.toString(), status: res.status, contentType, body: await readCapped(res, options.maxBytes) };
    }
    throw new SafeFetchError("too_many_redirects", "The link redirected too many times.");
  } catch (e) {
    if (e instanceof SafeFetchError) throw e;
    if (signal.aborted) throw new SafeFetchError("timeout", "The site took too long to respond.");
    throw new SafeFetchError("network", "We could not reach that site.");
  }
};
