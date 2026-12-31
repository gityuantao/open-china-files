import { isOfdError } from 'ofd2pdf-ts';

export interface Warning {
  readonly code: string;
  readonly message: string;
}

/** 引擎的提示是中文，这里换成访客能看懂、知道下一步怎么办的英文 */
export function explainError(error: unknown, fileName: string): string {
  if (!isOfdError(error)) return `Something went wrong while reading ${fileName}. The file may be damaged. Try downloading it again.`;
  switch (error.code) {
    case 'INVALID_PACKAGE':
      return `${fileName} is not an OFD file, or it was cut off during download. Ask the sender for the original .ofd file.`;
    case 'ENCRYPTED_ENTRY':
      return `${fileName} is password protected. This page cannot open encrypted OFD files yet.`;
    default:
      return `${fileName} is missing parts that every OFD file needs. Try downloading it again, or ask the sender for a new copy.`;
  }
}

export function explainWarnings(warnings: readonly Warning[]): string[] {
  const codes = new Set(warnings.map((w) => w.code));
  const notes: string[] = [];
  if (codes.has('FONT_FALLBACK')) {
    const missing = new Set(
      warnings.flatMap((w) => (w.code === 'FONT_FALLBACK' ? [...w.message.matchAll(/「(.)」字/gu)].map((m) => m[1]) : [])),
    );
    notes.push('Some fonts are not included in the file, so a similar typeface is used. The wording is unchanged.');
    if (missing.size) notes.push(`These characters could not be drawn in the PDF: ${[...missing].join(' ')}. They can still be copied as text.`);
  }
  if (codes.has('UNSUPPORTED_IMAGE')) notes.push('One or more pictures use a format this page cannot draw. Their space is left blank.');
  if (codes.has('MISSING_FILE')) notes.push('The file refers to a part that is not inside it. Compare the result with the original if something looks incomplete.');
  return notes;
}
