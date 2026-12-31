// 自造 CAJ、KDH 文件，页面内容虚构。结构参考 caj2pdf-rust 的说明和测试（MIT）。
const bytes = (text) => new TextEncoder().encode(text);
const concat = (parts) => Uint8Array.from(Buffer.concat(parts));

function pageObjects(pages, filler = 0) {
  const objects = new Map();
  const kids = pages.map((_, i) => `${10 + i * 2} 0 R`).join(' ');
  pages.forEach((lines, i) => {
    const draw = lines.map(([size, x, y, text]) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET`).join('\n');
    objects.set(10 + i * 2, bytes(`<< /Type /Page /Parent 5 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >> >> >> /Contents ${11 + i * 2} 0 R >>`));
    objects.set(11 + i * 2, bytes(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
  });
  objects.set(5, bytes(`<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`));
  // 测大文件用：一个没人引用的大数据流
  if (filler) objects.set(900, concat([bytes(`<< /Length ${filler} >>\nstream\n`), new Uint8Array(filler).fill(65), bytes('\nendstream')]));
  return objects;
}
const wrap = ([number, body]) => concat([bytes(`${number} 0 obj\n`), body, bytes('\nendobj\n')]);

export function makeCaj(pages, bookmarks, filler) {
  const body = concat([...pageObjects(pages, filler)].map(wrap));
  const table = 0x114 + bookmarks.length * 308;
  const start = table + pages.length * 12;
  const head = new Uint8Array(start);
  const view = new DataView(head.buffer);
  head.set(bytes('CAJ\0'));
  head.set([1, 0, 2, 0], 4);
  view.setUint32(0x10, pages.length, true);
  view.setUint32(0x14, table, true);
  view.setUint32(0x110, bookmarks.length, true);
  bookmarks.forEach(([title, page], i) => {
    const at = 0x114 + i * 308;
    head.set(bytes(title), at);
    head.set(bytes(String(page)), at + 280);
    view.setUint32(at + 304, 1, true);
  });
  pages.forEach((_, i) => {
    const row = table + i * 12;
    view.setUint32(row, i ? start + body.length : start, true);
    view.setUint32(row + 4, i ? 0 : body.length, true);
    view.setUint32(row + 8, 10 + i * 2, true);
  });
  return concat([head, body]);
}

export function makePdf(pages) {
  const parts = [bytes('%PDF-1.4\n')];
  const offsets = new Map();
  let length = parts[0].length;
  for (const entry of [[1, bytes('<< /Type /Catalog /Pages 5 0 R >>')], ...pageObjects(pages)]) {
    offsets.set(entry[0], length);
    const part = wrap(entry);
    parts.push(part);
    length += part.length;
  }
  const rows = [...offsets].map(([n, at]) => `${n} 1\n${String(at).padStart(10, '0')} 00000 n \n`).join('');
  parts.push(bytes(`xref\n0 1\n0000000000 65535 f \n${rows}trailer\n<< /Size ${Math.max(...offsets.keys()) + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return concat(parts);
}

export function makeKdh(pages) {
  const pdf = makePdf(pages);
  const key = bytes('FZHMEI');
  const head = new Uint8Array(254);
  head.set(bytes('KDH 2.00 Copyright(C) 2000 CAJCD'));
  head.set([0, 0, 2, 0], 0x28);
  return concat([head, pdf.map((byte, i) => byte ^ key[i % key.length])]);
}

export const samplePages = [
  [[20, 72, 740, 'How Tea Travelled: A Sample Paper'], [12, 72, 712, 'A made-up article for testing CAJ to PDF conversion'], [12, 72, 670, 'Abstract. This text was written for a demonstration. It is not a real'], [12, 72, 654, 'publication, and the author does not exist.']],
  [[16, 72, 740, '1  Introduction'], [12, 72, 710, 'If you can read, search and copy this line, the conversion worked.']],
  [[16, 72, 740, '2  Conclusion'], [12, 72, 710, 'The three bookmarks in the side panel of your PDF reader come from the CAJ file.']],
];
export const sampleBookmarks = [['Abstract', 1], ['1 Introduction', 2], ['2 Conclusion', 3]];
