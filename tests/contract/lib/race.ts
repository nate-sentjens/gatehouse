// Fire n calls concurrently and return every result (never throws).
export async function race<T>(n: number, fn: (i: number) => Promise<T>): Promise<T[]> {
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  const runs = Array.from({ length: n }, (_, i) => gate.then(() => fn(i)));
  go(); // release all at once
  const settled = await Promise.allSettled(runs);
  return settled.map((s) => (s.status === "fulfilled" ? s.value : (s.reason as T)));
}

/** Count results by HTTP status, e.g. { 201: 1, 409: 19 }. */
export function byStatus(results: { status: number }[]): Record<number, number> {
  return results.reduce<Record<number, number>>((acc, r) => {
    acc[r.status] = (acc[r.status] ?? 0) + 1;
    return acc;
  }, {});
}
