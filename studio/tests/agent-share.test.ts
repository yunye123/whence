import assert from 'node:assert/strict';
import test from 'node:test';
import { startAgentBoardServer } from '../native/agent-board-server';
import { readShare, revokeShare, shareLink, writeShare } from '../src/agent-share';
import { createBoard } from '../src/templates';
import { createNode } from '../src/board-utils';
import { SHARE_CHUNK } from '../shared/agent-read';
import type { Workspace } from '../src/model';

function storage() {
  const entries = new Map<string, string>();
  return { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => entries.set(key, value) };
}

test('a read link stays on the selected card, including when a different board is active', async () => {
  const store = storage(), board = createBoard('blank'), other = createBoard('blank');
  const video = createNode('video'), sibling = createNode('note');
  video.data.title = '课堂'; video.data.body = '原始正文';
  video.data.nativeDirectory = 'private-dir';
  video.data.url = 'media://source/media/test.mp4';
  video.data.transcript = [{ id: 'line', start: 1, end: 2, text: '第一句' }];
  sibling.data.body = 'private-text';
  board.nodes = [video, sibling];
  const ws: Workspace = { schema: 1, activeBoardId: other.id, boards: [other, board] };
  const server = await startAgentBoardServer(async (key, method, _body, share) => {
    assert.equal(method, 'GET');
    assert.ok(share);
    return readShare(ws, key, share, origin, store);
  });
  const origin = 'http://127.0.0.1:' + server.port;
  try {
    const link = shareLink(origin, board.id, video.id, store);
    assert.equal(link, shareLink(origin, board.id, video.id, store));
    assert.ok(!link.includes(board.id));
    const view = await (await fetch(link)).json();
    assert.equal(view.card.data.transcript[0].text, '第一句');
    assert.equal(view.card.media[0].url, link + '/media/0');
    assert.doesNotMatch(JSON.stringify(view), /private-dir|private-text|media:\/\/|"write"/);
    assert.equal((await fetch(link + '/cards/' + sibling.id)).status, 404);
    assert.equal((await fetch(link, { method: 'PUT', body: '{}' })).status, 405);
    video.data.body = '更新正文';
    assert.equal((await (await fetch(link)).json()).card.data.body, '更新正文');
    const all = shareLink(origin, board.id, undefined, store);
    assert.notEqual(all, link);
    const full = await (await fetch(all)).json();
    assert.equal(full.board.nodes.length, 2);
    assert.equal((await (await fetch(full.board.nodes[1].link)).json()).card.data.body, 'private-text');
    assert.equal((await fetch(all, { method: 'PUT', body: '{}' })).status, 405);
    board.nodes = [sibling];
    assert.equal((await fetch(link)).status, 404);
    ws.boards = [other];
    assert.equal((await fetch(all)).status, 404);
    assert.throws(() => shareLink('https://example.org', other.id, undefined, store));
  } finally { await server.close(); }
});

test('edit access is separate, revocable and checked against the current version and exact card', async () => {
  const store = storage(), board = createBoard('blank'), other = createBoard('blank');
  const note = createNode('note'), sibling = createNode('video');
  note.data.body = 'before'; note.data.translation = '旧译文';
  sibling.data.nativeDirectory = 'local-only';
  board.nodes = [note, sibling];
  const ws: Workspace = { schema: 1, activeBoardId: other.id, boards: [board, other] };
  const server = await startAgentBoardServer(async (key, method, body, share) => {
    assert.ok(share);
    if (method === 'GET') return readShare(ws, key, share, origin, store);
    const change = writeShare(ws, key, share, body, store);
    if ('status' in change) return change;
    ws.boards[0] = change.after;
    return { status: 200, body: '{}' };
  });
  const origin = 'http://127.0.0.1:' + server.port;
  const put = async (link: string, patch: unknown) => (await fetch(link, { method: 'PUT', body: JSON.stringify(patch) })).status;
  try {
    const read = shareLink(origin, board.id, note.id, store);
    const edit = shareLink(origin, board.id, note.id, store, true);
    const fake = read.replace('/read/', '/edit/');
    const { updatedAt, write, card } = await (await fetch(edit)).json();
    assert.equal(card.id, note.id);
    assert.equal(updatedAt, board.updatedAt);
    assert.ok(write.length);
    assert.equal(await put(fake, { updatedAt, title: 'no' }), 404);
    assert.equal(await put(edit + '/cards/' + sibling.id, { updatedAt, title: 'no' }), 405);
    assert.equal(await put(edit, { updatedAt, id: sibling.id, body: 'no' }), 400);
    assert.equal(await put(edit, { updatedAt, body: 'field-picture:private:1' }), 400);
    assert.equal(await put(edit, { updatedAt, body: 'edited' }), 200);
    assert.equal(await put(edit, { updatedAt, body: 'stale' }), 409);
    assert.equal(ws.boards[0].nodes[0].data.body, 'edited');
    assert.equal(ws.boards[0].nodes[0].data.translation, undefined);
    assert.equal(ws.boards[0].nodes[1], sibling);
    assert.equal(ws.activeBoardId, other.id);
    revokeShare({ boardId: board.id, cardId: note.id, edit: true }, store);
    assert.equal((await fetch(edit)).status, 404);
    assert.equal(await put(edit, { updatedAt: ws.boards[0].updatedAt, body: 'no' }), 404);
    assert.equal((await (await fetch(read)).json()).card.data.body, 'edited');
    assert.notEqual(shareLink(origin, board.id, note.id, store, true), edit);
  } finally { await server.close(); }
});

test('board edits batch summaries and card changes atomically without replacing private media or task state', () => {
  const store = storage(), board = createBoard('blank'), video = createNode('video');
  video.data.nativeDirectory = 'private-dir';
  board.nodes = [video];
  const ws: Workspace = { schema: 1, activeBoardId: board.id, boards: [board] };
  const key = shareLink('http://127.0.0.1:5321', board.id, undefined, store, true).split('/').at(-1)!;
  const submit = (patch: object) => writeShare(ws, key, { edit: true }, JSON.stringify({ updatedAt: board.updatedAt, ...patch }), store);
  for (const patch of [{ cards: [{ id: video.id, nativeDirectory: 'bad' }] }, { title: 'no', cards: [{ id: 'missing', title: 'no' }] },
    { addNotes: [{ body: 'field-picture:secret:1' }] }, { cards: [{ id: video.id, body: 'x' }, { id: video.id, body: 'y' }] }]) {
    const result = submit(patch);
    assert.ok('status' in result && result.status === 400);
  }
  const result = submit({ title: '课程', cards: [{ id: video.id, body: '重点', position: { x: 42, y: 58 } }], addNotes: [{ title: '摘要', body: '总结' }] });
  assert.ok('after' in result);
  assert.equal(result.after.title, '课程');
  assert.equal(result.after.nodes[0].data.nativeDirectory, 'private-dir');
  assert.equal(result.after.nodes[0].position.x, 42);
  assert.equal(result.after.nodes[1].data.body, '总结');
  assert.equal(result.before.nodes.length, 1);
  assert.equal(result.before.nodes[0].data.body, '');
});

test('video bytes stream in bounded chunks, including suffixes and a range crossing a chunk boundary', async () => {
  const bytes = Buffer.alloc(SHARE_CHUNK + 81, 0x1b);
  bytes[SHARE_CHUNK] = 99;
  const server = await startAgentBoardServer(async (_key, _method, _body, share) => {
    assert.equal(share?.media, 0);
    if (share?.start !== undefined) assert.ok(share.end! - share.start < SHARE_CHUNK);
    return { status: 200, body: '', media: { size: bytes.length, mime: 'video/mp4',
      bytes: share?.start === undefined ? undefined : bytes.subarray(share.start, share.end! + 1) } };
  });
  try {
    const url = `http://127.0.0.1:${server.port}/agent/boards/read/${crypto.randomUUID()}/media/0`;
    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(head.headers.get('content-length'), String(bytes.length));
    assert.deepEqual(Buffer.from(await (await fetch(url)).arrayBuffer()), bytes);
    const part = await fetch(url, { headers: { Range: `bytes=${SHARE_CHUNK-1}-${SHARE_CHUNK+1}` } });
    assert.equal(part.status, 206);
    assert.deepEqual([...new Uint8Array(await part.arrayBuffer())], [27, 99, 27]);
    const tail = await fetch(url, { headers: { Range: 'bytes=-5' } });
    assert.equal((await tail.arrayBuffer()).byteLength, 5);
    assert.equal((await fetch(url, { headers: { Range: 'bytes=99999999-' } })).status, 416);
    assert.equal((await fetch(url, { method: 'PUT' })).status, 405);
  } finally { await server.close(); }
});
