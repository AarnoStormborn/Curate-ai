/** Spaces calls to arXiv 3s apart (its terms), within one Worker instance. Holds no promise across requests. */
let next = 0;
export async function arxivGate<T>(fn: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const wait = Math.max(0, next - now);
  next = now + wait + 3000;
  if (wait) await new Promise((r) => setTimeout(r, wait));
  return fn();
}
