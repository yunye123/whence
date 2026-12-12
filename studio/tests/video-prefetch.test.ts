import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { VideoImportService, type VideoImportServiceOptions } from '../native/video-import-service';

async function until(check: () => boolean, reason: string) {
  const deadline = Date.now() + 3000;
  while (!check()) { assert.ok(Date.now() < deadline, reason); await delay(10); }
}

async function fixture(overrides: Partial<VideoImportServiceOptions> = {}) {
  const root = path.resolve(tmpdir());
  const directory = await fs.mkdtemp(path.join(root, 'whence-prefetch-'));
  const downloads: string[] = [], imports: string[] = [], transcripts: string[] = [];
  let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  const service = await VideoImportService.open({
    directory,
    detectTools: async () => ({ python: '', ffmpeg: '', ffprobe: '', model: '', downloader: true, checks: [] }),
    download: async (url, project) => {
      const name = path.basename(new URL(url).pathname);
      downloads.push(name);
      const parent = path.join(project, 'cache', 'downloads', randomUUID());
      await fs.mkdir(parent, { recursive: true });
      const filePath = path.join(parent, name);
      await fs.writeFile(filePath, name);
      return { filePath, source: { title: name } };
    },
    importMedia: async (file, project) => {
      const name = path.basename(file);
      imports.push(name);
      const relative = 'media/' + name;
      await fs.copyFile(file, path.join(project, relative));
      return { name, kind: 'video', path: relative, hash: name, durationMs: 2000, hasAudio: true, width: 320, height: 180, thumbnails: [] };
    },
    transcribeMedia: async (asset, _project, _tools, { signal } = {}) => {
      transcripts.push(asset.name);
      if (transcripts.length === 1) {
        signal?.addEventListener('abort', release, { once: true });
        await first;
      }
      return { engine: 'fixture', device: 'cpu', elapsedSeconds: 0, segments: [] };
    },
    ...overrides,
  });
  const submit = (nodeId: string, name = nodeId) => service.submit({ boardId: 'board', nodeId, url: `https://example.com/${name}.mp4` });
  const task = (id: string) => service.list().find(t => t.id === id)!;
  const ready = (id: string) => until(() => task(id).message.includes('等待上一条转写'), 'next download did not finish during transcription');
  const drain = () => until(() => !service.hasActiveTasks, 'queue did not drain');
  return { directory, service, downloads, imports, transcripts, release, submit, task, ready, drain, async clean() {
    release();
    await service.close();
    assert.equal(path.dirname(directory), root);
    assert.ok(path.basename(directory).startsWith('whence-prefetch-'));
    await fs.rm(directory, { recursive: true, force: true });
  } };
}

test('one video downloads ahead during transcription and waits its turn for media processing', async () => {
  const f = await fixture();
  try {
    const a = f.submit('a'), b = f.submit('b'), c = f.submit('c');
    await f.ready(b.id);
    assert.equal(f.task(a.id).status, 'transcribing');
    assert.equal(f.task(c.id).status, 'queued');
    assert.deepEqual(f.downloads, ['a.mp4', 'b.mp4']);
    assert.deepEqual(f.imports, ['a.mp4']);
    assert.deepEqual(f.transcripts, ['a.mp4']);
    f.release();
    await f.drain();
    assert.deepEqual(f.downloads, ['a.mp4', 'b.mp4', 'c.mp4']);
    assert.deepEqual(f.imports, f.downloads);
    assert.deepEqual(f.transcripts, f.downloads);
    assert.ok(f.service.list().every(t => t.status === 'completed'));
  } finally { await f.clean(); }
});

test('a late submission can be cancelled after prefetch without stopping ASR or leaking temporary files', async () => {
  const f = await fixture();
  try {
    const a = f.submit('a');
    await until(() => f.task(a.id).status === 'transcribing', 'first ASR did not start');
    const b = f.submit('b');
    await f.ready(b.id);
    const cancelled = f.service.cancel(b.id, b.attempt);
    await until(() => f.task(b.id).status === 'cancelled', 'prefetch did not cancel');
    assert.equal((await cancelled).status, 'cancelled');
    assert.deepEqual(await fs.readdir(path.join(f.directory, 'cache', 'downloads')), []);
    assert.equal(f.task(a.id).status, 'transcribing');
    const retried = await f.service.retry(b.id);
    await f.ready(b.id);
    await assert.rejects(f.service.cancel(b.id, b.attempt), /旧的取消请求/);
    assert.equal(retried.attempt, 2);
    f.release();
    await f.drain();
    assert.deepEqual(f.imports, ['a.mp4', 'b.mp4']);
    assert.deepEqual(f.transcripts, f.imports);
  } finally { await f.clean(); }
});

test('a cancelled transcription releases the prefetched video without downloading it again', async () => {
  const f = await fixture();
  try {
    const a = f.submit('a'), b = f.submit('b');
    await f.ready(b.id);
    await f.service.cancel(a.id);
    await f.drain();
    assert.equal(f.task(a.id).status, 'cancelled');
    assert.equal(f.task(b.id).status, 'completed');
    assert.deepEqual(f.downloads, ['a.mp4', 'b.mp4']);
    assert.equal(f.service.libraryState.transcripts.length, 1);
  } finally { await f.clean(); }
});

test('an ASR error leaves the next download usable and the saved first video retryable', async () => {
  let fail = true;
  let rejectFirst!: (error: Error) => void;
  const f = await fixture({ transcribeMedia: async () => {
    if (fail) return new Promise<never>((_, reject) => { rejectFirst = reject; });
    return { engine: 'test', device: 'cpu', elapsedSeconds: 1, segments: [] };
  } });
  try {
    const a = f.submit('a'), b = f.submit('b');
    await f.ready(b.id);
    fail = false;
    rejectFirst(new Error('controlled ASR error'));
    await f.drain();
    assert.equal(f.task(a.id).status, 'failed');
    assert.ok(f.task(a.id).assetId);
    assert.equal(f.task(b.id).status, 'completed');
    await f.service.retry(a.id);
    await f.drain();
    assert.equal(f.task(a.id).status, 'completed');
    assert.deepEqual(f.downloads, ['a.mp4', 'b.mp4']);
  } finally { rejectFirst?.(new Error('stop fixture')); await f.clean(); }
});

test('a duplicate queued URL reuses the first asset and transcript without a second download', async () => {
  const f = await fixture();
  try {
    const a = f.submit('a'), same = f.submit('same', 'a');
    await until(() => f.task(a.id).status === 'transcribing', 'first ASR did not start');
    f.release();
    await f.drain();
    assert.equal(f.task(same.id).status, 'completed');
    assert.equal(f.task(same.id).assetId, f.task(a.id).assetId);
    assert.deepEqual(f.downloads, ['a.mp4']);
    assert.deepEqual(f.transcripts, ['a.mp4']);
  } finally { await f.clean(); }
});

test('closing while a downloaded item waits interrupts both tasks and does not start a third', async () => {
  const f = await fixture();
  try {
    f.submit('a');
    const b = f.submit('b');
    f.submit('c');
    await f.ready(b.id);
    await f.service.close();
    assert.equal(f.service.hasActiveTasks, false);
    assert.deepEqual(f.downloads, ['a.mp4', 'b.mp4']);
    assert.deepEqual(f.imports, ['a.mp4']);
    assert.deepEqual(await fs.readdir(path.join(f.directory, 'cache', 'downloads')), []);
    const reopened = await VideoImportService.open({ directory: f.directory });
    try {
      assert.ok(reopened.list().every(t => t.status === 'interrupted'));
      assert.equal(reopened.hasActiveTasks, false);
      assert.doesNotMatch(reopened.list().find(t => t.id === b.id)!.message, /复用已下载|已下载的视频已保留/);
    } finally { await reopened.close(); }
  } finally { await f.clean(); }
});
