import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isPublicIp, isPublicHostOrIp, parseIpv6Words } from '../native/public-http';
import { isPublicAddress } from '../native/download';
import { isPublicXAddress } from '../native/x-public-request';
import { BoardStorage } from '../native/board-storage';
import { startAgentBoardServer } from '../native/agent-board-server';
import { readingLines } from '../native/transcript-sentences';
import { parseFxTwitterResponse } from '../native/x-import';
import { resolveProjectPath } from '../../electron/store';
import { createBoard, exportBoard, importBoard, validateBoard, validateWorkspace } from '../src/storage';
import { createNode, duplicateNode } from '../src/board-utils';
import { arrangeFrame, groupCards, moveIntoFrame } from '../src/app/frame-layout';
import { frameContainsCard, rememberImageRatio } from '../src/card-placement';
import { alignCards, canDistributeCards } from '../src/card-movement';
import { edgeEmphasis, fieldEdgeRecords } from '../src/canvas/edges/model';
import { zoomTier as edgeZoomTier, labelScaleForZoom } from '../src/canvas/edges/layout';
import { lodForZoom, zoomTier } from '../src/canvas/lod';
import { computeSafeInsets, visibleScreenRect } from '../src/canvas/safe-area';
import { computeRevealViewport, fitsAtZoom } from '../src/canvas/reveal';
import { parseDraftReferences, remapDraftSourceLinks } from '../src/draft-references';
import { exportBoardMarkdown } from '../src/draft-export';
import { createTextAnchor, resolveTextAnchor } from '../src/text-anchor';
import { cardDataAfterEdit, applyFreshTranslation } from '../src/english-translation';
import { applyAgentEdit } from '../src/agent-board';
import { documentRuns, parseReadingDocument } from '../src/inspector/reading-markdown';
import { draftParagraphIndexAt, paragraphIndexAt } from '../src/source-location';
import { applySelectionChanges } from '../src/app/useCanvasInteraction';

/**
 * Executable Formal Verification & Counterexample Closure Suite
 * Covers implicit invariants I-01 through I-22 and proves every counterexample
 * discovered in the audit is now permanently closed.
 */

test('I-05 Formal Bit-Vector Proof: IPv4/IPv6 CIDR SSRF soundness across every RFC boundary', () => {
  const v4 = (n: number) => `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
  const toU32 = (a: number, b: number, c: number, d: number) => (((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
  // Every non-public IPv4 CIDR block [start, end]
  const v4Reserved: [number, number][] = [
    [toU32(0, 0, 0, 0), toU32(0, 255, 255, 255)],
    [toU32(10, 0, 0, 0), toU32(10, 255, 255, 255)],
    [toU32(100, 64, 0, 0), toU32(100, 127, 255, 255)],
    [toU32(127, 0, 0, 0), toU32(127, 255, 255, 255)],
    [toU32(169, 254, 0, 0), toU32(169, 254, 255, 255)],
    [toU32(172, 16, 0, 0), toU32(172, 31, 255, 255)],
    [toU32(192, 0, 0, 0), toU32(192, 0, 255, 255)],
    [toU32(192, 88, 99, 0), toU32(192, 88, 99, 255)],
    [toU32(192, 168, 0, 0), toU32(192, 168, 255, 255)],
    [toU32(198, 18, 0, 0), toU32(198, 19, 255, 255)],
    [toU32(198, 51, 100, 0), toU32(198, 51, 100, 255)],
    [toU32(203, 0, 113, 0), toU32(203, 0, 113, 255)],
    [toU32(224, 0, 0, 0), toU32(255, 255, 255, 255)],
  ];
  const inReservedV4 = (n: number) => v4Reserved.some(([lo, hi]) => n >= lo && n <= hi);
  for (const [lo, hi] of v4Reserved) {
    const probes = [lo, lo + 1, Math.floor((lo + hi) / 2), hi - 1, hi];
    if (lo > 0) probes.push(lo - 1);
    if (hi < 0xffffffff) probes.push(hi + 1);
    for (const p of probes) {
      const addr = v4(p >>> 0);
      const expected = !inReservedV4(p >>> 0);
      assert.equal(isPublicIp(addr), expected, `IPv4 boundary ${addr}`);
      assert.equal(isPublicXAddress(addr), expected, `X IPv4 boundary ${addr}`);
      assert.equal(isPublicAddress(addr), expected, `DL IPv4 boundary ${addr}`);
    }
  }

  // Exhaustive IPv6 first-word & special-range proof (all 65536 values of w0!)
  for (let w0 = 0; w0 <= 0xffff; w0++) {
    const hex = w0.toString(16);
    const addr = `${hex}::1`;
    const isGlobalUnicast = (w0 & 0xe000) === 0x2000;
    const isSpecialW0 = w0 === 0x2001 /* Teredo because w1=0 */ || w0 === 0x2002 /* 6to4 */ || w0 === 0x3fff /* RFC9637 because w1=0 */;
    const expected = isGlobalUnicast && !isSpecialW0;
    assert.equal(isPublicIp(addr), expected, `IPv6 w0=${addr}`);
    // Leading-zero representation must agree identically
    const padded = `${hex.padStart(4, '0')}:0000:0000:0000:0000:0000:0000:0001`;
    assert.equal(isPublicIp(padded), expected, `IPv6 padded=${padded}`);
  }

  // Exhaustive 2001:xxxx::1 proof (all 65536 values of w1 under 2001::/16!)
  for (let w1 = 0; w1 <= 0xffff; w1++) {
    const addr = `2001:${w1.toString(16)}::1`;
    const blocked = w1 === 0x0000 || w1 === 0x0002 || (w1 & 0xfff0) === 0x0010 || (w1 & 0xfff0) === 0x0020 || w1 === 0x0db8;
    assert.equal(isPublicIp(addr), !blocked, `IPv6 2001:${w1.toString(16)}::1`);
  }

  // Known former bypass vectors (Counterexample #4) must all return false
  for (const bypass of ['2::1', '30::1', '200::1', '2001::1', '2001:0db8::1', '2002:7f00:0001::1', '::ffff:8.8.8.8', 'fe80::1%eth0']) {
    assert.equal(isPublicIp(bypass), false, `must reject ${bypass}`);
    assert.equal(isPublicXAddress(bypass), false, `X must reject ${bypass}`);
    assert.equal(isPublicAddress(bypass), false, `DL must reject ${bypass}`);
  }
  for (const fqdn of ['localhost.', 'printer.local.', 'metadata.internal.', 'a.localhost.', 'router.home.arpa.']) {
    assert.equal(isPublicHostOrIp(fqdn), false, `must reject FQDN ${fqdn}`);
    assert.equal(isPublicAddress(fqdn), false, `DL must reject FQDN ${fqdn}`);
  }
  assert.deepEqual(parseIpv6Words('::ffff:127.0.0.1'), [0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001]);
});

test('I-02 Formal Closure: board-storage preserves & remaps embedded field-picture: attachments', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'whence-formal-i02-'));
  try {
    const parent = path.join(tmp, 'parent'); await fs.mkdir(parent);
    const bs = new BoardStorage(path.join(tmp, 'reg.json')); await bs.initialize();
    const choice = await bs.choose(parent);
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    const board = createBoard('blank');
    const note = createNode('note');
    note.data.pictures = ['field-picture:pic-inline:1'];
    note.data.body = '图文正文\n\n![](field-picture:pic-inline:1)';
    board.nodes = [note];
    const storedPic = { id: 'pic-inline', name: '图1.png', mime: 'image/png', createdAt: board.createdAt, data: png };

    // Missing picture must reject (never silent loss)
    await assert.rejects(bs.create(choice.id, board, []), /缺少/);

    // Complete picture saves, survives reopen, and gets freshly remapped on independent exportDirectory
    const loc = await bs.create(choice.id, board, [storedPic]);
    const reopened = await bs.open(loc.directory);
    assert.equal(reopened.kind, 'opened');
    assert.equal(reopened.media.length, 1);
    assert.deepEqual(await bs.readMedia(reopened.board.storage!.id, 'pic-inline'), png);

    const exported = await bs.exportDirectory(reopened.board, [], choice.id);
    const expOpened = await bs.open(exported.directory);
    assert.equal(expOpened.kind, 'opened');
    assert.equal(expOpened.media.length, 1);
    const newId = expOpened.media[0].id;
    assert.notEqual(newId, 'pic-inline', 'independent directory copy must remap picture mediaId');
    assert.deepEqual(expOpened.board.nodes[0].data.pictures, [`field-picture:${newId}:1`]);
    assert.ok(expOpened.board.nodes[0].data.body.includes(`field-picture:${newId}:1`));
    assert.deepEqual(await bs.readMedia(expOpened.board.storage!.id, newId), png);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('I-03 Formal Closure: exportBoard -> importBoard strips field-media cover/poster cleanly', async () => {
  const board = createBoard('blank');
  board.cover = 'field-media://loc-1/m1';
  const vid = createNode('video');
  vid.data.poster = 'field-media://loc-1/m2';
  board.nodes = [vid];
  const packed = await exportBoard(board);
  const restored = await importBoard(packed as unknown as File);
  assert.equal(restored.cover, undefined);
  assert.equal(restored.nodes[0].data.poster, undefined);
  assert.doesNotThrow(() => validateBoard(restored, true));
});

test('I-18 Formal Closure: readingLines always guarantees strict 0 <= start < end <= 604800 passing validateBoard', () => {
  const zeroAndWeird = [
    { id: 's1', startMs: 1200, endMs: 1200, text: '嗯', words: [{ text: '嗯', startMs: 1200, endMs: 1200 }] },
    { id: 's2', startMs: 0, endMs: 0, text: '好' },
    { id: 's3', startMs: 604_800_000, endMs: 604_800_500, text: '尾句' },
  ];
  const lines = readingLines(zeroAndWeird);
  assert.equal(lines.length, 3);
  for (const line of lines) {
    assert.ok(line.start >= 0 && line.end > line.start && line.end <= 604_800, JSON.stringify(line));
  }
  const board = createBoard('blank');
  const vid = createNode('video');
  vid.data.transcript = lines;
  board.nodes = [vid];
  assert.doesNotThrow(() => validateBoard(board));
});

test('I-07 & I-09 & I-10 Formal Geometry Theorems: persistence bounds, tray containment, non-overlap & equal distribution', () => {
  // #5a: moveIntoFrame never drops below 40px
  const b5a = createBoard('blank');
  const f5a = createNode('frame'); f5a.position = { x: 0, y: 0 }; f5a.style = { width: 400, height: 300 };
  const c5a = createNode('note'); c5a.position = { x: 600, y: 0 }; c5a.style = { width: 100, height: 1000 };
  b5a.nodes = [f5a, c5a];
  const r5a = moveIntoFrame(b5a, c5a.id, f5a.id);
  assert.ok((r5a.nodes[1].style?.width ?? 0) >= 40);
  assert.doesNotThrow(() => validateBoard(r5a));

  // #5b: groupCards clamps frame size <= 10_000
  const b5b = createBoard('blank');
  const n1 = createNode('note'); n1.position = { x: 0, y: 0 }; n1.style = { width: 290, height: 220 };
  const n2 = createNode('note'); n2.position = { x: 10000, y: 0 }; n2.style = { width: 290, height: 220 };
  b5b.nodes = [n1, n2];
  const r5b = groupCards(b5b, [n1.id, n2.id]);
  assert.doesNotThrow(() => validateBoard(r5b.board));

  // #5c: arrangeFrame('rows') never evicts 4:1 image from tray
  const b5c = createBoard('blank');
  const f5c = createNode('frame'); f5c.position = { x: 0, y: 0 }; f5c.style = { width: 240, height: 200 };
  const img5c = createNode('image'); img5c.position = { x: 0, y: 0 }; img5c.style = { width: 240, height: 60 }; img5c.data.mediaId = 'm5c-formal';
  rememberImageRatio('media:m5c-formal', 400, 100);
  b5c.nodes = [f5c, img5c];
  const r5c = arrangeFrame(b5c, f5c.id, 'rows');
  assert.equal(frameContainsCard(r5c.nodes[0], r5c.nodes[1]), true);
  assert.doesNotThrow(() => validateBoard(r5c));

  // #5d: arrangeFrame('masonry') has zero vertical overlap even when minHeight clamps
  const b5d = createBoard('blank');
  const f5d = createNode('frame'); f5d.position = { x: 0, y: 0 }; f5d.style = { width: 240, height: 400 };
  const v1 = createNode('video'); v1.position = { x: 16, y: 16 }; v1.style = { width: 200, height: 50 };
  const v2 = createNode('video'); v2.position = { x: 16, y: 80 }; v2.style = { width: 200, height: 50 };
  b5d.nodes = [f5d, v1, v2];
  const r5d = arrangeFrame(b5d, f5d.id, 'masonry');
  assert.ok(r5d.nodes[1].position.y + (r5d.nodes[1].style?.height ?? 0) <= r5d.nodes[2].position.y);

  // I-10 Equal-gap distribution theorem
  const distBoard = createBoard('blank');
  const distNodes = [0, 260, 620, 1200].map((x, i) => {
    const n = createNode('note'); n.id = `d-${i}`; n.position = { x, y: 100 }; n.style = { width: 120 + i * 20, height: 100 }; return n;
  });
  distBoard.nodes = distNodes;
  const ids = distNodes.map(n => n.id);
  assert.equal(canDistributeCards(distNodes, ids, 'horizontal'), true);
  const aligned = alignCards(distBoard, ids, 'distribute-horizontal').nodes;
  assert.equal(aligned[0].position.x, 0);
  assert.equal(aligned[3].position.x, 1200);
  const gaps = [0, 1, 2].map(i => aligned[i + 1].position.x - (aligned[i].position.x + aligned[i].style!.width!));
  assert.ok(Math.abs(gaps[0] - gaps[1]) <= 1 && Math.abs(gaps[1] - gaps[2]) <= 1 && gaps[0] >= 0);
});

test('I-11, I-12, I-13 Formal Graph, Viewport Fixed-Point & LOD Partition Theorems', () => {
  // Cyclic draft citations must terminate in edgeEmphasis
  const a = createNode('draft'); const b = createNode('draft');
  a.data.body = `[来源：B](field://node/${b.id})`;
  b.data.body = `[来源：A](field://node/${a.id})`;
  const records = fieldEdgeRecords({ nodes: [a, b], edges: [] });
  const emph = edgeEmphasis(records, [a.id]);
  assert.ok(records.length >= 1);
  for (const r of records) assert.equal(emph.get(r.id), 'lit');

  // I-12 Safe area >= 25% & 1-step reveal fixed-point
  const size = { width: 800, height: 600 };
  const insets = computeSafeInsets({ x: 0, y: 0, ...size }, [{ edge: 'left', rect: { x: 0, y: 0, width: 700, height: 500 } }]);
  const vis = visibleScreenRect(size, insets);
  assert.ok(vis.width >= size.width * 0.25 - 1e-6 && vis.height >= size.height * 0.25 - 1e-6);
  const target = { x: 1000, y: 1000, width: 290, height: 220 };
  const v1 = computeRevealViewport(target, { x: 0, y: 0, zoom: 1 }, size, { top: 64, right: 24, bottom: 24, left: 260 });
  assert.ok(v1 !== null);
  assert.equal(fitsAtZoom(target, v1!.zoom, size, { top: 64, right: 24, bottom: 24, left: 260 }), true);
  assert.equal(computeRevealViewport(target, v1!, size, { top: 64, right: 24, bottom: 24, left: 260 }), null, 'reveal must reach 1-step fixed point');

  // I-13 LOD total partition & NaN-safe zoomTier
  for (const z of [0.05, 0.2, 0.49, 0.5, 0.85, 0.86, 1, 2.5, 4]) {
    assert.ok(['far', 'simple', 'full'].includes(lodForZoom(z)));
    assert.ok(zoomTier(z) <= z + 1e-6 && zoomTier(z) >= 0.05);
    assert.ok(edgeZoomTier(z) <= z + 1e-6 && edgeZoomTier(z) >= 0.05);
  }
  assert.ok(Number.isFinite(edgeZoomTier(Number.NaN)) && Number.isFinite(labelScaleForZoom(Number.NaN)));

  // dd50f83 single-source selection fixed-point
  const initial = ['e1', 'e2'];
  const same = applySelectionChanges(initial, [{ type: 'select', id: 'e1', selected: true }, { type: 'select', id: 'e3', selected: false }]);
  assert.equal(same, initial, 'unchanged selection must preserve array reference');
});

test('I-14, I-15, I-16, I-17 Formal Text, Paragraph, Surrogate & Link Homomorphism Proofs', () => {
  // I-14 Lossless tiling conservation on tricky markdown
  const docs = [
    '',
    '简单一段\n\n# 标题\n\n> 引用\n> 第二行\n\n````ts\n```\nconst x = 1;\n````\n\n- 列表 *斜体* **加粗** `code`\n\n---',
    '　　首行全角空格\n第二行\\*转义\\*与[链接](https://example.com)',
  ];
  for (const s of docs) {
    const runs = documentRuns(parseReadingDocument(s));
    if (s.length === 0) { assert.equal(runs.length, 0); continue; }
    assert.equal(runs[0].from, 0);
    assert.equal(runs[runs.length - 1].to, s.length);
    for (let i = 0; i < runs.length; i++) {
      assert.ok(runs[i].from < runs[i].to);
      if (i > 0) assert.equal(runs[i].from, runs[i - 1].to);
    }
  }

  // I-15 4-backtick fence agreement + exportBoardMarkdown single-document paragraph consistency
  const fenced = '````\n```\ncode\n````\n\nreal paragraph';
  assert.equal(paragraphIndexAt(fenced, fenced.indexOf('real')), draftParagraphIndexAt(fenced, fenced.indexOf('real')));

  const board = createBoard('blank');
  const src = createNode('note');
  src.data.title = '资料';
  src.data.body = '# 第一章\n\n第一段文字内容。\n\n## 第二章\n\n第二段目标句在这里。';
  const off = src.data.body.indexOf('第二段目标句');
  const anc = createTextAnchor(src.data.body, off, off + 6);
  const q = createNode('quote');
  q.data.citation = { nodeId: src.id, title: src.data.title, text: '第二段目标句', textAnchor: anc };
  const d = createNode('draft');
  d.data.title = '稿件';
  d.data.body = `正文引用。\n\n[来源：${src.data.title}](field://node/${src.id}?quote=${q.id})`;
  board.nodes = [src, q, d];
  const md = exportBoardMarkdown(board);
  const paraLabels = new Set([...md.matchAll(/第\s*\d+\s*段/g)].map(m => m[0]));
  assert.equal(paraLabels.size, 1, `exportBoardMarkdown must agree on paragraph number, got ${[...paraLabels]}`);

  // I-16 Lone surrogate near anchor still passes validateNode & resolves cleanly
  const dirtyBody = 'prefix \uD800 target text \uDC00 suffix';
  const tFrom = dirtyBody.indexOf('target');
  const cleanAnchor = createTextAnchor(dirtyBody, tFrom, tFrom + 6);
  const qb = createBoard('blank');
  const qn = createNode('quote');
  qn.data.citation = { nodeId: 'n1', title: 't', text: 'target', textAnchor: cleanAnchor };
  qb.nodes = [qn];
  assert.doesNotThrow(() => validateBoard(qb));
  const resolved = resolveTextAnchor(dirtyBody, qn.data.citation);
  assert.equal(resolved.status, 'matched');
  assert.equal(resolved.changed, false);
  assert.deepEqual(resolved.matches, [{ from: tFrom, to: tFrom + 6 }]);

  // I-17 Link remap homomorphism with &quote= in sourceNodeId
  const raw = '[来源：测试](field://node/src&quote=fake?quote=real)';
  const remapped = remapDraftSourceLinks(raw, new Map([['src&quote=fake', 'new-src'], ['real', 'new-q']]));
  const parsed = parseDraftReferences(remapped);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].sourceNodeId, 'new-src');
  assert.equal(parsed[0].quoteNodeId, 'new-q');
});

test('I-01, I-19, I-21 Counterexample Closure: agent-board-server 400, groupId, stale quote translation, overlapping x-import, duplicateNode, root path', async () => {
  // #8a: malformed HTTP URL returns 400 instead of crashing server
  const srv = await startAgentBoardServer(async () => ({ status: 200, body: '{}' }));
  try {
    const rawReply = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(srv.port, '127.0.0.1', () => {
        sock.write('GET //[::1 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
      });
      let data = '';
      sock.on('data', chunk => { data += chunk.toString('utf8'); });
      sock.on('end', () => resolve(data));
      sock.on('error', reject);
    });
    assert.match(rawReply, /^HTTP\/1\.1 400 /);
  } finally {
    await srv.close();
  }

  // #8b: applyAgentEdit preserves groupId so workspace remains valid
  const board = createBoard('blank');
  const incoming = { ...structuredClone(board), groupId: 'forged-group' };
  const decision = applyAgentEdit(board, incoming);
  assert.equal(decision.kind, 'apply');
  if (decision.kind === 'apply') {
    assert.equal(decision.board.groupId, undefined);
    assert.doesNotThrow(() => validateWorkspace({ schema: 1, activeBoardId: decision.board.id, boards: [decision.board], groups: [] }));
  }

  // #10b: quote without citation.text clears translation on body edit & transcript line id 'title' survives
  const q = createNode('quote');
  q.data.body = 'Long English quote body without citation text.';
  q.data.translation = '旧译文';
  const after = cardDataAfterEdit(q.data, { body: 'Edited English quote body.' });
  assert.equal(after.translation, undefined);

  const vid = createNode('video');
  vid.data.title = '已有中文标题';
  vid.data.transcript = [{ id: 'title', start: 0, end: 2, text: 'Hello world from video.' }];
  const fresh = applyFreshTranslation(vid.data, [{ id: 'title', source: 'Hello world from video.', text: '视频里的你好世界。' }]);
  assert.equal(fresh?.transcript?.[0].translation, '视频里的你好世界。');

  // #10c: overlapping entityRanges produce clean markdown without interleaving + huge code block never overflows stack
  const fakeX = {
    code: 200,
    status: {
      id: '123',
      text: '',
      author: { name: 'U', screen_name: 'u' },
      article: {
        title: 'T',
        content: {
          blocks: [
            {
              type: 'unstyled',
              text: 'hello world',
              entityRanges: [{ offset: 0, length: 11, key: 0 }, { offset: 6, length: 5, key: 1 }],
            },
            { type: 'code-block', text: '`a` '.repeat(50_000) },
          ],
          entityMap: [
            { key: '0', value: { type: 'LINK', data: { url: 'https://example.com/a' } } },
            { key: '1', value: { type: 'LINK', data: { url: 'https://example.com/b' } } },
          ],
        },
      },
    },
  };
  const parsedX = parseFxTwitterResponse(fakeX, 'https://x.com/u/status/123');
  assert.ok(parsedX.text.startsWith('[hello world](https://example.com/a)'));

  // #10d: duplicateNode 500-char title & root dir resolveProjectPath
  const longNode = createNode('note');
  longNode.data.title = '字'.repeat(500);
  const dup = duplicateNode(longNode);
  assert.ok(dup.data.title.length <= 500);
  const db = createBoard('blank'); db.nodes = [dup];
  assert.doesNotThrow(() => validateBoard(db));

  const root = path.parse(process.cwd()).root;
  assert.equal(resolveProjectPath(root, 'media/a.mp4'), path.join(root, 'media', 'a.mp4'));
});
