import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * caj2pdf-rust 的两处改动：
 * 1. 去掉它自带的字体包（没有再分发许可，也有 58 MB）。
 * 2. Worker 改成内联：断网后还能开新的 Worker，而且 blob Worker 会继承页面的 CSP，连不了外网。
 */
function cajEngine(): Plugin {
  const original = 'new Worker(new URL("./internal/worker.mjs", import.meta.url), { type: "module" })';
  return {
    name: 'caj-engine',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer?.includes('caj2pdf-rust') && source.endsWith('/bundled-fonts.mjs')) return at('./src/caj-no-font-pack.js');
    },
    transform(code, id) {
      // 字体包的下载地址也不留
      if (id.endsWith('/caj2pdf-rust/internal/font-pack.mjs')) return code.replace(/"url": "[^"]+"/, '"url": ""');
      if (!/caj2pdf-rust\/browser\.mjs$/.test(id)) return;
      if (!code.includes(original)) this.error('caj2pdf-rust 的 Worker 写法变了，升级后要重新核对');
      return `import CajWorker from './internal/worker.mjs?worker&inline';\n${code.replace(original, 'new CajWorker()')}`;
    },
  };
}

/** 读 ET 时 SheetJS 的两处毛病，直接改源码。升级后写法变了会停下来 */
function etEngine(): Plugin {
  const changes = [
    // 它去掉新函数名前的 _xlfn.，写进 XLSX 后 Excel 就认不出 XLOOKUP 这类函数，所以留着
    ['if(name && name.slice(0,6) == "_xlfn." && !opts.xlfn) name = name.slice(6);', ''],
    // 批注多读了几个字节，末尾带乱码，按记录里写明的字数截断
    ['if(texts.length !== cchText && texts.length !== cchText*2) {', 'texts = texts.slice(0, cchText);\n\tif(texts.length !== cchText) {'],
  ];
  return {
    name: 'et-engine',
    enforce: 'pre',
    transform(code, id) {
      if (!/\/xlsx\/xlsx\.mjs$/.test(id)) return;
      return changes.reduce((text, [from, to]) => {
        if (!text.includes(from)) this.error(`SheetJS 的写法变了，升级后要重新核对：${from}`);
        return text.replace(from, to);
      }, code);
    },
  };
}

export default defineConfig({
  // 相对路径：GitHub Pages 子目录和以后的独立域名都能直接用
  base: './',
  plugins: [cajEngine()],
  worker: { format: 'es', plugins: () => [cajEngine(), etEngine()] },
  optimizeDeps: { exclude: ['caj2pdf-rust', 'xlsx'] },
  resolve: { alias: [{ find: /^pdf-lib$/, replacement: at('./src/pdf-lib-interop.js') }] },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    rollupOptions: { input: { home: at('./index.html'), caj: at('./caj-to-pdf/index.html'), et: at('./et-to-xlsx/index.html'), privacy: at('./privacy/index.html') } },
  },
});
