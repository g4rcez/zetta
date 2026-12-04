import { describe, expect, test } from "bun:test";

import { CHAT_COMMANDS, COMMAND_NAMES, readCommand, splitPipes } from "./chat-commands";
import { mentionToken } from "./mentions";

const ID = "0198f0a0-0000-7000-8000-000000000001";

describe("readCommand", () => {
  test("every name has a definition", () => {
    expect(CHAT_COMMANDS.map((c) => c.name)).toEqual([...COMMAND_NAMES]);
  });

  test("the word and the rest", () => {
    expect(readCommand("  /task Review the PR  ")).toMatchObject({
      def: { name: "task" },
      rest: "Review the PR",
    });
    expect(readCommand("/TASKS")).toMatchObject({ def: { name: "tasks" }, rest: "" });
  });

  test("anything else is an ordinary message", () => {
    for (const text of [
      "task x",
      "/browse https://x.example",
      "/usr/bin/env",
      "/tasked",
      "a /task b",
    ])
      expect(readCommand(text)).toBeUndefined();
  });

  test("a bot named right after the word, by token or by name", () => {
    expect(readCommand(`/task ${mentionToken("bot", ID, "My Dev")} ship it`)).toMatchObject({
      bot: { id: ID, key: "mydev" },
      rest: "ship it",
    });
    expect(readCommand("/delegate @Zetta ship it")).toMatchObject({
      bot: { key: "zetta" },
      rest: "ship it",
    });
    // Later in the text it is part of the title.
    expect(readCommand("/task ask @Zetta")!.bot).toBeUndefined();
  });

  test("the web's own commands only alone", () => {
    expect(readCommand("/stop")).toMatchObject({ def: { runner: "client" } });
    expect(readCommand("/stop the server")).toBeUndefined();
  });

  test("pipes", () => {
    expect(splitPipes("Lunch? | Pizza || Sushi |")).toEqual(["Lunch?", "Pizza", "Sushi"]);
  });
});
