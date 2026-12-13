/**
 * SSRF guard: server-side fetches may only reach PUBLIC internet addresses.
 * Blocks loopback, private LAN, link-local (cloud metadata 169.254.169.254),
 * CGNAT, multicast and reserved ranges, for IPv4 and IPv6.
 * Opt-out (not recommended): CLAUDE_EYEZ_ALLOW_PRIVATE_FETCH=1
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

const V4_BLOCKS: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

export function isPrivateAddress(ip: string): boolean {
  const version = isIP(ip);
  if (version === 4) {
    const value = ipv4ToInt(ip);
    return V4_BLOCKS.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (value & mask) === (ipv4ToInt(base) & mask);
    });
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped?.[1]) return isPrivateAddress(mapped[1]);
    if (lower === '::' || lower === '::1') return true;
    if (/^f[cd]/.test(lower)) return true; // fc00::/7 unique local
    if (/^fe[89ab]/.test(lower)) return true; // fe80::/10 link-local
    if (/^ff/.test(lower)) return true; // multicast
    if (/^(64:ff9b|2001:db8|2001:0db8)/.test(lower)) return true; // NAT64 / documentation
    return false;
  }
  return true; // not an IP at all -> treat as unsafe
}

export class BlockedAddressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockedAddressError';
  }
}

export async function assertPublicHost(hostname: string): Promise<void> {
  if (process.env.CLAUDE_EYEZ_ALLOW_PRIVATE_FETCH === '1') return;
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home|corp)$/.test(host)) {
    throw new BlockedAddressError(`Refusing to fetch local/intranet host "${host}"`);
  }
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new BlockedAddressError(`Refusing to fetch private address ${host}`);
    return;
  }
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (addresses.length === 0) throw new BlockedAddressError(`Could not resolve ${host}`);
  for (const { address } of addresses) {
    if (isPrivateAddress(address)) {
      throw new BlockedAddressError(`Refusing to fetch ${host}: it resolves to a private address (${address})`);
    }
  }
}
