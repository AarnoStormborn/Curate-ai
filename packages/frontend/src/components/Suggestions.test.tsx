import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import type { ReactNode } from "react";
import { RelatedPapers } from "./RelatedPapers.js";
import { ReadNextCard } from "./ReadNextCard.js";
import { SuggestedTags } from "./SuggestedTags.js";
import { ResultItem } from "./ResultItem.js";
import Search from "../views/Search.js";

afterEach(cleanup);

let calls: string[];
function mock(routes: Record<string, { body: unknown; status?: number }>): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    const hit = Object.entries(routes).find(([k]) => url.includes(k));
    return Promise.resolve(new Response(JSON.stringify(hit?.[1].body ?? {}), { status: hit?.[1].status ?? (hit ? 200 : 404) }));
  }));
}
const wrap = (ui: ReactNode, entry = "/x", path = "/x") => render(<RouterProvider router={createMemoryRouter([{ path, element: ui }], { initialEntries: [entry] })} />);

const B = [{ documentId: "l1", title: "BM25 framework" }, { documentId: "l2", title: "Dense retrieval" }];

describe("RelatedPapers", () => {
  it("lists neighbours with the reason and a save button", async () => {
    mock({ "/related": { body: { related: [{ documentId: "r1", title: "ColBERT", source: "arXiv", year: 2020, because: B }] } }, "/library/r1": { body: {} } });
    wrap(<RelatedPapers docId="d1" />);
    expect(await screen.findByText("ColBERT")).toBeTruthy();
    expect(screen.getByText(/close to “BM25 framework” and “Dense retrieval”/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(calls).toContain("PUT /api/library/r1");
  });

  it("draws nothing when there are no related papers, or the endpoint fails", async () => {
    mock({ "/related": { body: { related: [] } } });
    const { container } = wrap(<RelatedPapers docId="d1" />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(container.querySelector(".related")).toBeNull();
    cleanup();
    mock({ "/related": { body: { error: "x" }, status: 500 } });
    const r2 = wrap(<RelatedPapers docId="d1" />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(r2.container.querySelector(".related")).toBeNull();
  });
});

describe("ReadNextCard", () => {
  it("shows the paper and why", async () => {
    mock({ "/recommendations/next": { body: { recommendation: { documentId: "n1", title: "HyDE", because: B } } } });
    wrap(<ReadNextCard />);
    expect(await screen.findByRole("link", { name: "HyDE" })).toBeTruthy();
    expect(screen.getByText(/because you read or highlighted papers like/i)).toBeTruthy();
  });

  it("is hidden when there is no recommendation", async () => {
    mock({ "/recommendations/next": { body: { recommendation: null } } });
    const { container } = wrap(<ReadNextCard />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(container.querySelector(".readnext")).toBeNull();
  });
});

describe("SuggestedTags", () => {
  it("accepts one tag and ignores another", async () => {
    mock({ "/tag-suggestions": { body: { suggestions: [{ name: "retrieval", votes: 3 }, { name: "nlp", votes: 2 }] } }, "/tags": { body: {} } });
    wrap(<SuggestedTags docId="d1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add tag retrieval" }));
    expect(await screen.findByText("retrieval ✓")).toBeTruthy();
    expect(calls).toContain("POST /api/documents/d1/tags");
    fireEvent.click(screen.getByRole("button", { name: "Ignore nlp" }));
    expect(screen.queryByRole("button", { name: "Add tag nlp" })).toBeNull();
  });

  it("is hidden with no suggestions", async () => {
    mock({ "/tag-suggestions": { body: { suggestions: [] } } });
    const { container } = wrap(<SuggestedTags docId="d1" />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(container.querySelector(".suggest")).toBeNull();
  });
});

describe("novelty tag", () => {
  const base = { documentId: "d", title: "T", source: "arXiv", sourceType: "arxiv" as const, score: { rrf: 1, from: ["bm25" as const] }, tags: [] };
  it("labels familiar results and explains on hover", () => {
    wrap(<ResultItem result={{ ...base, novelty: { kind: "familiar", because: B } }} />);
    expect(screen.getByText("Familiar").getAttribute("title")).toMatch(/BM25 framework/);
  });
  it("labels new territory", () => {
    wrap(<ResultItem result={{ ...base, novelty: { kind: "new", because: [B[0]!] } }} />);
    expect(screen.getByText("New territory").getAttribute("title")).toMatch(/Nearest is “BM25 framework”/);
  });
  it("shows nothing when the backend sends no novelty", () => {
    wrap(<ResultItem result={base} />);
    expect(screen.queryByText(/familiar|new territory/i)).toBeNull();
  });
});

describe("search in notes", () => {
  it("shows matching notes with their paper and page", async () => {
    mock({ "scope=notes": { body: { results: [{ annotationId: "a1", documentId: "d1", title: "Attention", page: 4, quote: "self-attention", text: "key idea" }] } } });
    wrap(<Search />, "/search?q=idea&scope=notes", "/search");
    expect(await screen.findByText("key idea")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Attention" }).getAttribute("href")).toBe("/read/d1");
    expect(screen.getByText(/p\. 4/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Source" })).toBeNull();
  });
});
