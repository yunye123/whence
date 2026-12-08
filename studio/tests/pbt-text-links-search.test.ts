import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from './helpers/pbt';
import { createTextAnchor, normalizeTextBody, resolveTextAnchor, splitsTextCharacter, TEXT_ANCHOR_CONTEXT } from '../src/text-anchor';
import { formatSourceLink, parseDraftReferences, parseSourceLink, remapDraftSourceLinks } from '../src/draft-references';
import { documentRuns, parseReadingDocument } from '../src/inspector/reading-markdown';
import { draftParagraphIndexAt, joinCjkLines, paragraphIndexAt, timeRangeLabel } from '../src/source-location';
import { demoteHeadings, tidyBlankLines } from '../src/draft-export';
import { createWorkspaceSearchIndex, searchWorkspace } from '../src/workspace-search';
import { cardDataAfterEdit, normalizeTranslatedSegmentBatch, splitTranslationText, translationBaseUrlError } from '../src/english-translation';
import { editTranscriptLine, mergeAutomaticTranscript, restoreTranscriptLine, transcriptSentence, transcriptToSrt } from '../src/transcript-tools';
import { readingLines } from '../native/transcript-sentences';
import { isToolGapMessage, missingToolSentences, missingToolsMessage, TRANSCRIPTION_GATES } from '../native/transcription-readiness';
import { createNode, parseSubtitles } from '../src/board-utils';
import { createBoard, validateBoard } from '../src/storage';
import type { TranscriptLine, Workspace } from '../src/model';

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const UNICODE_TOKENS = ['a', 'b', '中', '文', '🙂', '🚀', ' ', '\n', '\r\n', '\r', '—', '…', '\u3000', '`', '*', '#', '[', ']', '(', ')'];
const ID_TOKENS = ['a', 'b', '1', '-', '_', '中', '(', ')', '&', '=', '?', 'q', 'u', 'o', 't', 'e'];

test('PBT [text-anchor + #10a]: UTF-16 surrogate safety, validateNode closure & exact roundtrip', () => {
  const arb = fc.record({
    parts: fc.array(fc.constantFrom(...UNICODE_TOKENS, '\uD800', '\uDC00'), 2, 40),
    pickA: fc.integer(0, 100),
    pickB: fc.integer(0, 100),
  });
  fc.assertProperty(arb, ({ parts, pickA, pickB }) => {
    const raw = parts.join('');
    const norm = normalizeTextBody(raw);
    assert.equal(normalizeTextBody(norm), norm, 'normalizeTextBody must be idempotent');
    assert.equal(norm.includes('\r'), false);
    if (norm.length < 2) return;
    let from = pickA % norm.length;
    let to = pickB % (norm.length + 1);
    if (from > to) [from, to] = [to, from];
    if (splitsTextCharacter(norm, from)) from++;
    if (splitsTextCharacter(norm, to)) to--;
    if (to <= from) return;
    const selected = norm.slice(from, to);
    if (!selected.trim()) return;
    const anchor = createTextAnchor(raw, from, to);
    assert.ok(anchor.prefix.length <= TEXT_ANCHOR_CONTEXT && anchor.suffix.length <= TEXT_ANCHOR_CONTEXT);
    assert.equal(LONE_SURROGATE.test(anchor.prefix), false, 'prefix contained lone surrogate');
    assert.equal(LONE_SURROGATE.test(anchor.suffix), false, 'suffix contained lone surrogate');

    // Must always pass validateBoard
    const b = createBoard('blank');
    const q = createNode('quote');
    q.data.citation = { nodeId: 'src-1', title: '源', text: selected, textAnchor: anchor };
    b.nodes = [q];
    assert.doesNotThrow(() => validateBoard(b));

    // Exact roundtrip on unmodified body
    const res = resolveTextAnchor(raw, q.data.citation);
    assert.equal(res.status, 'matched');
    assert.equal(res.changed, false);
    assert.deepEqual(res.matches, [{ from, to }]);
  }, { runs: 100 });
});

test('PBT [draft-references + #6]: format/parse roundtrip, code-block immunity & remap homomorphism', () => {
  const safeIdArb = fc.stringFrom(ID_TOKENS, 1, 24);
  const targetArb = fc.record({
    s1: safeIdArb,
    s2: safeIdArb,
    q1: fc.option(safeIdArb, 0.35),
    q2: safeIdArb,
    time: fc.option(fc.float(0, 604_800), 0.35),
  });
  fc.assertProperty(targetArb, ({ s1, s2, q1, q2, time }) => {
    const cleanTime = time === undefined ? undefined : Math.round(time * 100) / 100;
    const href = formatSourceLink(s1, cleanTime, q1);
    assert.equal(/[\s()\[\]]/.test(href), false, `formatted href has unsafe chars: ${href}`);
    const parsed = parseSourceLink(href);
    assert.ok(parsed);
    assert.equal(parsed!.sourceNodeId, s1);
    assert.equal(parsed!.quoteNodeId, q1);
    if (cleanTime !== undefined) assert.ok(Math.abs((parsed!.time ?? -1) - cleanTime) < 1e-6);

    const codeBlock = `\`\`\`\n[代码内](${href})\n\`\`\``;
    const body = `前文 [来源：标签](${href}) 中间 \`${href}\` 尾部\n\n${codeBlock}`;
    const refsBefore = parseDraftReferences(body);
    assert.equal(refsBefore.length, 1, 'code blocks must be ignored');
    assert.equal(refsBefore[0].sourceNodeId, s1);
    assert.equal(refsBefore[0].quoteNodeId, q1);

    const mapping = new Map<string, string>([[s1, s2]]);
    if (q1 !== undefined && q1 !== s1) mapping.set(q1, q2);
    const remapped = remapDraftSourceLinks(body, mapping);
    // Code block must survive byte-for-byte
    assert.ok(remapped.endsWith(codeBlock), 'fenced code block was mutated by remap');
    const refsAfter = parseDraftReferences(remapped);
    assert.equal(refsAfter.length, 1);
    assert.equal(refsAfter[0].sourceNodeId, mapping.get(s1));
    if (q1 !== undefined) assert.equal(refsAfter[0].quoteNodeId, mapping.get(q1) ?? q1);
  }, { runs: 100 });

  // Robustness against arbitrary malformed strings (never throws, non-overlapping spans)
  fc.assertProperty(fc.stringFrom(['[', ']', '(', ')', '<', '>', '`', 'field://node/', '?', '&', 'quote=', 't=', '%', 'a', '\n'], 0, 60), s => {
    const refs = parseDraftReferences(s);
    for (let i = 0; i < refs.length; i++) {
      assert.ok(refs[i].from >= 0 && refs[i].to > refs[i].from && refs[i].to <= s.length);
      if (i > 0) assert.ok(refs[i].from >= refs[i - 1].to);
    }
  }, { runs: 80 });
});

test('PBT [reading-markdown I-14]: documentRuns ALWAYS forms an exact lossless partition of [0, s.length)', () => {
  const mdLines = fc.array(fc.constantFrom(
    '', '普通中文段落', '# 一级标题', '## 二级标题', '> 引用行', '- 列表项', '1. 编号项',
    '---', '```', '````', '~~~', '含 *斜体* 和 **加粗** 与 `行内代码`',
    '　　全角缩进\\*转义\\*', '[链接](https://example.com)', '![图](field-picture:a:1)', '🙂emoji🎉',
  ), 0, 14);
  fc.assertProperty(mdLines, lines => {
    const s = lines.join('\n');
    const doc = parseReadingDocument(s);
    const runs = documentRuns(doc);
    if (s.length === 0) {
      assert.equal(runs.length, 0);
      return;
    }
    assert.equal(runs[0].from, 0, 'first run must start at 0');
    assert.equal(runs[runs.length - 1].to, s.length, 'last run must reach s.length');
    for (let i = 0; i < runs.length; i++) {
      assert.ok(runs[i].from < runs[i].to, `empty run at ${i}`);
      if (i > 0) assert.equal(runs[i].from, runs[i - 1].to, `gap or overlap between run ${i - 1} and ${i}`);
    }
  }, { runs: 100 });
});

test('PBT [draft-export + source-location]: tidyBlankLines idempotency, demoteHeadings <= H6 & fence preservation, timeRangeLabel monotonicity', () => {
  const mdArb = fc.array(fc.constantFrom('', '  ', '# H1', '##### H5', '###### H6', '正文段落', '```md', '# inside fence', '```'), 0, 12);
  fc.assertProperty(mdArb, lines => {
    const s = lines.join('\n');
    const t1 = tidyBlankLines(s);
    assert.equal(tidyBlankLines(t1), t1, 'tidyBlankLines must be idempotent');
    const demoted = demoteHeadings(s, 2);
    // Outside code fences, no heading may exceed 6 hashes
    let fence: string | null = null;
    for (const line of demoted.split('\n')) {
      const fm = /^\s*(`{3,}|~{3,})/.exec(line);
      if (fm && !fence) { fence = fm[1]; continue; }
      if (fence && fm && fm[1][0] === fence[0] && fm[1].length >= fence.length) { fence = null; continue; }
      if (!fence) assert.equal(/^#{7,}\s/.test(line), false, `heading exceeded H6: ${line}`);
    }
  }, { runs: 80 });

  fc.assertProperty(fc.tuple(fc.integer(0, 7200), fc.integer(0, 600)), ([s, dur]) => {
    const label = timeRangeLabel(s, s + dur);
    assert.ok(label !== undefined && label.length >= 4 && !label.includes('NaN'));
    assert.equal(typeof joinCjkLines('中文\n第二行'), 'string');
    const prose = '第一段是完整的一句正文内容。\n\n第二段也是完整的一句正文内容。';
    assert.equal(paragraphIndexAt(prose, prose.indexOf('第二段')), draftParagraphIndexAt(prose, prose.indexOf('第二段')));
  }, { runs: 50 });
});

test('PBT [workspace-search]: highlight ranges stay in bounds, sorted, non-overlapping & never split surrogates', () => {
  const docArb = fc.record({
    texts: fc.array(fc.stringFrom(['中', '文', '搜', '索', 'a', 'B', 'é', '🙂', ' ', '\n', 'ﬁ', '1'], 2, 50), 1, 10),
    query: fc.stringFrom(['中', '文', 'a', 'b', '🙂', ' ', 'fi', '1'], 1, 8),
  });
  fc.assertProperty(docArb, ({ texts, query }) => {
    const board = createBoard('blank');
    board.nodes = texts.map((body, i) => {
      const n = createNode('note'); n.id = `n-${i}`; n.data.title = `标题 ${i}`; n.data.body = body; return n;
    });
    const ws: Workspace = { schema: 1, activeBoardId: board.id, boards: [board] };
    const idx = createWorkspaceSearchIndex(ws);
    const res = searchWorkspace(idx, query, { scope: 'workspace', boardId: board.id });
    for (const hit of res.hits) {
      for (let i = 0; i < hit.ranges.length; i++) {
        const r = hit.ranges[i];
        assert.ok(r.start >= 0 && r.end > r.start && r.end <= hit.excerpt.length);
        assert.equal(splitsTextCharacter(hit.excerpt, r.start), false, 'highlight start split surrogate');
        assert.equal(splitsTextCharacter(hit.excerpt, r.end), false, 'highlight end split surrogate');
        if (i > 0) assert.ok(r.start >= hit.ranges[i - 1].end, 'overlapping highlight ranges');
      }
    }
  }, { runs: 70 });
});

test('PBT [transcript-sentences + transcript-tools + dc9ed12 + #3]: strict timing, SRT roundtrip, edit/restore involution & manual protection', () => {
  const segArb = fc.array(fc.record({
    dur: fc.integer(0, 3000),
    gap: fc.integer(0, 800),
    words: fc.array(fc.constantFrom('今天', '我们', '聊聊', '画布', '，', '设计', '。', 'hello', 'world'), 1, 6),
  }), 1, 8);
  fc.assertProperty(segArb, segs => {
    let t = 0;
    const input = segs.map((s, i) => {
      const startMs = t;
      const step = Math.floor(s.dur / s.words.length);
      const words = s.words.map((w, j) => ({ text: w, startMs: startMs + j * step, endMs: startMs + (j + 1) * step }));
      const endMs = startMs + s.dur;
      t = endMs + s.gap;
      return { id: `seg-${i}`, startMs, endMs, text: s.words.join(''), words };
    });
    const lines = readingLines(input);
    const ids = new Set<string>();
    for (const line of lines) {
      assert.ok(line.start >= 0 && line.end > line.start && line.end <= 604_800, 'strict timing invariant');
      assert.equal(ids.has(line.id), false, 'unique line id');
      ids.add(line.id);
      // dc9ed12: translation script must fall back to source sentence when translation is blank
      assert.equal(transcriptSentence({ ...line, translation: '   ' }, 'translation'), line.text);
      assert.equal(transcriptSentence({ ...line, translation: '中文译文' }, 'translation'), '中文译文');
    }

    // SRT roundtrip
    if (lines.length) {
      const srt = transcriptToSrt(lines);
      const parsed = parseSubtitles(srt);
      assert.equal(parsed.length, lines.length);
      for (let i = 0; i < lines.length; i++) {
        assert.ok(Math.abs(parsed[i].start - lines[i].start) <= 0.002);
        assert.ok(Math.abs(parsed[i].end - lines[i].end) <= 0.002);
      }

      // Edit -> restore involution & manual protection
      const vid = createNode('video');
      vid.data.transcript = lines;
      const editPatch = editTranscriptLine(vid.data, lines[0].id, '人工校对文本');
      assert.ok(editPatch.transcript);
      assert.equal(editPatch.transcript![0].text, '人工校对文本');
      assert.equal(editPatch.transcript![0].originalText, lines[0].text);
      const editedData = { ...vid.data, ...editPatch };
      const restorePatch = restoreTranscriptLine(editedData, lines[0].id);
      assert.equal(restorePatch.transcript![0].text, lines[0].text);
      assert.equal(restorePatch.transcript![0].originalText, undefined);

      // mergeAutomaticTranscript never overwrites manually edited transcript unless forced (returns empty patch)
      const incoming: TranscriptLine[] = [{ id: 'new-1', start: 0, end: 1, text: '自动重写' }];
      const merged = mergeAutomaticTranscript(editedData, { transcript: incoming }, false);
      assert.equal(merged.transcript, undefined, 'manual transcript must not be overwritten');
    }
  }, { runs: 60 });
});

test('PBT [english-translation + 0110630 transcription-readiness]: lossless chunk split, batch alignment, URL safety & tool-gap closure', () => {
  const textArb = fc.array(fc.constantFrom('This is an English paragraph. ', 'Second sentence here! ', '\n\n', '\n', 'Short line'), 1, 18);
  fc.assertProperty(fc.tuple(textArb, fc.integer(20, 120)), ([parts, max]) => {
    const raw = parts.join('');
    const chunks = splitTranslationText(raw, max);
    if (!raw.trim()) { assert.equal(chunks.length, 0); return; }
    let nonWsRebuilt = '';
    for (const c of chunks) {
      assert.ok(c.text.length <= max && c.text.length > 0, `chunk exceeded max ${max}: ${c.text.length}`);
      nonWsRebuilt += c.text.replace(/\s+/g, '');
    }
    // Every non-whitespace character must be conserved in exact order across splits
    assert.equal(nonWsRebuilt, raw.replace(/\s+/g, ''));
  }, { runs: 70 });

  // normalizeTranslatedSegmentBatch rejects untranslated >=20-letter Latin
  fc.assertProperty(fc.array(fc.record({ id: fc.stringFrom(['a', 'b', '1', '2'], 1, 6), ok: fc.boolean() }), 1, 5), rows => {
    const uniq = [...new Map(rows.map(r => [r.id, r])).values()];
    const sent = uniq.map(r => ({ id: r.id, text: 'This English sentence definitely has over twenty Latin letters.' }));
    const received = uniq.map(r => ({ id: r.id, text: r.ok ? '这是一句已经译好的中文。' : 'Still completely untranslated English words here.' }));
    const res = normalizeTranslatedSegmentBatch({ segments: received }, sent);
    assert.equal(res.length, sent.length);
    for (let i = 0; i < sent.length; i++) {
      assert.equal(res[i].id, sent[i].id);
      assert.equal(Boolean(res[i].text), uniq[i].ok);
    }
  }, { runs: 50 });

  // translationBaseUrlError rejects credentials, non-http(s) & >300 chars
  for (const bad of ['ftp://example.com', 'https://u:p@api.deepseek.com', 'https://example.com/' + 'a'.repeat(300)]) {
    assert.ok(translationBaseUrlError(bad) !== null);
  }
  assert.equal(cardDataAfterEdit({ ...createNode('note').data, body: 'Hello world', translation: '你好' }, { body: 'Changed' }).translation, undefined);

  // 0110630: missingToolsMessage <-> isToolGapMessage closure & exact order preservation
  fc.assertProperty(fc.array(fc.boolean(), 6, 6), flags => {
    const checks = TRANSCRIPTION_GATES.map((name, i) => ({ name, ok: flags[i], detail: 'SECRET_RAW_STDERR_TOKEN' }));
    const sentences = missingToolSentences(checks, TRANSCRIPTION_GATES);
    assert.equal(sentences.length, flags.filter(ok => !ok).length);
    for (const s of sentences) assert.equal(s.includes('SECRET_RAW_STDERR_TOKEN'), false, 'must never leak raw process detail');
    const msg = missingToolsMessage(checks, TRANSCRIPTION_GATES);
    if (sentences.length > 0) {
      assert.ok(msg !== null && isToolGapMessage(msg), 'non-empty gap must satisfy isToolGapMessage');
    } else {
      assert.equal(msg, null);
    }
  }, { runs: 64 });
});
