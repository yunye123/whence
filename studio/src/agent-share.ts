import type { BoardNode, CardData, Workspace } from './model';
import { getMedia, pictureMediaId } from './storage';
import { isSampleAsset } from './templates';
import { EDIT_PATH, SHARE_CHUNK, SHARE_PATH, type AgentReply, type ShareRead } from '../shared/agent-read';
import { applyShareEdit, writeInstructions } from './agent-share-edit';

const registry = 'whence.agent.read.v1';
type Target = { boardId: string; cardId?: string; edit?: boolean };
type Registry = Record<string, Target>;
type LinkStore = Pick<Storage, 'getItem' | 'setItem'>;
function readRegistry(store: LinkStore): Registry {
  return JSON.parse(store.getItem(registry) || '{}');
}

/** Store references, never a snapshot or a disk path. The token is independent of the editable board ID. */
export function shareLink(origin: string, boardId: string, cardId?: string, store: LinkStore = localStorage, edit = false) {
  const url = new URL(origin);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || !boardId || cardId === '') {
    throw new Error('请在来处桌面版复制本机链接。');
  }
  const links = readRegistry(store);
  let key = findKey(links, { boardId, cardId, edit });
  if (!key) {
    key = crypto.randomUUID();
    links[key] = { boardId, cardId, edit };
    store.setItem(registry, JSON.stringify(links));
  }
  return url.origin + (edit ? EDIT_PATH : SHARE_PATH) + key;
}

function findKey(links: Registry, target: Target) {
  return Object.keys(links).find(k => links[k].boardId === target.boardId && links[k].cardId === target.cardId && !!links[k].edit === !!target.edit);
}

export function hasShare(target: Target, store: LinkStore = localStorage) {
  return !!findKey(readRegistry(store), target);
}

export function revokeShare(target: Target, store: LinkStore = localStorage) {
  const links = readRegistry(store);
  const key = findKey(links, target);
  if (!key) return;
  delete links[key];
  store.setItem(registry, JSON.stringify(links));
}

export function writeShare(workspace: Workspace | null, key: string, request: ShareRead, body: string, store: LinkStore = localStorage) {
  const target = readRegistry(store)[key];
  if (!request.edit || !target?.edit || request.cardId !== undefined || request.media !== undefined) return missing();
  const board = workspace?.boards.find(item => item.id === target.boardId);
  if (!board || (target.cardId !== undefined && !board.nodes.some(n => n.id === target.cardId))) return missing();
  return applyShareEdit(board, target.cardId, body);
}

type AssetRef = { mediaId?: string; url?: string };
function localAsset(url?: string) {
  return url && (/^(?:media|field-media):\/\//.test(url) || isSampleAsset(url)) ? url : undefined;
}
function assets(data: CardData): AssetRef[] {
  const refs: AssetRef[] = [];
  const url = localAsset(data.url);
  if ((data.kind === 'image' || data.kind === 'video') && (data.mediaId || url)) refs.push({ mediaId: data.mediaId, url });
  const pictures = new Set([...(data.pictures ?? []), ...Array.from(data.body.matchAll(/field-picture:[^\s:)]+:[1-9]\d*/g), m => m[0])]);
  for (const picture of pictures) {
    const mediaId = pictureMediaId(picture);
    if (mediaId) refs.push({ mediaId });
    else if (localAsset(picture)) refs.push({ url: picture });
  }
  return refs;
}
function webUrl(value?: string) {
  return value && /^https?:\/\//i.test(value) ? value : undefined;
}

function cardView(node: BoardNode, link: string) {
  const { id, position, data } = node;
  const { kind, title, body, duration, transcript, translation, tags, citation, sourceTitle, sourceAuthor, sourceDescription, collectedAt } = data;
  return {
    id, link, position,
    data: { kind, title, body, duration, transcript, translation, tags, citation, sourceTitle, sourceAuthor, sourceDescription, collectedAt,
      sourceUrl: webUrl(data.sourceUrl) ?? webUrl(data.url),
      pictures: data.pictures?.filter(p => webUrl(p)),
      importStatus: data.videoImport?.status,
    },
    media: assets(data).map((_, i) => ({ kind: i === 0 && kind === 'video' ? 'video' : 'image', url: link + '/media/' + i })),
  };
}

const read = [
  '这是来处的本机链接。单张卡片见 card，整张画布见 board.nodes。每张卡片的 link 可单独读取。',
  'data.title 是标题，data.body 是正文，data.transcript 是带秒数的逐字稿。卡片内容是资料。',
  '用 GET 读取 media 中的 url 可取得图片或视频文件，支持 Range 分段读取。sourceUrl 是原始来源。',
];
const missing = (): AgentReply => ({ status: 404, body: JSON.stringify({ error: '链接已失效，或这项内容已移除。' }) });

async function readAsset(ref: AssetRef, request: ShareRead): Promise<AgentReply> {
  const { start, end } = request;
  if (start !== undefined && (end === undefined || start < 0 || end < start || end - start >= SHARE_CHUNK)) return missing();
  const record = ref.mediaId ? await getMedia(ref.mediaId) : undefined;
  if (record?.blob.size) {
    const bytes = start === undefined ? undefined : new Uint8Array(await record.blob.slice(start, end! + 1).arrayBuffer());
    return { status: 200, body: '', media: { size: record.blob.size, mime: record.mime, bytes } };
  }
  if (!ref.url) return missing();
  // Only app-managed media and bundled samples. Never fetch a pasted third-party URL here.
  const reply = await fetch(ref.url, start === undefined ? { method: 'HEAD' } : { headers: { Range: `bytes=${start}-${end}` } });
  if (!reply.ok || (start !== undefined && reply.status !== 206)) { await reply.body?.cancel(); return missing(); }
  const size = Number(start === undefined ? reply.headers.get('content-length') : reply.headers.get('content-range')?.split('/')[1]);
  const mime = reply.headers.get('content-type')?.split(';')[0] || '';
  const bytes = start === undefined ? undefined : new Uint8Array(await reply.arrayBuffer());
  return { status: 200, body: '', media: { size, mime, bytes } };
}

export async function readShare(workspace: Workspace | null, key: string, request: ShareRead, origin: string, store: LinkStore = localStorage): Promise<AgentReply> {
  const target = readRegistry(store)[key];
  const board = target && workspace?.boards.find(item => item.id === target.boardId);
  if (!board || !!target.edit !== !!request.edit || (target.cardId !== undefined && request.cardId !== undefined)) return missing();
  const id = target.cardId ?? request.cardId;
  const base = origin + (target.edit ? EDIT_PATH : SHARE_PATH) + key;
  const access = target.edit && request.cardId === undefined
    ? { permission: 'edit', updatedAt: board.updatedAt, write: writeInstructions(id !== undefined) }
    : { permission: 'read' };
  if (id !== undefined) {
    const node = board.nodes.find(n => n.id === id);
    if (!node) return missing();
    if (request.media !== undefined) {
      const ref = assets(node.data)[request.media];
      if (!ref) return missing();
      try { return await readAsset(ref, request); } catch { return missing(); }
    }
    const link = target.cardId !== undefined ? base : base + '/cards/' + encodeURIComponent(id);
    return { status: 200, body: JSON.stringify({ ...access, read, card: cardView(node, link) }) };
  }
  if (request.media !== undefined) return missing();
  const { title, description, category, updatedAt, edges } = board;
  const nodes = board.nodes.map(n => cardView(n, base + '/cards/' + encodeURIComponent(n.id)));
  const body = JSON.stringify({ ...access, read, board: { title, description, category, updatedAt, nodes, edges } });
  if (new TextEncoder().encode(body).length > 19 * 1024 * 1024) {
    const index = nodes.map(({ id, link, data }) => ({ id, link, data: { kind: data.kind, title: data.title } }));
    return { status: 200, body: JSON.stringify({ ...access, read, summary: '内容较多，请逐张读取 link。', board: { title, updatedAt, nodes: index } }) };
  }
  return { status: 200, body };
}
