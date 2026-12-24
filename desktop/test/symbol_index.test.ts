// 本机找股票：名单在浏览器里，敲一个字当场匹配。这里守着「怎么输都能找到、排得对、不拿上一个词的结果冒充」。
import test from "node:test";
import assert from "node:assert/strict";

import { initialsOf, makeSpell, matchPinyin, unitsOf } from "../src/verticals/finance/lib/pinyin.ts";
import { PINYIN_CODES, PINYIN_SYLLABLES } from "../src/verticals/finance/lib/pinyinTable.ts";
import {
  boardOf, buildIndex, composeSuggest, LOCAL_LIMIT, mergeMatches, needsRemote, oneOff, searchLocal, suggestLocal, TOTAL_LIMIT, withExtras,
  type SymbolIndex,
} from "../src/verticals/finance/lib/symbolIndex.ts";

const spell = makeSpell(PINYIN_SYLLABLES, PINYIN_CODES);

// 名单顺序就是服务端给的顺序：股票在前（按成交额），基金在后
const STOCKS: [string, string][] = [
  ["600519", "贵州茅台"], ["000001", "平安银行"], ["601318", "中国平安"], ["601988", "中国银行"], ["601881", "中国银河"],
  ["600132", "重庆啤酒"], ["600106", "重庆路桥"], ["000625", "长安汽车"], ["601166", "兴业银行"], ["600153", "建发股份"],
  ["000100", "TCL科技"], ["002129", "TCL中环"], ["600755", "厦门国贸"], ["600549", "厦门钨业"], ["688981", "中芯国际"],
  ["300750", "宁德时代"], ["920001", "纬达光电"], ["000858", "五粮液"], ["600809", "山西汾酒"], ["002304", "洋河股份"],
  ["600600", "青岛啤酒"], ["601398", "工商银行"], ["600036", "招商银行"], ["300059", "东方财富"], ["002594", "比亚迪"],
  ["600702", "舍得酒业"], ["000568", "泸州老窖"], ["603369", "今世缘"], ["600559", "老白干酒"], ["000596", "古井贡酒"],
  ["300896", "爱美客"], ["688111", "金山办公"], ["600900", "长江电力"], ["601012", "隆基绿能"], ["000002", "万科A"],
  ["600104", "上汽集团"], ["000333", "美的集团"], ["603288", "海天味业"], ["600276", "恒瑞医药"], ["002415", "海康威视"],
  ["600598", "*ST大荒"], ["600601", "方正科技"],
];
const FUNDS: [string, string][] = [["510300", "沪深300ETF"], ["159915", "创业板ETF"], ["512690", "酒ETF"], ["161725", "招商中证白酒指数(LOF)A"], ["512800", "银行ETF"], ["159887", "银行"]];
const payload = (stocks = STOCKS, funds = FUNDS, version = "v1") => ({
  version,
  codes: [...stocks, ...funds].map(([c]) => c).join("\n"),
  names: [...stocks, ...funds].map(([, n]) => n).join("\n"),
  kinds: "s".repeat(stocks.length) + "f".repeat(funds.length),
});
const index = buildIndex(payload(), spell) as SymbolIndex;
const names = (q: string, opts = {}) => suggestLocal(index, q, opts).map((m) => m.name);
const first = (q: string) => names(q)[0];

test("名单：三列对得上才收；股票按号段标板块，场内基金单列；形状不对当作没取到", () => {
  assert.equal(index.rows.length, STOCKS.length + FUNDS.length);
  assert.equal(index.version, "v1");
  const by = new Map(index.rows.map((r) => [r.symbol, r]));
  assert.deepEqual([by.get("600519")!.board, by.get("688981")!.board, by.get("300750")!.board, by.get("000001")!.board, by.get("920001")!.board],
    ["沪A", "科创板", "创业板", "深A", "京A"]);
  assert.deepEqual([by.get("510300")!.board, by.get("510300")!.kind, by.get("510300")!.market], ["基金", "场内基金", "CN"]);
  assert.equal(boardOf("510300"), "", "基金号段不是股票板块");
  assert.equal(buildIndex(null, spell), null);
  assert.equal(buildIndex({ version: "", codes: "", names: "", kinds: "" }, spell), null, "服务端还在准备时回的空名单");
  assert.equal(buildIndex({ version: "v", codes: "600519\n000001", names: "贵州茅台", kinds: "ss" }, spell), null, "行数对不上");
  assert.equal(buildIndex({ version: "v", codes: "600519", names: "贵州茅台" }, spell), null);
  const dup = buildIndex({ version: "v", codes: "600519\n600519\nabc\n000001", names: "贵州茅台\n重复\n坏代码\n平安银行", kinds: "ssss" }, spell)!;
  assert.deepEqual(dup.rows.map((r) => r.symbol), ["600519", "000001"]);
});

test("按代码找：完整代码、前几位、带交易所前后缀都行", () => {
  assert.equal(first("600519"), "贵州茅台");
  assert.equal(first("sh600519"), "贵州茅台");
  assert.equal(first("600519.SH"), "贵州茅台");
  assert.deepEqual(names("6005"), ["贵州茅台", "厦门钨业", "老白干酒", "*ST大荒"], "开头一致，按名单顺序");
  assert.equal(first("510300"), "沪深300ETF");
  assert.deepEqual(names("999999"), [], "代码对不上不乱猜");
});

test("按名称找：整名、其中几个字、带 ST 的、全角半角", () => {
  assert.equal(first("贵州茅台"), "贵州茅台");
  assert.deepEqual(names("茅台"), ["贵州茅台"]);
  assert.deepEqual(names("啤酒"), ["重庆啤酒", "青岛啤酒"]);
  assert.deepEqual(names("st"), ["*ST大荒"], "*ST 不用敲星号");
  assert.equal(first("ＴＣＬ"), "TCL科技", "全角字母也认");
  assert.deepEqual(names("tcl"), ["TCL科技", "TCL中环"]);
  assert.equal(first("万科a"), "万科A");
  assert.equal(first("300etf"), "沪深300ETF");
});

test("场内基金的名称不算「开头一致」：搜「银行」先看到带这两个字的股票，不是一排 ETF", () => {
  assert.deepEqual(names("银行"), ["银行", "平安银行", "中国银行", "兴业银行", "工商银行", "招商银行", "银行ETF"], "整名就叫「银行」的那只基金是完全一致，照样在最前");
  assert.deepEqual(names("yh"), ["银行", "洋河股份", "平安银行", "中国银行", "中国银河", "兴业银行", "工商银行", "招商银行"], "拼音也一样");
  assert.deepEqual(names("招商"), ["招商银行", "招商中证白酒指数(LOF)A"]);
  assert.deepEqual(names("yhetf"), ["银行ETF"], "只有基金对得上时照常给");
  assert.deepEqual(names("51").slice(0, 3), ["沪深300ETF", "酒ETF", "银行ETF"], "代码照常分开头和中间：51 开头的基金在代码中间带 51 的股票前面");
  assert.deepEqual(names("300"), ["宁德时代", "东方财富", "爱美客", "沪深300ETF"], "300 开头的代码是创业板股票，名字里带 300 的基金在后面");
});

test("按拼音找：首字母、全拼、混着输、只拼到一半、从中间开始", () => {
  assert.equal(first("gzmt"), "贵州茅台");
  assert.equal(first("guizhoumaotai"), "贵州茅台");
  assert.equal(first("gzmaotai"), "贵州茅台");
  assert.equal(first("guizh"), "贵州茅台", "最后一个字只拼到一半");
  assert.equal(first("maotai"), "贵州茅台", "从名称中间开始");
  assert.equal(first("payh"), "平安银行");
  assert.equal(first("pinganyinhang"), "平安银行");
  assert.equal(first("wly"), "五粮液");
  assert.equal(first("ndsd"), "宁德时代");
  assert.equal(first("zhxgj"), "中芯国际", "zh / ch / sh 可以只敲声母");
  assert.equal(first("tclkj"), "TCL科技", "名称里的字母原样对");
  assert.deepEqual(names("zgyh"), ["中国银行", "中国银河"], "对得一样准的按名单顺序");
  assert.deepEqual(names("zgpa"), ["中国平安"]);
  // 名称里的一串字母要从头对：tdh 不该对上「*ST大荒」（T 只是 ST 的后半截），stdh 才是
  assert.equal(searchLocal(index, "tdh").loose, true, "只能算相近的，不算对上了");
  assert.equal(searchLocal(index, "stdh").loose, false);
  assert.equal(first("stdh"), "*ST大荒");
  assert.equal(matchPinyin(unitsOf("TCL科技", spell), "clkj"), null, "TCL 的后半截也不单独算");
  assert.equal(matchPinyin(unitsOf("*ST美芝", spell), "tme"), null);
  assert.deepEqual(matchPinyin(unitsOf("*ST美芝", spell), "stmz"), { start: 0, end: 4, alt: false });
  assert.equal(first("etf"), "沪深300ETF", "名称里原样出现的字母、数字照常能找");
});

test("多音字：两种读法都能找到，词里的读法排在前面", () => {
  assert.equal(first("cqpj"), "重庆啤酒");
  assert.deepEqual(names("cq"), ["重庆啤酒", "重庆路桥"], "重庆读 chong qing");
  assert.ok(names("zqpj").includes("重庆啤酒"), "按 zhong 敲也找得到");
  assert.equal(first("chongqingpijiu"), "重庆啤酒");
  assert.equal(first("caqc"), "长安汽车");
  assert.equal(first("changanqiche"), "长安汽车");
  assert.equal(first("cjdl"), "长江电力");
  assert.equal(first("xmgm"), "厦门国贸");
  assert.equal(first("xyyh"), "兴业银行", "银行读 hang");
  const units = unitsOf("重庆啤酒", spell);
  assert.equal(initialsOf(units), "CQPJ", "首字母用词里的读法");
  assert.equal(matchPinyin(units, "zhongqing")?.alt, true, "用了另一种读法会被记下来，排序时略靠后");
  assert.equal(matchPinyin(units, "chongqing")?.alt, false);
});

test("输错了也尽量找到：同音字、漏字、错一个字或字母；但只在没有对得准的时候才猜", () => {
  for (const typo of ["贵洲茅台", "贵茅", "贵州茅苔", "gzmy", "gzmtt"]) {
    const r = searchLocal(index, typo);
    assert.equal(r.matches[0]?.name, "贵州茅台", typo);
    assert.equal(r.loose, true, `${typo} 是猜出来的`);
  }
  assert.equal(searchLocal(index, "平安银航").matches[0]?.name, "平安银行", "同音字");
  assert.equal(searchLocal(index, "gzmt").loose, false);
  // 有对得准的就不掺猜的：zgyh 对上了中国银行、中国银河，不把只差一个字母的 zgpa（中国平安）带进来
  assert.deepEqual(names("zgyh"), ["中国银行", "中国银河"]);
  assert.deepEqual(names("xyzq"), [], "完全对不上就是没有");
  assert.deepEqual(searchLocal(index, "12345").matches, [], "纯数字不按拼音猜");
  assert.equal(oneOff("gzmt", "gzmy"), true);
  assert.equal(oneOff("gzmt", "gzm"), true);
  assert.equal(oneOff("gzmt", "gmzt"), true, "相邻两个写反");
  assert.equal(oneOff("gzmt", "gzmt"), false);
  assert.equal(oneOff("gzmt", "gxmy"), false);
});

test("排序：对得越准越靠前；同一档里自己的自选、最近看过的在前；最多给 8 个", () => {
  // 「中国」开头的三只同一档：没有偏好时按名单顺序，有偏好时自选的提到前面
  assert.deepEqual(names("中国"), ["中国平安", "中国银行", "中国银河"]);
  assert.deepEqual(names("中国", { prefer: new Set(["601881"]) }), ["中国银河", "中国平安", "中国银行"]);
  // 偏好不越档：完全一致的仍在最前
  assert.equal(names("600519", { prefer: new Set(["600549"]) })[0], "贵州茅台");
  const yh = names("yh");
  assert.ok(yh.includes("平安银行") && yh.indexOf("洋河股份") < yh.indexOf("平安银行"), "开头就对上的排在中间才对上的前面");
  assert.equal(names("0").length, LOCAL_LIMIT);
  assert.equal(names("0", { limit: 3 }).length, 3);
  assert.deepEqual(names("   "), []);
});

test("只要某几个市场：先按市场筛再取前几个；联网搜到过的港股、美股接在名单后面，下次当场出", () => {
  const more = withExtras(index, [
    { symbol: "00700.HK", name: "腾讯控股", market: "HK", kind: "股票", board: "", pinyin: "" },
    { symbol: "AAPL", name: "苹果", market: "US", kind: "股票", board: "", pinyin: "" },
    { symbol: "600519", name: "名单里已有的不重复加", market: "CN", kind: "股票", board: "沪A", pinyin: "" },
  ]);
  assert.equal(more.rows.length, index.rows.length + 2);
  assert.equal(withExtras(index, []), index, "没有新的就还是原来那一份");
  assert.equal(suggestLocal(more, "txkg")[0]?.symbol, "00700.HK");
  assert.equal(suggestLocal(more, "tengxun")[0]?.symbol, "00700.HK");
  assert.equal(suggestLocal(more, "aapl")[0]?.symbol, "AAPL");
  assert.equal(suggestLocal(more, "pingguo")[0]?.symbol, "AAPL");
  assert.deepEqual(suggestLocal(more, "腾讯", { markets: ["CN"] }), [], "只要 A 股时不给港股");
  assert.equal(suggestLocal(more, "腾讯", { markets: ["CN", "HK"] })[0]?.symbol, "00700.HK");
});

const M = (symbol: string, name: string, market: "CN" | "HK" | "US" = "CN") => ({ symbol, name, market, kind: "股票", board: market === "CN" ? "沪A" : "", pinyin: "" });

test("合并本机和联网的：摆出来的不挪位置；本机只有猜的时，联网搜到的排前面", () => {
  const local = { matches: [M("600519", "贵州茅台"), M("000858", "五粮液")], loose: false, whole: false };
  const remote = [M("000858", "五粮液"), M("00700.HK", "腾讯控股", "HK"), M("AAPL", "苹果", "US")];
  assert.deepEqual(mergeMatches(local, null).map((m) => m.symbol), ["600519", "000858"], "联网没回话：先摆本机的");
  assert.deepEqual(mergeMatches(local, remote).map((m) => m.symbol), ["600519", "000858", "00700.HK", "AAPL"], "联网的接在后面，重复的不再加");
  assert.deepEqual(mergeMatches(local, remote, ["CN"]).map((m) => m.symbol), ["600519", "000858"]);
  const guess = { matches: [M("600601", "方正科技")], loose: true, whole: false };
  assert.deepEqual(mergeMatches(guess, null).map((m) => m.symbol), ["600601"], "猜的也当场摆，不等联网");
  assert.deepEqual(mergeMatches(guess, []).map((m) => m.symbol), ["600601"], "联网没结果：猜的原样不动");
  assert.deepEqual(mergeMatches(guess, [M("00700.HK", "腾讯控股", "HK")]).map((m) => m.symbol), ["00700.HK", "600601"], "联网搜到了：对上的排前面");
  const many = Array.from({ length: 20 }, (_, i) => M(`US${i}`, `美股${i}`, "US"));
  assert.equal(mergeMatches(local, many).length, TOTAL_LIMIT);
});

test("要不要联网：本机找满了、整名对上了、只要 A 股又已经对上了，都不联网", () => {
  const hit = (n: number, loose = false) => ({ matches: Array.from({ length: n }, (_, i) => M(String(600000 + i), `股票${i}`)), loose, whole: false });
  assert.equal(needsRemote(null), true, "名单还没取到：全靠联网");
  assert.equal(needsRemote(hit(0)), true, "本机没有：去联网找港股、美股");
  assert.equal(needsRemote(hit(3, true)), true, "只有猜的：联网再确认一下");
  assert.equal(needsRemote(hit(LOCAL_LIMIT)), false, "本机找满了");
  assert.equal(needsRemote(hit(2)), true, "没找满、也没有整名对上的：可能要找的是港股、美股");
  assert.equal(needsRemote(hit(2), ["CN"]), false, "只要 A 股：名单是全的");
  assert.equal(needsRemote(hit(0), ["CN"]), true, "只要 A 股但本机没有：可能是今天才上市的");
  // 整名对上了就是要找这一只：输完一个词不再白问一次
  const ask = (q: string) => needsRemote(searchLocal(index, q));
  for (const q of ["贵州茅台", "600519", "sh600519", "gzmt", "guizhoumaotai", "gzmaotai", "cqpj", "沪深300ETF"]) {
    assert.equal(searchLocal(index, q).whole, true, `${q} 是整名对上`);
    assert.equal(ask(q), false, `${q} 不联网`);
  }
  // 只对上一部分的照旧联网：京东方、腾讯这类词要找的可能是港股、美股
  for (const q of ["茅台", "贵州", "guizh", "6005", "tcl", "贵洲茅台", "腾讯"]) {
    assert.equal(searchLocal(index, q).whole, false, `${q} 不算整名对上`);
    assert.equal(ask(q), true, `${q} 照旧联网`);
  }
});

test("候选只认当前输入：改了词、新词还没搜回来时，上一个词的联网结果一个都不摆", () => {
  const last = { key: "茅台", matches: [M("600519", "贵州茅台")], error: "" };
  // 名单还没取到、正在等新词「五粮」的联网结果：不能把「茅台」的结果摆出来让回车选中
  assert.deepEqual(composeSuggest(null, last, "五粮", true), { matches: [], pending: true, error: "" });
  assert.deepEqual(composeSuggest(null, last, "茅台", true).matches.map((m) => m.symbol), ["600519"], "同一个词才用");
  assert.equal(composeSuggest(null, last, "茅台", true).pending, false);
  // 本机已经有结果、联网还没回话：先摆本机的，仍然不掺上一个词的
  const local = { matches: [M("000858", "五粮液")], loose: false, whole: false };
  assert.deepEqual(composeSuggest(local, last, "五粮", true), { matches: local.matches, pending: true, error: "" });
  // 不用联网的词：联网那一路说什么都不看
  assert.deepEqual(composeSuggest(local, { key: "五粮", matches: [M("AAPL", "苹果", "US")], error: "" }, "五粮", false), { matches: local.matches, pending: false, error: "" });
  // 联网没搜成：原因带出来，本机的候选照摆
  assert.deepEqual(composeSuggest(local, { key: "五粮", matches: [], error: "搜得太快了" }, "五粮", true), { matches: local.matches, pending: false, error: "搜得太快了" });
});

test("够快：六千只的名单建一遍、敲十几个词，都在一眨眼之内", () => {
  const big: [string, string][] = [];
  for (let i = 0; i < 6000; i++) { const [, n] = STOCKS[i % STOCKS.length]!; big.push([String(600000 + i), `${n}${i % 97}`]); }
  const t0 = performance.now();
  const idx = buildIndex(payload(big, [], "big"), spell)!;
  const built = performance.now() - t0;
  const t1 = performance.now();
  for (const q of ["g", "gz", "gzm", "gzmt", "guizhoumaotai", "600", "茅台", "贵洲茅台", "zgyh", "pinganyinhang", "xyzq", "tcl"]) searchLocal(idx, q);
  const searched = performance.now() - t1;
  assert.equal(idx.rows.length, 6000);
  // 实测建一遍十几毫秒、一个词不到五毫秒；这里只拦住量级退化（比如退回成每个词都重算拼音）
  assert.ok(built < 1500, `建名单 ${built.toFixed(0)}ms`);
  assert.ok(searched < 1500, `十二个词 ${searched.toFixed(0)}ms`);
});
