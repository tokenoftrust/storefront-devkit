// SSRF guard for the Odoo base URL and for every address its hostname resolves to.
//
// Rules (all fail closed with a BridgeError, never a fallback):
//  - https only, no userinfo, no query or fragment, port in `allowedPorts` (default 443);
//  - IPv4 literals must be canonical dotted-quad: decimal ("2130706433"), octal ("0177.0.0.1"),
//    hex ("0x7f.1") and short ("127.1") encodings are refused rather than normalised;
//  - IPv4 loopback, RFC 1918, link-local (cloud metadata), CGNAT, benchmarking, documentation,
//    multicast and reserved ranges are refused, and so are the IPv6 equivalents (::1, ::, fc00::/7,
//    fe80::/10, ff00::/8, ::ffff:a.b.c.d mapped IPv4, NAT64, 6to4, Teredo, documentation);
//  - local-only hostnames (localhost, *.local, *.internal, single-label names) are refused;
//  - the hostname must resolve through the injected DNS adapter to public addresses only, and the
//    connection is made to the checked address (pinning), so a rebinding answer cannot swap it.
import { BridgeError } from './errors.mjs';

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.lan', '.intranet', '.corp', '.home.arpa'];

function ipv4Octets(text) {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const out = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** True when the dotted-quad IPv4 address is not a public unicast address. */
export function isPrivateIPv4(address) {
  const o = ipv4Octets(address);
  if (!o) return true; // unparseable is never public
  const [a, b, c] = o;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

/** Parse an IPv6 literal (no brackets, no zone) into eight 16-bit groups, or null. */
export function parseIPv6(text) {
  if (typeof text !== 'string' || text.includes('%') || !/^[0-9a-fA-F:.]+$/.test(text)) return null;
  let head = text;
  let tailV4 = null;
  const lastColon = text.lastIndexOf(':');
  if (text.includes('.')) {
    const v4 = ipv4Octets(text.slice(lastColon + 1));
    if (!v4) return null;
    tailV4 = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    head = text.slice(0, lastColon + 1) + '0:0';
  }
  const halves = head.split('::');
  if (halves.length > 2) return null;
  const parse = (s) => (s === '' ? [] : s.split(':'));
  const left = parse(halves[0]);
  const right = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...left, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...right];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  const nums = groups.map((g) => parseInt(g, 16));
  if (tailV4) {
    nums[6] = tailV4[0];
    nums[7] = tailV4[1];
  }
  return nums;
}

const v4FromGroups = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** True when the IPv6 address is not a global unicast address, or embeds a non-public IPv4. */
export function isPrivateIPv6(address) {
  const g = parseIPv6(address);
  if (!g) return true;
  const zero = (from, to) => g.slice(from, to).every((n) => n === 0);
  if (zero(0, 5) && g[5] === 0xffff) return isPrivateIPv4(v4FromGroups(g[6], g[7])); // ::ffff:a.b.c.d
  if (zero(0, 6)) return true; // ::, ::1 and the deprecated IPv4-compatible block
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return isPrivateIPv4(v4FromGroups(g[6], g[7])); // NAT64
  if (g[0] === 0x2002) return isPrivateIPv4(v4FromGroups(g[1], g[2])); // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true; // documentation
  return (g[0] & 0xe000) !== 0x2000; // only 2000::/3 global unicast is public
}

export function isPrivateAddress(address) {
  return address.includes(':') ? isPrivateIPv6(address) : isPrivateIPv4(address);
}

/** Refuses a resolved address that is not public. */
export function assertPublicAddress(address) {
  if (typeof address !== 'string' || isPrivateAddress(address)) {
    throw new BridgeError('ssrf_blocked', 'resolved address is not public');
  }
}

/**
 * Validates the configured Odoo base URL and returns it normalised (origin plus optional path
 * prefix, no trailing slash). Throws a BridgeError('ssrf_blocked', reason) otherwise.
 */
export function assertSafeOdooBaseUrl(input, { allowedPorts = [443] } = {}) {
  const block = (reason) => new BridgeError('ssrf_blocked', reason);
  if (typeof input !== 'string' || input === '') throw block('odooBaseUrl required');
  if (!/^https:\/\//i.test(input)) throw block('https required');
  const rawAuthority = input.slice('https://'.length).split(/[/?#]/)[0];
  if (rawAuthority.includes('@')) throw block('credentials in url');
  if (rawAuthority.includes('\\') || /\s/.test(rawAuthority)) throw block('malformed authority');
  let url;
  try {
    url = new URL(input);
  } catch {
    throw block('unparseable url');
  }
  if (url.search || url.hash) throw block('query or fragment not allowed');
  const port = url.port === '' ? 443 : Number(url.port);
  if (!allowedPorts.includes(port)) throw block('port not allowed');

  const rawHost = rawAuthority.replace(/:\d*$/, '');
  if (rawHost.startsWith('[')) {
    const inner = url.hostname.slice(1, -1);
    if (isPrivateIPv6(inner)) throw block('private ipv6 address');
  } else {
    const labels = rawHost.split('.');
    const numericish = labels.every((l) => /^(?:0[xX][0-9a-fA-F]*|[0-9]+)$/.test(l));
    if (numericish) {
      if (!ipv4Octets(rawHost)) throw block('non-canonical ipv4 encoding');
      if (isPrivateIPv4(rawHost)) throw block('private ipv4 address');
    } else {
      const host = url.hostname.toLowerCase().replace(/\.$/, '');
      if (!host.includes('.') || host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
        throw block('local hostname');
      }
    }
  }
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path}`;
}

/**
 * Resolves `hostname` through the injected DNS adapter and returns the address to connect to.
 * `dns` is `{ mode: 'platform-egress-filtered' }` (no pinning possible, e.g. Cloudflare Workers
 * where the platform refuses private egress itself; returns null) or `{ resolve, fetchPinned }`.
 */
export async function resolvePinned(hostname, dns) {
  if (dns.mode === 'platform-egress-filtered') return null;
  let answers;
  try {
    answers = await dns.resolve(hostname);
  } catch {
    throw new BridgeError('dns_failed', 'lookup failed');
  }
  if (!Array.isArray(answers) || answers.length === 0) throw new BridgeError('dns_failed', 'no addresses');
  const addresses = answers.map((a) => (typeof a === 'string' ? a : a?.address));
  for (const address of addresses) assertPublicAddress(address); // one private answer refuses the lot
  const address = addresses[0];
  return { address, family: address.includes(':') ? 6 : 4 };
}
