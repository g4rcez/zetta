import { describe, expect, test } from "bun:test";
import { createRateLimit } from "./limits";
import { reachOf } from "./reach";

describe("reachOf", () => {
  test("a public name or address can be opened from outside", () => {
    expect(reachOf("https://zetta.example.com")).toBe("public");
    expect(reachOf("https://203.0.113.9:3000")).toBe("public");
    expect(reachOf("https://[2001:db8::1]")).toBe("public");
  });
  test("this computer only", () => {
    expect(reachOf("http://localhost:3000")).toBe("loopback");
    expect(reachOf("http://127.0.0.1:3000")).toBe("loopback");
    expect(reachOf("http://app.localhost")).toBe("loopback");
  });
  test("a local network, a VPN, or a name that has no dot", () => {
    expect(reachOf("https://192.168.31.232:3000")).toBe("private");
    expect(reachOf("https://10.1.2.3")).toBe("private");
    expect(reachOf("https://172.20.0.5")).toBe("private");
    expect(reachOf("https://172.32.0.5")).toBe("public");
    expect(reachOf("https://100.101.102.103")).toBe("private");
    expect(reachOf("https://100.63.0.1")).toBe("public");
    expect(reachOf("https://[fd00::1]")).toBe("private");
    expect(reachOf("https://mac.local")).toBe("private");
    expect(reachOf("https://zetta")).toBe("private");
  });
  test("an address that is not one is read as private, the safe side", () => {
    expect(reachOf("not a url")).toBe("private");
  });
});

describe("createRateLimit", () => {
  test("lets max through in a window and refuses the rest", () => {
    const limit = createRateLimit({ max: 3, windowMs: 1000 });
    expect([1, 2, 3, 4].map(() => limit.hit("a", 0))).toEqual([true, true, true, false]);
    // Another key has its own count.
    expect(limit.hit("b", 0)).toBe(true);
  });
  test("lets requests through again once the window has passed", () => {
    const limit = createRateLimit({ max: 1, windowMs: 1000 });
    expect(limit.hit("a", 0)).toBe(true);
    expect(limit.hit("a", 500)).toBe(false);
    expect(limit.hit("a", 1001)).toBe(true);
  });
  test("idle keys are dropped", () => {
    const limit = createRateLimit({ max: 1, windowMs: 1000 });
    limit.hit("a", 0);
    limit.hit("b", 0);
    limit.hit("c", 5000);
    expect(limit.size()).toBe(1);
  });
});
