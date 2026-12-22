import { describe, expect, it } from "vitest";
import type { GraphEdge, GraphNode } from "@curate-ai/shared";
import { findPath, focusLayout, forceLayout, H, neighbours, readNext, timelineLayout, W } from "./graph.js";

const n = (id: string, status: GraphNode["status"], year?: number): GraphNode => ({ id, type: "document", label: id, status, year, highlights: 0, tags: [] });
const e = (source: string, target: string, type: GraphEdge["type"] = "cites"): GraphEdge => ({ source, target, type, weight: 1 });

const nodes = [n("a", "finished", 2017), n("b", "finished", 2018), n("c", "unread", 2018), n("d", "unread", 2020), n("x", "unread")];
const edges = [e("a", "b"), e("b", "c"), e("a", "c", "similar"), e("c", "d")];

describe("graph logic", () => {
  it("finds neighbours both ways", () => {
    expect(neighbours("c", edges).sort()).toEqual(["a", "b", "d"]);
  });

  it("finds the shortest path and reports none when unconnected", () => {
    expect(findPath("a", "d", edges)).toEqual(["a", "c", "d"]);
    expect(findPath("a", "x", edges)).toEqual([]);
  });

  it("suggests the unread paper tied to most read ones", () => {
    const r = readNext(nodes, edges);
    expect(r?.node.id).toBe("c");
    expect(r?.ties).toBe(2);
  });

  it("suggests nothing when no unread paper touches a read one", () => {
    expect(readNext([n("p", "unread"), n("q", "unread")], [e("p", "q")])).toBeNull();
  });

  it("lays out deterministically and inside the canvas", () => {
    const p1 = forceLayout(nodes, edges), p2 = forceLayout(nodes, edges);
    expect(p1).toEqual(p2);
    for (const [x, y] of Object.values(p1)) {
      expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(W);
      expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(H);
    }
    expect(Object.keys(p1)).toHaveLength(nodes.length);
  });

  it("handles zero and one node", () => {
    expect(forceLayout([], [])).toEqual({});
    expect(forceLayout([n("a", "unread")], [])).toEqual({ a: [W / 2, H / 2] });
  });

  it("puts years left to right and undated last", () => {
    const { pos, ticks } = timelineLayout(nodes);
    expect(pos.a![0]).toBeLessThan(pos.b![0]);
    expect(pos.b![0]).toBeLessThan(pos.d![0]);
    expect(pos.d![0]).toBeLessThan(pos.x![0]);
    expect(ticks.at(-1)?.label).toBe("Undated");
  });

  it("puts the chosen paper in the middle with its connections around it", () => {
    const { pos, rings } = focusLayout("c", edges);
    expect(pos.c).toEqual([W / 2, H / 2]);
    expect(Object.keys(pos).sort()).toEqual(["a", "b", "c", "d"]);
    expect(rings).toEqual([105]);
  });
});
