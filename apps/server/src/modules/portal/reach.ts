import { isIP } from "node:net";

/** Whether an address can be opened from the internet. `private`: only on a local network or a VPN. */
export type Reach = "public" | "loopback" | "private";

const PRIVATE_V4 = [
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  // Carrier-grade NAT, the range Tailscale uses.
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

/**
 * What a client can expect of a portal link built on `origin`: a link only works for them when the address leads to this server from
 * outside. A name that ends in `.local` or `.internal`, or has no dot, is read as private too.
 */
export function reachOf(origin: string): Reach {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return "private";
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host.startsWith("127.")
  )
    return "loopback";
  const v = isIP(host);
  if (v === 4) return PRIVATE_V4.some((re) => re.test(host)) ? "private" : "public";
  if (v === 6) return /^(fc|fd|fe80)/.test(host) ? "private" : "public";
  if (
    !host.includes(".") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan")
  )
    return "private";
  return "public";
}
