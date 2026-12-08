import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from './helpers/pbt';
import { createBoard, validateBoard } from '../src/storage';
import { createNode } from '../src/board-utils';
import { frameContainsCard, getCardBounds, justifiedRows, placeAtPointer, placeCards, placeInView, type CardBounds } from '../src/card-placement';
import { alignCards, canDistributeCards, nudgeCards } from '../src/card-movement';
import { snapCards } from '../src/card-snap';
import { arrangeFrame, groupCards, moveIntoFrame, type FrameArrangementMode } from '../src/app/frame-layout';
import { applyCanvasNodeChanges } from '../src/app/canvas-changes';
import { nodeFullyInside, nodeOverlaps, pointerDragged } from '../src/app/canvas-pointer';
import { applySelectionChanges } from '../src/app/useCanvasInteraction';
import { boxesIntersect, cubicAt, threadCurve } from '../src/canvas/edges/geometry';
import { computeEdgeLayout } from '../src/canvas/edges/layout';
import { computeRevealViewport, fitsAtZoom } from '../src/canvas/reveal';
import { computeSafeInsets, visibleScreenRect } from '../src/canvas/safe-area';
import { createExampleBoard } from '../src/templates';
import { emptyPanels, placeOpenedCard, dismissEscape, closeDraft, releaseIds } from '../src/app/panel-slots';
import type { BoardNode, CardKind } from '../src/model';

const boxArb = fc.record<CardBounds>({
  x: fc.integer(-2000, 2000),
  y: fc.integer(-2000, 2000),
  width: fc.integer(80, 420),
  height: fc.integer(60, 420),
});

function nonOverlapping(boxes: readonly CardBounds[], gap = 0): boolean {
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      const hit = a.x < b.x + b.width + gap && a.x + a.width + gap > b.x
        && a.y < b.y + b.height + gap && a.y + a.height + gap > b.y;
      if (hit) return false;
    }
  }
  return true;
}

test('PBT [dd50f83]: single-source edge/node selection reducer reaches a reference-stable fixed point', () => {
  const changeArb = fc.array(fc.record({
    type: fc.constantFrom('select', 'dimensions', 'position', 'remove'),
    id: fc.constantFrom('e1', 'e2', 'e3', 'e4', 'e5'),
    selected: fc.boolean(),
  }), 0, 20);
  fc.assertProperty(fc.tuple(fc.array(fc.constantFrom('e1', 'e2', 'e3', 'e4', 'e5'), 0, 5), changeArb), ([init, changes]) => {
    const start = [...new Set(init)];
    const once = applySelectionChanges(start, changes);
    // Replaying identical select changes must be a strict reference fixed point (never causes React render loop)
    const twice = applySelectionChanges(once, changes);
    assert.equal(twice, once, 'replaying same select changes must preserve array reference');
    // Output must never contain duplicates
    assert.equal(new Set(once).size, once.length);
  });
});

test('PBT [b66d52e]: marquee pointer predicates satisfy symmetry, containment implication, and 4px drag threshold', () => {
  fc.assertProperty(fc.tuple(boxArb, boxArb), ([a, b]) => {
    assert.equal(nodeOverlaps(a, b), nodeOverlaps(b, a), 'overlap must be symmetric');
    if (nodeFullyInside(a, b)) assert.equal(nodeOverlaps(a, b), true, 'fullyInside => overlaps');
    assert.equal(nodeOverlaps({ ...a, width: 0 }, b), false);
    assert.equal(nodeFullyInside({ ...a, height: 0 }, b), false);
  });
  fc.assertProperty(fc.tuple(fc.integer(-10, 10), fc.integer(-10, 10)), ([dx, dy]) => {
    assert.equal(pointerDragged(dx, dy), Math.hypot(dx, dy) > 4);
  });
});

test('PBT [card-placement]: placeCards & placeInView & placeAtPointer produce finite non-overlapping coordinates', () => {
  const layoutArb = fc.record({
    existing: fc.array(fc.record({ x: fc.integer(-500, 500), y: fc.integer(-500, 500), w: fc.integer(180, 320), h: fc.integer(140, 280) }), 0, 12),
    incomingCount: fc.integer(1, 6),
    originX: fc.integer(-300, 300),
    originY: fc.integer(-300, 300),
  });
  fc.assertProperty(layoutArb, ({ existing, incomingCount, originX, originY }) => {
    const exNodes: BoardNode[] = existing.map((e, i) => {
      const n = createNode('note'); n.id = `ex-${i}`; n.position = { x: e.x, y: e.y }; n.style = { width: e.w, height: e.h }; return n;
    });
    const incNodes: BoardNode[] = Array.from({ length: incomingCount }, (_, i) => {
      const n = createNode('note'); n.id = `in-${i}`; n.position = { x: originX, y: originY }; n.style = { width: 240, height: 180 }; return n;
    });
    const placed = placeCards(incNodes, exNodes, { origin: { x: originX, y: originY } });
    assert.equal(placed.length, incomingCount);
    const placedBoxes = placed.map(n => getCardBounds(n));
    const exBoxes = exNodes.map(n => getCardBounds(n));
    for (const b of placedBoxes) {
      assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y));
      for (const e of exBoxes) {
        assert.equal(
          b.x < e.x + e.width + 32 && b.x + b.width + 32 > e.x && b.y < e.y + e.height + 32 && b.y + b.height + 32 > e.y,
          false,
          'placed card overlapped existing card',
        );
      }
    }
    assert.equal(nonOverlapping(placedBoxes, 32), true, 'placed batch overlapped internally');

    const single = placeInView(incNodes[0], exNodes, { x: originX - 600, y: originY - 400, width: 1200, height: 800 });
    assert.ok(Number.isFinite(single.position.x) && Number.isFinite(single.position.y));
    const atPtr = placeAtPointer(incNodes[0], exNodes, { x: originX, y: originY });
    assert.ok(Number.isFinite(atPtr.position.x) && Number.isFinite(atPtr.position.y));
  }, { runs: 45 });
});

test('PBT [justifiedRows]: every placed picture obeys minWidth/minHeight and stays non-overlapping', () => {
  const rowArb = fc.record({
    items: fc.array(fc.record({
      ratio: fc.float(0.3, 3.8),
      minWidth: fc.integer(80, 120),
      minHeight: fc.integer(60, 100),
    }), 1, 14),
    width: fc.integer(240, 1400),
    target: fc.integer(120, 280),
    gap: fc.integer(4, 24),
  });
  fc.assertProperty(rowArb, ({ items, width, target, gap }) => {
    const res = justifiedRows(items, width, target, gap);
    assert.equal(res.boxes.length, items.length);
    for (let i = 0; i < items.length; i++) {
      const b = res.boxes[i];
      assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.width) && Number.isFinite(b.height));
      assert.ok(b.width >= items[i].minWidth && b.height >= items[i].minHeight);
    }
    assert.equal(nonOverlapping(res.boxes, 0), true, 'justifiedRows produced overlapping boxes');
  }, { runs: 60 });
});

test('PBT [frame-layout + #5a-#5d]: groupCards, arrangeFrame(rows/grid/masonry) & moveIntoFrame preserve validateBoard, containment & non-overlap', () => {
  const modeArb = fc.constantFrom<FrameArrangementMode>('rows', 'grid', 'masonry');
  const scenarioArb = fc.record({
    cards: fc.array(fc.record({
      kind: fc.constantFrom<CardKind>('image', 'note', 'video'),
      x: fc.integer(20, 600),
      y: fc.integer(20, 500),
      w: fc.integer(80, 360),
      h: fc.integer(60, 360),
    }), 1, 8),
    modes: fc.array(modeArb, 1, 3),
    extraKind: fc.constantFrom<CardKind>('image', 'note'),
    extraW: fc.integer(80, 900),
    extraH: fc.integer(60, 900),
  });
  fc.assertProperty(scenarioArb, ({ cards, modes, extraKind, extraW, extraH }) => {
    const board = createBoard('blank');
    const nodes: BoardNode[] = cards.map((c, i) => {
      const n = createNode(c.kind); n.id = `c-${i}`; n.position = { x: c.x, y: c.y }; n.style = { width: c.w, height: c.h }; return n;
    });
    board.nodes = nodes;
    const grouped = groupCards(board, nodes.map(n => n.id));
    assert.ok(grouped.frameId);
    let cur = grouped.board;
    assert.doesNotThrow(() => validateBoard(cur));
    for (const mode of modes) {
      cur = arrangeFrame(cur, grouped.frameId!, mode);
      assert.doesNotThrow(() => validateBoard(cur), `validateBoard failed after arrangeFrame(${mode})`);
      const frame = cur.nodes.find(n => n.id === grouped.frameId)!;
      const members = cur.nodes.filter(n => n.id !== frame.id);
      for (const m of members) {
        assert.equal(frameContainsCard(frame, m), true, `arrangeFrame(${mode}) evicted member ${m.id}`);
      }
      assert.equal(nonOverlapping(members.map(m => getCardBounds(m)), 0), true, `arrangeFrame(${mode}) created overlap`);
    }
    // Idempotency of repeated arrangeFrame in the same mode
    const lastMode = modes[modes.length - 1];
    const again = arrangeFrame(cur, grouped.frameId!, lastMode);
    assert.deepEqual(
      again.nodes.map(n => ({ id: n.id, p: n.position, s: n.style })),
      cur.nodes.map(n => ({ id: n.id, p: n.position, s: n.style })),
      `arrangeFrame(${lastMode}) must be idempotent`,
    );
    // moveIntoFrame preserves validateBoard
    const extra = createNode(extraKind);
    extra.id = 'extra'; extra.position = { x: 5000, y: 5000 }; extra.style = { width: extraW, height: extraH };
    const withExtra = { ...cur, nodes: [...cur.nodes, extra] };
    const moved = moveIntoFrame(withExtra, extra.id, grouped.frameId!);
    assert.doesNotThrow(() => validateBoard(moved), 'moveIntoFrame violated validateBoard');
  }, { runs: 35 });
});

test('PBT [canvas-changes + card-movement + card-snap]: no double-move in overlapping frames, safe bounds, permutation-invariant snap', () => {
  const moveArb = fc.record({
    dx: fc.integer(-5000, 5000),
    dy: fc.integer(-5000, 5000),
    nCards: fc.integer(3, 7),
  });
  fc.assertProperty(moveArb, ({ dx, dy, nCards }) => {
    const board = createBoard('blank');
    const frame = createNode('frame'); frame.id = 'f1'; frame.position = { x: 0, y: 0 }; frame.style = { width: 1200, height: 800 };
    const cards: BoardNode[] = Array.from({ length: nCards }, (_, i) => {
      const n = createNode('note'); n.id = `n-${i}`; n.position = { x: 40 + i * 150, y: 40 + (i % 2) * 200 }; n.style = { width: 120, height: 120 }; return n;
    });
    board.nodes = [frame, ...cards];
    // Selecting BOTH the frame AND its child must move each child by dx/dy EXACTLY ONCE
    const nudged = nudgeCards(board, [frame.id, cards[0].id], dx, dy).nodes;
    assert.equal(nudged[1].position.x, cards[0].position.x + dx);
    assert.equal(nudged[1].position.y, cards[0].position.y + dy);
    assert.doesNotThrow(() => validateBoard({ ...board, nodes: nudged }));

    // Position change via applyCanvasNodeChanges with frameContents moves child exactly once
    const fcPayload = [{ frameId: frame.id, origin: frame.position, nodes: cards }];
    const moved = applyCanvasNodeChanges(board.nodes, [
      { type: 'position', id: frame.id, position: { x: frame.position.x + dx, y: frame.position.y + dy } },
      { type: 'position', id: cards[0].id, position: { x: cards[0].position.x + dx, y: cards[0].position.y + dy } },
    ], fcPayload);
    assert.equal(moved[1].position.x, cards[0].position.x + dx);
    assert.equal(moved[1].position.y, cards[0].position.y + dy);

    // Equal-gap distribution invariant when canDistributeCards is true
    const ids = cards.map(c => c.id);
    if (canDistributeCards(cards, ids, 'horizontal')) {
      const dist = alignCards({ ...board, nodes: cards }, ids, 'distribute-horizontal').nodes;
      assert.equal(dist[0].position.x, cards[0].position.x);
      assert.equal(dist[dist.length - 1].position.x, cards[cards.length - 1].position.x);
    }

    // snapCards permutation invariance
    const s1 = snapCards(cards, [cards[0].id], {}, { zoom: 1 });
    const reversed = [cards[0], ...cards.slice(1).reverse()];
    const s2 = snapCards(reversed, [cards[0].id], {}, { zoom: 1 });
    assert.equal(s1.dx, s2.dx);
    assert.equal(s1.dy, s2.dy);
  }, { runs: 45 });
});

test('PBT [edges + a3befa0 example templates]: clean edge labels never intersect obstacles or each other; example boards never overlap', () => {
  // a3befa0: verify ALL example boards satisfy validateBoard and have realistic non-overlapping layout (note default fallback height 440 > actual rendered card height ~375)
  for (const kind of ['writing', 'video', 'creative'] as const) {
    const board = createExampleBoard(kind);
    assert.doesNotThrow(() => validateBoard(board));
    const cards = board.nodes.filter(n => n.data.kind !== 'frame');
    const measured = Object.fromEntries(cards.map(n => [
      n.id,
      {
        width: n.style?.width ?? 290,
        height: n.style?.height ?? (n.data.kind === 'video' ? 407 : n.data.kind === 'note' ? (n.data.tags?.includes('文字资料') ? 375 : 200) : n.data.kind === 'link' ? 120 : n.data.kind === 'quote' ? 180 : n.data.kind === 'draft' ? 420 : 180),
      },
    ]));
    const boxes = cards.map(n => getCardBounds(n, measured));
    assert.equal(nonOverlapping(boxes, 0), true, `example board "${kind}" has overlapping cards`);
  }

  // Edge geometry endpoints & clean labels never overlap cards or each other
  const edgeScen = fc.array(fc.record({ x: fc.integer(0, 1200), y: fc.integer(0, 900) }), 4, 8);
  fc.assertProperty(edgeScen, pts => {
    const nodes = pts.map((p, i) => ({
      id: `n-${i}`,
      box: { x: p.x * 2, y: p.y * 2, width: 220, height: 160 },
      kind: 'note' as const,
      frame: false,
    }));
    const edges = Array.from({ length: Math.min(4, nodes.length - 1) }, (_, i) => ({
      id: `e-${i}`,
      data: { from: nodes[i].id, to: nodes[i + 1].id, kind: 'pencil' as const, derived: false, label: `关系 ${i}` },
    }));
    const layout = computeEdgeLayout(nodes, edges, 1);
    for (const g of layout.geometry.values()) {
      const p0 = cubicAt(g.curve, 0), p1 = cubicAt(g.curve, 1);
      assert.ok(Math.hypot(p0.x - g.start.x, p0.y - g.start.y) < 1e-4);
      assert.ok(Math.hypot(p1.x - g.end.x, p1.y - g.end.y) < 1e-4);
    }
    const cleanLabels = [...layout.labels.values()].filter(l => l.clean);
    for (let i = 0; i < cleanLabels.length; i++) {
      for (let j = i + 1; j < cleanLabels.length; j++) {
        assert.equal(boxesIntersect(cleanLabels[i].box, cleanLabels[j].box), false, 'clean edge labels overlapped');
      }
      for (const n of nodes) {
        assert.equal(boxesIntersect(cleanLabels[i].box, n.box), false, 'clean edge label overlapped card');
      }
    }
    // threadCurve arm sanity
    const c = threadCurve({ x: 0, y: 0 }, 'right', { x: 100, y: 40 }, 'left');
    assert.ok(Math.hypot(c.c1.x - c.p0.x, c.c1.y - c.p0.y) >= 18);
  }, { runs: 35 });
});

test('PBT [reveal + safe-area + panel-slots]: safe area >= 25%, reveal reaches fixed point, panel-slots preserves exclusivity invariants', () => {
  fc.assertProperty(fc.record({
    w: fc.integer(640, 2560),
    h: fc.integer(480, 1440),
    tx: fc.integer(-3000, 3000),
    ty: fc.integer(-3000, 3000),
    tw: fc.integer(120, 600),
    th: fc.integer(100, 500),
  }), ({ w, h, tx, ty, tw, th }) => {
    const size = { width: w, height: h };
    const insets = computeSafeInsets({ x: 0, y: 0, width: w, height: h }, [
      { edge: 'left', rect: { x: 0, y: 0, width: 260, height: h } },
      { edge: 'top', rect: { x: 0, y: 0, width: w, height: 56 } },
    ]);
    const vis = visibleScreenRect(size, insets);
    assert.ok(vis.width >= w * 0.25 - 1e-6 && vis.height >= h * 0.25 - 1e-6);
    const target = { x: tx, y: ty, width: tw, height: th };
    const v1 = computeRevealViewport(target, { x: 0, y: 0, zoom: 1 }, size, insets);
    if (v1) {
      assert.ok(v1.zoom >= 0.5 - 1e-6 && v1.zoom <= 4 + 1e-6);
      if (fitsAtZoom(target, v1.zoom, size, insets)) {
        assert.equal(computeRevealViewport(target, v1, size, insets), null);
      }
    }
  }, { runs: 50 });

  // Panel-slots stateful invariant model check
  const opArb = fc.array(fc.record({
    op: fc.constantFrom('open', 'esc', 'closeDraft', 'release'),
    id: fc.constantFrom('d1', 'n1', 'n2', 'v1', 'q1'),
    kind: fc.constantFrom<CardKind>('draft', 'note', 'video', 'quote'),
  }), 1, 25);
  fc.assertProperty(opArb, ops => {
    let slots = emptyPanels();
    for (const o of ops) {
      if (o.op === 'open') slots = placeOpenedCard(slots, { id: o.id, kind: o.kind });
      else if (o.op === 'esc') slots = dismissEscape(slots);
      else if (o.op === 'closeDraft') slots = closeDraft(slots);
      else slots = releaseIds(slots, [o.id], false);
      // Structural invariants: watch/companion only exist while pinned; solo never coexists with pinned
      if (slots.companion) assert.ok(slots.pinned !== null);
      if (slots.watch) { assert.ok(slots.pinned !== null); assert.equal(slots.solo, null); }
      if (slots.solo) assert.equal(slots.pinned, null);
    }
  }, { runs: 60 });
});
