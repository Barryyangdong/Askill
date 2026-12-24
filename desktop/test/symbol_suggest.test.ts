// 全站共用的找股票联想（lib/useSymbolSuggest.ts）：名单取一次就在本机匹配，港股、美股联网补；名单取不到时照旧联网。
import test from "node:test";
import assert from "node:assert/strict";
import { withRenderer } from "./helpers/render.ts";

const MATCH = { symbol: "600519", name: "贵州茅台", market: "CN", kind: "股票", board: "沪A", pinyin: "GZMT" };

function stubFetch(reply: (url: string) => { status: number; body: unknown }) {
  const seen: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    // 「找标的」工具是 POST：把搜的词接在地址后面，好认是哪一次
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { input?: { query?: string } }) : null;
    const full = body?.input?.query ? `${url}?q=${body.input.query}` : url;
    seen.push(full);
    const { status, body: out } = reply(full);
    return new Response(JSON.stringify(out), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { seen, restore: () => { globalThis.fetch = real; } };
}

test("找股票：名单取一次就在本机匹配、不再发请求；港股联网补，搜到过的记住；隔几小时带着版本问一次", async () => {
  await withRenderer(async r => {
    const lib = await r.load("/src/verticals/finance/lib/useSymbolSuggest.ts");
    const INDEX = { version: "abc", as_of: null, count: 3, codes: "600519\n000001\n510300", names: "贵州茅台\n平安银行\n沪深300ETF", kinds: "ssf" };
    const HK = { symbol: "00700.HK", name: "腾讯控股", market: "HK", kind: "股票", board: "", pinyin: "TXKG" };
    const net = stubFetch((url) => url.includes("symbol_index")
      ? { status: 200, body: url.includes("v=abc") ? { version: "abc", unchanged: true } : INDEX }
      : { status: 200, body: { ok: true, result: { query: "", matches: url.includes("腾讯") ? [HK] : [] } } });
    const symbols = async (q: string, markets?: string[]) => {
      const reply = await lib.suggestOnce(q, { markets });
      assert.equal(reply.ok, true, q);
      return reply.matches.map((m: { symbol: string }) => m.symbol);
    };
    const searches = () => net.seen.filter((u) => u.includes("/tool/search")).length;
    try {
      lib.resetSymbolSuggest();
      await lib.loadSymbolIndex();
      assert.deepEqual(net.seen, ["/api/view/symbol_index"]);
      // 名单里对得准的：当场回，一个请求都不发
      assert.deepEqual(await symbols("gzmt", ["CN"]), ["600519"]);
      assert.deepEqual(await symbols("guizhoumaotai", ["CN"]), ["600519"], "全拼");
      assert.deepEqual(await symbols("600519"), ["600519"]);
      assert.deepEqual(await symbols("300etf", ["CN"]), ["510300"], "场内基金也在名单里");
      assert.equal(searches(), 0, "本机找到的不联网");
      // 核对用：相近的（同音字）不算数，联网也没有就是没有
      assert.deepEqual(await symbols("贵洲茅台", ["CN"]), []);
      assert.equal(searches(), 1);
      // 港股不在名单里：联网搜；同一个词十分钟内不重复搜
      assert.deepEqual(await symbols("腾讯"), ["00700.HK"]);
      assert.deepEqual(await symbols("腾讯"), ["00700.HK"]);
      assert.equal(searches(), 2);
      // 搜到过的港股记进了本机名单：换成拼音也当场认得
      assert.deepEqual(await symbols("txkg"), ["00700.HK"]);
      assert.deepEqual(await symbols("txkg", ["CN"]), [], "只要 A 股时不给港股");
      // 名单没到点不重复问；到点带着版本问，没变就只回一句、不重新下载
      await lib.loadSymbolIndex();
      assert.equal(net.seen.filter((u) => u.includes("symbol_index")).length, 1);
      await lib.loadSymbolIndex(Date.now() + lib.RECHECK_MS + 1_000);
      assert.equal(net.seen.at(-1), "/api/view/symbol_index?v=abc");
      assert.deepEqual(await symbols("payh", ["CN"]), ["000001"], "没变：原来的名单接着用");
    } finally { net.restore(); lib.resetSymbolSuggest(); }
  });
});

test("找股票：名单取不到（后台还在准备、网络断了）时照旧联网搜，不报错", async () => {
  await withRenderer(async r => {
    const lib = await r.load("/src/verticals/finance/lib/useSymbolSuggest.ts");
    let indexStatus = 200;
    const net = stubFetch((url) => url.includes("symbol_index")
      ? { status: indexStatus, body: indexStatus === 200 ? { version: "", as_of: null, count: 0, codes: "", names: "", kinds: "" } : { error: "bad_gateway", message: "服务暂时不可用" } }
      : { status: 200, body: { ok: true, result: { query: "gzmt", matches: [MATCH] } } });
    try {
      lib.resetSymbolSuggest();
      await lib.loadSymbolIndex();
      assert.deepEqual(await lib.suggestOnce("gzmt"), { ok: true, matches: [MATCH] }, "空名单：全靠联网");
      indexStatus = 502;
      lib.resetSymbolSuggest();
      await lib.loadSymbolIndex();
      assert.deepEqual(await lib.suggestOnce("gzmt"), { ok: true, matches: [MATCH] }, "名单接口出错：也不影响搜索");
    } finally { net.restore(); lib.resetSymbolSuggest(); }
  });
});
