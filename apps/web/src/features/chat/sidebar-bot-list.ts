import { pinnedBots } from "./sidebar-pins";

type Pickable = { id: string; kind: string; name: string };
type Dated = { botId: string; updatedAt: string };

/** What the two functions below rank by, from the server's per-bot answer: the latest write of any chat of each bot. */
export const botActivity = (botChats: Readonly<Record<string, { activeAt: string }>>): Dated[] =>
  Object.entries(botChats).map(([botId, b]) => ({ botId, updatedAt: b.activeAt }));

/**
 * Every bot in the sidebar's own order: the chief, then the bots placed by hand (their saved order), then the rest by latest chat,
 * newest first; a bot with no chat comes last and keeps the server's order.
 */
export function rankBots<B extends Pickable>(
  bots: readonly B[],
  chats: readonly Dated[],
  order: readonly string[],
): B[] {
  const latest = new Map<string, string>();
  for (const c of chats) {
    const at = latest.get(c.botId);
    if (!at || c.updatedAt > at) latest.set(c.botId, c.updatedAt);
  }
  const placed = (b: B) => {
    const i = order.indexOf(b.id);
    return i < 0 ? Infinity : i;
  };
  const group = (b: B) => (b.kind === "chief" ? 0 : placed(b) < Infinity ? 1 : 2);
  // Array.sort is stable, so equal bots keep the order the server gave.
  return [...bots].sort((a, z) => {
    if (group(a) !== group(z)) return group(a) - group(z);
    if (group(a) === 1) return placed(a) - placed(z);
    return (latest.get(z.id) ?? "").localeCompare(latest.get(a.id) ?? "");
  });
}

/**
 * Every bot, as the sidebar lists them: the chief, then the bots the person pinned (in the order pinned), then the rest as `rankBots`
 * orders them. Nothing is left out; only a search (`query`, on the name) narrows the list.
 */
export function listSidebarBots<B extends Pickable>(
  bots: readonly B[],
  chats: readonly Dated[],
  {
    order,
    query = "",
    pinned = [],
  }: {
    order: readonly string[];
    query?: string;
    /** The bots the person pinned (`sidebarBots`). */
    pinned?: readonly string[];
  },
): B[] {
  const ranked = rankBots(bots, chats, order);
  const pins = pinnedBots(bots, pinned);
  const first = ranked.filter((b) => b.kind === "chief");
  const rest = ranked.filter((b) => b.kind !== "chief" && !pins.includes(b));
  const q = query.trim().toLowerCase();
  return [...first, ...pins, ...rest].filter((b) => b.name.toLowerCase().includes(q));
}
