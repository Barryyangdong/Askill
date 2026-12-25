/** 往日的逐日取数(fetchPastDay):没取到的记下来,别反复去问源站。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { detectPython } from "../src/init.ts";
import type { ServiceContext } from "../src/service.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PY = process.env.VRA_PYTHON ?? detectPython(REPO) ?? detectPython(path.join(REPO, "..")) ?? "python3";
const sig = new AbortController().signal;

const FAKE = String.raw`import json,sys,os
a=sys.argv; ep=a[a.index('--endpoint')+1]
args=json.loads(a[a.index('--args')+1]) if '--args' in a else {}
cfg=json.load(open('cfg.json'))
open('calls.log','a').write(json.dumps({'ep':ep,'args':args})+'\n')
def done(env,code=0): print(json.dumps(env)); sys.exit(code)
if ep=='cn_shortline_daily':
  v=cfg.get('daily',{}).get(args.get('date',''))
  if v is None: done({'status':'failed','reason':'东财池为空','evidence':[]},3)
  done({'status':'ok','extra':{'settled':True},'evidence':[{'field':k,'value':x,'raw_ref':'raw/x.json'} for k,x in v.items()]})
done({'status':'failed','reason':'unknown','evidence':[]},3)
`;
type Call = { ep: string; args: Record<string, unknown> };
function fakeCtx(): ServiceContext & { setCfg(c: unknown): void; calls(): Call[] } {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "va-past-day-"));
  fs.mkdirSync(path.join(repo, "datasources"));
  fs.copyFileSync(path.join(REPO, "datasources", "registry.json"), path.join(repo, "datasources", "registry.json"));
  const scripts = path.join(repo, ".agents", "skills", "data-access", "scripts");
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, "fetch_endpoint.py"), FAKE);
  return {
    repoRoot: repo, dataRoot: path.join(repo, ".local"), python: PY, node: process.execPath,
    setCfg: (c) => fs.writeFileSync(path.join(repo, "cfg.json"), JSON.stringify(c)),
    calls: () => { try { return fs.readFileSync(path.join(repo, "calls.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Call); } catch { return []; } },
  };
}
const cleanup = (ctx: ServiceContext) => fs.rmSync(ctx.repoRoot, { recursive: true, force: true });
const day = (lu: number, hb: number, br: number) => ({ limit_up_count: lu, ladder_highest: hb, broken_rate: br, money_effect_median_ret: 1.5 });

test("老日子(三周以前)没取到:后台补数也不再反复重问;同一端点更新的老日子没取到,更早的直接读缓存;到期只复查最近的那天", async () => {
  const { fetchPastDay, OLD_MISS_MS } = await import("../src/finance/shortline/history.ts");
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ daily: { "2026-11-25": day(50, 3, 0.2) } });
    const bg = Object.assign(Object.create(ctx), { fetchTimeoutFloorMs: 120_000 }) as ServiceContext;
    const NOW = new Date("2026-12-10T12:00:00Z");
    const prefer = { mode: "prefer_cache" as const };
    const asked = (d: string) => ctx.calls().filter((c) => c.ep === "cn_shortline_daily" && c.args.date === d).length;
    const ask = async (c: ServiceContext, d: string, now = NOW) => { try { return (await fetchPastDay(c, "cn_shortline_daily", d, prefer, sig, now)).envelope.status; } catch { return "none"; } };
    // 11-10 是 30 天前:后台问一次没取到,记下
    assert.notEqual(await ask(bg, "2026-11-10"), "ok");
    assert.equal(asked("2026-11-10"), 1);
    // 再问:后台、页面都不发请求;比它更早的 11-05 也不发
    await ask(bg, "2026-11-10"); await ask(ctx, "2026-11-10"); await ask(bg, "2026-11-05");
    assert.equal(asked("2026-11-10"), 1);
    assert.equal(asked("2026-11-05"), 0);
    // 比它新的老日子 11-12 照问;三周以内的 11-25 不受影响,后台没取到的近日子照旧每次都问
    await ask(bg, "2026-11-12");
    assert.equal(asked("2026-11-12"), 1);
    assert.equal(await ask(bg, "2026-11-25"), "ok");
    await ask(bg, "2026-11-26"); await ask(bg, "2026-11-26");
    assert.equal(asked("2026-11-26"), 2);
    // 页面刚确认过没取到的近日子,12 小时内页面不再现问;后台照问
    await ask(ctx, "2026-11-27"); await ask(ctx, "2026-11-27");
    assert.equal(asked("2026-11-27"), 1);
    await ask(bg, "2026-11-27");
    assert.equal(asked("2026-11-27"), 2);
    // 别的端点不受这份记录影响
    try { await fetchPastDay(bg, "cn_shortline_facts", "2026-11-05", prefer, sig, NOW); } catch { /* 假取数不认这个端点 */ }
    assert.ok(ctx.calls().some((c) => c.ep === "cn_shortline_facts"));
    // 七天后到期:只复查最靠近今天的那天(11-12),更早的不问
    const later = new Date(NOW.getTime() + OLD_MISS_MS + 60_000);
    await ask(bg, "2026-11-12", later); await ask(bg, "2026-11-10", later); await ask(bg, "2026-11-05", later);
    assert.equal(asked("2026-11-12"), 2);
    assert.equal(asked("2026-11-10"), 1);
    assert.equal(asked("2026-11-05"), 0);
  } finally {
    cleanup(ctx);
  }
});

test("名单本机存着的日子:不受「最近没取到」的记录连累;这一次没算出来照「正在取」报,不记一笔、不当成取不到了", async () => {
  const { fetchPastDay } = await import("../src/finance/shortline/history.ts");
  const { isFetching } = await import("../src/finance/hand_fetch.ts");
  const ctx = fakeCtx();
  try {
    ctx.setCfg({ daily: {} });
    const bg = Object.assign(Object.create(ctx), { fetchTimeoutFloorMs: 120_000 }) as ServiceContext;
    const NOW = new Date("2026-12-26T12:00:00Z");
    const prefer = { mode: "prefer_cache" as const };
    const asked = (d: string) => ctx.calls().filter((c) => c.args.date === d).length;
    const ask = async (c: ServiceContext, d: string) => { try { return (await fetchPastDay(c, "cn_shortline_daily", d, prefer, sig, NOW)).envelope.status; } catch (e) { return isFetching(e) ? "正在取" : "没有"; } };
    const dir = path.join(ctx.dataRoot, "shortline", "day-pools", "2026");
    fs.mkdirSync(dir, { recursive: true });
    for (const ep of ["getTopicZTPool", "getTopicZBPool", "getYesterdayZTPool"]) {
      fs.writeFileSync(path.join(dir, `20261124-${ep}.json`), JSON.stringify({ version: 3, source: "em_push2ex", endpoint: ep, date: "20261124", pool: [] }));
    }
    const misses = () => { try { return Object.keys(JSON.parse(fs.readFileSync(path.join(ctx.dataRoot, "shortline", "source-miss.json"), "utf8")) as object); } catch { return []; } };
    // 比它新的老日子(11-30)源站没给,记了一笔:没存名单的 11-20 跟着不问,存着名单的 11-24 照样去算
    await ask(bg, "2026-11-30");
    assert.deepEqual(misses(), ["cn_shortline_daily|2026-11-30"]);
    await ask(bg, "2026-11-20");
    assert.equal(asked("2026-11-20"), 0);
    // 这一次没算出来(取数报错):后台、页面都照「正在取」报,没有记成「没取到」
    assert.equal(await ask(bg, "2026-11-24"), "正在取");
    assert.equal(await ask(ctx, "2026-11-24"), "正在取");
    assert.equal(asked("2026-11-24"), 2);
    assert.deepEqual(misses(), ["cn_shortline_daily|2026-11-30"]);
    // 下一次算出来就有
    ctx.setCfg({ daily: { "2026-11-24": day(55, 4, 0.55) } });
    assert.equal(await ask(ctx, "2026-11-24"), "ok");
  } finally {
    cleanup(ctx);
  }
});
