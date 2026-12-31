// 对 dist/ 做端到端检查：子目录部署、只访问本站、渲染、PDF、文字、坏文件、恶意文件、断网。
// 先 npm run build。可传一个目录，额外批量处理里面的 .ofd、.caj、.kdh、.nh：node tests/e2e.mjs <样本目录> [截图和 PDF 的输出目录]
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { examples, makeInvoice } from './invoice-fixtures.mjs';
import { chromium } from 'playwright-core';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { makeCaj, makeKdh, makePdf as rawPdf, sampleBookmarks, samplePages } from '../scripts/caj-format.mjs';
import { syntheticC8, syntheticHn, syntheticNativeC8HanStyles, syntheticNativeHnbMixed } from './hnc8-fixtures.mjs';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const base = '/open-china-files/';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.gz': 'application/gzip', '.wasm': 'application/wasm' };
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
  return { pages: pdf.numPages, bookmarks: (await pdf.getOutline() ?? []).map((b) => b.title), text: out.replace(/\s/g, ''), missingFonts: [...missing] };
};
const cajUrl = `${origin}${base}caj-to-pdf/`;
const cajFile = (name, bytes) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
/** 放进文件，等全部结束，返回每一行的说明和下载到的 PDF */
const runCaj = async (files, timeout = 120_000) => {
  const before = await page.locator('.job').count();
  await page.setInputFiles('#file', files);
  await page.waitForFunction((n) => document.querySelectorAll('.job').length === n && !document.querySelector('.job progress'), before + files.length, { timeout });
  const out = [];
  for (let i = before; i < before + files.length; i++) {
    const row = page.locator('.job').nth(i);
    const result = { note: await row.locator('.note').textContent() };
    if (await row.locator('.main').count()) {
      const [download] = await Promise.all([page.waitForEvent('download'), row.locator('.main').click()]);
      result.name = download.suggestedFilename();
      result.pdf = readFileSync(await download.path());
    }
    out.push(result);
  }
  return out;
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

  const invoice = page.locator('#invoice');
  assert.equal(await invoice.isVisible(), false);
  // A browser can request the CSS font even if it already fetched its bytes for PDF export.
  const font = readdirSync(join(dist, 'assets')).find(name => /^NotoSerifSC-GB2312-.*\.otf$/.test(name));
  const requests = [];
  const track = r => {
    if (r.resourceType() === 'font' && r.method() === 'GET' && !r.postData() && r.url() === `${origin}${base}assets/${font}`) return;
    if (/^https?:/.test(r.url())) requests.push([r.method(), r.url()]);
  };
  context.on('request', track);
  await context.setOffline(true);
  for (const [i, example] of examples.entries()) {
    const { number, date, net, tax, total, special } = example;
    await open(`invoice-${i}.ofd`, await makeInvoice(example));
    await page.waitForSelector('.page svg');
    assert.ok(await invoice.isVisible());
    const type = number.length === 8 ? 'Ordinary VAT e-invoice' : `Digital VAT invoice (${special ? 'special' : 'ordinary'})`;
    assert.deepEqual(await invoice.locator('table:not(.items) td').allTextContents(), [
      type, number, date, '虚构茶社', 'TESTBUYER000000001', '示例陶瓷厂', 'TESTSELLER00000001', net, tax, total,
    ]);
    assert.deepEqual(await invoice.locator('.items td').allTextContents(), ['示例茶杯', net, i === 1 ? '10%' : '6%', tax]);
    assert.equal(await invoice.locator('p').count(), 0);
    const [csv] = await Promise.all([page.waitForEvent('download'), invoice.getByText('Download CSV').click()]);
    assert.equal(csv.suggestedFilename(), `invoice-${i}-invoice.csv`);
    const data = readFileSync(await csv.path(), 'utf8');
    for (const value of [number, date, net, tax, total, '示例茶杯']) assert.ok(data.includes(`"${value}"`));
    const rendered = await pdfText(await makePdf());
    assert.ok(rendered.text.includes(number), rendered.text);
  }
  await page.setViewportSize({ width: 360, height: 740 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1200, height: 900 });
  await open('conflict.ofd', await makeInvoice({ ...examples[0], attachmentTax: '7.00' }));
  assert.match(await invoice.innerText(), /fields disagree/);
  assert.equal(await invoice.locator('.totals td').nth(1).textContent(), '');
  await open('check.ofd', await makeInvoice({ ...examples[1], total: '0.12', noId: true, item: '=1+2,"<img>"' }));
  assert.match(await invoice.innerText(), /does not match/);
  assert.match(await invoice.innerText(), /Blank fields/);
  assert.equal(await invoice.locator('img').count(), 0);
  // Chromium drops the 11th download in a one-second burst.
  await page.waitForTimeout(1100);
  const [safeCsv] = await Promise.all([page.waitForEvent('download'), invoice.getByText('Download CSV').click()]);
  assert.ok(readFileSync(await safeCsv.path(), 'utf8').includes(`"'=1+2,""<img>"""`));
  for (const [name, options] of Object.entries({
    'exempt-page.ofd': { ...examples[1], net: '57.00', tax: '***', total: '57.00', rate: '免税' },
    'exempt-xml.ofd': { ...examples[0], net: '57.00', tax: '***', total: '57.00', rate: '免税', attachmentTax: '0.00' },
  })) {
    await open(name, await makeInvoice(options));
    assert.deepEqual((await invoice.locator('.items td').allTextContents()).slice(1), ['57.00', 'Exempt', '***'], name);
    assert.deepEqual(await invoice.locator('.totals td').allTextContents(), ['57.00', '***', '57.00'], name);
    const notes = await invoice.locator('p').allTextContents();
    assert.equal(notes.length, 1, name);
    assert.match(notes[0], /printed on the invoice itself/);
  }
  await open('other.ofd', await makeInvoice({ ...examples[0], title: '测试送货单' }));
  assert.equal(await invoice.isVisible(), false);
  assert.equal(await invoice.innerText(), '');
  await context.setOffline(false);
  context.off('request', track);
  assert.deepEqual(requests, []);
  step('4 VAT invoices, offline PDF and CSV, discrepancies, missing fields, safe text, mobile width and non-invoices');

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

  await page.goto(cajUrl);
  await page.click('#sample');
  await page.waitForSelector('.job .main');
  assert.match(await page.textContent('.job .note'), /^3 pages, 3 bookmarks/);
  const [caj, kdh, wrongName] = await runCaj([
    cajFile('paper.caj', makeCaj(samplePages, sampleBookmarks)), cajFile('old.kdh', makeKdh(samplePages)), cajFile('really-pdf.caj', rawPdf(samplePages)),
  ]);
  assert.equal(caj.name, 'paper.pdf');
  for (const { pdf } of [caj, kdh, wrongName]) {
    const got = await pdfText(pdf);
    assert.equal(got.pages, 3);
    assert.match(got.text, /theconversionworked/);
  }
  assert.deepEqual((await pdfText(caj.pdf)).bookmarks, sampleBookmarks.map(([title]) => title));
  assert.match(wrongName.note, /already a PDF/);
  step('CAJ, KDH and misnamed PDF convert, text and bookmarks kept');

  const image = await runCaj([
    cajFile('scan.nh', syntheticHn(true)), cajFile('c8.caj', syntheticC8()), cajFile('typed.caj', syntheticNativeC8HanStyles()), cajFile('mixed.nh', syntheticNativeHnbMixed()),
  ]);
  for (const { pdf, note } of image) {
    assert.ok(pdf, note);
    assert.equal((await pdfText(pdf)).pages, 1);
  }
  assert.match((await pdfText(image[2].pdf)).text, /中/);
  step('HN and C8 convert, typed text is kept');

  const good = makeCaj(samplePages, sampleBookmarks);
  const bad = await runCaj([
    cajFile('error-page.caj', '<html>404</html>'), cajFile('empty.caj', ''), cajFile('cut.caj', good.subarray(0, good.length >> 1)), cajFile('book.teb', 'TEB\0' + '0'.repeat(400)),
  ]);
  for (const { note, pdf } of bad) console.log(`    ${note}${pdf ? ' [PDF]' : ''}`);
  assert.match(bad[0].note, /not a CAJ/);
  assert.match(bad[1].note, /not a CAJ|end of this file/);
  assert.ok(!bad[2].pdf || /pages are blank/.test(bad[2].note));
  step('broken files give a plain message');

  // 大文件：页面不能卡住，能取消，取消后还能转下一份
  const temp = mkdtempSync(join(tmpdir(), 'ocf-'));
  const big = join(temp, 'big.caj');
  writeFileSync(big, makeCaj(samplePages, sampleBookmarks, 150_000_000));
  await page.evaluate(() => {
    window.gap = 0;
    let last = performance.now();
    setInterval(() => { const now = performance.now(); window.gap = Math.max(window.gap, now - last); last = now; }, 20);
  });
  const jobs = await page.locator('.job').count();
  await page.setInputFiles('#file', big);
  const started = Date.now();
  await page.locator('.job').nth(jobs).locator('.main').waitFor();
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const gap = await page.evaluate(() => window.gap);
  assert.ok(gap < 1000, `page froze for ${gap} ms`);
  writeFileSync(join(temp, 'next.caj'), good);
  await page.setInputFiles('#file', [big, join(temp, 'next.caj')]);
  await page.locator('.job').nth(jobs + 1).getByRole('button', { name: 'Cancel' }).click();
  await page.locator('.job').nth(jobs + 2).locator('.main').waitFor();
  assert.equal(await page.locator('.job').nth(jobs + 1).locator('.note').textContent(), 'Cancelled');
  rmSync(temp, { recursive: true });
  step(`150 MB file converts in ${seconds} s without freezing the page (longest pause ${Math.round(gap)} ms), cancel works`);

  await context.setOffline(true);
  const [offline] = await runCaj([cajFile('offline.nh', syntheticHn())]);
  assert.ok(offline.pdf, offline.note);
  await context.setOffline(false);
  step('CAJ conversion works with the network off');

  // 转换用的 Worker 也必须连不出去
  const leaked = await page.evaluate(() => new Promise((done) => {
    const code = "fetch('https://example.com/').then(() => postMessage('sent'), () => postMessage('blocked'))";
    new Worker(URL.createObjectURL(new Blob([code]))).onmessage = (event) => done(event.data);
  }));
  assert.equal(leaked, 'blocked');
  problems.splice(0, problems.length, ...problems.filter((p) => !p.includes('example.com')));
  const shipped = readdirSync(join(dist, 'assets')).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(dist, 'assets', f), 'utf8')).join('');
  assert.doesNotMatch(shipped, /caj2pdf-fonts-v1/);
  step('worker cannot reach other sites, unlicensed font pack is not shipped');

  for (const viewport of [{ width: 360, height: 740 }, { width: 1200, height: 900 }]) {
    await page.setViewportSize(viewport);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(over <= 0, `page is ${over}px too wide at ${viewport.width}`);
  }
  await page.goto(origin + base);
  await page.setViewportSize({ width: 360, height: 740 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(`${origin}${base}privacy/`);
  assert.equal((await page.request.get(`${origin}${base}licenses.txt`)).status(), 200);
  step('fits a phone, privacy and license pages load');
  assert.deepEqual(problems, []);
  step('no console errors, no external requests');

  const [samples, shots] = process.argv.slice(2);
  if (samples) {
    let failed = 0;
    for (const name of readdirSync(samples).filter((f) => /\.(caj|kdh|nh)$/i.test(f))) {
      await page.goto(cajUrl);
      const t = Date.now();
      try {
        const [{ note, pdf }] = await runCaj([cajFile(name, readFileSync(join(samples, name)))], 300_000);
        assert.ok(pdf, note);
        if (shots) writeFileSync(join(shots, `${name}.pdf`), pdf);
        console.log(`ok  ${name}: ${note} (${Date.now() - t} ms)`);
      } catch (error) {
        failed++;
        console.log(`BAD ${name}: ${String(error.message).split('\n')[0]}`);
      }
    }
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
