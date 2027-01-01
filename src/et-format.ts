import { CFB } from 'xlsx';

export interface Losses { charts: number; pictures: number; conditional: boolean; lists: boolean; pivots: boolean; macros: boolean }

const streams = (bytes: Uint8Array) => {
  const file = CFB.read(bytes, { type: 'array' });
  return (name: string) => file.FileIndex.find((entry: { name: string }) => entry.name.toLowerCase() === name.toLowerCase());
};

/** SheetJS 什么都肯读，连网页和纯文本都当表格，所以先看清是什么文件。抛出的短码由页面翻成说明 */
export function sniff(bytes: Uint8Array): 'biff' | 'zip' {
  const starts = (...magic: number[]) => magic.every((byte, i) => bytes[i] === byte);
  if (starts(0x50, 0x4b, 3, 4)) {
    const names = new TextDecoder('latin1').decode(bytes);
    if (names.includes('xl/workbook.')) return 'zip';
    throw new Error(names.includes('word/document.') || names.includes('ppt/presentation.') ? 'OTHER_WPS' : 'NOT_ET');
  }
  if (!starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) throw new Error('NOT_ET');
  const find = streams(bytes);
  if (find('EncryptedPackage')) throw new Error('password-protected');
  if (find('Workbook') || find('Book')) return 'biff';
  throw new Error(find('WordDocument') || find('PowerPoint Document') ? 'OTHER_WPS' : 'NOT_ET');
}

/** 逐条走一遍工作簿记录，数出带不过去的东西 */
export function inspectBook(bytes: Uint8Array): Losses {
  const find = streams(bytes);
  const content = (find('Workbook') ?? find('Book'))!.content as unknown as ArrayLike<number>;
  const u16 = (at: number) => content[at] | (content[at + 1] << 8);
  const found: Losses = { charts: 0, pictures: 0, conditional: false, lists: false, pivots: false, macros: !!find('_VBA_PROJECT') };
  for (let at = 0; at + 4 <= content.length;) {
    const type = u16(at);
    const length = u16(at + 2);
    // OBJ 记录开头是 ftCmo，第三个数是对象类型
    if (type === 0x5d && u16(at + 4) === 0x15) {
      const object = u16(at + 8);
      if (object === 5) found.charts++;
      if (object === 8) found.pictures++;
    }
    if (type === 0x1b0 || type === 0x879) found.conditional = true;
    if (type === 0x1be) found.lists = true;
    if (type === 0xb0) found.pivots = true;
    at += 4 + length;
  }
  return found;
}
