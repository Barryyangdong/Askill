/**
 * 给旧手机、旧浏览器补上页面在用、它们没有的几样东西。入口（main.tsx）第一个引它，别的模块照常写，不用各自判断。
 *
 * 打包只把新的语法改写成旧写法，不补新的接口：缺了哪样，用到它的页面就报错，或者悄悄丢东西。
 * 没有 URLSearchParams.size 时最隐蔽：没登录的人看公开页，接口地址一律不带参数，选了哪天都给最近一天。
 * 补到打包认的那一档（Chrome 87、Safari 14）；更旧的连脚本都认不出，由 index.html 里那句说明兜着。
 * 正则里的「往回看」补不了，只能不写，见 notAfter.ts。
 */
export function fillOldBrowser(w: typeof globalThis = globalThis): void {
  const fill = (target: object | undefined, name: string, value: unknown) => {
    if (target && !(name in target)) Object.defineProperty(target, name, { value, configurable: true, writable: true });
  };

  // Chrome 113、Safari 17 起才有
  const params = w.URLSearchParams?.prototype;
  if (params && !("size" in params)) Object.defineProperty(params, "size", {
    configurable: true,
    get(this: URLSearchParams) { let n = 0; this.forEach(() => { n += 1; }); return n; },
  });

  // Chrome 92、Safari 15.4
  const at = function (this: ArrayLike<unknown>, index?: number) {
    const i = Math.trunc(Number(index)) || 0;
    return this[i < 0 ? i + this.length : i];
  };
  for (const proto of [w.Array.prototype, w.String.prototype, Object.getPrototypeOf(w.Uint8Array.prototype) as object]) fill(proto, "at", at);

  // Chrome 93、Safari 15.4
  fill(w.Object, "hasOwn", (target: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(target, key));

  // Chrome 98、Safari 15.4；页面里只拿它复制能存成 JSON 的数据
  fill(w, "structuredClone", (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value))));

  // Chrome 103、Safari 16
  fill(w.AbortSignal, "timeout", (ms: number) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new DOMException("等太久了", "TimeoutError")), ms);
    return stop.signal;
  });

  // Chrome 92、Safari 15.4；用 http 地址从别的设备打开时，新浏览器也没有
  fill(w.crypto, "randomUUID", () => {
    const b = w.crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6]! & 0x0f) | 0x40;
    b[8] = (b[8]! & 0x3f) | 0x80;
    const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  });
}

fillOldBrowser();
