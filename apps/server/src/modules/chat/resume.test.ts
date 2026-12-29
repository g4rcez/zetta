import { afterEach, beforeEach, expect, spyOn, test, type Mock } from "bun:test";

import { resumeRun } from "./resume";
import { TurnBusyError } from "./turns";

const RUN = {
  conversationId: "chat-1",
  ownerUserId: "ana",
  messageId: "message-1",
  sessionId: "session-1",
};
let log: Mock<typeof console.error>;
beforeEach(() => {
  log = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => log.mockRestore());

/** Resumes the run against a chat that answers each start as `start` says; gives the chats that were started. */
async function resume(start: (attempt: number) => void, activeLoop = false) {
  const started: string[] = [];
  let attempt = 0;
  await resumeRun(
    {
      loops: { active: async () => activeLoop } as never,
      chat: {
        startTurn: async (_actor: unknown, conversationId: string) => {
          start(++attempt);
          started.push(conversationId);
          return { follow: async function* () {} };
        },
      } as never,
      actorFor: async () => ({ userId: "ana" }) as never,
      retryMs: 0,
    },
    RUN as never,
  );
  return { started, attempts: attempt, logged: log.mock.calls.map(([line]) => line) };
}

test("a run that was cut off starts again, and nothing is logged", async () => {
  expect(await resume(() => {})).toEqual({ started: ["chat-1"], attempts: 1, logged: [] });
});

test("a run that cannot start is logged with its chat, without the error's own text", async () => {
  const result = await resume(() => {
    throw new TypeError("secret detail");
  });
  expect(result).toEqual({
    started: [],
    attempts: 1,
    logged: ["resume: failed conversation=chat-1 name=TypeError"],
  });
});

test("a busy chat is tried again until it is free", async () => {
  const result = await resume((attempt) => {
    if (attempt < 3) throw new TurnBusyError();
  });
  expect(result).toEqual({ started: ["chat-1"], attempts: 3, logged: [] });
});

test("a chat that stays busy is given up after 60 tries, and that is logged", async () => {
  const result = await resume(() => {
    throw new TurnBusyError();
  });
  expect(result).toEqual({
    started: [],
    attempts: 60,
    logged: ["resume: failed conversation=chat-1 the chat stayed busy"],
  });
});

test("a chat with an active loop is left to the loop", async () => {
  expect(await resume(() => {}, true)).toEqual({ started: [], attempts: 0, logged: [] });
});
