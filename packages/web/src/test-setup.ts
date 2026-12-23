/** Component tests run without Next: the router and links are an in-memory URL. */
import { afterEach, vi } from "vitest";
import { clearCache } from "./lib/useAsync.js";
import { flushToasts } from "./lib/toast.js";

vi.mock("next/navigation", async () => (await import("./test-router.js")).navigation);
vi.mock("next/link", async () => ({ default: (await import("./test-router.js")).Link }));

afterEach(() => {
  flushToasts();
  clearCache();
});
