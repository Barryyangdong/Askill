/**
 * 分享截图：把当前看板（或信息流）渲染成一张 PNG 下载。只用浏览器原生能力，没有新依赖：
 * 把 DOM 克隆一份、把算出来的样式写成行内样式，放进 SVG 的 foreignObject，再把 SVG 画到 canvas 上导出。
 * - 图表：ECharts 的 canvas 在克隆里换成同一张画布导出的图片（canvas.toDataURL）。
 * - 🔴 截图里一律遮掉自己的持仓金额、股数和浮动盈亏，不管隐私模式开没开（见 SENSITIVE_SELECTORS）。
 *   新面板里凡是自己的金额、股数、成本、盈亏，元素上加 data-private，截图就会遮。
 * - 图下方打一行：「短线王 · 盯盘 · 模版名 · 日期 时间」。
 * - 编辑态的把手、联动下拉这类操作件不进截图（data-capture-skip）。
 * 纯逻辑（遮哪些、文件名、落款、缩放）在上半部分，有单测；碰 DOM 的在下半部分，只在浏览器里跑。
 */
export const CAPTURE_MASK = "••••";
export const CAPTURE_BRAND = "短线王";
/** 截图里要遮的元素：显式标了私密的，和行情池「持仓」表里的浮动盈亏（现价 ÷ 盈亏能反推成本价） */
export const SENSITIVE_SELECTORS = ["[data-private]", "[data-sensitive]", "table[aria-label=\"持仓\"] [data-col=\"pnl\"]"];
export const CAPTURE_SKIP_SELECTOR = "[data-capture-skip]";
/** canvas 的面积上限（像素）：超过就降低倍率，免得浏览器画不出来 */
export const CANVAS_AREA_MAX = 24_000_000;
export const STAMP_HEIGHT = 36;

interface MaskRoot { querySelectorAll(selector: string): ArrayLike<{ textContent: string | null; removeAttribute?(name: string): void; setAttribute?(name: string, value: string): void }> }

/** 把克隆出来的那棵树里要遮的元素换成 ••••；返回遮了几处 */
export function maskSensitive(root: MaskRoot, selectors: readonly string[] = SENSITIVE_SELECTORS): number {
  let n = 0;
  for (const el of Array.from(root.querySelectorAll(selectors.join(",")))) {
    if (el.textContent === CAPTURE_MASK) continue;
    el.textContent = CAPTURE_MASK;
    el.removeAttribute?.("title");
    el.setAttribute?.("data-masked", "true");
    n++;
  }
  return n;
}

const two = (n: number) => String(n).padStart(2, "0");
/** 落款用的北京时间 */
export function stampTime(now: Date): { day: string; clock: string } {
  const t = new Date(now.getTime() + 8 * 3600_000);
  return { day: t.toISOString().slice(0, 10), clock: `${two(t.getUTCHours())}:${two(t.getUTCMinutes())}` };
}
/** 图下方那一行字 */
export function stampText(now: Date, parts: readonly (string | null | undefined)[] = []): string {
  const { day, clock } = stampTime(now);
  return [CAPTURE_BRAND, ...parts.map(p => p?.trim()).filter(Boolean), `${day} ${clock}`].join(" · ");
}
export function captureFileName(now: Date, form = "盯盘"): string {
  const { day, clock } = stampTime(now);
  return `${CAPTURE_BRAND}-${form}-${day.replace(/-/g, "")}-${clock.replace(":", "")}.png`;
}
/** 导出倍率：按屏幕像素比，但整张图不超过面积上限，最低 1 倍以下也允许（很长的看板） */
export function captureScale(width: number, height: number, dpr: number, max = CANVAS_AREA_MAX): number {
  const want = Math.min(3, Math.max(1, dpr || 1));
  const area = Math.max(1, width * height);
  return Math.min(want, Math.sqrt(max / area));
}

// ---------------------------------------------------------------- 以下只在浏览器里跑

const SKIP_PROPS = /^(?:-webkit-(?!line-clamp|box-orient|text-fill|text-stroke|background-clip|mask)|transition|animation|cursor|pointer-events|will-change|user-select)/;

/** 会继承的属性一律写上：值碰巧等于浏览器默认、而父元素改过时，不写就会跟着父元素走 */
const INHERITED = new Set(["color", "font-family", "font-size", "font-weight", "font-style", "font-variant-numeric", "font-feature-settings", "line-height", "letter-spacing",
  "text-align", "text-indent", "text-transform", "white-space", "word-break", "overflow-wrap", "visibility", "list-style-type", "border-collapse", "border-spacing", "direction", "fill", "stroke"]);

/** 边框、轮廓的宽度一律写上：样式是 solid 而宽度算出来是 0 时，和沙盒里「样式 none、宽度 0」的默认值相等，不写就会按默认的 medium（3px）画出一圈边框 */
const ALWAYS = /^(?:border-(?:top|right|bottom|left)-width|outline-width|column-rule-width|box-sizing)$/;

function inlineStyles(source: Element, target: Element, defaults: Map<string, CSSStyleDeclaration>, sandbox: Document): void {
  if (!(source instanceof HTMLElement || source instanceof SVGElement) || !(target instanceof HTMLElement || target instanceof SVGElement)) return;
  const tag = source.tagName;
  let base = defaults.get(tag);
  if (!base) {
    const probe = sandbox.createElementNS(source.namespaceURI ?? "http://www.w3.org/1999/xhtml", source.localName);
    sandbox.body.appendChild(probe);
    base = sandbox.defaultView!.getComputedStyle(probe);
    // 快照下来（probe 留在沙盒里，取值是活的）
    defaults.set(tag, base);
  }
  const cs = getComputedStyle(source);
  let text = "";
  for (let i = 0; i < cs.length; i++) {
    const prop = cs[i]!;
    if (SKIP_PROPS.test(prop)) continue;
    const value = cs.getPropertyValue(prop);
    if (value && (INHERITED.has(prop) || ALWAYS.test(prop) || value !== base.getPropertyValue(prop))) text += `${prop}:${value};`;
  }
  // 滚动的容器在截图里只画可见的那一段
  target.setAttribute("style", `${text}animation:none;transition:none;`);
}

function pseudoRules(source: Element, id: string): string {
  let out = "";
  for (const which of ["::before", "::after"] as const) {
    const cs = getComputedStyle(source, which);
    const content = cs.getPropertyValue("content");
    if (!content || content === "none" || content === "normal") continue;
    let text = "";
    for (let i = 0; i < cs.length; i++) {
      const prop = cs[i]!;
      if (SKIP_PROPS.test(prop)) continue;
      const value = cs.getPropertyValue(prop);
      if (value) text += `${prop}:${value};`;
    }
    out += `[data-cap="${id}"]${which}{${text}}`;
  }
  return out;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("读不了"));
    reader.readAsDataURL(blob);
  });
}

/** 页面用到的网页字体（@font-face）转成内嵌的：SVG 当图片画时不会去取外部文件 */
async function embeddedFonts(used: Set<string>): Promise<string> {
  const rules: CSSFontFaceRule[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    let list: CSSRuleList;
    try { list = sheet.cssRules; } catch { continue; }
    for (const rule of Array.from(list)) if (rule instanceof CSSFontFaceRule) rules.push(rule);
  }
  const out: string[] = [];
  await Promise.all(rules.map(async rule => {
    const family = rule.style.getPropertyValue("font-family").replace(/["']/g, "").trim();
    if (!used.has(family.toLowerCase())) return;
    const src = rule.style.getPropertyValue("src");
    const m = /url\((["']?)([^"')]+)\1\)/.exec(src);
    if (!m || m[2]!.startsWith("data:")) { out.push(rule.cssText); return; }
    try {
      const base = rule.parentStyleSheet?.href ?? location.href;
      // 只取本页同源的字体文件：截图不往别的网站发请求，别家的字体就用系统字体
      const url = new URL(m[2]!, base);
      if (url.origin !== location.origin) return;
      const res = await fetch(url.href);
      if (!res.ok) return;
      const data = await blobToDataUrl(await res.blob());
      out.push(rule.cssText.replace(m[0], `url("${data}")`));
    } catch { /* 取不到就用系统字体 */ }
  }));
  return out.join("\n");
}

export interface CaptureOptions {
  /** 图下方落款里品牌后面的几段（形态、模版名） */
  parts?: (string | null | undefined)[];
  now?: Date;
  /** 画布底色（取页面画布色） */
  background?: string;
}
export interface CaptureResult { blob: Blob; width: number; height: number; masked: number; fileName: string }

/** 把一个元素渲染成 PNG。浏览器不支持（把带 foreignObject 的 SVG 画上 canvas 会污染画布的那些）时抛错，由界面写出来 */
export async function captureElement(el: HTMLElement, options: CaptureOptions = {}): Promise<CaptureResult> {
  const now = options.now ?? new Date();
  const width = Math.ceil(el.scrollWidth), height = Math.ceil(el.scrollHeight);
  if (!width || !height) throw new Error("没有可截的内容");
  const clone = el.cloneNode(true) as HTMLElement;
  const sandboxFrame = document.createElement("iframe");
  sandboxFrame.setAttribute("aria-hidden", "true");
  sandboxFrame.style.cssText = "position:fixed;left:-9999px;top:0;width:10px;height:10px;visibility:hidden;border:0";
  document.body.appendChild(sandboxFrame);
  let css = "";
  const families = new Set<string>();
  try {
    const sandbox = sandboxFrame.contentDocument!;
    const defaults = new Map<string, CSSStyleDeclaration>();
    const sources = [el, ...Array.from(el.querySelectorAll("*"))];
    const targets = [clone, ...Array.from(clone.querySelectorAll("*"))];
    sources.forEach((source, i) => {
      const target = targets[i]!;
      inlineStyles(source, target, defaults, sandbox);
      const pseudo = pseudoRules(source, String(i));
      if (pseudo) { target.setAttribute("data-cap", String(i)); css += pseudo; }
      for (const f of getComputedStyle(source).fontFamily.split(",")) families.add(f.replace(/["']/g, "").trim().toLowerCase());
      // 画布（图表）换成图片
      if (source instanceof HTMLCanvasElement && target instanceof HTMLCanvasElement) {
        try {
          const img = document.createElement("img");
          img.src = source.toDataURL("image/png");
          img.setAttribute("style", `${target.getAttribute("style") ?? ""}width:${source.clientWidth}px;height:${source.clientHeight}px;`);
          target.replaceWith(img);
        } catch { /* 画布导不出来：留空 */ }
      }
      if (source instanceof HTMLInputElement && target instanceof HTMLInputElement) target.setAttribute("value", source.type === "password" ? "" : source.value);
    });
  } finally { sandboxFrame.remove(); }
  for (const skip of Array.from(clone.querySelectorAll(CAPTURE_SKIP_SELECTOR))) skip.remove();
  const masked = maskSensitive(clone);
  // 克隆的根：不带外边距，宽高钉住
  clone.style.margin = "0";
  clone.style.width = `${width}px`;
  clone.style.height = `${height}px`;
  clone.style.overflow = "hidden";
  const fonts = await embeddedFonts(families).catch(() => "");
  const style = document.createElement("style");
  style.textContent = `${fonts}\n${css}`;
  const holder = document.createElement("div");
  holder.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  holder.appendChild(style);
  holder.appendChild(clone);
  const xhtml = new XMLSerializer().serializeToString(holder);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject x="0" y="0" width="100%" height="100%">${xhtml}</foreignObject></svg>`;
  const img = new Image();
  img.decoding = "sync";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("浏览器没能把页面画成图片"));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
  const scale = captureScale(width, height + STAMP_HEIGHT, window.devicePixelRatio);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round((height + STAMP_HEIGHT) * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器不支持画布");
  const root = getComputedStyle(document.documentElement);
  const token = (name: string, fallback: string) => { const v = root.getPropertyValue(name).trim(); return v ? `hsl(${v})` : fallback; };
  ctx.scale(scale, scale);
  ctx.fillStyle = options.background ?? token("--bg-0", "#07080A");
  ctx.fillRect(0, 0, width, height + STAMP_HEIGHT);
  ctx.drawImage(img, 0, 0, width, height);
  // 落款
  ctx.fillStyle = token("--line", "#1C2027");
  ctx.fillRect(0, height, width, 1);
  ctx.fillStyle = token("--text-2", "#9BA3AE");
  ctx.font = `12px ${getComputedStyle(document.body).fontFamily}`;
  ctx.textBaseline = "middle";
  ctx.fillText(stampText(now, options.parts), 12, height + STAMP_HEIGHT / 2 + 1);
  if (masked) {
    const note = "持仓金额、股数与盈亏已遮";
    ctx.fillStyle = token("--text-3", "#646C78");
    ctx.fillText(note, width - 12 - ctx.measureText(note).width, height + STAMP_HEIGHT / 2 + 1);
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    try { canvas.toBlob(b => (b ? resolve(b) : reject(new Error("导不出图片"))), "image/png"); }
    catch { reject(new Error("这个浏览器不允许把页面导出成图片")); }
  });
  return { blob, width: canvas.width, height: canvas.height, masked, fileName: captureFileName(now) };
}

/** 存成文件（用户点了「截图」才会走到这里） */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
