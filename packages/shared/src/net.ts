// Target-URL + IP vocabulary for customer-supplied monitor URLs (I9, P1.7). Pure functions, no I/O, no node:*.
// The API validates statically at create; the monitor worker re-validates every run and every redirect hop (safeFetch).
// Allow-list thinking: an IPv6 address is public only if it is global unicast 2000::/3 minus the special ranges.

const V4_BLOCKED: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

/** Strict dotted-quad (each part 0-255, no leading zeros beyond "0", no octal/hex forms). */
export function parseIPv4(s: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    const part = m[i] ?? '';
    if (part.length > 1 && part.startsWith('0')) return null;
    const v = Number(part);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

const v4Blocked = V4_BLOCKED.map(([base, bits]) => ({ base: parseIPv4(base) ?? 0, bits }));

function inV4(n: number, base: number, bits: number): boolean {
  const size = 2 ** (32 - bits);
  return Math.floor(n / size) === Math.floor(base / size);
}

export function isPublicIPv4(n: number): boolean {
  return !v4Blocked.some((r) => inV4(n, r.base, r.bits));
}

/** IPv6 text → 128-bit value. Accepts `::` compression and a trailing dotted IPv4. No zone ids, no brackets. */
export function parseIPv6(input: string): bigint | null {
  if (input.length === 0 || input.length > 45 || input.includes('%')) return null;
  let s = input.toLowerCase();
  let tail: number[] = [];
  const dot = s.lastIndexOf(':') + 1;
  if (s.slice(dot).includes('.')) {
    const v4 = parseIPv4(s.slice(dot));
    if (v4 === null) return null;
    tail = [Math.floor(v4 / 65536), v4 % 65536];
    s = `${s.slice(0, dot)}0:0`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const groups = (part: string): number[] | null => {
    if (part === '') return [];
    const out: number[] = [];
    for (const g of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = groups(halves[0] ?? '');
  if (head === null) return null;
  let all: number[];
  if (halves.length === 2) {
    const rest = groups(halves[1] ?? '');
    if (rest === null) return null;
    const fill = 8 - head.length - rest.length;
    if (fill < 1) return null;
    all = [...head, ...Array<number>(fill).fill(0), ...rest];
  } else {
    all = head;
  }
  if (all.length !== 8) return null;
  if (tail.length === 2) all = [...all.slice(0, 6), ...tail];
  let n = 0n;
  for (const g of all) n = (n << 16n) | BigInt(g);
  return n;
}

function inV6(n: bigint, base: string, bits: number): boolean {
  const b = parseIPv6(base) ?? 0n;
  const shift = BigInt(128 - bits);
  return n >> shift === b >> shift;
}

// Allow-only: global unicast 2000::/3, minus these specials (spec P1.7 + 6to4/doc ranges).
const V6_SPECIAL: readonly (readonly [string, number])[] = [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]];

export function isPublicIPv6(n: bigint): boolean {
  if (inV6(n, '::ffff:0:0', 96)) return isPublicIPv4(Number(n & 0xffffffffn)); // v4-mapped: judge the v4
  if (!inV6(n, '2000::', 3)) return false; // ::/128, ::1, 64:ff9b::/96 (NAT64), fc00::/7, fe80::/10, fec0::/10, ff00::/8, 100::/64 …
  return !V6_SPECIAL.some(([base, bits]) => inV6(n, base, bits));
}

/** True only for a syntactically valid IPv4/IPv6 literal that is publicly routable. Anything unparsable → false. */
export function isPublicAddress(addr: string): boolean {
  const v4 = parseIPv4(addr);
  if (v4 !== null) return isPublicIPv4(v4);
  const v6 = parseIPv6(addr);
  return v6 !== null && isPublicIPv6(v6);
}

const DENIED_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa', '.lan', '.corp', '.intranet'];
const DENIED_NAMES = new Set(['localhost', 'localdomain', 'metadata', 'instance-data']);

/** Name-level deny (before any DNS). Trailing dots stripped, case-insensitive. Single-label names are never public hosts. */
export function isDeniedHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.+$/, '');
  if (h.length === 0 || h.length > 253) return true;
  if (DENIED_NAMES.has(h)) return true;
  if (DENIED_SUFFIXES.some((s) => h.endsWith(s))) return true;
  return !h.includes('.');
}

export type TargetRejection = 'invalid_url' | 'scheme' | 'userinfo' | 'port' | 'host_denied' | 'ip_blocked';

export type TargetCheck =
  | { ok: true; url: URL; hostname: string; port: number; literal: { family: 4 | 6; address: string } | null }
  | { ok: false; reason: TargetRejection };

export const MAX_URL_LENGTH = 2048;

/**
 * Static validation of a customer URL (WHATWG parse first, validate AFTER normalization: `http://2130706433/`,
 * `http://0x7f.1/`, `http://[::ffff:7f00:1]/` all become literals here and are judged as such).
 * No DNS: names that resolve to private space are caught by safeFetch at connect time.
 */
export function validateTargetUrl(input: string, o: { allowedPorts: readonly number[]; allowPrivate?: boolean }): TargetCheck {
  if (input.length === 0 || input.length > MAX_URL_LENGTH) return { ok: false, reason: 'invalid_url' };
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { ok: false, reason: 'scheme' };
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'userinfo' };
  const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
  if (!o.allowedPorts.includes(port)) return { ok: false, reason: 'port' };
  let hostname = url.hostname.toLowerCase();
  let literal: { family: 4 | 6; address: string } | null = null;
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1);
    if (parseIPv6(hostname) === null) return { ok: false, reason: 'invalid_url' };
    literal = { family: 6, address: hostname };
  } else if (parseIPv4(hostname) !== null) {
    literal = { family: 4, address: hostname };
  } else {
    hostname = hostname.replace(/\.+$/, '');
    if (o.allowPrivate !== true && isDeniedHostname(hostname)) return { ok: false, reason: 'host_denied' };
  }
  if (literal !== null && o.allowPrivate !== true && !isPublicAddress(literal.address)) return { ok: false, reason: 'ip_blocked' };
  return { ok: true, url, hostname, port, literal };
}
