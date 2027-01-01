// 在 Worker 里读 ET、写 XLSX 和 CSV，大表格不会卡住页面。一个文件开一个 Worker，表格留在这里，页面按需来取。
import * as XLSX from 'xlsx';
import * as codepages from 'xlsx/dist/cpexcel.full.mjs';
import { inspectBook, sniff, type Losses } from './et-format';

XLSX.set_cptable(codepages);

export interface SheetInfo { name: string; hidden: boolean; rows: number; cols: number; hiddenRowsOrCols: boolean }
export interface BookInfo { sheets: SheetInfo[]; losses: Losses; alreadyXlsx: boolean }
/** kind 决定对齐：n 靠右，b、e 居中，s 靠左 */
export interface CellView { c: number; text: string; kind: string; colSpan: number; rowSpan: number }
export interface RowView { r: number; hidden: boolean; cells: CellView[] }
export interface RowsView { rows: RowView[]; cols: { c: number; width: number; hidden: boolean }[]; total: number }
export type Request =
  | { id: number; type: 'open'; data: ArrayBuffer }
  | { id: number; type: 'rows'; sheet: number; from: number; count: number }
  | { id: number; type: 'xlsx' }
  | { id: number; type: 'csv'; sheet: number };

/** 页面上最多画这么多列，ET 格式自己的上限也是 256 */
const MAX_COLUMNS = 256;

let original: Uint8Array;
let book: XLSX.WorkBook;
let info: BookInfo;
const ranges: XLSX.Range[] = [];

/** 空白但有格式的格子不算，否则很多文件会宽到 IV 列 */
function usedRange(sheet: XLSX.WorkSheet): XLSX.Range | undefined {
  let range: XLSX.Range | undefined;
  const include = (r: number, c: number) => {
    if (!range) range = { s: { r, c }, e: { r, c } };
    range.s.r = Math.min(range.s.r, r); range.s.c = Math.min(range.s.c, c);
    range.e.r = Math.max(range.e.r, r); range.e.c = Math.max(range.e.c, c);
  };
  sheet['!data']!.forEach((row, r) => row?.forEach((cell, c) => { if (cell && cell.t !== 'z') include(r, c); }));
  for (const { s, e } of sheet['!merges'] ?? []) {
    const cell = sheet['!data']![s.r]?.[s.c];
    if (cell && cell.t !== 'z') include(e.r, e.c);
  }
  return range;
}

/**
 * 这些编号的写法随系统语言变，WPS 存 ET 时只写编号、不写内容。按中文 Windows 的定义补上，
 * 否则 2027年1月1日 会变成 46388。来源：ECMA-376 第 1 部分 18.8.30 的 zh-cn 表。
 */
const YEAR_MONTH = 'yyyy"年"m"月"', MONTH_DAY = 'm"月"d"日"', CLOCK = 'h"时"mm"分"', CLOCK_SECONDS = 'h"时"mm"分"ss"秒"';
const CHINESE_FORMATS: Record<number, string> = {
  27: YEAR_MONTH, 28: MONTH_DAY, 29: MONTH_DAY, 30: 'm-d-yy', 31: 'yyyy"年"m"月"d"日"', 32: CLOCK, 33: CLOCK_SECONDS,
  34: `AM/PM${CLOCK}`, 35: `AM/PM${CLOCK_SECONDS}`, 36: YEAR_MONTH,
  37: '#,##0;-#,##0', 38: '#,##0;[Red]-#,##0', 39: '#,##0.00;-#,##0.00', 40: '#,##0.00;[Red]-#,##0.00',
  50: YEAR_MONTH, 51: MONTH_DAY, 52: YEAR_MONTH, 53: MONTH_DAY, 54: MONTH_DAY, 55: `AM/PM${CLOCK}`, 56: `AM/PM${CLOCK_SECONDS}`, 57: YEAR_MONTH, 58: MONTH_DAY,
};

/** 系统默认的短日期在美国和欧洲的写法相反，显示时统一成年-月-日 */
const CLEAR_DATES: Record<string, string> = { 'm/d/yy': 'yyyy-mm-dd', 'm/d/yy h:mm': 'yyyy-mm-dd h:mm', 'm-d-yy': 'yyyy-mm-dd' };

/** 和 WPS 里看到的一样；没设格式的数字给出全部位数，不缩成 1.23E+11 */
function display(cell: XLSX.CellObject): string {
  if (cell.t === 'n') {
    // 中文大写数字（DBNum）不会画，SheetJS 会错写成 $1234，所以退回普通数字
    const plain = String(cell.z ?? 'General').replace(/\[DBNum\d\]|\[\$-[^\]]*\]/gi, '');
    if (plain === 'General') return String(cell.v);
    if (plain !== cell.z || CLEAR_DATES[plain]) return XLSX.SSF.format(CLEAR_DATES[plain] ?? plain, cell.v, { date1904: book.Workbook?.WBProps?.date1904 });
  }
  if (cell.t === 'e') return cell.w ?? XLSX.utils.format_cell(cell);
  return cell.w ?? String(cell.v ?? '');
}

function open(data: ArrayBuffer): BookInfo {
  original = new Uint8Array(data);
  const kind = sniff(original);
  XLSX.SSF.load_table(CHINESE_FORMATS);
  book = XLSX.read(original, { type: 'array', dense: true, cellNF: true, cellStyles: true });
  const charts = book.SheetNames.filter((name) => (book.Sheets[name]['!type'] as string | undefined) === 'chart');
  const usable = book.SheetNames.filter((name) => !book.Sheets[name]['!type'] || book.Sheets[name]['!type'] === 'sheet');
  if (!usable.length) throw new Error('no worksheets');
  const visibility = new Map(book.SheetNames.map((name, i) => [name, book.Workbook?.Sheets?.[i]?.Hidden ?? 0]));
  for (const name of usable) {
    const range = usedRange(book.Sheets[name]);
    ranges.push(range ?? { s: { r: 0, c: 0 }, e: { r: -1, c: -1 } });
  }
  const losses = kind === 'biff' ? inspectBook(original) : { charts: 0, pictures: 0, conditional: false, lists: false, pivots: false, macros: false };
  losses.charts += charts.length;
  book.SheetNames = usable;
  if (book.Workbook?.Sheets) book.Workbook.Sheets = usable.map((name) => ({ name, Hidden: visibility.get(name) as 0 | 1 | 2 }));
  info = {
    alreadyXlsx: kind === 'zip',
    losses,
    sheets: usable.map((name, i) => {
      const sheet = book.Sheets[name];
      return {
        name,
        hidden: !!visibility.get(name),
        rows: ranges[i].e.r + 1,
        cols: ranges[i].e.c + 1,
        hiddenRowsOrCols: [...(sheet['!rows'] ?? []), ...(sheet['!cols'] ?? [])].some((x) => x?.hidden),
      };
    }),
  };
  return info;
}

function rows(index: number, from: number, count: number): RowsView {
  const sheet = book.Sheets[book.SheetNames[index]];
  const last = ranges[index].e;
  const e = { r: last.r, c: Math.min(last.c, MAX_COLUMNS - 1) };
  const spans = new Map<string, XLSX.Range>();
  const covered = new Set<string>();
  const to = Math.min(e.r + 1, from + count);
  for (const merge of sheet['!merges'] ?? []) {
    // 合并区跨过本段开头时，在本段第一行接着画
    const top = Math.max(merge.s.r, from);
    if (top >= to || merge.e.r < from) continue;
    spans.set(`${top},${merge.s.c}`, merge);
    for (let r = top; r <= Math.min(merge.e.r, to - 1); r++) for (let c = merge.s.c; c <= Math.min(merge.e.c, e.c); c++) covered.add(`${r},${c}`);
  }
  const out: RowView[] = [];
  for (let r = from; r < to; r++) {
    const cells: CellView[] = [];
    for (let c = 0; c <= e.c; c++) {
      const span = spans.get(`${r},${c}`);
      if (!span && covered.has(`${r},${c}`)) continue;
      const cell = span && r !== span.s.r ? undefined : sheet['!data']![r]?.[c];
      cells.push({
        c, text: cell ? display(cell) : '', kind: cell?.t ?? 'z',
        colSpan: span ? Math.min(span.e.c, e.c) - c + 1 : 1,
        rowSpan: span ? Math.min(span.e.r, to - 1) - r + 1 : 1,
      });
    }
    out.push({ r, hidden: !!sheet['!rows']?.[r]?.hidden, cells });
  }
  // 数字和日期不折行，折开容易看错
  const needed: number[] = [];
  for (const row of out) for (const cell of row.cells) {
    if (cell.kind === 'n' && cell.colSpan === 1) needed[cell.c] = Math.max(needed[cell.c] ?? 0, 18 + [...cell.text].reduce((sum, char) => sum + (char > '\u2e80' ? 14.5 : 8.5), 0));
  }
  const cols = Array.from({ length: e.c + 1 }, (_, c) => {
    const col = sheet['!cols']?.[c];
    return { c, width: Math.round(Math.min(480, Math.max(40, (col?.wpx || 72) * 1.15, needed[c] ?? 0))), hidden: !!col?.hidden };
  });
  return { rows: out, cols, total: e.r + 1 };
}

/** 把公式里引号以外的部分交给 change */
const outsideQuotes = (formula: string, change: (part: string) => string) =>
  formula.split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/).map((part, i) => i % 2 ? part : change(part)).join('');

/**
 * ET 只到 IV 列，TAX2010 这样的名称没有问题；XLSX 到 XFD 列，它就成了一个格子，Excel 会说文件损坏。
 * 和 Excel 升级老文件时一样，前面加下划线。
 */
const renamed = (name: string) => /^[A-Z]{2,3}\d+$/i.test(name) && XLSX.utils.decode_col(name.replace(/\d+/, '').toUpperCase()) < 16384 ? `_${name}` : name;
const beyondIV = (token: string) => XLSX.utils.decode_col(token.replace(/\d+/, '').toUpperCase()) > 255;

/** 老文件里常有宏病毒或坏程序留下的乱码名称，写进 XLSX 会让整份文件打不开 */
const validName = (name: string) => name.startsWith('_xlnm.') || (name.length < 256 && !/^[A-Z]{1,3}\d+$/i.test(name) && /^[\p{L}_\\][\p{L}\p{M}\p{N}_.\\?]*$/u.test(name));

/** ET 最多 65536 行、256 列，整列写成 A1:A65536。XLSX 的行列更多，要写回 A:A，打印标题也只认这种写法 */
const forXlsx = (formula: string) => outsideQuotes(formula, (part) => part
  // 2007 年就有的函数在 XLSX 里不带前缀，更新的才带
  .replace(/_xlfn\.(?=(?:SUMIFS|COUNTIFS|AVERAGEIFS?|IFERROR|CUBE[A-Z]+)\()/g, '')
  .replace(/(?<![\p{L}\p{N}_.$\\])[A-Z]{2,3}\d+(?![\p{L}\p{N}_.(!\\])/giu, (token) => beyondIV(token) ? renamed(token) : token)
  .replace(/(\$?[A-Z]{1,2})\$?1:(\$?[A-Z]{1,2})\$?65536\b/g, '$1:$2')
  .replace(/\$?\bA(\$?\d+):\$?IV(\$?\d+)\b/g, '$1:$2'));

/** 引用别的工作簿的公式带不过去：新文件里没有那份链接，留着会让 Excel 提示文件损坏 */
function usable(formula: string) {
  let good = true;
  formula.split(/"(?:[^"]|"")*"/).forEach((part) => { if (/\[|SHEETJSERR|undefined/.test(part)) good = false; });
  return good;
}

/** SheetJS 读出来的东西里，有几样原样写进 XLSX 会不合规范 */
function tidy() {
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    const data = sheet['!data']!;
    // 空表的范围有时是倒着的，写的时候会报错
    const ref = sheet['!ref'] && XLSX.utils.decode_range(sheet['!ref']);
    if (ref && (ref.s.r > ref.e.r || ref.s.c > ref.e.c)) delete sheet['!ref'];
    // 写的时候遇到整行空白会报错
    if (sheet['!ref']) for (let r = XLSX.utils.decode_range(sheet['!ref']).e.r; r >= 0; r--) data[r] ??= [];
    for (const row of data) for (const cell of row ?? []) {
      if (!cell?.f) continue;
      if (usable(cell.f)) cell.f = forXlsx(cell.f);
      else { delete cell.f; delete cell.F; }
    }
    // 它会多写一个规范里没有的 level 属性
    for (const col of sheet['!cols'] ?? []) delete col?.level;
  }
  const workbook = book.Workbook!;
  // 名称可以直接等于一个数字，这时 Ref 不是文字
  const seen = new Set<string>();
  workbook.Names = (workbook.Names ?? [])
    .map((name) => ({ ...name, Name: renamed(name.Name), Ref: forXlsx(String(name.Ref ?? '')) }))
    .filter(({ Name, Ref, Sheet }) => {
      const key = `${Sheet ?? ''}!${Name.toLowerCase()}`;
      if (!Ref || !usable(Ref) || !validName(Name) || Name.startsWith('_xlfn.') || seen.has(key)) return false;
      return seen.add(key);
    });
  // 补上的编号在别的语言里意思不同，去掉后会按完整写法存进 XLSX
  for (const id of Object.keys(CHINESE_FORMATS)) delete (book as { SSF?: Record<string, string> }).SSF?.[id];
  // 文档属性只带看得懂的几项；没填过的日期读出来是 1899 年
  const kept = ['Title', 'Subject', 'Author', 'Keywords', 'Comments', 'CreatedDate'];
  book.Props = Object.fromEntries(Object.entries(book.Props ?? {}).filter(([key, value]) =>
    kept.includes(key) && value && (key !== 'CreatedDate' || Math.abs(new Date(value as string).getFullYear() - 2040) < 60)));
  delete (book as { Custprops?: object }).Custprops;
}

function toXlsx(): Uint8Array {
  if (info.alreadyXlsx) return original;
  tidy();
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }));
}

const quote = (text: string) => /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

function toCsv(index: number): string {
  const sheet = book.Sheets[book.SheetNames[index]];
  const { e } = ranges[index];
  const lines = Array.from({ length: e.r + 1 }, (_, r) => Array.from({ length: e.c + 1 }, (_, c) => {
    const cell = sheet['!data']![r]?.[c];
    return cell ? quote(display(cell)) : '';
  }));
  // 合并区里被盖住的格子可能还存着旧内容，WPS 里看不到，也不导出
  for (const { s, e: end } of sheet['!merges'] ?? []) {
    for (let r = s.r; r <= Math.min(end.r, e.r); r++) for (let c = s.c; c <= Math.min(end.c, e.c); c++) if (r !== s.r || c !== s.c) lines[r][c] = '';
  }
  // 开头的 BOM 让 Excel 认出中文
  return `\ufeff${lines.map((line) => line.join(',')).join('\r\n')}\r\n`;
}

addEventListener('message', ({ data: request }: MessageEvent<Request>) => {
  try {
    const result = request.type === 'open' ? open(request.data)
      : request.type === 'rows' ? rows(request.sheet, request.from, request.count)
      : request.type === 'xlsx' ? toXlsx()
      : toCsv(request.sheet);
    postMessage({ id: request.id, result });
  } catch (error) {
    postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
});
