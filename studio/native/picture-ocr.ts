import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { PictureScan } from '../src/picture-translation';
import { ocrCommand } from './image-text';

const run = promisify(execFile);

// The shipped runtime uses RapidOCR. A local Paddle wrapper can point at a
// separate Python environment and model cache. Never run a renderer-supplied path.
async function runtime() {
  const root = process.env.CANVAS_RUNTIME;
  if (root) {
    const python = path.join(root, 'python', process.platform === 'win32' ? 'python.exe' : 'bin/python3');
    if (existsSync(python)) return { python, engine: 'rapid', env: process.env };
  }
  const wrapper = ocrCommand();
  if (path.isAbsolute(wrapper) && /\.cmd$/i.test(wrapper) && existsSync(wrapper)) {
    const cmd = await readFile(wrapper, 'utf8');
    const python = /^"([^"\r\n]+\\python\.exe)"\s+"[^"\r\n]+\\ocr_run\.py"/im.exec(cmd)?.[1];
    const cache = /^set\s+"PADDLE_PDX_CACHE_HOME=([^"\r\n]+)"/im.exec(cmd)?.[1];
    if (python && path.isAbsolute(python) && existsSync(python) && cache && existsSync(cache)) {
      return { python, engine: 'paddle', env: { ...process.env, PADDLE_PDX_CACHE_HOME: cache, PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: 'True' } };
    }
  }
  throw new Error('未找到能定位文字的本地识图工具，已保留原图。');
}

let busy = false;
export async function scanPictures(input: unknown): Promise<(PictureScan | null)[]> {
  if (!Array.isArray(input) || !input.length || input.length > 12 ||
      input.some(bytes => !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 8 * 1024 * 1024) ||
      input.reduce((n, bytes) => n + bytes.length, 0) > 32 * 1024 * 1024) throw new Error('这批配图太大，无法识别。');
  const { python, engine, env } = await runtime();
  const worker = path.join(process.env.CANVAS_WORKER_DIR || path.join(__dirname, '../native/workers'), 'picture_ocr.py');
  if (busy) throw new Error('本地识图正在运行，请稍后再试。');
  busy = true;
  let folder: string | undefined;
  try {
    const dir = folder = await mkdtemp(path.join(tmpdir(), 'whence-pictures-'));
    for (const [i, bytes] of input.entries()) await writeFile(path.join(dir, i + '.img'), bytes);
    await run(python, ['-X', 'utf8', worker, dir, engine], {
      env: { ...env, OPENCV_IO_MAX_IMAGE_PIXELS: '20000000' }, windowsHide: true, timeout: 240_000,
    });
    return await Promise.all(input.map(async (_, i) => JSON.parse(await readFile(path.join(dir, i + '.json'), 'utf8'))));
  } catch {
    throw new Error('本地识图未完成，已保留原图。请检查识图工具后重试。');
  } finally {
    busy = false;
    if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
}
