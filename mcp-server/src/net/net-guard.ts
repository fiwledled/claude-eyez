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
    const words = expandIpv6(ip);
    if (!words) return true; // unparsable -> unsafe
    const [w0, w1, w2, w3, w4, w5, w6, w7] = words as [number, number, number, number, number, number, number, number];
    const v4 = (hi: number, lo: number): string => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
    const firstFiveZero = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0;
    // :: and ::1, IPv4-mapped (::ffff:a.b.c.d, which URL parsing turns into ::ffff:7f00:1),
    // IPv4-compatible (::a.b.c.d) and IPv4-translated (::ffff:0:a.b.c.d)
    if (firstFiveZero && w5 === 0 && w6 === 0 && (w7 === 0 || w7 === 1)) return true;
    if (firstFiveZero && (w5 === 0xffff || w5 === 0)) return isPrivateAddress(v4(w6, w7));
    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) return isPrivateAddress(v4(w6, w7));
    // 6to4 (2002:AABB:CCDD::) and NAT64 (64:ff9b::/96) embed an IPv4 address
    if (w0 === 0x2002) return isPrivateAddress(v4(w1, w2));
    if (w0 === 0x64 && w1 === 0xff9b) return true;
    if ((w0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((w0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((w0 & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
    if ((w0 & 0xff00) === 0xff00) return true; // multicast
    if (w0 === 0x2001 && w1 === 0x0db8) return true; // documentation
    if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true; // discard-only 100::/64
    return false;
  }
  return true; // not an IP at all -> treat as unsafe
}

/** Expands any IPv6 text form (including "::" and a dotted IPv4 tail) to 8 16-bit words. */
export function expandIpv6(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted?.[1]) {
    const parts = dotted[1].split('.').map(Number);
    if (parts.some((p) => p > 255)) return null;
    const [a = 0, b = 0, c = 0, d = 0] = parts;
    text = text.slice(0, -dotted[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const words = [...head, ...Array<string>(fill).fill('0'), ...tail].map((w) => (/^[0-9a-f]{1,4}$/.test(w) ? parseInt(w, 16) : NaN));
  return words.length === 8 && words.every((w) => Number.isInteger(w)) ? words : null;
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
