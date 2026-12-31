// ofd2pdf-ts 的浏览器产物用 default 导入 pdf-lib，而 pdf-lib 的 ESM 入口没有 default。
export * from '../node_modules/pdf-lib/es/index.js';
export * as default from '../node_modules/pdf-lib/es/index.js';
