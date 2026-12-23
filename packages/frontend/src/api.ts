import type { SearchResponse, Stats } from "@curate-ai/shared";
import {
  AuthMe as AuthMeSchema,
  SearchResponse as SearchResponseSchema,
  Stats as StatsSchema,
} from "@curate-ai/shared";
import type { TagItem, PrivacyNotice, CollectionSummary, CollectionDetail, DiscoverResponse, LibraryEntries, Usage, Source, SourceInput, NextRecommendation, NoteSearchResponse, RelatedList, TagSuggestions, GraphEdge, GraphResponse, Annotation, AnnotationInput, AuthMe, JobStatus, LibraryList, ProgressBeat, ProgressResult, ReaderInfo, ReadingStatus, Workbench } from "@curate-ai/shared";
import {
  TagList as TagListSchema,
  PrivacyNotice as PrivacyNoticeSchema,
  CollectionList as CollectionListSchema,
  CollectionDetail as CollectionDetailSchema,
  CollectionItems as CollectionItemsSchema,
  DocCollections as DocCollectionsSchema,
  DiscoverResponse as DiscoverResponseSchema,
  AddUrlResponse as AddUrlResponseSchema,
  JobStatus as JobStatusSchema,
  Annotation as AnnotationSchema,
  AnnotationList as AnnotationListSchema,
  GraphResponse as GraphResponseSchema,
  LibraryList as LibraryListSchema,
  NextRecommendation as NextRecommendationSchema,
  NoteSearchResponse as NoteSearchResponseSchema,
  RelatedList as RelatedListSchema,
  LibraryEntries as LibraryEntriesSchema,
  Usage as UsageSchema,
  Source as SourceSchema,
  SourceList as SourceListSchema,
  TagSuggestions as TagSuggestionsSchema,
  ProgressResult as ProgressResultSchema,
  ReaderInfo as ReaderInfoSchema,
  Workbench as WorkbenchSchema,
} from "@curate-ai/shared";

import { workbenchFromLibrary } from "./lib/workbench.js";

const BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "/api";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The server's JSON error body, for codes that carry more (duplicate_file has the document id). */
    readonly body: Record<string, unknown> | null = null,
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
      ...(init.body && !(init.body instanceof FormData) ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  });
  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/me") onUnauthorized?.();
    const body = (await res.json().catch(() => null)) as ({ error?: string } & Record<string, unknown>) | null;
    throw new ApiError(res.status, body?.error ?? `request failed (${res.status})`, body);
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
  try {
    return WorkbenchSchema.parse(await request("/workbench", { signal }));
  } catch (e) {
    // The server has no /workbench yet: build the desk from the library instead.
    if (e instanceof ApiError && e.status === 404) return workbenchFromLibrary(await fetchLibraryEntries({ sort: "recent" }, signal));
    throw e;
  }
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

export type LibrarySort = "recent" | "saved" | "title";
export async function fetchLibraryEntries(opts: { status?: string; sort?: LibrarySort; tag?: string; collection?: string }, signal?: AbortSignal): Promise<LibraryEntries["items"]> {
  const p = new URLSearchParams({ limit: "200", sort: opts.sort ?? "recent" });
  if (opts.status) p.set("status", opts.status);
  if (opts.tag) p.set("tag", opts.tag);
  if (opts.collection) p.set("collection", opts.collection);
  return LibraryEntriesSchema.parse(await request(`/library?${p}`, { signal })).items;
}

export async function removeFromLibrary(docId: string): Promise<void> {
  await request(`/library/${encodeURIComponent(docId)}`, { method: "DELETE" });
}

export async function fetchUsage(signal?: AbortSignal): Promise<Usage> {
  return UsageSchema.parse(await request("/me/usage", { signal }));
}

/** The user's own data as JSON, for saving to disk. */
export async function exportMyData(): Promise<Blob> {
  const res = await fetch(`${BASE}/me/export`, { credentials: "same-origin" });
  if (!res.ok) throw new ApiError(res.status, `export failed (${res.status})`);
  return res.blob();
}

export async function deleteAccount(): Promise<void> {
  await request("/me", { method: "DELETE" });
}

/** Upload a PDF as a new private document. `title` must be sent before the file. */
export async function uploadPdf(file: File, title?: string): Promise<{ documentId: string }> {
  const form = new FormData();
  if (title) form.append("title", title);
  form.append("file", file);
  const r = (await request("/documents/upload", { method: "POST", body: form })) as { documentId?: string } | null;
  if (!r?.documentId) throw new ApiError(500, "upload failed");
  return { documentId: r.documentId };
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

const enc = encodeURIComponent;

export async function fetchTags(signal?: AbortSignal): Promise<TagItem[]> {
  return TagListSchema.parse(await request("/tags", { signal })).tags;
}
export async function fetchDocTags(docId: string, signal?: AbortSignal): Promise<TagItem[]> {
  return TagListSchema.parse(await request(`/documents/${enc(docId)}/tags`, { signal })).tags;
}
export async function removeDocTag(docId: string, tagId: string): Promise<void> {
  await request(`/documents/${enc(docId)}/tags/${enc(tagId)}`, { method: "DELETE" });
}

export async function fetchCollections(signal?: AbortSignal): Promise<CollectionSummary[]> {
  return CollectionListSchema.parse(await request("/collections", { signal })).collections;
}
export async function createCollection(name: string, description = ""): Promise<void> {
  await request("/collections", { method: "POST", body: JSON.stringify({ name, ...(description ? { description } : {}) }) });
}
export async function fetchCollection(id: string, signal?: AbortSignal): Promise<CollectionDetail> {
  return CollectionDetailSchema.parse(await request(`/collections/${enc(id)}`, { signal }));
}
export async function deleteCollection(id: string): Promise<void> {
  await request(`/collections/${enc(id)}`, { method: "DELETE" });
}
export async function addToCollection(id: string, documentId: string): Promise<void> {
  await request(`/collections/${enc(id)}/items`, { method: "POST", body: JSON.stringify({ documentId }) });
}
export async function removeFromCollection(id: string, documentId: string): Promise<void> {
  await request(`/collections/${enc(id)}/items/${enc(documentId)}`, { method: "DELETE" });
}
export async function reorderCollection(id: string, documentIds: string[]): Promise<CollectionDetail["items"]> {
  return CollectionItemsSchema.parse(await request(`/collections/${enc(id)}/order`, { method: "PUT", body: JSON.stringify({ documentIds }) })).items;
}
export async function fetchDocCollections(docId: string, signal?: AbortSignal): Promise<{ id: string; name: string }[]> {
  return DocCollectionsSchema.parse(await request(`/documents/${enc(docId)}/collections`, { signal })).collections;
}

export type DiscoverProvider = "openalex" | "arxiv";
export async function discover(q: string, provider: DiscoverProvider | "", signal?: AbortSignal): Promise<DiscoverResponse> {
  const p = new URLSearchParams({ q, limit: "10" });
  if (provider) p.set("provider", provider);
  return DiscoverResponseSchema.parse(await request(`/discover?${p}`, { signal }));
}
/** Starts an import; returns the job to poll with fetchJob. */
export async function importDiscovered(provider: DiscoverProvider, externalId: string): Promise<string> {
  const r = (await request("/discover/import", { method: "POST", body: JSON.stringify({ provider, externalId }) })) as { jobId?: string } | null;
  if (!r?.jobId) throw new ApiError(500, "import failed");
  return r.jobId;
}

export async function fetchPrivacy(signal?: AbortSignal): Promise<PrivacyNotice> {
  return PrivacyNoticeSchema.parse(await request("/privacy", { signal }));
}
export async function renameDocument(docId: string, title: string): Promise<void> {
  await request(`/documents/${enc(docId)}`, { method: "PATCH", body: JSON.stringify({ title }) });
}
