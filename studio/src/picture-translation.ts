import type { CardData } from './model';
import type { FieldTranslateAPI } from '../native/contracts';
import { pictureMediaId } from './storage';

export interface Box { x: number; y: number; w: number; h: number; text: string }
export interface PictureScan { width: number; height: number; lines: Box[] }
export interface Region extends Box { rows: Box[]; zh?: string }
export interface PictureTranslation { width: number; height: number; regions: Region[] }

export const inlinePicture = /!\[([^\]\n]*)\]\((field-picture:[^\s:)]+:[1-9]\d*)\)/g;
export function articlePictures(data: CardData): string[] {
  if (data.kind !== 'link' && data.kind !== 'note') return [];
  const refs = [...(data.pictures || []), ...Array.from(data.body.matchAll(inlinePicture), m => m[2])];
  return [...new Set(refs.map(pictureMediaId).filter((id): id is string => !!id))];
}

/** Join wrapped prose, keeping chart columns, short labels and rotated axes separate. */
export function pictureRegions(scan: PictureScan): Region[] {
  const result: Region[] = [];
  for (const line of scan.lines) {
    const { x, y, w, h, text } = line;
    if (w < 3 || h < 3 || (text.match(/[a-z]/gi)?.length ?? 0) < 2 || /[\u3400-\u9fff]/.test(text)) continue;
    const prev = result.at(-1);
    const last = prev?.rows.at(-1);
    if (prev && last && last.w > scan.width * 0.34 && last.w > 5 * last.h &&
        Math.abs(last.x - x) < h * 0.65 && Math.abs(last.h - h) < h * 0.35 &&
        y - last.y > h * 0.65 && y - last.y - last.h < h * 0.58 && w > h) {
      const right = Math.max(prev.x + prev.w, x + w);
      prev.x = Math.min(prev.x, x);
      prev.w = right - prev.x;
      prev.h = y + h - prev.y;
      prev.text += ' ' + text;
      prev.rows.push(line);
    } else result.push({ ...line, rows: [line] });
  }
  return result;
}

// Local cache only. No original image bytes, paths or credentials in the cache.
let database: Promise<IDBDatabase> | undefined;
export async function pictureCache(key: string, value?: PictureTranslation): Promise<PictureTranslation | undefined> {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('whence-picture-translations', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('regions');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('regions', value ? 'readwrite' : 'readonly');
    const store = tx.objectStore('regions');
    const request = value ? store.put(value, key) : store.get(key);
    tx.oncomplete = () => resolve(value ?? request.result);
    tx.onabort = () => reject(tx.error);
  });
}

export type PictureMap = Map<string, PictureTranslation>;

export async function translatePictures(ids: string[], title: string, bridge: FieldTranslateAPI,
    load: (id: string) => Promise<Uint8Array>, report: (status: string) => void,
    cache = pictureCache): Promise<{ pictures: PictureMap; notice: string }> {
  const pictures: PictureMap = new Map();
  const read = async (id: string) => cache(id).catch(() => undefined);
  let unsaved = false;
  const save = async (id: string, item: PictureTranslation) => {
    pictures.set(id, item);
    await cache(id, item).catch(() => { unsaved = true; });
  };
  let error = '';
  let cursor = 0;
  while (cursor < ids.length) {
    const fresh: { id: string; bytes: Uint8Array }[] = [];
    let size = 0;
    report('正在本机识别配图 ' + (cursor + 1) + ' / ' + ids.length + '…');
    while (cursor < ids.length && fresh.length < 12 && size <= 24 * 1024 * 1024) {
      const id = ids[cursor++];
      const cached = await read(id);
      if (cached) { pictures.set(id, cached); continue; }
      try {
        const bytes = await load(id);
        if (bytes.byteLength && bytes.byteLength <= 8 * 1024 * 1024) {
          size += bytes.length;
          fresh.push({ id, bytes });
        }
      } catch { /* A missing image must not block the other pictures. */ }
    }
    if (!fresh.length) continue;
    try {
      if (!bridge.scanPictures) throw new Error('当前桌面版不支持配图识别。');
      const scans = await bridge.scanPictures(fresh.map(f => f.bytes));
      for (const [i, scan] of scans.entries()) {
        if (scan) await save(fresh[i].id, { width: scan.width, height: scan.height, regions: pictureRegions(scan) });
      }
    } catch (e) { error = e instanceof Error ? e.message : '本地识图失败。'; }
  }
  const missing = new Map<string, Region[]>();
  for (const item of pictures.values()) for (const region of item.regions) {
    if (!region.zh) {
      const matches = missing.get(region.text) ?? [];
      matches.push(region);
      missing.set(region.text, matches);
    }
  }
  if (missing.size) {
    report('正在翻译配图中的 ' + missing.size + ' 处文字…');
    const segments = Array.from(missing.keys(), (text, i) => ({ id: 'pic-' + i, text }));
    try {
      const result = await bridge.translate({ contentType: 'pictureBatch', targetLanguage: 'zh', contextTitle: title, segments });
      const translated = new Map(result.segments.map(r => [r.id, r.text]));
      for (const segment of segments) {
        const zh = translated.get(segment.id)?.trim();
        if (zh && /[\u3400-\u9fff]/.test(zh)) for (const region of missing.get(segment.text)!) region.zh = zh;
      }
      if (result.error) error = result.error;
      for (const [id, item] of pictures) await save(id, item);
    } catch { error = '配图翻译失败，请重试。'; }
  }
  const complete = [...pictures.values()].filter(p => p.regions.length && p.regions.every(r => r.zh)).length;
  const empty = [...pictures.values()].filter(p => !p.regions.length).length;
  const failed = ids.length - complete - empty;
  return { pictures, notice: [
    complete ? complete + ' 张配图已翻译。' : '',
    empty ? empty + ' 张未识别到英文。' : '',
    failed ? failed + ' 张未完全译出，未译处保留原文。' : '',
    error, unsaved ? '本次配图译文未能缓存。' : '',
  ].join('') };
}
