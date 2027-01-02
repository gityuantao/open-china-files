import { isOfdError } from 'ofd2pdf-ts';

export interface Warning {
  readonly code: string;
  readonly message: string;
}

/** 引擎的提示是中文，这里换成访客能看懂、知道下一步怎么办的英文 */
export function explainError(error: unknown, fileName: string): string {
  if (!isOfdError(error)) return `${fileName} could not be read. It may be damaged. Try downloading it again.`;
  switch (error.code) {
    case 'INVALID_PACKAGE':
      // 整个压缩包带密码时，引擎报的也是「不是 ZIP」，真正的原因在 cause 里
      if (/encrypted/i.test(String(error.cause))) return `${fileName} is password protected. This page cannot open encrypted OFD files yet.`;
      return `${fileName} is not an OFD file, or it was cut off during download. Ask the sender for the original .ofd file.`;
    case 'ENCRYPTED_ENTRY':
      return `${fileName} is damaged or encrypted. Try downloading it again, or ask the sender for a new copy.`;
    default:
      return `${fileName} is missing parts that every OFD file needs. Try downloading it again, or ask the sender for a new copy.`;
  }
}

/** 页面内容读不出来时，引擎照样给一张空白页，只留下这条告警 */
export const hasLostPages = (warnings: readonly Warning[]) => warnings.some((w) => /^(页面内容文件无法读取|找不到第 \d+ 页|找不到模板页)/.test(w.message));

/** 批量页里几乎每份都会换字体，那句话用 typeface: false 省掉 */
export function explainWarnings(warnings: readonly Warning[], { typeface = true } = {}): string[] {
  const codes = new Set(warnings.map((w) => w.code));
  const notes: string[] = [];
  if (codes.has('FONT_FALLBACK')) {
    const missing = new Set(
      warnings.flatMap((w) => (w.code === 'FONT_FALLBACK' ? [...w.message.matchAll(/「(.)」字/gu)].map((m) => m[1]) : [])),
    );
    if (typeface) notes.push('Some fonts are not included in the file, so a similar typeface is used. The wording is unchanged.');
    if (missing.size) notes.push(`These characters could not be drawn in the PDF: ${[...missing].join(' ')}. They can still be copied as text.`);
  }
  if (hasLostPages(warnings)) notes.push('A page or its background is damaged, so that part is blank. Ask the sender for a new copy.');
  if (warnings.some((w) => /^文件里包含 \d+ 个文档/.test(w.message))) notes.push('The file holds more than one document. Only the first one is shown.');
  if (warnings.some((w) => /^有 \d+ 个印章/.test(w.message))) notes.push('A seal has no position in the file, so it is not drawn.');
  if (codes.has('UNSUPPORTED_IMAGE')) notes.push('One or more pictures use a format this page cannot draw. Their space is left blank.');
  if (codes.has('MISSING_FILE')) notes.push('The file refers to a part that is not inside it. Compare the result with the original if something looks incomplete.');
  return notes;
}
