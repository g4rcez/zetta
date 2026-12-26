import { expect, test } from "bun:test";

import { turnScope } from "./turn-scope";

const CHAT = { id: "c1", kind: "chat" };
const turn = { conversation: CHAT, userMessageId: "m1", batch: [], hasFiles: false };

test("a message the person typed: their words count as consent, and nothing from outside is in play", () => {
  expect(turnScope({ ...turn, input: { content: "Send it to Ana" } })).toEqual({
    policy: "default",
    tainted: false,
    origin: { conversationId: "c1", messageId: "m1" },
    personText: "Send it to Ana",
    startedBy: "user_message",
    pluginTurn: "chat",
  });
});

test("messages that waited and are answered together: all of them are the person's words", () => {
  const scope = turnScope({
    ...turn,
    input: { content: "Second" },
    batch: [{ content: "First" }, { content: "Second" }],
  });
  expect(scope.personText).toBe("First\n\nSecond");
  expect(scope.startedBy).toBe("user_message");
});

test("a message with a file is tainted, and is still the person's own", () => {
  expect(turnScope({ ...turn, input: { content: "Read this" }, hasFiles: true })).toMatchObject({
    tainted: true,
    startedBy: "user_message",
    pluginTurn: "chat",
  });
});

test("a step of a goal loop: Zetta started it, and its prompt is not the person's words", () => {
  expect(
    turnScope({ ...turn, input: { content: "Step 2", loop: { id: "l1", prompt: "Go on" } } }),
  ).toMatchObject({
    tainted: false,
    loopId: "l1",
    personText: "",
    startedBy: "server",
    pluginTurn: "loop",
  });
});

test("a routine: its prompt was written long ago, so it is not consent given now", () => {
  expect(
    turnScope({
      ...turn,
      input: { content: "Write the report", history: "previous_turn", startedFrom: "routine" },
    }),
  ).toMatchObject({
    tainted: false,
    startedBy: "server",
    startedFrom: "routine",
    pluginTurn: "server",
  });
});

test("a routine started by an outside event is tainted and counts as outside", () => {
  expect(
    turnScope({
      ...turn,
      input: {
        content: "A form came in",
        history: "previous_turn",
        startedFrom: "trigger",
        untrusted: true,
      },
    }),
  ).toMatchObject({ tainted: true, startedBy: "server", pluginTurn: "outside_event" });
});

test("a memory job may write memory at once, and its source file counts as outside", () => {
  expect(
    turnScope({
      ...turn,
      hasFiles: true,
      input: { content: "Read the source", memoryJob: { sources: ["s1"] } },
    }),
  ).toMatchObject({
    tainted: true,
    memoryApply: { sources: ["s1"] },
    startedBy: "server",
    pluginTurn: "outside_event",
  });
});

test("words heard on a phone call are not consent; words said to the web app are", () => {
  const said = (voice: { callId: string; channel?: "phone" }) =>
    turnScope({ ...turn, input: { content: "Yes, do it", voice } }).startedBy;
  expect(said({ callId: "v1", channel: "phone" })).toBe("server");
  expect(said({ callId: "v1" })).toBe("user_message");
});

test("a request run again points at the message that asked for it", () => {
  expect(
    turnScope({
      ...turn,
      input: {
        content: "Again",
        retry: { prompt: "Again", requestId: "m0", shared: "nearby" },
      },
    }),
  ).toMatchObject({
    origin: { conversationId: "c1", messageId: "m0" },
    shared: "nearby",
    personText: "",
    startedBy: "server",
  });
});

test("an outside person's message: only the inbound rules, with none of the person's consent", () => {
  const input = {
    content: "Hi",
    external: {
      plugin: "telegram",
      chat: "42",
      chatName: "Rui",
      label: "Telegram",
      prompt: "Hi",
      eventIds: [],
    },
  } as unknown as Parameters<typeof turnScope>[0]["input"];
  expect(turnScope({ ...turn, conversation: { id: "c1", kind: "inbound" }, input })).toEqual({
    policy: "inbound",
    tainted: true,
    inbound: { plugin: "telegram", chat: "42", chatName: "Rui" },
    origin: { conversationId: "c1", messageId: "m1" },
    pluginTurn: "inbound",
  });
});

test("the owner writing in an inbound chat stays under the inbound rules", () => {
  expect(
    turnScope({
      ...turn,
      conversation: { id: "c1", kind: "inbound" },
      input: { content: "What did they want?" },
    }),
  ).toMatchObject({ policy: "inbound", tainted: true, pluginTurn: "inbound" });
});
