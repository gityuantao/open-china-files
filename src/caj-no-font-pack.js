// 替换 caj2pdf-rust 的 bundled-fonts.mjs。它自带的字体包含中易宋体和华光字体，没有再分发许可，不能上线。
// 我们总是自己传字体（src/caj.ts），正常不会走到这里。
export async function loadFontPack() {
  throw new Error('no bundled fonts on this site');
}
