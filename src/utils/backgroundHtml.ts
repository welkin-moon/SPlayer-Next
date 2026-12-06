const STATIC_ELEMENTS = new Set(
  "article aside b blockquote br code dd div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img li main ol p pre section small span strong style sub sup table tbody td th thead tr ul".split(
    " ",
  ),
);
const STATIC_ATTRIBUTES = new Set(["alt", "class", "height", "id", "style", "width"]);

/**
 * 从惰性模板保留静态排版并移除导航与外部资源入口
 * @param source - 用户导入的 HTML 文本
 * @returns 用于不透明源沙盒的 HTML 文档
 */
export const buildBackgroundHtml = (source: string): string => {
  const template = document.createElement("template");
  template.innerHTML = source;
  for (const element of template.content.querySelectorAll("*")) {
    const tag = element.localName;
    if (!STATIC_ELEMENTS.has(tag) || element.namespaceURI !== "http://www.w3.org/1999/xhtml") {
      element.remove();
      continue;
    }
    for (const attr of [...element.attributes]) {
      if (
        !STATIC_ATTRIBUTES.has(attr.name) &&
        !(
          tag === "img" &&
          attr.name === "src" &&
          /^data:image\/(?:png|jpeg|webp|gif|bmp);base64,/i.test(attr.value)
        )
      ) {
        element.removeAttribute(attr.name);
      }
    }
  }
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}</style>${template.innerHTML}`;
};
