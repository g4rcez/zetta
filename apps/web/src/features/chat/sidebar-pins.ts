type Pickable = { id: string; kind: string };

/**
 * The bots a person pinned to the top of the sidebar, in the order they pinned them. The chief is never in the list (it is always first),
 * and a pin of a bot that is gone, or that this person can no longer see, is ignored.
 */
export function pinnedBots<B extends Pickable>(bots: readonly B[], pinned: readonly string[]): B[] {
  const byId = new Map(bots.map((b) => [b.id, b]));
  const out: B[] = [];
  for (const id of pinned) {
    const bot = byId.get(id);
    if (bot && bot.kind !== "chief" && !out.includes(bot)) out.push(bot);
  }
  return out;
}

/** The pins after pinning (`on`) or unpinning one bot: a new pin goes last, and a bot is never in the list twice. */
export function withPin(pinned: readonly string[], id: string, on: boolean): string[] {
  const rest = pinned.filter((x) => x !== id);
  return on ? [...rest, id] : rest;
}
