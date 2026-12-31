import { pageTextItems, type OfdDocument, type OfdTextItem } from 'ofd2pdf-ts';

export type Line = { item: string; amount: string; rate: string; tax: string };
type Fields = {
  number: string; date: string; buyer: string; buyerId: string; seller: string; sellerId: string;
  net: string; tax: string; total: string;
};
type Data = Fields & { lines: Line[] };
export type Invoice = Data & { type: string; conflict: boolean; mismatch: boolean };

const compact = (s: string) => s.replace(/\s/g, '');
const number = (s: string) => /^(?:\d{8}|\d{20})$/.test(compact(s)) ? compact(s) : '';
const taxId = (s: string) => /^[A-Z0-9]{15,20}$/i.test(compact(s)) ? compact(s) : '';
const rate = (s: string) => /^(?:\d{1,2}(?:\.\d+)?[%％]|免税|不征税|零税率)$/.test(compact(s)) ? compact(s) : '';
function date(s: string) {
  const value = compact(s).replace(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/, '$1-$2-$3');
  const m = value.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/) ?? value.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return '';
  const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const d = new Date(iso);
  return Number.isFinite(+d) && d.toISOString().startsWith(iso) ? iso : '';
}
function money(s: string) {
  const raw = s.trim().replace(/^[¥￥]\s*/, '').replace(/^−/, '-');
  if (!/^-?(?:\d{1,18}|\d{1,3}(?:,\d{3}){1,5})(?:\.\d{1,2})?$/.test(raw)) return '';
  const [whole, fraction = ''] = raw.replaceAll(',', '').split('.');
  return `${whole}.${fraction.padEnd(2, '0')}`;
}
// Exempt invoices print *** instead of a tax figure, and margin-scheme invoices print it as the rate.
export const NO_FIGURE = '***';
const noFigure = (s: string) => /^\*{2,}$/.test(compact(s)) ? NO_FIGURE : '';
const cents = (s: string) => s === NO_FIGURE ? 0n : BigInt(s.replace('.', ''));

const taxMoney = (s: string) => money(s) || noFigure(s);
const taxRate = (s: string) => rate(s) || noFigure(s);

// Both CustomTag objects and XML use the same eInvoice field names. XBRL uses longer aliases.
type RecordData = Record<string, unknown>;
const record = (v: unknown): RecordData => v && typeof v === 'object' && !Array.isArray(v) ? v as RecordData : {};
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : v == null ? [] : [v];
const text = (v: unknown) => typeof v === 'string' ? v.trim() : '';
function structured(data: RecordData): Data {
  const buyer = record(data.Buyer), seller = record(data.Seller);
  const goods = record(data.GoodsInfos).GoodsInfo ?? data.GoodsInfo ?? data.InformationOfTaxableGoodsOrServicesDetailItemsTuple;
  // Some digital invoices repeat the Item, Amount, TaxScheme and TaxAmount tags at the root.
  // If a column is shorter, there is no way to know which row is missing its value.
  const names = list(data.Item);
  const rows = goods ? list(goods).map(record) : names.map((item, i) => {
    const value = (column: unknown) => list(column).length === names.length ? list(column)[i] : undefined;
    return { Item: item, Amount: value(data.Amount), TaxScheme: value(data.TaxScheme), TaxAmount: value(data.TaxAmount) } as RecordData;
  });
  return {
    number: number(text(data.InvoiceNo ?? data.NumberOfInvoice)), date: date(text(data.IssueDate ?? data.DateOfIssue)),
    buyer: text(buyer.BuyerName ?? data.BuyerName ?? data.NameOfPurchaser),
    buyerId: taxId(text(buyer.BuyerTaxID ?? data.BuyerTaxID ?? data.TaxpayerIdentificationNumberUnifiedSocialCreditCodeOfPurchaser)),
    seller: text(seller.SellerName ?? data.SellerName ?? data.NameOfSeller),
    sellerId: taxId(text(seller.SellerTaxID ?? data.SellerTaxID ?? data.TaxpayerIdentificationNumberUnifiedSocialCreditCodeOfSeller)),
    net: money(text(data.TaxExclusiveTotalAmount ?? data.TotalAmountExcludingTax)),
    tax: taxMoney(text(data.TaxTotalAmount ?? data.TotalTaxAmount)),
    total: money(text(data.TaxInclusiveTotalAmount ?? data.TaxIncludedAmountInFigures)),
    lines: rows.map((row) => ({
      item: text(row.Item ?? row.NameOfTaxableGoodsOrServices), amount: money(text(row.Amount ?? row.AmountExcludingTax)),
      rate: taxRate(text(row.TaxScheme ?? row.TaxRate)), tax: taxMoney(text(row.TaxAmount)),
    })),
  };
}

function xmlFields(element: Element, depth = 0): RecordData {
  const fields: RecordData = Object.create(null);
  for (const child of element.children) {
    const key = child.localName;
    if (depth >= 3 && child.childElementCount) continue;
    const value = child.childElementCount ? xmlFields(child, depth + 1) : child.textContent;
    if (Array.isArray(fields[key])) fields[key].push(value);
    else if (key in fields) fields[key] = [fields[key], value];
    else fields[key] = value;
  }
  return fields;
}

async function sources(doc: OfdDocument) {
  const result: Data[] = [];
  for (const tag of doc.customTags) {
    const data = record(doc.customTagData(tag));
    if ('InvoiceNo' in data || 'TaxInclusiveTotalAmount' in data) result.push(structured(data));
  }
  let remaining = 4 * 1024 * 1024;
  for (const attachment of doc.attachments.slice(0, 8)) {
    if (!/^(xml|xbrl)$/i.test(attachment.format ?? '') && !/\.(xml|xbrl)$/i.test(attachment.fileLoc ?? '')) continue;
    try {
      const bytes = await doc.loadAttachment(attachment);
      if (!bytes) continue;
      remaining -= bytes.length;
      if (remaining < 0) break;
      const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (/<!DOCTYPE/i.test(xml)) continue;
      const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
      if (!/^(eInvoice|Invoice|xbrl)$/i.test(root.localName) || root.querySelector('parsererror')) continue;
      const data = structured(xmlFields(root));
      if (data.number) result.push(data);
    } catch { /* A damaged attachment must not prevent reading the printed invoice. */ }
  }
  return result;
}

// Positions are in mm. Use labels on this page, never a fixed template or the order of the XML objects.
const label = (t: OfdTextItem) => compact(t.text).replace(/[：:]$/, '');
const sameRow = (a: OfdTextItem, b: OfdTextItem) => Math.abs(a.y - b.y) < 1.4;
function printed(items: OfdTextItem[], digital: boolean): Data {
  const find = (name: string) => items.find(t => label(t) === name);
  const next = (anchor?: OfdTextItem, stop = Infinity) => {
    if (!anchor) return '';
    const values = items.filter(t => sameRow(t, anchor) && t.x > anchor.x && t.x < stop && !/^[¥￥]$/.test(t.text));
    return values.length === 1 ? values[0].text.trim() : '';
  };
  const parties = (pattern: RegExp) => {
    const labels = items.filter(t => pattern.test(label(t))).sort((a, b) => digital ? a.x - b.x : a.y - b.y);
    if (labels.length !== 2) return ['', ''];
    const [a, b] = labels;
    if (digital ? !sameRow(a, b) : a.y >= b.y - 10) return ['', ''];
    return [next(a, digital ? b.x : Infinity), next(b)];
  };
  const [buyer, seller] = parties(/^名称$/);
  const [buyerId, sellerId] = parties(/^(?:统一社会信用代码[/／])?纳税人识别号$/);
  const grand = items.find(t => label(t).startsWith('价税合计'));
  const sum = find('合计') ?? items.find(t => label(t) === '合' && items.some(u => label(u) === '计' && sameRow(t, u)));
  const amount = find('金额'), vat = find('税额'), percent = items.find(t => /^税率(?:[/／]征收率)?$/.test(label(t)));
  const title = items.find(t => /^(项目名称|货物或应税劳务、服务名称)$/.test(label(t)));
  const lines: Line[] = [];
  let net = '', tax = '';
  if (amount && vat && percent && sum && amount.x < percent.x && percent.x < vat.x && sameRow(amount, percent) && sameRow(amount, vat)) {
    const netStart = amount.x - 6, rateStart = percent.x - 2, taxStart = vat.x - 6;
    const amounts = (row: OfdTextItem[]) => {
      const column = (from: number, to: number) => {
        const cells = row.filter(t => t.x >= from && t.x < to && !/^[¥￥]$/.test(t.text));
        return cells.length === 1 ? cells[0].text : '';
      };
      return { amount: money(column(netStart, rateStart)), rate: taxRate(column(rateStart, taxStart)), tax: taxMoney(column(taxStart, Infinity)) };
    };
    const totals = amounts(items.filter(t => sameRow(t, sum)));
    net = totals.amount;
    tax = totals.tax;
    if (title && sameRow(title, amount)) {
      const end = find('规格型号')?.x ?? find('单位')?.x ?? netStart;
      const body = items.filter(t => t.y > title.y + 1.4 && t.y < sum.y - 1.4).sort((a, b) => a.y - b.y);
      for (let i = 0; i < body.length;) {
        const row = [body[i++]];
        while (i < body.length && sameRow(row[0], body[i])) row.push(body[i++]);
        const values = amounts(row);
        const names = row.filter(t => t.x < end - 3);
        if (values.amount || values.rate || values.tax) lines.push({ item: names.length === 1 ? names[0].text : '', ...values });
      }
    }
  }
  return {
    number: number(next(find('发票号码'))), date: date(next(find('开票日期'))), buyer, seller,
    buyerId: taxId(buyerId), sellerId: taxId(sellerId), net, tax, lines,
    total: grand ? money(next(items.find(t => sameRow(t, grand) && /^(?:[（(]小写[）)]|小写)$/.test(label(t))))) : '',
  };
}

export async function readInvoice(doc: OfdDocument): Promise<Invoice | undefined> {
  if (!doc.pages.length) return;
  const items = (await pageTextItems(doc, doc.pages[0], { annotations: false }))
    .filter(t => (t.source === 'content' || t.source === 'template') && t.text.trim());
  const title = items.map(label).find(s => /^(?:[\u4e00-\u9fff]{0,10}增值税电子普通发票|电子发票[（(](?:增值税)?(?:普通|专用)发票[）)])$/.test(s));
  if (!title || !items.some(t => label(t) === '发票号码') || !items.some(t => label(t).startsWith('价税合计'))) return;
  const digital = title.startsWith('电子发票');
  const type = !digital ? 'Ordinary VAT e-invoice' : title.includes('专用') ? 'Digital VAT invoice (special)' : 'Digital VAT invoice (ordinary)';
  const page = printed(items, digital);
  const data = await sources(doc);
  const invoice: Invoice = { ...page, type, conflict: false, mismatch: false };
  // A different invoice in an attachment must never fill gaps on this page.
  const numbers = new Set([page, ...data].map(d => d.number).filter(Boolean));
  if (numbers.size > 1) {
    invoice.number = '';
    invoice.conflict = true;
  } else {
    for (const key of ['number', 'date', 'buyer', 'buyerId', 'seller', 'sellerId', 'net', 'tax', 'total'] as const) {
      const values = data.map(d => d[key]).filter(Boolean);
      if (key !== 'buyer' && key !== 'seller' && page[key]) values.push(page[key]);
      // An attachment may say 0.00 where the page prints ***.
      if (key === 'tax' && values.includes(NO_FIGURE) && values.every(v => cents(v) === 0n)) {
        invoice.tax = NO_FIGURE;
      } else if (new Set(values).size > 1) {
        invoice[key] = '';
        invoice.conflict = true;
      } else invoice[key] = values[0] || page[key];
    }
    invoice.lines = data.find(d => d.lines.length)?.lines ?? page.lines;
  }
  invoice.mismatch = [invoice, page].some(({ net, tax, total }) =>
    !!(net && tax && total && cents(net) + cents(tax) !== cents(total)));
  // A wrapped or missing row can make a plausible-looking list incomplete.
  for (const key of ['amount', 'tax'] as const) {
    const total = key === 'amount' ? invoice.net : invoice.tax;
    if (!total || !invoice.lines.length || invoice.lines.some(line => !line[key])) continue;
    if (invoice.lines.reduce((sum, line) => sum + cents(line[key]), 0n) !== cents(total)) invoice.conflict = true;
  }
  return invoice;
}
