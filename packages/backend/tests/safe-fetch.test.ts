import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { isPublicAddress } from "../src/net/ip.js";
import { checkUrl, createSafeFetch, SafeFetchError } from "../src/net/safe-fetch.js";

describe("isPublicAddress", () => {
  it.each(["8.8.8.8", "1.1.1.1", "93.184.216.34", "172.32.0.1", "11.0.0.1", "2606:4700:4700::1111"])(
    "allows %s",
    (ip) => expect(isPublicAddress(ip)).toBe(true),
  );
  it.each([
    "127.0.0.1", "127.255.255.254", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "239.255.255.255", "255.255.255.255", "240.0.0.1",
    "192.0.2.1", "198.18.0.1", "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:db8::1",
  ])("blocks %s", (ip) => expect(isPublicAddress(ip)).toBe(false));
  it.each(["", "not-an-ip", "999.1.1.1", "1.2.3"])("rejects non-addresses: %j", (ip) =>
    expect(isPublicAddress(ip)).toBe(false),
  );
});

describe("checkUrl", () => {
  const code = (url: string): string | undefined => {
    try {
      checkUrl(url);
    } catch (e) {
      return (e as SafeFetchError).code;
    }
  };
  it("accepts ordinary web URLs", () => {
    expect(code("https://example.com/paper")).toBeUndefined();
    expect(code("http://example.com:80/x")).toBeUndefined();
    expect(code("https://example.com:443/x")).toBeUndefined();
  });
  it.each(["ftp://example.com", "file:///etc/passwd", "javascript:alert(1)", "gopher://example.com", "data:text/html,hi"])(
    "refuses scheme %s", (u) => expect(code(u)).toBe("bad_url"),
  );
  it("refuses userinfo, odd ports and garbage", () => {
    expect(code("https://user:pw@example.com/")).toBe("bad_url");
    expect(code("https://user@example.com/")).toBe("bad_url");
    expect(code("https://example.com:8080/")).toBe("bad_url");
    expect(code("https://example.com:22/")).toBe("bad_url");
    expect(code("not a url")).toBe("bad_url");
    expect(code("")).toBe("bad_url");
  });
  it("refuses localhost names", () => {
    expect(code("http://localhost/")).toBe("blocked_address");
    expect(code("http://app.localhost/")).toBe("blocked_address");
  });
});

describe("default fetcher refuses internal destinations before connecting", () => {
  const safeFetch = createSafeFetch();
  it.each([
    "http://127.0.0.1/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/",
    "http://192.168.0.1/", "http://2130706433/", "http://0x7f.1/", "http://0177.0.0.1/", "http://127.1/",
    "http://[::ffff:127.0.0.1]/", "http://[::ffff:7f00:1]/", "http://100.64.0.1/", "http://0.0.0.0/",
  ])("%s", async (url) => {
    await expect(safeFetch(url, { maxBytes: 1000 })).rejects.toMatchObject({ code: "blocked_address" });
  });
  it("refuses a hostname that resolves to an internal address", async () => {
    const f = createSafeFetch({ resolve: async () => [{ address: "10.0.0.5", family: 4 }] });
    await expect(f("https://innocent.example/", { maxBytes: 1000 })).rejects.toMatchObject({ code: "blocked_address" });
  });
  it("refuses a hostname with one public and one internal record", async () => {
    const f = createSafeFetch({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }, { address: "127.0.0.1", family: 4 }],
    });
    await expect(f("https://mixed.example/", { maxBytes: 1000 })).rejects.toMatchObject({ code: "blocked_address" });
  });
  it("reports a missing host without leaking resolver detail", async () => {
    const f = createSafeFetch({ resolve: async () => { throw new Error("getaddrinfo ENOTFOUND secret.internal"); } });
    const err = await f("https://nope.example/", { maxBytes: 1000 }).catch((e: SafeFetchError) => e);
    expect(err).toMatchObject({ code: "dns_failed" });
    expect((err as Error).message).not.toMatch(/secret|ENOTFOUND|getaddrinfo/);
  });
});

describe("fetching (against a local server, with the address guard relaxed)", () => {
  let server: Server | undefined;
  const seen: IncomingMessage[] = [];
  afterEach(async () => {
    seen.length = 0;
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = undefined;
  });
  async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<number> {
    server = createServer((req, res) => {
      seen.push(req);
      handler(req, res);
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
    return (server.address() as AddressInfo).port;
  }
  const local = (extra: Parameters<typeof createSafeFetch>[0] = {}) =>
    createSafeFetch({
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
      allowAddress: () => true,
      allowPort: () => true,
      ...extra,
    });
  const html = (res: ServerResponse, body = "<html><title>Hi</title></html>") => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(body);
  };

  it("returns the body, final URL and content type", async () => {
    const port = await serve((_q, res) => html(res));
    const r = await local()(`http://site.test:${port}/a`, { maxBytes: 10_000, expect: "html" });
    expect(r.status).toBe(200);
    expect(r.contentType).toBe("text/html");
    expect(r.body.toString()).toContain("<title>Hi</title>");
    expect(r.url).toBe(`http://site.test:${port}/a`);
  });

  it("sends the original hostname as Host while connecting to the validated address", async () => {
    const port = await serve((_q, res) => html(res));
    await local()(`http://site.test:${port}/`, { maxBytes: 10_000 });
    expect(seen[0]!.headers.host).toBe(`site.test:${port}`);
  });

  it("resolves DNS once per hop and connects to that answer (no rebinding window)", async () => {
    const port = await serve((_q, res) => html(res));
    let calls = 0;
    const f = local({ resolve: async () => (++calls === 1 ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "10.0.0.1", family: 4 }]) });
    await f(`http://rebind.test:${port}/`, { maxBytes: 10_000 });
    expect(calls).toBe(1);
  });

  it("never sends cookies or credentials, even if the caller passes them", async () => {
    const port = await serve((_q, res) => html(res));
    await local()(`http://site.test:${port}/`, {
      maxBytes: 10_000,
      headers: { Cookie: "session=1", Authorization: "Bearer x", "X-Other": "ok" },
    });
    expect(seen[0]!.headers.cookie).toBeUndefined();
    expect(seen[0]!.headers.authorization).toBeUndefined();
    expect(seen[0]!.headers["x-other"]).toBe("ok");
  });

  it("follows redirects and reports the final URL", async () => {
    const port = await serve((req, res) => {
      if (req.url === "/start") { res.writeHead(302, { location: "/middle" }); res.end(); }
      else if (req.url === "/middle") { res.writeHead(301, { location: `http://other.test:${port}/end` }); res.end(); }
      else html(res);
    });
    const r = await local()(`http://site.test:${port}/start`, { maxBytes: 10_000 });
    expect(r.url).toBe(`http://other.test:${port}/end`);
  });

  it("stops after 5 redirects", async () => {
    const port = await serve((_q, res) => { res.writeHead(302, { location: "/again" }); res.end(); });
    await expect(local()(`http://site.test:${port}/`, { maxBytes: 10_000 })).rejects.toMatchObject({ code: "too_many_redirects" });
  });

  it("re-validates every redirect hop (public site cannot bounce us to the metadata service)", async () => {
    const port = await serve((_q, res) => { res.writeHead(302, { location: `http://metadata.test:${port}/latest/meta-data/` }); res.end(); });
    const f = local({
      resolve: async (host) => [{ address: host === "metadata.test" ? "169.254.169.254" : "127.0.0.1", family: 4 }],
      allowAddress: (ip) => ip === "127.0.0.1",
    });
    await expect(f(`http://site.test:${port}/`, { maxBytes: 10_000 })).rejects.toMatchObject({ code: "blocked_address" });
  });

  it("refuses a redirect to a non-http scheme or credentials", async () => {
    const port = await serve((req, res) => {
      res.writeHead(302, { location: req.url === "/file" ? "file:///etc/passwd" : "http://u:p@x.test/" });
      res.end();
    });
    await expect(local()(`http://site.test:${port}/file`, { maxBytes: 10_000 })).rejects.toMatchObject({ code: "bad_url" });
    await expect(local()(`http://site.test:${port}/creds`, { maxBytes: 10_000 })).rejects.toMatchObject({ code: "bad_url" });
  });

  it("enforces the size cap", async () => {
    const port = await serve((_q, res) => html(res, "x".repeat(10_000)));
    await expect(local()(`http://site.test:${port}/`, { maxBytes: 1000 })).rejects.toMatchObject({ code: "too_large" });
  });

  it("enforces the size cap after decompression (gzip bomb)", async () => {
    const bomb = gzipSync(Buffer.alloc(5_000_000));
    expect(bomb.length).toBeLessThan(10_000);
    const port = await serve((_q, res) => {
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      res.end(bomb);
    });
    await expect(local()(`http://site.test:${port}/`, { maxBytes: 100_000 })).rejects.toMatchObject({ code: "too_large" });
  });

  it("decompresses normal gzip responses", async () => {
    const port = await serve((_q, res) => {
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip" });
      res.end(gzipSync("<html>zipped</html>"));
    });
    const r = await local()(`http://site.test:${port}/`, { maxBytes: 10_000 });
    expect(r.body.toString()).toBe("<html>zipped</html>");
  });

  it("rejects an unexpected content type before reading the body", async () => {
    const port = await serve((_q, res) => { res.writeHead(200, { "content-type": "application/zip" }); res.end("PK"); });
    await expect(local()(`http://site.test:${port}/`, { maxBytes: 10_000, expect: "html" })).rejects.toMatchObject({ code: "bad_content_type" });
  });

  it("checks PDF magic bytes, not just the header", async () => {
    const fake = await serve((_q, res) => { res.writeHead(200, { "content-type": "application/pdf" }); res.end("<html>not a pdf</html>"); });
    await expect(local()(`http://site.test:${fake}/`, { maxBytes: 10_000, expect: "pdf" })).rejects.toMatchObject({ code: "bad_content_type" });
    await new Promise<void>((r) => server!.close(() => r()));
    const real = await serve((_q, res) => { res.writeHead(200, { "content-type": "application/pdf" }); res.end("%PDF-1.7 body"); });
    const ok = await local()(`http://site.test:${real}/`, { maxBytes: 10_000, expect: "pdf" });
    expect(ok.body.subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("times out a server that never answers", async () => {
    const port = await serve(() => { /* hang */ });
    const started = Date.now();
    await expect(local()(`http://site.test:${port}/`, { maxBytes: 10_000, timeoutMs: 300 })).rejects.toMatchObject({ code: "timeout" });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("times out a server that stalls mid-body", async () => {
    const port = await serve((_q, res) => { res.writeHead(200, { "content-type": "text/html" }); res.write("<html>"); });
    await expect(local()(`http://site.test:${port}/`, { maxBytes: 10_000, timeoutMs: 300 })).rejects.toMatchObject({ code: "timeout" });
  });

  it("reports HTTP errors with their status", async () => {
    const port = await serve((_q, res) => { res.writeHead(404, { "content-type": "text/html" }); res.end("nope"); });
    await expect(local()(`http://site.test:${port}/`, { maxBytes: 10_000 })).rejects.toMatchObject({ code: "http_status", status: 404 });
  });

  it("returns generic messages for network failures", async () => {
    const port = await serve((_q, res) => html(res));
    await new Promise<void>((r) => server!.close(() => r()));
    const err = await local()(`http://site.test:${port}/`, { maxBytes: 10_000 }).catch((e: SafeFetchError) => e);
    expect(err).toMatchObject({ code: "network" });
    expect((err as Error).message).not.toMatch(/ECONNREFUSED|127\.0\.0\.1|\d{4,5}/);
  });
});
