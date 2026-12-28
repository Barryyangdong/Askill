// 「数据源」概览(任务中心、网站版管理后台读的那一份)与来源演练开关(文件格式、命令行、取数层读得懂)。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import type { ServiceContext } from "../src/service.ts";
import { runView, runViewAction } from "../src/views.ts";
import { recordSource as recordEndpoint, recordSourceHour } from "../src/source_health.ts";
import { noteFallback, recordSource, resetSourceStatus } from "../src/finance/shortline/source_fallback.ts";
import { activeDrills, clearDrill, drillFile, drillGroupOf, parseDrillSource, parseDuration, setDrill } from "../src/finance/source_drill.ts";
import { registryLabel, sourceOverview } from "../src/finance/source_overview.ts";
import { resetSelfCheckState, selfCheckDeps } from "../src/finance/self_check.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const tmpCtx = (): ServiceContext => ({ repoRoot: REPO, dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-sources-")), python: "python3", node: process.execPath });
const clean = (ctx: ServiceContext) => { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); resetSourceStatus(); };
const at = (s: string) => new Date(`${s}+08:00`);
const signal = new AbortController().signal;

test("登记的来源编号换成中文名:逐段换、去重,不认识的原样留着", () => {
  assert.equal(registryLabel("eastmoney+calc"), "东财 + 本机计算");
  assert.equal(registryLabel("calc(baostock)"), "本机计算 + 证券宝");
  assert.equal(registryLabel("tencent+tencent"), "腾讯");
  assert.equal(registryLabel("somewhere"), "somewhere");
});

test("数据源概览:今天各来源按原因合计、故障多的在前;正在用的候补(冷却中的在前,昨天的不算);演练;自检;按端点累计", () => {
  const ctx = tmpCtx();
  try {
    const now = at("2026-12-15T10:20:00");
    const t = (hm: string) => at(`2026-12-15T${hm}:00`);
    recordSourceHour(ctx.dataRoot, "eastmoney+calc", "", "ok", t("09:31"));
    recordSourceHour(ctx.dataRoot, "eastmoney+calc", "", "ok", t("10:05"));
    recordSourceHour(ctx.dataRoot, "eastmoney+calc", "", "not_available", t("10:06"));
    recordSourceHour(ctx.dataRoot, "eastmoney+calc", "", "broken", at("2026-12-14T15:00:00"));
    recordSource(ctx.dataRoot, "tencent", "quotes", "broken", "HTTP 502", at("2026-12-15T10:19:30").getTime());
    recordSource(ctx.dataRoot, "em_push2", "quotes", "ok", null, t("10:18").getTime());
    noteFallback(ctx.dataRoot, "tencent", "quotes", "em_push2", t("10:18").getTime());
    recordSource(ctx.dataRoot, "ths", "limit_pools", "incomplete", "名单少了 3 只", t("09:40").getTime());
    recordSource(ctx.dataRoot, "sina", "board_rank", "broken", "连不上", at("2026-12-14T14:00:00").getTime());
    setDrill(ctx.dataRoot, "sina", 40 * 60_000, now.getTime());
    recordEndpoint(ctx.dataRoot, "cn_market_quotes", { outcome: "broken", ms: 300, now: t("10:18") });
    recordEndpoint(ctx.dataRoot, "cn_market_quotes", { outcome: "drill", ms: 0, now: t("10:19") });

    const o = sourceOverview(ctx, now);
    assert.equal(o.day, "2026-12-15");
    assert.deepEqual(o.today.map((r) => [r.label, r.ok, r.broken, r.incomplete, r.not_available, r.bad_params]), [
      ["腾讯 · 全市场报价", 0, 1, 0, 0, 0],
      ["同花顺 · 涨停 / 炸板 / 跌停池", 0, 0, 1, 0, 0],
      ["东财 + 本机计算", 2, 0, 0, 1, 0],
      ["东财 push2 · 全市场报价", 1, 0, 0, 0, 0],
    ]);
    assert.deepEqual(o.fallbacks.map((f) => [f.source, f.iface, f.fault, f.cool_until, f.fallback_label]), [
      ["tencent", "quotes", "broken", at("2026-12-15T10:20:30").toISOString(), "东财 push2"],
      ["ths", "limit_pools", "incomplete", null, null],
    ]);
    assert.equal(o.fallbacks[0]!.text, "腾讯 · 全市场报价：不可用，拒绝访问（HTTP 502）；10:19 起冷却到 10:20；已改用东财 push2");
    assert.equal(o.fallbacks[1]!.text, "同花顺 · 涨停 / 炸板 / 跌停池：内容不全，名单少了 3 只（09:40 那次）");
    assert.deepEqual(o.drills.map((d) => [d.source, d.left_ms, d.text]), [["sina", 40 * 60_000, "演练中：新浪已临时关掉（到 11:00）"]]);
    assert.equal(o.self_check.alarm, false);
    assert.ok(o.self_check.checks.length >= 3 && o.self_check.checks.every((c) => c.ok === null && c.detail === "还没跑过"));
    assert.deepEqual(o.endpoints.map((r) => [r.endpoint, r.failed, r.broken, r.drill, r.consecutive_failures]), [["cn_market_quotes", 1, 1, 1, 1]]);
    // 演练到点以后概览里就没有了
    assert.deepEqual(sourceOverview(ctx, at("2026-12-15T11:01:00")).drills, []);
  } finally { clean(ctx); }
});

test("视图 source_overview:读概览;写动作只认 self_check,跑一轮手动自检后回新的概览", async () => {
  const ctx = tmpCtx();
  const real = { ...selfCheckDeps };
  try {
    selfCheckDeps.fetch = (async () => ({ envelope: { status: "failed", errors: [] } })) as unknown as typeof selfCheckDeps.fetch;
    selfCheckDeps.search = async () => ({ ok: true, result: { matches: [{ symbol: "688256", name: "寒武纪" }], source: "腾讯搜索联想" } });
    selfCheckDeps.chart = (async () => ({ ok: false, error: "腾讯 K 线没取到" })) as unknown as typeof selfCheckDeps.chart;
    selfCheckDeps.view = (async () => ({ gaps: [], groups: [{}], total: 1 })) as unknown as typeof selfCheckDeps.view;
    const before = await runView(ctx, "source_overview", {}, signal) as ReturnType<typeof sourceOverview>;
    assert.equal(before.self_check.last_run_at, null);
    const after = await runViewAction(ctx, "source_overview", { action: "self_check" }, signal) as ReturnType<typeof sourceOverview>;
    assert.ok(after.self_check.last_run_at);
    const byId = new Map(after.self_check.checks.map((c) => [c.id, c]));
    assert.deepEqual([byId.get("search_known_name")?.ok, byId.get("search_known_name")?.trigger], [true, "manual"]);
    assert.equal(byId.get("daily_kline_latest")?.ok, false);
    assert.equal(after.self_check.alarm, true);
    assert.ok(after.self_check.failing.some((c) => c.id === "daily_kline_latest"));
    await assert.rejects(runViewAction(ctx, "source_overview", { action: "other" }, signal), /不支持的操作/);
  } finally { Object.assign(selfCheckDeps, real); resetSelfCheckState(); clean(ctx); }
});

test("演练开关:来源和时长的写法;一次 1 分钟到 2 小时;过期、远超 2 小时、不认识的条目不算;结束一个或全部", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-drill-"));
  try {
    assert.deepEqual(["东财", "eastmoney", "EM", "同花顺", "腾讯", "tx", "新浪", "sina", "百度"].map(parseDrillSource),
      ["eastmoney", "eastmoney", "eastmoney", "ths", "tencent", "tencent", "sina", "sina", null]);
    assert.deepEqual(["30m", "1h", "1h30m", "90", "90分钟", "2小时", "1 h 5 m", "abc", ""].map(parseDuration),
      [30, 60, 90, 90, 90, 120, 65, null, null].map((m) => (m === null ? null : m * 60_000)));
    assert.deepEqual(["em_push2", "em_search", "eastmoney", "ths", "tencent", "sina", "local"].map(drillGroupOf),
      ["eastmoney", "eastmoney", "eastmoney", "ths", "tencent", "sina", null]);
    const t0 = at("2026-12-15T14:00:00").getTime();
    assert.throws(() => setDrill(root, "tencent", 30_000, t0), /至少 1 分钟/);
    assert.throws(() => setDrill(root, "tencent", 2 * 3600_000 + 1, t0), /最长 2 小时/);
    setDrill(root, "tencent", 30 * 60_000, t0);
    setDrill(root, "eastmoney", 2 * 3600_000, t0);
    assert.deepEqual(activeDrills(root, t0).map((d) => d.source), ["tencent", "eastmoney"], "按到期先后");
    assert.deepEqual(activeDrills(root, t0 + 31 * 60_000).map((d) => d.source), ["eastmoney"], "到点自动失效");
    fs.writeFileSync(drillFile(root), JSON.stringify({ tencent: new Date(t0 + 10 * 3600_000).toISOString(), baidu: new Date(t0 + 60_000).toISOString(), sina: "不是时间", ths: new Date(t0 + 60_000).toISOString() }));
    assert.deepEqual(activeDrills(root, t0).map((d) => d.source), ["ths"], "远超 2 小时、不认识、读不出的都不算");
    setDrill(root, "sina", 60_000, t0);
    assert.deepEqual(clearDrill(root, "ths", t0), ["ths"]);
    assert.deepEqual(activeDrills(root, t0).map((d) => d.source), ["sina"]);
    assert.deepEqual(clearDrill(root, undefined, t0), ["sina"]);
    assert.equal(fs.existsSync(drillFile(root)), false, "全部结束后文件删掉");
    fs.writeFileSync(drillFile(root), "{坏的");
    assert.deepEqual(activeDrills(root, t0), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("演练命令行:on / status / off;写的文件取数层(Python)读得懂", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-drill-cli-"));
  const cli = path.join(HERE, "..", "src", "finance", "source_drill.ts");
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args, "--data-root", root], { encoding: "utf8", timeout: 30_000 });
  try {
    let r = run("on", "腾讯", "30m");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^已开始:演练中：腾讯已临时关掉（到 \d\d:\d\d）。到点自动恢复,提前结束用 off/);
    r = run("on", "东财", "3h");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /演练一次最长 2 小时/);
    r = run("on", "百度", "30m");
    assert.equal(r.status, 2);
    r = run("status");
    assert.match(r.stdout, /演练中：腾讯已临时关掉（到 \d\d:\d\d），还剩 (29|30) 分钟/);
    const py = process.env.VRA_PYTHON;
    if (py && fs.existsSync(py)) {
      const out = spawnSync(py, ["-c", "import source_drill; print(sorted(source_drill.active()))"], {
        cwd: path.join(REPO, ".agents", "skills", "data-access", "scripts"), env: { ...process.env, VRA_DATA_ROOT: root }, encoding: "utf8", timeout: 30_000,
      });
      assert.equal(out.status, 0, out.stderr);
      assert.equal(out.stdout.trim(), "['tencent']", "取数层读得懂编排器写的文件");
    }
    r = run("off");
    assert.equal(r.status, 0);
    assert.match(r.stdout, /已结束:腾讯/);
    assert.match(run("status").stdout, /现在没有演练/);
    assert.match(run("off", "新浪").stdout, /没有在演练的来源/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
