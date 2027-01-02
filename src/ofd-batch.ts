import './style.css';
import fontUrl from './assets/NotoSerifSC-GB2312.otf?url';
import subsetterUrl from '../node_modules/ofd2pdf-ts/assets/wasm/harfbuzz-subset.wasm.gz?url';
import sampleUrl from './sample/sample.ofd?url';
import type { Converted, Request } from './ofd-worker';
import { onFilesDropped, save } from './files';

const MAX_BYTES = 200 * 1024 * 1024;
const SLOW_MS = 3000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $('status');
const bar = $<HTMLProgressElement>('bar');
const zipButton = $<HTMLButtonElement>('zip');
const mergeButton = $<HTMLButtonElement>('merge');
const restButton = $<HTMLButtonElement>('rest');

interface Job {
  file: File;
  row: HTMLLIElement;
  note: HTMLElement;
  side: HTMLElement;
  state: 'waiting' | 'done' | 'failed' | 'stopped';
  pdf?: Blob;
  /** PDF 的文件名，同名时已加编号 */
  name?: string;
}

let jobs: Job[] = [];
/** 正在做的事；为空时页面空闲 */
let active: AbortController | undefined;

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const size = (bytes: number) => bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const withState = (state: Job['state']) => jobs.filter((job) => job.state === state);

function say(message: string, isError = false) {
  status.textContent = message;
  status.classList.toggle('error', isError);
}

function button(textContent: string, onClick: () => void) {
  const made = Object.assign(document.createElement('button'), { type: 'button', textContent });
  made.addEventListener('click', onClick);
  return made;
}

// ---- 转换程序 ----

/** 程序和字体共约 3 MB，放进第一批文件时才下载，之后留在内存里，断网也能用 */
let parts: Promise<{ Worker: new () => Worker; font: ArrayBuffer; subsetter: ArrayBuffer }> | undefined;
function loadParts() {
  const bytes = async (url: string) => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(String(response.status));
    return response.arrayBuffer();
  };
  parts ??= Promise.all([import('./ofd-worker?worker&inline'), bytes(fontUrl), bytes(subsetterUrl)])
    .then(([module, font, subsetter]) => ({ Worker: module.default, font, subsetter }));
  parts.catch(() => { parts = undefined; });
  return parts;
}

let worker: Worker | undefined;

function send<T>(target: Worker, request: Request, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (error: unknown) => {
      // 引擎停不下来，只能把整个 Worker 关掉，下次再开
      target.terminate();
      worker = undefined;
      reject(error);
    };
    const onAbort = () => stop(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort);
    target.postMessage(request);
    target.onmessage = ({ data }) => {
      signal.removeEventListener('abort', onAbort);
      if (data.error) reject(new Error(data.error)); else resolve(data.result as T);
    };
    target.onerror = () => {
      signal.removeEventListener('abort', onAbort);
      stop(new Error('The converter stopped on this file. It may be damaged or too large.'));
    };
  }).finally(() => { target.onmessage = target.onerror = null; }) as Promise<T>;
}

async function ask<T>(request: Request, signal: AbortSignal): Promise<T> {
  const { Worker, font, subsetter } = await loadParts();
  signal.throwIfAborted();
  if (!worker) {
    worker = new Worker();
    await send(worker, { type: 'start', font, subsetter }, signal);
  }
  return send<T>(worker, request, signal);
}

// ---- 列表 ----

/** 空闲和忙碌时各显示哪些按钮 */
function refresh() {
  const done = withState('done').length;
  const stopped = withState('stopped').length;
  $('batch').hidden = !jobs.length;
  $('work').hidden = !active;
  $('actions').hidden = !!active;
  zipButton.hidden = mergeButton.hidden = done < 2;
  restButton.hidden = !stopped;
  restButton.textContent = `Convert the other ${stopped === 1 ? 'file' : stopped}`;
  $('failed').hidden = !withState('failed').length;
}

function showProgress(finished: number, total: number) {
  bar.max = total;
  bar.value = finished;
  $('count').textContent = `${finished} of ${count(total, 'file')}`;
}

function summary(): string {
  const [done, failed, stopped] = [withState('done').length, withState('failed').length, withState('stopped').length];
  if (stopped) return `Stopped. ${done ? `${count(done, 'file')} converted, ` : ''}${stopped} not started.`;
  if (!failed) return `${count(done, 'file')} converted.`;
  return `${done ? count(done, 'file') : 'No files'} converted, ${failed} failed. ${failed === 1 ? 'The reason is' : 'The reasons are'} below.`;
}

/** Windows 和 Mac 不分大小写，所以 A.pdf 和 a.pdf 也算同名 */
function freeName(fileName: string): string {
  const base = fileName.replace(/\.ofd$/i, '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'document';
  const key = (name: string) => name.normalize('NFC').toLowerCase();
  const taken = new Set(jobs.flatMap((job) => job.name ? [key(job.name)] : []));
  let name = `${base}.pdf`;
  for (let n = 2; taken.has(key(name)); n++) name = `${base} (${n}).pdf`;
  return name;
}

function fail(job: Job, reason: string) {
  job.state = 'failed';
  job.note.textContent = reason;
  job.side.replaceChildren();
  $('failed-files').append(job.row);
}

async function convert(job: Job) {
  const controller = new AbortController();
  active = controller;
  job.note.textContent = 'Converting…';
  let skipped = false;
  // 大多数文件一眨眼就好，拖久了才给「跳过」
  const slow = setTimeout(() => job.side.replaceChildren(button('Skip', () => { skipped = true; controller.abort(); })), SLOW_MS);
  try {
    if (job.file.size > MAX_BYTES) throw new Error('This file is larger than 200 MB, which is too big for a browser tab.');
    const { pdf, pages, notes } = await ask<Converted>({ type: 'convert', file: job.file }, controller.signal);
    job.name = freeName(job.file.name);
    job.state = 'done';
    job.pdf = pdf;
    const facts = [`${count(pages, 'page')}, ${size(pdf.size)}.`, ...notes];
    if (job.name.toLowerCase() !== job.file.name.replace(/\.ofd$/i, '.pdf').toLowerCase()) facts.splice(1, 0, `Saved as ${job.name}.`);
    job.note.textContent = facts.join(' ');
    const download = button('PDF', () => save(pdf, 'application/pdf', job.name!));
    download.setAttribute('aria-label', `Download ${job.name}`);
    job.side.replaceChildren(download);
  } catch (error) {
    if (skipped) fail(job, 'You skipped this file.');
    else if (controller.signal.aborted) {
      job.note.textContent = 'Not converted';
      job.side.replaceChildren();
      job.state = 'stopped';
    } else fail(job, (error as Error).message);
  } finally {
    clearTimeout(slow);
  }
}

async function run() {
  if (active) return;
  const starting = new AbortController();
  active = starting;
  say('');
  showProgress(0, withState('waiting').length);
  refresh();
  try {
    // 先单独下载程序：断网时不该算成每个文件都坏了
    await Promise.race([loadParts(), new Promise((_, reject) => starting.signal.addEventListener('abort', reject))]);
  } catch {
    stopWaiting();
    active = undefined;
    refresh();
    return starting.signal.aborted ? say(summary()) : say('The converter could not be loaded. Check your connection and try again.', true);
  }
  // 转换途中还能继续添加，所以每次重新找下一个
  for (let finished = 0, job; (job = jobs.find(({ state }) => state === 'waiting')); finished++) {
    showProgress(finished, finished + withState('waiting').length);
    await convert(job);
    refresh();
  }
  active = undefined;
  refresh();
  say(summary());
}

function stopWaiting() {
  for (const job of withState('waiting')) {
    job.state = 'stopped';
    job.note.textContent = 'Not converted';
  }
}

const byName = new Intl.Collator(undefined, { numeric: true });

function add(files: File[]) {
  for (const file of files.sort((a, b) => byName.compare(a.name, b.name))) {
    const row = Object.assign(document.createElement('li'), { className: 'job' });
    const note = Object.assign(document.createElement('span'), { className: 'note', textContent: 'Waiting' });
    const side = Object.assign(document.createElement('div'), { className: 'side' });
    row.append(Object.assign(document.createElement('strong'), { textContent: file.name }), side, note);
    $('converted').append(row);
    jobs.push({ file, row, note, side, state: 'waiting' });
  }
  void run();
}

/** 打包或合并全部转好的 PDF */
async function collect(label: string, request: (done: Job[]) => Request, type: string, name: string) {
  const controller = new AbortController();
  const done = withState('done');
  active = controller;
  say('');
  bar.removeAttribute('value');
  $('count').textContent = label;
  refresh();
  try {
    save(await ask<Blob>(request(done), controller.signal), type, name);
    say(`Saved ${name} with ${count(done.length, 'file')}.`);
  } catch (error) {
    if (controller.signal.aborted) say('Cancelled. The converted files are still here.');
    else say(`${name} could not be made. ${(error as Error).message}`, true);
  } finally {
    active = undefined;
    refresh();
    if (withState('waiting').length) void run();
  }
}

zipButton.addEventListener('click', () => collect('Making the ZIP…', (done) => ({ type: 'zip', pdfs: done.map(({ name, pdf }) => ({ name: name!, pdf: pdf! })) }), 'application/zip', 'ofd-to-pdf.zip'));
mergeButton.addEventListener('click', () => collect('Merging…', (done) => ({ type: 'merge', pdfs: done.map(({ pdf }) => pdf!) }), 'application/pdf', 'merged.pdf'));
$('cancel').addEventListener('click', () => {
  stopWaiting();
  active?.abort();
});
restButton.addEventListener('click', () => {
  for (const job of withState('stopped')) {
    job.state = 'waiting';
    job.note.textContent = 'Waiting';
  }
  void run();
});
$('clear').addEventListener('click', () => {
  jobs = [];
  $('converted').replaceChildren();
  $('failed-files').replaceChildren();
  say('');
  refresh();
});

const input = $<HTMLInputElement>('file');
input.addEventListener('change', () => {
  const files = [...(input.files ?? [])];
  input.value = '';
  if (files.length) add(files);
});

$('sample').addEventListener('click', async () => {
  try {
    const response = await fetch(sampleUrl);
    if (!response.ok) throw new Error(String(response.status));
    add([new File([await response.blob()], 'sample-delivery-note.ofd')]);
  } catch {
    say('The sample could not be loaded. Check your connection and try again.', true);
  }
});

onFilesDropped($('drop'), add);
