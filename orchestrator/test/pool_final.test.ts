/**
 * 涨停池定稿时刻:取数层(按日期存一份、所有进程共读)、取数快照、复盘数据仓、收盘取数、战法面板必须是同一个时刻。
 *
 * 2026-12-09:好当家 15:00:00 收盘那一刻回封,15:28 的涨停池里还没有它。复盘侧栏的连板天梯是 15:28 取的(52),
 * 被快照(cache_settles_at 15:00)和数据仓(16:00 定稿)当成定稿冻住;盘面是后来另取的(53)。哪一层早于取数层定稿,
 * 那一层就可能把收盘后还在变的那份名单冻住,侧栏、盘面、近 5 天热度、情绪历史的涨停家数又会对不上。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { POOL_FINAL_HM } from "../src/finance/shortline/settle_clock.ts";
import { SETTLE_HM, settleHmOf } from "../src/finance/review_archive.ts";
import { CLOSE_FETCH_ENDPOINTS } from "../src/finance/shortline/close_fetch.ts";
import { FINANCE_SCHEDULE } from "../src/finance/schedule.ts";
import { marketWindow } from "../src/finance/stale_window.ts";
import { marketDataEnv } from "../src/service.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => fs.readFileSync(path.join(repo, rel), "utf8");

/** 读东财涨停 / 炸板 / 跌停 / 昨日涨停池的端点(取数层 sources/ 里调 S.zt_pool / S.pools / S.settled_pool / em._em_zt_api 的) */
const POOL_ENDPOINTS = [
  "em_zt_pool", "em_yzt_pool", "em_limit_up_sentiment", "cn_review_broken_pool",
  "cn_shortline_emotion", "cn_shortline_cycle", "cn_shortline_daily", "cn_shortline_settled", "cn_shortline_structure",
  "cn_shortline_ladder", "cn_shortline_facts", "cn_shortline_themes", "cn_shortline_firstboard",
  "cn_shortline_board_ladder", "cn_shortline_theme_rotation",
];

test("涨停池定稿时刻:取数层、战法面板和编排器同值", () => {
  assert.equal(POOL_FINAL_HM, "17:00");
  assert.match(read(".agents/skills/data-access/scripts/sources/eastmoney.py"), new RegExp(`^_FINAL_AFTER = "${POOL_FINAL_HM}"`, "m"));
  assert.match(read("backtest/tactics/panel.py"), new RegExp(`^POOL_FINAL_HM = "${POOL_FINAL_HM}"`, "m"));
});

test("读涨停池的端点:快照到取数层定稿以后才算定稿(之前取的过了点就重取)", () => {
  const reg = JSON.parse(read("datasources/registry.json")) as { endpoints: { id: string; cache_settles_at?: string }[] };
  for (const id of POOL_ENDPOINTS) {
    const ep = reg.endpoints.find((e) => e.id === id);
    assert.ok(ep, id);
    assert.equal(ep.cache_settles_at, `${POOL_FINAL_HM}+08:00`, id);
  }
  // 收盘取数存的快照都是读涨停池的:同样要定稿以后取
  for (const t of CLOSE_FETCH_ENDPOINTS) assert.ok(POOL_ENDPOINTS.includes(t.endpoint), t.endpoint);
});

test("复盘数据仓:带涨停池读数的面板不早于定稿时刻进仓", () => {
  for (const id of ["review_tiers", "shortline_limit_trend", "shortline_history", "review_sentiment_rhythm", "news_review",
    "page_shortline", "page_shortline_ladder", "page_shortline_rotation", "page_shortline_cycle", "page_review_limits"]) {
    assert.ok(SETTLE_HM[id], id);
    assert.ok(settleHmOf(id) >= POOL_FINAL_HM, `${id} ${settleHmOf(id)}`);
  }
});

test("定时任务:收盘取数在定稿以后跑,战法面板、模式账本排在它后面", () => {
  const at = Object.fromEntries(FINANCE_SCHEDULE.jobs.map((j) => [j.id, j.at]));
  assert.ok(at.shortline_close_fetch! > POOL_FINAL_HM, at.shortline_close_fetch);
  assert.ok(at.tactics_panel_update! > at.shortline_close_fetch!);
  assert.ok(at.tactics_mode_books! > at.tactics_panel_update!);
});

test("先回旧:定稿前取的旧快照不跨过定稿时刻顶上", () => {
  const ms = (hm: string) => Date.parse(`2026-12-09T${hm}:00+08:00`);
  assert.notEqual(marketWindow(ms("16:50")), marketWindow(ms("17:05")));
});

test("取数进程拿到的数据根就是本机数据根(定稿池子存在它下面的 shortline/day-pools)", () => {
  assert.deepEqual(marketDataEnv({ dataRoot: "/data/local" }), { VRA_DATA_ROOT: path.resolve("/data/local") });
});
