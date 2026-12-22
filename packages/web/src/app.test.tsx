// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, fireEvent, cleanup } from "@testing-library/react";
import type { ReactNode } from "react";
import { Providers } from "./app/providers.js";
import { RequireAuth } from "./auth.js";
import { usePathname } from "next/navigation";
import { at } from "./test-router.js";
import { Desk } from "./views/Desk.js";
import { Landing } from "./views/Landing.js";
import { Login } from "./views/Login.js";

const USER = { id: "u1", email: "a@b.c", name: "Ada", avatarUrl: null, isAdmin: false };
const providers = { google: true, dev: false };

function mockMe(user: typeof USER | null): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) =>
      Promise.resolve(
        String(input).includes("/auth/me")
          ? new Response(JSON.stringify({ user, providers }), { status: 200 })
          : new Response("{}", { status: 404 }),
      ),
    ),
  );
}
const PAGES: Record<string, ReactNode> = { "/": <Landing />, "/login": <Login />, "/home": <RequireAuth><Desk /></RequireAuth> };
const Page = () => <>{PAGES[usePathname()]}</>;
const open = (path: string) => render(<Providers>{at(path, <Page />)}</Providers>);

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("routing and auth", () => {
  it("shows the landing page to signed-out visitors", async () => {
    mockMe(null);
    open("/");
    expect((await screen.findAllByRole("link", { name: /get started/i })).length).toBeGreaterThan(0);
  });

  it("redirects a signed-out visitor from a guarded route to login", async () => {
    mockMe(null);
    open("/home");
    expect(await screen.findByRole("heading", { name: /sign in/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: /continue with google/i })).toBeTruthy();
  });

  it("lets a signed-in user reach the desk", async () => {
    mockMe(USER);
    open("/home");
    expect(await screen.findByRole("heading", { name: /your desk/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /sign out/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    expect(screen.getByRole("button", { name: /sign out/i })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Account settings" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("button", { name: /sign out/i })).toBeNull();
  });

  it("sends a signed-in user away from /login", async () => {
    mockMe(USER);
    open("/login");
    expect(await screen.findByRole("heading", { name: /your desk/i })).toBeTruthy();
  });
});

describe("theme", () => {
  it("stores the choice once the user toggles", async () => {
    mockMe(null);
    open("/");
    const btn = await screen.findByRole("button", { name: /switch to/i });
    fireEvent.click(btn);
    await waitFor(() => expect(localStorage.getItem("curate-theme")).toMatch(/light|dark/));
    expect(document.documentElement.dataset.theme).toBe(localStorage.getItem("curate-theme"));
  });
});
