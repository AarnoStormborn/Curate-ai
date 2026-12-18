import type { Source } from "@curate-ai/shared";

export const isHttps = (v: string): boolean => {
  try { return new URL(v).protocol === "https:"; } catch { return false; }
};

/** Whole days from `today` to a YYYY-MM-DD date (negative = past). null for no or invalid date. */
export function daysUntil(date: string | null, today = new Date()): number | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const a = Date.UTC(y, m - 1, d);
  const b = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((a - b) / 86_400_000);
}

export function renewalText(date: string | null, today = new Date()): { text: string; soon: boolean } | null {
  const n = daysUntil(date, today);
  if (n == null) return null;
  const when = new Date(date + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  if (n < 0) return { text: `Renewal was ${when}`, soon: true };
  if (n === 0) return { text: "Renews today", soon: true };
  return { text: `Renews ${when} (${n === 1 ? "tomorrow" : `in ${n} days`})`, soon: n <= 30 };
}

export function costText(s: Pick<Source, "costAmount" | "costCurrency" | "billingPeriod">): string {
  if (s.costAmount == null) return "";
  let amount = String(s.costAmount);
  if (s.costCurrency) {
    try { amount = new Intl.NumberFormat(undefined, { style: "currency", currency: s.costCurrency }).format(s.costAmount); }
    catch { amount = `${s.costAmount} ${s.costCurrency}`; }
  }
  return s.billingPeriod ? `${amount} / ${s.billingPeriod === "yearly" ? "year" : "month"}` : amount;
}

/** Where "open" goes: through the institution's library proxy when one is set, else straight to the site. Browser-only. */
export function sourceLink(s: Pick<Source, "homepageUrl" | "accessVia" | "proxyPrefix">): string | null {
  if (!s.homepageUrl || !isHttps(s.homepageUrl)) return null;
  if (s.accessVia === "institution" && s.proxyPrefix && isHttps(s.proxyPrefix)) return s.proxyPrefix + s.homepageUrl;
  return s.homepageUrl;
}

/** Soonest renewal first; sources without a date last. */
export function sortSources(list: Source[]): Source[] {
  return [...list].sort((a, b) => {
    const x = daysUntil(a.renewsOn) ?? Infinity, y = daysUntil(b.renewsOn) ?? Infinity;
    return x - y || a.name.localeCompare(b.name);
  });
}

export const ACCESS_LABEL = { personal: "Personal account", institution: "Through my institution", none: "No access" } as const;
export const TYPE_LABEL = { journal: "Journal", database: "Database", newsletter: "Newsletter", other: "Other" } as const;
