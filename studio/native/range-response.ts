import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';

/** Loopback frontend origin allowed to fetch native media across origins (empty in packaged file:// mode). */
export function allowedLoopbackOrigin(): string {
  try {
    const url = new URL(process.env.CANVAS_DEV_URL || '');
    if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && !url.username && !url.password) {
      return url.origin;
    }
  } catch { /* Packaged file:// has no cross-origin read grant. */ }
  return '';
}

/** Shared HTTP Range (200/206/416) + loopback CORS responder for `media://` and `field-media://`. */
export async function serveLocalMediaRange(
  request: Request,
  resolveFile: (url: URL) => Promise<{ file: string; size: number; mime: string } | Response>,
  unavailableMessage = 'Media unavailable',
): Promise<Response> {
  try {
    const allowed = allowedLoopbackOrigin();
    const origin = request.headers.get('Origin');
    if (origin && origin !== allowed) return new Response('Forbidden origin', { status: 403 });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
    const resolved = await resolveFile(new URL(request.url));
    if (resolved instanceof Response) return resolved;
    const headers = new Headers({ 'Content-Type': resolved.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
    if (allowed && origin === allowed) {
      headers.set('Access-Control-Allow-Origin', allowed);
      headers.set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Range');
      headers.set('Vary', 'Origin');
    }
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    let start = 0, end = resolved.size - 1, status = 200;
    const range = request.headers.get('Range');
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${resolved.size}` } });
      if (!match[1]) start = Math.max(0, resolved.size - Number(match[2]));
      else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= resolved.size) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${resolved.size}` } });
      }
      status = 206;
      headers.set('Content-Range', `bytes ${start}-${end}/${resolved.size}`);
    }
    headers.set('Content-Length', String(Math.max(0, end - start + 1)));
    if (request.method === 'HEAD' || resolved.size === 0) return new Response(null, { status, headers });
    return new Response(Readable.toWeb(createReadStream(resolved.file, { start, end })) as ReadableStream<Uint8Array>, { status, headers });
  } catch {
    return new Response(unavailableMessage, { status: 404 });
  }
}
