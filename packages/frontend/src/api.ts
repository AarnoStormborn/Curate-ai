import type { SearchResponse, Stats } from "@curate-ai/shared";
import {
  AuthMe as AuthMeSchema,
  SearchResponse as SearchResponseSchema,
  Stats as StatsSchema,
} from "@curate-ai/shared";
import type { Source, SourceInput, NextRecommendation, NoteSearchResponse, RelatedList, TagSuggestions, GraphEdge, GraphResponse, Annotation, AnnotationInput, AuthMe, JobStatus, LibraryList, ProgressBeat, ProgressResult, ReaderInfo, ReadingStatus, Workbench } from "@curate-ai/shared";
import {
  AddUrlResponse as AddUrlResponseSchema,
  JobStatus as JobStatusSchema,
  Annotation as AnnotationSchema,
  AnnotationList as AnnotationListSchema,
  GraphResponse as GraphResponseSchema,
  LibraryList as LibraryListSchema,
  NextRecommendation as NextRecommendationSchema,
  NoteSearchResponse as NoteSearchResponseSchema,
  RelatedList as RelatedListSchema,
  Source as SourceSchema,
  SourceList as SourceListSchema,
  TagSuggestions as TagSuggestionsSchema,
  ProgressResult as ProgressResultSchema,
  ReaderInfo as ReaderInfoSchema,
  Workbench as WorkbenchSchema,
} from "@curate-ai/shared";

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
  sourceType?: string;
  limit?: number;
  signal?: AbortSignal;
}

export async function search(q: string, opts: SearchOptions): Promise<SearchResponse> {
  const params = new URLSearchParams({ q, limit: String(opts.limit ?? 20) });
  if (opts.sourceType) params.set("sourceType", opts.sourceType);
  return SearchResponseSchema.parse(await request(`/search?${params}`, { signal: opts.signal }));
}

export async function searchNotes(q: string, signal?: AbortSignal): Promise<NoteSearchResponse> {
  const params = new URLSearchParams({ q, scope: "notes", limit: "20" });
  return NoteSearchResponseSchema.parse(await request(`/search?${params}`, { signal }));
}

export async function fetchRelated(docId: string, signal?: AbortSignal): Promise<RelatedList> {
  return RelatedListSchema.parse(await request(`/documents/${encodeURIComponent(docId)}/related`, { signal }));
}

export async function fetchNextRecommendation(signal?: AbortSignal): Promise<NextRecommendation> {
  return NextRecommendationSchema.parse(await request("/recommendations/next", { signal }));
}

export async function fetchTagSuggestions(docId: string, signal?: AbortSignal): Promise<TagSuggestions> {
  return TagSuggestionsSchema.parse(await request(`/documents/${encodeURIComponent(docId)}/tag-suggestions`, { signal }));
}

/** Proposed endpoint: attach a tag (created if new) to a document. Backend to confirm. */
export async function addTag(docId: string, name: string): Promise<void> {
  await request(`/documents/${encodeURIComponent(docId)}/tags`, { method: "POST", body: JSON.stringify({ name }) });
}

export async function fetchStats(): Promise<Stats> {
  return StatsSchema.parse(await request("/stats"));
}

export async function triggerIngest(mode: "seed" | "live"): Promise<void> {
  await request("/ingest", { method: "POST", body: JSON.stringify({ mode }) });
}

/** PUT /api/library/:documentId (backend milestone 3; until then this fails and the UI says so). */
export async function saveToLibrary(documentId: string): Promise<void> {
  await request(`/library/${encodeURIComponent(documentId)}`, { method: "PUT" });
}

export async function fetchWorkbench(signal?: AbortSignal): Promise<Workbench> {
  return WorkbenchSchema.parse(await request("/workbench", { signal }));
}

export async function fetchLibrary(signal?: AbortSignal): Promise<LibraryList> {
  return LibraryListSchema.parse(await request("/library?limit=60&sort=recent", { signal }));
}

export async function addUrl(url: string): Promise<{ jobId: string; documentId?: string }> {
  return AddUrlResponseSchema.parse(await request("/documents/url", { method: "POST", body: JSON.stringify({ url }) }));
}

export async function fetchJob(id: string): Promise<JobStatus> {
  return JobStatusSchema.parse(await request(`/jobs/${encodeURIComponent(id)}`));
}

export async function fetchReader(docId: string, signal?: AbortSignal): Promise<ReaderInfo> {
  return ReaderInfoSchema.parse(await request(`/documents/${encodeURIComponent(docId)}/reader`, { signal }));
}

/** `keepalive` lets the last beat survive the tab closing. */
export async function sendProgress(docId: string, beat: ProgressBeat, keepalive = false): Promise<ProgressResult> {
  return ProgressResultSchema.parse(
    await request(`/library/${encodeURIComponent(docId)}/progress`, { method: "POST", body: JSON.stringify(beat), keepalive }),
  );
}

export async function setStatus(docId: string, status: ReadingStatus): Promise<void> {
  await request(`/library/${encodeURIComponent(docId)}`, { method: "PATCH", body: JSON.stringify({ status }) });
}

export async function fetchAnnotations(docId: string, signal?: AbortSignal): Promise<Annotation[]> {
  return AnnotationListSchema.parse(await request(`/documents/${encodeURIComponent(docId)}/annotations`, { signal })).annotations;
}

export async function createAnnotation(input: AnnotationInput): Promise<Annotation> {
  return AnnotationSchema.parse(await request("/annotations", { method: "POST", body: JSON.stringify(input) }));
}

export async function updateAnnotation(id: string, patch: { bodyMd?: string; color?: string }): Promise<Annotation> {
  return AnnotationSchema.parse(await request(`/annotations/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }));
}

export async function deleteAnnotation(id: string): Promise<void> {
  await request(`/annotations/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Everything in the library; edge types are filtered in the browser so toggling is instant. */
export async function fetchGraph(signal?: AbortSignal): Promise<GraphResponse> {
  return GraphResponseSchema.parse(await request("/graph?scope=library", { signal }));
}

/** POST /api/links: a user-made connection between two documents. */
export async function createLink(from: string, to: string): Promise<GraphEdge> {
  await request("/links", { method: "POST", body: JSON.stringify({ fromType: "document", fromId: from, toType: "document", toId: to }) });
  return { source: from, target: to, type: "link", weight: 1 };
}

export async function fetchSources(signal?: AbortSignal): Promise<Source[]> {
  return SourceListSchema.parse(await request("/sources", { signal })).sources;
}

export async function createSource(input: SourceInput): Promise<Source> {
  return SourceSchema.parse(await request("/sources", { method: "POST", body: JSON.stringify(input) }));
}

export async function updateSource(id: string, input: SourceInput): Promise<Source> {
  return SourceSchema.parse(await request(`/sources/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(input) }));
}

export async function deleteSource(id: string): Promise<void> {
  await request(`/sources/${encodeURIComponent(id)}`, { method: "DELETE" });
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
