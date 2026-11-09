import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import { assertRealVideoAdvancement } from '../tests/support/video-frame.mjs';
import { closeInspector, exportFormat, nativePortableExport, revealSidebarControl } from './smoke-steps.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const studio = path.join(root, 'studio');
const sourceEntry = process.argv.includes('--source-entry');
const out = path.join(studio, 'output', 'packaged-smoke', `${process.platform}-${process.arch}-${Date.now()}`);
const profile = path.join(out, 'profile');
const version = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version;
const executablePath = sourceEntry ? createRequire(import.meta.url)('electron')
  : process.platform === 'win32' ? path.join(root, 'release', 'win-unpacked', '来处.exe')
    : process.platform === 'darwin' ? path.join(root, 'release', process.arch === 'arm64' ? 'mac-arm64' : 'mac', '来处.app', 'Contents', 'MacOS', '来处')
      : path.join(root, 'release', 'linux-unpacked', '来处');
const env = { ...process.env };
for (const name of ['CANVAS_DEV_URL', 'CANVAS_LAUNCH_TOKEN', 'CANVAS_HEADLESS', 'CANVAS_RUNTIME', 'ELECTRON_RUN_AS_NODE']) delete env[name];
const args = sourceEntry ? [path.join(studio, 'dist-native', 'main.cjs')] : [];
if (process.platform === 'linux' && !process.env.DISPLAY) args.unshift('--no-sandbox', '--ozone-platform=headless');
const report = { status: 'running', scope: sourceEntry ? 'built distribution entry, without an installer' : 'packaged app on the runner native architecture, without installer or OS first-launch approval', platform: process.platform, arch: process.arch, version, checks: [], pageErrors: [], out };
let app, page;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const activeBoard = value => value?.boards.find(board => board.id === value.activeBoardId);
const content = value => value.boards.map(({ viewport, ...board }) => board);
await fs.mkdir(out, { recursive: true });

async function launch(userData = profile) {
  await fs.mkdir(userData, { recursive: true });
  app = await electron.launch({ executablePath, args, env: { ...env, CANVAS_USER_DATA: userData }, timeout: 45_000 });
  app.process().stdout?.on('data', bytes => { void fs.appendFile(path.join(out, 'stdout.log'), bytes); });
  app.process().stderr?.on('data', bytes => { void fs.appendFile(path.join(out, 'stderr.log'), bytes); });
  page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/$/, { timeout: 45_000 });
  const metadata = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, version: app.getVersion(), userData: app.getPath('userData') }));
  assert.equal(path.resolve(metadata.userData), path.resolve(userData));
  if (!sourceEntry) { assert.equal(metadata.packaged, true); assert.equal(metadata.version, version); }
  (report.launches ??= []).push(metadata);
  return new URL(page.url()).origin;
}

async function close() {
  if (!app) return;
  const closed = app.waitForEvent('close', { timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.close()));
  await closed;
  app = null;
}

async function workspace(matches = value => Boolean(activeBoard(value))) {
  await page.getByTestId('save-status').waitFor({ state: 'attached' });
  const deadline = Date.now() + 20_000;
  do {
    const value = await page.evaluate(async () => {
      if (!document.querySelector('[data-testid="save-status"].is-saved')) return null;
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('field-creator-workspace', 1);
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise((resolve, reject) => {
          const request = db.transaction('workspace', 'readonly').objectStore('workspace').get('main');
          request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
        });
      } finally { db.close(); }
    });
    if (value && matches(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  assert.fail('The saved workspace did not reach the expected content');
}

async function openMaterial(title) {
  const item = page.locator('.library-item').filter({ has: page.getByText(title, { exact: true }) });
  await revealSidebarControl(page, item);
  await item.dblclick();
  await page.getByLabel('资料标题', { exact: true }).waitFor();
}

async function mediaBytes(url) {
  return page.evaluate(async url => {
    const response = await fetch(url, { cache: 'no-store' });
    const bytes = await response.arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return { status: response.status, size: bytes.byteLength, type: response.headers.get('content-type'), origin: location.origin, sha256: Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') };
  }, url);
}

async function assertImage(title, sha256) {
  await openMaterial(title);
  const preview = page.locator('.inspector-image-open img');
  await preview.waitFor();
  const image = await preview.evaluate(async image => {
    await image.decode();
    return { src: image.currentSrc, width: image.naturalWidth, height: image.naturalHeight };
  });
  assert.ok(image.width > 0 && image.height > 0, 'the inspector must decode the imported image');
  const bytes = await mediaBytes(image.src);
  assert.equal(bytes.status, 200);
  assert.equal(bytes.sha256, sha256, 'the inspector must read the original image bytes');
  const viewer = page.locator('dialog.viewer[open] .viewer__canvas > img');
  await viewer.waitFor();
  assert.equal(await viewer.evaluate(async image => { await image.decode(); return image.currentSrc; }), image.src);
  await page.getByRole('button', { name: '关闭原图', exact: true }).click();
  await closeInspector(page);
  return { width: image.width, height: image.height, size: bytes.size, sha256: bytes.sha256 };
}

async function withDirectoryPicker(directory, action) {
  // Substitute only the OS picker; the UI still invokes the real directory writer/reader.
  await app.evaluate(({ dialog }, directory) => {
    globalThis.__fieldSmokeOriginalOpenDialog = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, directory);
  try { return await action(); }
  finally {
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = globalThis.__fieldSmokeOriginalOpenDialog; delete globalThis.__fieldSmokeOriginalOpenDialog; });
  }
}

function assertBoardShape(board, expected) {
  assert.equal(board.title, expected.title);
  assert.equal(board.nodes.length, expected.nodes.length);
  assert.equal(board.edges.length, expected.edges.length);
  const nodes = new Set(board.nodes.map(node => node.id));
  assert.ok(board.edges.every(edge => nodes.has(edge.source) && nodes.has(edge.target)), 'restored edges must reference restored nodes');
}

async function assertFolderMedia(board, title, sha256) {
  const image = board.nodes.find(node => node.data.kind === 'image' && node.data.title === title);
  assert.ok(image?.data.mediaId && board.storage);
  const url = `field-media://${board.storage.id}/${image.data.mediaId}`;
  const bytes = await mediaBytes(url);
  assert.equal(bytes.status, 200, 'the installed renderer origin must be allowed to read field-media');
  assert.equal(bytes.origin, new URL(page.url()).origin);
  assert.equal(bytes.type, 'image/webp');
  assert.equal(bytes.sha256, sha256, 'field-media must serve the exported directory image bytes');
  return { url, ...bytes };
}

try {
  await fs.access(executablePath);
  const origin = await launch();
  report.origin = origin;
  await page.getByRole('button', { name: /^我做视频：打开示例画布/ }).waitFor();
  const pictures = await page.locator('.welcome img').evaluateAll(async images => {
    await Promise.all(images.map(image => image.decode()));
    return images.map(image => ({ src: image.currentSrc, width: image.naturalWidth }));
  });
  assert.ok(pictures.length > 0 && pictures.every(image => image.width > 0 && image.src.startsWith(origin + '/assets/')));
  const range = await page.evaluate(async () => {
    const response = await fetch('/assets/samples/breakfast-stall.mp4', { headers: { Range: 'bytes=0-31' } });
    return { status: response.status, bytes: (await response.arrayBuffer()).byteLength, type: response.headers.get('content-type') };
  });
  assert.deepEqual(range, { status: 206, bytes: 32, type: 'video/mp4' });
  report.checks.push('welcome images and sample video range served from packaged resources');

  await page.getByRole('button', { name: /^我做视频：打开示例画布/ }).click();
  let saved = await workspace();
  const boardId = saved.activeBoardId;
  await openMaterial('凌晨四点的早餐摊');
  report.playback = await assertRealVideoAdvancement(page);
  await page.getByRole('button', { name: '暂停', exact: true }).click();
  await closeInspector(page);
  report.checks.push('real sample video frames decode and advance');

  const picture = path.join(out, 'migration-image.webp');
  const original = await fs.readFile(path.join(studio, 'public', 'assets', 'samples', 'v01-stall.webp'));
  await fs.writeFile(picture, original);
  const pictureTitle = path.basename(picture, '.webp');
  const originalHash = digest(original);
  await page.getByLabel('素材文件', { exact: true }).setInputFiles(picture);
  await page.getByRole('status').filter({ hasText: '已导入 1 个素材' }).waitFor();
  await workspace(value => activeBoard(value)?.nodes.some(node => node.data.title === pictureTitle && node.data.mediaId));
  const portable = path.join(out, 'canvas.field.json');
  await nativePortableExport(app, page, portable);
  const exported = JSON.parse(await fs.readFile(portable, 'utf8'));
  assert.equal(exported.format, 'field-board');
  assert.ok(exported.media.some(media => digest(Buffer.from(media.data, 'base64')) === originalHash), 'portable export must contain the imported image bytes');
  report.checks.push('native portable export includes imported image bytes');

  await page.getByRole('button', { name: '导出作品', exact: true }).click();
  await page.getByRole('radio', { name: /^本地地址/ }).click();
  const link = await page.locator('.export-dialog__address strong').innerText();
  assert.equal(link, `${origin}/agent/boards/${boardId}`);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  const read = await fetch(link);
  assert.equal(read.status, 200);
  const snapshot = await read.json();
  assert.equal(snapshot.board.id, boardId);
  const changed = { ...snapshot.board, title: '安装入口持久化验证' };
  const write = await fetch(link, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ board: changed }) });
  assert.equal(write.status, 200);
  const stale = await fetch(link, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ board: changed }) });
  assert.equal(stale.status, 409, 'stale agent writes must still be rejected');
  await page.getByTestId('board-title').filter({ visible: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="board-title"]')?.value === '安装入口持久化验证');
  saved = await workspace(value => activeBoard(value)?.id === boardId && activeBoard(value)?.title === '安装入口持久化验证');
  assert.equal(saved.boards.find(board => board.id === boardId).title, '安装入口持久化验证');
  report.checks.push('exported local link supports GET, PUT and stale-write protection');

  await close();
  assert.equal(await launch(), origin, 'installed profile origin must survive a full restart');
  await page.getByTestId('canvas').waitFor();
  const reopened = await workspace(value => activeBoard(value)?.id === boardId && activeBoard(value)?.title === '安装入口持久化验证');
  assert.equal(reopened.activeBoardId, saved.activeBoardId);
  assert.deepEqual(content(reopened), content(saved));
  report.checks.push('normal shutdown, stable origin and identical persisted board content after restart');
  await close();

  const importedProfile = path.join(out, 'imported-profile');
  const importedOrigin = await launch(importedProfile);
  await page.getByRole('button', { name: /^我做视频：打开示例画布/ }).waitFor();
  await workspace();
  await page.getByLabel('画布文件', { exact: true }).setInputFiles(portable);
  const hasImportedImage = value => activeBoard(value)?.nodes.some(node => node.data.title === pictureTitle && node.data.mediaId);
  const importedWorkspace = await workspace(hasImportedImage);
  const imported = activeBoard(importedWorkspace);
  assertBoardShape(imported, exported.board);
  const oldIds = new Set([exported.board.id, ...exported.board.nodes.map(node => node.id), ...exported.board.edges.map(edge => edge.id), ...exported.media.map(media => media.id)]);
  const newIds = [imported.id, ...imported.nodes.map(node => node.id), ...imported.edges.map(edge => edge.id), ...imported.nodes.flatMap(node => node.data.mediaId ? [node.data.mediaId] : [])];
  assert.ok(newIds.every(id => !oldIds.has(id)), 'portable import must rebuild board, node, edge and media IDs');
  report.importedImage = await assertImage(pictureTitle, originalHash);
  report.checks.push('portable file imported through the UI into a separate profile with rebuilt IDs, title, nodes, edges and original image bytes');
  await close();
  assert.equal(await launch(importedProfile), importedOrigin);
  const importedAgain = await workspace(value => activeBoard(value)?.id === imported.id && hasImportedImage(value));
  assert.deepEqual(content(importedAgain), content(importedWorkspace));
  await assertImage(pictureTitle, originalHash);
  report.checks.push('portable import and inspector image bytes survive a normal restart of the separate profile');

  const directoryParent = path.join(out, 'directory-copies');
  await fs.mkdir(directoryParent);
  await withDirectoryPicker(directoryParent, async () => {
    await page.getByRole('button', { name: '导出作品', exact: true }).click();
    await exportFormat(page, 'directory');
    await page.locator('.toast-stack').getByText('完整画布目录已保存', { exact: true }).waitFor({ timeout: 60_000 });
  });
  const copies = (await fs.readdir(directoryParent, { withFileTypes: true })).filter(entry => entry.isDirectory());
  assert.equal(copies.length, 1, 'the native writer must create one complete directory copy');
  const directory = await fs.realpath(path.join(directoryParent, copies[0].name));
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'canvas.field.json'), 'utf8'));
  assert.equal(manifest.format, 'field-folder');
  assertBoardShape(manifest.board, imported);
  assert.notEqual(manifest.board.id, imported.id);
  assert.ok(manifest.media.some(media => media.sha256 === originalHash), 'the directory manifest must include the imported image');
  for (const media of manifest.media) {
    const bytes = await fs.readFile(path.join(directory, media.file));
    assert.equal(bytes.length, media.size);
    assert.equal(digest(bytes), media.sha256, 'every directory media file must match its manifest');
  }
  const afterDirectoryExport = await workspace(value => activeBoard(value)?.id === imported.id);
  assert.deepEqual(content(afterDirectoryExport), content(importedAgain), 'directory export must leave the source workspace content unchanged');
  report.directory = directory;
  await close();

  const folderProfile = path.join(out, 'folder-profile');
  const folderOrigin = await launch(folderProfile);
  await page.getByRole('button', { name: /^我做视频：打开示例画布/ }).click();
  await workspace();
  const folderWorkspace = await withDirectoryPicker(directory, async () => {
    await page.getByRole('toolbar', { name: '画布工具', exact: true }).getByRole('button', { name: '添加', exact: true }).click();
    await page.getByRole('menuitem', { name: '所有导入方式', exact: true }).click();
    await page.getByRole('button', { name: /^打开本机画布/ }).click();
    return workspace(value => activeBoard(value)?.storage?.directory === directory && hasImportedImage(value));
  });
  const folder = activeBoard(folderWorkspace);
  assertBoardShape(folder, manifest.board);
  assert.equal(folder.id, manifest.board.id);
  await assertImage(pictureTitle, originalHash);
  report.folderMedia = await assertFolderMedia(folder, pictureTitle, originalHash);
  report.checks.push('complete directory exported and reopened through native UI in another clean profile, with verified files, inspector image and renderer-origin field-media access');
  await close();
  assert.equal(await launch(folderProfile), folderOrigin);
  const folderAgain = await workspace(value => activeBoard(value)?.id === folder.id && hasImportedImage(value));
  assert.deepEqual(content(folderAgain), content(folderWorkspace));
  await assertImage(pictureTitle, originalHash);
  await assertFolderMedia(activeBoard(folderAgain), pictureTitle, originalHash);
  report.checks.push('directory image and field-media access survive a normal restart');
  assert.deepEqual(report.pageErrors, []);
  await close();
  report.status = 'passed';
} catch (error) {
  report.status = 'failed'; report.failure = error.stack || String(error);
  if (page && !page.isClosed()) await fs.writeFile(path.join(out, 'failure-ui.txt'), await page.locator('body').ariaSnapshot().catch(() => '')).catch(() => {});
} finally {
  if (app) {
    try { await close(); }
    catch (error) { report.closeFailure = String(error); await app?.close().catch(() => {}); report.status = 'failed'; }
  }
  await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'passed') process.exitCode = 1;
}
