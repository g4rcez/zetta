import type { SessionClient } from "@zetta/core/session-client";

/** The path of the endpoint that signs a phone in from a QR code (see ./pair-phone). */
export const PAIR_PHONE_REDEEM_PATH = "/pair-phone/redeem";

/** What the phone app adds to its web view's user-agent (`appendUserAgent` in apps/mobile/capacitor.config.ts). */
export const MOBILE_APP_AGENT = /(^|\s)ZettaMobile\/\d/;

/**
 * Which door a new session came through. A request from the Zetta phone app (its user-agent says so) is the phone app, however it
 * signed in; a redeemed pairing code is otherwise a paired phone; a request that carries the desktop app's own origin
 * (`views://mainview`) is the app's window; everything else, including a call with no request at all, is a browser. It is a label for
 * the person's device list and decides nothing about access: a script outside a browser can set any `Origin` or user-agent.
 */
export function sessionClientFor(
  request: { path?: string | null; origin?: string | null; userAgent?: string | null },
  desktopOrigins: readonly string[],
): SessionClient {
  if (request.userAgent && MOBILE_APP_AGENT.test(request.userAgent)) return "mobile_app";
  if (request.path === PAIR_PHONE_REDEEM_PATH) return "paired_phone";
  if (request.origin && desktopOrigins.includes(request.origin)) return "desktop_app";
  return "browser";
}
