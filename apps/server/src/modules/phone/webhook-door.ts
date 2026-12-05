/**
 * What may be known of a provider's webhook before its signature is checked, only to choose which account to check it with, and how
 * often a sender may fail that check.
 */
import { normalizeE164 } from "@zetta/core/phone";
import type { PhoneProviderId } from "@zetta/core/phone";

/** The call and the numbers an event names, whatever it is worth: nothing here is trusted. */
export function eventHints(raw: string, provider: PhoneProviderId) {
  let callId: unknown;
  let named: unknown[] = [];
  try {
    if (provider === "twilio") {
      const form = new URLSearchParams(raw);
      callId = form.get("CallSid");
      named = [form.get("To"), form.get("From")];
    } else {
      const payload = (JSON.parse(raw) as { data?: { payload?: Record<string, unknown> } }).data
        ?.payload;
      callId = payload?.call_control_id;
      named = [payload?.to, payload?.from];
    }
  } catch {
    // not readable: the signature check refuses it
  }
  const numbers = named.flatMap((n) => {
    const e164 = typeof n === "string" ? normalizeE164(n) : null;
    return e164 ? [e164] : [];
  });
  return { callId: typeof callId === "string" ? callId : "", numbers };
}

const WINDOW_MS = 60_000;
const MAX_FAILURES = 60;
const MAX_SENDERS = 10_000;

/** A sender whose signatures failed `MAX_FAILURES` times in a minute is not looked at again until the minute is over. */
export function failureLimit(now: () => number = Date.now) {
  const senders = new Map<string, { since: number; count: number }>();
  const live = (sender: string) => {
    const found = senders.get(sender);
    if (found && now() - found.since < WINDOW_MS) return found;
    senders.delete(sender);
    return undefined;
  };
  return {
    blocked: (sender: string) => (live(sender)?.count ?? 0) >= MAX_FAILURES,
    count(sender: string) {
      const found = live(sender);
      if (found) return void found.count++;
      // Bounded: a flood of made-up senders forgets the oldest, never grows.
      if (senders.size >= MAX_SENDERS) senders.delete(senders.keys().next().value!);
      senders.set(sender, { since: now(), count: 1 });
    },
  };
}
