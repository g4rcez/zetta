// The server's ticker runs one instance of each background unit once for every workspace (workspaces/each.ts). What a unit remembers
// between ticks ("did the hourly purge run?") is therefore one memory per workspace, or only the first workspace is ever served.
import { describe, expect, test } from "bun:test";
import { tenant } from "@zetta/db";
import { createDiscussionWorker } from "../discussions/worker";
import { createBatch } from "../learning/batch";
import { createForget } from "../learning/forget";
import { createOutcomes } from "../learning/outcomes";
import { createTidy } from "../learning/tidy";
import { createMemoryJobs } from "../memory/jobs";
import { createWorkScan } from "../work/scan";

const A = "0192f000-0000-7000-8000-00000000000a";
const B = "0192f000-0000-7000-8000-00000000000b";
/** One tick for each workspace, the way the ticker does it. */
const inBoth = async <T>(work: () => Promise<T>) => [
  await tenant.run(A, work),
  await tenant.run(B, work),
];

/** A database where every query finds nothing; it counts the deletes it was asked for. */
function emptyDb() {
  let deletes = 0;
  const chain = (): any =>
    new Proxy(function () {}, {
      get: (_, key) =>
        key === "then" ? (ok: (rows: never[]) => unknown) => Promise.resolve([]).then(ok) : chain(),
      apply: () => chain(),
    });
  const db: any = new Proxy(
    {},
    {
      get(_, key) {
        if (key === "$client") return { query: async () => ({ rows: [] }) };
        if (key === "delete")
          return () => {
            deletes++;
            return chain();
          };
        return chain();
      },
    },
  );
  return { db, deletes: () => deletes };
}

describe("a unit's memory between ticks is per workspace", () => {
  test("the work scan runs for each workspace, then waits for its interval in each", async () => {
    const scan = createWorkScan({ db: emptyDb().db, ownerPaused: async () => false });
    expect((await inBoth(() => scan.due())).map(Boolean)).toEqual([true, true]);
    expect((await inBoth(() => scan.due())).map(Boolean)).toEqual([false, false]);
  });

  test("lessons are forgotten once a day in every workspace", async () => {
    let reads = 0;
    const db: any = {
      $client: {
        query: async () => {
          reads++;
          return { rows: [] };
        },
      },
    };
    const forget = createForget(db, { lessons: {} as never });
    await inBoth(() => forget.tick());
    await inBoth(() => forget.tick());
    expect(reads).toBe(2);
  });

  test("candidate lessons expire in every workspace", async () => {
    let expired = 0;
    const batch = createBatch(emptyDb().db, {
      lessons: {
        expireCandidates: async () => {
          expired++;
        },
      } as never,
      cli: (async () => {}) as never,
    });
    await inBoth(() => batch.tick());
    await inBoth(() => batch.tick());
    expect(expired).toBe(2);
  });

  test("tidy looks at a person in every workspace they work in", async () => {
    const db: any = { $client: { query: async () => ({ rows: [{ owner_user_id: "u1" }] }) } };
    const tidy = createTidy(db, { lessons: {} as never } as never);
    expect(await inBoth(() => tidy.tick())).toEqual([1, 1]);
    expect(await inBoth(() => tidy.tick())).toEqual([0, 0]);
  });

  test("old item uses are pruned in every workspace", async () => {
    const { db, deletes } = emptyDb();
    const outcomes = createOutcomes(db);
    await inBoth(() => outcomes.tick());
    await inBoth(() => outcomes.tick());
    expect(deletes()).toBe(2);
  });

  test("finished memory jobs are purged in every workspace", async () => {
    const { db, deletes } = emptyDb();
    const jobs = createMemoryJobs(db, {
      memory: {} as never,
      run: {} as never,
      lookup: (async () => null) as never,
    });
    await inBoth(() => jobs.tick());
    await inBoth(() => jobs.tick());
    expect(deletes()).toBe(2);
  });

  test("rooms are swept and purged in every workspace", async () => {
    let swept = 0;
    let purged = 0;
    const store: any = {
      runningOn: async () => [],
      claimNext: async () => undefined,
      sweepIdle: async () => {
        swept++;
      },
      purgeSteps: async () => {
        purged++;
      },
    };
    const worker = createDiscussionWorker(emptyDb().db, store, {} as never, async () => null, {
      concurrency: 1,
    });
    await inBoth(() => worker.tick());
    await inBoth(() => worker.tick());
    expect([swept, purged]).toEqual([2, 2]);
  });
});
