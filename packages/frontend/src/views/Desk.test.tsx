import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Desk } from "./Desk.js";

const WB = {
  resume: { documentId: "d1", title: "Attention Is All You Need", authors: ["Vaswani", "Shazeer", "Parmar"], year: 2017, percent: 40, pageCount: 15, pagesRead: [1, 2, 3, 4, 5, 6], lastPage: 6, lastHighlight: { quote: "self-attention relates positions", page: 3 } },
  alsoOpen: [{ documentId: "d2", title: "BERT", percent: 10 }],
  counts: { unread: 5, reading: 2, finished: 4 },
  minutesPerDay: [0, 10, 20, 0, 5, 30, 15].map((minutes, i) => ({ date: `2026-12-${String(10 + i).padStart(2, "0")}`, minutes })),
  streakDays: 4,
  olderNote: null,
};
const entry = (documentId: string, title: string) => ({ documentId, title, source: "arXiv", url: null, kind: null, hasFile: false, savedAt: "2026-01-01T00:00:00Z", status: "unread", statusManual: false, percent: 0, lastPosition: null, pagesRead: 0, pageCount: null, secondsRead: 0, startedAt: null, finishedAt: null, lastReadAt: null });
const LIB = { items: ["Attention Is All You Need", "Two", "Three", "Four", "Five", "Six"].map((t, i) => entry(`d${i + 1}`, t)) };

let calls: string[];
function mock(over: { wb?: unknown; wbStatus?: number; job?: unknown; addStatus?: number } = {}): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status }));
    if (url.endsWith("/workbench")) return json(over.wbStatus ? { error: "x" } : (over.wb ?? WB), over.wbStatus ?? 200);
    if (url.includes("/library")) return json(LIB);
    if (url.includes("scope=notes")) return json({ results: [{ annotationId: "a1", documentId: "d2", title: "Two", page: 1, quote: "q", text: "my margin thought" }] });
    if (url.endsWith("/documents/url")) return over.addStatus ? json({ error: "bad_url" }, over.addStatus) : json({ jobId: "j1" }, 202);
    if (url.includes("/jobs/")) return json(over.job ?? { id: "j1", status: "done", documentId: "d9" });
    return json({}, 404);
  }));
}
const open = () => render(<RouterProvider router={createMemoryRouter([{ path: "/home", Component: Desk }], { initialEntries: ["/home"] })} />);

beforeEach(() => { vi.useRealTimers(); mock(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Desk", () => {
  it("shows resume card, counts, also-open and the top of the library", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "Attention Is All You Need", level: 2 })).toBeTruthy();
    expect(screen.getByText(/2 reading · 5 to read · 4 read/)).toBeTruthy();
    expect(screen.getByText(/self-attention relates positions/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /resume/i }).getAttribute("href")).toBe("/read/d1");
    expect(screen.getByRole("img", { name: "6 of 15 pages read" })).toBeTruthy();
    expect(screen.getByText(/BERT/)).toBeTruthy();
    expect(screen.getByText(/4 days running/)).toBeTruthy();
    expect(await screen.findByRole("link", { name: "Five" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Six" })).toBeNull();
    expect(screen.getByRole("link", { name: "Full library" }).getAttribute("href")).toBe("/library");
  });

  it("searches saved titles and notes, and links wider", async () => {
    open();
    fireEvent.change(await screen.findByLabelText("Search your saved items"), { target: { value: "six" } });
    expect(await screen.findByRole("link", { name: "Six" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Five" })).toBeNull();
    expect(await screen.findByRole("link", { name: "my margin thought" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Search all papers" }).getAttribute("href")).toBe("/search?q=six");
    expect(screen.getByRole("link", { name: "Find new papers" }).getAttribute("href")).toBe("/discover?q=six");
  });

  it("shows an empty state when nothing is open", async () => {
    mock({ wb: { ...WB, resume: null, alsoOpen: [] } });
    open();
    expect(await screen.findByText(/nothing open yet/i)).toBeTruthy();
  });

  it("shows an error with retry", async () => {
    mock({ wbStatus: 500 });
    open();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });

  it("adds a link and reports completion", async () => {
    open();
    await screen.findByLabelText("Link or DOI");
    fireEvent.change(screen.getByLabelText("Link or DOI"), { target: { value: "https://arxiv.org/abs/1706.03762" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/adding/i));
    expect(await screen.findByText(/open it/i, {}, { timeout: 4000 })).toBeTruthy();
    expect(calls).toContain("POST /api/documents/url");
  });

  it("shows the server's message when the link is rejected", async () => {
    mock({ addStatus: 400 });
    open();
    fireEvent.change(await screen.findByLabelText("Link or DOI"), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("bad_url")).toBeTruthy();
  });
});
