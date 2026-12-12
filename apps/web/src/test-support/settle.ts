import { waitFor } from "@zetta/core/wait-for";

type Act = (callback: () => Promise<void>) => Promise<unknown>;

/**
 * Lets a page that loads data finish rendering before a test looks at it, without a fixed wait.
 * `track` wraps the fake `fetch`, so the page counts as busy while a request is open. `settle` returns, inside `act`,
 * once no tracked request is open and the page text stayed the same over three polls in a row (a slow machine just polls longer).
 * `held` says a request is open on purpose (a test that asks for a page that never finishes loading).
 */
export function createSettle(act: Act, page: () => string, held: () => boolean = () => false) {
  let open = 0;
  const track = (fake: typeof fetch): typeof fetch =>
    (async (...args: Parameters<typeof fetch>) => {
      // A request that is held open on purpose never ends, so it is not counted.
      const counted = !held();
      if (counted) open += 1;
      try {
        return await fake(...args);
      } finally {
        if (counted) open -= 1;
      }
    }) as typeof fetch;
  const settle = () =>
    act(async () => {
      let last = "";
      let quiet = 0;
      await waitFor(
        () => {
          const now = page();
          quiet = open === 0 && now === last ? quiet + 1 : 0;
          last = now;
          return quiet >= 3;
        },
        { timeoutMs: 10_000, message: "the page did not settle" },
      );
    });
  return { track, settle };
}
