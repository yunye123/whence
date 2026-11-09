import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startDesktopServer } from '../native/desktop-server';

const boardId = '11111111-1111-4111-8111-111111111111';
const unusedBoard = async () => ({ status: 404, body: '{}' });

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'whence-desktop-'));
  const root = path.join(directory, 'dist');
  const userData = path.join(directory, 'profile');
  await fs.mkdir(path.join(root, 'assets'), { recursive: true });
  await fs.writeFile(path.join(root, 'index.html'), '<!doctype html><title>来处</title>');
  return { directory, root, userData, ask: unusedBoard };
}

function request(url: string, pathname: string, headers: Record<string, string> = {}, method = 'GET', body = ''): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { path: pathname, method, headers }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('installed frontend keeps its profile origin across restarts and refuses an occupied port', async () => {
  const options = await fixture();
  let server = await startDesktopServer(options);
  const url = server.url;
  const originFile = path.join(options.userData, 'desktop-origin.json');
  const saved = await fs.readFile(originFile, 'utf8');
  try {
    assert.equal(new URL(url).hostname, '127.0.0.1');
    assert.deepEqual(JSON.parse(saved), { version: 1, port: Number(new URL(url).port) });
    await server.close();
    server = await startDesktopServer(options);
    assert.equal(server.url, url);
    assert.equal((await request(server.url, '/')).status, 200);
    await server.close();
    let visits = 0;
    const stranger = http.createServer((_req, res) => { visits++; res.end('unknown service'); });
    await new Promise<void>((resolve, reject) => {
      stranger.once('error', reject);
      stranger.listen(Number(new URL(url).port), '127.0.0.1', resolve);
    });
    try {
      await assert.rejects(startDesktopServer(options), /不会连接未知服务或切换到空工作区/);
      assert.equal(visits, 0);
      assert.equal(await fs.readFile(originFile, 'utf8'), saved);
    } finally { await new Promise<void>((resolve, reject) => stranger.close(error => error ? reject(error) : resolve())); }
  } finally { await server.close(); await fs.rm(options.directory, { recursive: true, force: true }); }
});

test('an unreadable saved origin is kept and stops startup without assigning a new one', async () => {
  const options = await fixture();
  const originFile = path.join(options.userData, 'desktop-origin.json');
  try {
    await fs.mkdir(options.userData);
    for (const invalid of ['{', '{"version":1,"port":80}', '{"version":2,"port":5178}', '{"version":1,"port":"5178"}']) {
      await fs.writeFile(originFile, invalid);
      await assert.rejects(startDesktopServer(options), /本地地址记录无法读取/);
      assert.equal(await fs.readFile(originFile, 'utf8'), invalid);
    }
  } finally { await fs.rm(options.directory, { recursive: true, force: true }); }
});

test('a missing origin never assigns a new port over an existing IndexedDB profile', async () => {
  const options = await fixture();
  const indexedDB = path.join(options.userData, 'IndexedDB');
  const originFile = path.join(options.userData, 'desktop-origin.json');
  const oldData = path.join(indexedDB, 'http_127.0.0.1_5178.indexeddb.leveldb');
  try {
    await fs.mkdir(oldData, { recursive: true });
    const saved = Buffer.from('existing workspace bytes');
    await fs.writeFile(path.join(oldData, 'CURRENT'), saved);
    await assert.rejects(startDesktopServer(options), /已有 IndexedDB 资料.*恢复完整资料目录/);
    assert.equal(await fs.stat(originFile).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error)), null);
    assert.deepEqual(await fs.readFile(path.join(oldData, 'CURRENT')), saved);
    assert.deepEqual(await fs.readdir(indexedDB), [path.basename(oldData)]);
    await fs.rm(oldData, { recursive: true });
    const server = await startDesktopServer(options);
    try { assert.equal((await request(server.url, '/')).status, 200, 'an empty IndexedDB folder is safe for a first launch'); }
    finally { await server.close(); }
  } finally { await fs.rm(options.directory, { recursive: true, force: true }); }
});

test('installed frontend serves its built assets, video ranges, and HEAD without an HTML fallback', async () => {
  const options = await fixture();
  const video = Buffer.from('0123456789');
  await fs.writeFile(path.join(options.root, 'assets', 'sample.mp4'), video);
  await fs.writeFile(path.join(options.root, 'assets', 'app.js'), 'export const ready = true;');
  await fs.writeFile(path.join(options.root, 'assets', 'app.css'), 'body { color: black; }');
  await fs.writeFile(path.join(options.root, 'assets', 'font.woff2'), Buffer.from('font'));
  const server = await startDesktopServer(options);
  try {
    const page = await request(server.url, '/');
    assert.match(String(page.headers['content-type']), /text\/html/);
    assert.match(page.body.toString(), /来处/);
    for (const [name, mime] of [['app.js', 'application/javascript'], ['app.css', 'text/css'], ['font.woff2', 'font/woff2']]) {
      const asset = await request(server.url, `/assets/${name}`);
      assert.equal(asset.status, 200);
      assert.ok(String(asset.headers['content-type']).startsWith(mime));
    }
    const full = await request(server.url, '/assets/sample.mp4');
    assert.equal(full.headers['content-type'], 'video/mp4');
    assert.deepEqual(full.body, video);
    const range = await request(server.url, '/assets/sample.mp4', { range: 'bytes=2-5' });
    assert.equal(range.status, 206);
    assert.equal(range.headers['content-range'], 'bytes 2-5/10');
    assert.equal(range.headers['content-length'], '4');
    assert.equal(range.body.toString(), '2345');
    assert.equal((await request(server.url, '/assets/sample.mp4', { range: 'bytes=-3' })).body.toString(), '789');
    assert.equal((await request(server.url, '/assets/sample.mp4', { range: 'bytes=8-' })).body.toString(), '89');
    const head = await request(server.url, '/assets/sample.mp4', {}, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-length'], '10');
    assert.equal(head.body.length, 0);
    for (const invalid of ['bytes=10-', 'bytes=5-2', 'bytes=-0', 'bytes=0-1,5-6', 'bytes=-999999999999999999999999']) {
      const rejected = await request(server.url, '/assets/sample.mp4', { range: invalid });
      assert.equal(rejected.status, 416, invalid);
      assert.equal(rejected.headers['content-range'], 'bytes */10');
    }
    assert.equal((await request(server.url, '/assets/missing.js')).status, 404);
    assert.equal((await request(server.url, '/', {}, 'POST')).status, 405);
  } finally { await server.close(); await fs.rm(options.directory, { recursive: true, force: true }); }
});

test('the installed origin exposes the existing live-canvas GET and PUT route', async () => {
  const options = await fixture();
  const seen: { id: string; method: string; body: string }[] = [];
  const server = await startDesktopServer({ ...options, ask: async (id, method, body) => {
    seen.push({ id, method, body });
    return { status: 200, body: method === 'GET' ? JSON.stringify({ board: { id }, read: ['GET'], write: ['PUT'] }) : body };
  } });
  try {
    const read = await request(server.url, `/agent/boards/${boardId}`);
    assert.equal(read.status, 200);
    assert.equal(JSON.parse(read.body.toString()).board.id, boardId);
    const body = JSON.stringify({ board: { id: boardId, name: '修改后的画布' } });
    const write = await request(server.url, `/agent/boards/${boardId}`, { origin: new URL(server.url).origin, 'content-type': 'application/json' }, 'PUT', body);
    assert.equal(write.status, 200);
    assert.equal(write.body.toString(), body);
    assert.deepEqual(seen, [{ id: boardId, method: 'GET', body: '' }, { id: boardId, method: 'PUT', body }]);
    assert.equal((await request(server.url, '/agent/boards/not-a-board')).status, 404);
  } finally { await server.close(); await fs.rm(options.directory, { recursive: true, force: true }); }
});

test('installed frontend rejects foreign hosts/origins and paths outside the distribution', async t => {
  const options = await fixture();
  await fs.writeFile(path.join(options.directory, 'secret.txt'), 'private');
  let symlink = false;
  try { await fs.symlink(path.join(options.directory, 'secret.txt'), path.join(options.root, 'escape.txt')); symlink = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error; t.diagnostic('File symlink creation is unavailable on this Windows runner.'); }
  let boardRequests = 0;
  const server = await startDesktopServer({ ...options, ask: async () => { boardRequests++; return { status: 200, body: '{}' }; } });
  try {
    const boundaries: Record<string, string>[] = [{ host: 'evil.example' }, { host: `localhost:${new URL(server.url).port}` }, { origin: 'https://evil.example' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }];
    for (const headers of boundaries) {
      assert.equal((await request(server.url, '/', headers)).status, 403);
      assert.equal((await request(server.url, `/agent/boards/${boardId}`, headers, 'PUT', '{}')).status, 403);
    }
    assert.equal(boardRequests, 0);
    for (const pathname of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/%2e%2e/%2e%2e/secret.txt', '/assets%5c..%5c..%5csecret.txt', '//elsewhere/secret.txt', '/C:/secret.txt']) {
      assert.equal((await request(server.url, pathname)).status, 403, pathname);
    }
    assert.equal((await request(server.url, '/bad%ZZ')).status, 400);
    if (symlink) assert.equal((await request(server.url, '/escape.txt')).status, 403);
  } finally { await server.close(); await fs.rm(options.directory, { recursive: true, force: true }); }
});
