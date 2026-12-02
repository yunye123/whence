import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { handleAgentBoardRequest, type AskAgentBoard } from './agent-board-server';

const ORIGIN_FILE = 'desktop-origin.json';
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8', '.gz': 'application/gzip',
};

/** Installed apps keep one HTTP origin per profile, including after an upgrade. */
export async function startDesktopServer(options: { root: string; userData: string; ask: AskAgentBoard }): Promise<{ url: string; close: () => Promise<void> }> {
  const root = await fs.realpath(options.root);
  await fs.access(path.join(root, 'index.html'));
  await fs.mkdir(options.userData, { recursive: true });
  const originFile = path.join(options.userData, ORIGIN_FILE);
  let savedPort = 0;
  try {
    const saved = JSON.parse(await fs.readFile(originFile, 'utf8')) as { version?: unknown; port?: unknown };
    if (saved?.version !== 1 || !Number.isInteger(saved.port) || Number(saved.port) < 1024 || Number(saved.port) > 65535) throw new Error('invalid port');
    savedPort = Number(saved.port);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('来处的本地地址记录无法读取。资料已保留，请恢复 desktop-origin.json 后重试；不会自动更换资料来源。');
    const stored = await fs.readdir(path.join(options.userData, 'IndexedDB')).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    });
    if (stored.length) throw new Error('已有 IndexedDB 资料，但缺少 desktop-origin.json。启动已停止，请恢复完整资料目录及该文件。旧版资料请先在旧版导出，再导入独立的新资料目录。');
  }
  let origin = '';
  const server = http.createServer((request, response) => {
    void serve(request, response, root, origin, options.ask).catch(() => {
      if (response.headersSent) response.destroy();
      else send(response, 500, '无法读取应用文件。');
    });
  });
  await new Promise<void>((resolve, reject) => {
    const failed = (error: NodeJS.ErrnoException) => reject(new Error(savedPort
      ? `来处的本地端口 ${savedPort} 无法使用（${error.code || error.message}）。请关闭占用该端口的程序后重试；资料已保留，不会连接未知服务或切换到空工作区。`
      : `来处的本地地址无法打开（${error.code || error.message}）。`));
    server.once('error', failed);
    server.listen({ host: '127.0.0.1', port: savedPort, exclusive: true }, () => {
      server.removeListener('error', failed);
      resolve();
    });
  });
  let closing: Promise<void> | undefined;
  const close = () => closing ??= new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('来处的本地地址没有打开。');
    origin = `http://127.0.0.1:${address.port}`;
    if (!savedPort) await fs.writeFile(originFile, JSON.stringify({ version: 1, port: address.port }), { flag: 'wx', mode: 0o600 });
    return { url: `${origin}/`, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function serve(request: http.IncomingMessage, response: http.ServerResponse, root: string, origin: string, ask: AskAgentBoard): Promise<void> {
  const remote = request.socket.remoteAddress;
  const local = remote === '127.0.0.1' || remote === '::ffff:127.0.0.1';
  if (!origin || !local || request.headers.host !== origin.slice('http://'.length)
    || (request.headers.origin && request.headers.origin !== origin)
    || request.headers['sec-fetch-site'] === 'cross-site') {
    send(response, 403, '只接受来处的本机地址。'); return;
  }
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('Cache-Control', 'no-cache');
  const raw = (request.url || '/').split('?')[0];
  let pathname: string;
  try { pathname = decodeURIComponent(raw); }
  catch { send(response, 400, '无效的文件地址。'); return; }
  if (!pathname.startsWith('/') || pathname.startsWith('//') || /[\\\u0000:]/.test(pathname)
    || pathname.split('/').some(part => part === '.' || part === '..')) {
    send(response, 403, '无法访问这个文件。'); return;
  }
  if (pathname === '/agent/boards' || pathname.startsWith('/agent/boards/')) {
    await handleAgentBoardRequest(request, response, ask); return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD'); send(response, 405, '只接受读取应用文件。'); return;
  }
  let file: string;
  try { file = await fs.realpath(path.join(root, pathname === '/' ? 'index.html' : pathname.slice(1))); }
  catch { send(response, 404, '应用文件不存在。'); return; }
  const relative = path.relative(root, file);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    send(response, 403, '无法访问这个文件。'); return;
  }
  const stat = await fs.stat(file);
  if (!stat.isFile()) { send(response, 404, '应用文件不存在。'); return; }
  response.setHeader('Content-Type', MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream');
  response.setHeader('Accept-Ranges', 'bytes');
  let start = 0; let end = stat.size - 1;
  const range = request.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const valid = match && (match[1] || match[2]) && match.slice(1).every(value => !value || Number.isSafeInteger(Number(value)));
    if (valid) {
      if (!match[1]) start = Number(match[2]) > 0 ? Math.max(0, stat.size - Number(match[2])) : stat.size;
      else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
    }
    if (!valid || start > end || start >= stat.size) {
      response.setHeader('Content-Range', `bytes */${stat.size}`); send(response, 416, '请求的范围不存在。'); return;
    }
    response.statusCode = 206;
    response.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
  }
  response.setHeader('Content-Length', Math.max(0, end - start + 1));
  if (request.method === 'HEAD' || stat.size === 0) { response.end(); return; }
  const stream = createReadStream(file, { start, end });
  stream.once('error', () => response.destroy());
  response.once('close', () => stream.destroy());
  stream.pipe(response);
}

function send(response: http.ServerResponse, status: number, message: string): void {
  response.statusCode = status;
  response.setHeader('Content-Type', 'text/plain; charset=utf-8');
  response.setHeader('Content-Length', Buffer.byteLength(message));
  response.end(message);
}
