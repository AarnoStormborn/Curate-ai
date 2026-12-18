import { useEffect, useState } from "react";

/**
 * For suggestions: returns the data, or null while loading, on any error, or when `pick` says there is
 * nothing worth showing. A missing feature is never an error state: the section just isn't drawn.
 */
export function useOptional<T, R>(load: (signal: AbortSignal) => Promise<T>, pick: (data: T) => R | null, key: string): R | null {
  const [value, setValue] = useState<R | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    setValue(null);
    load(ctl.signal)
      .then((d) => { if (!ctl.signal.aborted) setValue(pick(d)); })
      .catch(() => undefined);
    return () => ctl.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return value;
}

/** "Because you read A and B" */
export const becauseText = (because: { title: string }[], lead = "Because it is close to"): string => {
  const t = because.slice(0, 3).map((b) => `“${b.title}”`);
  return `${lead} ${t.length > 1 ? `${t.slice(0, -1).join(", ")} and ${t.at(-1)}` : t[0]}`;
};
