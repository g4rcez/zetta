import type { SessionClient } from "@zetta/core/session-client";

/** The path of the endpoint that signs a phone in from a QR code (see ./pair-phone). */
export const PAIR_PHONE_REDEEM_PATH = "/pair-phone/redeem";

/**
 * Which door a new session came through. A redeemed pairing code is a paired phone; a request that carries the desktop app's own origin
 * (`views://mainview`) is the app's window; everything else, including a call with no request at all, is a browser. It is a label for
 * the person's device list and decides nothing about access: a script outside a browser can set any `Origin`.
 */
export function sessionClientFor(
  request: { path?: string | null; origin?: string | null },
  desktopOrigins: readonly string[],
): SessionClient {
  if (request.path === PAIR_PHONE_REDEEM_PATH) return "paired_phone";
  if (request.origin && desktopOrigins.includes(request.origin)) return "desktop_app";
  return "browser";
}
