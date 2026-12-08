import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNative } from './build-native.mjs';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.dirname(studioRoot);
const studioOnly = process.argv.includes('--studio-only');

function runNode(scriptRel, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(repoRoot, scriptRel), ...args], {
      cwd,
      stdio: 'inherit',
      windowsHide: true,
    });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${scriptRel} exited with code ${code}`)));
  });
}

const tasks = [
  runNode('node_modules/typescript/bin/tsc', ['--noEmit'], studioRoot),
  runNode('node_modules/vite/bin/vite.js', ['build'], studioRoot),
];
if (!studioOnly) tasks.push(buildNative().then(entry => console.log(`来处独立桌面已构建：${entry}`)));

const results = await Promise.allSettled(tasks);
const failed = results.filter(r => r.status === 'rejected');
if (failed.length) {
  for (const item of failed) console.error(item.reason?.message ?? item.reason);
  process.exitCode = 1;
}
