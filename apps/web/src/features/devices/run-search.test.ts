import { expect, test } from "bun:test";
import { parseRunSearch, withRunSearch } from "./run-search";

const DEVICE = "0192f0a0-1111-7000-8000-000000000001";

test("a place that is the server, or one of the person's computers, is kept", () => {
  expect(parseRunSearch({ on: "server" })).toEqual({ on: "server" });
  expect(parseRunSearch({ on: `device:${DEVICE}` })).toEqual({ on: `device:${DEVICE}` });
  expect(parseRunSearch({ on: `DEVICE:${DEVICE.toUpperCase()}` })).toEqual({
    on: `device:${DEVICE}`,
  });
});

test("anything else is dropped, so the page falls back to its default", () => {
  for (const on of [
    "",
    "elsewhere",
    "device:",
    "device:abc",
    `device:${DEVICE}x`,
    5,
    null,
    undefined,
    ["server"],
  ])
    expect(parseRunSearch({ on })).toEqual({});
  expect(parseRunSearch({})).toEqual({});
  expect(parseRunSearch({ other: "x" })).toEqual({});
});

test("changing the place keeps it valid, and undefined takes it out", () => {
  expect(withRunSearch({}, { on: "server" })).toEqual({ on: "server" });
  expect(withRunSearch({ on: "server" }, { on: undefined })).toEqual({});
  expect(withRunSearch({ on: "server" }, { on: "not valid" })).toEqual({});
});
