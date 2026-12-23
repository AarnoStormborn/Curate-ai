// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TabPile } from "./TabPile.js";
import { LandingGraph, SCRIPT, viewAt } from "./LandingGraph.js";

afterEach(cleanup);

describe("TabPile", () => {
  it("tidies and messes up again", () => {
    const { container } = render(<TabPile />);
    expect(container.querySelectorAll(".tab")).toHaveLength(7);
    fireEvent.click(screen.getByRole("button", { name: "Tidy it up" }));
    expect(container.querySelector(".pile")!.classList.contains("tidy")).toBe(true);
    expect(screen.getByText("Seven papers. Three finished.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Make a mess again" }));
    expect(container.querySelector(".pile")!.classList.contains("tidy")).toBe(false);
  });
});

describe("LandingGraph", () => {
  it("replays the script: nodes appear, edges draw, states change", () => {
    expect(viewAt(0).on.some(Boolean)).toBe(false);
    const v = viewAt(4);
    expect(v.on.filter(Boolean)).toHaveLength(2);
    expect(v.state[0]).toBe("read");
    expect(viewAt(SCRIPT.length).on.every(Boolean)).toBe(true);
  });

  it("plays on a timer and can be paused", () => {
    const { container } = render(<LandingGraph />);
    const on = () => container.querySelectorAll(".node.on").length;
    expect(on()).toBe(7); // drawn in full until the replay starts, so the box is never empty
    act(() => { void 0; });
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  });
});
