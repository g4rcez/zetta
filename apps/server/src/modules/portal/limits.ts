/**
 * A sliding-window counter for the public portal routes, kept in memory: each process counts what it sees, which is enough to slow a
 * script down and costs no database write per request. One counter per key; `hit` says whether the request may go on.
 */
export function createRateLimit({ max, windowMs }: { max: number; windowMs: number }) {
  const seen = new Map<string, number[]>();
  let sweptAt = 0;
  return {
    hit(key: string, now = Date.now()): boolean {
      // Idle keys are dropped now and then so the map cannot grow without bound.
      if (now - sweptAt > windowMs) {
        sweptAt = now;
        for (const [k, times] of seen) if (times.every((t) => now - t >= windowMs)) seen.delete(k);
      }
      const recent = (seen.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= max) {
        seen.set(key, recent);
        return false;
      }
      seen.set(key, [...recent, now]);
      return true;
    },
    /** How many keys are being counted. For tests. */
    size: () => seen.size,
  };
}
