import { normalizeOrigin } from "@zetta/core/server-meta";

/** What the QR code of Preferences holds: `<server>/pair#<code>` (`pairingLink` in apps/web/src/features/preferences/pair-phone.ts). */
export type PairLink = { origin: string; code: string };

const CODE = /^[A-Za-z0-9_-]{8,200}$/;

/**
 * Reads a scanned QR code. Only an https address whose path is exactly `/pair` and whose fragment looks like a code is a pairing link;
 * anything else (a site, a Wi-Fi code, a link with a user name or a query) is refused, so a QR code can never open a page of its
 * choice inside the app.
 */
export function parsePairLink(text: string): PairLink | null {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search) return null;
  if (url.pathname !== "/pair") return null;
  const code = url.hash.slice(1);
  if (!CODE.test(code)) return null;
  const origin = normalizeOrigin(url.origin);
  return origin ? { origin, code } : null;
}

/** The address the app opens to sign in with a scanned code. The code stays in the fragment, which is never sent to a server. */
export const pairAddress = (webOrigin: string, code: string) => `${webOrigin}/pair#${code}`;
