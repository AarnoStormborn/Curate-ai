/** Component tests run without Next: the router and links are an in-memory URL. */
import { vi } from "vitest";

vi.mock("next/navigation", async () => (await import("./test-router.js")).navigation);
vi.mock("next/link", async () => ({ default: (await import("./test-router.js")).Link }));
