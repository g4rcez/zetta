// The Web Push sender: a `now` attention card reaches the person's subscribed browsers when no app is open. One push per card per device,
// never awaited by whoever raised the card, a short timeout per request, and a subscription the push service calls gone (404, 410) is
// deleted. The payload is a short title, an optional short line and an in-app link: never a secret, never a message body.
import { isDecisionKind } from "@zetta/core/attention-kinds";
import { resolvedAddressIssue } from "@zetta/core/model-server";
import { pushAllows, type PushEventClass, type PushMode } from "@zetta/core/push";
import { redactLogLine } from "@zetta/core/redact-log";
import type { PushStore, PushTarget } from "./store";
import { pushRequest, type VapidKeys } from "./web-push";

/** What a push carries (also read by `apps/web/public/sw.js`). */
export type PushPayload = { title: string; body: string; url: string; tag: string };
/** The card fields the sender reads. */
export type PushCard = {
  id: string;
  kind: string;
  title: string;
  nextAction: string;
  resultLink: string | null;
  urgency: string;
};
export type PushOutcome = "sent" | "gone" | "failed" | "refused";

export const PUSH_TITLE_MAX = 80;
export const PUSH_BODY_MAX = 100;
const SENT_MEMORY = 2000;

const oneLine = (text: string, max: number) => {
  const line = redactLogLine(text.split(/\r?\n/)[0] ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};
const inApp = (link: string | null) => (link && /^\/(?!\/)/.test(link) ? link : null);

/** A decision waits for the person's yes or no; any other `now` card (a failed background task, a reminder) is `other`. */
export const eventClassOf = (kind: string): PushEventClass =>
  isDecisionKind(kind) ? "approval" : "other";

/** The payload of one card. A decision opens its own card in Inbox; an update opens what it links to. */
export function payloadOf(card: PushCard): PushPayload {
  const decision = isDecisionKind(card.kind);
  return {
    title: oneLine(card.title, PUSH_TITLE_MAX) || "Zetta",
    body: oneLine(card.nextAction, PUSH_BODY_MAX),
    url: decision ? `/catch-up?item=card:${card.id}` : (inApp(card.resultLink) ?? "/catch-up"),
    tag: `card:${card.id}`,
  };
}

export type PushSenderDeps = {
  store: Pick<PushStore, "targets" | "remove" | "touch">;
  modeOf: (userId: string) => Promise<PushMode>;
  /** The installation's VAPID pair, or null when it has none (or its key can no longer be read). */
  keys: () => Promise<VapidKeys | null>;
  /** A `https:` address of this server for the VAPID `sub` claim, or undefined. */
  subject: () => Promise<string | undefined>;
  /** Every address of a host name. A push service is always public: a private or local answer is refused. */
  resolve: (host: string) => Promise<string[]>;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  warn?: (message: string) => void;
};

export function createPushSender(deps: PushSenderDeps) {
  const doFetch = deps.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const timeoutMs = deps.timeoutMs ?? 5000;
  const warn = deps.warn ?? ((m: string) => console.warn(m));
  // Cards already pushed by this process: a listener registered twice (a hot reload) or a repeated call never pushes a card twice.
  const sent = new Set<string>();

  async function deliver(
    target: PushTarget,
    payload: PushPayload,
    keys: VapidKeys,
    subject: string | undefined,
  ): Promise<PushOutcome> {
    try {
      const host = new URL(target.endpoint).hostname;
      if (resolvedAddressIssue(await deps.resolve(host), { allowLocal: false })) {
        warn(`push: subscription ${target.id} points at a private address; skipped`);
        return "refused";
      }
      const r = pushRequest(target, JSON.stringify(payload), keys, {
        subject,
        topic: payload.tag,
      });
      const res = await doFetch(r.url, {
        ...r.init,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      void res.body?.cancel().catch(() => {});
      if (res.status === 404 || res.status === 410) {
        await deps.store.remove(target.id);
        return "gone";
      }
      if (res.status < 200 || res.status >= 300) {
        warn(`push: subscription ${target.id} answered ${res.status}`);
        return "failed";
      }
      await deps.store.touch(target.id).catch(() => {});
      return "sent";
    } catch (e) {
      warn(`push: subscription ${target.id} failed: ${e instanceof Error ? e.name : "error"}`);
      return "failed";
    }
  }

  async function sendTo(userId: string, payload: PushPayload): Promise<PushOutcome[]> {
    const keys = await deps.keys();
    if (!keys) return [];
    const [targets, subject] = await Promise.all([deps.store.targets(userId), deps.subject()]);
    return Promise.all(targets.map((t) => deliver(t, payload, keys, subject)));
  }

  /** Pushes one `now` card to the person's devices, once, if their choice lets it through. Resolves when every request ended. */
  async function card(userId: string, c: PushCard): Promise<PushOutcome[]> {
    if (c.urgency !== "now" || sent.has(c.id)) return [];
    sent.add(c.id);
    if (sent.size > SENT_MEMORY) sent.delete(sent.values().next().value!);
    if (!pushAllows(await deps.modeOf(userId), eventClassOf(c.kind))) return [];
    return sendTo(userId, payloadOf(c));
  }

  return {
    card,
    /** The Preferences test button: one push to each of the person's devices, whatever their choice of what may wake them. */
    test: (userId: string, payload: PushPayload) => sendTo(userId, payload),
    /**
     * The listener for `onNowAttention`: starts the push and returns at once. Raising a card never waits for a push service and never
     * fails because of one.
     */
    listener: (userId: string, c: PushCard) => {
      void Promise.resolve()
        .then(() => card(userId, c))
        .catch((e: unknown) =>
          warn(`push: card ${c.id} not sent: ${e instanceof Error ? e.name : "error"}`),
        );
    },
  };
}
export type PushSender = ReturnType<typeof createPushSender>;
