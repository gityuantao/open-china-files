// 汇总随网站一起分发的第三方代码许可证，构建前运行，输出 public/licenses.txt
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const pkgs = new Map();

function visit(name) {
  if (pkgs.has(name)) return;
  const dir = join(decodeURIComponent(root), 'node_modules', name);
  if (!existsSync(dir)) throw new Error(`missing dependency ${name}`);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const texts = readdirSync(dir)
    .filter((f) => /^(licen[cs]e|notice|copying)/i.test(f)) // 不匹配 FONT-NOTICES：那份字体包没有上线
    .map((f) => readFileSync(join(dir, f), 'utf8').trim());
  pkgs.set(name, { title: `${name} ${pkg.version} (${pkg.license ?? 'see below'})`, texts });
  Object.keys(pkg.dependencies ?? {}).forEach(visit);
}

visit('ofd2pdf-ts');
visit('caj2pdf-rust');
visit('xlsx');
const sections = [...pkgs.values()].map((p) => `${'='.repeat(72)}\n${p.title}\n${'='.repeat(72)}\n\n${p.texts.join('\n\n') || 'License text not included in the package.'}`);
const font = readFileSync(join(decodeURIComponent(root), 'public/LICENSE-NotoSerifCJK.txt'), 'utf8').trim();
sections.push(`${'='.repeat(72)}\nNoto Serif CJK SC, subset (SIL OFL 1.1)\nCopyright (c) 2017-2024 Adobe (http://www.adobe.com/)\n${'='.repeat(72)}\n\n${font}`);
writeFileSync(join(decodeURIComponent(root), 'public/licenses.txt'), `Third-party software used by Open China Files\n\n${sections.join('\n\n')}\n`);
console.log([...pkgs.values()].map((p) => `${p.title}${p.texts.length ? '' : '  <-- no license text'}`).join('\n'));
