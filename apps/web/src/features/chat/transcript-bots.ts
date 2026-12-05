/**
 * The bots a transcript names. A chat draws a bot wherever its id or name appears (authors, mention chips, tags in a reply, votes,
 * "seen by", cards), and no screen holds every bot: what the messages name is read by id, beside the first page of the list.
 */
import { legacyMentions } from "@zetta/core/mentions";
import { useMemo } from "react";

import type { Bot } from "./chat-client";
import { useBots, useBotsByName } from "./use-bots";

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** A mention token (`bot:<id>`), or a bot id inside the JSON of a card a reply carries. */
const IN_TEXT = new RegExp(`(?:bot:|[bB]otId"\\s*:\\s*")(${ID})`, "g");
const WHOLE = new RegExp(`^${ID}$`);
/** The fields of a message that hold bot ids: `botId`, `botIds`, `targetBotId`, `proposedByBotId`, `seenBy`. */
const BOT_FIELD = /bot_?ids?$|^seenBy$/i;
/** How many hand-typed names are looked up: they are rare, since the server stores a mention as a token. */
const NAMES = 20;

type Found = { ids: Set<string>; names: Set<string> };
/** Per message: a streaming reply makes a new list for every piece, and the saved messages in it are not read again. */
const read = new WeakMap<object, Found>();

function walk(value: unknown, field: string, found: Found) {
  if (typeof value === "string") {
    if (BOT_FIELD.test(field) && WHOLE.test(value)) found.ids.add(value);
    for (const match of value.matchAll(IN_TEXT)) found.ids.add(match[1]!);
    if (field === "content" && value.includes("@"))
      for (const m of legacyMentions(value)) if (m.sigil === "@") found.names.add(m.key);
    return;
  }
  if (Array.isArray(value)) return value.forEach((item) => walk(item, field, found));
  if (value && typeof value === "object")
    for (const [name, inner] of Object.entries(value)) walk(inner, name, found);
}

function inMessage(message: object) {
  let found = read.get(message);
  if (!found) {
    found = { ids: new Set(), names: new Set() };
    walk(message, "", found);
    read.set(message, found);
  }
  return found;
}

/** The bot ids anywhere in these messages, and the `@word`s of their texts that carry no id. */
export function referencedBots(messages: readonly object[]) {
  const all = messages.map(inMessage);
  return {
    ids: [...new Set(all.flatMap((found) => [...found.ids]))],
    names: [...new Set(all.flatMap((found) => [...found.names]))].slice(0, NAMES),
  };
}

const handleOf = (name: string) => name.replace(/\s+/g, "").toLowerCase();

/**
 * What a chat or room draws bots from: the first page of the list, every bot its messages name, and `keep` (the members, the open bot).
 * `messages` must keep its identity between renders while it holds the same messages.
 */
export function useTranscriptBots(
  messages: readonly object[],
  keep: readonly (string | null | undefined)[],
) {
  const found = useMemo(() => referencedBots(messages), [messages]);
  const known = useBots([...keep, ...found.ids]);
  const held = useMemo(() => new Set(known.bots.map((b) => handleOf(b.name))), [known.bots]);
  const named = useBotsByName(known.listed ? found.names.filter((name) => !held.has(name)) : []);
  const bots: Bot[] = useMemo(
    () =>
      named.length
        ? [...new Map([...known.bots, ...named].map((b) => [b.id, b])).values()]
        : known.bots,
    [known.bots, named],
  );
  const byId = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);
  return { bots, byId, listed: known.listed };
}
