import './style.css';
import { documentText, parseOfd, renderPageSvg, type OfdDocument } from 'ofd2pdf-ts';
import fontUrl from './assets/NotoSerifSC-GB2312.otf?url';
import sampleUrl from './sample/sample.ofd?url';
import { explainError, explainWarnings, type Warning } from './messages';
import { onFilesDropped, save } from './files';
import { toSafeSvg } from './sanitize';
import { readInvoice } from './invoice';
import { showInvoice } from './invoice-view';

const FALLBACK_FAMILY = 'OCF Serif';
const MAX_BYTES = 200 * 1024 * 1024;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = $<HTMLInputElement>('file');
const drop = $('drop');
const status = $('status');
const viewer = $('viewer');
const pages = $('pages');
const notes = $('notes');
const seals = $('seals');
const pdfButton = $<HTMLButtonElement>('pdf');
const textButton = $<HTMLButtonElement>('text');

let current: { doc: OfdDocument; name: string; observer: IntersectionObserver } | undefined;
let warnings: Warning[] = [];
let ticket = 0;

function say(message: string, isError = false) {
  status.textContent = message;
  status.classList.toggle('error', isError);
}

function list(target: HTMLElement, items: string[]) {
  target.replaceChildren(...items.map((item) => Object.assign(document.createElement('li'), { textContent: item })));
  (target.closest('section') as HTMLElement).hidden = items.length === 0;
}

const refreshNotes = () => list(notes, explainWarnings(warnings));

function close() {
  current?.observer.disconnect();
  current?.doc.dispose();
  current = undefined;
  pages.replaceChildren();
  $('invoice').replaceChildren();
  $('invoice').hidden = true;
  viewer.hidden = true;
}

function describeSeals(doc: OfdDocument): string[] {
  return doc.signatures.map((signature) => {
    const signer = signature.certificates?.at(-1);
    const name = signature.seal?.sealName ?? signer?.subjectOrganization ?? signer?.subjectCommonName ?? 'Unnamed seal';
    const when = signature.signatureDateTime ? `, dated ${signature.signatureDateTime}` : '';
    return `${name}${when}`;
  });
}

async function open(file: File) {
  const mine = ++ticket;
  close();
  warnings = [];
  if (file.size > MAX_BYTES) return say(`${file.name} is larger than 200 MB, which is too big for a browser tab.`, true);
  say(`Opening ${file.name}…`);

  let doc: OfdDocument;
  try {
    doc = await parseOfd(new Uint8Array(await file.arrayBuffer()), { onWarning: (w) => warnings.push(w) });
  } catch (error) {
    if (mine === ticket) say(explainError(error, file.name), true);
    return;
  }
  if (mine !== ticket) return doc.dispose();

  const renderInto = async (holder: HTMLElement, index: number) => {
    try {
      const svg = await renderPageSvg(doc, doc.pages[index], { idPrefix: `p${index}-`, onWarning: (w: Warning) => warnings.push(w) });
      if (mine !== ticket) return;
      const node = toSafeSvg(svg, FALLBACK_FAMILY);
      node.setAttribute('role', 'img');
      node.setAttribute('aria-label', `Page ${index + 1}`);
      holder.style.aspectRatio = '';
      holder.replaceChildren(node);
    } catch {
      if (mine === ticket) holder.textContent = `Page ${index + 1} could not be drawn.`;
    }
    refreshNotes();
  };

  // 只画快要看到的页，几百页的文件也不会卡住
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      void renderInto(entry.target as HTMLElement, Number((entry.target as HTMLElement).dataset.index));
    }
  }, { rootMargin: '800px' });

  current = { doc, name: file.name, observer };
  viewer.hidden = false;
  doc.pages.forEach((_, index) => {
    const holder = document.createElement('div');
    holder.className = 'page';
    holder.dataset.index = String(index);
    holder.style.aspectRatio = '210 / 297';
    pages.append(holder);
    observer.observe(holder);
  });
  // Extraction is optional. A malformed tag must not prevent viewing or exporting the document.
  const invoice = await readInvoice(doc).catch(() => undefined);
  if (mine !== ticket) return;
  if (invoice) showInvoice($('invoice'), invoice, baseName(file.name));
  list(seals, describeSeals(doc));
  refreshNotes();
  say(`${file.name}, ${doc.pageCount} ${doc.pageCount === 1 ? 'page' : 'pages'}`);
}

// 转换代码和字体共约 3 MB，第一次点「Download PDF」才下载，之后一直留在内存里，断网也能用
let converter: Promise<typeof import('ofd2pdf-ts/pdf').convertToPdf> | undefined;
function loadConverter() {
  converter ??= (async () => {
    const [{ convertToPdf, registerBuiltinFont }, response] = await Promise.all([import('ofd2pdf-ts/pdf'), fetch(fontUrl)]);
    if (!response.ok) throw new Error(`font ${response.status}`);
    registerBuiltinFont({ family: FALLBACK_FAMILY, data: new Uint8Array(await response.arrayBuffer()) });
    return convertToPdf;
  })();
  converter.catch(() => { converter = undefined; });
  return converter;
}

const baseName = (name: string) => name.replace(/\.ofd$/i, '') || 'document';

async function busy(button: HTMLButtonElement, label: string, work: () => Promise<void>) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    await work();
  } catch {
    say('That did not work for this file. The pages below are still readable, and you can print them instead.', true);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

pdfButton.addEventListener('click', () => busy(pdfButton, 'Making PDF…', async () => {
  if (!current) return;
  const { doc, name } = current;
  const convertToPdf = await loadConverter();
  const pdf = await convertToPdf(doc, { onWarning: (w: Warning) => warnings.push(w) });
  if (current?.doc !== doc) return;
  save(pdf as BlobPart, 'application/pdf', `${baseName(name)}.pdf`);
  refreshNotes();
  say(`Saved ${baseName(name)}.pdf`);
}));

textButton.addEventListener('click', () => busy(textButton, 'Reading text…', async () => {
  if (!current) return;
  const { doc, name } = current;
  const text = (await documentText(doc)).join('\n\n');
  if (!text.trim()) return say('This file has no text. Its pages are pictures.');
  save(text, 'text/plain;charset=utf-8', `${baseName(name)}.txt`);
  say(`Saved ${baseName(name)}.txt`);
}));

input.addEventListener('change', () => {
  const file = input.files?.[0];
  input.value = '';
  if (file) void open(file);
});

$('sample').addEventListener('click', async () => {
  say('Loading the sample…');
  try {
    const response = await fetch(sampleUrl);
    if (!response.ok) throw new Error(String(response.status));
    await open(new File([await response.blob()], 'sample-delivery-note.ofd'));
  } catch {
    say('The sample could not be loaded. Check your connection and try again.', true);
  }
});

onFilesDropped(drop, (files) => {
  if (files.length > 1) return say('This page opens one file at a time. To convert them all, use “OFD batch” at the top.', true);
  void open(files[0]);
});
