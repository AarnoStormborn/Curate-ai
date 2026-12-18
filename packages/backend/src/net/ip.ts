import { BlockList, isIP } from "node:net";

/**
 * Anything that is not ordinary public unicast. Built once; `check` is a cheap prefix match.
 * Covers loopback, private, link-local (incl. the 169.254.169.254 metadata address), CGNAT,
 * multicast, documentation and reserved ranges, and the IPv6 forms that smuggle IPv4
 * (IPv4-mapped, NAT64, 6to4, Teredo).
 */
const blocked = new BlockList();
const v4: Array<[string, number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
];
for (const [net, prefix] of v4) blocked.addSubnet(net, prefix, "ipv4");
const v6: Array<[string, number]> = [
  ["::", 96], // unspecified, loopback and the deprecated IPv4-compatible form
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48],
  ["100::", 64], // discard-only
  ["2001::", 23], // IETF protocol assignments, incl. Teredo
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
];
for (const [net, prefix] of v6) blocked.addSubnet(net, prefix, "ipv6");

/**
 * True only for a syntactically valid address that is public unicast.
 *
 * IPv4-mapped IPv6 (::ffff:a.b.c.d) is refused outright instead of being re-checked as IPv4. It is
 * detected here rather than with a BlockList rule, because Node's BlockList treats every IPv4
 * address as mapped and would then block all of IPv4.
 */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return false;
  if (family === 6) {
    // The URL serializer gives one canonical spelling, whatever form the address was written in.
    const canonical = new URL(`http://[${ip}]/`).hostname;
    if (canonical.startsWith("[::ffff:")) return false;
    return !blocked.check(ip, "ipv6");
  }
  return !blocked.check(ip, "ipv4");
}
