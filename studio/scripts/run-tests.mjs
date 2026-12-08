import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const studioRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.dirname(studioRoot);
const tsxCli = path.join(repoRoot, 'node_modules/tsx/dist/cli.mjs');
const testsDir = path.join(studioRoot, 'tests');

const GLOBAL_MUTATION_RE = /globalThis\.(document|window|navigator|localStorage|fetch|Element|HTMLElement|matchMedia|requestAnimationFrame|IntersectionObserver|ResizeObserver)|Object\.defineProperty\(globalThis|\bprocess\.env\.[A-Z0-9_]+\s*=|\bprocess\.chdir\b|from\s+['"]playwright['"]/;

function runWorker(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [tsxCli, ...args], {
      cwd: studioRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('close', code => resolve({ code: code ?? 1, out, err }));
  });
}

async function runPool(jobs, limit) {
  const results = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const idx = next++;
      const job = jobs[idx];
      results[idx] = { ...job, ...(await runWorker(job.args)) };
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, worker));
  return results;
}

const cliArgs = process.argv.slice(2);
if (cliArgs.length) {
  const res = await runWorker(['--test', ...cliArgs]);
  process.stdout.write(res.out);
  process.stderr.write(res.err);
  process.exitCode = res.code;
} else {
  const started = performance.now();
  const entries = (await fs.readdir(testsDir)).filter(f => f.endsWith('.test.ts')).sort();
  const isolated = [];
  const pure = [];
  await Promise.all(entries.map(async file => {
    const rel = path.join('tests', file);
    const src = await fs.readFile(path.join(testsDir, file), 'utf8');
    if (GLOBAL_MUTATION_RE.test(src)) isolated.push(rel);
    else pure.push(rel);
  }));
  // Schedule the browser contract test first so it starts immediately at t=0.
  isolated.sort((a, b) => Number(b.includes('contract-classes')) - Number(a.includes('contract-classes')) || a.localeCompare(b));
  pure.sort();

  const cpu = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  const pureBucketsCount = Math.max(2, Math.min(3, Math.floor(cpu / 4)));
  const buckets = Array.from({ length: pureBucketsCount }, () => []);
  pure.forEach((file, index) => buckets[index % pureBucketsCount].push(file));

  const jobs = [
    ...isolated.map(file => ({ label: file, args: ['--test', file] })),
    ...buckets.filter(b => b.length).map((files, i) => ({
      label: `pure-batch-${i + 1} (${files.length} files)`,
      args: ['--test', '--test-isolation=none', ...files],
    })),
  ];

  // Keep total concurrent workers modest so Playwright/Vite never thrashes CPU with 10+ Node workers.
  const results = await runPool(jobs, Math.max(4, Math.min(6, Math.floor(cpu / 2))));

  let total = 0, pass = 0, fail = 0, cancelled = 0, skipped = 0, todo = 0;
  let anyFailed = false;
  for (const res of results) {
    const pick = key => {
      let sum = 0;
      for (const m of res.out.matchAll(new RegExp(`ℹ ${key} (\\d+)`, 'g'))) sum += Number(m[1]);
      return sum;
    };
    total += pick('tests');
    pass += pick('pass');
    fail += pick('fail');
    cancelled += pick('cancelled');
    skipped += pick('skipped');
    todo += pick('todo');
    if (res.code !== 0) {
      anyFailed = true;
      console.error(`\n✖ Worker failed: ${res.label} (exit ${res.code})`);
      if (res.out) process.stdout.write(res.out);
      if (res.err) process.stderr.write(res.err);
    }
  }
  const durationMs = performance.now() - started;
  console.log(`ℹ workers ${results.length} (${isolated.length} isolated + ${buckets.filter(b => b.length).length} batched across ${entries.length} test files)`);
  console.log(`ℹ tests ${total}`);
  console.log(`ℹ pass ${pass}`);
  console.log(`ℹ fail ${fail}`);
  console.log(`ℹ cancelled ${cancelled}`);
  console.log(`ℹ skipped ${skipped}`);
  console.log(`ℹ todo ${todo}`);
  console.log(`ℹ duration_ms ${durationMs.toFixed(4)}`);
  if (anyFailed || fail > 0 || cancelled > 0 || total === 0) process.exitCode = 1;
}
