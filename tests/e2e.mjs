// 对 dist/ 做端到端检查：子目录部署、只访问本站、渲染、PDF、文字、坏文件、恶意文件、断网。
// 先 npm run build。可传一个目录，额外批量打开里面的 .ofd：node tests/e2e.mjs <样本目录> [截图目录]
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { chromium } from 'playwright-core';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const base = '/open-china-files/';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.gz': 'application/gzip' };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = join(dist, path.slice(base.length));
  if (!path.startsWith(base) || !existsSync(file)) return res.writeHead(404).end();
  if (statSync(file).isDirectory()) file = join(file, 'index.html');
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const origin = `http://127.0.0.1:${server.address().port}`;

const cache = join(homedir(), 'Library/Caches/ms-playwright');
const shell = process.env.CHROME_SHELL ?? readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-')).sort().map((d) => join(cache, d, 'chrome-headless-shell-mac-arm64/chrome-headless-shell')).at(-1);
const browser = await chromium.launch({ executablePath: shell });
const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
const problems = [];
page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
page.on('pageerror', (e) => problems.push(String(e)));
context.on('request', (r) => {
  if (!r.url().startsWith(origin) && !/^(data|blob):/.test(r.url())) problems.push(`external request: ${r.url()}`);
});

const status = () => page.textContent('#status');
const open = async (name, buffer) => {
  await page.setInputFiles('#file', { name, mimeType: 'application/ofd', buffer });
  await page.waitForFunction((n) => { const t = document.querySelector('#status').textContent; return t.includes(n) && !t.startsWith('Opening'); }, name, { timeout: 60_000 });
};
const makePdf = async () => {
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), page.click('#pdf')]);
  return readFileSync(await download.path());
};
const pdfText = async (bytes) => {
  const pdf = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  let out = '';
  const missing = new Set();
  for (let i = 1; i <= pdf.numPages; i++) {
    const p = await pdf.getPage(i);
    await p.getOperatorList();
    for (const item of (await p.getTextContent()).items) {
      out += item.str;
      // 没嵌进 PDF 的字体，在没有中文字体的电脑上会变成空白
      if (/[\u3000-\u9fff]/.test(item.str) && p.commonObjs.get(item.fontName).missingFile) missing.add(item.fontName);
    }
  }
  return { pages: pdf.numPages, text: out.replace(/\s/g, ''), missingFonts: [...missing] };
};
const step = (name) => console.log(`ok  ${name}`);

try {
  await page.goto(origin + base);
  await page.click('#sample');
  await page.waitForSelector('.page svg');
  assert.match(await page.textContent('.page'), /送货单/);
  step('sample opens and draws');

  const pdf = await makePdf();
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const got = await pdfText(pdf);
  assert.equal(got.pages, 1);
  assert.match(got.text, /二〇二六年十二月三十一日/);
  assert.match(got.text, /⊗壹万捌仟/);
  assert.deepEqual(got.missingFonts, []);
  assert.equal(await page.getByText('could not be drawn').count(), 0);
  step(`PDF is searchable and carries its fonts (${Math.round(pdf.length / 1024)} KB)`);

  await context.setOffline(true);
  await open('offline.ofd', readFileSync(new URL('../src/sample/sample.ofd', import.meta.url)));
  assert.ok((await makePdf()).length > 1000);
  await context.setOffline(false);
  step('works with the network off');

  await open('broken.ofd', Buffer.from('not a zip'));
  assert.match(await status(), /not an OFD file/);
  assert.equal(await page.isVisible('#viewer'), false);
  step('broken file gives a plain message');

  const evil = await JSZip.loadAsync(readFileSync(new URL('../src/sample/sample.ofd', import.meta.url)));
  const at = 'Doc_0/Pages/Page_0/Content.xml';
  evil.file(at, (await evil.file(at).async('string')).replace('SAMPLE-0001', '&lt;/text&gt;&lt;script&gt;window.pwned=1&lt;/script&gt;&lt;image href="x" onerror="window.pwned=1"/&gt;'));
  const res = 'Doc_0/PublicRes.xml';
  evil.file(res, (await evil.file(res).async('string')).replaceAll('FontName="宋体"', 'FontName="x&quot; onload=&quot;window.pwned=1"'));
  await open('evil.ofd', await evil.generateAsync({ type: 'nodebuffer' }));
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.pwned), undefined);
  assert.equal(await page.locator('#pages script, #pages [onload], #pages [onerror]').count(), 0);
  step('a hostile file cannot run scripts');

  for (const viewport of [{ width: 360, height: 740 }, { width: 1200, height: 900 }]) {
    await page.setViewportSize(viewport);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `page is ${over}px too wide at ${viewport.width}`);
  }
  await page.goto(`${origin}${base}privacy/`);
  assert.equal((await page.request.get(`${origin}${base}licenses.txt`)).status(), 200);
  step('fits a phone, privacy and license pages load');
  assert.deepEqual(problems, []);
  step('no console errors, no external requests');

  const [samples, shots] = process.argv.slice(2);
  if (samples) {
    let failed = 0;
    for (const name of readdirSync(samples).filter((f) => f.endsWith('.ofd'))) {
      await page.goto(origin + base);
      const t = Date.now();
      try {
        await open(name, readFileSync(join(samples, name)));
        await page.waitForSelector('.page svg', { timeout: 30_000 });
        const drawn = Date.now() - t;
        const out = await pdfText(await makePdf());
        if (shots) await page.locator('.page').first().screenshot({ path: join(shots, `${name}.png`), timeout: 60_000 });
        console.log(`ok  ${name}: ${out.pages} pages, view ${drawn} ms, pdf ${Date.now() - t - drawn} ms`);
      } catch (error) {
        failed++;
        console.log(`BAD ${name}: ${await status()} | ${String(error.message).split('\n')[0]}`);
      }
    }
    console.log(`samples failed: ${failed}`);
    if (failed) process.exitCode = 1;
  }
} finally {
  await browser.close();
  server.close();
}
