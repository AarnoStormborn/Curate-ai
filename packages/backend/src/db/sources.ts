import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { SourceRecord, SourceWrite, SourcePatch } from "@curate-ai/shared";

interface Row {
  id: string;
  user_id: string;
  name: string;
  homepage_url: string | null;
  type: SourceRecord["type"];
  is_paid: number;
  access_via: SourceRecord["accessVia"];
  proxy_prefix: string | null;
  cost_amount: number | null;
  cost_currency: string | null;
  billing_period: SourceRecord["billingPeriod"];
  renews_on: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

const toSource = (r: Row): SourceRecord => ({
  id: r.id,
  name: r.name,
  homepageUrl: r.homepage_url,
  type: r.type,
  isPaid: r.is_paid === 1,
  accessVia: r.access_via,
  proxyPrefix: r.proxy_prefix,
  costAmount: r.cost_amount,
  costCurrency: r.cost_currency,
  billingPeriod: r.billing_period,
  renewsOn: r.renews_on,
  notes: r.notes ?? "",
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export function createSource(db: Database.Database, userId: string, input: SourceWrite): SourceRecord {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO sources (id, user_id, name, homepage_url, type, is_paid, access_via, proxy_prefix,
                          cost_amount, cost_currency, billing_period, renews_on, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, userId, input.name, input.homepageUrl ?? null, input.type, input.isPaid ? 1 : 0, input.accessVia,
    input.proxyPrefix ?? null, input.costAmount ?? null, input.costCurrency ?? null, input.billingPeriod ?? null,
    input.renewsOn ?? null, input.notes ?? null,
  );
  return getSource(db, userId, id)!;
}

/** Another user's source is simply absent. */
export function getSource(db: Database.Database, userId: string, id: string): SourceRecord | null {
  const row = db.prepare("SELECT * FROM sources WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
  return row ? toSource(row) : null;
}

export function listSources(db: Database.Database, userId: string): SourceRecord[] {
  return (db.prepare("SELECT * FROM sources WHERE user_id = ? ORDER BY name COLLATE NOCASE").all(userId) as Row[]).map(toSource);
}

const COLUMNS: Record<keyof SourcePatch, string> = {
  name: "name", homepageUrl: "homepage_url", type: "type", isPaid: "is_paid", accessVia: "access_via",
  proxyPrefix: "proxy_prefix", costAmount: "cost_amount", costCurrency: "cost_currency",
  billingPeriod: "billing_period", renewsOn: "renews_on", notes: "notes",
};

export function updateSource(db: Database.Database, userId: string, id: string, patch: SourcePatch): SourceRecord | null {
  const keys = (Object.keys(patch) as Array<keyof SourcePatch>).filter((k) => patch[k] !== undefined);
  if (keys.length > 0) {
    const sets = keys.map((k) => `${COLUMNS[k]} = ?`).join(", ");
    const values = keys.map((k) => (k === "isPaid" ? (patch.isPaid ? 1 : 0) : (patch[k] as unknown)));
    db.prepare(`UPDATE sources SET ${sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?`).run(
      ...(values as Array<string | number | null>), id, userId,
    );
  }
  return getSource(db, userId, id);
}

/** Documents that used this source keep existing; their link is cleared (ON DELETE SET NULL). */
export function deleteSource(db: Database.Database, userId: string, id: string): boolean {
  return db.prepare("DELETE FROM sources WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
}

/**
 * The user's source whose homepage covers this URL: same host, or a subdomain of it.
 * Used to tag an imported link with where it came from (paywalled journals, institutional databases).
 */
export function findSourceForUrl(db: Database.Database, userId: string, url: string): SourceRecord | null {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const s of listSources(db, userId)) {
    if (!s.homepageUrl) continue;
    let h: string;
    try {
      h = new URL(s.homepageUrl).hostname.toLowerCase().replace(/^www\./, "");
    } catch {
      continue;
    }
    if (host === h || host.endsWith(`.${h}`)) return s;
  }
  return null;
}
