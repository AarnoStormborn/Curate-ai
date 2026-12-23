import { describe, expect, it } from "vitest";
import { checkUrl } from "./safe-fetch.js";

describe("checkUrl", () => {
  it("refuses addresses that are not ordinary public web pages", () => {
    for (const u of ["file:///etc/passwd", "http://localhost/", "http://127.0.0.1/", "http://2130706433/", "http://[::1]/", "http://169.254.169.254/", "http://a.internal/", "http://intranet/", "https://u:p@example.com/", "https://example.com:8080/"]) {
      expect(() => checkUrl(u), u).toThrow();
    }
    expect(checkUrl("https://example.com/a").hostname).toBe("example.com");
  });
});
