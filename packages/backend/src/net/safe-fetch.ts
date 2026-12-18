import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import type { Readable } from "node:stream";
import { isPublicAddress } from "./ip.js";

export type SafeFetchCode =
  | "bad_url"
  | "blocked_address"
  | "dns_failed"
  | "too_many_redirects"
  | "timeout"
  | "too_large"
  | "bad_content_type"
  | "http_status"
  | "network";

/** Carries a stable code and a message that is safe to show a user. Never contains internal detail. */
export class SafeFetchError extends Error {
  constructor(
    public readonly code: SafeFetchCode,
    message: string,
    public readonly status?: number,
    /** The content type that was refused, for `bad_content_type`. Lets callers handle PDFs differently. */
    public readonly contentType?: string,
  ) {
    super(message);
    this.name = "SafeFetchError";
  }
}

export type ExpectedType = "html" | "pdf" | "json" | "xml" | "text" | "any";

export interface SafeFetchOptions {
  /** Cap on the body after decompression. */
  maxBytes: number;
  /** What the caller is willing to read; anything else is rejected before the body is downloaded. */
  expect?: ExpectedType;
  /** Whole-request deadline. Default 20s. */
  timeoutMs?: number;
  /** Time allowed to establish the connection. Default 5s. */
  connectTimeoutMs?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
}

export interface SafeFetchResult {
  /** Final URL after redirects. */
  url: string;
  status: number;
  contentType: string;
  body: Buffer;
}

export type SafeFetch = (url: string, options: SafeFetchOptions) => Promise<SafeFetchResult>;

export interface SafeFetchDeps {
  /** Resolve a hostname to every address it has. Replaceable for tests. */
  resolve?: (host: string) => Promise<Array<{ address: string; family: number }>>;
  /** Decide whether a resolved address may be connected to. Tests relax this to reach a local server. */
  allowAddress?: (ip: string) => boolean;
  /** Which explicit ports may be used. Defaults to 80 and 443 only. */
  allowPort?: (port: string) => boolean;
}

const DEFAULT_PORTS = new Set(["", "80", "443"]);
const defaultAllowPort = (port: string): boolean => DEFAULT_PORTS.has(port);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TYPES: Record<Exclude<ExpectedType, "any">, RegExp> = {
  html: /^(text\/html|application\/xhtml\+xml)\b/i,
  pdf: /^application\/pdf\b/i,
  json: /^(application\/json|application\/[\w.+-]+\+json)\b/i,
  xml: /^(application\/xml|text\/xml|application\/[\w.+-]+\+xml|application\/atom\+xml)\b/i,
  text: /^text\/plain\b/i,
};

/** Validate the URL itself, before any network access. Returns the parsed URL. */
export function checkUrl(raw: string, allowPort: (port: string) => boolean = defaultAllowPort): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeFetchError("bad_url", "That is not a valid URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SafeFetchError("bad_url", "Only http and https links are supported.");
  }
  if (url.username || url.password) {
    throw new SafeFetchError("bad_url", "Links with a username or password are not supported.");
  }
  if (!allowPort(url.port)) {
    throw new SafeFetchError("bad_url", "Only the standard web ports are supported.");
  }
  const host = hostOf(url);
  if (!host || host === "localhost" || host.endsWith(".localhost")) {
    throw new SafeFetchError("blocked_address", "That address is not allowed.");
  }
  return url;
}

const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, "").toLowerCase();

const defaultResolve = (host: string) => dnsLookup(host, { all: true, verbatim: true });

/**
 * Build a fetcher for user-supplied URLs. Every request:
 *  - is limited to http(s) on ports 80/443 with no userinfo;
 *  - resolves DNS itself and refuses if ANY address is not public unicast;
 *  - connects to the address it validated (so a second DNS answer cannot redirect it);
 *  - follows at most 5 redirects, re-validating each hop;
 *  - enforces connect and total timeouts and a post-decompression size cap;
 *  - checks the content type before reading the body;
 *  - sends no cookies or credentials and returns no internal error detail.
 */
export function createSafeFetch(deps: SafeFetchDeps = {}): SafeFetch {
  const resolve = deps.resolve ?? defaultResolve;
  const allow = deps.allowAddress ?? isPublicAddress;
  const allowPort = deps.allowPort ?? defaultAllowPort;

  async function pinAddress(host: string): Promise<{ address: string; family: 4 | 6 }> {
    let records: Array<{ address: string; family: number }>;
    if (isIP(host)) {
      records = [{ address: host, family: isIP(host) }];
    } else {
      try {
        records = await resolve(host);
      } catch {
        throw new SafeFetchError("dns_failed", "That site could not be found.");
      }
    }
    if (records.length === 0) throw new SafeFetchError("dns_failed", "That site could not be found.");
    // One bad address is enough to refuse: a host mixing public and internal records is an attack shape.
    if (records.some((r) => !allow(r.address))) {
      throw new SafeFetchError("blocked_address", "That address is not allowed.");
    }
    const first = records[0]!;
    return { address: first.address, family: first.family === 6 ? 6 : 4 };
  }

  return async function safeFetch(rawUrl, options) {
    const deadline = Date.now() + (options.timeoutMs ?? 20_000);
    const maxRedirects = options.maxRedirects ?? 5;
    let current = checkUrl(rawUrl, allowPort);

    for (let hop = 0; ; hop++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new SafeFetchError("timeout", "The site took too long to respond.");
      const pinned = await pinAddress(hostOf(current));
      const res = await requestOnce(current, pinned, options, remaining);

      if (REDIRECTS.has(res.status) && res.location) {
        if (hop >= maxRedirects) throw new SafeFetchError("too_many_redirects", "The link redirected too many times.");
        let next: URL;
        try {
          next = new URL(res.location, current);
        } catch {
          throw new SafeFetchError("bad_url", "The site sent an invalid redirect.");
        }
        current = checkUrl(next.toString(), allowPort);
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        throw new SafeFetchError("http_status", `The site answered with status ${res.status}.`, res.status);
      }
      return { url: current.toString(), status: res.status, contentType: res.contentType, body: res.body };
    }
  };
}

interface Raw {
  status: number;
  location?: string;
  contentType: string;
  body: Buffer;
}

function requestOnce(
  url: URL,
  pinned: { address: string; family: 4 | 6 },
  options: SafeFetchOptions,
  totalMs: number,
): Promise<Raw> {
  return new Promise<Raw>((resolve, reject) => {
    const secure = url.protocol === "https:";
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(total);
      clearTimeout(connect);
      fn();
    };
    const fail = (err: SafeFetchError): void => {
      finish(() => {
        req.destroy();
        reject(err);
      });
    };

    const req = (secure ? https : http).request(
      {
        protocol: url.protocol,
        hostname: hostOfUrl(url),
        port: url.port || (secure ? 443 : 80),
        path: url.pathname + url.search,
        method: "GET",
        // Connect to the address we validated; the hostname still drives Host, SNI and certificate checks.
        lookup: (_host, opts, cb) => {
          const entry = { address: pinned.address, family: pinned.family };
          if ((opts as { all?: boolean }).all) (cb as (e: null, a: unknown) => void)(null, [entry]);
          else cb(null, entry.address, entry.family);
        },
        agent: false,
        headers: {
          "user-agent": "CurateAI/1.0 (+reader; link import)",
          accept: acceptFor(options.expect),
          "accept-encoding": "gzip, deflate, br",
          ...stripCredentials(options.headers),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        const contentType = String(res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();

        if (REDIRECTS.has(status) && location) {
          res.resume();
          finish(() => resolve({ status, location, contentType, body: Buffer.alloc(0) }));
          return;
        }
        if (status >= 200 && status < 300 && !typeAllowed(contentType, options.expect)) {
          res.resume();
          fail(new SafeFetchError("bad_content_type", "That link is not a type of page we can read.", undefined, contentType));
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          finish(() => resolve({ status, contentType, body: Buffer.alloc(0) }));
          return;
        }

        const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
        let stream: Readable = res;
        if (encoding === "gzip" || encoding === "x-gzip") stream = res.pipe(createGunzip());
        else if (encoding === "deflate") stream = res.pipe(createInflate());
        else if (encoding === "br") stream = res.pipe(createBrotliDecompress());
        else if (encoding && encoding !== "identity") {
          res.resume();
          fail(new SafeFetchError("network", "The site sent a format we cannot read."));
          return;
        }
        stream.on("error", () => fail(new SafeFetchError("network", "The site sent a broken response.")));

        const chunks: Buffer[] = [];
        let size = 0;
        stream.on("data", (chunk: Buffer) => {
          size += chunk.length;
          // Counted after decompression, so a small compressed bomb is still caught.
          if (size > options.maxBytes) {
            res.destroy();
            fail(new SafeFetchError("too_large", "That page is too large to import."));
            return;
          }
          chunks.push(chunk);
        });
        stream.on("end", () => {
          const body = Buffer.concat(chunks);
          if (options.expect === "pdf" && !body.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
            fail(new SafeFetchError("bad_content_type", "That file is not a PDF."));
            return;
          }
          finish(() => resolve({ status, contentType, body }));
        });
      },
    );

    const total = setTimeout(() => fail(new SafeFetchError("timeout", "The site took too long to respond.")), totalMs);
    const connect = setTimeout(
      () => fail(new SafeFetchError("timeout", "The site took too long to respond.")),
      Math.min(options.connectTimeoutMs ?? 5_000, totalMs),
    );
    req.on("socket", (socket) => {
      if (!socket.connecting) clearTimeout(connect);
      else socket.once(secure ? "secureConnect" : "connect", () => clearTimeout(connect));
    });
    req.on("error", () => fail(new SafeFetchError("network", "We could not reach that site.")));
    req.end();
  });
}

/** Cookies and credentials are never forwarded, whatever the caller passes. */
function stripCredentials(headers: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([k]) => !["cookie", "authorization", "proxy-authorization"].includes(k.toLowerCase())),
  );
}

const hostOfUrl = (url: URL): string => url.hostname.replace(/^\[|\]$/g, "");

function acceptFor(expect: ExpectedType = "any"): string {
  switch (expect) {
    case "html": return "text/html,application/xhtml+xml;q=0.9";
    case "pdf": return "application/pdf";
    case "json": return "application/json";
    case "xml": return "application/xml,application/atom+xml,text/xml";
    case "text": return "text/plain";
    default: return "*/*";
  }
}

function typeAllowed(contentType: string, expect: ExpectedType = "any"): boolean {
  if (expect === "any") return true;
  return TYPES[expect].test(contentType);
}
