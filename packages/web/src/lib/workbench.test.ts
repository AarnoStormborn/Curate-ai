import { describe, expect, it } from "vitest";
import type { LibraryEntry } from "@curate-ai/shared";
import { workbenchFromLibrary } from "./workbench.js";

const e = (o: Partial<LibraryEntry> & { documentId: string }): LibraryEntry => ({ title: o.documentId, source: "s", url: null, kind: null, hasFile: false, savedAt: "2026-01-01T00:00:00Z", status: "unread", statusManual: false, percent: 0, lastPosition: null, pagesRead: 0, pageCount: null, secondsRead: 0, startedAt: null, finishedAt: null, lastReadAt: null, ...o });

describe("workbenchFromLibrary", () => {
  it("resumes the most recently read paper and lists the others", () => {
    const wb = workbenchFromLibrary([
      e({ documentId: "old", status: "reading", lastReadAt: "2026-02-01T00:00:00Z", percent: 10 }),
      e({ documentId: "new", status: "reading", lastReadAt: "2026-03-01T00:00:00Z", percent: 60 }),
      e({ documentId: "u", status: "unread" }), e({ documentId: "f", status: "finished" }),
    ]);
    expect(wb.resume?.documentId).toBe("new");
    expect(wb.resume?.percent).toBe(60);
    expect(wb.alsoOpen.map((x) => x.documentId)).toEqual(["old"]);
    expect(wb.counts).toEqual({ unread: 1, reading: 2, finished: 1 });
  });

  it("leaves out what needs reading history instead of inventing it", () => {
    const wb = workbenchFromLibrary([e({ documentId: "a", status: "reading" })]);
    expect(wb.minutesPerDay).toEqual([]);
    expect(wb.resume?.pageCount).toBeNull();
    expect(wb.resume?.lastHighlight).toBeNull();
  });

  it("has no resume when nothing is being read", () => {
    expect(workbenchFromLibrary([e({ documentId: "a" })]).resume).toBeNull();
    expect(workbenchFromLibrary([]).counts).toEqual({ unread: 0, reading: 0, finished: 0 });
  });
});
