// Fictional OFDs generated in memory. No third-party samples or personal data.
import JSZip from 'jszip';
import { readFileSync } from 'node:fs';

const ns = 'xmlns:ofd="http://www.ofdspec.org/2016"';
const escape = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export const examples = [
  { source: 'xml', number: '00123456', date: '2020-04-09', net: '100.00', tax: '6.00', total: '106.00' },
  { source: 'page', number: '00543210', date: '2021-03-19', net: '0.10', tax: '0.01', total: '0.11' },
  { source: 'tag', number: '00000000000000001234', date: '2024-12-31', net: '1500.00', tax: '90.00', total: '1590.00', special: true },
  { source: 'page', number: '00000000000000005678', date: '2026-02-28', net: '-25.00', tax: '-1.50', total: '-26.50' },
];

export async function makeInvoice({ source, number, date, net, tax, total, special, noId = false, attachmentTax = tax, rate = net === '0.10' ? '10%' : '6%', item = '示例茶杯', title }) {
  const zip = await JSZip.loadAsync(readFileSync(new URL('../src/sample/sample.ofd', import.meta.url)));
  const digital = number.length === 20;
  const runs = [];
  const refs = {};
  function put(x, y, value, field) {
    const id = runs.length + 10;
    if (field) refs[field] = { id, value };
    const advances = [...value].slice(0, -1).map(c => c.charCodeAt(0) < 128 ? 1.7 : 3).join(' ');
    runs.push(`<ofd:TextObject ID="${id}" Boundary="${x} ${y} ${210 - x} 5" Font="2" Size="3"><ofd:TextCode X="0" Y="3" DeltaX="${advances}">${escape(value)}</ofd:TextCode></ofd:TextObject>`);
  }
  put(60, 10, title ?? (digital ? `电子发票（${special ? '增值税专用' : '普通'}发票）` : '增值税电子普通发票'));
  put(146, 10, '发票号码：'); put(163, 10, number, 'InvoiceNo');
  // The date label on the tagged sample is split, so its value must come from ObjectRef.
  if (source === 'tag') { put(146, 17, '开票'); put(152, 17, '日期：'); }
  else put(146, 17, '开票日期：');
  put(163, 17, date.replace('-', '年').replace('-', '月') + '日', 'IssueDate');
  function party(x, y, role, name, id) {
    put(x, y, '名称：'); put(x + 12, y, name, `${role}Name`);
    put(x, y + 8, digital ? '统一社会信用代码/纳税人识别号：' : '纳税人识别号：');
    if (!noId) put(x + 48, y + 8, id, `${role}TaxID`);
  }
  party(10, 32, 'Buyer', '虚构茶社', 'TESTBUYER000000001');
  party(digital ? 110 : 10, digital ? 32 : 108, 'Seller', '示例陶瓷厂', 'TESTSELLER00000001');
  put(20, 53, '项目名称'); put(65, 53, '规格型号'); put(141, 53, '金 额'); put(163, 53, '税率'); put(185, 53, '税 额');
  put(10, 60, item, 'Item'); put(141, 60, net, 'Amount'); put(163, 60, rate, 'TaxScheme'); put(185, 60, tax, 'TaxAmount');
  if (digital) { put(18, 92, '合'); put(32, 92, '计'); } else put(20, 92, '合 计');
  put(139, 92, '¥'); put(141, 92, net, 'TaxExclusiveTotalAmount'); put(185, 92, (tax === '***' ? '' : '¥') + tax, 'TaxTotalAmount');
  put(10, 99, '价税合计（大写）'); put(145, 99, '（小写）'); put(161, 99, '¥' + total, 'TaxInclusiveTotalAmount');
  put(10, 129, '仅供测试，所有内容均为虚构');
  zip.file('Doc_0/Pages/Page_0/Content.xml', `<ofd:Page ${ns}><ofd:Content><ofd:Layer ID="5" Type="Body">${runs.join('')}</ofd:Layer></ofd:Content></ofd:Page>`);
  const doc = 'Doc_0/Document.xml';
  const link = async (tag, path) => zip.file(doc, (await zip.file(doc).async('string')).replace('</ofd:Document>', `<ofd:${tag}>${path}</ofd:${tag}></ofd:Document>`));
  const field = key => {
    if (!refs[key]) return '';
    const { id, value } = refs[key];
    const data = source === 'tag' ? `<ofd:ObjectRef PageRef="1">${id}</ofd:ObjectRef>` : escape(key === 'TaxTotalAmount' ? attachmentTax : value);
    return `<ofd:${key}>${data}</ofd:${key}>`;
  };
  const values = ['InvoiceNo', 'IssueDate', 'TaxExclusiveTotalAmount', 'TaxTotalAmount', 'TaxInclusiveTotalAmount'].map(field).join('');
  const parties = ['Buyer', 'Seller'].map(role => `<ofd:${role}>${field(role + 'Name')}${field(role + 'TaxID')}</ofd:${role}>`).join('');
  const line = ['Item', 'Amount', 'TaxScheme', 'TaxAmount'].map(field).join('');
  if (source === 'tag') {
    await link('CustomTags', 'Tags/CustomTags.xml');
    zip.file('Doc_0/Tags/CustomTags.xml', `<ofd:CustomTags ${ns}><ofd:CustomTag TypeID="root"><ofd:FileLoc>Invoice.xml</ofd:FileLoc></ofd:CustomTag></ofd:CustomTags>`);
    zip.file('Doc_0/Tags/Invoice.xml', `<ofd:root ${ns}>${values}${parties}${line}</ofd:root>`);
  } else if (source === 'xml') {
    await link('Attachments', 'Attachs/Attachments.xml');
    zip.file('Doc_0/Attachs/Attachments.xml', `<ofd:Attachments ${ns}><ofd:Attachment ID="98" Format="xml"><ofd:FileLoc>original_invoice.xml</ofd:FileLoc></ofd:Attachment></ofd:Attachments>`);
    zip.file('Doc_0/Attachs/original_invoice.xml', `<eInvoice ${ns}>${values}${parties}<ofd:GoodsInfos><ofd:GoodsInfo>${line}</ofd:GoodsInfo></ofd:GoodsInfos></eInvoice>`);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
