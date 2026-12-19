import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Collections } from "./Collections.js";
import { CollectionView } from "./CollectionView.js";
import { Discover } from "./Discover.js";
import { Privacy } from "./Privacy.js";
import { DocTags } from "../components/DocTags.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

let calls: { m: string; url: string; body?: any }[];
function mock(h: (m: string, url: string, body?: any) => { body?: unknown; status?: number } | undefined): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), m = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ m, url, body });
    const r = h(m, url, body) ?? { body: {}, status: 404 };
    return Promise.resolve(new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), { status: r.status ?? 200 }));
  }));
}
const at = (path: string, el: ReactElement, entry = path) => render(<RouterProvider router={createMemoryRouter([{ path, element: el }], { initialEntries: [entry] })} />);

const col = { id: "c1", name: "Thesis", description: "", count: 2, finished: 1, createdAt: "x", updatedAt: "x" };
const item = (id: string, pos: number) => ({ documentId: id, title: `Paper ${id}`, position: pos, addedAt: "x", status: "unread", percent: 0 });

describe("Collections", () => {
  it("lists, and creates one", async () => {
    mock((m, url) => (m === "POST" ? { status: 201, body: col } : url.endsWith("/collections") ? { body: { collections: [col] } } : undefined));
    at("/collections", <Collections />);
    expect(await screen.findByRole("link", { name: "Thesis" })).toBeTruthy();
    expect(screen.getByText(/2 papers · 1 read/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Collection name"), { target: { value: "New" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(calls.find((c) => c.m === "POST")?.body).toEqual({ name: "New" }));
  });

  it("says when the name is taken", async () => {
    mock((m, url) => (m === "POST" ? { status: 409, body: { error: "conflict" } } : { body: { collections: [] } }));
    at("/collections", <Collections />);
    fireEvent.change(await screen.findByLabelText("Collection name"), { target: { value: "Dup" } });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/already have/i);
  });
});

describe("CollectionView", () => {
  const detail = { ...col, items: [item("a", 0), item("b", 1)] };
  it("reorders through the server and removes an item", async () => {
    mock((m, url, body) =>
      url.endsWith("/order") ? { body: { items: body.documentIds.map((d: string, i: number) => item(d, i)) } }
      : m === "DELETE" ? { status: 204 } : { body: detail });
    at("/collections/:id", <CollectionView />, "/collections/c1");
    await screen.findByText("Paper a");
    fireEvent.click(screen.getByRole("button", { name: "Move Paper a down" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/order"))?.body).toEqual({ documentIds: ["b", "a"] }));
    const row = (await screen.findByText("Paper b")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: /remove from collection/i }));
    await waitFor(() => expect(screen.queryByText("Paper b")).toBeNull());
    expect(calls.some((c) => c.m === "DELETE" && c.url.endsWith("/items/b"))).toBe(true);
  });
});

describe("Discover", () => {
  const result = (o: object) => ({ provider: "openalex", externalId: "W1", title: "Found paper", authors: ["A", "B"], year: 2024, abstract: "About things", url: "https://x.test/1", pdfUrl: null, openAccess: true, citedBy: 7, venue: null, savedDocumentId: null, ...o });
  it("searches and imports with a job", async () => {
    mock((m, url) => url.includes("/discover/import") ? { status: 202, body: { jobId: "j1" } }
      : url.includes("/discover?") ? { body: { results: [result({}), result({ externalId: "W2", title: "Already here", savedDocumentId: "d2" })], errors: [] } }
      : url.includes("/jobs/") ? { body: { id: "j1", status: "done", documentId: "d9" } } : undefined);
    at("/discover", <Discover />, "/discover?q=rag");
    expect(await screen.findByText("Found paper")).toBeTruthy();
    expect(screen.getAllByText(/7 citations/)).toHaveLength(2);
    expect(screen.getByRole("link", { name: /in your library/i }).getAttribute("href")).toBe("/read/d2");
    fireEvent.click(screen.getByRole("button", { name: "Save to library" }));
    await waitFor(() => expect(screen.getAllByRole("link", { name: /in your library/i })).toHaveLength(2), { timeout: 4000 });
    expect(calls.find((c) => c.url.includes("/import"))?.body).toEqual({ provider: "openalex", externalId: "W1" });
  });

  it("notes when one provider failed", async () => {
    mock(() => ({ body: { results: [result({})], errors: [{ provider: "arxiv", message: "x" }] } }));
    at("/discover", <Discover />, "/discover?q=rag");
    expect(await screen.findByText(/arXiv didn't answer/)).toBeTruthy();
  });
});

describe("Privacy", () => {
  it("renders the notice", async () => {
    mock(() => ({ body: { version: "v1", text: "# Privacy notice\n\n## What we keep\n- **Your account:** name\n- notes" } }));
    at("/privacy", <Privacy />);
    expect(await screen.findByRole("heading", { name: "Privacy notice" })).toBeTruthy();
    expect(screen.getByText("Your account:").tagName).toBe("B");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });
});

describe("DocTags", () => {
  it("adds and removes a tag", async () => {
    let tags = [{ id: "t1", name: "rag" }];
    mock((m, url, body) => {
      if (url.includes("tag-suggestions")) return { body: { suggestions: [] } };
      if (m === "POST") { tags = [...tags, { id: "t2", name: body.name }]; return { status: 201, body: tags[1] }; }
      if (m === "DELETE") { tags = tags.filter((t) => !url.endsWith(t.id)); return { status: 204 }; }
      return { body: { tags } };
    });
    at("/", <DocTags docId="d1" />);
    expect(await screen.findByText("rag")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Add a tag"), { target: { value: "eval" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("eval")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove tag rag" }));
    await waitFor(() => expect(screen.queryByText("rag")).toBeNull());
  });
});
