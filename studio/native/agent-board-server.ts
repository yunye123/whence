import http from 'node:http';
import { EDIT_PATH, SHARE_CHUNK, SHARE_PATH, type AgentReply, type ShareRead } from '../shared/agent-read';

const UUID = /^\/agent\/boards\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const BODY_LIMIT = 20 * 1024 * 1024;

export type AgentBoardReply = AgentReply;
type Ask = (id: string, method: 'GET' | 'PUT', body: string, share?: ShareRead) => Promise<AgentBoardReply>;
const READ = /^([a-f0-9-]{36})(?:\/cards\/([^/]{1,2048}))?(?:\/media\/(\d{1,6}))?$/i;

/** Loopback bridge. The open canvas answers; this server does not keep a copy. */
export function startAgentBoardServer(ask: Ask): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer((request, response) => {
    void handle(request, response, ask).catch(() => send(response, 500, '{"error":"没有读成。"}'));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') { reject(new Error('本地地址没有打开。')); return; }
      resolve({
        port: address.port,
        close: () => new Promise((done, fail) => server.close(error => error ? fail(error) : done())),
      });
    });
  });
}

export async function registerAgentPort(pageUrl: string, token: string, port: number): Promise<void> {
  const endpoint = new URL('/__field_launcher__/agent-port', pageUrl);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1') throw new Error('本地地址没有接上。');
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-field-launch-token': token },
    body: JSON.stringify({ port }),
  });
  if (!response.ok) throw new Error('本地地址没有接上。');
}

async function handle(request: http.IncomingMessage, response: http.ServerResponse, ask: Ask): Promise<void> {
  if (!isLoopback(request.socket.remoteAddress)) { send(response, 403, '{"error":"只接受本机访问。"}'); return; }
  let pathname: string;
  try { pathname = new URL(request.url || '/', 'http://127.0.0.1').pathname; }
  catch { send(response, 400, '{"error":"请求地址格式不正确。"}'); return; }
  const match = UUID.exec(pathname);
  const edit = pathname.startsWith(EDIT_PATH);
  const prefix = edit ? EDIT_PATH : SHARE_PATH;
  const shared = pathname.startsWith(prefix) ? READ.exec(pathname.slice(prefix.length)) : null;
  const writable = edit && shared && !shared[2] && !shared[3];
  if (shared && request.method !== 'GET' && request.method !== 'HEAD' && !(writable && request.method === 'PUT')) {
    response.setHeader('Allow', 'GET, HEAD');
    send(response, 405, '{"error":"此链接只允许读取。"}'); return;
  }
  if (!shared && (!match || (request.method !== 'GET' && request.method !== 'PUT'))) {
    send(response, 404, '{"error":"请使用来处导出里复制的本地链接。GET 读取，PUT 写入。"}');
    return;
  }
  try {
    const id = (shared ?? match)![1];
    const share: ShareRead | undefined = shared ? {
      edit,
      cardId: shared[2] ? decodeURIComponent(shared[2]) : undefined,
      media: shared[3] === undefined ? undefined : Number(shared[3]),
    } : undefined;
    const body = request.method === 'PUT' ? await readBody(request) : '';
    const answer = await ask(id, request.method === 'PUT' ? 'PUT' : 'GET', body, share);
    if (share?.media !== undefined && answer.status === 200 && answer.media) {
      return await sendMedia(request, response, answer.media, (start, end) => ask(id, 'GET', '', { ...share, start, end }));
    }
    const status = Number.isInteger(answer.status) ? answer.status : 500;
    const text = typeof answer.body === 'string' ? answer.body : '{"error":"没有读成。"}';
    if (Buffer.byteLength(text) > BODY_LIMIT) { send(response, 413, '{"error":"这张画布的文字太大，链接一次读不完。"}'); return; }
    send(response, status, text);
  } catch (error) {
    if (response.headersSent) { response.destroy(); return; }
    const message = error instanceof Error && !shared ? error.message : '没有读成。';
    send(response, message === '内容太大。' ? 413 : 500, JSON.stringify({ error: message }));
  }
}

async function sendMedia(request: http.IncomingMessage, response: http.ServerResponse,
  { size, mime }: NonNullable<AgentReply['media']>, chunk: (start: number, end: number) => Promise<AgentReply>) {
  if (!Number.isSafeInteger(size) || size <= 0 || !/^(image\/(jpeg|png|gif|webp|avif)|video\/(mp4|webm|quicktime|ogg|x-m4v|x-matroska))$/i.test(mime)) {
    send(response, 404, '{"error":"本机没有可读取的图片或视频。"}'); return;
  }
  const range = request.headers.range;
  let start = 0, end = size - 1;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m?.[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); }
    else if (m?.[2]) start = Math.max(0, size - Number(m[2]));
    else start = size;
    if (start > end || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
      response.writeHead(416, { 'Content-Range': `bytes */${size}` }); response.end(); return;
    }
    response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  response.writeHead(range ? 206 : 200, {
    'Content-Type': mime, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
  });
  if (request.method !== 'HEAD') {
    for (let offset = start; offset <= end && !response.destroyed; offset += SHARE_CHUNK) {
      const last = Math.min(end, offset + SHARE_CHUNK - 1);
      const { media } = await chunk(offset, last);
      if (!media?.bytes || media.size !== size || media.mime !== mime || media.bytes.length !== last - offset + 1) {
        response.destroy(); return;
      }
      if (response.destroyed) return;
      await new Promise<void>((resolve, reject) => response.write(media.bytes!, error => error ? reject(error) : resolve()));
    }
  }
  response.end();
}

function isLoopback(address: string | undefined): boolean {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function readBody(request: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', chunk => {
      size += chunk.length;
      if (size > BODY_LIMIT) { reject(new Error('内容太大。')); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', () => reject(new Error('没有读成。')));
  });
}

function send(response: http.ServerResponse, status: number, body: string): void {
  if (response.writableEnded) return;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  response.end(body);
}
