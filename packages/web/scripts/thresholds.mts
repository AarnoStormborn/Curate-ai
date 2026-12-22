/**
 * Re-measure the similarity thresholds on real abstracts: `pnpm tsx scripts/thresholds.mts`.
 * Needs `wrangler login` (Workers AI runs remotely). Fetches 9 OpenAlex papers in each of 6 fields.
 */
import { getPlatformProxy } from "wrangler";
import { chunkText } from "../src/server/chunker.js";
import { toWork } from "../src/server/openalex.js";
import { cosine, embed, weightedMean } from "../src/server/vectors.js";

const TOPICS = ["dense passage retrieval", "image segmentation neural network", "single cell genomics", "climate change sea level", "quantum error correction", "monetary policy inflation"];

const proxy = await getPlatformProxy();
try {
  const docs: Array<{ topic: string; vector: Float32Array }> = [];
  for (const topic of TOPICS) {
    const url = `https://api.openalex.org/works?${new URLSearchParams({ search: topic, "per-page": "25" })}`;
    const body = (await (await fetch(url)).json()) as { results: unknown[] };
    const works = body.results.map(toWork).filter((w) => w && w.abstract.length > 200).slice(0, 9);
    for (const w of works) {
      const vectors = await embed(proxy.env as never, chunkText(`${w!.title}\n\n${w!.abstract}`));
      docs.push({ topic, vector: weightedMean(vectors.map((vector) => ({ vector, weight: 1 })))! });
    }
  }
  const same: number[] = [];
  const cross: number[] = [];
  docs.forEach((a, i) => docs.slice(i + 1).forEach((b) => (a.topic === b.topic ? same : cross).push(cosine(a.vector, b.vector))));
  const stats = (v: number[]) => {
    const s = [...v].sort((x, y) => x - y);
    const at = (p: number) => s[Math.round(p * (s.length - 1))]!.toFixed(3);
    return { n: s.length, min: at(0), p5: at(0.05), p25: at(0.25), median: at(0.5), p75: at(0.75), p95: at(0.95), p98: at(0.98), max: at(1) };
  };
  console.log({ papers: docs.length, same: stats(same), cross: stats(cross) });
} finally {
  await proxy.dispose();
}
