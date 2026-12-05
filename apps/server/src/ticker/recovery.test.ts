import { describe, expect, test } from "bun:test";
import { createRecoveryGate } from "./recovery";

function setup() {
  let dead: string | undefined = "none";
  let clock = 0;
  let runs = 0;
  let fail = false;
  const gate = createRecoveryGate({
    dead: async () => dead,
    now: () => clock,
    everyMs: 1000,
  });
  const tick = async () => {
    await gate(async () => {
      if (fail) throw new Error("down");
      runs++;
    }).catch(() => {});
    return runs;
  };
  return {
    tick,
    die: (v: string | undefined) => (dead = v),
    advance: (ms: number) => (clock += ms),
    failing: (v: boolean) => (fail = v),
  };
}

describe("recovery on the tick", () => {
  test("looks once, then again when an instance dies, and now and then anyway", async () => {
    const t = setup();
    expect(await t.tick()).toBe(1);
    expect(await t.tick()).toBe(1);
    t.die("one more");
    expect(await t.tick()).toBe(2);
    expect(await t.tick()).toBe(2);
    t.advance(1000);
    expect(await t.tick()).toBe(3);
  });

  test("looks every time when it cannot tell, and tries again after a failure", async () => {
    const t = setup();
    t.die(undefined);
    expect(await t.tick()).toBe(1);
    expect(await t.tick()).toBe(2);
    t.die("x");
    t.failing(true);
    expect(await t.tick()).toBe(2);
    t.failing(false);
    expect(await t.tick()).toBe(3);
  });
});
