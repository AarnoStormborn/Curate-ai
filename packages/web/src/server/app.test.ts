// The API against a real local D1 (miniflare), with the real migrations.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import { app } from "./app.js";

const dir = mkdtempSync(join(tmpdir(), "curate-d1-"));
let proxy: Awaited<ReturnType<typeof getPlatformProxy>>;
let env: Record<string, unknown>;

beforeAll(async () => {
  execFileSync("pnpm", ["exec", "wrangler", "d1", "migrations", "apply", "curate-ai", "--local", "--persist-to", dir], { stdio: "ignore", env: { ...process.env, CI: "1" } });
  proxy = await getPlatformProxy({ persist: { path: join(dir, "v3") } });
  env = { ...(proxy.env as Record<string, unknown>), AUTH_DEV: "true", PUBLIC_URL: "http://localhost:3000", ADMIN_EMAILS: "", SIGNUP_ALLOWLIST: "" };
}, 60_000);
afterAll(async () => {
  await proxy?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

async function signIn(email: string) {
  const res = await app.request("http://localhost:3000/api/auth/dev-login", { method: "POST", body: JSON.stringify({ email }) }, env);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  return async (method: string, path: string, body?: unknown) => {
    const r = await app.request(`http://localhost:3000/api${path}`, { method, headers: { cookie }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
    const text = await r.text();
    return { status: r.status, json: text ? (JSON.parse(text) as any) : null };
  };
}

describe("API on D1", () => {
  it("keeps one user's papers, notes, tags and collections private, and deletes them with the account", async () => {
    const a = await signIn("a@example.test");
    const b = await signIn("b@example.test");

    const doc = await a("POST", "/documents", { title: "Sparse attention", content: "attention study", source: "me", sourceType: "manual" });
    expect(doc.status).toBe(201);
    const id = doc.json.documentId as string;
    expect((await b("GET", `/documents/${id}`)).status).toBe(404);
    expect((await a("PATCH", `/documents/${id}`, { title: "Sparse attention, revised" })).json.document.title).toContain("revised");

    const note = await a("POST", "/annotations", { documentId: id, kind: "note", bodyMd: "compare with linear attention" });
    expect(note.status).toBe(201);
    expect((await a("GET", "/annotations?q=linear")).json.annotations).toHaveLength(1);
    expect((await b("GET", `/annotations/${note.json.id}`)).status).toBe(404);
    expect((await a("PATCH", `/annotations/${note.json.id}`, { bodyMd: "  " })).status).toBe(400);

    const tag = await a("POST", `/documents/${id}/tags`, { name: "ml" });
    expect(tag.status).toBe(201);
    expect((await a("POST", `/documents/${id}/tags`, { name: "ML" })).status).toBe(200);
    expect((await b("DELETE", `/tags/${tag.json.id}`)).status).toBe(404);

    const other = (await a("POST", "/documents", { title: "Second", content: "x", source: "me", sourceType: "manual" })).json.documentId as string;
    expect((await a("POST", "/links", { fromType: "document", fromId: id, toType: "document", toId: other })).status).toBe(201);
    expect((await a("POST", "/links", { fromType: "document", fromId: other, toType: "document", toId: id })).status).toBe(200);

    const col = (await a("POST", "/collections", { name: "Reading" })).json.id as string;
    await a("POST", `/collections/${col}/items`, { documentId: id });
    await a("POST", `/collections/${col}/items`, { documentId: other });
    expect((await a("PUT", `/collections/${col}/order`, { documentIds: [other, id] })).json.items[0].documentId).toBe(other);
    expect((await a("DELETE", `/collections/${col}/items/${other}`)).status).toBe(204);
    expect((await a("GET", `/collections/${col}`)).json.items.map((i: any) => i.position)).toEqual([0]);
    expect((await b("GET", `/collections/${col}`)).status).toBe(404);

    await a("POST", `/library/${id}/progress`, { secondsDelta: 30, position: { scroll: 0.4 }, eventId: "event-0001" });
    expect((await a("GET", "/workbench")).json.resume.documentId).toBe(id);

    const dump = (await a("GET", "/me/export")).json;
    expect([dump.documents.length, dump.annotations.length, dump.links.length]).toEqual([2, 1, 1]);
    expect((await a("DELETE", "/me")).status).toBe(204);
    for (const table of ["documents", "documents_fts", "annotations", "annotations_fts", "tags", "taggings", "links", "collections", "library_items"]) {
      const row = await (env.DB as any).prepare(`SELECT COUNT(*) AS n FROM ${table}`).first();
      expect([table, row.n]).toEqual([table, 0]);
    }
  }, 30_000);
});
