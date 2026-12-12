import {test, expect} from '@playwright/test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile, mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('the demo flies and jumps on plugin defaults and reports what the user saw', async ({page}) => {
  await page.goto('/?style=fixture&delay=160');
  const status = page.locator('#status');
  await expect(status).toContainText('Local test tiles');
  await page.click('#fly');
  await expect(status).toHaveText(/^flight · \d+ ms to motion · stretch \d\.\d\d · (steady|slowed to \d+ % \(\d+ ms\)) · 0 frames with holes$/, {timeout: 20000});
  const flight = await status.textContent();
  expect(Number(flight.match(/(\d+) ms to motion/)[1])).toBeLessThan(1000);
  // The demo offers Germersheim after arrival; jump back there.
  await page.click('#jump');
  await expect(status).toHaveText(/^jump · \d+ ms preparation · 0 frames with holes$/, {timeout: 20000});
  await page.click('#prepare');
  await expect(status).toHaveText('Ready. Select Fly within 10 seconds.', {timeout: 20000});
  await page.click('#fly');
  await expect(status).toHaveText(/^flight · /, {timeout: 20000});
});

test('the standalone page regenerates byte-identically and carries only current modules', async () => {
  const run = promisify(execFile), dir = await mkdtemp(join(tmpdir(), 'export-'));
  const [a, b] = [join(dir, 'a.html'), join(dir, 'b.html')];
  await run('node', ['demo/export.mjs', a]);
  await run('node', ['demo/export.mjs', b]);
  const [first, second] = await Promise.all([readFile(a), readFile(b)]);
  expect(first.equals(second)).toBe(true);
  const html = first.toString();
  for (const module of ['prepared/probe', 'prepared/coverage', 'prepared/warmup', 'prepared/gated', 'prepared/snapshot', 'demo/tiles']) expect(html).toContain(module);
  for (const stale of ['prepared/recording', 'canvasOnly', 'flightWaitMs', 'syncCameraDuringPlayback', 'flightframe', '0.2.0', '0.3.0', 'value="fixture"', 'createMap', 'onActiveChange'])
    expect(html, stale).not.toContain(stale);
});

test('the device benchmark runs every route cold and warm and prints a comparable table', async ({page}) => {
  test.setTimeout(180000);
  await page.goto('/demo/bench.html');
  const report = await page.evaluate(async () => {
    const {benchmark, table} = await import('/demo/bench.js');
    const report = await benchmark(false);
    return {...report, text: table(report)};
  });
  console.log(report.text);
  expect(report.rows.map(r => r.route + ':' + r.run)).toEqual(
    ['short', 'medium', 'long', 'pitched', 'globe'].flatMap(n => [n + ':cold', n + ':warm']));
  for (const row of report.rows) {
    expect(row.mode, row.route).toBe('flight');
    expect(row.forcedAdvances, row.route).toBe(0);
    expect(row.frames, row.route).toBeGreaterThan(10);
  }
  expect(report.text).toContain('missedFrames');
});

test('the benchmark exports as a standalone page with online and offline tiles', async () => {
  const run = promisify(execFile), dir = await mkdtemp(join(tmpdir(), 'bench-'));
  await run('node', ['demo/export.mjs', '--bench', join(dir, 'bench.html')]);
  const html = await readFile(join(dir, 'bench.html'), 'utf8');
  expect(html).toContain('prepared/gated');
  expect(html).toContain('value="offline"');
  expect(html).toContain('https://cdn.jsdelivr.net/npm/maplibre-gl@');
  expect(html).not.toContain('value="fixture"');
  expect(html).not.toContain('/demo/bench.js');
});
