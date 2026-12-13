import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

/**
 * Parse a canonical or compressed IPv6 literal into 8 exact 16-bit words.
 * Supports `::` compression and embedded IPv4 tail (`::ffff:a.b.c.d`).
 * Rejects zone identifiers (`%...`) and malformed groups.
 */
export function parseIpv6Words(raw: string): readonly number[] | null {
  if (!raw || raw.includes('%')) return null;
  let ip = raw.toLowerCase();
  // Convert embedded IPv4 suffix (e.g. ::ffff:127.0.0.1) to two hex words.
  const lastColon = ip.lastIndexOf(':');
  if (lastColon >= 0 && ip.includes('.')) {
    const v4 = ip.slice(lastColon + 1);
    if (isIP(v4) !== 4) return null;
    const [a, b, c, d] = v4.split('.').map(Number);
    ip = `${ip.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };
  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Exact bit-vector RFC public-IP check (IPv4 32-bit & IPv6 128-bit).
 * Rejects loopback, RFC1918, CGNAT, link-local, multicast, documentation,
 * Teredo (2001::/32), BMWG (2001:2::/48), ORCHID (2001:10::/28, 2001:20::/28),
 * 6to4 (2002::/16), RFC 9637 doc (3fff::/20), IPv4-mapped IPv6, and reserved blocks.
 */
export function isPublicIp(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '');
  const version = isIP(ip);
  if (version === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (version === 6) {
    const w = parseIpv6Words(ip);
    if (!w) return false;
    const [w0, w1, w2] = w;
    // Only global unicast 2000::/3 is eligible.
    if ((w0 & 0xe000) !== 0x2000) return false;
    // Exclude non-public special allocations within 2000::/3.
    if (w0 === 0x2001 && (
      w1 === 0x0000 ||                         // Teredo 2001:0000::/32
      (w1 === 0x0002 && w2 === 0x0000) ||      // BMWG 2001:0002::/48
      (w1 & 0xfff0) === 0x0010 ||              // ORCHID 2001:0010::/28
      (w1 & 0xfff0) === 0x0020 ||              // ORCHIDv2 2001:0020::/28
      w1 === 0x0db8                            // Documentation 2001:0db8::/32
    )) return false;
    if (w0 === 0x2002) return false;           // 6to4 2002::/16
    if (w0 === 0x3fff && w1 < 0x1000) return false; // RFC 9637 doc 3fff::/20
    return true;
  }
  return false;
}

/** Public IP or public DNS hostname (strips trailing FQDN dots before local-suffix checks). */
export function isPublicHostOrIp(address: string): boolean {
  const clean = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(clean) !== 0) return isPublicIp(clean);
  const host = clean.replace(/\.+$/, '');
  if (!host || !host.includes('.') || /[\u0000-\u0020]/.test(host)) return false;
  return host !== 'localhost'
    && !host.endsWith('.local')
    && !host.endsWith('.localhost')
    && !host.endsWith('.internal')
    && !host.endsWith('.home.arpa');
}

function isBenchmarkingIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 198 && (b === 18 || b === 19);
}

/**
 * Check whether a DNS-resolved IP is safe to connect to for a validated public hostname.
 * Standard public IPs are always allowed. When the machine runs a local TUN proxy in
 * Fake-IP mode (a non-internal 198.18.0.0/15 interface), public DNS hostnames resolve
 * to non-local Fake-IP handles in 198.18.0.0/15; literal IPs, local names, and any local
 * interface address (including the TUN gateway itself) remain rejected.
 */
export function isAllowedResolvedAddress(
  hostname: string,
  address: string,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): boolean {
  if (isPublicIp(address)) return true;
  const cleanHost = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(cleanHost) !== 0 || !isPublicHostOrIp(cleanHost)) return false;
  if (!isBenchmarkingIpv4(address)) return false;
  let hasTunInterface = false;
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (entry.address === address) return false;
      if (isBenchmarkingIpv4(entry.address)) hasTunInterface = true;
    }
  }
  return hasTunInterface;
}

export interface PinnedRequestOptions {
  validateUrl: (value: string) => URL;
  headers: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  maxRedirects?: number;
  messages: {
    aborted?: () => Error;
    tooManyRedirects: string;
    nonPublic: string;
    timeout: string;
  };
}

/**
 * Open a direct HTTP(S) response pinning a validated public DNS IP and
 * revalidating URL + DNS across up to `maxRedirects` hops.
 */
export async function openPinnedPublicResponse(
  initialUrl: string,
  options: PinnedRequestOptions,
): Promise<{ response: IncomingMessage; finalUrl: URL }> {
  const maxRedirects = options.maxRedirects ?? 5;
  let current = initialUrl;
  for (let redirects = 0; redirects <= maxRedirects; redirects++) {
    if (options.signal?.aborted) throw options.messages.aborted?.() ?? Object.assign(new Error('任务已取消'), { name: 'AbortError' });
    const url = options.validateUrl(current);
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = await dnsLookup(hostname, { all: true });
    if (!addresses.length || addresses.some(item => !isAllowedResolvedAddress(hostname, item.address))) {
      throw new Error(options.messages.nonPublic);
    }
    const selected = addresses.find(item => item.family === 4) || addresses[0];
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
        signal: options.signal,
        headers: options.headers,
        lookup: ((_host: string, lookupOptions: { all?: boolean }, callback: (...args: unknown[]) => void) =>
          lookupOptions.all ? callback(null, [selected]) : callback(null, selected.address, selected.family)) as never,
      }, resolve);
      request.setTimeout(options.timeoutMs, () => request.destroy(new Error(options.messages.timeout)));
      request.on('error', reject);
      request.end();
    });
    if ([301, 302, 303, 307, 308].includes(response.statusCode || 0) && response.headers.location) {
      const next = new URL(response.headers.location, url).href;
      response.destroy();
      if (redirects === maxRedirects) throw new Error(options.messages.tooManyRedirects);
      current = next;
      continue;
    }
    return { response, finalUrl: url };
  }
  throw new Error(options.messages.tooManyRedirects);
}

/** Detect raster image format from file magic bytes (PNG/JPEG/GIF/WebP). */
export function detectImageMagic(head: Uint8Array): { ext: '.png' | '.jpg' | '.gif' | '.webp'; mime: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' } | undefined {
  if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a) {
    return { ext: '.png', mime: 'image/png' };
  }
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }
  if (head.length >= 6 && head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38 && (head[4] === 0x37 || head[4] === 0x39) && head[5] === 0x61) {
    return { ext: '.gif', mime: 'image/gif' };
  }
  if (head.length >= 12 && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) {
    return { ext: '.webp', mime: 'image/webp' };
  }
  return undefined;
}
