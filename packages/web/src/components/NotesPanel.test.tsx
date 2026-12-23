// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Annotation } from "@curate-ai/shared";
import { NotesPanel } from "./NotesPanel.js";
import type { Notes } from "../lib/useAnnotations.js";

afterEach(cleanup);

const mk = (o: Partial<Annotation> & { id: string }): Annotation => ({
  documentId: "d", parentId: null, kind: "highlight", color: "yellow", bodyMd: "", createdAt: "2026-01-01T00:00:00Z",
  anchor: { type: "pdf", page: 1, quote: "q-" + o.id, prefix: "", suffix: "", rects: [] }, ...o,
});

function setup(items: Annotation[], over: Partial<Notes> = {}) {
  const notes: Notes = { items, loading: false, error: null, add: vi.fn(async () => null), edit: vi.fn(async () => undefined), remove: vi.fn(async () => undefined), ...over };
  const onJump = vi.fn();
  render(<NotesPanel notes={notes} title="T" pageNow={3} selectedId={null} focusId={null} onJump={onJump} />);
  return { notes, onJump };
}

describe("NotesPanel", () => {
  it("shows an empty hint", () => {
    setup([]);
    expect(screen.getByText(/select text in the paper/i)).toBeTruthy();
  });

  it("filters by colour and search, and jumps on click", () => {
    const { onJump } = setup([mk({ id: "a", color: "green", bodyMd: "apple" }), mk({ id: "b", color: "pink", bodyMd: "banana" })]);
    fireEvent.click(screen.getByRole("button", { name: "green only" }));
    expect(screen.queryByText(/q-b/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "green only" })); // toggle off
    fireEvent.change(screen.getByLabelText("Search your notes"), { target: { value: "banana" } });
    expect(screen.queryByText(/q-a/)).toBeNull();
    fireEvent.click(screen.getByText(/q-b/));
    expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }));
  });

  it("first comment becomes the highlight body, later ones are replies", () => {
    const { notes } = setup([mk({ id: "a" }), mk({ id: "c", bodyMd: "has body" })]);
    const inputs = screen.getAllByLabelText("Add a comment");
    fireEvent.change(inputs[0]!, { target: { value: "first" } });
    fireEvent.keyDown(inputs[0]!, { key: "Enter" });
    expect(notes.edit).toHaveBeenCalledWith("a", { bodyMd: "first" });
    fireEvent.change(inputs[1]!, { target: { value: "second" } });
    fireEvent.keyDown(inputs[1]!, { key: "Enter" });
    expect(notes.add).toHaveBeenCalledWith({ kind: "note", bodyMd: "second", parentId: "c" });
  });

  it("adds a note pinned to the current page", () => {
    const { notes } = setup([]);
    fireEvent.change(screen.getByLabelText("New note"), { target: { value: "remember" } });
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    expect(notes.add).toHaveBeenCalledWith({ kind: "note", bodyMd: "remember", anchor: expect.objectContaining({ type: "pdf", page: 3 }) });
  });

  it("copies Markdown", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    setup([mk({ id: "a", bodyMd: "idea" })]);
    fireEvent.click(screen.getByRole("button", { name: /copy as markdown/i }));
    await screen.findByText("Copied");
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("> q-a (p. 1)"));
  });

  it("shows an action error", () => {
    setup([], { error: "Couldn't save that. Try again." });
    expect(screen.getByRole("alert").textContent).toMatch(/couldn't save/i);
  });
});
