import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { transform } from 'esbuild';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Exercise the real startup/close handlers without a display or an installed Electron binary. */
async function desktop(failure?: string, loadFailure?: string) {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'whence-startup-'));
  const state = { flushes: 0, quits: 0, closes: 0, serverCloses: 0, startupErrors: [] as string[], saveErrors: [] as string[] };
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  let current: WindowStub | undefined;
  let ready!: () => void;
  const settled = new Promise<void>(resolve => { ready = resolve; });
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    getPath: () => profile,
    setPath() {},
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    quit() { state.quits++; if (current && !current.isDestroyed()) current.close(); },
  });
  class WindowStub extends EventEmitter {
    private destroyed = false;
    private loaded = false;
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {}, setWindowOpenHandler() {}, getURL: () => 'http://127.0.0.1:51000/',
      send: (channel: string, id: string) => {
        if (channel !== 'studio:flush') return;
        state.flushes++;
        if (this.loaded) queueMicrotask(() => ipcMain.emit('studio:flushed', { sender: this.webContents }, id, null));
      },
    });
    constructor() { super(); current = this; }
    setMenuBarVisibility() {}
    isDestroyed() { return this.destroyed; }
    async loadURL() { if (loadFailure) throw new Error(loadFailure); this.loaded = true; ready(); }
    close() {
      let prevented = false;
      this.emit('close', { preventDefault() { prevented = true; } });
      if (!prevented) this.destroy();
    }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      app.emit('window-all-closed');
    }
  }
  const stubs: Record<string, unknown> = {
    electron: {
      app, BrowserWindow: WindowStub, ipcMain, nativeTheme: { shouldUseDarkColors: false },
      protocol: { registerSchemesAsPrivileged() {}, handle() {} },
      dialog: {
        showErrorBox(_title: string, message: string) { state.startupErrors.push(message); ready(); },
        async showMessageBox(_window: unknown, options: { message: string }) { state.saveErrors.push(options.message); return { response: 0 }; },
      },
    },
    './store': {}, './export': {}, './media': {}, '../studio/native/transcription-readiness': {},
    '../studio/native/window-appearance': { followAppearance() {}, savedAppearance: () => 'system', windowGround: () => '#fff' },
    '../studio/native/agent-board-server': {},
    '../studio/native/desktop-server': { async startDesktopServer() {
      if (failure) throw new Error(failure);
      return { url: 'http://127.0.0.1:51000/', async close() { state.serverCloses++; } };
    } },
    '../studio/native/canvas-desktop': { async open() {}, register() {}, hasActiveImports: () => false, async close() { state.closes++; } },
  };
  const source = await fs.readFile(path.join(repoRoot, 'electron/main.ts'), 'utf8');
  const { code } = await transform(source, { loader: 'ts', format: 'cjs', target: 'node24' });
  runInNewContext(code, {
    require: (name: string) => Object.hasOwn(stubs, name) ? stubs[name] : require(name),
    __dirname: path.join(repoRoot, 'studio/dist-native'),
    process: { env: { CANVAS_USER_DATA: profile }, platform: 'linux', execPath: '/installed/whence' },
    Error,
    console: { error() {} },
    setTimeout: (callback: () => void, delay: number) => { const timer = setTimeout(callback, delay); timer.unref(); timers.add(timer); return timer; },
    clearTimeout,
  });
  const cleanup = async () => { for (const timer of timers) clearTimeout(timer); await fs.rm(profile, { recursive: true, force: true }); };
  try {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([settled, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('startup did not settle')), 2000); })]); }
    finally { clearTimeout(timeout); }
    await new Promise(resolve => setImmediate(resolve));
    return { state, window: current!, cleanup };
  } catch (error) { await cleanup(); throw error; }
}

test('startup failure destroys the unloaded window and shuts down once without requesting a renderer flush', async () => {
  for (const reason of ['本地端口被占用', 'desktop-origin.json 无法读取']) {
    const run = await desktop(reason);
    try {
      assert.deepEqual(run.state.startupErrors, [reason]);
      assert.equal(run.window.isDestroyed(), true);
      assert.equal(run.state.flushes, 0);
      assert.deepEqual(run.state.saveErrors, []);
      assert.equal(run.state.closes, 1, 'startup catch and window-all-closed share the same shutdown');
      assert.equal(run.state.quits, 1);
    } finally { await run.cleanup(); }
  }
});

test('closing a successfully loaded desktop still waits for the renderer flush', async () => {
  const run = await desktop();
  try {
    run.window.close();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(run.state.flushes, 1);
    assert.deepEqual(run.state.startupErrors, []);
    assert.deepEqual(run.state.saveErrors, []);
    assert.equal(run.window.isDestroyed(), true);
    assert.equal(run.state.serverCloses, 1);
    assert.equal(run.state.quits, 1);
  } finally { await run.cleanup(); }
});

test('page startup failure also closes an already started loopback service once', async () => {
  const run = await desktop(undefined, '页面无法加载');
  try {
    assert.deepEqual(run.state.startupErrors, ['页面无法加载']);
    assert.equal(run.state.flushes, 0);
    assert.equal(run.state.serverCloses, 1);
    assert.equal(run.state.closes, 1);
    assert.equal(run.state.quits, 1);
    assert.equal(run.window.isDestroyed(), true);
  } finally { await run.cleanup(); }
});
