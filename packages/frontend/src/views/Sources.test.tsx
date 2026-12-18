import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Sources } from "./Sources.js";

const iso = (days: number): string => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const base = { homepageUrl: null, type: "journal", isPaid: true, accessVia: "personal", proxyPrefix: null, costAmount: null, costCurrency: null, billingPeriod: null, renewsOn: null, notes: "" };
let LIST: any[];
let calls: { m: string; url: string; body?: any }[];

function mock(opts: { listStatus?: number; saveStatus?: number } = {}): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), m = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ m, url, body });
    const json = (b: unknown, s = 200) => Promise.resolve(new Response(JSON.stringify(b), { status: s }));
    if (m === "GET") return json(opts.listStatus ? { error: "x" } : { sources: LIST }, opts.listStatus ?? 200);
    if (opts.saveStatus) return json({ error: "bad_request" }, opts.saveStatus);
    if (m === "POST") return json({ id: "new1", ...body }, 201);
    if (m === "PATCH") return json({ id: url.split("/").pop(), ...body });
    return json({}, 200);
  }));
}
const open = () => render(<RouterProvider router={createMemoryRouter([{ path: "/sources", Component: Sources }], { initialEntries: ["/sources"] })} />);

beforeEach(() => {
  LIST = [
    { ...base, id: "s1", name: "Later Journal", renewsOn: iso(200), costAmount: 120, costCurrency: "USD", billingPeriod: "yearly", homepageUrl: "https://later.example.com" },
    { ...base, id: "s2", name: "Soon Database", renewsOn: iso(5), accessVia: "institution", proxyPrefix: "https://proxy.uni.edu/login?url=", homepageUrl: "https://soon.example.com", notes: "Via the library" },
    { ...base, id: "s3", name: "Free Newsletter", isPaid: false, type: "newsletter" },
  ];
  mock();
});
afterEach(cleanup);

describe("Sources", () => {
  it("lists sources soonest-renewal first and flags a close renewal", async () => {
    open();
    await screen.findByText(/Soon Database/);
    const names = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(names[0]).toMatch(/Soon Database/);
    expect(names[1]).toMatch(/Later Journal/);
    expect(names[2]).toMatch(/Free Newsletter/);
    expect(screen.getByText(/in 5 days/).className).toContain("renewsoon");
    expect(screen.getByText(/in 200 days/).className).not.toContain("renewsoon");
    expect(screen.getByText("Via the library")).toBeTruthy();
  });

  it("opens through the institution proxy and safely", async () => {
    open();
    const link = await screen.findByRole("link", { name: /Soon Database/ });
    expect(link.getAttribute("href")).toBe("https://proxy.uni.edu/login?url=https://soon.example.com");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("states that logins are never stored, and warns in the notes field", async () => {
    open();
    await screen.findByText(/Soon Database/);
    expect(screen.getByText(/never asks for or stores your logins/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a source" }));
    expect(screen.getByText(/never put passwords, cookies or access tokens/i)).toBeTruthy();
  });

  it("adds a source", async () => {
    open();
    await screen.findByText(/Soon Database/);
    fireEvent.click(screen.getByRole("button", { name: "Add a source" }));
    const form = screen.getByRole("form", { name: "Add source" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Science" } });
    fireEvent.change(within(form).getByLabelText("Website"), { target: { value: "https://science.org" } });
    fireEvent.change(within(form).getByLabelText("Cost"), { target: { value: "50" } });
    fireEvent.change(within(form).getByLabelText("Currency"), { target: { value: "eur" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Science ↗")).toBeTruthy();
    const post = calls.find((c) => c.m === "POST")!;
    expect(post.url).toBe("/api/sources");
    expect(post.body).toMatchObject({ name: "Science", homepageUrl: "https://science.org", costAmount: 50, costCurrency: "EUR", isPaid: true });
  });

  it("rejects a non-https website without calling the server", async () => {
    open();
    await screen.findByText(/Soon Database/);
    fireEvent.click(screen.getByRole("button", { name: "Add a source" }));
    const form = screen.getByRole("form", { name: "Add source" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "X" } });
    fireEvent.change(within(form).getByLabelText("Website"), { target: { value: "http://x.test" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/https/);
    expect(calls.some((c) => c.m === "POST")).toBe(false);
  });

  it("edits a source", async () => {
    open();
    await screen.findByText(/Free Newsletter/);
    const row = screen.getByText("Free Newsletter").closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
    const form = screen.getByRole("form", { name: "Edit source" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Renamed" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Renamed")).toBeTruthy();
    expect(calls.find((c) => c.m === "PATCH")!.url).toBe("/api/sources/s3");
  });

  it("asks before removing, then removes", async () => {
    open();
    await screen.findByText(/Free Newsletter/);
    const row = screen.getByText("Free Newsletter").closest("li")!;
    fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
    expect(calls.some((c) => c.m === "DELETE")).toBe(false);
    fireEvent.click(within(row).getByRole("button", { name: "Yes, remove" }));
    await waitFor(() => expect(screen.queryByText("Free Newsletter")).toBeNull());
    expect(calls.find((c) => c.m === "DELETE")!.url).toBe("/api/sources/s3");
  });

  it("shows empty and error states", async () => {
    LIST = [];
    open();
    expect(await screen.findByText(/no sources yet/i)).toBeTruthy();
    cleanup();
    mock({ listStatus: 500 });
    open();
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("shows the server's message when saving fails", async () => {
    mock({ saveStatus: 400 });
    open();
    await screen.findByText(/Soon Database/);
    fireEvent.click(screen.getByRole("button", { name: "Add a source" }));
    const form = screen.getByRole("form", { name: "Add source" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "X" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("bad_request")).toBeTruthy();
  });
});
