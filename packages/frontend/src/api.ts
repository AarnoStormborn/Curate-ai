import type { SearchResponse, Stats } from "@curate-ai/shared";
import {
  AuthMe as AuthMeSchema,
  SearchResponse as SearchResponseSchema,
  Stats as StatsSchema,
} from "@curate-ai/shared";
import type { AuthMe } from "@curate-ai/shared";

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "/api";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Called when any request other than the session check returns 401. */
let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: (() => void) | null): void => {
  onUnauthorized = fn;
};

async function request(path: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: "same-origin",
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  });
  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/me") onUnauthorized?.();
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `request failed (${res.status})`);
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

export interface SearchOptions {
  hybrid: boolean;
  mode?: string;
  sourceType?: string;
  limit?: number;
}

export async function search(q: string, opts: SearchOptions): Promise<SearchResponse> {
  const params = new URLSearchParams({ q, hybrid: String(opts.hybrid), limit: String(opts.limit ?? 10) });
  if (opts.mode) params.set("mode", opts.mode);
  if (opts.sourceType) params.set("sourceType", opts.sourceType);
  return SearchResponseSchema.parse(await request(`/search?${params}`));
}

export async function fetchStats(): Promise<Stats> {
  return StatsSchema.parse(await request("/stats"));
}

export async function triggerIngest(mode: "seed" | "live"): Promise<void> {
  await request("/ingest", { method: "POST", body: JSON.stringify({ mode }) });
}

export async function fetchMe(): Promise<AuthMe> {
  return AuthMeSchema.parse(await request("/auth/me"));
}

export async function devLogin(email: string, name?: string): Promise<void> {
  await request("/auth/dev-login", { method: "POST", body: JSON.stringify({ email, name }) });
}

export async function logout(): Promise<void> {
  await request("/auth/logout", { method: "POST" });
}

/** Google sign-in is a full-page redirect handled by the backend. */
export const GOOGLE_SIGN_IN_URL = `${BASE}/auth/google`;
