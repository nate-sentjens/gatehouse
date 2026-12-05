import { Resolver as DnsResolver, lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * R151–R153 (SPEC §4 "Blocked ranges"): webhook targets must be http(s) and
 * must not resolve to loopback, private, link-local, CGNAT or cloud
 * metadata addresses, unless the host is listed in WEBHOOK_ALLOWED_HOSTS
 * (exact hostname, ignoring case). Checked at registration and again on
 * every delivery attempt, where the checked address is the one connected to.
 */
const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24], // documentation (TEST-NET-1)
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  // ::/96 covers ::, ::1 and IPv4-compatible addresses (::a.b.c.d).
  ["::", 96],
  ["64:ff9b::", 96], // NAT64
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard
  ["2001::", 32], // Teredo
  ["2002::", 16], // 6to4 (embeds an IPv4 address)
  ["2001:db8::", 32], // documentation
  ["fec0::", 10], // deprecated site-local
  ["fe80::", 10],
  ["fc00::", 7],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

const BLOCKED_NAMES = new Set(["localhost", "metadata.google.internal", "metadata"]);

/** Is this IP literal in a blocked range? IPv4-mapped IPv6 is checked as IPv4. */
export function isBlockedIp(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare);
  if (mapped) return blocked.check(mapped[1]!, "ipv4");
  const family = isIP(bare);
  if (family === 4) return blocked.check(bare, "ipv4");
  if (family === 6) return blocked.check(bare, "ipv6");
  return true; // not an IP: never treat as safe
}

export interface WebhookTarget {
  url: URL;
  /** Lowercased hostname without brackets. */
  host: string;
  allowed: boolean;
}

/** R151: parse and require http/https; null if the URL is unusable. */
export function parseWebhookUrl(raw: string, allowedHosts: string[]): WebhookTarget | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  // Trailing dots name the same host (`localhost.`, `metadata.google.internal.`):
  // strip them so the blocked-name, `.localhost` and allowlist checks see one form.
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.+$/, "");
  if (host === "") return null;
  return { url, host, allowed: allowedHosts.includes(host) };
}

export type Resolver = (host: string) => Promise<string[]>;

/**
 * DNS via c-ares (`dns.Resolver`), which runs off the libuv threadpool, so
 * slow or silent nameservers can't starve password hashing; each query has
 * its own timeout and is cancelled on our deadline. Hosts in /etc/hosts
 * aren't visible to c-ares: allowed hosts (operator-chosen, e.g.
 * host.docker.internal) still use the system lookup.
 */
export const systemResolver: Resolver = (host) => {
  const r = new DnsResolver({ timeout: 1000, tries: 2 });
  const timer = setTimeout(() => r.cancel(), 4000);
  timer.unref();
  const ok = (p: Promise<string[]>) => p.catch(() => [] as string[]);
  return Promise.all([ok(r.resolve4(host)), ok(r.resolve6(host))])
    .then(([v4, v6]) => {
      const all = [...v4, ...v6];
      if (all.length === 0) throw new Error("ENOTFOUND");
      return all;
    })
    .finally(() => clearTimeout(timer));
};

/** System lookup (getaddrinfo, reads /etc/hosts) for operator-allowed hosts only. */
export const allowedHostResolver: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * Registration check (SPEC §4): blocked if the host is a blocked literal or
 * name, or if any address it resolves to is blocked. A host that doesn't
 * resolve is accepted; the delivery-time check is the real guard.
 */
export async function blockedAtRegistration(
  t: WebhookTarget,
  resolve: Resolver = systemResolver,
  timeoutMs = 2000,
): Promise<boolean> {
  if (t.allowed) return false;
  if (isIP(t.host)) return isBlockedIp(t.host);
  if (BLOCKED_NAMES.has(t.host) || t.host.endsWith(".localhost")) return true;
  let addrs: string[];
  try {
    addrs = await Promise.race([
      resolve(t.host),
      new Promise<string[]>((_, rej) => setTimeout(() => rej(new Error("dns timeout")), timeoutMs)),
    ]);
  } catch {
    return false;
  }
  return addrs.some(isBlockedIp);
}

/**
 * Delivery check: the address to connect to (pinned), or null if the host is
 * blocked or doesn't resolve. Allowed hosts skip the IP checks (R153).
 */
export async function resolveForDelivery(
  t: WebhookTarget,
  resolve: Resolver = systemResolver,
): Promise<string | null> {
  if (isIP(t.host)) return t.allowed || !isBlockedIp(t.host) ? t.host : null;
  if (t.allowed && resolve === systemResolver) resolve = allowedHostResolver;
  if (!t.allowed && (BLOCKED_NAMES.has(t.host) || t.host.endsWith(".localhost"))) return null;
  let addrs: string[];
  try {
    addrs = await resolve(t.host);
  } catch {
    return null;
  }
  if (addrs.length === 0) return null;
  if (!t.allowed && addrs.some(isBlockedIp)) return null;
  return addrs[0]!;
}
