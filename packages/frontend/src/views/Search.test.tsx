import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import Search from "./Search.js";

const HIT = {
  documentId: "d1", title: "Dense embeddings for semantic search", url: "https://example.com/1",
  source: "arXiv", sourceType: "arxiv", snippet: "Text embeddings map strings to vectors.",
  score: { rrf: 0.016, from: ["bm25", "vector"] }, tags: ["embeddings"], publishedAt: "2025-01-01T00:00:00Z",
};
const RES = (results: unknown[]) => ({
  query: "q", results,
  meta: { tookMs: 3, candidates: 1, from: { bm25: 1, vector: 1 }, mode: "hybrid", reranked: false, expanded: false },
});

let calls: string[];
function mock(opts: { results?: unknown[]; searchStatus?: number; putStatus?: number } = {}): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("/search")) {
      return Promise.resolve(new Response(JSON.stringify(opts.searchStatus ? { error: "boom" } : RES(opts.results ?? [HIT])), { status: opts.searchStatus ?? 200 }));
    }
    return Promise.resolve(new Response(JSON.stringify({}), { status: opts.putStatus ?? 200 }));
  }));
}
const open = (path: string) =>
  render(<RouterProvider router={createMemoryRouter([{ path: "/search", Component: Search }], { initialEntries: [path] })} />);

beforeEach(mock);
afterEach(cleanup);

describe("Search", () => {
  it("shows a hint with no query and does not call the API", () => {
    open("/search");
    expect(screen.getByText(/search by topic/i)).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it("searches from the URL and hides scores", async () => {
    open("/search?q=embeddings");
    expect(await screen.findByText(/dense embeddings/i)).toBeTruthy();
    expect(screen.queryByText(/rrf|bm25/i)).toBeNull();
    expect(calls[0]).toContain("q=embeddings");
  });

  it("filters by source", async () => {
    open("/search?q=embeddings");
    await screen.findByText(/dense embeddings/i);
    fireEvent.click(screen.getByRole("button", { name: "arXiv" }));
    await waitFor(() => expect(calls.some((c) => c.includes("sourceType=arxiv"))).toBe(true));
  });

  it("shows an empty state", async () => {
    mock({ results: [] });
    open("/search?q=zzz");
    expect(await screen.findByText(/nothing found/i)).toBeTruthy();
  });

  it("shows an error with retry", async () => {
    mock({ searchStatus: 500 });
    open("/search?q=x");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  it("saves a result", async () => {
    open("/search?q=embeddings");
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(calls).toContain("PUT /api/library/d1");
  });

  it("explains when saving is not available yet", async () => {
    mock({ putStatus: 404 });
    open("/search?q=embeddings");
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect(await screen.findByText(/isn't available yet/i)).toBeTruthy();
  });
});
