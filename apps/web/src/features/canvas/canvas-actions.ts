import type { CanvasNodeRow } from "@zetta/core/canvas";

/**
 * A wire that does something when it is drawn, besides being a line. The person is always asked first, and may draw just the line.
 *  - a plugin wired to a bot turns that plugin on for the bot;
 *  - a file wired to a memory item adds the file as evidence of that item (its text does not change);
 *  - a memory item wired to a bot asks what bots may do with the item (the setting is the item's, so it holds for every bot).
 * In either direction. Pure, so it is tested without a browser.
 */
export type WireAction =
  | { kind: "plugin-to-bot"; pluginId: string; botId: string; botName: string }
  | { kind: "artifact-to-memory"; artifactId: string; slug: string; title: string }
  | { kind: "memory-to-bot"; slug: string; title: string; botName: string };

const pair = (
  a: CanvasNodeRow,
  b: CanvasNodeRow,
  first: CanvasNodeRow["kind"],
  second: CanvasNodeRow["kind"],
) =>
  a.kind === first && b.kind === second
    ? [a, b]
    : a.kind === second && b.kind === first
      ? [b, a]
      : null;
const text = (row: CanvasNodeRow, key: string) =>
  typeof row.data[key] === "string" ? (row.data[key] as string) : "";

export function wireAction(from: CanvasNodeRow, to: CanvasNodeRow): WireAction | null {
  const pluginBot = pair(from, to, "plugin", "bot");
  if (pluginBot) {
    const [plugin, bot] = pluginBot as [CanvasNodeRow, CanvasNodeRow];
    return plugin.refId && bot.refId
      ? {
          kind: "plugin-to-bot",
          pluginId: plugin.refId,
          botId: bot.refId,
          botName: text(bot, "name"),
        }
      : null;
  }
  const fileMemory = pair(from, to, "artifact", "memory");
  if (fileMemory) {
    const [file, item] = fileMemory as [CanvasNodeRow, CanvasNodeRow];
    const slug = text(item, "slug");
    return file.refId && slug
      ? {
          kind: "artifact-to-memory",
          artifactId: file.refId,
          slug,
          title: text(item, "title") || slug,
        }
      : null;
  }
  const memoryBot = pair(from, to, "memory", "bot");
  if (memoryBot) {
    const [item, bot] = memoryBot as [CanvasNodeRow, CanvasNodeRow];
    const slug = text(item, "slug");
    return slug
      ? {
          kind: "memory-to-bot",
          slug,
          title: text(item, "title") || slug,
          botName: text(bot, "name"),
        }
      : null;
  }
  return null;
}
