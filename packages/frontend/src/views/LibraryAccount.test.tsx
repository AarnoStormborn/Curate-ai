import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Library } from "./Library.js";
import { Account } from "./Account.js";
import { AuthProvider } from "../auth.js";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const entry = (o: Record<string, unknown>) => ({ documentId: "d", title: "T", source: "arXiv", url: null, kind: null, hasFile: false, savedAt: "2026-01-01T00:00:00Z", status: "unread", statusManual: false, percent: 0, lastPosition: null, pagesRead: 0, pageCount: null, secondsRead: 0, startedAt: null, finishedAt: null, lastReadAt: null, ...o });
let calls: { m: string; url: string; body?: any }[];
function mock(handler: (m: string, url: string) => { body?: unknown; status?: number } | undefined): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), m = init?.method ?? "GET";
    calls.push({ m, url, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const r = handler(m, url) ?? { body: {}, status: 404 };
    return Promise.resolve(new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), { status: r.status ?? 200 }));
  }));
}
const at = (path: string, Component: () => ReactElement, entry0 = path) =>
  render(<AuthProvider><RouterProvider router={createMemoryRouter([{ path, Component }], { initialEntries: [entry0] })} /></AuthProvider>);

describe("Library", () => {
  const ITEMS = [entry({ documentId: "a", title: "Alpha", status: "reading", percent: 40, lastReadAt: "2026-02-01T00:00:00Z" }), entry({ documentId: "b", title: "Beta" })];
  const lib = (m: string, url: string) => (url.includes("/library") && m === "GET" ? { body: { items: ITEMS } } : m === "PATCH" || m === "DELETE" ? { body: {} } : undefined);

  it("lists entries with status and progress", async () => {
    mock(lib);
    at("/library", Library);
    expect(await within(await screen.findByRole("list")).findByRole("link", { name: "Alpha" })).toBeTruthy();
    expect(screen.getByText(/Reading · 40%/)).toBeTruthy();
    expect(calls[0]!.url).toContain("sort=recent");
  });

  it("filters by status through the server", async () => {
    mock(lib);
    at("/library", Library);
    await screen.findByRole("list");
    fireEvent.click(screen.getByRole("button", { name: "Reading" }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("status=reading"))).toBe(true));
  });

  it("changes status and removes after confirming", async () => {
    mock(lib);
    at("/library", Library);
    await screen.findByRole("list");
    fireEvent.change(screen.getByLabelText("Status of Beta"), { target: { value: "finished" } });
    await waitFor(() => expect(calls.find((c) => c.m === "PATCH")?.body).toEqual({ status: "finished" }));
    const row = within(screen.getByRole("list")).getByText("Alpha").closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    expect(calls.some((c) => c.m === "DELETE")).toBe(false);
    fireEvent.click(within(row).getByRole("button", { name: "Yes, remove" }));
    await waitFor(() => expect(screen.queryByText("Alpha")).toBeNull());
  });

  it("shows empty and error states", async () => {
    mock(() => ({ body: { items: [] } }));
    at("/library", Library);
    expect(await screen.findByText(/library is empty/i)).toBeTruthy();
    cleanup();
    mock(() => ({ body: { error: "x" }, status: 500 }));
    at("/library", Library);
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});

describe("Account", () => {
  const acct = (m: string, url: string) =>
    url.endsWith("/auth/me") ? { body: { user: { id: "u", email: "a@b.c", name: "Ada", avatarUrl: null, isAdmin: false }, providers: { google: true, dev: false } } }
    : url.endsWith("/me/usage") ? { body: { fileBytes: 5 * 1024 * 1024, fileQuotaBytes: 250 * 1024 * 1024, maxFileBytes: 50 * 1024 * 1024, documents: 3, documentLimit: 500 } }
    : m === "DELETE" ? { status: 204 } : undefined;

  it("shows usage and the privacy statement", async () => {
    mock(acct);
    at("/account", Account);
    expect(await screen.findByText(/5\.0 MB of 250 MB/)).toBeTruthy();
    expect(screen.getByText(/3 of 500 documents/)).toBeTruthy();
    expect(screen.getByText(/private to you/i)).toBeTruthy();
  });

  it("only deletes after typing the confirmation word", async () => {
    mock(acct);
    at("/account", Account);
    fireEvent.click(await screen.findByRole("button", { name: /delete my account/i }));
    const go = screen.getByRole("button", { name: "Delete everything" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/type delete/i), { target: { value: "delete" } });
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() => expect(calls.some((c) => c.m === "DELETE" && c.url === "/api/me")).toBe(true));
  });

  it("reports a failed delete", async () => {
    mock((m, url) => (m === "DELETE" ? { body: { error: "x" }, status: 500 } : acct(m, url)));
    at("/account", Account);
    fireEvent.click(await screen.findByRole("button", { name: /delete my account/i }));
    fireEvent.change(screen.getByLabelText(/type delete/i), { target: { value: "delete" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete everything" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't delete/i);
  });
});
