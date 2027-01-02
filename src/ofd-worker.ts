// 在 Worker 里把 OFD 转成 PDF、合并、打包，页面不会卡住。字体和裁字体的程序由页面下载好传进来，
// 所以取消后重开 Worker 不用再联网。
import JSZip from 'jszip';
import { isOfdError, parseOfd } from 'ofd2pdf-ts';
import { convertToPdf, registerBuiltinFont } from 'ofd2pdf-ts/pdf';
import { PDFDocument } from 'pdf-lib';
import { explainError, explainWarnings, hasLostPages, type Warning } from './messages';

export interface Converted { pdf: Blob; pages: number; notes: string[] }
export type Request =
  | { type: 'start'; font: ArrayBuffer; subsetter: ArrayBuffer }
  | { type: 'convert'; file: File }
  | { type: 'merge'; pdfs: Blob[] }
  | { type: 'zip'; pdfs: { name: string; pdf: Blob }[] };

const PDF = { type: 'application/pdf' };
const TOO_BIG = 'There was not enough memory for this. Close other tabs and try again.';
const asBlob = (bytes: Uint8Array) => new Blob([bytes as BlobPart], PDF);
const outOfMemory = (error: unknown) => /memory|allocation|array length/i.test(String(error));

async function convert(file: File): Promise<Converted> {
  let data: ArrayBuffer;
  try {
    data = await file.arrayBuffer();
  } catch {
    throw new Error('This could not be read. If it is a folder, choose the files inside it. If the file was moved, choose it again.');
  }
  const warnings: Warning[] = [];
  const onWarning = (warning: Warning) => warnings.push(warning);
  const doc = await parseOfd(new Uint8Array(data), { onWarning }).catch((error) => {
    throw new Error(outOfMemory(error) ? TOO_BIG : explainError(error, 'This file'));
  });
  // 每页都读不出来时，引擎会给一份全空白的 PDF，不能当成转好了
  if (hasLostPages(warnings) && doc.pages.every((page) => !page.content.length)) {
    doc.dispose();
    throw new Error('The pages in this file are damaged. Try downloading it again, or ask the sender for a new copy.');
  }
  try {
    const pdf = asBlob(await convertToPdf(doc, { onWarning }));
    return { pdf, pages: doc.pageCount, notes: explainWarnings(warnings, { typeface: false }) };
  } catch (error) {
    if (outOfMemory(error)) throw new Error(TOO_BIG);
    if (isOfdError(error) && error.code === 'ENCRYPTED_ENTRY') throw new Error(explainError(error, 'This file'));
    throw new Error('The PDF could not be made. Open this file in the OFD viewer and print it instead.');
  } finally {
    doc.dispose();
  }
}

async function merge(pdfs: Blob[]): Promise<Blob> {
  // pdf-lib 默认隔一会儿就停一下让页面喘气，在 Worker 里用不着，几百份时会慢很多
  const merged = await PDFDocument.create();
  for (const pdf of pdfs) {
    const source = await PDFDocument.load(await pdf.arrayBuffer(), { updateMetadata: false, parseSpeed: Infinity });
    for (const page of await merged.copyPages(source, source.getPageIndices())) merged.addPage(page);
  }
  return asBlob(await merged.save({ objectsPerTick: Infinity }));
}

async function zip(pdfs: { name: string; pdf: Blob }[]): Promise<Blob> {
  const archive = new JSZip();
  // JSZip 按 UTC 写时间，而解压软件当成本地时间
  const now = new Date();
  const date = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  for (const { name, pdf } of pdfs) archive.file(name, pdf.arrayBuffer(), { date });
  return archive.generateAsync({ type: 'blob', mimeType: 'application/zip' });
}

async function handle(request: Request) {
  switch (request.type) {
    case 'start':
      registerBuiltinFont({ family: 'OCF Serif', data: request.font });
      Object.assign(globalThis, { ocfSubsetter: request.subsetter }); // 见 vite.config.ts 的 ofdEngine
      return;
    case 'convert': return convert(request.file);
    case 'merge': return merge(request.pdfs);
    case 'zip': return zip(request.pdfs);
  }
}

addEventListener('message', async ({ data }: MessageEvent<Request>) => {
  try {
    postMessage({ result: await handle(data) });
  } catch (error) {
    postMessage({ error: outOfMemory(error) ? TOO_BIG : error instanceof Error ? error.message : String(error) });
  }
});
