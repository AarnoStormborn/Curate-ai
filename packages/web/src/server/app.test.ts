// The API against a real local D1 (miniflare), with the real migrations.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getPlatformProxy } from "wrangler";
import { app } from "./app.js";
import { ingestFeed } from "./ingest.js";
import { processJob } from "./jobs.js";
import { fakeAi, fakeVectors } from "./test-fakes.js";
import { indexDocument } from "./vectors.js";

const dir = mkdtempSync(join(tmpdir(), "curate-d1-"));
let proxy: Awaited<ReturnType<typeof getPlatformProxy>>;
let env: Record<string, unknown>;

beforeAll(async () => {
  execFileSync("pnpm", ["exec", "wrangler", "d1", "migrations", "apply", "curate-ai", "--local", "--persist-to", dir], { stdio: "ignore", env: { ...process.env, CI: "1" } });
  proxy = await getPlatformProxy({ persist: { path: join(dir, "v3") }, remoteBindings: false });
  env = { ...(proxy.env as Record<string, unknown>), AUTH_DEV: "true", PUBLIC_URL: "http://localhost:3000", ADMIN_EMAILS: "", SIGNUP_ALLOWLIST: "", JOBS_INLINE: "false", AI: fakeAi, VECTORS: fakeVectors() };
}, 60_000);
afterAll(async () => {
  await proxy?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

async function signIn(email: string) {
  const res = await app.request("http://localhost:3000/api/auth/dev-login", { method: "POST", body: JSON.stringify({ email }) }, env);
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.request(`http://localhost:3000/api${path}`, { method, headers: { cookie, ...headers }, ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}) }, env);
    const text = await r.text();
    const isJson = r.headers.get("content-type")?.includes("json");
    return { status: r.status, text, json: isJson && text ? (JSON.parse(text) as any) : null };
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

  it("stores a PDF for its owner only and makes its text searchable", async () => {
    const a = await signIn("c@example.test");
    const b = await signIn("d@example.test");
    const form = new FormData();
    form.append("file", new File([tinyPdf("Transformers compress long sequences. ".repeat(10))], "My_paper.pdf", { type: "application/pdf" }));
    const up = await a("POST", "/documents/upload", form);
    expect(up.status).toBe(201);
    const { documentId, fileId } = up.json;
    expect((await b("GET", `/files/${fileId}`)).status).toBe(404);
    const part = await a("GET", `/files/${fileId}`, undefined, { range: "bytes=0-4" });
    expect([part.status, part.text]).toEqual([206, "%PDF-"]);

    const job = await (env.DB as any).prepare("SELECT id FROM jobs WHERE type = 'extract-text'").first();
    await processJob(env as never, job.id);
    expect((await a("GET", `/jobs/${job.id}`)).json).toMatchObject({ status: "done", documentId });
    expect((await a("GET", `/documents/${documentId}`)).json.document.content).toContain("Transformers compress");

    expect((await a("DELETE", "/me")).status).toBe(204);
    expect((await (env.FILES as any).list()).objects).toHaveLength(0);
  }, 30_000);

  it("imports a link as a private document and refuses internal addresses", async () => {
    const a = await signIn("e@example.test");
    const html = `<html><head><title>On sparse attention</title></head><body><article><p>${"Sparse attention keeps only the useful weights. ".repeat(20)}</p></article></body></html>`;
    vi.stubGlobal("fetch", async () => new Response(html, { headers: { "content-type": "text/html" } }));
    try {
      for (const [url, status] of [["https://example.com/post?utm_source=x", "done"], ["http://127.0.0.1/admin", "failed"]] as const) {
        const { jobId } = (await a("POST", "/documents/url", { url })).json;
        await processJob(env as never, jobId);
        expect((await a("GET", `/jobs/${jobId}`)).json.status).toBe(status);
      }
    } finally {
      vi.unstubAllGlobals();
    }
    const docs = (await a("GET", "/documents")).json.documents;
    expect(docs.map((d: any) => [d.title, d.url])).toEqual([["On sparse attention", "https://example.com/post"]]);
  }, 30_000);

  it("searches by meaning within what the viewer may see, and forgets deleted documents", async () => {
    const a = await signIn("f@example.test");
    const b = await signIn("g@example.test");
    const add = async (title: string, content: string) => {
      const id = (await a("POST", "/documents", { title, content, source: "me", sourceType: "manual" })).json.documentId as string;
      await indexDocument(env as never, id);
      return id;
    };
    const one = await add("Glacier melt", "Polar glacier melt raises global sea level in every scenario.");
    const two = await add("Ice sheets", "Polar glacier melt raises global sea level in every projection.");
    await add("Qubits", "Superconducting qubits decohere through dielectric loss.");

    const found = (await a("GET", "/search?q=polar+glacier+melt+global+level")).json;
    expect(found.results.slice(0, 2).map((r: any) => r.documentId).sort()).toEqual([one, two].sort());
    expect(found.results[0].score.from).toEqual(["bm25", "vector"]);
    expect((await b("GET", "/search?q=polar+glacier+melt+global+level")).json.results).toEqual([]);
    expect((await a("GET", `/documents/${one}/related`)).json.related.map((r: any) => r.documentId)).toEqual([two]);

    await a("PUT", `/library/${one}`);
    await a("PUT", `/library/${two}`);
    expect((await a("GET", "/graph?types=similar")).json.nodes).toHaveLength(2);
    expect((await a("GET", "/recommendations/next")).status).toBe(200);

    const store = (env.VECTORS as ReturnType<typeof fakeVectors>).store;
    const before = store.size;
    await a("DELETE", `/documents/${one}`);
    expect(store.size).toBe(before - 1);
    await a("DELETE", "/me");
    expect([...store.values()].filter((v) => v.namespace !== "public")).toEqual([]);
  }, 30_000);

  it("ingests a public feed once and limits repeated sign-ins", async () => {
    const a = await signIn("h@example.test");
    const rss = `<rss><channel><item><title>Public post</title><link>https://example.com/public/</link><description>Words</description></item></channel></rss>`;
    vi.stubGlobal("fetch", async () => new Response(rss));
    try {
      await ingestFeed(env as never, "rss:BAIR Blog");
      await ingestFeed(env as never, "rss:BAIR Blog");
    } finally {
      vi.unstubAllGlobals();
    }
    const docs = (await a("GET", "/documents")).json.documents.filter((d: any) => d.title === "Public post");
    expect(docs.map((d: any) => d.url)).toEqual(["https://example.com/public"]);
    expect((await a("POST", "/ingest", { mode: "seed" })).status).toBe(403);

    let last = 0;
    for (let i = 0; i < 25; i++) last = (await app.request("http://localhost:3000/api/auth/logout", { method: "POST" }, env)).status;
    expect(last).toBe(429);
  }, 30_000);
});

/** A one-page PDF with one line of text. */
function tinyPdf(line: string): Uint8Array<ArrayBuffer> {
  const stream = `BT /F1 8 Tf 10 100 Td (${line}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 3000 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}
