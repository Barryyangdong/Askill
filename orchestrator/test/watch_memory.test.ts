import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { dateFormat } from "../src/intl_cache.ts";
import { LINUX_MALLOC_ENV, startupChildEnvs, withMallocTuning } from "../src/startup.ts";
import { BACKGROUND_PROCESS_ENV } from "../src/background_services.ts";
import { marketDrivenElsewhere, resetMonitorState } from "../src/finance/shortline/monitor_state.ts";
import { clockOf } from "../src/finance/shortline/intraday.ts";
import { SETTLED_ONLY_NOTE, ladderPanelDay, withSettledPrev } from "../src/finance/shortline/watch_themes.ts";
import type { LadderDay } from "../src/finance/shortline/watch_board.ts";
import type { Universe } from "../src/finance/shortline/theme_universe.ts";

/**
 * 2026-12-10 网站版盯盘面板空着、出得慢:后台进程每 30–40 秒被容器内存上限杀一次。
 * 根因是热路径上逐条 new Intl.DateTimeFormat(每个都占一块 ICU 原生内存),加上 glibc 默认分配器不还大块内存。
 */

test("日期格式器:同样的语言和选项只建一次,格式照旧按北京时间", () => {
  const opts = { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
  const a = dateFormat("en-GB", opts);
  assert.equal(dateFormat("en-GB", { ...opts }), a, "选项内容一样就是同一个对象");
  assert.notEqual(dateFormat("en-GB", { ...opts, second: "2-digit" }), a);
  assert.equal(a.format(new Date("2026-12-10T02:31:00Z")), "10:31");
  assert.equal(clockOf(new Date("2026-12-10T02:31:07Z")).hms, "10:31:07");
});

test("Linux 上子进程的内存分配器设成大块用完就还;使用者自己设过的不覆盖;别的系统不设", () => {
  const linux = withMallocTuning({ PATH: "/usr/bin" }, "linux");
  for (const [k, v] of Object.entries(LINUX_MALLOC_ENV)) assert.equal(linux[k], v, k);
  assert.equal(withMallocTuning({ MALLOC_ARENA_MAX: "8" }, "linux").MALLOC_ARENA_MAX, "8");
  assert.equal(withMallocTuning({}, "darwin").MALLOC_ARENA_MAX, undefined);
  const envs = startupChildEnvs({ PATH: "/usr/bin" }, null, null, undefined, "linux");
  assert.equal(envs.apiEnv.MALLOC_ARENA_MAX, "2", "API 和后台进程都带上");
  assert.equal(startupChildEnvs({ PATH: "/usr/bin" }, null, null, undefined, "darwin").apiEnv.MALLOC_ARENA_MAX, undefined);
});

test("双进程形态:API 进程不自己扫全市场(交给后台进程),单进程照旧由页面带动", () => {
  resetMonitorState();
  const market = fs.mkdtempSync(path.join(os.tmpdir(), "vra-drive-"));
  try {
    assert.equal(marketDrivenElsewhere(market, Date.now(), { [BACKGROUND_PROCESS_ENV]: "separate" }), true);
    assert.equal(marketDrivenElsewhere(market, Date.now(), {}), false);
  } finally { fs.rmSync(market, { recursive: true, force: true }); }
});

const UNIVERSE = { stocks: { sz000521: {}, sh600001: {} } } as unknown as Universe;
const ladder = (over: Partial<LadderDay> = {}): LadderDay => ({
  date: "2026-12-09", prev_date: "2026-12-08", settled: true, total: 2, covered: 2, note: "", reasonOk: true,
  levels: [
    { boards: 2, stocks: [{ code: "000521", name: "长虹美菱", boards: 2, label: "2板", first_seal: "093100", tags: [] }] },
    { boards: 1, stocks: [{ code: "600001", name: "甲", boards: 1, label: "首板", first_seal: null, tags: [] }] },
  ],
  ...over,
} as LadderDay);

test("龙头池:上一交易日的收盘记录没存上时,按东财已定稿的涨停池补一天,并写明只有涨停股", () => {
  const day = ladderPanelDay(ladder(), UNIVERSE);
  assert.equal(day.note, SETTLED_ONLY_NOTE);
  assert.deepEqual([...day.rows.entries()].map(([s, r]) => [s, r.zt, r.boards, r.pct]), [["sz000521", true, 2, null], ["sh600001", true, 1, null]]);
  const old = [{ date: "2026-12-08", rows: new Map() }];
  assert.deepEqual(withSettledPrev(old, ladder(), UNIVERSE).map((d) => d.date), ["2026-12-08", "2026-12-09"]);
  assert.equal(withSettledPrev(old, ladder({ settled: false }), UNIVERSE), old, "没定稿不补");
  assert.equal(withSettledPrev(old, null, UNIVERSE), old);
  const has = [{ date: "2026-12-09", rows: new Map() }];
  assert.equal(withSettledPrev(has, ladder(), UNIVERSE), has, "已经有那天的记录不补");
});
