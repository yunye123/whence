import test from 'node:test';
import assert from 'node:assert/strict';
import { articlePictures, pictureRegions, translatePictures, type PictureMap, type PictureScan } from '../src/picture-translation';
import { translateEnglish } from '../src/english-translation';
import { scanPictures } from '../native/picture-ocr';
import type { FieldTranslateAPI } from '../native/contracts';

const base: PictureScan = { width: 800, height: 500, lines: [
  { text: 'Learn to', x: 100, y: 40, w: 360, h: 40 },
  { text: 'focus.', x: 99, y: 90, w: 150, h: 39 },
  { text: 'high', x: 25, y: 200, w: 65, h: 30 },
  { text: 'low', x: 470, y: 200, w: 50, h: 30 },
  { text: 'CHALLENGE', x: 20, y: 250, w: 26, h: 200 },
  { text: '中文', x: 230, y: 350, w: 90, h: 35 },
] };

test('OCR merges wrapped sentences but not chart columns, short labels, or vertical axes', () => {
  const regions = pictureRegions(base);
  assert.deepEqual(regions.map(r => r.text), ['Learn to focus.', 'high', 'low', 'CHALLENGE']);
  assert.equal(regions[0].rows.length, 2);
  assert.equal(regions[0].w, 361);
  assert.equal(regions[0].h, 89);
});

test('body requests exclude local picture refs and reinsert them in reading order', async () => {
  const marker = '![封面](field-picture:abc:1)';
  const body = marker + '\n\nThe first sentence.\n\n' + marker + '\n\nThe end.';
  assert.deepEqual(articlePictures({ kind: 'link', body, title: '', pictures: ['https://example.test/a.png'] }), ['abc']);
  const result = await translateEnglish({ contentType: 'interfaceBatch', segments: [{ id: 'body', text: body }] }, {
    apiKey: 'fake', baseUrl: 'https://example.test', model: 'mock',
    fetch: async (_, init) => {
      assert.doesNotMatch(init.body, /field-picture/);
      const content = JSON.stringify({ segments: [{ id: 's1', text: '结束。' }, { id: 's0', text: '第一句。' }] });
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
    },
  });
  assert.equal(result.segments[0].text, marker + '\n\n第一句。\n\n' + marker + '\n\n结束。');
});

test('one broken image is isolated, cached rows are not billed twice, only missing translations retry', async () => {
  const db: PictureMap = new Map();
  let reads = 0;
  const batches: string[][] = [];
  const bridge: FieldTranslateAPI = {
    scanPictures: async images => images.map(bytes => bytes[0] === 2 ? null : bytes[0] === 3 ? { ...base, lines: [] } : base),
    translate: async input => {
      assert.equal(input.contentType, 'pictureBatch');
      batches.push(input.segments.map(s => s.text));
      return { ok: true, error: '', segments: input.segments.map(s => ({
        id: s.id, text: batches.length === 1 && s.text === 'high' ? '' : '中文', error: '',
      })) };
    },
  };
  const run = (ids: string[]) => translatePictures(ids, 'Article', bridge, async id => {
    reads++;
    return Uint8Array.of(Number(id));
  }, () => {}, async (id, value) => {
    if (value) db.set(id, structuredClone(value));
    return structuredClone(db.get(id));
  });
  const first = await run(['1', '2', '3', '4']);
  assert.equal(first.pictures.has('2'), false);
  assert.equal(first.pictures.get('3')?.regions.length, 0);
  assert.equal(first.pictures.get('4')?.regions[1].zh, undefined);
  await run(['1', '3', '4']);
  const done = await run(['1', '3', '4']);
  assert.equal(reads, 4);
  assert.deepEqual(batches, [['Learn to focus.', 'high', 'low', 'CHALLENGE'], ['high']]);
  assert.match(done.notice, /2 张配图已翻译/);
});

test('desktop OCR accepts bounded bytes only, never renderer paths', async () => {
  for (const invalid of [[], ['private.jpg'], [new Uint8Array()], Array(13).fill(Uint8Array.of(1))]) {
    await assert.rejects(scanPictures(invalid), /无法识别/);
  }
});
