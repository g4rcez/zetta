import { expect, test } from "bun:test";

import type { ChatEvent } from "./service";
import { runTurnWhenFree } from "./turn-when-free";
import { TurnBusyError } from "./turns";

const message = (status: string, content: string) =>
  ({ event: { type: "message", message: { status, content } } }) as { event: ChatEvent };
const done = { event: { type: "done" } } as { event: ChatEvent };
const turnOf = (...events: { event: ChatEvent }[]) => ({
  async *follow() {
    yield* events;
  },
});

test("gives the last saved reply of the turn", async () => {
  const saved = await runTurnWhenFree(
    async () => turnOf(message("running", ""), message("complete", "All done"), done),
    3,
    0,
  );
  expect(saved).toMatchObject({ status: "complete", content: "All done" });
});

test("a turn that saved no reply gives nothing", async () => {
  expect(await runTurnWhenFree(async () => turnOf(done), 3, 0)).toBeUndefined();
});

test("a busy chat is tried again until it is free", async () => {
  let tries = 0;
  const saved = await runTurnWhenFree(
    async () => {
      tries++;
      if (tries < 3) throw new TurnBusyError();
      return turnOf(message("complete", "At last"));
    },
    5,
    0,
  );
  expect(tries).toBe(3);
  expect(saved?.content).toBe("At last");
});

test("a chat that stays busy is given up after the last retry", async () => {
  let tries = 0;
  const work = runTurnWhenFree(
    async () => {
      tries++;
      throw new TurnBusyError();
    },
    2,
    0,
  );
  await expect(work).rejects.toBeInstanceOf(TurnBusyError);
  expect(tries).toBe(3);
});

test("any other failure is not tried again", async () => {
  let tries = 0;
  const work = runTurnWhenFree(
    async () => {
      tries++;
      throw new Error("no such chat");
    },
    5,
    0,
  );
  await expect(work).rejects.toThrow("no such chat");
  expect(tries).toBe(1);
});
