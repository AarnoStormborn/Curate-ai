/** Undo toasts: the screen updates at once, the server is told only when the chance to undo has passed. */
export interface Toast { id: number; message: string; undo: () => void }
const UNDO_MS = 6000;

interface Pending { run: () => void; pause: () => void; resume: () => void }

let toasts: Toast[] = [];
let hidden: ReadonlySet<string> = new Set();
let next = 0;
const pending = new Map<number, Pending>();
const listeners = new Set<() => void>();
const emit = (): void => listeners.forEach((l) => l());
const drop = (id: number): void => {
  pending.delete(id);
  toasts = toasts.filter((t) => t.id !== id);
  emit();
};
const hide = (key: string, on: boolean): void => {
  const set = new Set(hidden);
  if (on) set.add(key);
  else set.delete(key);
  hidden = set;
  emit();
};

export const subscribe = (l: () => void): (() => void) => (listeners.add(l), () => void listeners.delete(l));
export const snapshot = (): Toast[] => toasts;
/** Keys of things removed but not yet confirmed by the server; every list leaves them out. */
export const hiddenKeys = (): ReadonlySet<string> => hidden;

export function undoable(key: string, message: string, commit: () => Promise<unknown>): void {
  const id = ++next;
  let timer: ReturnType<typeof setTimeout>;
  const run = (): void => { clearTimeout(timer); drop(id); void commit().catch(() => undefined).finally(() => hide(key, false)); };
  const resume = (): void => { clearTimeout(timer); timer = setTimeout(run, UNDO_MS); };
  pending.set(id, { run, resume, pause: () => clearTimeout(timer) });
  toasts = [...toasts, { id, message, undo: () => { clearTimeout(timer); drop(id); hide(key, false); } }];
  hide(key, true);
  resume();
}

/** Stop the clock while someone is on the toast. */
export const pause = (id: number): void => pending.get(id)?.pause();
export const resume = (id: number): void => pending.get(id)?.resume();
/** Commit everything still waiting, e.g. when the page is being left. */
export const flushToasts = (): void => [...pending.values()].forEach((p) => p.run());
