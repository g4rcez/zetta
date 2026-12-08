import type { CanvasNodeRow } from "@zetta/core/canvas";
import { describe, expect, test } from "bun:test";
import { wireAction } from "./canvas-actions";

const node = (kind: CanvasNodeRow["kind"], refId: string | null, data = {}) =>
  ({ id: `${kind}-1`, kind, refId, data }) as CanvasNodeRow;

describe("what drawing a wire can also do", () => {
  test("a plugin wired to a bot, in either direction, offers to turn the plugin on for that bot", () => {
    const plugin = node("plugin", "slack");
    const bot = node("bot", "bot-1", { name: "Ada" });
    const want = { kind: "plugin-to-bot", pluginId: "slack", botId: "bot-1", botName: "Ada" };
    expect(wireAction(plugin, bot)).toEqual(want as never);
    expect(wireAction(bot, plugin)).toEqual(want as never);
  });

  test("any other pair is only a line, and a node that points at nothing offers nothing", () => {
    expect(wireAction(node("note", null), node("chat", "c"))).toBeNull();
    expect(wireAction(node("bot", "b"), node("bot", "c"))).toBeNull();
    expect(wireAction(node("plugin", null), node("bot", "b"))).toBeNull();
  });
});

describe("the other wires that act", () => {
  const file = node("artifact", "file-1");
  const item = node("memory", "item-1", { slug: "billing", title: "Billing" });

  test("a file wired to a memory item offers to add it as evidence, in either direction", () => {
    const want = {
      kind: "artifact-to-memory",
      artifactId: "file-1",
      slug: "billing",
      title: "Billing",
    };
    expect(wireAction(file, item)).toEqual(want as never);
    expect(wireAction(item, file)).toEqual(want as never);
  });

  test("a memory item wired to a bot offers to set what bots may do with it", () => {
    const bot = node("bot", "b", { name: "Ada" });
    expect(wireAction(item, bot)).toEqual({
      kind: "memory-to-bot",
      slug: "billing",
      title: "Billing",
      botName: "Ada",
    } as never);
  });

  test("a memory node without a slug (an old one) offers nothing", () => {
    expect(wireAction(file, node("memory", "item-2", {}))).toBeNull();
    expect(wireAction(node("memory", "item-2", {}), node("bot", "b"))).toBeNull();
  });
});
