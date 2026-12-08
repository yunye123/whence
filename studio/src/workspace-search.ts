import type { BoardNode, CardKind, Workspace } from './model';
import { getSourceUrl } from './media-source';

export type SearchScope = 'workspace' | 'board';
export type SearchField = 'title' | 'body' | 'citation' | 'transcript' | 'originalTranscript' | 'tags' | 'source';
export interface WorkspaceSearchHit {
  boardId: string; boardTitle: string; nodeId: string; kind: CardKind; title: string;
  field: SearchField; excerpt: string; ranges: { start: number; end: number }[]; time?: number;
  /**
   * 正文命中（field 'body'）在 LF 规范化正文里的绝对位置（UTF-16，与 K9-13 的阅读偏移同一口径），
   * 打开后据此定位、加 mark（CORE-05）。摘要里的 ranges 只相对 excerpt。
   */
  bodyStart?: number; bodyEnd?: number;
  /** 同一张卡片的第几处命中（从 0 起；正文按行、逐字稿按句各算一处），与这张卡片一共有几处。只列前 MAX_SPOTS 处。 */
  spot?: number; spots?: number;
}

/** 一张卡片在“原文位置”里最多列出几处命中，多出的写成“还有 N 处”（DLG-02）。 */
export const MAX_SPOTS = 3;

interface OffsetMap {
  folded: string;
  starts: Uint32Array;
  ends: Uint32Array;
  boundaries: ArrayLike<number>;
}

interface SearchText {
  field: SearchField;
  text: string;
  folded: string;
  time?: number;
  offsets?: OffsetMap;
}

interface SearchCard {
  boardId: string; boardTitle: string; nodeId: string; kind: CardKind; title: string;
  order: number; texts: readonly SearchText[];
  allFolded: string;
  bloom0: number;
  bloom1: number;
}
export type WorkspaceSearchIndex = {
  readonly cards: readonly SearchCard[];
  postings?: ReadonlyMap<number, number[]>;
};
interface SearchMatch { card: SearchCard; text: SearchText; terms: number; matched: readonly string[] }

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const priorities: Record<SearchField, number> = { title: 7, body: 6, citation: 5, transcript: 4, originalTranscript: 3, tags: 2, source: 1 };
const excerptLength = 160;

/** Characters strictly invariant under NFKC, NFC, and 1:1 under toLowerCase (no combining marks, surrogates, fullwidth, or ligatures). */
const FAST_PLAIN = /^[\x00-\x7f\u4e00-\u9fff\u3001-\u3002\u3008-\u3011\u2014\u2018\u2019\u201c\u201d\u2026·]*$/;

function compareMatches(a: Pick<SearchMatch, 'text' | 'terms'>, b: Pick<SearchMatch, 'text' | 'terms'>): number {
  return Number(b.text.field === 'title') - Number(a.text.field === 'title') || b.terms - a.terms || priorities[b.text.field] - priorities[a.text.field];
}

// Query and indexed text use the same Unicode compatibility and case rules.
function fold(value: string): string {
  return FAST_PLAIN.test(value) ? value.toLowerCase() : value.normalize('NFKC').toLowerCase();
}

function addBloom(str: string, mask: [number, number]): void {
  let m0 = mask[0], m1 = mask[1];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c <= 32) continue;
    const h = Math.imul(c, 2654435761) >>> 0;
    const bit = h & 63;
    if (bit < 32) m0 |= 1 << bit; else m1 |= 1 << (bit - 32);
  }
  mask[0] = m0;
  mask[1] = m1;
}

function buildOffsetMap(text: string): OffsetMap {
  if (FAST_PLAIN.test(text)) {
    const len = text.length;
    const starts = new Uint32Array(len);
    const ends = new Uint32Array(len);
    const boundaries = new Uint32Array(len + 1);
    for (let i = 0; i < len; i++) {
      starts[i] = i;
      ends[i] = i + 1;
      boundaries[i] = i;
    }
    boundaries[len] = len;
    return { folded: text.toLowerCase(), starts, ends, boundaries };
  }
  let normalizedText = '';
  const starts: number[] = [], ends: number[] = [], boundaries = [0];
  for (const { segment, index } of graphemes.segment(text)) {
    const normalized = segment.normalize('NFKC');
    normalizedText += normalized;
    for (let offset = 0; offset < normalized.length; offset++) {
      starts.push(index); ends.push(index + segment.length);
    }
    boundaries.push(index + segment.length);
  }
  // Compatibility characters can become a new shared grapheme (ㄱ + ㅏ
  // becomes Hangul 가). Compose that second-stage grapheme before lowercase.
  let composedText = '';
  const composedStarts: number[] = [], composedEnds: number[] = [];
  for (const { segment, index } of graphemes.segment(normalizedText)) {
    const composed = segment.normalize('NFC');
    composedText += composed;
    for (let offset = 0; offset < composed.length; offset++) {
      composedStarts.push(starts[index]); composedEnds.push(ends[index + segment.length - 1]);
    }
  }
  const loweredStarts: number[] = [], loweredEnds: number[] = [];
  let normalizedOffset = 0;
  for (const character of composedText) {
    for (let offset = 0; offset < character.toLowerCase().length; offset++) {
      loweredStarts.push(composedStarts[normalizedOffset]); loweredEnds.push(composedEnds[normalizedOffset + character.length - 1]);
    }
    normalizedOffset += character.length;
  }
  return {
    folded: composedText.toLowerCase(),
    starts: Uint32Array.from(loweredStarts),
    ends: Uint32Array.from(loweredEnds),
    boundaries,
  };
}

function ensureOffsets(entry: SearchText): OffsetMap {
  if (!entry.offsets) entry.offsets = buildOffsetMap(entry.text);
  return entry.offsets;
}

function snapshotText(field: SearchField, text: string | undefined, time?: number): SearchText | undefined {
  if (!text?.trim()) return undefined;
  return {
    field,
    text,
    folded: fold(text),
    ...(Number.isFinite(time) ? { time } : {}),
  };
}

interface CachedNodeIndex {
  texts: readonly SearchText[];
  allFolded: string;
  bloom0: number;
  bloom1: number;
  kind: CardKind;
  title: string;
}
const nodeIndexCache = new WeakMap<BoardNode['data'], CachedNodeIndex>();

function indexNodeData(data: BoardNode['data']): CachedNodeIndex {
  const hit = nodeIndexCache.get(data);
  if (hit) return hit;
  const texts: SearchText[] = [];
  const add = (field: SearchField, value: string | undefined, time?: number) => {
    const text = snapshotText(field, value, time);
    if (text) texts.push(text);
  };
  add('title', data.title);
  // 正文按 LF 规范化后建索引，命中位置与阅读正文（K9-13）同一口径。
  add('body', data.body?.includes('\r') ? data.body.replace(/\r\n?/g, '\n') : data.body);
  add('citation', data.citation?.text);
  add('citation', data.citation?.title);
  if (data.transcript?.length) {
    for (const line of data.transcript) {
      add('transcript', line.text, line.start);
      add('transcript', line.translation, line.start);
      add('originalTranscript', line.originalText, line.start);
    }
  }
  if (data.tags?.length) add('tags', data.tags.join(' · '));
  const source = data.sourceUrl === '' ? '' : getSourceUrl(data);
  if (source && (source.startsWith('http://') || source.startsWith('https://') || /^https?:\/\//i.test(source))) add('source', source);

  const mask: [number, number] = [0, 0];
  let allFolded = '';
  for (let i = 0; i < texts.length; i++) {
    const f = texts[i].folded;
    addBloom(f, mask);
    allFolded += (i ? '\u0000' : '') + f;
  }
  const built: CachedNodeIndex = { texts, allFolded, bloom0: mask[0], bloom1: mask[1], kind: data.kind, title: data.title };
  nodeIndexCache.set(data, built);
  return built;
}

function addPostings(allFolded: string, cardIndex: number, postings: Map<number, number[]>): void {
  const seen = new Set<number>();
  for (let i = 0; i + 1 < allFolded.length; i++) {
    const a = allFolded.charCodeAt(i), b = allFolded.charCodeAt(i + 1);
    if (a <= 32 || b <= 32) continue;
    const gram = (a << 16) | b;
    if (seen.has(gram)) continue;
    seen.add(gram);
    let list = postings.get(gram);
    if (!list) { list = []; postings.set(gram, list); }
    list.push(cardIndex);
  }
}

/** Capture searchable text only; subsequent workspace edits never change this index. */
export function createWorkspaceSearchIndex(workspace: Workspace): WorkspaceSearchIndex {
  const cards: SearchCard[] = [];
  for (const board of workspace.boards) {
    const boardId = board.id, boardTitle = board.title;
    for (const node of board.nodes) {
      const cached = indexNodeData(node.data);
      cards.push({
        boardId, boardTitle, nodeId: node.id, kind: cached.kind, title: cached.title,
        order: cards.length, texts: cached.texts, allFolded: cached.allFolded,
        bloom0: cached.bloom0, bloom1: cached.bloom1,
      });
    }
  }
  return { cards };
}

function ensurePostings(index: WorkspaceSearchIndex): ReadonlyMap<number, number[]> | undefined {
  if (index.cards.length < 64) return undefined;
  if (!index.postings) {
    const postings = new Map<number, number[]>();
    for (let i = 0; i < index.cards.length; i++) addPostings(index.cards[i].allFolded, i, postings);
    index.postings = postings;
  }
  return index.postings;
}

function boundaryAtOrBefore(boundaries: ArrayLike<number>, position: number): number {
  let low = 0, high = boundaries.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (boundaries[middle] <= position) low = middle;
    else high = middle - 1;
  }
  return boundaries[low];
}

function boundaryAtOrAfter(boundaries: ArrayLike<number>, position: number): number {
  let low = 0, high = boundaries.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (boundaries[middle] < position) low = middle + 1;
    else high = middle;
  }
  return boundaries[low];
}

function lowerBound(values: ArrayLike<number>, position: number): number {
  let low = 0, high = values.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (values[middle] < position) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** 最早出现的那个词：摘要以它为锚。 */
function anchorOf(folded: string, tokens: readonly string[]): { token: string; position: number } {
  let bestToken = tokens[0], bestPos = Infinity;
  for (const token of tokens) {
    const pos = folded.indexOf(token);
    if (pos >= 0 && pos < bestPos) { bestPos = pos; bestToken = token; }
  }
  return { token: bestToken, position: bestPos };
}

/**
 * 摘要窗口：围绕锚点取约 160 字。正文（body）截在命中所在的那一行（段）之内，不把标题、署名、下一段拼进来（DLG-02）；
 * 截断处加“…”，没有截断的段首、段尾不加。
 */
function excerpt(text: SearchText, tokens: readonly string[], at?: { token: string; position: number }): Pick<WorkspaceSearchHit, 'excerpt' | 'ranges' | 'bodyStart' | 'bodyEnd'> {
  const map = ensureOffsets(text);
  const anchor = at ?? anchorOf(map.folded, tokens);
  const matchStart = map.starts[anchor.position], matchEnd = map.ends[anchor.position + anchor.token.length - 1];
  const body = text.field === 'body';
  const lineStart = body ? text.text.lastIndexOf('\n', Math.max(0, matchStart - 1)) + 1 : 0;
  const lineBreak = body ? text.text.indexOf('\n', matchEnd) : -1;
  const lineEnd = lineBreak < 0 ? text.text.length : lineBreak;
  let start = Math.max(lineStart, matchStart - Math.floor(excerptLength / 3));
  let end = Math.min(lineEnd, Math.max(start + excerptLength, matchEnd));
  // 命中靠近段尾时，正文摘要不再往前补字：面板只显示两行，补出来的上文会把命中挤出可见范围。
  if (!body) start = Math.max(lineStart, Math.min(start, end - excerptLength));
  start = boundaryAtOrBefore(map.boundaries, start);
  end = boundaryAtOrAfter(map.boundaries, end);
  const leading = start > lineStart ? '…' : '', trailing = end < lineEnd ? '…' : '';
  const ranges: { start: number; end: number }[] = [];
  // Scan only the visible normalized window, keeping large transcripts and
  // common one-character queries from producing unbounded highlight arrays.
  const foldedStart = lowerBound(map.starts, start);
  let foldedEnd = foldedStart;
  while (foldedEnd < map.ends.length && map.ends[foldedEnd] <= end) foldedEnd++;
  const visible = map.folded.slice(foldedStart, foldedEnd);
  for (const token of tokens) {
    let position = visible.indexOf(token);
    while (position >= 0) {
      const originalStart = map.starts[foldedStart + position];
      const originalEnd = map.ends[foldedStart + position + token.length - 1];
      ranges.push({ start: originalStart - start + leading.length, end: originalEnd - start + leading.length });
      position = visible.indexOf(token, position + 1);
    }
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: { start: number; end: number }[] = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push({ ...range });
  }
  return { excerpt: leading + text.text.slice(start, end) + trailing, ranges: merged, ...(body ? { bodyStart: matchStart, bodyEnd: matchEnd } : {}) };
}

type Spot = { text: SearchText; at?: { token: string; position: number } };
const REFERENCE_LINE = /^\s*(?:\[来源[:：][^\]\n]*\]\(field:\/\/[^)\s]*\)\s*)+$/;

/**
 * 同一张卡片里的各处命中（DLG-02）：正文里锚词出现的每一行算一处；逐字稿里含全部已命中词的每一句算一处
 * （按时间先后）。其他字段只有一处。返回一共几处与前 MAX_SPOTS 处。
 */
function spotsOf(card: SearchCard, text: SearchText, matched: readonly string[]): { total: number; spots: Spot[] } {
  if (text.field === 'body') {
    const map = ensureOffsets(text);
    const anchor = anchorOf(map.folded, matched);
    const spots: Spot[] = [];
    let total = 0, lastLine = -1;
    for (let position = anchor.position; position >= 0; position = map.folded.indexOf(anchor.token, position + 1)) {
      const original = map.starts[position];
      const line = text.text.lastIndexOf('\n', Math.max(0, original - 1)) + 1;
      if (line === lastLine) continue;
      lastLine = line;
      // 文稿里只有引用指针的行（“[来源：标题](field://…)”）不算一处：摘要清理后那一行什么也不剩。
      const lineBreak = text.text.indexOf('\n', original);
      if (REFERENCE_LINE.test(text.text.slice(line, lineBreak < 0 ? undefined : lineBreak))) continue;
      total++;
      if (spots.length < MAX_SPOTS) spots.push({ text, at: { token: anchor.token, position } });
    }
    if (total) return { total, spots };
  }
  if (text.field === 'transcript' || text.field === 'originalTranscript') {
    const lines = card.texts.filter(other => other.field === text.field && matched.every(token => other.folded.includes(token)))
      .sort((a, b) => (a.time ?? 0) - (b.time ?? 0));
    if (lines.length > 1) return { total: lines.length, spots: lines.slice(0, MAX_SPOTS).map(line => ({ text: line })) };
  }
  return { total: 1, spots: [{ text }] };
}

/** Plain whitespace separates AND terms, which may occur in different fields. */
export function searchWorkspace(index: WorkspaceSearchIndex, query: string, options: { scope: SearchScope; boardId: string; limit?: number }): { hits: WorkspaceSearchHit[]; total: number; query: string } {
  const displayQuery = query.trim().replace(/\s+/gu, ' ');
  if (!displayQuery) return { hits: [], total: 0, query: '' };
  const tokens = [...new Set(fold(displayQuery).split(/\s+/gu).filter(Boolean))];
  if (!tokens.length) return { hits: [], total: 0, query: displayQuery };

  const qMask: [number, number] = [0, 0];
  for (const token of tokens) addBloom(token, qMask);
  const qm0 = qMask[0], qm1 = qMask[1];
  const tokenCount = tokens.length;
  const boardScope = options.scope === 'board';
  const targetBoardId = options.boardId;

  // Choose narrowest candidate posting list via 2-gram inverted index when available.
  let candidateIndices: number[] | null = null;
  const postings = ensurePostings(index);
  if (postings) {
    for (let ti = 0; ti < tokenCount; ti++) {
      const tok = tokens[ti];
      for (let i = 0; i + 1 < tok.length; i++) {
        const gram = (tok.charCodeAt(i) << 16) | tok.charCodeAt(i + 1);
        const list = postings.get(gram);
        if (!list) return { hits: [], total: 0, query: displayQuery };
        if (candidateIndices === null || list.length < candidateIndices.length) candidateIndices = list;
      }
    }
  }

  const matches: SearchMatch[] = [];
  const totalCandidates = candidateIndices ? candidateIndices.length : index.cards.length;
  for (let idx = 0; idx < totalCandidates; idx++) {
    const card = index.cards[candidateIndices ? candidateIndices[idx] : idx];
    if (boardScope && card.boardId !== targetBoardId) continue;
    // Fast O(1) 64-bit bloom prefilter rejects non-matching cards in 2 bit ops.
    if ((card.bloom0 & qm0) !== qm0 || (card.bloom1 & qm1) !== qm1) continue;
    // Fast whole-card AND verification before per-field scoring.
    let allPresent = true;
    for (let ti = 0; ti < tokenCount; ti++) {
      if (!card.allFolded.includes(tokens[ti])) { allPresent = false; break; }
    }
    if (!allPresent) continue;

    let best: Pick<SearchMatch, 'text' | 'terms' | 'matched'> | undefined;
    for (let i = 0; i < card.texts.length; i++) {
      const text = card.texts[i];
      let matched: string[] | undefined;
      for (let ti = 0; ti < tokenCount; ti++) {
        if (text.folded.includes(tokens[ti])) {
          if (!matched) matched = [];
          matched.push(tokens[ti]);
        }
      }
      if (!matched) continue;
      const match = { text, terms: matched.length, matched };
      if (!best || compareMatches(match, best) < 0) best = match;
    }
    if (best) matches.push({ card, ...best });
  }
  matches.sort((a, b) => compareMatches(a, b) || Number(b.card.boardId === targetBoardId) - Number(a.card.boardId === targetBoardId) || a.card.order - b.card.order);
  const limit = options.limit === undefined || !Number.isFinite(options.limit) ? 80 : Math.max(0, Math.floor(options.limit));
  // 一张卡片可以在“原文位置”里列出几处（每处一条），limit 按条数算；total 仍是命中的卡片数。
  const hits: WorkspaceSearchHit[] = [];
  for (const { card, text, matched } of matches) {
    if (hits.length >= limit) break;
    const { total, spots } = spotsOf(card, text, matched);
    for (const [index, spot] of spots.entries()) {
      if (hits.length >= limit) break;
      hits.push({
        boardId: card.boardId, boardTitle: card.boardTitle, nodeId: card.nodeId, kind: card.kind, title: card.title, field: spot.text.field,
        ...excerpt(spot.text, spot.text === text ? tokens : matched, spot.at), ...(spot.text.time === undefined ? {} : { time: spot.text.time }),
        ...(total > 1 ? { spot: index, spots: total } : {}),
      });
    }
  }
  return { hits, total: matches.length, query: displayQuery };
}
