import { describe, expect, it } from "vitest";
import { parseFeed } from "./rss.js";

describe("parseFeed", () => {
  it("reads RSS and Atom, decoding text and skipping items without a web link", () => {
    const rss = `<rss><channel>
      <item><title>Caf&#233; &amp; models</title><link>https://example.com/a</link><description><![CDATA[<p>Hello <b>there</b></p>]]></description><pubDate>Tue, 22 Dec 2026 10:00:00 GMT</pubDate><category>ml</category></item>
      <item><title>No link</title></item></channel></rss>`;
    expect(parseFeed(rss, "f", "Blog", "news")).toMatchObject([
      { title: "Café & models", url: "https://example.com/a", content: "Hello there", publishedAt: "2026-12-22T10:00:00.000Z", tags: ["ml"] },
    ]);
    const atom = `<feed><entry><title type="html">Atom post</title><link rel="self" href="https://example.com/self"/><link rel="alternate" href="https://example.com/b"/><summary>&lt;p&gt;Body&lt;/p&gt;</summary></entry></feed>`;
    expect(parseFeed(atom, "f", "Blog", "news")).toMatchObject([{ title: "Atom post", url: "https://example.com/b", content: "Body" }]);
  });
});
