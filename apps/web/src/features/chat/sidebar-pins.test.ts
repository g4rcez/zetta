import { expect, test } from "bun:test";

import { pinnedBots, withPin } from "./sidebar-pins";

const bot = (id: string, kind = "specialist") => ({ id, kind, name: id });
const chief = bot("chief", "chief");
const [a, b, c, d] = ["a", "b", "c", "d"].map((id) => bot(id));
const all = [chief, a!, b!, c!, d!];

test("pinned bots come back in the order they were pinned, not the server's", () => {
  expect(pinnedBots(all, ["c", "a"]).map((x) => x.id)).toEqual(["c", "a"]);
});

test("the chief is never a pin, a missing bot is ignored, and a repeat counts once", () => {
  expect(pinnedBots(all, ["chief", "gone", "b", "b"]).map((x) => x.id)).toEqual(["b"]);
});

test("pinning puts a bot last, unpinning removes it, and nobody is listed twice", () => {
  expect(withPin(["a", "b"], "c", true)).toEqual(["a", "b", "c"]);
  expect(withPin(["a", "b", "c"], "a", true)).toEqual(["b", "c", "a"]);
  expect(withPin(["a", "b"], "a", false)).toEqual(["b"]);
  expect(withPin(["a"], "z", false)).toEqual(["a"]);
});
