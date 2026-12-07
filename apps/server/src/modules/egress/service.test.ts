import { describe, expect, test } from "bun:test";
import { createEgressService } from "./service";
import type { EgressGateway, LeaseInput } from "./gateway";

function setup(
  o: {
    device?: { id: string; name: string };
    proxy?: string;
    botName?: string;
    enabled?: boolean;
  } = {},
) {
  const state = { device: o.device, enabled: o.enabled ?? true, contexts: 0 };
  const bound: { userId: string; botId: string; deviceId: string }[] = [];
  const used: string[] = [];
  const leases: LeaseInput[] = [];
  const gateway = {
    lease: async (input: LeaseInput) => (
      leases.push(input),
      { url: "http://lease:x@127.0.0.1:1", close() {} }
    ),
  } as unknown as EgressGateway;
  const picks: [string, string][] = [];
  const service = createEgressService({
    gateway,
    devices: { pickForEgress: async (u, b) => (picks.push([u, b]), state.device) },
    adminProxy: async () => o.proxy,
    botName: async () => o.botName,
    enabled: async () => state.enabled,
    recheckMs: 0,
    bindContext: () => (work) => (state.contexts++, work()),
    bindUse: (u) => (bound.push(u), () => void used.push(u.deviceId)),
  });
  return { service, leases, picks, bound, used, state };
}

describe("egress service", () => {
  test("a computer shared with the bot comes first, named by the bot", async () => {
    const t = setup({ device: { id: "d1", name: "Mac" }, proxy: "http://p:1", botName: "Ops" });
    const lease = await t.service.lease({ userId: "u1", botId: "b1", reach: "container" });
    expect(lease).toBeDefined();
    expect(t.picks).toEqual([["u1", "b1"]]);
    expect(t.leases[0]).toMatchObject({
      via: { kind: "device", deviceId: "d1" },
      bot: "Ops",
      botId: "b1",
      reach: "container",
    });
  });
  test("without a computer, the administrator's proxy", async () => {
    const t = setup({ proxy: "http://p:1" });
    await t.service.lease({ userId: "u1", botId: "b1" });
    expect(t.leases[0]!.via).toEqual({ kind: "proxy", url: "http://p:1" });
  });
  test("with neither there is nothing to lease", async () => {
    const t = setup();
    expect(await t.service.lease({ userId: "u1", botId: "b1" })).toBeUndefined();
    expect(t.leases).toEqual([]);
  });
  test("a plugin with no bot can only use the administrator's proxy", async () => {
    const t = setup({ device: { id: "d1", name: "Mac" } });
    expect(await t.service.lease({ userId: "u1" })).toBeUndefined();
    expect(t.picks).toEqual([]);
    const withProxy = setup({ proxy: "http://p:1" });
    await withProxy.service.lease({ userId: "u1" });
    expect(withProxy.leases[0]).toMatchObject({ bot: "a plugin", botId: "" });
  });
  test("the record of use is bound when the lease is made, and runs only when the lease calls it", async () => {
    const t = setup({ device: { id: "d1", name: "Mac" } });
    await t.service.lease({ userId: "u1", botId: "b1" });
    expect(t.bound).toEqual([{ userId: "u1", botId: "b1", deviceId: "d1" }]);
    expect(t.used).toEqual([]);
    t.leases[0]!.onUse!();
    expect(t.used).toEqual(["d1"]);
  });
  test("a proxy lease has nothing to record", async () => {
    const t = setup({ proxy: "http://p:1" });
    await t.service.lease({ userId: "u1", botId: "b1" });
    expect(t.bound).toEqual([]);
    expect(t.leases[0]!.onUse).toBeUndefined();
  });

  test("switched off by the administrator: no lease, no browser route, and nobody is asked", async () => {
    const t = setup({ device: { id: "d1", name: "Mac" }, proxy: "http://p:1", enabled: false });
    expect(await t.service.lease({ userId: "u1", botId: "b1" })).toBeUndefined();
    expect(await t.service.opener({ userId: "u1", botId: "b1" })).toBeUndefined();
    expect(t.picks).toEqual([]);
    expect(t.leases).toEqual([]);
  });

  test("a lease asks again before each connection: it stops when the share is taken away, the computer changes, or the switch goes off", async () => {
    const t = setup({ device: { id: "d1", name: "Mac" } });
    await t.service.lease({ userId: "u1", botId: "b1" });
    const allowed = t.leases[0]!.stillAllowed!;
    expect(await allowed()).toBe(true);
    // The share is taken away (the person's computer is no longer offered to this bot).
    t.state.device = undefined;
    expect(await allowed()).toBe(false);
    // A different computer is not this lease's computer.
    t.state.device = { id: "d2", name: "Other" };
    expect(await allowed()).toBe(false);
    t.state.device = { id: "d1", name: "Mac" };
    expect(await allowed()).toBe(true);
    t.state.enabled = false;
    expect(await allowed()).toBe(false);
  });

  test("the later checks run in the workspace of the run that asked for the lease, not in the listener's own", async () => {
    const t = setup({ device: { id: "d1", name: "Mac" } });
    await t.service.lease({ userId: "u1", botId: "b1" });
    const before = t.state.contexts;
    await t.leases[0]!.stillAllowed!();
    expect(t.state.contexts).toBe(before + 1);
  });

  test("an answer is kept for a few seconds, so a page that opens dozens of connections asks once", async () => {
    const picks: number[] = [];
    let input: LeaseInput | undefined;
    const service = createEgressService({
      gateway: {
        lease: async (i: LeaseInput) => ((input = i), { url: "x", close() {} }),
      } as unknown as EgressGateway,
      devices: { pickForEgress: async () => (picks.push(1), { id: "d1", name: "Mac" }) },
    });
    await service.lease({ userId: "u1", botId: "b1" });
    picks.length = 0;
    for (let i = 0; i < 20; i++) await input!.stillAllowed!();
    expect(picks.length).toBe(1);
  });
});
