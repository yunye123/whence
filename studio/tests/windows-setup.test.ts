import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertEmptyProfile, pythonPth } from '../scripts/package-windows.mjs';

test('embeddable Python is told to use the installer site-packages', () => {
  const rewritten = pythonPth('python312.zip\r\n.\r\n\r\n# Uncomment to run site.main() automatically\r\n#import site\r\n');
  assert.equal(rewritten, 'python312.zip\r\n.\r\nLib\\site-packages\r\nimport site\r\n');
  assert.equal(rewritten.includes('#'), false);
});

test('Windows setup permits a missing or empty profile without changing the output', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'whence-setup-empty-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await assertEmptyProfile(directory);
  await fs.mkdir(path.join(directory, 'profile'));
  await fs.writeFile(path.join(directory, 'existing-app.txt'), 'keep until the build succeeds');
  await assertEmptyProfile(directory);
  assert.deepEqual(await fs.readdir(path.join(directory, 'profile')), []);
  assert.equal(await fs.readFile(path.join(directory, 'existing-app.txt'), 'utf8'), 'keep until the build succeeds');
});

test('Windows setup refuses a populated profile and preserves user data', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'whence-setup-data-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const data = path.join(directory, 'profile', 'IndexedDB');
  await fs.mkdir(data, { recursive: true });
  await fs.writeFile(path.join(data, 'board.json'), '{"draft":"keep my work"}');
  await fs.writeFile(path.join(directory, 'existing-app.txt'), 'old app');
  await assert.rejects(assertEmptyProfile(directory), /输出目录已有用户资料/);
  assert.equal(await fs.readFile(path.join(data, 'board.json'), 'utf8'), '{"draft":"keep my work"}');
  assert.equal(await fs.readFile(path.join(directory, 'existing-app.txt'), 'utf8'), 'old app');
});

test('Windows setup refuses an invalid profile path instead of treating it as empty', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'whence-setup-invalid-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const profile = path.join(directory, 'profile');
  await fs.writeFile(profile, 'unexpected data');
  await assert.rejects(assertEmptyProfile(directory));
  assert.equal(await fs.readFile(profile, 'utf8'), 'unexpected data');
});
