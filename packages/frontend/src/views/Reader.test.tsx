import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Reader } from "./Reader.js";

vi.mock("../lib/pdf.js", () => ({
  loadPdf: vi.fn(async () => ({ numPages: 3, getPage: async () => ({ getViewport: () => ({ width: 600, height: 800 }) }) })),
  renderPage: vi.fn(async () => undefined),
}));

class IO { observe() {} unobserve() {} disconnect() {} }

const DOC = { id: "d1", title: "Attention Is All You Need", authors: ["Vaswani", "Shazeer"], year: 2017, url: "https://arxiv.org/abs/1706.03762" };
const base = { document: DOC, lastPosition: null, pagesRead: [1], percent: 33, status: "reading" };

let calls: { m: string; url: string; body?: any }[];
function mock(reader: unknown, status = 200): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ m: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (b: unknown, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s }));
    if (url.endsWith("/reader")) return json(reader, status);
    if (url.endsWith("/annotations")) return json({ annotations: [] });
    if (url.endsWith("/progress")) return json({ percent: 50, status: "reading" });
    return json({}, 200);
  }));
}
const open = () => render(<RouterProvider router={createMemoryRouter([{ path: "/read/:docId", Component: Reader }], { initialEntries: ["/read/d1"] })} />);

beforeEach(() => { vi.stubGlobal("IntersectionObserver", IO); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Reader", () => {
  it("shows a text article", async () => {
    mock({ ...base, mode: "text", text: "First paragraph.\n\nSecond paragraph." });
    open();
    expect(await screen.findByText("Second paragraph.")).toBeTruthy();
    expect(screen.getByText(/Vaswani, Shazeer · 2017 · 33% read/)).toBeTruthy();
  });

  it("offers the source for external papers", async () => {
    mock({ ...base, mode: "external" });
    open();
    const link = await screen.findByRole("link", { name: /open the source/i });
    expect(link.getAttribute("href")).toBe(DOC.url);
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("shows the PDF toolbar and one box per page", async () => {
    mock({ ...base, mode: "pdf", pdfUrl: "https://arxiv.org/pdf/1706.03762" });
    open();
    expect(await screen.findByRole("toolbar", { name: /pdf controls/i })).toBeTruthy();
    expect(screen.getByText("1 / 3")).toBeTruthy();
    expect(document.querySelectorAll(".pg-pdf")).toHaveLength(3);
    expect(screen.getByRole("link", { name: /source/i }).getAttribute("href")).toBe(DOC.url);
  });

  it("reports a missing paper", async () => {
    mock({ error: "not_found" }, 404);
    open();
    expect(await screen.findByText(/couldn't find that paper/i)).toBeTruthy();
  });

  it("marks as read", async () => {
    mock({ ...base, mode: "text", text: "Hello" });
    open();
    fireEvent.click(await screen.findByRole("button", { name: /mark as read/i }));
    expect(await screen.findByText("Marked as read")).toBeTruthy();
    expect(calls.some((c) => c.m === "PATCH" && c.body.status === "finished")).toBe(true);
  });

  it("sends a heartbeat with seconds read and the position", async () => {
    vi.useFakeTimers();
    mock({ ...base, mode: "text", text: "Hello" });
    open();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    // simulate scrolling so there is a position, then let 15 s pass
    window.dispatchEvent(new Event("scroll"));
    await act(async () => { await vi.advanceTimersByTimeAsync(15_500); });
    const beat = calls.find((c) => c.url.endsWith("/progress"));
    expect(beat).toBeTruthy();
    expect(beat!.body.position).toEqual({ scroll: expect.any(Number) });
    expect(beat!.body.secondsDelta).toBeGreaterThan(10);
    expect(beat!.body.eventId).toBeTruthy();
  });
});
