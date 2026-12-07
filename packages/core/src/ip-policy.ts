import { BlockList, isIP } from "node:net";

// Full special-purpose address table (IANA IPv4/IPv6 special registries): anything not a plain public unicast address is refused.
const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  blocked.addSubnet(net, prefix, "ipv6");
/** Expands IPv4-mapped/compatible IPv6 forms (::ffff:7f00:1, ::ffff:127.0.0.1) to their IPv4 address, or returns undefined. */
function mappedV4(ip: string): string | undefined {
  const m =
    /^(?:0{0,4}:){2,5}(?:ffff:)?(?:([0-9a-f]{1,4}):([0-9a-f]{1,4})|(\d+\.\d+\.\d+\.\d+))$/i.exec(
      ip.replace(/^\[|\]$/g, ""),
    );
  if (!m) return undefined;
  if (m[3]) return m[3];
  const hi = parseInt(m[1]!, 16),
    lo = parseInt(m[2]!, 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}
export function isBlockedIp(raw: string): boolean {
  const ip = raw.replace(/^\[|\]$/g, "").split("%")[0]!;
  const family = isIP(ip);
  if (!family) return true;
  if (family === 6) {
    const v4 = mappedV4(ip);
    if (v4) return blocked.check(v4, "ipv4");
    if (/^::ffff:/i.test(ip) || /^0*:0*:0*:0*:0*:ffff:/i.test(ip)) return true;
    return blocked.check(ip, "ipv6");
  }
  return blocked.check(ip, "ipv4");
}

/** Names that are never a public site: loopback and local-network suffixes. */
export function isLocalName(rawHost: string): boolean {
  // A name may end in a dot ("localhost.") and mean the same name.
  const host = rawHost
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.+$/, "");
  return (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  );
}
