import { useCallback, useEffect, useState } from "react";

export type Async<T> = { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; data: T };

/** Last good answer per key, so a page you return to shows at once and refreshes underneath. */
const cache = new Map<string, unknown>();
/** Must run whenever the signed-in user changes. */
export const clearCache = (): void => cache.clear();

const watchers = new Set<() => void>();
/** Apply a confirmed change to cached and mounted data alike. */
export function mutateCache<T>(prefix: string, change: (data: T) => T): void {
  for (const [key, value] of cache) if (key.startsWith(prefix)) cache.set(key, change(value as T));
  watchers.forEach((w) => w());
}

/** Runs `load` on mount (and on `reload`), cancelling the previous call. With a `key`, stale data shows while revalidating. */
export function useAsync<T>(load: (signal: AbortSignal) => Promise<T>, key?: string): [Async<T>, () => void] {
  const cached = (): Async<T> => (key && cache.has(key) ? { kind: "done", data: cache.get(key) as T } : { kind: "loading" });
  const [state, setState] = useState<Async<T>>(cached);
  const [n, setN] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stable = useCallback(load, []);
  useEffect(() => {
    const ctl = new AbortController();
    setState((s) => (s.kind === "done" ? s : { kind: "loading" }));
    stable(ctl.signal)
      .then((data) => {
        if (ctl.signal.aborted) return;
        if (key) cache.set(key, data);
        setState({ kind: "done", data });
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setState((s) => (s.kind === "done" ? s : { kind: "error", message: e instanceof Error ? e.message : "Something went wrong." }));
      });
    return () => ctl.abort();
  }, [stable, key, n]);
  useEffect(() => {
    if (!key) return;
    const sync = (): void => { if (cache.has(key)) setState({ kind: "done", data: cache.get(key) as T }); };
    watchers.add(sync);
    return () => void watchers.delete(sync);
  }, [key]);
  return [state, () => setN((x) => x + 1)];
}
