const XLINK = 'http://www.w3.org/1999/xlink';
const FORBIDDEN = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'animate', 'set', 'a']);

/**
 * 打开的文件来自陌生人，渲染结果插进页面前去掉一切能执行脚本或联网的内容。
 * 页面的 CSP 是第二道防线。
 */
export function toSafeSvg(markup: string, fallbackFamily: string): SVGSVGElement {
  const parsed = new DOMParser().parseFromString(markup, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root.localName !== 'svg') throw new Error('Renderer returned an invalid page');

  for (const node of [root, ...root.querySelectorAll('*')]) {
    if (FORBIDDEN.has(node.localName.toLowerCase())) {
      node.remove();
      continue;
    }
    for (const attr of [...node.attributes]) {
      if (/^on/i.test(attr.localName)) node.removeAttributeNode(attr);
      if (attr.localName === 'href' && !/^(#|data:image\/)/i.test(attr.value.trim())) {
        node.removeAttributeNS(attr.namespaceURI === XLINK ? XLINK : null, 'href');
      }
    }
    // 国外的电脑多半没有中文字体，缺字时用站内字体
    const family = node.getAttribute('font-family');
    if (family) node.setAttribute('font-family', `${family}, '${fallbackFamily}'`);
  }
  return document.importNode(root, true) as unknown as SVGSVGElement;
}
