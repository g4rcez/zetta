// Which background work runs, and for whom. A server with many workspaces must not ask the database sixty things about each idle one
// every half minute, and must never leave work undone because it did not ask.
import { describe, expect, test } from "bun:test";
import { createTicker, type Unit } from "./ticker";

const IDS = [
  "0192f000-0000-7000-8000-000000000001",
  "0192f000-0000-7000-8000-000000000002",
] as const;
const [A, B] = IDS;

function setup(o: { found?: Record<string, string[]>; fail?: boolean; fullEvery?: number } = {}) {
  const ran: string[] = [];
  const probed: string[] = [];
  let clock = 0;
  const unit = (name: string, over: Partial<Unit> = {}): Unit => ({
    name,
    work: () => ({}) as never,
    run: async () => {},
    ...over,
  });
  const units = [unit("mail"), unit("rooms"), unit("always", { work: undefined })];
  const hourly = unit("tidy", { everyMs: 1000 });
  const ticker = createTicker({
    units: [...units, hourly],
    workspaces: async () => [...IDS],
    inWorkspace: async (id, work) => {
      const at = id;
      current = at;
      return work();
    },
    probe: async (asked) => {
      probed.push(current);
      if (o.fail) throw new Error("no database");
      return new Set(asked.filter((u) => o.found?.[current]?.includes(u.name)).map((u) => u.name));
    },
    lane: async (name, work) => {
      await work(async (id) => void ran.push(`${name}:${id === A ? "A" : "B"}`));
    },
    now: () => new Date(clock),
    fullEvery: o.fullEvery ?? 1000,
  });
  let current = "";
  const tick = async () => {
    ran.length = 0;
    probed.length = 0;
    await ticker();
    return [...ran].sort();
  };
  return { tick, probed, advance: (ms: number) => (clock += ms) };
}

const everything = ["always", "mail", "rooms", "tidy"].flatMap((n) => [`${n}:A`, `${n}:B`]).sort();

describe("the ticker", () => {
  test("runs everything once for a workspace it has not seen, then only what has work", async () => {
    const t = setup({ found: { [B]: ["mail"] } });
    expect(await t.tick()).toEqual(everything);
    expect(await t.tick()).toEqual(["always:A", "always:B", "mail:B"]);
    expect(t.probed).toEqual([A, B]);
  });

  test("runs everything when it cannot ask what there is to do", async () => {
    const t = setup({ fail: true });
    await t.tick();
    expect(await t.tick()).toEqual(everything.filter((x) => !x.startsWith("tidy")));
  });

  test("a unit with an interval waits for it in each workspace, work or no work", async () => {
    const t = setup({ found: { [A]: ["tidy"], [B]: ["tidy"] } });
    await t.tick();
    expect(await t.tick()).toEqual(["always:A", "always:B"]);
    t.advance(1000);
    expect(await t.tick()).toEqual(["always:A", "always:B", "tidy:A", "tidy:B"]);
  });

  test("now and then runs everything anyway, a workspace at a time", async () => {
    const t = setup({ fullEvery: 4 });
    await t.tick();
    const full: string[] = [];
    for (let i = 0; i < 4; i++) {
      const ran = await t.tick();
      if (ran.includes("rooms:A")) full.push("A");
      if (ran.includes("rooms:B")) full.push("B");
    }
    expect(full.sort()).toEqual(["A", "B"]);
  });
});
