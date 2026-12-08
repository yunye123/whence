import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from './helpers/pbt';
import { createBoard, mergeFolderMedia, validateBoard, validateWorkspace } from '../src/storage';
import { createNode, duplicateNode, safeUrl } from '../src/board-utils';
import { addGroup, emptyTrash, moveBoard, removeGroup, restoreBoard, trashBoard } from '../src/workspace-organization';
import { applyAgentEdit } from '../src/agent-board';
import { isPublicHostOrIp, isPublicIp } from '../native/public-http';
import { isPublicAddress, normalizeVideoInput } from '../native/download';
import { isPublicXAddress, validateXResourceUrl } from '../native/x-public-request';
import { assertPublicPageUrl } from '../native/web-page';
import { selectSplitPlayback } from '../native/browser-evidence';
import { normalizeXLink } from '../shared/x-import';
import { pastedMaterial } from '../src/app/pasted-text';
import type { Workspace } from '../src/model';

test('PBT [I-01 workspace-organization]: arbitrary sequences of group/move/trash/restore/emptyTrash preserve validateWorkspace', () => {
  const opArb = fc.array(fc.record({
    kind: fc.constantFrom('addGroup', 'removeGroup', 'move', 'trash', 'restore', 'emptyTrash'),
    idx: fc.integer(0, 6),
    gIdx: fc.integer(0, 4),
  }), 1, 25);
  fc.assertProperty(opArb, ops => {
    const b1 = createBoard('blank'); const b2 = createBoard('blank'); const b3 = createBoard('blank');
    b1.title = '画布一'; b2.title = '画布二'; b3.title = '画布三';
    let ws: Workspace = { schema: 1, activeBoardId: b1.id, boards: [b1, b2, b3], groups: [], trash: [] };
    for (const op of ops) {
      if (op.kind === 'addGroup') ws = addGroup(ws, `分组 ${op.gIdx}`);
      else if (op.kind === 'removeGroup' && ws.groups?.length) ws = removeGroup(ws, ws.groups[op.gIdx % ws.groups.length].id);
      else if (op.kind === 'move' && ws.boards.length) {
        const b = ws.boards[op.idx % ws.boards.length];
        const gid = ws.groups?.length && op.gIdx % 2 === 0 ? ws.groups[op.gIdx % ws.groups.length].id : undefined;
        ws = moveBoard(ws, b.id, undefined, gid);
      } else if (op.kind === 'trash' && ws.boards.length > 1) {
        ws = trashBoard(ws, ws.boards[op.idx % ws.boards.length].id);
      } else if (op.kind === 'restore' && ws.trash?.length) {
        ws = restoreBoard(ws, ws.trash[op.idx % ws.trash.length].board.id);
      } else if (op.kind === 'emptyTrash') {
        ws = emptyTrash(ws);
      }
      assert.doesNotThrow(() => validateWorkspace(ws), `validateWorkspace failed after ${op.kind}`);
      assert.ok(ws.boards.length >= 1 && ws.boards.some(b => b.id === ws.activeBoardId));
      const activeIds = new Set(ws.boards.map(b => b.id));
      for (const t of ws.trash ?? []) assert.equal(activeIds.has(t.board.id), false, 'board in both active and trash');
    }
  }, { runs: 60 });
});

test('PBT [storage + agent-board + duplicateNode + #8b + #10d]: malicious payloads rejected, agent edit keeps immutable fields, duplicateNode stays valid', () => {
  // Dangerous URLs always rejected by safeUrl
  fc.assertProperty(fc.constantFrom(
    'javascript:alert(1)', 'vbscript:msgbox(1)', 'file:///etc/passwd', 'data:text/html,<script>',
    'https://user:pass@example.com/a', 'http://example.com/\x00bad', 'data:image/svg+xml,<svg/>',
  ), bad => {
    assert.equal(safeUrl(bad), null);
  }, { runs: 10 });

  // Prototype pollution & unknown keys always rejected by validateBoard
  fc.assertProperty(fc.constantFrom('__proto__', 'constructor', 'prototype', 'unknownExtraField'), key => {
    const raw = JSON.parse(`{"id":"b1","title":"t","description":"","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","nodes":[],"edges":[],"viewport":{"x":0,"y":0,"zoom":1},"${key}":"x"}`);
    assert.throws(() => validateBoard(raw));
  }, { runs: 8 });

  // applyAgentEdit preserves createdAt, viewport, storage, groupId and rejects stale updatedAt
  fc.assertProperty(fc.record({
    newTitle: fc.stringFrom(['文', '稿', 'A', '1', ' '], 1, 40),
    stale: fc.boolean(),
    hasGroup: fc.boolean(),
    forgedGroup: fc.option(fc.constantFrom('bad-g', 'other-g'), 0.3),
  }), ({ newTitle, stale, hasGroup, forgedGroup }) => {
    const cur = createBoard('blank');
    if (hasGroup) cur.groupId = 'real-group';
    cur.viewport = { x: 123, y: 456, zoom: 1.25 };
    const incoming = structuredClone(cur);
    incoming.title = newTitle.trim() || '有效标题';
    incoming.viewport = { x: 9999, y: 9999, zoom: 0.1 };
    incoming.createdAt = '1999-01-01T00:00:00.000Z';
    if (forgedGroup !== undefined) incoming.groupId = forgedGroup; else delete incoming.groupId;
    if (stale) incoming.updatedAt = '2020-01-01T00:00:00.000Z';
    const res = applyAgentEdit(cur, incoming);
    if (stale) {
      assert.equal(res.kind, 'conflict');
    } else {
      assert.equal(res.kind, 'apply');
      if (res.kind === 'apply') {
        assert.equal(res.board.createdAt, cur.createdAt);
        assert.deepEqual(res.board.viewport, cur.viewport);
        assert.equal(res.board.groupId, cur.groupId);
      }
    }
  }, { runs: 60 });

  // duplicateNode always produces valid node even at max 500-char title
  fc.assertProperty(fc.integer(1, 500), len => {
    const n = createNode('note');
    n.data.title = '题'.repeat(len);
    const dup = duplicateNode(n);
    assert.ok(dup.data.title.length <= 500 && dup.id !== n.id);
    const b = createBoard('blank'); b.nodes = [n, dup];
    assert.doesNotThrow(() => validateBoard(b));
  }, { runs: 50 });

  // mergeFolderMedia never overwrites concurrent body/title edits and preserves immutability
  fc.assertProperty(fc.integer(1, 15), count => {
    const board = createBoard('blank');
    board.storage = { id: 'loc-1', directory: 'C:\\tmp\\b' };
    board.nodes = Array.from({ length: count }, (_, i) => {
      const n = createNode('video'); n.id = `v-${i}`;
      Object.assign(n.data, { url: `media://lib/c-${i}.mp4`, nativeProjectId: 'lib', nativeAssetId: `a-${i}` });
      return n;
    });
    const saved = structuredClone(board);
    saved.nodes[0].data.url = 'field-media://loc-1/disk-0';
    const current = structuredClone(board);
    current.nodes[0].data.title = '并发修改后的标题';
    current.nodes[0].data.body = '并发修改后的笔记';
    const ws: Workspace = { schema: 1, activeBoardId: current.id, boards: [current] };
    const merged = mergeFolderMedia(ws, board, saved);
    assert.equal(merged.boards[0].nodes[0].data.url, 'field-media://loc-1/disk-0');
    assert.equal(merged.boards[0].nodes[0].data.title, '并发修改后的标题');
    assert.equal(merged.boards[0].nodes[0].data.body, '并发修改后的笔记');
    assert.equal(current.nodes[0].data.url, 'media://lib/c-0.mp4', 'input must not mutate');
  }, { runs: 40 });
});

test('PBT [SSRF + URL normalization + ad4dc1f split playback + pasted-text]: public IP soundness, idempotent links & single-group pairing', () => {
  // Random private/reserved IPv4 & IPv6 always rejected across ALL 3 SSRF guards
  const privV4Arb = fc.oneOf(
    fc.tuple(fc.constant(0), fc.integer(0, 255), fc.integer(0, 255), fc.integer(0, 255)),
    fc.tuple(fc.constant(10), fc.integer(0, 255), fc.integer(0, 255), fc.integer(0, 255)),
    fc.tuple(fc.constant(100), fc.integer(64, 127), fc.integer(0, 255), fc.integer(0, 255)),
    fc.tuple(fc.constant(127), fc.integer(0, 255), fc.integer(0, 255), fc.integer(0, 255)),
    fc.tuple(fc.constant(169), fc.constant(254), fc.integer(0, 255), fc.integer(0, 255)),
    fc.tuple(fc.constant(172), fc.integer(16, 31), fc.integer(0, 255), fc.integer(0, 255)),
    fc.tuple(fc.constant(192), fc.constant(168), fc.integer(0, 255), fc.integer(0, 255)),
    fc.tuple(fc.constant(198), fc.constantFrom(18, 19), fc.integer(0, 255), fc.integer(0, 255)),
    fc.tuple(fc.integer(224, 255), fc.integer(0, 255), fc.integer(0, 255), fc.integer(0, 255)),
  );
  fc.assertProperty(privV4Arb, ([a, b, c, d]) => {
    const ip = `${a}.${b}.${c}.${d}`;
    assert.equal(isPublicIp(ip), false);
    assert.equal(isPublicXAddress(ip), false);
    assert.equal(isPublicAddress(ip), false);
    assert.throws(() => assertPublicPageUrl(`http://${ip}/test`));
    assert.throws(() => validateXResourceUrl(`https://${ip}/a.png`, 'image'));
  }, { runs: 100 });

  // Random IPv6 non-2000::/3 or special ranges always rejected
  const badV6Arb = fc.oneOf(
    fc.map(fc.integer(0, 0x1fff), w0 => `${w0.toString(16)}::1`),
    fc.map(fc.integer(0x4000, 0xffff), w0 => `${w0.toString(16)}::1`),
    fc.map(fc.integer(0, 0xffff), w2 => `2001:0000:${w2.toString(16)}::1`),
    fc.map(fc.integer(0, 0xffff), w2 => `2001:0db8:${w2.toString(16)}::1`),
    fc.map(fc.integer(0, 0xffff), w1 => `2002:${w1.toString(16)}::1`),
    fc.map(fc.integer(0, 0x0fff), w1 => `3fff:${w1.toString(16)}::1`),
  );
  fc.assertProperty(badV6Arb, ip => {
    assert.equal(isPublicIp(ip), false, `rejected ${ip}`);
    assert.equal(isPublicXAddress(ip), false, `X rejected ${ip}`);
    assert.equal(isPublicHostOrIp(ip), false, `host rejected ${ip}`);
  }, { runs: 100 });

  // X link normalization idempotency & Bilibili page key discrimination
  const xArb = fc.record({
    host: fc.constantFrom('x.com', 'twitter.com', 'mobile.twitter.com', 'mobile.x.com'),
    handle: fc.stringFrom(['a', 'b', 'u', '1', '_'], 1, 12),
    id: fc.stringFrom(['1', '2', '3', '4', '5', '6', '7', '8', '9'], 12, 19),
    track: fc.constantFrom('', '?s=20&t=abc', '?utm_source=test'),
  });
  fc.assertProperty(xArb, ({ host, handle, id, track }) => {
    const raw = `https://${host}/${handle}/status/${id}${track}`;
    const n1 = normalizeXLink(raw);
    const n2 = normalizeXLink(n1.url);
    assert.equal(n1.id, id);
    assert.equal(n2.url, n1.url, 'normalizeXLink must be idempotent');
    assert.equal(n2.key, n1.key);
  }, { runs: 60 });

  fc.assertProperty(fc.tuple(fc.integer(1, 20), fc.integer(1, 20)), ([p1, p2]) => {
    const k1 = normalizeVideoInput(`https://www.bilibili.com/video/BV1xx411c7mD?p=${p1}&spm_id_from=123`).key;
    const k2 = normalizeVideoInput(`https://www.bilibili.com/video/BV1xx411c7mD?p=${p2}`).key;
    assert.equal(k1 === k2, p1 === p2, 'Bilibili page parameter must determine key equality');
  }, { runs: 40 });

  // ad4dc1f selectSplitPlayback: never returns a video when multiple distinct CDN groups compete; picks highest bitrate in a single group
  fc.assertProperty(fc.record({
    b1: fc.integer(100, 900),
    b2: fc.integer(1000, 5000),
    multiGroup: fc.boolean(),
  }), ({ b1, b2, multiGroup }) => {
    const base = [
      `https://v26-web.douyinvod.com/media-video-1.mp4?br=${b1}&l=grp1`,
      `https://v26-web.douyinvod.com/media-video-2.mp4?br=${b2}&l=grp1`,
      `https://v26-web.douyinvod.com/media-audio-1.m4a?br=128&l=grp1`,
    ];
    if (multiGroup) {
      base.push(`https://v26-web.douyinvod.com/media-video-3.mp4?br=9999&l=grp2`);
      assert.equal(selectSplitPlayback('抖音', base), undefined, 'ambiguous multi-group playback must return undefined');
    } else {
      const picked = selectSplitPlayback('抖音', base);
      assert.ok(picked);
      assert.ok(picked!.videoUrl.includes(`br=${b2}`), 'must pick highest bitrate');
      assert.ok(picked!.audioUrl?.includes('media-audio-1'));
    }
  }, { runs: 40 });

  // pastedMaterial never throws on arbitrary text
  fc.assertProperty(fc.stringFrom(['https://example.com/a ', 'https://x.com/u/status/1234567890123456 ', '普通笔记 ', '\n', 'https://www.bilibili.com/video/BV1xx411c7mD '], 0, 6), s => {
    const m = pastedMaterial(s);
    assert.equal(typeof m.x, 'boolean');
    assert.ok(Array.isArray(m.videos) && Array.isArray(m.pages) && typeof m.note === 'string');
  }, { runs: 40 });
});
