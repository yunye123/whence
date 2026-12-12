import { app, BrowserWindow, dialog, ipcMain, nativeTheme, protocol, shell } from 'electron';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectStore } from './store';
import { detectTools, importMedia, transcribeMedia } from './media';
import { missingToolsMessage, TRANSCRIPTION_GATES } from '../studio/native/transcription-readiness';
import { followAppearance, savedAppearance, windowGround } from '../studio/native/window-appearance';
import { registerAgentPort, startAgentBoardServer, type AgentBoardReply } from '../studio/native/agent-board-server';
import { serveLocalMediaRange } from '../studio/native/range-response';
import * as canvasDesktop from '../studio/native/canvas-desktop';
import type { Asset, CanvasItem, Job, ProjectState } from '../shared/types';

/** Bundled main.cjs lives in studio/dist-native. Workers, the icon and the offline page stay in studio/. */
const studioRoot = path.join(__dirname, '..');

protocol.registerSchemesAsPrivileged(['media', 'field-media'].map(scheme => ({ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } })));
let window: BrowserWindow;
let store: ProjectStore | null = null;
let closing = false;
let exporting = false;
let queueRunning = false;
const controllers = new Map<string, AbortController>();
const queue: { id: string; store: ProjectStore; run: (signal: AbortSignal, progress: (value: number, text: string) => void) => Promise<void> }[] = [];
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const current = () => { if (!store) throw new Error('请先创建或打开项目'); return store; };
const send = () => { if (store && window && !window.isDestroyed()) window.webContents.send('studio:state', store.state); };
function commit(target: ProjectStore, change: (state: ProjectState) => void) { const result = target.commit(change); if (target === store) send(); return result; }
const now = () => new Date().toISOString();
const uuid = () => randomUUID();
function assertIdle() {
  if (queueRunning || queue.length || exporting) throw new Error('请先完成或取消后台任务，再切换项目');
}
function assertWritable() { if (exporting) throw new Error('正在切换或打包项目，请稍后重试'); }
async function projectOperation<T>(operation: () => Promise<T>): Promise<T> {
  assertIdle(); exporting = true;
  try { return await operation(); } finally { exporting = false; }
}
async function remember(target: ProjectStore) {
  await fs.writeFile(path.join(app.getPath('userData'), 'last-project.json'), JSON.stringify({ directory: target.state.directory }));
}
async function selectDirectory(title: string) {
  const result = await dialog.showOpenDialog(window, { title, properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? undefined : result.filePaths[0];
}
function useStore(target: ProjectStore) {
  const previous = store; store = target; previous?.close(); send(); void remember(target).catch(console.error); return target.state;
}
function addNode(state: ProjectState, type: CanvasItem['type'], entityId: string) {
  const v = state.content.viewport; const index = state.content.nodes.length;
  state.content.nodes.push({ id: uuid(), type, entityId, x: (-v.x + 80) / v.zoom + (index % 3) * 65, y: (-v.y + 65) / v.zoom + (index % 5) * 55, width: type === 'video' ? 860 : 400, height: type === 'video' ? 500 : 380, group: '', createdRevision: state.revision + 1 });
}
function enqueue(target: ProjectStore, kind: Job['kind'], input: string, run: typeof queue[number]['run'], identifiers: Partial<Job> = {}) {
  const id = uuid();
  commit(target, state => state.jobs.unshift({ id, kind, status: 'queued', progress: 0, message: '等待处理', input, createdAt: now(), ...identifiers }));
  queue.push({ id, store: target, run }); void pump(); return id;
}
async function pump() {
  if (queueRunning) return;
  queueRunning = true;
  try {
    while (queue.length) {
      const entry = queue.shift()!; const controller = new AbortController(); controllers.set(entry.id, controller);
      const update = (change: Partial<Job>) => commit(entry.store, s => { const job = s.jobs.find(j => j.id === entry.id); if (job) Object.assign(job, change); });
      update({ status: 'running', message: '处理中' });
      let lastProgress = 0;
      try {
        await entry.run(controller.signal, (value, text) => { if (Date.now() - lastProgress > 350 || value >= 100) { lastProgress = Date.now(); update({ progress: Math.max(0, Math.min(99, value)), message: text }); } });
        if (controller.signal.aborted) throw new Error('已取消');
        update({ status: 'completed', progress: 100, message: '已完成', error: undefined });
      } catch (error) {
        update({ status: controller.signal.aborted ? 'cancelled' : 'failed', message: controller.signal.aborted ? '已取消' : '处理失败', error: errorText(error) });
      } finally { controllers.delete(entry.id); }
    }
  } finally { queueRunning = false; }
}
function registerAsset(target: ProjectStore, result: Omit<Asset, 'id' | 'createdAt' | 'sourceId'>, sourceId?: string) {
  const asset: Asset = { ...result, id: uuid(), createdAt: now(), sourceId };
  commit(target, state => { state.assets.push(asset); addNode(state, asset.kind, asset.id); if (sourceId) { const source = state.sources.find(s => s.id === sourceId); if (source) { source.status = '已导入'; source.error = undefined; } } });
  return asset;
}
async function importPaths(paths: string[], sourceId?: string) {
  assertWritable();
  const target = current();
  if (sourceId && !target.state.sources.some(s => s.id === sourceId)) throw new Error('来源已不存在');
  for (const input of paths) {
    if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('无效的文件路径');
    enqueue(target, 'import', input, async (signal, onProgress) => {
      const result = await importMedia(input, target.state.directory, { signal, onProgress });
      if (signal.aborted) return;
      registerAsset(target, result, sourceId);
    }, { sourceId });
  }
}
async function startTranscript(id: string, cpu = false) {
  assertWritable();
  const target = current(); const asset = target.state.assets.find(a => a.id === id);
  if (!asset || asset.kind !== 'video') throw new Error('找不到视频');
  if (!asset.hasAudio) throw new Error('这条视频没有音轨，可以使用手动选段和截图');
  if (target.state.jobs.some(j => j.assetId === id && j.kind === 'transcribe' && ['queued', 'running'].includes(j.status))) throw new Error('该视频已在转写队列中');
  let tools;
  try { tools = await detectTools(); }
  catch { throw new Error('没有检查成本机的转写工具。请打开侧栏「本机工具」再检查一次。'); }
  const gap = missingToolsMessage(tools.checks, TRANSCRIPTION_GATES);
  if (gap) throw new Error(gap);
  enqueue(target, 'transcribe', id, async (signal, onProgress) => {
    const result = await transcribeMedia(asset, target.state.directory, tools, { signal, cpu, onProgress });
    if (!signal.aborted) commit(target, state => state.transcripts.push({ ...result, id: uuid(), assetId: id, createdAt: now() }));
  }, { assetId: id });
}

const MEDIA_MIME: Record<string, string> = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
function mediaResponse(request: Request): Promise<Response> {
  return serveLocalMediaRange(request, async url => {
    const target = canvasDesktop.projectForMedia(url.hostname) ?? current();
    if (url.hostname !== target.state.id) return new Response('Project closed', { status: 404 });
    const relative = decodeURIComponent(url.pathname.slice(1)).replace(/\\/g, '/');
    if (!/^(media|cache)\//.test(relative) || relative.split('/').some(s => s === '..' || s === '.')) return new Response('Forbidden', { status: 403 });
    const absolute = await fs.realpath(path.join(target.state.directory, relative));
    const root = await fs.realpath(target.state.directory);
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    if (!absolute.toLowerCase().startsWith(prefix.toLowerCase())) return new Response('Forbidden', { status: 403 });
    const stat = await fs.stat(absolute);
    if (!stat.isFile()) return new Response('Not found', { status: 404 });
    return { file: absolute, size: stat.size, mime: MEDIA_MIME[path.extname(absolute).toLowerCase()] ?? 'application/octet-stream' };
  }, 'File unavailable');
}

function registerIpc() {
  const handle = (name: string, handler: (...args: any[]) => unknown) => ipcMain.handle(`studio:${name}`, (event, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error('无效请求来源');
    return handler(...args);
  });
  handle('state', () => store?.state ?? null);
  canvasDesktop.register(handle, selectDirectory);
  handle('diagnostics', () => detectTools());
  handle('create', async (name: string, parentDirectory?: string) => projectOperation(async () => { const selected = parentDirectory ?? await selectDirectory('选择保存位置（自动创建项目子文件夹）'); if (!selected) return null; return useStore(ProjectStore.createInDirectory(selected, name.trim() || '未命名项目')); }));
  handle('open', async (directory?: string) => projectOperation(async () => { const selected = directory ?? await selectDirectory('打开包含 project.sqlite 的项目文件夹'); if (!selected) return null; canvasDesktop.rejectManagedLibrary(selected); return useStore(ProjectStore.open(selected)); }));
  handle('import', async (paths?: string[], sourceId?: string) => {
    assertWritable(); const projectId = current().state.id; let selected = paths;
    if (!selected) { const result = await dialog.showOpenDialog(window, { properties: ['openFile', 'multiSelections'], filters: [{ name: '视频与图片', extensions: ['mp4','mov','mkv','webm','avi','m4v','png','jpg','jpeg','webp','gif','bmp'] }] }); if (result.canceled) return; selected = result.filePaths; }
    if (current().state.id !== projectId) throw new Error('项目已切换，请重新导入');
    if (!Array.isArray(selected) || selected.length > 100) throw new Error('每次最多导入 100 个文件'); await importPaths(selected, sourceId);
  });
  handle('transcribe', (id: string, cpu?: boolean) => startTranscript(id, cpu));
  handle('external', async (url: string) => { const value = new URL(url); if (!['http:', 'https:'].includes(value.protocol)) throw new Error('仅允许打开网页链接'); await shell.openExternal(url); });
}
async function requestFlush() {
  const requestId = uuid();
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => { ipcMain.removeListener('studio:flushed', listener); reject(new Error('保存响应超时')); }, 10000);
    const listener = (event: Electron.IpcMainEvent, id: string, error: string | null) => { if (event.sender !== window.webContents || id !== requestId) return; clearTimeout(timeout); ipcMain.removeListener('studio:flushed', listener); error ? reject(new Error(error)) : resolve(); };
    ipcMain.on('studio:flushed', listener); window.webContents.send('studio:flush', requestId);
  });
}

const agentReplies = new Map<string, (reply: AgentBoardReply) => void>();
let closeAgentBoard: () => Promise<void> = async () => {};
function listenForAgentReplies() {
  ipcMain.on('field-agent-board:reply', (event, requestId: unknown, status: unknown, body: unknown, media?: AgentBoardReply['media']) => {
    if (!window || event.sender !== window.webContents || typeof requestId !== 'string' || typeof status !== 'number' || typeof body !== 'string') return;
    const done = agentReplies.get(requestId);
    if (!done) return;
    agentReplies.delete(requestId);
    done({ status, body, media });
  });
}
async function openAgentLink() {
  listenForAgentReplies();
  const server = await startAgentBoardServer((boardId, method, body, share) => new Promise(resolve => {
    if (!window || window.isDestroyed()) { resolve({ status: 503, body: '{"error":"来处窗口还没准备好。"}' }); return; }
    const requestId = uuid();
    const timer = setTimeout(() => { agentReplies.delete(requestId); resolve({ status: 503, body: '{"error":"来处还没有打开这张画布。"}' }); }, 5000);
    agentReplies.set(requestId, reply => { clearTimeout(timer); resolve(reply); });
    window.webContents.send('field-agent-board:request', requestId, boardId, method, body, share);
  }));
  closeAgentBoard = server.close;
  const token = process.env.CANVAS_LAUNCH_TOKEN;
  const page = process.env.CANVAS_DEV_URL;
  if (token && page) await registerAgentPort(page, token, server.port);
}
function shutDownDesktop() { return closeAgentBoard().catch(() => {}).finally(() => canvasDesktop.close().finally(() => app.quit())); }

const bundledRuntime = path.join(path.dirname(process.execPath), 'runtime');
if (existsSync(path.join(bundledRuntime, 'installed.json'))) {
  if (!process.env.CANVAS_RUNTIME?.trim()) process.env.CANVAS_RUNTIME = bundledRuntime;
  if (!process.env.CANVAS_USER_DATA?.trim()) process.env.CANVAS_USER_DATA = path.join(path.dirname(process.execPath), 'profile');
}
if (process.env.CANVAS_USER_DATA) app.setPath('userData', path.resolve(process.env.CANVAS_USER_DATA));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { window?.show(); window?.focus(); });
  app.whenReady().then(async () => {
    await fs.mkdir(app.getPath('userData'), { recursive: true });
    process.env.CANVAS_WORKER_DIR = path.join(studioRoot, 'native', 'workers');
    await canvasDesktop.open({ userData: app.getPath('userData'), legacyProject: () => store, window: () => window });
    protocol.handle('field-media', request => canvasDesktop.fieldMedia(request));
    protocol.handle('media', mediaResponse);
    // field.ico keeps its file name so an existing desktop shortcut still points at it.
    window = new BrowserWindow({
      width: 1540, height: 980, minWidth: 1000, minHeight: 650,
      backgroundColor: windowGround(savedAppearance(app.getPath('userData')), nativeTheme.shouldUseDarkColors),
      title: '来处', icon: path.join(studioRoot, 'desktop-assets', 'field.ico'), show: !process.env.CANVAS_HEADLESS,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: !process.env.CANVAS_HEADLESS },
    });
    window.setMenuBarVisibility(false);
    followAppearance(window, { ipcMain, nativeTheme, directory: app.getPath('userData') });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => { if (url !== window.webContents.getURL()) event.preventDefault(); });
    try { const last = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'last-project.json'), 'utf8')); if (!process.env.CANVAS_TEST) store = ProjectStore.open(last.directory); } catch { /* Welcome screen remains available. */ }
    registerIpc();
    try { await openAgentLink(); } catch (error) { console.error(`本地地址没有接上：${errorText(error)}`); }
    window.on('close', event => {
      if (closing) return; event.preventDefault();
      void (async () => {
        try {
          if (exporting) { await dialog.showMessageBox(window, { title: '来处', type: 'info', message: '正在切换或打包项目，请完成后再退出。' }); return; }
          await requestFlush();
          if (queueRunning || queue.length || canvasDesktop.hasActiveImports()) { const result = await dialog.showMessageBox(window, { title: '来处', type: 'question', buttons: ['继续等待', '保存并退出'], defaultId: 0, cancelId: 0, message: '还有后台任务。退出会暂停后台处理；重新打开后可在视频卡片上继续。' }); if (result.response === 0) return; }
          for (const controller of controllers.values()) controller.abort();
          queue.length = 0; await canvasDesktop.close(); closing = true; window.destroy();
        } catch (error) { await dialog.showMessageBox(window, { title: '来处', type: 'error', message: '尚未保存成功，已保留窗口', detail: errorText(error) }); }
      })();
    });
    const dev = process.env.CANVAS_DEV_URL;
    if (dev && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(dev)) await window.loadURL(dev);
    else await window.loadFile(path.join(studioRoot, 'dist', 'index.html'));
  }).catch(error => { console.error(error); dialog.showErrorBox('画布启动失败', errorText(error)); void shutDownDesktop(); });
  app.on('window-all-closed', () => { void shutDownDesktop(); });
}
