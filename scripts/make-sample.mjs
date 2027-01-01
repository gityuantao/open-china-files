// 按 GB/T 33190-2016 手写的示例文件。公司、单号全部虚构，不含任何真实单据内容。
import { writeFileSync } from 'node:fs';
import { Encodings, Font } from '@pdf-lib/standard-fonts';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { makeCaj, sampleBookmarks, samplePages } from './caj-format.mjs';

const NS = 'xmlns:ofd="http://www.ofdspec.org/2016"';
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';
let id = 10;

// 英文数字按 Times 的真实字宽排，中文按一个字宽
const times = Font.load('Times-Roman');
const advance = (c) => {
  if (c.charCodeAt(0) > 255 || !Encodings.WinAnsi.canEncodeUnicodeCodePoint(c.charCodeAt(0))) return 1;
  return times.getWidthOfGlyph(Encodings.WinAnsi.encodeUnicodeCodePoint(c.charCodeAt(0)).name) / 1000;
};
const width = (s, size) => [...s].reduce((sum, c) => sum + advance(c) * size, 0);
function text(x, y, size, value, { center, font = 2, ...rest } = {}) {
  let left = center ? x - width(value, size) / 2 : x;
  // 中英文分开写，英文用 Times
  return value.match(/[\x20-\xff]+|[^\x20-\xff]+/g).map((part) => {
    const at = left;
    left += width(part, size);
    return run(at, y, size, part, { ...rest, font: /[\x20-\xff]/.test(part) ? 4 : font });
  }).join('');
}
function run(left, y, size, value, { font, color = '23 33 43' }) {
  const deltas = [...value].slice(0, -1).map((c) => +(advance(c) * size).toFixed(3)).join(' ');
  return `<ofd:TextObject ID="${id++}" Boundary="${left} ${y} ${width(value, size) + 4} ${size * 1.5}" Font="${font}" Size="${size}"><ofd:FillColor Value="${color}"/><ofd:TextCode X="0" Y="${size}"${deltas ? ` DeltaX="${deltas}"` : ''}>${value}</ofd:TextCode></ofd:TextObject>`;
}
const path = (x, y, w, h, data, { fill, stroke, line = 0.3 } = {}) =>
  `<ofd:PathObject ID="${id++}" Boundary="${x} ${y} ${w} ${h}" LineWidth="${line}" Stroke="${!!stroke}" Fill="${!!fill}">${fill ? `<ofd:FillColor Value="${fill}"/>` : ''}${stroke ? `<ofd:StrokeColor Value="${stroke}"/>` : ''}<ofd:AbbreviatedData>${data}</ofd:AbbreviatedData></ofd:PathObject>`;

const RED = '179 32 31';
const LINE = '130 145 158';
const rows = [
  ['品名 Item', '规格 Spec', '数量 Qty', '单价 Price', '金额 Amount'],
  ['竹制茶盘 Bamboo tray', '40 × 25 cm', '120', '¥46.00', '¥5,520.00'],
  ['青瓷茶杯 Celadon cup', '180 ml', '480', '¥18.50', '¥8,880.00'],
  ['棉麻桌布 Linen cloth', '140 × 200 cm', '60', '¥72.00', '¥4,320.00'],
];
const cols = [20, 75, 107, 129, 157, 190];
const top = 88;
const rowH = 11;
const bottom = top + rowH * rows.length;

const star = Array.from({ length: 10 }, (_, i) => {
  const r = i % 2 ? 2.7 : 7;
  const a = (Math.PI / 5) * i - Math.PI / 2;
  return `${i ? 'L' : 'M'} ${(20 + r * Math.cos(a)).toFixed(2)} ${(20 + r * Math.sin(a)).toFixed(2)}`;
}).join(' ');

const content = [
  text(105, 28, 8, '送货单', { center: true, font: 3 }),
  text(105, 41, 4.4, 'DELIVERY NOTE (SAMPLE)', { center: true }),
  text(20, 58, 4, '收货单位 Ship to：示例贸易有限公司 Example Trading Ltd'),
  text(20, 66, 4, '单号 No.：SAMPLE-0001'),
  text(20, 74, 4, '日期 Date：二〇二六年十二月三十一日'),
  path(20, top, 170, rowH, 'M 0 0 L 170 0 L 170 11 L 0 11 C', { fill: '233 237 240' }),
  ...rows.map((_, i) => i).concat(rows.length).map((i) => path(20, top + i * rowH, 170, 1, 'M 0 0 L 170 0', { stroke: LINE })),
  ...cols.map((x) => path(x, top, 1, bottom - top, `M 0 0 L 0 ${bottom - top}`, { stroke: LINE })),
  ...rows.flatMap((row, r) => row.map((cell, c) => text(cols[c] + 2, top + r * rowH + 2.8, 3.7, cell))),
  text(20, bottom + 7, 4.2, '合计 Total：⊗ 壹万捌仟柒佰贰拾圆整 ¥18,720.00'),
  text(20, bottom + 24, 4, '发货单位 From：虚构茶具厂 Fictional Teaware Works'),
  path(142, bottom + 12, 40, 40, 'M 39 20 A 19 19 0 0 1 1 20 A 19 19 0 0 1 39 20 C', { stroke: RED, line: 1 }),
  path(142, bottom + 12, 40, 40, `${star} C`, { fill: RED }),
  text(162, bottom + 18, 4, '示例专用', { center: true, color: RED, font: 3 }),
  text(162, bottom + 40, 4, '无效印章', { center: true, color: RED, font: 3 }),
  text(20, 250, 3.8, '本文件仅供演示，公司和金额均为虚构。'),
  text(20, 257, 3.8, 'For demonstration only. All names and amounts are made up.'),
].join('\n');

const files = {
  'OFD.xml': `<ofd:OFD ${NS} Version="1.1" DocType="OFD"><ofd:DocBody><ofd:DocInfo><ofd:DocID>0c0ffee0c0ffee0c0ffee0c0ffee0001</ofd:DocID><ofd:Title>Sample delivery note</ofd:Title><ofd:CreationDate>2026-12-31</ofd:CreationDate></ofd:DocInfo><ofd:DocRoot>Doc_0/Document.xml</ofd:DocRoot></ofd:DocBody></ofd:OFD>`,
  'Doc_0/Document.xml': `<ofd:Document ${NS}><ofd:CommonData><ofd:MaxUnitID>999</ofd:MaxUnitID><ofd:PageArea><ofd:PhysicalBox>0 0 210 297</ofd:PhysicalBox></ofd:PageArea><ofd:PublicRes>PublicRes.xml</ofd:PublicRes></ofd:CommonData><ofd:Pages><ofd:Page ID="1" BaseLoc="Pages/Page_0/Content.xml"/></ofd:Pages></ofd:Document>`,
  'Doc_0/PublicRes.xml': `<ofd:Res ${NS} BaseLoc="Res"><ofd:Fonts><ofd:Font ID="2" FontName="宋体" FamilyName="宋体"/><ofd:Font ID="3" FontName="黑体" FamilyName="黑体"/><ofd:Font ID="4" FontName="Times New Roman" FamilyName="Times New Roman"/></ofd:Fonts></ofd:Res>`,
  'Doc_0/Pages/Page_0/Content.xml': `<ofd:Page ${NS}><ofd:Area><ofd:PhysicalBox>0 0 210 297</ofd:PhysicalBox></ofd:Area><ofd:Content><ofd:Layer ID="5" Type="Body">\n${content}\n</ofd:Layer></ofd:Content></ofd:Page>`,
};
const zip = new JSZip();
for (const [name, xml] of Object.entries(files)) zip.file(name, HEAD + xml, { date: new Date('2026-12-31T00:00:00Z') });
writeFileSync(new URL('../src/sample/sample.ofd', import.meta.url), await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
writeFileSync(new URL('../src/sample/sample.caj', import.meta.url), makeCaj(samplePages, sampleBookmarks));

// ET 和 XLS 的内部结构相同（BIFF8）。WPS 存的文件会带上作者名，所以示例由这里生成
const day = (d) => ({ t: 'n', v: 46388 + d, z: 'yyyy"年"m"月"d"日"' }); // 46388 是 2027-01-01
const yuan = (v) => ({ t: 'n', v, z: '"¥"#,##0.00' });
const orders = [['竹制茶盘 Bamboo tray', 120, 46], ['青瓷茶杯 Celadon cup', 480, 18.5], ['棉麻桌布 Linen cloth', 60, 72]];
const packing = XLSX.utils.aoa_to_sheet([
  ['装箱单 Packing list (sample)'],
  ['单号 No.', '日期 Date', '品名 Item', '数量 Qty', '单价 Price', '金额 Amount'],
  ...orders.map(([item, qty, price], i) => [`000000000000000${i + 1}`, day(i * 7), item, qty, yuan(price), yuan(qty * price)]),
  ['合计 Total', null, null, orders.reduce((sum, [, qty]) => sum + qty, 0), null, yuan(orders.reduce((sum, [, qty, price]) => sum + qty * price, 0))],
]);
packing['!merges'] = ['A1:F1', 'A6:C6'].map(XLSX.utils.decode_range);
packing['!cols'] = [170, 130, 190, 80, 100, 110].map((wpx) => ({ wpx }));
const stock = XLSX.utils.aoa_to_sheet([
  ['仓库 Warehouse', '库存 Stock', '占比 Share'],
  ['示例一仓 Example A', 1260, { t: 'n', v: 0.7, z: '0%' }],
  ['示例二仓 Example B', 540, { t: 'n', v: 0.3, z: '0%' }],
]);
stock['!cols'] = [170, 110, 100].map((wpx) => ({ wpx }));
const workbook = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(workbook, packing, '装箱单');
XLSX.utils.book_append_sheet(workbook, stock, '库存');
writeFileSync(new URL('../src/sample/sample.et', import.meta.url), XLSX.write(workbook, { type: 'buffer', bookType: 'biff8' }));
