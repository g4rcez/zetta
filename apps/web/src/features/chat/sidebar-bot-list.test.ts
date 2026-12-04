import { expect, test } from "bun:test";

import { listSidebarBots } from "./sidebar-bot-list";

const bot = (id: string, kind = "specialist") => ({ id, kind, name: `Bot ${id}` });
const chief = bot("chief", "chief");
const ids = (r: { id: string }[]) => r.map((b) => b.id);

test("the chief is first, then the rest by latest chat", () => {
  const bots = [bot("a"), bot("b"), chief, bot("c")];
  const chats = [
    { botId: "a", updatedAt: "2026-01-01T00:00:00Z" },
    { botId: "c", updatedAt: "2026-03-01T00:00:00Z" },
    { botId: "b", updatedAt: "2026-02-01T00:00:00Z" },
  ];
  expect(ids(listSidebarBots(bots, chats, { order: [] }))).toEqual(["chief", "c", "b", "a"]);
});

test("bots the person placed come before the ones sorted by activity", () => {
  const bots = [bot("a"), bot("b"), bot("c")];
  const chats = [{ botId: "a", updatedAt: "2026-05-01T00:00:00Z" }];
  expect(ids(listSidebarBots(bots, chats, { order: ["c", "b"] }))).toEqual(["c", "b", "a"]);
});

test("a bot with no chat goes last and keeps the server order", () => {
  const bots = [bot("x"), bot("y"), bot("z")];
  const chats = [{ botId: "z", updatedAt: "2026-05-01T00:00:00Z" }];
  expect(ids(listSidebarBots(bots, chats, { order: [] }))).toEqual(["z", "x", "y"]);
});

test("every bot is listed", () => {
  const bots = Array.from({ length: 12 }, (_, i) => bot(`b${i}`));
  expect(listSidebarBots(bots, [], { order: [] })).toHaveLength(12);
});

test("a search lists every name match", () => {
  const bots = Array.from({ length: 12 }, (_, i) => bot(`b${i}`));
  const found = listSidebarBots(bots, [], { order: [], query: " BOT b1" });
  expect(ids(found)).toEqual(["b1", "b10", "b11"]);
});

test("pins go to the top, after the chief, in the order pinned, and hide nobody", () => {
  const bots = [bot("a"), bot("b"), chief, bot("c"), bot("d")];
  const chats = [{ botId: "d", updatedAt: "2026-03-01T00:00:00Z" }];
  const pinned = ["c", "b", "gone"];
  expect(ids(listSidebarBots(bots, chats, { order: [], pinned }))).toEqual([
    "chief",
    "c",
    "b",
    "d",
    "a",
  ]);
});

test("a search still finds every bot, pinned or not", () => {
  const bots = [chief, bot("a"), bot("b"), bot("c")];
  const found = listSidebarBots(bots, [], { order: [], pinned: ["a"], query: "bot b" });
  expect(ids(found)).toEqual(["b"]);
});
