import { useCallback, useEffect, useState } from "react";

export type Async<T> = { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; data: T };

/** Runs `load` on mount (and on `reload`), cancelling the previous call. */
export function useAsync<T>(load: (signal: AbortSignal) => Promise<T>): [Async<T>, () => void] {
  const [state, setState] = useState<Async<T>>({ kind: "loading" });
  const [n, setN] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stable = useCallback(load, []);
  useEffect(() => {
    const ctl = new AbortController();
    setState({ kind: "loading" });
    stable(ctl.signal)
      .then((data) => setState({ kind: "done", data }))
      .catch((e: unknown) => {
        if (!ctl.signal.aborted) setState({ kind: "error", message: e instanceof Error ? e.message : "Something went wrong." });
      });
    return () => ctl.abort();
  }, [stable, n]);
  return [state, () => setN((x) => x + 1)];
}
