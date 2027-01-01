import './style.css';
import EtWorker from './et-worker?worker&inline';
import type { BookInfo, RowsView } from './et-worker';
import sampleUrl from './sample/sample.et?url';
import { onFilesDropped, save } from './files';

const MAX_BYTES = 200 * 1024 * 1024;
const CHUNK = 200;
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = $('status');
const view = $('book');
const notes = $('notes');
const tabs = $('tabs');
const grid = $('grid');
const more = $<HTMLButtonElement>('more');
const xlsxButton = $<HTMLButtonElement>('xlsx');
const csvButton = $<HTMLButtonElement>('csv');

/** 一个文件一个 Worker，换文件时整个关掉，内存一起还回去 */
class Book {
  private worker = new EtWorker();
  private waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  private next = 0;
  info!: BookInfo;
  sheet = 0;
  shown = 0;

  constructor(readonly name: string) {
    this.worker.addEventListener('message', ({ data }) => {
      const call = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if (data.error) call?.reject(new Error(data.error)); else call?.resolve(data.result as never);
    });
    this.worker.addEventListener('error', () => {
      for (const call of this.waiting.values()) call.reject(new Error('worker stopped'));
      this.waiting.clear();
    });
  }
  ask<T>(request: object, transfer: Transferable[] = []): Promise<T> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ id, ...request }, transfer);
    });
  }
  close() { this.worker.terminate(); }
  get base() { return this.name.replace(/\.(ett?|xlsx?)$/i, ''); }
}

let current: Book | undefined;

function say(message: string, isError = false) {
  status.textContent = message;
  status.classList.toggle('error', isError);
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}) {
  return Object.assign(document.createElement(tag), props);
}

const count = (n: number, word: string) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;

function explain(error: unknown): string {
  const code = error instanceof Error ? error.message : '';
  if (code === 'NOT_ET') return 'This is not an ET spreadsheet. If it came from a website, the download may have saved an error page. Download it again.';
  if (code === 'OTHER_WPS') return 'This is a text document or a slide show, not a spreadsheet. Only ET files work here.';
  if (/password|encrypt/i.test(code)) return 'This file has a password, so it cannot be opened here. Open it in WPS Office, remove the password and save it again.';
  if (/memory|allocation|array length/i.test(code)) return 'There was not enough memory for this file. Close other tabs and try again.';
  return 'This file is damaged or uses a feature that is not supported yet. Download it again. If that does not help, open it in WPS Office and save it as XLSX.';
}

function describeLosses({ alreadyXlsx, losses }: BookInfo): string[] {
  if (alreadyXlsx) return ['This file was already an XLSX with the wrong name. The download is the same file, with nothing changed.'];
  const missing = [
    losses.charts && count(losses.charts, 'chart'),
    losses.pictures && count(losses.pictures, 'picture'),
    losses.pivots && 'pivot tables (their last values stay)',
    losses.conditional && 'colour rules',
    losses.lists && 'drop-down lists and input checks',
    losses.macros && 'macros',
  ].filter(Boolean);
  return missing.length ? [`Found in this file, but not in the XLSX: ${missing.join(', ')}.`] : [];
}

const letters = (c: number): string => (c >= 26 ? letters(Math.floor(c / 26) - 1) : '') + String.fromCharCode(65 + (c % 26));

function addRows(body: HTMLElement, { rows, cols }: RowsView) {
  const fragment = document.createDocumentFragment();
  for (const row of rows) {
    const line = element('tr', { className: row.hidden ? 'was-hidden' : '' });
    line.append(element('th', { scope: 'row', textContent: String(row.r + 1) }));
    for (const cell of row.cells) {
      const box = element('td', { textContent: cell.text, className: `${cell.kind}${cols[cell.c].hidden ? ' was-hidden' : ''}` });
      if (cell.colSpan > 1) box.colSpan = cell.colSpan;
      if (cell.rowSpan > 1) box.rowSpan = cell.rowSpan;
      line.append(box);
    }
    fragment.append(line);
  }
  body.append(fragment);
}

async function showSheet(book: Book, index: number) {
  book.sheet = index;
  book.shown = 0;
  [...tabs.children].forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === index)));
  const sheet = book.info.sheets[index];
  const view = await book.ask<RowsView>({ type: 'rows', sheet: index, from: 0, count: CHUNK });
  if (current !== book || book.sheet !== index) return;
  more.hidden = true;
  $('hidden-note').hidden = !sheet.hiddenRowsOrCols;
  $('wide-note').hidden = view.cols.length === sheet.cols;
  csvButton.disabled = !view.total;
  if (!view.total) return grid.replaceChildren(element('p', { textContent: 'This sheet is empty.' }));

  const table = element('table');
  table.append(element('caption', { textContent: `Sheet ${sheet.name}` }));
  const head = element('tr');
  head.append(element('td'));
  const widths = element('colgroup');
  widths.append(element('col', { className: 'numbers' }));
  for (const col of view.cols) {
    widths.append(Object.assign(element('col'), { style: `width:${col.width}px` }));
    head.append(element('th', { scope: 'col', textContent: letters(col.c), className: col.hidden ? 'was-hidden' : '' }));
  }
  table.style.width = `${view.cols.reduce((sum, col) => sum + col.width, 52)}px`;
  const top = element('thead');
  top.append(head);
  const body = element('tbody');
  table.append(widths, top, body);
  addRows(body, view);
  grid.replaceChildren(table);
  grid.scrollTo(0, 0);
  progress(book, view);
}

function progress(book: Book, view: RowsView) {
  book.shown += view.rows.length;
  const left = view.total - book.shown;
  more.hidden = left <= 0;
  more.textContent = `Show more rows (${left.toLocaleString('en')} left)`;
}

async function open(file: File) {
  current?.close();
  current = undefined;
  view.hidden = true;
  if (file.size > MAX_BYTES) return say(`${file.name} is larger than 200 MB, which is too big for a browser tab.`, true);
  say(`Opening ${file.name}…`);
  const book = new Book(file.name);
  current = book;
  try {
    const data = await file.arrayBuffer();
    book.info = await book.ask<BookInfo>({ type: 'open', data }, [data]);
    if (current !== book) return;
    tabs.replaceChildren(...book.info.sheets.map((sheet, i) => {
      const tab = element('button', { type: 'button', textContent: sheet.name + (sheet.hidden ? ' (hidden)' : '') });
      tab.addEventListener('click', () => { showSheet(book, i).catch((error) => say(explain(error), true)); });
      return tab;
    }));
    const lost = describeLosses(book.info);
    notes.replaceChildren(...lost.map((textContent) => element('li', { textContent })));
    notes.hidden = !lost.length;
    await showSheet(book, Math.max(0, book.info.sheets.findIndex((sheet) => !sheet.hidden)));
    if (current !== book) return;
    view.hidden = false;
    say(`${file.name}: ${count(book.info.sheets.length, 'sheet')}`);
  } catch (error) {
    if (current !== book) return;
    book.close();
    current = undefined;
    say(`${file.name}: ${explain(error)}`, true);
  }
}

/** 转换时按钮先停用，免得连点 */
async function download(button: HTMLButtonElement, make: (book: Book) => Promise<void>) {
  const book = current;
  if (!book) return;
  button.disabled = true;
  try {
    await make(book);
  } catch (error) {
    if (current === book) say(explain(error), true);
  } finally {
    button.disabled = false;
  }
}

xlsxButton.addEventListener('click', () => download(xlsxButton, async (book) => {
  save(new Blob([await book.ask<BlobPart>({ type: 'xlsx' })], { type: XLSX_TYPE }), XLSX_TYPE, `${book.base}.xlsx`);
}));
csvButton.addEventListener('click', () => download(csvButton, async (book) => {
  const { sheet, info } = book;
  const suffix = info.sheets.length > 1 ? `-${info.sheets[sheet].name.replace(/[\\/:*?"<>|]/g, '_')}` : '';
  save(await book.ask<string>({ type: 'csv', sheet }), 'text/csv;charset=utf-8', `${book.base}${suffix}.csv`);
}));
more.addEventListener('click', () => download(more, async (book) => {
  const { sheet } = book;
  const view = await book.ask<RowsView>({ type: 'rows', sheet, from: book.shown, count: CHUNK });
  if (current !== book || book.sheet !== sheet) return;
  addRows(grid.querySelector('tbody')!, view);
  progress(book, view);
}));

const input = $<HTMLInputElement>('file');
input.addEventListener('change', () => {
  const file = input.files?.[0];
  input.value = '';
  if (file) open(file);
});
$('sample').addEventListener('click', async () => {
  try {
    const response = await fetch(sampleUrl);
    if (!response.ok) throw new Error(String(response.status));
    await open(new File([await response.blob()], 'sample.et'));
  } catch {
    say('The sample could not be loaded. Check your connection and try again.', true);
  }
});
onFilesDropped($('drop'), (files) => open(files[0]));
