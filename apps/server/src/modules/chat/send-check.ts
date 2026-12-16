/**
 * Before a bot sends or saves something meant for other people, the specific facts in it are checked against what the bot read in this
 * conversation. It is a comparison of text, never a model call. Four things are checked:
 *
 *   links and identifiers   a URL in the text, a thread or record id in an argument named for one
 *   addresses               e-mail addresses and phone numbers, in the text and in the recipient arguments
 *   quotes                  text in quotation marks attributed to a named person
 *   amounts                 money on a line that names a record (an invoice, an order, `#123`)
 *
 * A fact is supported when it appears in a source: a tool or plugin result of this conversation, a message that is not the bot's own,
 * the prompt of the turn (which holds attached files), the bot's instructions and identity, and the person's own name and address. What
 * the bot wrote itself is not a source: its replies, the arguments of its calls, files it wrote and then read back.
 *
 * A step with an unsupported fact is held: nothing runs, no approval card is raised, and the bot is told which items to read back or
 * take out. The same step with the same items a second time is held again and the person gets one card: send anyway, or drop it.
 *
 * What the bot read is not stored. Each conversation and bot has a bounded list of salted hashes of the facts found in the sources, in
 * the database (`send_check_fact`): read once when a turn starts, appended in batches while it runs, the newest kept past the cap, gone
 * with the conversation. A restart or another server process sees the same list. The check runs only when the list is known to be
 * whole: the bot's first turn in the conversation came after the list existed, and every turn ran on an engine that shows its tool
 * results (Claude Code, an AG-UI agent that sends each tool result). Zetta's own tool results count for every engine. In every other
 * case the step passes; an engine that prints only text (Codex, Pi, Hermes and the rest) is never checked, because what it read with
 * its own tools is never seen.
 */
import { SEND_FIELDS } from "@zetta/core/action-kinds";
import type { SettingKey } from "@zetta/core/settings";
import { uuidv7 } from "@zetta/core/uuid";
import type { Database } from "@zetta/db";
import { and, desc, eq, isNotNull, ne, or, sql } from "@zetta/db/query";
import { user } from "@zetta/db/schema/auth";
import { message } from "@zetta/db/schema/chat";
import {
  SEND_CHECK_FACTS_BYTES_MAX,
  SEND_CHECK_HASH_BYTES,
  sendCheckFact,
} from "@zetta/db/schema/send-check";
import { raiseAttention } from "../features/attention";
import { audit, auditToolDetail } from "../features/audit";
import { getPlugin } from "../integrations/plugins/registry";
import { pluginToolEffect } from "../integrations/tool-search";
import { readSetting, type SettingsReader } from "../settings/service";
import { callActionKind } from "./ask-first";
import { bindEngineSink, type EngineResult } from "./send-check-sink";

/** The setting that turns the check off (see @zetta/core/settings). */
export const SEND_CHECK_SETTING = "sendSourceCheck" satisfies SettingKey;

// ---------------------------------------------------------------------------------------------------------------------------------
// Facts: what is read out of a text, and the keys two texts are compared by.
// ---------------------------------------------------------------------------------------------------------------------------------

export type FactKind = "link" | "id" | "email" | "phone" | "quote" | "amount";
export const FACT_LABEL: Record<FactKind, string> = {
  link: "link",
  id: "identifier",
  email: "e-mail address",
  phone: "phone number",
  quote: "quote",
  amount: "amount",
};
/**
 * One fact of an outgoing text. `keys` are the forms a source may hold it in; `need` is how many of them a source must hold (a quote is
 * compared by its runs of three words, and most of them must be there). `fallback` keys support it on their own (a bare site address is
 * supported by any page of that site).
 */
export type Fact = {
  kind: FactKind;
  /** As the bot wrote it, cut for display. */
  shown: string;
  /** The normal form, for telling two facts apart. */
  norm: string;
  keys: string[];
  need: number;
  fallback?: string[];
};

const SHOWN_MAX = 200;
const cut = (s: string, n = SHOWN_MAX) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Lower case, accents dropped, compatibility forms folded (a full-width digit is a digit). */
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();

const TRACKING =
  /^(utm_|mc_|pk_|hsa_|ga_)|^(fbclid|gclid|dclid|msclkid|yclid|igshid|mkt_tok|ref_src|_hsenc|_hsmi|si)$/i;
const OUT_LINK = /\b(?:https?:\/\/|www\.)[^\s<>"'`\\]+/gi;
/** In a source a site may be written without `https://`, so any dotted name that ends in letters is read as one. */
const SOURCE_LINK =
  /(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,20}[a-z]{2,24}(?::\d+)?(?:\/[^\s<>"'`\\]*)?/gi;

/** The normal form of a link: no scheme, no `www.`, no trailing slash, no fragment, no tracking parameters, the rest sorted. */
export function linkKey(
  raw: string,
): { key: string; bare: string; host: string; root: boolean } | undefined {
  let s = raw.trim().replace(/&amp;/g, "&");
  // Punctuation of the sentence around it, and the bracket of a Markdown link.
  for (;;) {
    const last = s.at(-1) ?? "";
    if (/[.,;:!?'"»”’>\]}*_]/.test(last)) s = s.slice(0, -1);
    else if (last === ")" && s.split("(").length < s.split(")").length) s = s.slice(0, -1);
    else break;
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return undefined;
  }
  const host = u.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/\.$/, "");
  if (!host.includes(".")) return undefined;
  const port = u.port && u.port !== "80" && u.port !== "443" ? `:${u.port}` : "";
  let path = u.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Kept as written.
  }
  path = path.replace(/\/+$/, "").toLowerCase();
  const query = [...u.searchParams]
    .filter(([k]) => !TRACKING.test(k))
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("&");
  const bare = `${host}${port}${path}`;
  return { key: query ? `${bare}?${query}` : bare, bare, host, root: !path && !query };
}

const EMAIL = /[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,10}/gi;
/** A chat address of a messaging service is a phone number with a suffix (`5511900000000@c.us`). */
const CHAT_ADDRESS = /^(\d{8,15})@[a-z0-9.-]+$/i;
const HAS_EMAIL = /[a-z0-9._%+-]{1,64}@[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}/i;
const emailKey = (raw: string) => raw.toLowerCase().replace(/\.+$/, "");

/** Phone numbers are compared by their last eight digits: the country and area codes are written in too many ways. */
const phoneKey = (digits: string) => digits.slice(-8);
const OUT_PHONE = /(?<![\w@.,])\+?\(?\d[\d ().-]{6,}\d(?![\w@])/g;
const SOURCE_PHONE = /\+?\(?\d[\d ().-]{5,}\d/g;
/** A date, an address of a computer or a number with thousands separators is not a phone number. */
const NOT_A_PHONE = [
  /^\d{4}-\d{2}-\d{2}/,
  /^\d{1,2}[.-]\d{1,2}[.-]\d{2,4}$/,
  /^\d{1,3}(?:\.\d{1,3}){3}$/,
  /^\d{1,3}(?:\.\d{3})+$/,
  /^\d+\.\d+$/,
];
function outPhone(raw: string): string | undefined {
  const text = raw.trim();
  const digits = text.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return undefined;
  if (NOT_A_PHONE.some((re) => re.test(text))) return undefined;
  // Without a `+`, a run of digits is a phone number only when it is written like one.
  if (!text.startsWith("+") && (digits.length < 10 || !/[ ().-]/.test(text))) return undefined;
  return digits;
}

const QUOTED = `["“«]([^"“”«»\\n]{8,600})["”»]`;
const NAME = `(\\p{Lu}[\\p{L}\\p{M}'’.-]*(?:\\s+(?:d[aeo]s?\\s+)?\\p{Lu}[\\p{L}\\p{M}'’.-]*){0,3})`;
const SAID =
  "(?:said|says|wrote|writes|told|stated|states|replied|confirmed|mentioned|noted|added|asked|answered|explained|commented|disse|diz|escreveu|afirmou|respondeu|confirmou|falou|comentou|perguntou|informou|explicou|mencionou)";
const ACCORDING =
  "(?:[Aa]ccording to|[Aa]s per|[Ii]n the words of|[Qq]uoting|[Ss]egundo|[Dd]e acordo com|[Cc]onforme|[Nn]as palavras de)";
const BETWEEN = `[^"“«\\n.!?]{0,40}?[:,]?\\s*`;
/** Each pattern says which group is the name and which the quote. */
const QUOTE_PATTERNS: { re: RegExp; name: number; quote: number }[] = [
  { re: new RegExp(`${NAME}\\s+${SAID}\\b${BETWEEN}${QUOTED}`, "gu"), name: 1, quote: 2 },
  { re: new RegExp(`${ACCORDING}\\s+${NAME}${BETWEEN}${QUOTED}`, "gu"), name: 1, quote: 2 },
  { re: new RegExp(`${QUOTED},?\\s+${SAID}\\s+${NAME}`, "gu"), name: 2, quote: 1 },
  { re: new RegExp(`${QUOTED},?\\s+${NAME}\\s+${SAID}(?![\\p{L}])`, "gu"), name: 2, quote: 1 },
  { re: new RegExp(`${QUOTED}\\s*[-–—]\\s*${NAME}`, "gu"), name: 2, quote: 1 },
  { re: new RegExp(`^[ \\t]*(?:[-*>][ \\t]*)?${NAME}:[ \\t]*${QUOTED}`, "gmu"), name: 1, quote: 2 },
];
/** "She said", "The report said": not a named person. */
const NOT_A_NAME = new Set(
  "i we you he she they it the this that these those our my your his her their a an eu nos voce voces ele ela eles elas o os as um uma este esta esse essa isso isto meu minha seu sua".split(
    " ",
  ),
);
const wordsOf = (text: string) => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];
const SHINGLE = 3;
/** Share of a quote's three-word runs a source must hold: a fixed typo or a dropped word does not make a quote invented. */
const QUOTE_SHARE = 0.7;
const shingles = (words: readonly string[]) => {
  const out: string[] = [];
  for (let i = 0; i + SHINGLE <= words.length; i++)
    out.push(`q:${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  return out;
};

const CURRENCY_BEFORE = "(?:R\\$|US\\$|\\$|€|£|¥|\\b(?:BRL|USD|EUR|GBP)\\b)";
const CURRENCY_AFTER = "(?:\\b(?:BRL|USD|EUR|GBP|reais|real|dollars?|dolares|dólares|euros?)\\b|€)";
const NUMBER = "\\d{1,3}(?:[.,]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?";
const MONEY = new RegExp(
  `${CURRENCY_BEFORE}\\s?(${NUMBER})|(?<![\\d.,])(${NUMBER})\\s?${CURRENCY_AFTER}`,
  "giu",
);
/** A line that names a record: a kind of record, or a number written as `#123`. */
const RECORD =
  /#\s?[\w-]*\d|\b(?:invoice|order|bill|receipt|quote|estimate|contract|ticket|deal|payment|transaction|subscription|purchase|booking|reservation|fatura|pedido|nota fiscal|nf-?e?|boleto|recibo|orçamento|orcamento|contrato|cobrança|cobranca|pagamento|transação|transacao|assinatura|proposta|reserva)\b/iu;
/** A number the bot worked out is not looked for in the sources. */
const COMPUTED =
  /\b(?:total|subtotal|sum|average|avg|mean|median|estimated?|approximately|approx|about|around|roughly|combined|altogether|remaining|difference|discount|minus|plus|per|each|soma|média|media|estimad[oa]|aproximadamente|cerca de|em torno de|restante|diferença|diferenca|desconto|saldo|cada|por)\b|[%≈~]/iu;
/** `1.500,00`, `1,500.00` and `1500` are the same amount: the value in hundredths. */
export function cents(raw: string): string | undefined {
  const m = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(raw.trim());
  if (!m) return undefined;
  const whole = (m[1] ?? "").replace(/[.,\s]/g, "");
  if (!/^\d{1,13}$/.test(whole)) return undefined;
  return String(BigInt(whole) * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0"));
}

/** An argument that names a record or a thread (`thread_id`, `messageId`, `in_reply_to`). */
const ID_ARG =
  /(?:^|[_-])ids?$|[a-z]Ids?$|^(?:thread|thread_ts|ts|in_reply_to|inReplyTo|references|parent)$/;
/** An argument that says who gets it. */
const TO_ARGS: ReadonlySet<string> = new Set([
  ...SEND_FIELDS.to,
  ...SEND_FIELDS.cc,
  ...SEND_FIELDS.bcc,
  "attendees",
  "invitees",
  "guests",
  "emails",
  "email",
  "participants",
]);
/** Arguments that say whose account the call runs on: the bot's configured identity, never checked. */
const OWN_ARGS: ReadonlySet<string> = new Set([
  "from",
  "sender",
  "account",
  "mailbox",
  "reply_to",
  "replyTo",
  "config",
]);
const idChunks = (value: string) =>
  (value.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((c) => c.length >= 4 && /\d/.test(c));

const TEXT_MAX = 200_000;

/** The facts of a free text the bot wrote: links, addresses, attributed quotes and amounts on a line that names a record. */
export function factsOfText(input: string): Fact[] {
  const text = input.slice(0, TEXT_MAX);
  const out: Fact[] = [];
  for (const m of text.matchAll(OUT_LINK)) {
    const k = linkKey(m[0]);
    if (!k) continue;
    out.push({
      kind: "link",
      shown: cut(m[0]),
      norm: k.key,
      keys: [`u:${k.key}`],
      need: 1,
      ...(k.root ? { fallback: [`h:${k.host}`] } : {}),
    });
  }
  // An address inside a link (a `?email=` parameter) belongs to the link.
  const plain = text.replace(OUT_LINK, " ");
  for (const m of plain.matchAll(EMAIL)) {
    const chat = CHAT_ADDRESS.exec(m[0]);
    if (chat) out.push(phoneFact(m[0], chat[1]!));
    else
      out.push({
        kind: "email",
        shown: cut(m[0]),
        norm: emailKey(m[0]),
        keys: [`e:${emailKey(m[0])}`],
        need: 1,
      });
  }
  // A figure after a currency sign is an amount, however it is spaced.
  const noMoney = plain.replace(EMAIL, " ").replace(MONEY, " ");
  for (const m of noMoney.matchAll(OUT_PHONE)) {
    const digits = outPhone(m[0]);
    if (digits) out.push(phoneFact(m[0].trim(), digits));
  }
  for (const p of QUOTE_PATTERNS)
    for (const m of text.matchAll(p.re)) {
      const name = m[p.name] ?? "";
      const quote = m[p.quote] ?? "";
      if (NOT_A_NAME.has(fold(name.split(/\s+/)[0] ?? ""))) continue;
      const keys = shingles(wordsOf(quote));
      if (!keys.length) continue;
      out.push({
        kind: "quote",
        shown: cut(`${name}: "${quote}"`),
        norm: wordsOf(quote).join(" "),
        keys,
        need: Math.ceil(keys.length * QUOTE_SHARE),
      });
    }
  for (const line of plain.split(/\n/)) {
    if (!RECORD.test(line) || COMPUTED.test(line)) continue;
    for (const m of line.matchAll(MONEY)) {
      const value = cents(m[1] ?? m[2] ?? "");
      if (value)
        out.push({
          kind: "amount",
          shown: cut(m[0].trim()),
          norm: value,
          keys: [`n:${value}`],
          need: 1,
        });
    }
  }
  return dedupe(out);
}

const phoneFact = (shown: string, digits: string): Fact => ({
  kind: "phone",
  shown: cut(shown),
  norm: phoneKey(digits),
  keys: [`p:${phoneKey(digits)}`],
  need: 1,
});

const dedupe = (facts: readonly Fact[]) => {
  const seen = new Set<string>();
  return facts.filter((f) => {
    const id = `${f.kind}:${f.norm}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
};

/** The facts of the arguments of a call: every text in them, plus what the names of the arguments say (who gets it, which record). */
export function factsOfArgs(args: unknown): Fact[] {
  const out: Fact[] = [];
  const walk = (value: unknown, key: string, depth: number) => {
    if (depth > 8 || value === null || value === undefined) return;
    if (Array.isArray(value)) {
      for (const v of value.slice(0, 200)) walk(v, key, depth + 1);
      return;
    }
    if (typeof value === "object") {
      for (const [k, v] of Object.entries(value)) if (!OWN_ARGS.has(k)) walk(v, k, depth + 1);
      return;
    }
    if (typeof value !== "string" && typeof value !== "number") return;
    const text = String(value);
    if (TO_ARGS.has(key)) {
      const chat = CHAT_ADDRESS.exec(text.trim());
      // A number alone in a recipient argument is a phone number or a chat id, whatever its shape.
      if (chat) out.push(phoneFact(text.trim(), chat[1]!));
      else if (/^\+?\d{8,15}$/.test(text.trim()))
        out.push(phoneFact(text.trim(), text.replace(/\D/g, "")));
      else out.push(...factsOfText(text));
      return;
    }
    if (ID_ARG.test(key)) {
      const chunks = idChunks(text);
      // A link or an address in an id argument is checked as what it is.
      if (/^https?:\/\//i.test(text) || HAS_EMAIL.test(text)) out.push(...factsOfText(text));
      else if (chunks.length && text.length <= 200)
        out.push({
          kind: "id",
          shown: cut(`${key} ${text}`),
          norm: chunks.join(" "),
          keys: chunks.map((c) => `t:${c}`),
          need: chunks.length,
        });
      return;
    }
    if (typeof value === "string") out.push(...factsOfText(text));
  };
  walk(args, "", 0);
  return dedupe(out);
}

/** Every key a source text supports. One text can be large: it is read once and only its keys are kept. */
export function keysOfSource(input: string): Set<string> {
  // A tool result is often JSON: its slashes are escaped and its ampersands may be entities.
  const text = input.slice(0, 400_000).replace(/\\\//g, "/").replace(/&amp;/g, "&");
  const keys = new Set<string>();
  for (const m of text.matchAll(SOURCE_LINK)) {
    const k = linkKey(m[0]);
    if (!k) continue;
    keys.add(`u:${k.key}`).add(`u:${k.bare}`).add(`h:${k.host}`);
  }
  for (const m of text.matchAll(EMAIL)) keys.add(`e:${emailKey(m[0])}`);
  for (const m of text.matchAll(SOURCE_PHONE)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 8) keys.add(`p:${phoneKey(digits)}`);
    // Two numbers side by side are also read one by one.
    for (const part of m[0].split(" ")) {
      const d = part.replace(/\D/g, "");
      if (d.length >= 8) keys.add(`p:${phoneKey(d)}`);
    }
  }
  for (const m of text.matchAll(/\d[\d.,]{0,17}\d|\d/g)) {
    const value = cents(m[0].replace(/[.,]+$/, ""));
    if (value) keys.add(`n:${value}`);
    // A whole number may already be in hundredths (`amount_cents`).
    if (/^\d{3,15}$/.test(m[0])) keys.add(`n:${m[0].replace(/^0+(?=\d)/, "")}`);
  }
  for (const m of text.toLowerCase().matchAll(/[a-z0-9]{4,}/g))
    if (/\d/.test(m[0])) keys.add(`t:${m[0]}`);
  for (const key of shingles(wordsOf(text))) keys.add(key);
  return keys;
}

/** The facts no source supports. `has` says whether a key is in the sources. */
export function unsupported(facts: readonly Fact[], has: (key: string) => boolean): Fact[] {
  return facts.filter((f) => {
    if (f.fallback?.some(has)) return false;
    let found = 0;
    for (const key of f.keys) if (has(key) && ++found >= f.need) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Which calls are checked.
// ---------------------------------------------------------------------------------------------------------------------------------

type Call = { kind: string; args?: unknown };
const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
/** A tool with no declared effect that starts with one of these saves something. */
const SAVE_VERBS = new Set(
  "create update write add append insert edit draft save upload schedule book set put patch comment".split(
    " ",
  ),
);
const firstWord = (tool: string) =>
  tool
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .find(Boolean) ?? "";

/**
 * Whether a call puts something in front of other people or saves it where they read it. Only plugin and MCP calls do: a send, a share
 * (an invitation) and a publication as the shared classifier names them, and any other call that writes (a document, a page, a draft).
 * Deleting, paying and credentials have their own cards and carry no text to check.
 */
export function outgoingKind(
  c: Call,
  effectOf: (
    plugin: string,
    tool: string,
  ) => "read" | "write" | "send" | undefined = pluginToolEffect,
): "send" | "share" | "post" | "write" | undefined {
  if (c.kind !== "plugin" && c.kind !== "mcp") return undefined;
  const a = record(c.args);
  if (typeof a.tool !== "string") return undefined;
  const kind = callActionKind(c, effectOf);
  if (kind === "send" || kind === "share" || kind === "post") return kind;
  if (kind) return undefined;
  const effect = c.kind === "plugin" ? effectOf(String(a.plugin ?? ""), a.tool) : undefined;
  if (effect === "read") return undefined;
  if (effect === "write" || effect === "send") return "write";
  return SAVE_VERBS.has(firstWord(a.tool)) ? "write" : undefined;
}

const targetOf = (c: Call) => {
  const a = record(c.args);
  return `${String(a.plugin ?? a.server ?? "")}.${String(a.tool ?? "")}`;
};

// ---------------------------------------------------------------------------------------------------------------------------------
// What a conversation's sources hold: salted hashes of their keys, kept in the database per conversation and bot.
// ---------------------------------------------------------------------------------------------------------------------------------

const HASH_MASK = (1n << BigInt(SEND_CHECK_HASH_BYTES * 8)) - 1n;
/** The stored form of a key: 48 bits of xxHash64 seeded with the row's salt. Stable across processes and Bun versions (a spec). */
export const factHash = (key: string, salt: bigint) =>
  Number(Bun.hash.xxHash64(key, salt) & HASH_MASK);

/** One conversation and bot, as a turn finds it. `hashes` oldest first. */
export type FactRow = {
  salt: bigint;
  hashes: readonly number[];
  coverage: "whole" | "partial";
  lastTurn: "reported" | "unreported";
};
/** What a turn writes back: hashes to append, and the states that changed. */
export type FactWrite = {
  add: readonly number[];
  coverage?: "partial" | undefined;
  lastTurn?: "reported" | "unreported" | undefined;
};
/** Where the facts live. The database one is the real one; the memory one is for tests of the check alone. */
export type FactStore = {
  /** The row of this conversation and bot, made on the first turn. */
  open(conversationId: string, botId: string): Promise<FactRow>;
  write(conversationId: string, botId: string, w: FactWrite): Promise<void>;
};
/** Hashes past the cap: the newest are kept. */
export const FACTS_MAX = SEND_CHECK_FACTS_BYTES_MAX / SEND_CHECK_HASH_BYTES;

const saltBytes = () => Buffer.from(crypto.getRandomValues(new Uint8Array(8)));
const packHashes = (hashes: readonly number[]) => {
  const buf = Buffer.alloc(hashes.length * SEND_CHECK_HASH_BYTES);
  hashes.forEach((h, i) => buf.writeUIntBE(h, i * SEND_CHECK_HASH_BYTES, SEND_CHECK_HASH_BYTES));
  return buf;
};
const unpackHashes = (buf: Buffer) => {
  const out: number[] = [];
  for (let i = 0; i + SEND_CHECK_HASH_BYTES <= buf.length; i += SEND_CHECK_HASH_BYTES)
    out.push(buf.readUIntBE(i, SEND_CHECK_HASH_BYTES));
  return out;
};

/**
 * The facts in the database. The first turn of a bot in a conversation makes its row, and that is where a conversation from before
 * the table is told apart: if the bot already has a finished reply there when its row is made, something it read was never kept, so
 * the row starts `partial` and the conversation is never checked. A row made at a bot's first turn starts `whole`.
 */
export function createFactStore(db: Database): FactStore {
  const read = async (conversationId: string, botId: string) =>
    (
      await db
        .select({
          salt: sendCheckFact.salt,
          hashes: sendCheckFact.hashes,
          coverage: sendCheckFact.coverage,
          lastTurn: sendCheckFact.lastTurn,
        })
        .from(sendCheckFact)
        .where(
          and(eq(sendCheckFact.conversationId, conversationId), eq(sendCheckFact.botId, botId)),
        )
        .limit(1)
    )[0];
  return {
    async open(conversationId, botId) {
      let row = await read(conversationId, botId);
      if (!row) {
        const earlier = db
          .select({ id: message.id })
          .from(message)
          .where(
            and(
              eq(message.conversationId, conversationId),
              eq(message.role, "assistant"),
              eq(message.botId, botId),
              ne(message.status, "running"),
            ),
          )
          .limit(1);
        await db
          .insert(sendCheckFact)
          .values({
            conversationId,
            botId,
            salt: saltBytes(),
            coverage: sql`case when exists (${earlier}) then 'partial' else 'whole' end`,
          })
          .onConflictDoNothing();
        // Another process may have made it first: its salt is the one.
        row = await read(conversationId, botId);
      }
      if (!row) throw new Error("send check: no facts row");
      return {
        salt: Buffer.from(row.salt).readBigUInt64BE(0),
        hashes: unpackHashes(Buffer.from(row.hashes)),
        coverage: row.coverage,
        lastTurn: row.lastTurn,
      };
    },
    async write(conversationId, botId, w) {
      const add = packHashes(w.add.slice(-FACTS_MAX));
      await db
        .update(sendCheckFact)
        .set({
          ...(add.length
            ? {
                // Appended, then cut from the front to the cap: the newest stay. Both lengths are whole hashes, so the cut is too.
                hashes: sql`substring(${sendCheckFact.hashes} || ${add}::bytea from greatest(1, octet_length(${sendCheckFact.hashes}) + ${add.length}::int - ${SEND_CHECK_FACTS_BYTES_MAX}::int + 1))`,
              }
            : {}),
          ...(w.coverage ? { coverage: w.coverage } : {}),
          ...(w.lastTurn ? { lastTurn: w.lastTurn } : {}),
          updatedAt: new Date(),
        })
        .where(
          and(eq(sendCheckFact.conversationId, conversationId), eq(sendCheckFact.botId, botId)),
        );
    },
  };
}

/** The same rules in memory: a test of the check alone, and what a restart would look like (a new check on the same store). */
export function memoryFactStore(
  earlierReply: (conversationId: string, botId: string) => boolean = () => false,
): FactStore {
  const rows = new Map<string, FactRow & { hashes: number[] }>();
  return {
    async open(conversationId, botId) {
      const id = `${conversationId}:${botId}`;
      let row = rows.get(id);
      if (!row) {
        row = {
          salt: saltBytes().readBigUInt64BE(0),
          hashes: [],
          coverage: earlierReply(conversationId, botId) ? "partial" : "whole",
          lastTurn: "reported",
        };
        rows.set(id, row);
      }
      return { ...row, hashes: [...row.hashes] };
    },
    async write(conversationId, botId, w) {
      const row = rows.get(`${conversationId}:${botId}`);
      if (!row) return;
      row.hashes = [...row.hashes, ...w.add].slice(-FACTS_MAX);
      if (w.coverage) row.coverage = w.coverage;
      if (w.lastTurn) row.lastTurn = w.lastTurn;
    },
  };
}

/** Past this many keys in one turn its steps pass: a turn that read that much is not checked. */
const TURN_KEYS_MAX = 400_000;

/**
 * The keys one turn knows: the stored hashes (sorted, searched in place) and what this turn found. `pending` is what is not stored yet.
 */
export function factSet(row: Pick<FactRow, "salt" | "hashes">) {
  const stored = Float64Array.from(row.hashes).sort();
  const fresh = new Set<number>();
  let pending: number[] = [];
  let full = false;
  const storedHas = (h: number) => {
    let lo = 0,
      hi = stored.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const v = stored[mid]!;
      if (v === h) return true;
      if (v < h) lo = mid + 1;
      else hi = mid - 1;
    }
    return false;
  };
  const known = (h: number) => fresh.has(h) || storedHas(h);
  return {
    get full() {
      return full;
    },
    /** `keep`: stored for later turns too. A key counts once. */
    add(key: string, keep: "keep" | "turn") {
      if (full) return;
      const h = factHash(key, row.salt);
      if (known(h)) return;
      if (fresh.size >= TURN_KEYS_MAX) {
        full = true;
        return;
      }
      fresh.add(h);
      if (keep === "keep") {
        pending.push(h);
        if (pending.length > FACTS_MAX) pending = pending.slice(-FACTS_MAX);
      }
    },
    has: (key: string) => known(factHash(key, row.salt)),
    /** What is not stored yet, taken out. */
    take() {
      const out = pending;
      pending = [];
      return out;
    },
  };
}

const fnv = (s: string, seed: number) => {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};
const PROBES = 4;
/** One filter: `bits` is a power of two. A key that was added is always found; a key that was not is found by mistake now and then. */
function filter(bits: number) {
  const words = new Uint32Array(bits >>> 5);
  const mask = bits - 1;
  const at = (key: string, i: number) => {
    const a = fnv(key, 2166136261);
    const b = fnv(key, 0x9747b28c) | 1;
    return (a + Math.imul(i, b)) & mask;
  };
  return {
    room: Math.floor(bits / 10),
    count: 0,
    add(key: string) {
      for (let i = 0; i < PROBES; i++) {
        const p = at(key, i);
        words[p >>> 5]! |= 1 << (p & 31);
      }
      this.count++;
    },
    has(key: string) {
      for (let i = 0; i < PROBES; i++) {
        const p = at(key, i);
        if (!(words[p >>> 5]! & (1 << (p & 31)))) return false;
      }
      return true;
    },
  };
}
const FIRST_BITS = 1 << 20; // 128 KB
const FILTERS_MAX = 4; // 128 + 256 + 512 + 1024 KB at most, about 1.5 million keys

/** The keys of everything one bot read in one conversation. Past its size it says so, and the check stops for that conversation. */
export function keySet() {
  const filters = [filter(FIRST_BITS)];
  let full = false;
  return {
    get full() {
      return full;
    },
    add(key: string) {
      // The same text is read again at every check: a key counts once.
      if (full || filters.some((f) => f.has(key))) return;
      let last = filters.at(-1)!;
      if (last.count >= last.room) {
        if (filters.length >= FILTERS_MAX) {
          full = true;
          return;
        }
        last = filter(FIRST_BITS << filters.length);
        filters.push(last);
      }
      last.add(key);
    },
    has: (key: string) => filters.some((f) => f.has(key)),
  };
}

/**
 * What this process keeps of one conversation and bot between turns. The facts are not here (they are in the store): only what
 * makes the check kinder, which a restart may forget.
 */
type Ledger = {
  /** Files and memory items the bot wrote in this conversation: reading one back is reading its own text. */
  own: Set<string>;
  /** How often each held step came back with the same items. */
  holds: Map<string, number>;
  /** The turn started last here. */
  turn: Watch | undefined;
  /** The writes of this conversation and bot, in order. A turn reads its row after the writes before it. */
  writing: Promise<void>;
};
const LEDGERS_MAX = 200;

/** One followed turn. */
type Watch = {
  ledger: Ledger;
  conversationId: string;
  botId: string;
  later: (() => unknown[]) | undefined;
  /** Whether the turn runs an engine at all (a fixed reply does not, and leaves the record of the last turn as it is). */
  runs: "engine" | "none";
  /** `yes`: an engine of this turn shows its tool results. `unseen`: one ran a tool and did not show what it returned. */
  reports: "yes" | "no" | "unseen";
  /** `unknown` until the row is read. `partial`: something the bot read was not seen, so every step passes. */
  coverage: "unknown" | "whole" | "partial";
  facts: ReturnType<typeof factSet> | undefined;
  /** Texts read before the row arrived, taken in when it does. */
  waiting: { text: string; keep: "keep" | "turn" }[];
  ready: Promise<void>;
  /** What the row holds now, so only a change is written. */
  stored: { lastTurn?: FactRow["lastTurn"]; coverage?: FactRow["coverage"] };
  timer: ReturnType<typeof setTimeout> | undefined;
};
/** The turn a signal belongs to (see send-check-sink.ts). */
const watches = new WeakMap<AbortSignal, Watch>();
/** Writes wait this long, so the results of one step go in one statement. */
const WRITE_AFTER_MS = 250;

/** Tools of the engine whose result repeats what the bot wrote. */
const ENGINE_WRITERS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "TodoWrite"]);
const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((p) => (typeof record(p).text === "string" ? (record(p).text as string) : ""))
      .join("\n");
  return content === undefined || content === null ? "" : JSON.stringify(content);
};
const jsonOf = (value: unknown) => {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
};

// ---------------------------------------------------------------------------------------------------------------------------------
// The check.
// ---------------------------------------------------------------------------------------------------------------------------------

/** The part of a turn's scope the check reads (see `ToolScope` in service.ts). */
type Scope = {
  policy?: string;
  discussionId?: string | undefined;
  origin?: { conversationId: string; messageId: string | null } | undefined;
  loopId?: string | undefined;
  approved?: boolean | undefined;
  by?: string | undefined;
  inbound?: unknown;
  mailContext?: unknown;
};
type Actor = { userId: string };
type BotRow = { id: string; name: string } & Record<string, unknown>;

/** What a card keeps of a held step, so "send anyway" runs the call the person read. Stored on the card itself. */
export type HeldSend = {
  held: "send";
  id: string;
  botId: string;
  conversationId: string | null;
  scope: Pick<Scope, "discussionId" | "origin" | "loopId">;
  call: { kind: string; args: unknown };
  items: string[];
};
export const heldSendOf = (value: unknown): HeldSend | undefined => {
  const v = record(value);
  return v.held === "send" && typeof v.botId === "string" && typeof record(v.call).kind === "string"
    ? (value as HeldSend)
    : undefined;
};

export type Hold = {
  /** What the bot is told in place of the result. */
  forBot: string;
  /** The line the person reads in the reply. */
  note: string;
  items: Fact[];
  /** `card`: the same step was held before, so the person was asked. */
  asked: "bot" | "card";
};

const list = (items: readonly Fact[]) =>
  items.map((f) => `- ${FACT_LABEL[f.kind]}: ${f.shown}`).join("\n");

/** The most of a held card's detail: `features/attention.ts` stores 4,000 characters, so the end must never be what that cut removes. */
const HELD_DETAIL_MAX = 3_900;
/** `s` up to `n` characters, and when it is longer, how many were left out. */
const clip = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n)}… (cut: ${s.length - n} more characters)` : s;

/**
 * What the card says the bot tried to send: who gets it, the subject and the text, then every other argument that "Send anyway" will
 * send, then the items.
 */
export function heldDetail(c: Call, items: readonly Fact[]) {
  const args = record(record(c.args).args);
  /** The names the card already shows: the first one present of each group. */
  const shownNames = new Set<string>();
  const field = (names: readonly string[]) => {
    for (const n of names)
      if (args[n] !== undefined) {
        shownNames.add(n);
        return clip(jsonOf(args[n]), 1500);
      }
    return undefined;
  };
  const lines = [
    ["To", field(SEND_FIELDS.to)],
    ["Cc", field(SEND_FIELDS.cc)],
    ["Bcc", field(SEND_FIELDS.bcc)],
    ["Subject", field(SEND_FIELDS.subject)],
    ["Text", field(SEND_FIELDS.text)],
  ].filter((l): l is [string, string] => Boolean(l[1]));
  let shown: string;
  if (lines.length) {
    shown = lines.map(([k, v]) => `${k}: ${v}`).join("\n");
    const rest = Object.keys(args).filter((n) => !shownNames.has(n) && args[n] !== undefined);
    if (rest.length) {
      const extra = rest.slice(0, 20).map((n) => `${n}: ${clip(jsonOf(args[n]), 300)}`);
      if (rest.length > 20) extra.push(`(and ${rest.length - 20} more)`);
      shown += `\nAlso sent:\n${extra.join("\n")}`;
    }
  } else shown = cut(jsonOf(args), 2000);
  return `Not found in anything the bot read:\n${list(items)}\n\nWhat it tried (${targetOf(c)}):\n${shown}`.slice(
    0,
    HELD_DETAIL_MAX,
  );
}

export type SendCheckDeps = {
  db: Database;
  settings?: SettingsReader | undefined;
  /** Where the facts are kept. Default: the database (`send_check_fact`). */
  facts?: FactStore | undefined;
  /**
   * Runs a held call for the person who answered "send anyway", as an approved card runs its calls. Returns what the bot is told, or
   * undefined when the bot is gone.
   */
  send?: (actor: Actor, held: HeldSend) => Promise<string | undefined>;
};

export function createSendCheck({
  db,
  settings,
  send,
  facts = createFactStore(db),
}: SendCheckDeps) {
  const ledgers = new Map<string, Ledger>();
  const ledgerOf = (conversationId: string, botId: string) => {
    const id = `${conversationId}:${botId}`;
    let l = ledgers.get(id);
    if (l) ledgers.delete(id);
    else l = { own: new Set(), holds: new Map(), turn: undefined, writing: Promise.resolve() };
    ledgers.set(id, l);
    // The conversation used longest ago goes first: it loses only its own files and its count of holds.
    if (ledgers.size > LEDGERS_MAX) ledgers.delete(ledgers.keys().next().value!);
    return l;
  };

  /** Turns with something not written yet. */
  const dirty = new Set<Watch>();
  /** What the row should say of the last turn now: nothing for a turn that runs no engine. */
  const lastTurnOf = (w: Watch): FactRow["lastTurn"] | undefined =>
    w.runs === "none" ? undefined : w.reports === "yes" ? "reported" : "unreported";
  /** Writes what the turn found since the last write, and its states if they changed: one statement, after the writes before it. */
  const writeNow = (w: Watch) => {
    if (w.timer) clearTimeout(w.timer);
    w.timer = undefined;
    dirty.delete(w);
    const l = w.ledger;
    l.writing = l.writing
      .then(() => w.ready)
      .then(async () => {
        if (!w.facts) return;
        const lastTurn = lastTurnOf(w);
        const write: FactWrite = {
          add: w.facts.take(),
          ...(lastTurn && lastTurn !== w.stored.lastTurn ? { lastTurn } : {}),
          ...(w.coverage === "partial" && w.stored.coverage !== "partial"
            ? { coverage: "partial" as const }
            : {}),
        };
        if (!write.add.length && !write.lastTurn && !write.coverage) return;
        await facts.write(w.conversationId, w.botId, write);
        if (write.lastTurn) w.stored.lastTurn = write.lastTurn;
        if (write.coverage) w.stored.coverage = write.coverage;
      })
      .catch((e) =>
        console.error("[send-check] facts not saved:", e instanceof Error ? e.message : e),
      );
    return l.writing;
  };
  const writeSoon = (w: Watch) => {
    if (w.timer || !w.facts) return;
    dirty.add(w);
    w.timer = setTimeout(() => void writeNow(w), WRITE_AFTER_MS);
    w.timer.unref?.();
  };
  /** `keep`: what the bot read, kept for later turns. `turn`: read again at every check anyway (the conversation, the bot as set up). */
  const observe = (w: Watch, text: string, keep: "keep" | "turn") => {
    if (!text) return;
    if (!w.facts) {
      if (w.coverage === "unknown") w.waiting.push({ text, keep });
      return;
    }
    if (w.facts.full) return;
    for (const key of keysOfSource(text)) w.facts.add(key, keep);
    if (keep === "keep") writeSoon(w);
  };
  const fromEngine = (w: Watch, r: EngineResult) => {
    // The engine ran a tool and did not show what it returned: this turn passes and the next one learns it.
    if (r.seen === "none") {
      w.reports = "unseen";
      writeSoon(w);
      return;
    }
    const input = record(r.input);
    const path = [input.file_path, input.notebook_path, input.path].find(
      (p) => typeof p === "string",
    ) as string | undefined;
    if (ENGINE_WRITERS.has(r.name)) {
      if (path) w.ledger.own.add(path);
      return;
    }
    if (r.name === "Read" && path && w.ledger.own.has(path)) return;
    // A page the bot opened exists: its address is read back.
    if (!r.failed && r.name === "WebFetch" && typeof input.url === "string")
      observe(w, input.url, "keep");
    observe(w, textOf(r.content), "keep");
  };

  return {
    /**
     * A turn starts. `sources` is what the turn was given (its prompt, the bot's notes, the items the person picked); `later` is read
     * at the time of a check, for what is found while the turn runs. Without a signal the turn cannot be followed and its steps pass.
     * `runs: "none"`: a fixed reply, no engine runs. The stored facts of the conversation and bot are read once, here.
     */
    watch(
      signal: AbortSignal | undefined,
      t: {
        conversationId: string;
        bot: BotRow;
        sources: readonly unknown[];
        later?: () => unknown[];
        runs?: "engine" | "none";
      },
    ) {
      if (!signal) return;
      const l = ledgerOf(t.conversationId, t.bot.id);
      // What the turn before this one left goes in first, so the row read below says how it ended.
      if (l.turn) void writeNow(l.turn);
      const w: Watch = {
        ledger: l,
        conversationId: t.conversationId,
        botId: t.bot.id,
        later: t.later,
        runs: t.runs ?? "engine",
        reports: "no",
        coverage: "unknown",
        facts: undefined,
        waiting: [],
        ready: Promise.resolve(),
        stored: {},
        timer: undefined,
      };
      l.turn = w;
      watches.set(signal, w);
      bindEngineSink(signal, {
        sink: (r) => fromEngine(w, r),
        asked: () => {
          if (w.reports !== "no") return;
          w.reports = "yes";
          writeSoon(w);
        },
      });
      w.ready = l.writing
        .then(() => facts.open(t.conversationId, t.bot.id))
        .then(
          (row) => {
            // The turn before this one ran on an engine that does not show what it reads, or never ended.
            w.coverage =
              row.coverage === "partial" || row.lastTurn === "unreported" ? "partial" : "whole";
            w.stored = { lastTurn: row.lastTurn, coverage: row.coverage };
            w.facts = factSet(row);
            for (const x of w.waiting.splice(0)) observe(w, x.text, x.keep);
            // Written even when nothing was read: the row says this turn is running.
            writeSoon(w);
          },
          (e) => {
            // Without the stored facts nothing can be compared: this turn's steps pass.
            w.coverage = "partial";
            w.waiting = [];
            console.error("[send-check] facts not read:", e instanceof Error ? e.message : e);
          },
        );
      for (const s of t.sources) observe(w, jsonOf(s), "keep");
    },

    /** Writes now what every turn found and has not written yet (tests, and a server that stops). */
    async flush() {
      await Promise.all([...ledgers.values()].map((l) => l.turn?.ready));
      await Promise.all([...dirty].map(writeNow));
      await Promise.all([...ledgers.values()].map((l) => l.writing));
    },

    /** The check of one round of tool calls (see `runTools`). `read` takes in the results so far; `review` holds a step or lets it go. */
    round(r: {
      actor: Actor;
      who: BotRow;
      conversationId: string | undefined;
      scope: Scope | undefined;
      signal: AbortSignal | undefined;
      /** Where the person answers a card about this turn. */
      link: string;
    }) {
      const watch = r.signal ? watches.get(r.signal) : undefined;
      const heldNow = new Set<Call>();
      let taken = 0;
      return {
        /** Before call `i` runs: what the calls before it returned is now something the bot read. */
        read(i: number, calls: readonly Call[], results: readonly string[]) {
          const fresh = results.slice(taken);
          taken = results.length;
          const prev = calls[i - 1];
          if (!watch || !prev || !fresh.length || heldNow.has(prev)) return;
          const a = record(prev.args);
          if (prev.kind === "memory" && typeof a.slug === "string") {
            // What the bot saved itself is not a source when it reads it back.
            if (a.action === "write" || a.action === "append")
              watch.ledger.own.add(`memory:${a.slug}`);
            if (watch.ledger.own.has(`memory:${a.slug}`)) return;
          }
          for (const text of fresh) observe(watch, text, "keep");
        },
        async review(c: Call): Promise<Hold | undefined> {
          // A card the person approved, or a call they typed themselves, was read by them.
          if (!watch || r.scope?.approved || r.scope?.by === "command" || !r.conversationId)
            return undefined;
          if (!outgoingKind(c)) return undefined;
          const facts = factsOfArgs(record(c.args).args);
          if (!facts.length) return undefined;
          if ((await readSetting(settings, SEND_CHECK_SETTING)) === "off") return undefined;
          const l = watch.ledger;
          // Every step passes when something the bot read was not seen: this turn's engine does not show it, an earlier turn's did
          // not, the conversation predates the kept facts, or this turn read more than is kept.
          await watch.ready;
          const known = watch.facts;
          if (watch.reports !== "yes" || watch.coverage !== "whole" || !known || known.full)
            return undefined;
          // Everything in the conversation the bot did not write itself, the person's own name and address, and the bot as configured.
          const [others, [me]] = await Promise.all([
            db
              .select({ content: message.content })
              .from(message)
              .where(
                and(
                  eq(message.conversationId, r.conversationId),
                  or(
                    ne(message.role, "assistant"),
                    and(isNotNull(message.botId), ne(message.botId, r.who.id)),
                  ),
                ),
              )
              .orderBy(desc(message.seq))
              .limit(300),
            db
              .select({ name: user.name, email: user.email })
              .from(user)
              .where(eq(user.id, r.actor.userId)),
          ]);
          for (const m of others) observe(watch, m.content, "turn");
          observe(watch, jsonOf([me, r.who, r.scope?.inbound, r.scope?.mailContext]), "turn");
          for (const v of watch.later?.() ?? [])
            observe(watch, jsonOf(await Promise.resolve(v).catch(() => undefined)), "keep");
          // Filled up while reading the conversation: some keys were left out, so nothing can be said missing.
          if (known.full) return undefined;
          const missing = unsupported(facts, known.has);
          if (!missing.length) return undefined;

          heldNow.add(c);
          const target = targetOf(c);
          const mark = `${target}|${missing
            .map((f) => `${f.kind}:${f.norm}`)
            .sort()
            .join("|")}`;
          const times = (l.holds.get(mark) ?? 0) + 1;
          l.holds.set(mark, times);
          await audit(db, r.actor.userId, {
            kind: "tool_call",
            botId: r.who.id,
            outcome: "denied",
            detail: auditToolDetail("send-check", String(record(c.args).tool ?? "")),
          });
          const many = missing.length === 1 ? "1 item" : `${missing.length} items`;
          if (times < 2)
            return {
              asked: "bot",
              items: missing,
              forBot: `${target}: held for a check. Nothing was sent or saved. What you wrote has ${many} that appear in nothing you read in this conversation (tool results, the user's messages, attached files, your instructions):\n${list(missing)}\nFor each one: read it back from where it comes from (open the link, read the record, the thread or the message again) and use exactly what is there, or take it out. Then send again. Never write a link, an address, an identifier, a quote or an amount from memory.`,
              note: `🔎 Held for a check: ${r.who.name} was about to use ${target} with ${many} it did not read anywhere (${cut(missing.map((f) => f.shown).join(", "), 300)}). Nothing was sent; it was asked to read them back or take them out.`,
            };
          const plugin = getPlugin(String(record(c.args).plugin ?? ""))?.name;
          const held: HeldSend = {
            held: "send",
            id: uuidv7(),
            botId: r.who.id,
            conversationId: r.conversationId,
            scope: {
              discussionId: r.scope?.discussionId,
              origin: r.scope?.origin,
              loopId: r.scope?.loopId,
            },
            call: { kind: c.kind, args: c.args },
            items: missing.map((f) => `${FACT_LABEL[f.kind]}: ${f.shown}`),
          };
          // One card per step and set of items: a third try updates it.
          await raiseAttention(db, r.actor.userId, {
            kind: "send_held",
            subjectId: held.id,
            botId: r.who.id,
            title: `${r.who.name} wants to send something it could not check${plugin ? ` (${plugin})` : ""}`,
            detail: heldDetail(c, missing),
            nextAction:
              "Send anyway: it goes out as the bot wrote it. Drop it: nothing is sent, and the bot can try again with what it really read.",
            resultLink: r.link,
            source: "bot",
            sourceKey: `send-held:${r.conversationId}:${r.who.id}:${fnv(mark, 2166136261).toString(36)}`,
            // The call the person decides on travels with its card. The column is the one a work card keeps its options in.
            work: held as never,
          });
          return {
            asked: "card",
            items: missing,
            forBot: `${target}: held again for the same ${many}:\n${list(missing)}\nNothing was sent. The user now has a card to decide whether it goes out as it is. Do not send it again. Tell the user in one line which items you could not confirm, and stop.`,
            note: `🔎 Held again: ${r.who.name} repeated ${target} with the same ${many} it did not read anywhere. A card asks you whether to send it anyway.`,
          };
        },
      };
    },

    /**
     * The person answered the card of a held step. `send`: the call runs as the card showed it. `drop`: nothing runs. Either way the
     * bot may try the step again later and is checked anew. False when the card holds no call (it is only dismissed then).
     */
    async answer(actor: Actor, card: { work: unknown }, answer: "send" | "drop") {
      const held = heldSendOf(card.work);
      if (!held) return false;
      if (held.conversationId) ledgers.get(`${held.conversationId}:${held.botId}`)?.holds.clear();
      if (answer === "drop") return true;
      if (!send) return false;
      return (await send(actor, held)) !== undefined;
    },
  };
}
export type SendCheck = ReturnType<typeof createSendCheck>;
