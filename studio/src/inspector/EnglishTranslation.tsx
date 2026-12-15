import { useEffect, useMemo, useRef, useState } from 'react';
import {
  acceptTranslationUpdates, applySurfaceTranslation, surfaceTranslation, translationNotice,
  type SurfaceTranslation, type TranslationSurface, type TranslationUpdate,
} from '../english-translation';
import type { CardData } from '../model';
import { requestTranslationSettings } from '../app/dialog-openers';
import { articlePictures, inlinePicture, pictureCache, translatePictures, type PictureMap } from '../picture-translation';
import { pictureMediaId } from '../storage';
import { TranslatedPicture } from './TranslatedPicture';

type MediaUrl = (id?: string) => string | undefined;
const emptyIds: string[] = [];

function illustratedText(text: string, ids: string[], pictures: PictureMap, getMediaUrl?: MediaUrl) {
  if (!ids.length) return text;
  const parts = [];
  const remaining = new Set(ids);
  function figure(id: string, alt: string, key: number) {
    const src = ids.includes(id) && getMediaUrl?.(id);
    return src ? <TranslatedPicture key={key} src={src} alt={alt} picture={pictures.get(id)} /> : alt;
  }
  let start = 0;
  for (const match of text.matchAll(inlinePicture)) {
    const id = pictureMediaId(match[2])!;
    parts.push(text.slice(start, match.index), figure(id, match[1], parts.length));
    remaining.delete(id);
    start = match.index + match[0].length;
  }
  parts.push(text.slice(start));
  for (const id of remaining) parts.push(figure(id, '配图', parts.length));
  return parts;
}

/**
 * The one control that asks the desktop process to translate English into Chinese.
 * The request itself lives in english-translation.ts.
 */
export function EnglishTranslation({
  job, existing, readOnly = false, suspended = false, onTranslated, ids = emptyIds, getMediaUrl,
}: {
  job: SurfaceTranslation | null;
  existing?: string;
  ids?: string[];
  getMediaUrl?: MediaUrl;
  readOnly?: boolean;
  suspended?: boolean;
  onTranslated: (updates: TranslationUpdate[]) => void;
}) {
  const [status, setStatus] = useState('');
  const [running, setRunning] = useState(false);
  const alive = useRef(true);
  const latestSegments = useRef(job?.segments ?? []);
  const onTranslatedRef = useRef(onTranslated);
  latestSegments.current = job?.segments ?? [];
  onTranslatedRef.current = onTranslated;
  const [pictures, setPictures] = useState<PictureMap>(new Map());
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    if (ids.length) void Promise.all(ids.map(async id => [id, await pictureCache(id).catch(() => undefined)] as const))
      .then(rows => {
        const cached: PictureMap = new Map();
        for (const [id, item] of rows) if (item) cached.set(id, item);
        if (!cancelled) setPictures(cached);
      });
    return () => { cancelled = true; alive.current = false; };
  }, [ids]);
  if (!job && !ids.length) return null;

  const missing = job?.segments.filter(segment => !job.translatedIds.includes(segment.id)) ?? [];
  const sending = missing.length ? missing : job?.segments ?? [];
  const needsPictures = ids.some(id => !pictures.has(id) || pictures.get(id)!.regions.some(r => !r.zh));
  const picturesOnly = !job || (!!existing && needsPictures);
  const action = running ? '正在翻译…' : picturesOnly ? needsPictures ? '翻译配图' : '配图已处理'
    : missing.length === 0 ? '重新翻译' : missing.length < job.segments.length ? '继续翻译' : '译成中文';
  const bridge = globalThis.window?.fieldTranslate;
  const desktop = !!bridge;
  const disabled = readOnly || suspended || running || (!job && !needsPictures);
  const title = readOnly ? '此窗口只读'
    : suspended ? '请等当前任务结束后再翻译'
      : desktop ? '把这段英语译成简体中文，原文保留'
        : '翻译需要来处桌面版';

  const run = async () => {
    if (disabled) return;
    const current = globalThis.window?.fieldTranslate;
    if (!current) {
      setStatus('翻译需要来处桌面版。');
      return;
    }
    const sent = picturesOnly ? [] : sending.map(segment => ({ ...segment }));
    setRunning(true);
    setStatus(sent.length > 1 ? `正在翻译 ${sent.length} 段…` : '正在翻译…');
    let notice = '';
    try {
      if (job && sent.length) {
        const result = await current.translate({
          segments: sent,
          contentType: job.contentType,
          contextTitle: job.contextTitle,
          targetLanguage: 'zh',
        });
        if (!alive.current) return;
        const judged = acceptTranslationUpdates(sent, result, id => latestSegments.current.find(segment => segment.id === id)?.text, job.maxLength);
        if (judged.updates.length) onTranslatedRef.current(judged.updates);
        notice = translationNotice(judged.updates.length, judged.stale, judged.tooLong, judged.empty, result.error);
        if (judged.stale || (!judged.updates.length && result.error)) { setStatus(notice); return; }
      }
      if (ids.length && needsPictures) {
        const result = await translatePictures(ids, job?.contextTitle ?? '', current, async id => {
          const url = getMediaUrl?.(id);
          if (!url?.startsWith('blob:')) throw new Error('配图未加载');
          const blob = await (await fetch(url)).blob();
          if (!blob.type.startsWith('image/') || blob.size > 8 * 1024 * 1024) throw new Error('图片不可用');
          return new Uint8Array(await blob.arrayBuffer());
        }, setStatus);
        if (!alive.current) return;
        setPictures(result.pictures);
        notice += result.notice;
      }
      setStatus(notice || '配图已处理。');
    } catch (error) {
      if (alive.current) setStatus(error instanceof Error && error.message ? error.message : '翻译失败。');
    } finally {
      if (alive.current) setRunning(false);
    }
  };

  return <div className={`inspector-translation${job?.surface === 'transcript' ? ' inspector-translation--transcript' : ''}`}>
    {(existing?.trim() || [...pictures.values()].some(p => p.regions.some(r => r.zh))) && <details className="inspector-translation__result" open>
      <summary>译文</summary>
      <div className="inspector-translation__text" lang="zh-CN">{illustratedText(existing ?? '', ids, pictures, getMediaUrl)}</div>
    </details>}
    <div className="inspector-translation__actions">
      <button type="button" className="btn btn--sm btn--line" disabled={disabled} title={title} aria-busy={running || undefined} onClick={() => void run()}>{action}</button>
      {ids.length > 0 && <span className="inspector-translation__hint">{ids.length} 张配图 · 本机识图，仅发送文字翻译</span>}
      {desktop && <button type="button" className="btn btn--sm btn--line" onClick={() => requestTranslationSettings()}>翻译密钥</button>}
      {!desktop && <span className="inspector-translation__hint">需在桌面版配置密钥</span>}
    </div>
    {status && <p className="inspector-translation__status" role="status">{status}</p>}
  </div>;
}

export function TranslationForCard({
  data, surface, nodeId, readOnly = false, suspended = false, showExisting = true, update, getMediaUrl,
}: {
  data: CardData;
  getMediaUrl?: MediaUrl;
  surface: TranslationSurface;
  nodeId: string;
  readOnly?: boolean;
  suspended?: boolean;
  /** The watch page already shows a description's Chinese in 简介. */
  showExisting?: boolean;
  update: (id: string, patch: Partial<CardData>) => boolean;
}) {
  const dataRef = useRef(data);
  const ids = useMemo(() => getMediaUrl ? articlePictures(data) : emptyIds, [data.kind, data.body, data.pictures, !!getMediaUrl]);
  dataRef.current = data;
  return <EnglishTranslation
    key={nodeId}
    ids={ids}
    getMediaUrl={getMediaUrl}
    job={ids.length && !/[a-z]{2}/i.test(data.body.replace(inlinePicture, '')) ? null : surfaceTranslation(data, surface)}
    existing={showExisting && surface !== 'transcript' ? data.translation : undefined}
    readOnly={readOnly}
    suspended={suspended}
    onTranslated={updates => {
      const next = applySurfaceTranslation(dataRef.current, surface, updates);
      if (next) update(nodeId, next);
    }}
  />;
}
