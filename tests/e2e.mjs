// 对 dist/ 做端到端检查：子目录部署、只访问本站、渲染、PDF、文字、坏文件、恶意文件、断网。
// 先 npm run build。可传一个目录，额外批量处理里面的 .ofd、.caj、.kdh、.nh、.et、.ett：node tests/e2e.mjs <样本目录> [截图和 PDF 的输出目录]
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
import * as XLSX from 'xlsx';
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
const batchUrl = `${origin}${base}ofd-to-pdf/`;
const sampleOfd = readFileSync(new URL('../src/sample/sample.ofd', import.meta.url));
const ofdFile = (name, bytes) => ({ name, mimeType: 'application/ofd', buffer: Buffer.from(bytes) });
const batchDone = () => page.waitForFunction(() => document.querySelector('#work').hidden && document.querySelector('#status').textContent, null, { timeout: 300_000 });
/** 页面主线程自己用掉的 CPU 毫秒数。不看实际时间：机器一忙，空白页也会停顿一两秒 */
const cdp = await context.newCDPSession(page);
await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
const mainThread = async () => (await cdp.send('Performance.getMetrics')).metrics.find(({ name }) => name === 'TaskDuration').value * 1000;
const cpuSince = async (start) => Math.round(await mainThread() - start);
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
const etUrl = `${origin}${base}et-to-xlsx/`;
const openEt = async (name, bytes) => {
  // 传路径时浏览器自己读文件，大文件不会因为测试工具传数据卡住页面
  await page.setInputFiles('#file', typeof bytes === 'string' && bytes.startsWith('/') ? bytes : { name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  await page.waitForFunction((n) => { const t = document.querySelector('#status').textContent; return t.includes(n) && !t.startsWith('Opening'); }, name, { timeout: 60_000 });
};
const fetchFile = async (button) => {
  // Chromium 一秒内下载太多会丢
  await page.waitForTimeout(150);
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.click(button)]);
  return { name: download.suggestedFilename(), bytes: readFileSync(await download.path()) };
};
/** 导出的 XLSX 除了内容要对，各部分也要合规范，否则 Excel 会提示文件损坏 */
const readXlsx = async (bytes) => {
  const zip = await JSZip.loadAsync(bytes);
  const sheets = await Promise.all(Object.keys(zip.files).filter((f) => /worksheets\/sheet\d+\.xml$/.test(f)).map((f) => zip.file(f).async('string')));
  for (const xml of sheets) assert.doesNotMatch(xml, /<col [^>]*\blevel=/);
  const workbook = await zip.file('xl/workbook.xml').async('string');
  assert.doesNotMatch(workbook, /65536|\[\d+\]/);
  assert.doesNotMatch(await zip.file('docProps/core.xml').async('string'), /1899/);
  return XLSX.read(bytes, { type: 'buffer', cellNF: true, cellStyles: true });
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

  await page.goto(origin + base);
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    for (const name of ['a.ofd', 'b.ofd']) dataTransfer.items.add(new File(['x'], name));
    document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  });
  assert.match(await status(), /one file at a time/);

  // 批量转 PDF。第一次就断网：说清是程序没下载到，联网后能接着转
  await page.getByText('Turn them all into PDF at once').click();
  await page.waitForURL(batchUrl);
  await context.setOffline(true);
  await page.setInputFiles('#file', ofdFile('first.ofd', sampleOfd));
  await page.getByText('could not be loaded').waitFor();
  assert.equal(await page.locator('#failed li').count(), 0);
  problems.length = 0;
  await context.setOffline(false);
  await page.click('#rest');
  await batchDone();
  assert.equal(await status(), '1 file converted.');
  assert.equal(await page.isVisible('#zip'), false);
  const single = await fetchFile('#converted button');
  assert.equal(single.name, 'first.pdf');
  // Worker 里换了 XML 解析器，结果要和首页一致
  assert.deepEqual(await pdfText(single.bytes), got);
  await page.click('#clear');
  assert.equal(await page.isVisible('#batch'), false);
  step('batch page recovers from a failed first load, PDF text equals the viewer');

  await context.setOffline(true);
  const numbers = Array.from({ length: 50 }, (_, i) => String(70000000 + i));
  const fifty = await Promise.all(numbers.map(async (number, i) => {
    if (i === 20) return ofdFile('20.ofd', 'not a zip');
    return ofdFile({ 30: 'same.ofd', 31: 'same.ofd', 32: 'SAME.ofd' }[i] ?? `${i}.ofd`, await makeInvoice({ ...examples[i % 4], number }));
  }));
  const fiftyCpu = await mainThread();
  const fiftyStarted = Date.now();
  await page.setInputFiles('#file', fifty.toReversed());
  await batchDone();
  const fiftySeconds = ((Date.now() - fiftyStarted) / 1000).toFixed(1);
  const fiftyBusy = await cpuSince(fiftyCpu);
  assert.ok(fiftyBusy < 1000, `page was busy for ${fiftyBusy} ms`);
  assert.match(await status(), /^49 files converted, 1 failed\. The reason is below/);
  assert.deepEqual(await page.locator('#failed li').allInnerTexts().then((all) => all.map((text) => text.replace(/\s+/g, ' '))), ['20.ofd This file is not an OFD file, or it was cut off during download. Ask the sender for the original .ofd file.']);
  const listed = await page.locator('#converted strong').allTextContents();
  assert.deepEqual(listed.slice(0, 3), ['0.ofd', '1.ofd', '2.ofd']);
  const zipped = await fetchFile('#zip');
  assert.equal(zipped.name, 'ofd-to-pdf.zip');
  const archive = await JSZip.loadAsync(zipped.bytes);
  const names = Object.keys(archive.files);
  assert.equal(names.length, 49);
  assert.equal(new Set(names.map((name) => name.toLowerCase())).size, 49);
  assert.ok(Math.abs(archive.files['0.pdf'].date.getTime() - new Date().getTimezoneOffset() * -60_000 - Date.now()) < 120_000);
  const inZip = [];
  for (const name of names) inZip.push((await pdfText(await archive.file(name).async('nodebuffer'))).text.match(/7\d{7}/)[0]);
  assert.deepEqual(inZip.toSorted(), numbers.filter((_, i) => i !== 20));
  const merged = await fetchFile('#merge');
  assert.equal(merged.name, 'merged.pdf');
  const whole = await pdfText(merged.bytes);
  assert.equal(whole.pages, 49);
  assert.deepEqual(whole.missingFonts, []);
  assert.deepEqual(whole.text.match(/发票号码：7\d{7}/g).map((text) => text.slice(5)), inZip);
  step(`50 OFD files convert in ${fiftySeconds} s with the network off, 1 broken and 3 with the same name (page busy for ${fiftyBusy} ms), ZIP and merged PDF are complete and in order`);

  await page.click('#clear');
  await page.setInputFiles('#file', fifty.slice(0, 20));
  // 转得太快，只能在页面里盯着进度点
  await page.waitForFunction(() => document.querySelector('#bar').value >= 3 && (document.querySelector('#cancel').click(), true));
  await batchDone();
  const ready = await page.locator('#converted button').count();
  assert.ok(ready >= 3 && ready < 20, String(ready));
  assert.equal(await status(), `Stopped. ${ready} files converted, ${20 - ready} not started.`);
  assert.equal(Object.keys((await JSZip.loadAsync((await fetchFile('#zip')).bytes)).files).length, ready);
  await page.click('#rest');
  await batchDone();
  assert.equal(await status(), '20 files converted.');
  await context.setOffline(false);
  step('a batch can be cancelled, kept and resumed');

  // 一份拖很久的文件：能跳过，别的照转；转的时候还能继续添加
  const slow = await JSZip.loadAsync(sampleOfd);
  const pageXml = await slow.file(at).async('string');
  const docXml = await slow.file('Doc_0/Document.xml').async('string');
  slow.file(at, pageXml.replace(/(<ofd:Layer [^>]*>)([\s\S]*)(<\/ofd:Layer>)/, (_, head, body, tail) => head + body.repeat(40) + tail));
  slow.file('Doc_0/Document.xml', docXml.replace(/<ofd:Page ID="1"[^>]*>/, (tag) => Array.from({ length: 300 }, (_, i) => tag.replace('"1"', `"${1000 + i}"`)).join('')));
  const lockedOfd = Buffer.from(sampleOfd);
  for (const [mark, offset] of [['PK\x03\x04', 6], ['PK\x01\x02', 8]]) for (let i = -1; (i = lockedOfd.indexOf(mark, i + 1, 'latin1')) >= 0;) lockedOfd[i + offset] |= 1;
  await page.click('#clear');
  await page.setInputFiles('#file', [ofdFile('1-slow.ofd', await slow.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })), ofdFile('2-locked.ofd', lockedOfd), ofdFile('3-文件：名.ofd', sampleOfd)]);
  await page.getByRole('button', { name: 'Skip' }).waitFor({ timeout: 15_000 });
  await page.setInputFiles('#file', ofdFile('0-late.ofd', sampleOfd));
  await page.getByRole('button', { name: 'Skip' }).click();
  await batchDone();
  assert.deepEqual(await page.locator('#failed .note').allTextContents(), ['You skipped this file.', 'This file is password protected. This page cannot open encrypted OFD files yet.']);
  assert.deepEqual(Object.keys((await JSZip.loadAsync((await fetchFile('#zip')).bytes)).files), ['3-文件：名.pdf', '0-late.pdf']);
  await page.setViewportSize({ width: 360, height: 740 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'batch page too wide on a phone');
  // 图元特别多的页面，引擎原来的写法会把调用栈撑爆
  const line = '<ofd:PathObject ID="9" Boundary="10 10 9 9" LineWidth="0.1"><ofd:AbbreviatedData>M 0 0 L 9 9</ofd:AbbreviatedData></ofd:PathObject>';
  const dense = await JSZip.loadAsync(sampleOfd);
  dense.file(at, pageXml.replace('</ofd:Layer>', () => `${line.repeat(25_000)}<ofd:PageBlock>${line.repeat(25_000)}</ofd:PageBlock></ofd:Layer>`));
  const denseOfd = await dense.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await page.click('#clear');
  await page.setInputFiles('#file', ofdFile('dense.ofd', denseOfd));
  await batchDone();
  assert.equal(await status(), '1 file converted.', await page.locator('#failed').innerText());
  // 页面损坏时引擎会悄悄给空白页：全坏算失败，坏一部分要写明
  const lost = await JSZip.loadAsync(sampleOfd);
  lost.file(at, pageXml.slice(0, 6000));
  const partly = await JSZip.loadAsync(sampleOfd);
  partly.file('Doc_0/Document.xml', docXml.replace(/<ofd:Page ID="1"[^>]*>/, (tag) => tag + tag.replace('"1"', '"2"').replace('Page_0', 'Page_9')));
  const flipped = Buffer.from(sampleOfd);
  flipped.fill(0xff, flipped.indexOf('OFD.xml') + 27, flipped.indexOf('OFD.xml') + 87);
  await page.click('#clear');
  await page.setInputFiles('#file', [ofdFile('1-lost.ofd', await lost.generateAsync({ type: 'nodebuffer' })), ofdFile('2-partly.ofd', await partly.generateAsync({ type: 'nodebuffer' })), ofdFile('3-flipped.ofd', flipped)]);
  await batchDone();
  assert.match(await page.locator('#failed .note').nth(0).textContent(), /^The pages in this file are damaged/);
  assert.match(await page.locator('#failed .note').nth(1).textContent(), /^This file is damaged or encrypted/);
  assert.match(await page.locator('#converted .note').textContent(), /^2 pages, \d+ KB\. A page or its background is damaged/);
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(origin + base);
  await open('lost.ofd', await lost.generateAsync({ type: 'nodebuffer' }));
  assert.match(await page.textContent('#notes'), /background is damaged/);
  await open('locked.ofd', lockedOfd);
  assert.match(await status(), /password protected/);
  await open('dense.ofd', denseOfd);
  assert.equal((await pdfText(await makePdf())).pages, 1);
  step('a slow file can be skipped, locked and damaged files are explained, files can be added while converting');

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
  const jobs = await page.locator('.job').count();
  const cajCpu = await mainThread();
  await page.setInputFiles('#file', big);
  const started = Date.now();
  await page.locator('.job').nth(jobs).locator('.main').waitFor();
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const busy = await cpuSince(cajCpu);
  assert.ok(busy < 1000, `page was busy for ${busy} ms`);
  writeFileSync(join(temp, 'next.caj'), good);
  await page.setInputFiles('#file', [big, join(temp, 'next.caj')]);
  await page.locator('.job').nth(jobs + 1).getByRole('button', { name: 'Cancel' }).click();
  await page.locator('.job').nth(jobs + 2).locator('.main').waitFor();
  assert.equal(await page.locator('.job').nth(jobs + 1).locator('.note').textContent(), 'Cancelled');
  rmSync(temp, { recursive: true });
  step(`150 MB file converts in ${seconds} s without freezing the page (page busy for ${busy} ms), cancel works`);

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

  await page.goto(etUrl);
  await context.setOffline(true);
  const plain = { type: 'buffer', bookType: 'biff8' };
  const made = XLSX.utils.book_new();
  const first = XLSX.utils.aoa_to_sheet([
    ['虚构清单', null, '被盖住的'], ['编号', '日期', '金额'],
    ['000123456789012345', { t: 'n', v: 46388, z: 'yyyy"年"m"月"d"日"' }, { t: 'n', v: 1234.5, z: '"¥"#,##0.00' }],
    ['<img src=x onerror="window.pwned=1">', { t: 'n', v: 46389, z: 'm/d/yy' }, 123456789012], ['说 "好", 行', true, { t: 'e', v: 7, w: '#DIV/0!' }], [], ['隔了一行'],
  ]);
  first['!merges'] = [XLSX.utils.decode_range('A1:C1')];
  XLSX.utils.book_append_sheet(made, first, '清单');
  XLSX.utils.book_append_sheet(made, XLSX.utils.aoa_to_sheet([]), '空表');
  XLSX.utils.book_append_sheet(made, XLSX.utils.aoa_to_sheet([['藏起来的']]), '隐藏页');
  made.Workbook = { Sheets: [{}, {}, { Hidden: 1 }] };
  const et = XLSX.write(made, plain);
  await openEt('made.et', et);
  assert.deepEqual(await page.locator('#tabs button').allTextContents(), ['清单', '空表', '隐藏页 (hidden)']);
  assert.deepEqual(await page.locator('#grid tbody td').allTextContents(), [
    '虚构清单', '编号', '日期', '金额', '000123456789012345', '2027年1月1日', '¥1,234.50',
    '<img src=x onerror="window.pwned=1">', '2027-01-02', '123456789012', '说 "好", 行', 'TRUE', '#DIV/0!', '', '', '', '隔了一行', '', '',
  ]);
  assert.equal(await page.locator('#grid tbody td').first().getAttribute('colspan'), '3');
  assert.equal(await page.locator('#grid img').count(), 0);
  const xlsx = await fetchFile('#xlsx');
  assert.equal(xlsx.name, 'made.xlsx');
  const back = await readXlsx(xlsx.bytes);
  assert.deepEqual(back.SheetNames, made.SheetNames);
  assert.equal(back.Workbook.Sheets[2].Hidden, 1);
  assert.deepEqual(back.Sheets['清单']['!merges'], first['!merges']);
  for (const at of ['A3', 'B3', 'C3', 'A4', 'B4', 'C4', 'A5', 'B5', 'C5']) {
    assert.deepEqual([back.Sheets['清单'][at].t, back.Sheets['清单'][at].v], [first[at].t, first[at].v], at);
  }
  assert.equal(back.Sheets['清单'].B3.z, 'yyyy"年"m"月"d"日"');
  const csv = await fetchFile('#csv');
  assert.equal(csv.name, 'made-清单.csv');
  assert.equal(csv.bytes.toString(), '\ufeff虚构清单,,\r\n编号,日期,金额\r\n000123456789012345,2027年1月1日,"¥1,234.50"\r\n"<img src=x onerror=""window.pwned=1"">",2027-01-02,123456789012\r\n"说 ""好"", 行",TRUE,#DIV/0!\r\n,,\r\n隔了一行,,\r\n');
  await page.getByRole('button', { name: '空表' }).click();
  await page.getByText('This sheet is empty.').waitFor();
  assert.ok(await page.isDisabled('#csv'));
  step('ET opens with the network off, XLSX and CSV match cell by cell');

  // 用 WPS 12 真实另存的虚构表格，作者名等信息已抹掉
  const wpsMade = readFileSync(new URL('./fixtures/wps.et', import.meta.url));
  await openEt('wps.et', wpsMade);
  assert.match(await page.textContent('#notes'), /1 chart, 1 picture, colour rules, drop-down lists/);
  const shown = () => page.locator('#grid tbody tr').evaluateAll((rows) => rows.map((row) => [...row.cells].slice(1).map((cell) => cell.textContent)));
  const list = await shown();
  assert.deepEqual(list[2], ['000123456789012340', '2026年12月1日', '8:30', '龙井茶', '1', '¥12.50', '¥12.50', '12.5%']);
  assert.deepEqual(list[8], ['合计', '51', '', '¥817.50', '']);
  const listCsv = (await fetchFile('#csv')).bytes.toString();
  assert.match(listCsv, /\r\n000123456789012344,2026年12月5日,12:30,𠮷字茶盘,13,¥16.50,¥214.50,62.5%\r\n/);
  await page.getByRole('button', { name: '类型' }).click();
  await page.getByText('闰日前').waitFor();
  const kinds = Object.fromEntries(await shown());
  for (const [name, text] of Object.entries({
    小数: '3.14159265358979', 大数: '123456789012', 真: 'TRUE', 日期时间: '2026-12-31 23:59:58', 久: '1999-12-31', 除零: '#DIV/0!', 文本公式: '共5件',
    前导零: '007', 时长: '30:15', 红负数: '-55.50', 中文大写: '1234', XLOOKUP: '1',
  })) assert.equal(kinds[name], text, name);
  await page.getByRole('button', { name: '隐藏行列' }).click();
  await page.getByText('shown here in grey').waitFor();
  const wpsXlsx = (await fetchFile('#xlsx')).bytes;
  const wpsBook = await readXlsx(wpsXlsx);
  const goods = wpsBook.Sheets['送货清单'];
  assert.deepEqual([goods.B3.v, goods.B3.z, goods.G3.f, goods.D3.c[0].t, goods.F11.l.Target], [46357, 'yyyy"年"m"月"d"日"', 'E3*F3', '明前茶', 'https://example.com/']);
  assert.deepEqual(goods['!merges'].map(XLSX.utils.encode_range), ['A1:H1', 'A9:D9', 'B11:C13']);
  assert.deepEqual(wpsBook.Workbook.Sheets.map((sheet) => sheet.Hidden), [0, 0, 1, 0, 0]);
  assert.ok(wpsBook.Sheets['隐藏行列']['!rows'][2].hidden && wpsBook.Sheets['隐藏行列']['!cols'][2].hidden);
  const formulas = await (await JSZip.loadAsync(wpsXlsx)).file('xl/worksheets/sheet2.xml').async('string');
  assert.match(formulas, /<f>_xlfn\.XLOOKUP\(/);
  assert.match(formulas, /<f>SUMIFS\(/);
  // 英文批注按单字节存，走的是另一条读法
  const latin = Buffer.from(wpsMade);
  const note = latin.indexOf(Buffer.concat([Buffer.from([0x3c, 0, 7, 0, 1]), Buffer.from('明前茶', 'utf16le')]));
  latin.write('\0spring', note + 4, 'latin1');
  latin.writeUInt16LE(6, note - 8);
  await openEt('latin.et', latin);
  assert.equal((await readXlsx((await fetchFile('#xlsx')).bytes)).Sheets['送货清单'].D3.c[0].t, 'spring');
  // 乱码名称会让 XLSX 打不开；在 XLSX 里撞上单元格地址的名称要加下划线
  const oddNames = Buffer.from(wpsMade);
  for (const [from, to] of [['_xlfn.SUMIFS', 'TAX000002010'], ['_xlfn.XLOOKUP', '\x1c\x15'.padEnd(13, '0')]]) {
    const wide = oddNames.indexOf(Buffer.from(from, 'utf16le'));
    if (wide >= 0) oddNames.write(to, wide, 'utf16le');
    else oddNames.write(to, oddNames.indexOf(from), 'latin1');
  }
  await openEt('odd-names.et', oddNames);
  const definedNames = (await readXlsx((await fetchFile('#xlsx')).bytes)).Workbook.Names.map(({ Name }) => Name);
  assert.deepEqual(definedNames, ['_TAX000002010', '_xlnm._FilterDatabase']);
  step('a file saved by WPS keeps Chinese dates, currency, formulas, merges, comments, links and hidden parts');

  const renamed = XLSX.write(made, { type: 'buffer', bookType: 'xlsx' });
  await openEt('renamed.et', renamed);
  assert.match(await page.textContent('#notes'), /already an XLSX/);
  assert.ok((await fetchFile('#xlsx')).bytes.equals(renamed));
  // 加密的文件在第一条记录后面有一条 FILEPASS
  const locked = XLSX.CFB.read(et, { type: 'buffer' });
  const stream = Buffer.from(XLSX.CFB.find(locked, 'Workbook').content);
  const firstEnd = 4 + stream.readUInt16LE(2);
  XLSX.CFB.utils.cfb_add(locked, '/Workbook', Buffer.concat([stream.subarray(0, firstEnd), Buffer.from([0x2f, 0, 6, 0, 0, 0, 1, 0, 2, 0]), stream.subarray(firstEnd)]));
  const wps = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(wps, '/WordDocument', Buffer.alloc(5000));
  for (const [name, bytes, expected] of [
    ['page.et', '<html><table><tr><td>404</td></tr></table></html>', /not an ET spreadsheet/], ['empty.et', '', /not an ET spreadsheet/],
    ['locked.et', XLSX.CFB.write(locked, { type: 'buffer' }), /has a password/],
    ['letter.et', XLSX.CFB.write(wps, { type: 'buffer' }), /text document or a slide show/], ['cut.et', et.subarray(0, et.length >> 1), /damaged/],
  ]) {
    await openEt(name, bytes);
    assert.match(await status(), expected, name);
    assert.equal(await page.isVisible('#book'), false, name);
  }
  step('renamed XLSX is handed back unchanged, locked, cut and wrong files give a plain message');

  const many = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(many, XLSX.utils.aoa_to_sheet(Array.from({ length: 60_000 }, (_, r) => Array.from({ length: 12 }, (_, c) => c % 3 ? r * c : `第${r + 1}行${c}`))), '大表');
  const large = XLSX.write(many, plain);
  const folder = mkdtempSync(join(tmpdir(), 'ocf-'));
  writeFileSync(join(folder, 'large.et'), large);
  const etCpu = await mainThread();
  const begun = Date.now();
  await openEt('large.et', join(folder, 'large.et'));
  const openSeconds = ((Date.now() - begun) / 1000).toFixed(1);
  assert.equal(await page.locator('#grid tbody tr').count(), 200);
  await page.click('#more');
  await page.waitForFunction(() => document.querySelectorAll('#grid tbody tr').length === 400);
  assert.match(await page.textContent('#more'), /59,600 left/);
  const largeXlsx = XLSX.read((await fetchFile('#xlsx')).bytes, { type: 'buffer' });
  assert.equal(largeXlsx.Sheets['大表'].L60000.v, 59_999 * 11);
  rmSync(folder, { recursive: true });
  const etBusy = await cpuSince(etCpu);
  assert.ok(etBusy < 1000, `page was busy for ${etBusy} ms`);
  await context.setOffline(false);
  step(`${(large.length / 1e6).toFixed(1)} MB ET with 60,000 rows opens in ${openSeconds} s without freezing the page (page busy for ${etBusy} ms)`);

  await page.setViewportSize({ width: 360, height: 740 });
  await page.click('#sample');
  await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('sample.et'));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'ET page too wide on a phone');
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(cajUrl);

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
    for (const name of readdirSync(samples).filter((f) => /\.ett?$/i.test(f))) {
      await page.goto(etUrl);
      const t = Date.now();
      try {
        await openEt(name, readFileSync(join(samples, name)));
        assert.ok(await page.isVisible('#book'), await status());
        const { bytes } = await fetchFile('#xlsx');
        await readXlsx(bytes);
        if (shots) writeFileSync(join(shots, `${name}.xlsx`), bytes);
        console.log(`ok  ${await status()} ${await page.textContent('#notes')} (${Date.now() - t} ms)`);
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
