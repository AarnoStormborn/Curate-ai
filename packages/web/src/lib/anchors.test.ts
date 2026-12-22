import { describe, expect, it } from "vitest";
import type { Annotation } from "@curate-ai/shared";
import { locateText, notesToMarkdown, sortNotes, textAnchor } from "./anchors.js";

const base = { documentId: "d", parentId: null, color: "yellow", bodyMd: "", createdAt: "2026-01-01T00:00:00Z" } as const;
const text = "Alpha beta gamma. The quick brown fox jumps over the lazy dog. Omega.";

describe("text anchors", () => {
  it("captures quote and context, and relocates by offsets", () => {
    const a = textAnchor(text, 18, 43);
    expect(a.type === "text" && a.quote).toBe("The quick brown fox jumps");
    if (a.type !== "text") throw new Error();
    expect(locateText(text, a)).toEqual([18, 43]);
  });

  it("relocates by quote and context when the text shifted", () => {
    const a = textAnchor(text, 18, 43);
    if (a.type !== "text") throw new Error();
    expect(locateText("Intro added. " + text, a)).toEqual([31, 56]);
  });

  it("returns null (unanchored) when the quote is gone", () => {
    const a = textAnchor(text, 18, 43);
    if (a.type !== "text") throw new Error();
    expect(locateText("Completely different.", a)).toBeNull();
  });
});

describe("notes", () => {
  const items: Annotation[] = [
    { ...base, id: "n", kind: "note", bodyMd: "Whole paper note", anchor: null },
    { ...base, id: "h2", kind: "highlight", bodyMd: "Key idea", anchor: { type: "pdf", page: 4, quote: "later quote", prefix: "", suffix: "", rects: [{ x: 0, y: 0.2, w: 0.5, h: 0.02 }] } },
    { ...base, id: "h1", kind: "highlight", anchor: { type: "pdf", page: 2, quote: "early quote", prefix: "", suffix: "", rects: [] } },
    { ...base, id: "r", kind: "note", parentId: "h2", bodyMd: "A reply", anchor: null },
  ];

  it("sorts in reading order with whole-document notes last", () => {
    expect(sortNotes(items.filter((a) => !a.parentId)).map((a) => a.id)).toEqual(["h1", "h2", "n"]);
  });

  it("exports Markdown with quotes, pages, bodies and replies", () => {
    const md = notesToMarkdown("My Paper", items);
    expect(md).toContain("# Notes on My Paper");
    expect(md).toContain("> early quote (p. 2)");
    expect(md).toContain("> later quote (p. 4)\n\nKey idea\n\n- A reply");
    expect(md.indexOf("Whole paper note")).toBeGreaterThan(md.indexOf("later quote"));
  });
});
