import { expect, test } from "bun:test";

import { compileTarget } from "./build";

test("the program is built for the server's system, not for this computer's", () => {
  expect(compileTarget("x86_64\n")).toBe("bun-linux-x64");
  expect(compileTarget("aarch64")).toBe("bun-linux-arm64");
  expect(() => compileTarget("riscv64")).toThrow("x86_64 or aarch64");
});
