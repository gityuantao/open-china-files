import './style.css';
import { Caj2PdfError, convert, inspect, loadModule } from 'caj2pdf-rust';
import wideFontUrl from './assets/NotoSerifSC-Wide.otf?url';
import sampleUrl from './sample/sample.caj?url';
import { onFilesDropped, save } from './files';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $('status');
const jobs = $('jobs');

/** 下载一次就留在内存里；失败了下次重试 */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let value: Promise<T> | undefined;
  return () => {
    value ??= load();
    value.catch(() => { value = undefined; });
    return value;
  };
}
const engine = once(() => loadModule());
const wideFont = once(async () => {
  const response = await fetch(wideFontUrl);
  if (!response.ok) throw new Error(`font ${response.status}`);
  return response.blob();
});

const USE_CAJVIEWER = 'Open it in CAJViewer and print it to PDF instead.';

function explain(error: unknown): string {
  if (error instanceof RangeError) return 'There was not enough memory for this file. Close other tabs and try again.';
  if (!(error instanceof Caj2PdfError)) return 'The converter could not be loaded. Check your connection and try again.';
  const format = 'format' in error ? error.format : undefined;
  switch (error.code) {
    case 'UNSUPPORTED_FORMAT':
      if (format === 'caa') return 'This is a CAA file. It only links to a paper and does not contain it. Open it in CAJViewer to get the paper.';
      if (format === 'teb') return `TEB files cannot be converted here. ${USE_CAJVIEWER}`;
      return 'This is not a CAJ, KDH or NH file. If it came from a website, the download may have saved an error page. Download it again.';
    case 'ENCRYPTED_PDF':
      return `This file is encrypted, so it cannot be converted here. ${USE_CAJVIEWER}`;
    case 'TRUNCATED_INPUT':
      return 'The end of this file is missing. The download probably stopped early. Download it again.';
    case 'HNC8':
      return `This file uses a page type that is not supported yet. ${USE_CAJVIEWER}`;
    default:
      return 'This file is incomplete or uses a feature that is not supported yet. Download it again. If that does not help, open it in CAJViewer and print it to PDF.';
  }
}

const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

async function toPdf(file: Blob, signal: AbortSignal, onNote: (text: string) => void, progress: (fraction: number) => void) {
  const wasm = await engine();
  signal.throwIfAborted();
  const info = await inspect(wasm, file, { signal });
  const isImageFamily = info.format === 'hn' || info.format === 'c8';

  let hnc8: { fonts: { cjk: Blob; latin: Blob } } | undefined;
  if (isImageFamily) {
    // 不给字体时，图文混排的 HN 会不声不响地丢掉文字，所以这类文件一律先备好字体
    onNote('Getting the Chinese font (9 MB, first time only)…');
    const font = await wideFont();
    signal.throwIfAborted();
    hnc8 = { fonts: { cjk: font, latin: font } };
  }

  const run = async (allowDamaged: boolean) => {
    const parts: BlobPart[] = [];
    const sink = {
      async writeChunk(bytes: Uint8Array) { parts.push(bytes.slice() as BlobPart); return bytes.length; },
      async flush() {},
    };
    const report = await convert(wasm, file, sink, {
      signal, progress, allowDamaged, hnc8,
      // 这类文件的书签数读不出来，就说明还不支持它的书签
      includeBookmarks: !(isImageFamily && info.bookmarkCount == null),
    });
    return { report, pdf: new Blob(parts, { type: 'application/pdf' }) };
  };

  onNote('Converting…');
  try {
    return await run(false);
  } catch (error) {
    if (!(error instanceof Caj2PdfError) || info.format !== 'caj' || error.code === 'CANCELLED') throw error;
    return run(true);
  }
}

let queue = Promise.resolve();

function add(file: File) {
  const row = document.createElement('li');
  row.className = 'job';
  const name = Object.assign(document.createElement('strong'), { textContent: file.name });
  const note = Object.assign(document.createElement('span'), { className: 'note', textContent: 'Waiting…' });
  const side = Object.assign(document.createElement('div'), { className: 'side' });
  const cancel = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Cancel' });
  const bar = Object.assign(document.createElement('progress'), { max: 1 });
  bar.setAttribute('aria-label', `Converting ${file.name}`);
  side.append(cancel);
  row.append(name, side, note, bar);
  jobs.append(row);

  const controller = new AbortController();
  cancel.addEventListener('click', () => {
    controller.abort();
    note.textContent = 'Cancelled';
    bar.remove();
    side.remove();
  });

  // 一份一份转，免得几份大论文同时占内存
  queue = queue.then(async () => {
    if (controller.signal.aborted) return;
    try {
      const { report, pdf } = await toPdf(file, controller.signal, (text) => { note.textContent = text; }, (fraction) => { bar.value = fraction; });
      if (controller.signal.aborted) return;
      const facts = [plural(report.pagesConverted, 'page')];
      if (Number(report.bookmarksWritten)) facts.push(plural(Number(report.bookmarksWritten), 'bookmark'));
      facts.push(size(pdf.size));
      note.textContent = facts.join(', ');
      if (report.format === 'pdf') note.textContent += '. This was already a PDF with the wrong name.';
      if (report.omittedPages.length) {
        const list = report.omittedPages.map((page) => page.pageIndex + 1).join(', ');
        note.textContent += `. The file is damaged, so these pages are blank: ${list}.`;
      }
      const download = Object.assign(document.createElement('button'), { type: 'button', className: 'main', textContent: 'Download PDF' });
      download.addEventListener('click', () => save(pdf, 'application/pdf', `${file.name.replace(/\.(caj|kdh|nh|hn|c8|pdf)$/i, '')}.pdf`));
      cancel.replaceWith(download);
    } catch (error) {
      if (controller.signal.aborted) return;
      row.classList.add('failed');
      note.textContent = explain(error);
      side.remove();
    } finally {
      bar.remove();
    }
  });
}

function receive(files: File[]) {
  status.textContent = '';
  files.forEach(add);
}

const input = $<HTMLInputElement>('file');
input.addEventListener('change', () => {
  const files = [...(input.files ?? [])];
  input.value = '';
  receive(files);
});

$('sample').addEventListener('click', async () => {
  try {
    const response = await fetch(sampleUrl);
    if (!response.ok) throw new Error(String(response.status));
    receive([new File([await response.blob()], 'sample-paper.caj')]);
  } catch {
    status.textContent = 'The sample could not be loaded. Check your connection and try again.';
  }
});

onFilesDropped($('drop'), receive);
