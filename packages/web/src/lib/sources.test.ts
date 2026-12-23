import { describe, expect, it } from "vitest";
import type { Source } from "@curate-ai/shared";
import { costText, daysUntil, renewalText, sortSources, sourceLink } from "./sources.js";

const today = new Date(2026, 11, 19); // 19 Dec 2026
const src = (o: Partial<Source>): Source => ({ id: "x", name: "N", homepageUrl: null, type: "journal", isPaid: true, accessVia: "personal", proxyPrefix: null, costAmount: null, costCurrency: null, billingPeriod: null, renewsOn: null, notes: "", ...o });

describe("renewals", () => {
  it("counts whole days", () => {
    expect(daysUntil("2026-12-19", today)).toBe(0);
    expect(daysUntil("2026-12-20", today)).toBe(1);
    expect(daysUntil("2027-01-18", today)).toBe(30);
    expect(daysUntil("2026-12-01", today)).toBe(-18);
    expect(daysUntil(null, today)).toBeNull();
    expect(daysUntil("soon", today)).toBeNull();
  });

  it("flags renewals within 30 days", () => {
    expect(renewalText("2027-01-18", today)?.soon).toBe(true);
    expect(renewalText("2027-01-19", today)?.soon).toBe(false);
    expect(renewalText("2026-12-20", today)?.text).toMatch(/tomorrow/);
    expect(renewalText("2026-12-19", today)?.text).toBe("Renews today");
    expect(renewalText("2026-12-01", today)?.text).toMatch(/was/);
  });

  it("sorts soonest first, undated last", () => {
    const list = [src({ id: "a", name: "A" }), src({ id: "b", name: "B", renewsOn: "2030-01-01" }), src({ id: "c", name: "C", renewsOn: "2029-01-01" })];
    expect(sortSources(list).map((s) => s.id)).toEqual(["c", "b", "a"]);
  });
});

describe("links and cost", () => {
  it("links straight to the site, or through an institution proxy", () => {
    expect(sourceLink(src({ homepageUrl: "https://nature.com" }))).toBe("https://nature.com");
    expect(sourceLink(src({ homepageUrl: "https://nature.com", accessVia: "institution", proxyPrefix: "https://proxy.uni.edu/login?url=" }))).toBe("https://proxy.uni.edu/login?url=https://nature.com");
  });
  it("ignores a proxy unless access is through the institution, and refuses non-https", () => {
    expect(sourceLink(src({ homepageUrl: "https://nature.com", accessVia: "personal", proxyPrefix: "https://proxy.uni.edu/?url=" }))).toBe("https://nature.com");
    expect(sourceLink(src({ homepageUrl: "http://nature.com" }))).toBeNull();
    expect(sourceLink(src({ homepageUrl: "javascript:alert(1)" }))).toBeNull();
    expect(sourceLink(src({ homepageUrl: "https://nature.com", accessVia: "institution", proxyPrefix: "http://evil.test/?u=" }))).toBe("https://nature.com");
  });
  it("formats cost", () => {
    expect(costText(src({ costAmount: 99, costCurrency: "USD", billingPeriod: "yearly" }))).toMatch(/99.*\/ year/);
    expect(costText(src({}))).toBe("");
    expect(costText(src({ costAmount: 5, costCurrency: "??", billingPeriod: "monthly" }))).toBe("5 ?? / month");
  });
});
