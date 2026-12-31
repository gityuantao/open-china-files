import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // 相对路径：GitHub Pages 子目录和以后的独立域名都能直接用
  base: './',
  resolve: { alias: [{ find: /^pdf-lib$/, replacement: at('./src/pdf-lib-interop.js') }] },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    rollupOptions: { input: { home: at('./index.html'), privacy: at('./privacy/index.html') } },
  },
});
