// Stand-ins for Workers AI and Vectorize, which have no local simulation.
/** Word counts hashed into 384 slots, so texts sharing words are similar. */
export const fakeAi = {
  async run(_model: string, { text }: { text: string[] }) {
    return {
      data: text.map((t) => {
        const v = new Array<number>(384).fill(0);
        for (const w of t.toLowerCase().match(/[a-z]{4,}/g) ?? []) v[[...w].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 384, 7)]! += 1;
        const n = Math.hypot(...v) || 1;
        return v.map((x) => x / n);
      }),
    };
  },
};

interface Vec { id: string; values: number[]; namespace: string; metadata: Record<string, unknown> }
export function fakeVectors() {
  const store = new Map<string, Vec>();
  return {
    store,
    async upsert(vs: Vec[]) {
      for (const v of vs) store.set(v.id, v);
    },
    async deleteByIds(ids: string[]) {
      for (const id of ids) store.delete(id);
    },
    async query(values: number[], o: { topK: number; namespace: string }) {
      const matches = [...store.values()]
        .filter((v) => v.namespace === o.namespace)
        .map((v) => ({ id: v.id, metadata: v.metadata, score: v.values.reduce((s, x, i) => s + x * values[i]!, 0) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, o.topK);
      return { matches };
    },
  };
}
