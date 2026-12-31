import { save } from './files';
import { NO_FIGURE, type Invoice } from './invoice';

const RATES: Record<string, string> = { 免税: 'Exempt', 不征税: 'Not taxable', 零税率: 'Zero-rated' };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, value = '') {
  const el = document.createElement(tag);
  el.textContent = value;
  return el;
}

function csvRow(row: string[]) {
  return row.map(value => {
    // Keep untrusted text inert in spreadsheets. Signed decimal amounts are safe as numbers.
    const dangerous = /^[\s\u0000-\u001f]*[=+@\-＝＋＠－]/.test(value) && !/^-\d+\.\d{2}$/.test(value);
    return `"${dangerous ? "'" : ''}${value.replaceAll('"', '""')}"`;
  }).join(',');
}

function fields(rows: string[][], name: string) {
  const table = element('table');
  table.setAttribute('aria-label', name);
  for (const [key, value] of rows) {
    const row = table.insertRow();
    const th = element('th', key);
    th.scope = 'row';
    row.append(th, element('td', value));
  }
  return table;
}

export function showInvoice(target: HTMLElement, invoice: Invoice, filename: string) {
  const details = [
    ['Invoice type', invoice.type], ['Invoice number', invoice.number], ['Issue date', invoice.date],
    ['Buyer', invoice.buyer], ['Buyer tax ID', invoice.buyerId],
    ['Seller', invoice.seller], ['Seller tax ID', invoice.sellerId],
  ];
  const labels = ['Item', 'Net (CNY)', 'Tax rate', 'Tax (CNY)'];
  const lines = invoice.lines.map(l => [l.item, l.amount, RATES[l.rate] ?? l.rate, l.tax]);
  const totals = [['Before tax', invoice.net], ['VAT', invoice.tax], ['Total (CNY)', invoice.total]];
  const heading = element('div');
  const download = element('button', 'Download CSV');
  download.type = 'button';
  download.addEventListener('click', () => {
    const pad = (row: string[]) => [...row, '', ''];
    const gap = ['', '', '', ''];
    const rows = [...details.map(pad), gap, labels, ...lines, gap, ...totals.map(pad)];
    save('\uFEFF' + rows.map(csvRow).join('\r\n'), 'text/csv;charset=utf-8', `${filename}-invoice.csv`);
  });
  heading.append(element('h2', 'Invoice details'), download);
  target.replaceChildren(heading);
  if (invoice.conflict || invoice.mismatch) {
    const warning = element('p', (invoice.conflict ? 'Some fields disagree. ' : '') +
      (invoice.mismatch ? 'The amount before tax plus VAT does not match the total. ' : '') + 'Check the original below.');
    warning.className = 'discrepancy';
    target.append(warning);
  }
  if (!lines.length || [...details, ...totals, ...lines].some(row => row.includes(''))) {
    target.append(element('p', 'Blank fields could not be read reliably. Check the original below.'));
  }
  if ([...totals, ...lines].some(row => row.includes(NO_FIGURE))) {
    target.append(element('p', '*** is printed on the invoice itself. It means no figure is given, usually because the sale is exempt from VAT or taxed under a special scheme.'));
  }
  target.append(fields(details, 'Invoice and parties'));
  const items = element('table');
  items.className = 'items';
  items.setAttribute('aria-label', 'Line items');
  const header = items.createTHead().insertRow();
  for (const label of labels) header.append(element('th', label));
  const body = items.createTBody();
  for (const line of lines.length ? lines : [['', '', '', '']]) {
    const row = body.insertRow();
    line.forEach((value, i) => {
      const cell = row.insertCell();
      cell.dataset.label = labels[i];
      cell.textContent = value;
    });
  }
  const scroll = element('div');
  scroll.className = 'line-items';
  scroll.append(items);
  const sum = fields(totals, 'Totals in Chinese yuan');
  sum.className = 'totals';
  target.append(scroll, sum);
  target.hidden = false;
}
