// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { at } from "../test-router.js";
import { Graph } from "./Graph.js";
import { clearCache } from "../lib/useAsync.js";

const node = (id: string, label: string, status: string, year: number) => ({ id, type: "document", label, status, year, highlights: 1, tags: [] });
const DATA = {
  nodes: [node("a", "Alpha", "finished", 2017), node("b", "Beta", "reading", 2019), node("c", "Gamma", "unread", 2021), node("z", "Zeta", "unread", 2022)],
  edges: [{ source: "a", target: "b", type: "cites", weight: 1 }, { source: "b", target: "c", type: "similar", weight: 0.7 }, { source: "a", target: "c", type: "tag", weight: 1 }],
};

let calls: string[];
function mock(graph: unknown = DATA, status = 200, linkStatus = 200): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("/graph")) return Promise.resolve(new Response(JSON.stringify(graph), { status }));
    return Promise.resolve(new Response(JSON.stringify({}), { status: linkStatus }));
  }));
}
const open = () => render(at("/graph", <Graph />, "/graph"));
const pick = (name: string) => fireEvent.click(within(document.querySelector<SVGElement>("#graph")! as unknown as HTMLElement).getByRole("button", { name }));
const circles = () => document.querySelectorAll("#graph g[role=button]").length;

beforeEach(() => mock());
afterEach(cleanup);

describe("Graph", () => {
  it("shows papers, summary and the selected paper's connections", async () => {
    open();
    expect(await screen.findByText(/4 papers, 2 connections/)).toBeTruthy(); // tag edges are off by default
    expect(circles()).toBe(4);
    expect(screen.getByText(/pick a paper/i)).toBeTruthy(); // nothing is faded until you choose
    pick("Alpha");
    expect(screen.getByRole("heading", { name: "Alpha" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open" }).getAttribute("href")).toBe("/read/a");
  });

  it("hides papers by status and connections by type", async () => {
    open();
    await screen.findByText(/4 papers/);
    fireEvent.click(screen.getByRole("button", { name: "○ To read" }));
    expect(await screen.findByText(/2 papers, 1 connection\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cites" }));
    expect(await screen.findByText(/2 papers, 0 connections/)).toBeTruthy();
  });

  it("switches selection and shows a path", async () => {
    open();
    await screen.findByText(/4 papers/);
    fireEvent.click(within(document.querySelector<SVGElement>("#graph")! as unknown as HTMLElement).getByRole("button", { name: "Gamma" }));
    expect(screen.getByRole("heading", { name: "Gamma" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Another paper"), { target: { value: "a" } });
    fireEvent.click(screen.getByRole("button", { name: "Show path" }));
    expect(await screen.findByText("Gamma → Beta → Alpha")).toBeTruthy();
  });

  it("says when there is no path", async () => {
    open();
    await screen.findByText(/4 papers/);
    pick("Alpha");
    fireEvent.change(screen.getByLabelText("Another paper"), { target: { value: "z" } });
    fireEvent.click(screen.getByRole("button", { name: "Show path" }));
    expect(await screen.findByText(/no path with these filters/i)).toBeTruthy();
  });

  it("links two papers through the API and shows the new connection", async () => {
    open();
    await screen.findByText(/4 papers, 2 connections/);
    pick("Alpha");
    fireEvent.change(screen.getByLabelText("Another paper"), { target: { value: "z" } });
    fireEvent.click(screen.getByRole("button", { name: "Link them" }));
    expect(await screen.findByText(/3 connections/)).toBeTruthy();
    expect(calls).toContain("POST /api/links");
  });

  it("suggests what to read next", async () => {
    open();
    expect(await screen.findByText(/read next/i)).toBeTruthy();
  });

  it("switches layouts", async () => {
    open();
    await screen.findByText(/4 papers/);
    pick("Alpha");
    fireEvent.click(screen.getByRole("button", { name: "Timeline" }));
    expect(screen.getByText("2017")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Focus" }));
    await waitFor(() => expect(circles()).toBe(3)); // focus shows only the chosen paper and what it connects to
  });

  it("shows an empty state and an error state", async () => {
    mock({ nodes: [], edges: [] });
    open();
    expect(await screen.findByText(/graph grows as you save/i)).toBeTruthy();
    cleanup();
    clearCache();
    mock({ error: "x" }, 500);
    open();
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});
