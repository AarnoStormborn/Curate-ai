import { randomUUID } from "node:crypto";
import { all, get, run, type DB } from "./db.js";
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

export async function createSource(db: DB, userId: string, input: SourceWrite): Promise<SourceRecord> {
  const id = randomUUID();
  await run(
    db,
    `INSERT INTO sources (id, user_id, name, homepage_url, type, is_paid, access_via, proxy_prefix,
                          cost_amount, cost_currency, billing_period, renews_on, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, userId, input.name, input.homepageUrl ?? null, input.type, input.isPaid ? 1 : 0, input.accessVia,
    input.proxyPrefix ?? null, input.costAmount ?? null, input.costCurrency ?? null, input.billingPeriod ?? null,
    input.renewsOn ?? null, input.notes ?? null,
  );
  return (await getSource(db, userId, id))!;
}

/** Another user's source is simply absent. */
export async function getSource(db: DB, userId: string, id: string): Promise<SourceRecord | null> {
  const row = await get<Row>(db, "SELECT * FROM sources WHERE id = ? AND user_id = ?", id, userId);
  return row ? toSource(row) : null;
}

export async function listSources(db: DB, userId: string): Promise<SourceRecord[]> {
  return (await all<Row>(db, "SELECT * FROM sources WHERE user_id = ? ORDER BY name COLLATE NOCASE", userId)).map(toSource);
}

const COLUMNS: Record<keyof SourcePatch, string> = {
  name: "name", homepageUrl: "homepage_url", type: "type", isPaid: "is_paid", accessVia: "access_via",
  proxyPrefix: "proxy_prefix", costAmount: "cost_amount", costCurrency: "cost_currency",
  billingPeriod: "billing_period", renewsOn: "renews_on", notes: "notes",
};

export async function updateSource(db: DB, userId: string, id: string, patch: SourcePatch): Promise<SourceRecord | null> {
  const keys = (Object.keys(patch) as Array<keyof SourcePatch>).filter((k) => patch[k] !== undefined);
  if (keys.length > 0) {
    const sets = keys.map((k) => `${COLUMNS[k]} = ?`).join(", ");
    const values = keys.map((k) => (k === "isPaid" ? (patch.isPaid ? 1 : 0) : (patch[k] as string | number | null)));
    await run(db, `UPDATE sources SET ${sets}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ?`, ...values, id, userId);
  }
  return getSource(db, userId, id);
}

export async function deleteSource(db: DB, userId: string, id: string): Promise<boolean> {
  return (await run(db, "DELETE FROM sources WHERE id = ? AND user_id = ?", id, userId)) > 0;
}

/**
 * The user's source whose homepage covers this URL: same host, or a subdomain of it.
 * Used to tag an imported link with where it came from (paywalled journals, institutional databases).
 */
export async function findSourceForUrl(db: DB, userId: string, url: string): Promise<SourceRecord | null> {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const s of await listSources(db, userId)) {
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
