// The exported demo is one HTML file that works from any static host. Served here from a bare
// static server holding nothing but that file, with offline tiles generated in the browser.
import {test, expect} from '@playwright/test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';

let server, origin;
test.beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'standalone-'));
  await promisify(execFile)('node', ['demo/export.mjs', join(dir, 'index.html')]);
  const html = await readFile(join(dir, 'index.html'));
  server = http.createServer((req, res) => new URL(req.url, 'http://x').pathname === '/'
    ? res.writeHead(200, {'Content-Type': 'text/html'}).end(html) : res.writeHead(404).end());
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  origin = 'http://127.0.0.1:' + server.address().port + '/';
});
test.afterAll(() => server?.close());

async function open(page, query = '?style=offline&delay=300') {
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(origin + query);
  await expect(page.locator('#status')).toContainText(/Offline tiles|Ready/, {timeout: 30000});
  return errors;
}
const status = page => page.locator('#status');
const holes = text => Number(/· (\d+) frames? with holes$/.exec(text)?.[1]);

test('native moves show holes; prepared Fly, Jump and Fit show none, all from the keyboard', async ({page}) => {
  test.setTimeout(90000);
  const errors = await open(page);
  await expect(status(page)).toHaveText('Offline tiles · 300 ms per tile. Magenta shows missing coverage.');
  // Native first, while every destination is still cold.
  await page.locator('#engine').focus();
  await page.locator('#engine').selectOption('Native');
  await expect(page.locator('#prepare')).toBeDisabled();
  await page.locator('#fly').press('Enter');
  await expect(status(page)).toHaveText(/^Native flight complete · \d+ frames? with holes$/, {timeout: 20000});
  expect(holes(await status(page).textContent())).toBeGreaterThan(0);
  expect(await page.evaluate(() => Object.hasOwn(map, 'flyTo'))).toBe(false);

  await page.locator('#engine').selectOption('Prepared');
  await expect(status(page)).toHaveText('Prepared camera on. map.flyTo, fitBounds and jumpTo are prepared.');
  await page.locator('#place').selectOption('1');
  await page.locator('#fly').press('Enter');
  await expect(status(page)).toHaveText(/^flight · \d+ ms to motion · .* · 0 frames with holes$/, {timeout: 20000});
  await page.locator('#place').selectOption('0');
  await page.locator('#jump').focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText(/^jump · \d+ ms preparation · 0 frames with holes$/, {timeout: 20000});
  await page.locator('#fit').focus();
  await page.keyboard.press('Space');
  await expect(status(page)).toHaveText(/^Fit complete · 0 frames with holes$/, {timeout: 20000});
  expect(errors).toEqual([]);
});

test('the tile delay applies without a reload and the tile source is switchable', async ({page}) => {
  await open(page);
  await page.locator('#delay').fill('0');
  await expect(page.locator('#delay-out')).toHaveText('0 ms');
  expect(new URL(page.url()).searchParams.get('delay')).toBe('0');
  await expect(page.locator('#tiles option')).toHaveText(['OpenFreeMap (online)', 'Offline slow tiles']);
  await page.locator('#tiles').selectOption('live');
  await expect(page).toHaveURL(/style=live/);
  await expect(page.locator('#delay-row')).toBeHidden();
});

test('controls are labelled, large enough to tap and meet text contrast', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await open(page);
  for (const name of ['Camera', 'Tiles', 'Destination']) await expect(page.getByRole('combobox', {name})).toBeVisible();
  await expect(page.getByRole('slider', {name: 'Tile delay'})).toBeVisible();
  await expect(page.getByRole('region', {name: 'Interactive map'})).toBeVisible();
  const report = await page.evaluate(() => {
    const rgb = c => c.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = c => { const [r, g, b] = rgb(c).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const bg = el => { for (; el; el = el.parentElement) { const c = getComputedStyle(el).backgroundColor; if (!/rgba\(.*, 0\)|transparent/.test(c)) return c; } return 'rgb(255,255,255)'; };
    return [...document.querySelectorAll('button, select, label, p, legend, h1')].filter(el => el.offsetParent).map(el => {
      const r = el.getBoundingClientRect(), s = getComputedStyle(el);
      return {id: el.id || el.tagName, tap: /BUTTON|SELECT/.test(el.tagName) ? Math.min(r.width, r.height) : 44, contrast: ratio(s.color, bg(el))};
    });
  });
  for (const r of report) {
    expect(r.tap, r.id).toBeGreaterThanOrEqual(44);
    expect(r.contrast, r.id).toBeGreaterThanOrEqual(4.5);
  }
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
  expect(outline).not.toBe('none');
});
