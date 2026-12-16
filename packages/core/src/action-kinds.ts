/**
 * The kinds of action that ask first. A bot's action is one of six kinds, or none: an action of no kind behaves as it always did. The kind
 * is decided here, from what the server already knows about the action: the name of the tool, the names of its arguments, whether the tool
 * says it only reads or that it destroys, and for computer use the label of the button the bot clicks. The text the bot writes never
 * decides: a draft that mentions "password" is not a credentials change.
 *
 * Next to it stands the older list of cards that are never remembered (./approval-never-remembered.ts). The two answer the same question,
 * "may this answer be remembered?", and `mayRemember` below is where they meet: that list is fixed in code and is about one specific
 * thing each time (a grant, a mailbox, a company seat); a kind is a class of action whose answer an administrator chooses.
 *
 * One workspace setting per kind (`ACTION_KIND_SETTING`) says whether people may remember their answer for that kind or the card asks
 * every time. Pure, shared by the server (which decides) and the web (which shows the kind and the answers).
 */
export const ACTION_KINDS = ["delete", "send", "share", "post", "pay", "credentials"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
export const isActionKind = (value: unknown): value is ActionKind =>
  typeof value === "string" && (ACTION_KINDS as readonly string[]).includes(value);

/** What an administrator chooses for a kind. `members_choose`: allow once, for this chat or always. `ask_every_time`: allow once or deny. */
export const ASK_POLICIES = ["members_choose", "ask_every_time"] as const;
export type AskPolicy = (typeof ASK_POLICIES)[number];

/** The setting (see ./settings.ts) that holds the choice for each kind. */
export const ACTION_KIND_SETTING = {
  delete: "askFirstDelete",
  send: "askFirstSend",
  share: "askFirstShare",
  post: "askFirstPost",
  pay: "askFirstPay",
  credentials: "askFirstCredentials",
} as const satisfies Record<ActionKind, string>;

/** A payment asks every time unless an administrator says otherwise; the other kinds start as they were before the kinds existed. */
export const ACTION_KIND_DEFAULT = {
  delete: "members_choose",
  send: "members_choose",
  share: "members_choose",
  post: "members_choose",
  pay: "ask_every_time",
  credentials: "members_choose",
} as const satisfies Record<ActionKind, AskPolicy>;

export type ActionFacts = {
  /** The tool's own name (`send_email`, `delete_message`), or the action of a built-in tool (`delete`, `share`). Not the plugin's name. */
  tool?: string | undefined;
  /** The names of the arguments of the call. Never their values. */
  argNames?: readonly string[] | undefined;
  /** What the tool says about itself: `read` only fetches, `send` puts something in front of other people. */
  effect?: "read" | "write" | "send" | undefined;
  /** The tool is marked as one that destroys something. */
  destructive?: "yes" | "no" | undefined;
  /** Computer use: the label of the button or field the bot acts on, where the server has it. */
  label?: string | undefined;
};

/** `sendEmail`, `send-email` and `send_email` are the same words. Letters keep their accents; everything else separates. */
const words = (text: string): string[] =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const has = (set: ReadonlySet<string>, list: readonly string[]) => list.some((w) => set.has(w));
const set = (...list: string[]): ReadonlySet<string> => new Set(list);

/** A tool whose name starts with one of these only fetches, when it does not say otherwise. */
const READ_VERBS = set(
  "get",
  "list",
  "search",
  "read",
  "fetch",
  "find",
  "show",
  "view",
  "describe",
  "count",
  "check",
  "query",
  "lookup",
  "peek",
  "export",
  "download",
  "status",
  "info",
  "preview",
  "test",
);

const PAY = set(
  "pay",
  "payment",
  "payments",
  "payout",
  "payouts",
  "purchase",
  "buy",
  "checkout",
  "charge",
  "refund",
  "donate",
  "donation",
);
const MONEY = set("funds", "money", "balance", "wallet", "pix");
const MOVE = set("transfer", "wire", "withdraw", "withdrawal", "deposit", "send");
const SUBSCRIPTION = set("subscription", "subscriptions", "billing");
const PLAN_CHANGE = set("upgrade", "downgrade", "renew", "start", "change", "create", "update");
/** Argument names only a payment has, written without separators (`payment_method` is `paymentmethod`). */
const PAY_ARGS = set("paymentmethod", "cardnumber", "cvv", "cvc", "iban");
const AMOUNT_ARGS = set("amount", "total", "price");

const CREDENTIALS = set(
  "password",
  "passwords",
  "passwd",
  "passphrase",
  "passkey",
  "passkeys",
  "credential",
  "credentials",
  "secret",
  "secrets",
  "apikey",
  "2fa",
  "mfa",
  "totp",
  "otp",
  "twofactor",
);
const KEYS = set("key", "keys", "token", "tokens");
const KEY_OWNER = set("api", "ssh", "access", "signing", "deploy", "private");
const CREDENTIAL_ARGS = set(
  "password",
  "newpassword",
  "passphrase",
  "passwd",
  "otp",
  "totp",
  "mfa",
  "apikey",
  "clientsecret",
  "twofactor",
);

const DELETE = set(
  "delete",
  "remove",
  "destroy",
  "erase",
  "purge",
  "trash",
  "drop",
  "wipe",
  "uninstall",
  "unlink",
  "rm",
);

const SHARE = set(
  "share",
  "unshare",
  "invite",
  "invitation",
  "grant",
  "collaborator",
  "collaborators",
  "permission",
  "permissions",
);
const PEOPLE = set("people", "member", "members", "person", "user", "users", "guest", "guests");
const GIVE = set("give", "add", "set", "allow", "make");
const SHARE_ARGS = set("invitees", "collaborators", "permission", "permissions", "sharewith");

const POST = set("post", "publish", "tweet", "retweet", "repost", "broadcast", "comment");
/** `post_message` puts a message in a chat: it is a send. */
const CHAT = set("message", "messages", "dm", "chat");
/** `http_post` is a request, not a publication. */
const REQUEST = set("http", "request", "webhook", "url", "api");

const SEND = set("send", "reply", "forward", "sms", "dm", "notify", "respond");
/** A draft is kept, not sent, whatever arguments it takes. */
const DRAFT = set("draft", "drafts");
/** Arguments only a message to someone has. */
const RECIPIENT_ARGS = set("recipient", "recipients", "cc", "bcc");
/** `to` alone is also where a conversion or a move goes (`translate(text, to)`): it is a recipient only beside a subject or a body. */
const LETTER_ARGS = set("subject", "body", "message", "html");
const SEND_WHAT = set("subject", "body", "text", "message", "content", "html");

/** Button labels, in the two languages the product speaks. A label is short: only its first words are read. */
const LABELS: readonly [ActionKind, ReadonlySet<string>][] = [
  [
    "pay",
    set("pay", "buy", "purchase", "checkout", "donate", "pagar", "comprar", "pagamento", "doar"),
  ],
  ["credentials", set("password", "passkey", "senha", "2fa")],
  ["delete", set("delete", "remove", "erase", "trash", "excluir", "apagar", "remover", "deletar")],
  ["share", set("share", "invite", "compartilhar", "convidar")],
  ["post", set("post", "publish", "tweet", "publicar", "postar", "tweetar")],
  ["send", set("send", "reply", "forward", "enviar", "responder", "encaminhar")],
];
/** "Place order", "Finalizar compra": an order is a payment only with the word that confirms it. */
const ORDER = set("order", "pedido", "compra");
const CONFIRM = set("place", "complete", "confirm", "submit", "finalizar", "confirmar", "concluir");

function fromLabel(label: string): ActionKind | undefined {
  const w = words(label).slice(0, 6);
  if (has(ORDER, w) && has(CONFIRM, w)) return "pay";
  return LABELS.find(([, names]) => has(names, w))?.[0];
}

function fromTool(f: ActionFacts): ActionKind | undefined {
  if (f.effect === "read") return undefined;
  const tool = words(f.tool ?? "");
  // `payment_method`, `paymentMethod` and `payment-method` are one name.
  const args = (f.argNames ?? []).map((a) => words(a).join(""));
  const says = f.effect !== undefined || f.destructive === "yes";
  if (!says && tool[0] !== undefined && READ_VERBS.has(tool[0])) return undefined;

  if (
    has(PAY, tool) ||
    (has(MOVE, tool) && (has(MONEY, tool) || args.includes("currency"))) ||
    (has(SUBSCRIPTION, tool) && has(PLAN_CHANGE, tool)) ||
    (tool.includes("plan") && (tool.includes("upgrade") || tool.includes("downgrade"))) ||
    (args.includes("currency") && has(AMOUNT_ARGS, args)) ||
    has(PAY_ARGS, args)
  )
    return "pay";
  if (
    has(CREDENTIALS, tool) ||
    (tool.includes("two") && tool.includes("factor")) ||
    (tool.includes("security") && tool.includes("settings")) ||
    (has(KEYS, tool) && has(KEY_OWNER, tool)) ||
    has(CREDENTIAL_ARGS, args)
  )
    return "credentials";
  if (f.destructive === "yes" || has(DELETE, tool)) return "delete";
  if (
    has(SHARE, tool) ||
    (tool.includes("add") && has(PEOPLE, tool)) ||
    (tool.includes("public") && has(GIVE, tool)) ||
    (tool.includes("access") && has(GIVE, tool)) ||
    has(SHARE_ARGS, args)
  )
    return "share";
  if (has(POST, tool) && !has(CHAT, tool) && !has(REQUEST, tool)) return "post";
  if (
    f.effect === "send" ||
    has(SEND, tool) ||
    (has(POST, tool) && has(CHAT, tool)) ||
    (!has(DRAFT, tool) &&
      ((has(RECIPIENT_ARGS, args) && has(SEND_WHAT, args)) ||
        (args.includes("to") && has(LETTER_ARGS, args))))
  )
    return "send";
  return undefined;
}

/**
 * The kind of one action, or undefined when it has none. When a name fits several kinds the one that is hardest to take back wins: a
 * payment, then credentials, deleting, sharing, publishing, sending. A computer-use action has no tool: it is read from its label.
 */
export function classifyAction(facts: ActionFacts): ActionKind | undefined {
  if (facts.tool === undefined)
    return facts.label === undefined ? undefined : fromLabel(facts.label);
  return fromTool(facts);
}

/** The kinds of several actions on one card, each once, in the order of `ACTION_KINDS`. */
export const sortKinds = (kinds: Iterable<ActionKind | undefined>): ActionKind[] => {
  const seen = new Set(kinds);
  return ACTION_KINDS.filter((k) => seen.has(k));
};

/** The one policy of a card that has several kinds: the strictest. A card of no kind is as it always was. */
export const strictestPolicy = (policies: Iterable<AskPolicy>): AskPolicy =>
  [...policies].includes("ask_every_time") ? "ask_every_time" : "members_choose";

/**
 * Whether the answer to a card may be remembered ("for this chat", "always"). `fixed` is the never-remembered list's verdict for the
 * card, `policy` the workspace's for its kinds. Either one refusing is enough, so the list protects what it always did whatever an
 * administrator chooses.
 */
export const mayRemember = (fixed: "remembered" | "never", policy: AskPolicy): boolean =>
  fixed === "remembered" && policy === "members_choose";

/** A send as a person reads it: who gets it, the subject and the text, from the argument names a send usually has. */
export const SEND_FIELDS = {
  to: ["to", "recipients", "recipient", "chat", "chatId", "chat_id", "channel", "phone", "number"],
  cc: ["cc"],
  bcc: ["bcc"],
  subject: ["subject", "title"],
  text: ["text", "body", "message", "content", "html", "caption"],
} as const;
export type SendField = keyof typeof SEND_FIELDS;
