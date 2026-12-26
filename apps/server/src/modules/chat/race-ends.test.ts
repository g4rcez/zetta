import { heapStats } from "bun:jsc";
import { expect, test } from "bun:test";
import { waitFor } from "@zetta/core/wait-for";

import { raceEnds } from "./race-ends";

const never = new Promise<never>(() => {});

test("the next piece wins while the run goes on, and an end that comes later ends the wait", async () => {
  const end = Promise.withResolvers<"paused">();
  const race = raceEnds(never, end.promise);
  expect(await race(Promise.resolve("one"))).toBe("one");
  expect(await race(Promise.resolve("two"))).toBe("two");
  const waiting = race(never);
  end.resolve("paused");
  expect(await waiting).toBe("paused");
});

test("an end that comes between two waits is not lost, and a piece that is there already goes first", async () => {
  const end = Promise.withResolvers<"paused">();
  const race = raceEnds(end.promise);
  await race(Promise.resolve("one"));
  end.resolve("paused");
  await end.promise;
  expect(await race(Promise.resolve("two"))).toBe("two");
  expect(await race(never)).toBe("paused");
});

test("an end that fails, and a piece that fails, fail the wait", async () => {
  const stop = Promise.withResolvers<never>();
  const race = raceEnds(stop.promise);
  await expect(race(Promise.reject(new Error("read failed")))).rejects.toThrow("read failed");
  const waiting = race(never);
  stop.reject(new Error("cancelled"));
  await expect(waiting).rejects.toThrow("cancelled");
  await expect(race(never)).rejects.toThrow("cancelled");
});

test("what a run printed is not kept while it goes on", async () => {
  const race = raceEnds(never);
  const before = heapStats().objectTypeCounts.Uint8Array ?? 0;
  for (let i = 0; i < 1_000; i++) await race(Promise.resolve({ value: new Uint8Array(1_024) }));
  const kept = () => {
    Bun.gc(true);
    return (heapStats().objectTypeCounts.Uint8Array ?? 0) - before;
  };
  await waitFor(() => kept() < 100, { message: "the pieces are still in memory" });
  // The wait is still armed: the run did not end.
  expect(await race(Promise.resolve("next"))).toBe("next");
});
