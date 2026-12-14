import { describe, expect, test } from "bun:test";
import {
  createRegistry,
  lastOpened,
  originsOf,
  sharesCookiesWith,
  type RegistryStore,
} from "./registry";

const memory = (initial: string | null = null) => {
  const state = { json: initial, origins: [] as string[], writes: 0 };
  const store: RegistryStore = {
    read: async () => state.json,
    write: async (json, origins) => {
      state.json = json;
      state.origins = origins;
      state.writes++;
    },
  };
  return { state, store };
};

const a = { webOrigin: "https://a.example.invalid", apiOrigin: "https://a.example.invalid" };

describe("the phone's server list", () => {
  test("adds a server, names it by its host and tells the native side its origins", async () => {
    const { state, store } = memory();
    const registry = await createRegistry(store);
    const entry = await registry.add({
      webOrigin: "https://zetta.example.invalid/x",
      apiOrigin: "https://api.example.invalid",
    });
    expect(entry).toMatchObject({ name: "zetta.example.invalid", kind: "remote" });
    expect(entry.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(state.origins).toEqual(["https://zetta.example.invalid", "https://api.example.invalid"]);
  });

  test("the same address twice is one server", async () => {
    const registry = await createRegistry(memory().store);
    const first = await registry.add(a);
    const again = await registry.add({ ...a, apiOrigin: "https://api.example.invalid" });
    expect(again.id).toBe(first.id);
    expect(registry.list()).toHaveLength(1);
    expect(registry.list()[0]!.apiOrigin).toBe("https://api.example.invalid");
  });

  test("refuses plain http, by add and from a stored list", async () => {
    const registry = await createRegistry(memory().store);
    expect(
      registry.add({ webOrigin: "http://a.example.invalid", apiOrigin: a.apiOrigin }),
    ).rejects.toThrow("NOT_SECURE");
    expect(
      registry.add({ webOrigin: "javascript:alert(1)", apiOrigin: a.apiOrigin }),
    ).rejects.toThrow("INVALID_SERVER");
    const stored = JSON.stringify({
      servers: [
        { id: "1", webOrigin: "http://a.example.invalid", apiOrigin: "http://a.example.invalid" },
        { id: "2", ...a },
        { id: "", ...a },
        "junk",
      ],
    });
    expect((await createRegistry(memory(stored).store)).list().map((s) => s.id)).toEqual(["2"]);
  });

  test("a list that cannot be read starts empty and is not written over", async () => {
    const { state, store } = memory("{not json");
    const registry = await createRegistry(store);
    expect(registry.list()).toEqual([]);
    expect(state.writes).toBe(0);
    expect(state.json).toBe("{not json");
  });

  test("survives a restart, remembers when it was opened, and removes", async () => {
    const { state, store } = memory();
    const registry = await createRegistry(store, () => new Date("2026-12-13T10:00:00Z"));
    const entry = await registry.add(a);
    await registry.touch(entry.id);
    const reopened = await createRegistry(memory(state.json).store);
    expect(reopened.get(entry.id)?.lastOpenedAt).toBe("2026-12-13T10:00:00.000Z");
    expect(reopened.findByOrigin("https://a.example.invalid/chat")?.id).toBe(entry.id);
    expect(await registry.remove(entry.id)).toBe(true);
    expect(await registry.remove(entry.id)).toBe(false);
    expect(state.origins).toEqual([]);
  });

  test("the server to go back to is the one opened last, and none before any was opened", async () => {
    let clock = "2026-12-13T10:00:00.000Z";
    const registry = await createRegistry(memory().store, () => new Date(clock));
    const one = await registry.add({
      webOrigin: "https://one.example.invalid",
      apiOrigin: "https://one.example.invalid",
    });
    const two = await registry.add({
      webOrigin: "https://two.example.invalid",
      apiOrigin: "https://two.example.invalid",
    });
    expect(lastOpened(registry.list())).toBeNull();
    await registry.touch(two.id);
    clock = "2026-12-13T11:00:00.000Z";
    await registry.touch(one.id);
    expect(lastOpened(registry.list())?.id).toBe(one.id);
    await registry.remove(one.id);
    expect(lastOpened(registry.list())?.id).toBe(two.id);
  });

  test("holds at most 50 servers", async () => {
    const registry = await createRegistry(memory().store);
    for (let i = 0; i < 50; i++)
      await registry.add({
        webOrigin: `https://s${i}.example.invalid`,
        apiOrigin: `https://s${i}.example.invalid`,
      });
    expect(registry.add(a)).rejects.toThrow("TOO_MANY");
  });

  test("two servers on one host share their sign-in, whatever the port", async () => {
    const registry = await createRegistry(memory().store);
    const one = await registry.add({
      webOrigin: "https://h.example.invalid",
      apiOrigin: "https://h.example.invalid",
    });
    const two = await registry.add({
      webOrigin: "https://h.example.invalid:8443",
      apiOrigin: "https://h.example.invalid:8443",
    });
    await registry.add(a);
    expect(sharesCookiesWith(registry.list(), one).map((s) => s.id)).toEqual([two.id]);
    expect(originsOf(registry.list())).toHaveLength(3);
  });
});
