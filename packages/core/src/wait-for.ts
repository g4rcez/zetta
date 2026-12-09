/**
 * Polls `check` until it returns a truthy value, then returns that value. Throws with `message` after `timeoutMs`.
 * Use it in tests instead of a fixed sleep: it returns as soon as the thing happened, and waits as long as a slow machine needs.
 */
export async function waitFor<T>(
  check: () => T | Promise<T>,
  opts: { timeoutMs?: number; intervalMs?: number; message?: string } = {},
): Promise<NonNullable<T>> {
  const { timeoutMs = 5_000, intervalMs = 5, message = "waitFor: condition not met" } = opts;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() >= deadline) throw new Error(`${message} (after ${timeoutMs} ms)`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
