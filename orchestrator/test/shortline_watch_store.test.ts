import assert from "node:assert/strict";
import { BACKGROUND_PROCESS_ENV } from "../src/background_services.ts";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import zlib from "node:zlib";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import "../src/finance/register.ts";
import "../src/finance/register_tasks.ts";
import { ServiceError, type ServiceContext } from "../src/service.ts";
import type { MarketQuote } from "../src/finance/shortline/market_scan.ts";
import { auctionCandidates, auctionFixed, auctionMatching, auctionRebuilt, readAuction, saveAuction, type AuctionData } from "../src/finance/shortline/watch_auction.ts";
import { DEFAULT_WATCH_CONFIG as CFG, watchConfig, watchConfigAct, watchConfigView } from "../src/finance/shortline/watch_config.ts";
import { PERSONAL_KIND, appendEvents, detectEvents, eventStateFile, eventsFile, loadEvents, loadEventState, newEventState, pushPersonalEvents, resetWatchEvents, saveEventState, updatePersonal, watchEvents, type EventSnap, type WatchEvent } from "../src/finance/shortline/watch_events.ts";
import { docKind, setUserStoreBackend, userStore } from "../src/user_store.ts";
import { REPLAY_PANELS, appendFrame, frameAt, framesOf, framesOfAsync, replayCacheStats, replayDays, replayFile, resetReplay, watchReplay, type ReplayFrame } from "../src/finance/shortline/watch_replay.ts";
import { ByteLru } from "../src/finance/shortline/byte_lru.ts";
import {
  BUILTIN_ID, BUILTIN_LAYOUT, LAYOUTS_MAX, LOCK_RECORDS_KEEP, UNLOCK_PHRASE, CALENDAR_UNKNOWN_NOTE, PICKS_MAX, lockStateOf, normalizeDoc, scheduleAt, segmentEnd, watchLayout, watchLayouts, watchLayoutsAct, watchLock, watchLockAct, watchPicks, watchPicksAct,
} from "../src/finance/shortline/watch_store.ts";
import { listViews, runView, runViewAction } from "../src/views.ts";

const signal = new AbortController().signal;
const tmpCtx = (): ServiceContext => ({ repoRoot: process.cwd(), dataRoot: fs.mkdtempSync(path.join(os.tmpdir(), "vra-wstore-")), python: "python3", node: process.execPath });
const clean = (ctx: ServiceContext) => { fs.rmSync(ctx.dataRoot, { recursive: true, force: true }); resetReplay(); resetWatchEvents(); };
const sh = (hm: string, day = "2026-10-12") => new Date(`${day}T${hm}:00+08:00`);   // 2026-10-12 周一
const bad = (re: RegExp) => (e: unknown) => e instanceof ServiceError && re.test(e.message);

test("六个新视图都登记了", () => {
  const ids = new Set(listViews().map((v) => v.id));
  for (const id of ["shortline_watch_themes", "shortline_watch_positions", "shortline_watch_replay", "shortline_watch_lock", "shortline_watch_layouts", "shortline_watch_config"]) assert.ok(ids.has(id), id);
});

// ---------------------------------------------------------------- 封盘

const TD = { is: true, basis: "calendar" as const };
const WINDOWS = [{ start: "13:00", end: "15:00" }, { start: "09:30", end: "11:30" }];

test("封盘：判定在服务端——此刻封不封、封到几点、为什么；多段时段、午休照不照封、遮哪些形态；周末和休市不封", async () => {
  const ctx = tmpCtx();
  try {
    const v0 = await watchLock(ctx, {}, signal, sh("10:00"), TD);
    assert.deepEqual([v0.config.enabled, v0.state.locked, v0.state.reason, v0.records.length, v0.unlock_phrase, v0.unlock_reason_min], [false, false, "没有开启封盘", 0, "我确认解锁", 4]);
    assert.deepEqual(v0.config, { enabled: false, windows: [{ start: "09:00", end: "11:30" }, { start: "13:00", end: "15:00" }], lunch_locked: true, trading_days_only: true, pages: { board: true, feed: true, immersive: true } });
    const v1 = await watchLockAct(ctx, { action: "config", config: { enabled: true, windows: WINDOWS, lunch_locked: false, pages: { immersive: false } } }, signal, sh("09:00"), TD);
    assert.deepEqual(v1.config.windows.map((w) => w.start), ["09:30", "13:00"], "时段按开始时间排好");
    assert.deepEqual(v1.config.pages, { board: true, feed: true, immersive: false }, "没写的形态按遮算");
    assert.deepEqual([v1.state.locked, v1.state.reason, v1.state.pages], [false, "不在封盘时段", { board: false, feed: false, immersive: false }]);
    assert.deepEqual([v1.records[0]!.kind, v1.records[0]!.detail], ["config", "开启封盘；时段 09:30–11:30、13:00–15:00；午休不封；遮 看板"]);

    const mid = await watchLock(ctx, {}, signal, sh("10:00"), TD);
    assert.deepEqual([mid.state.locked, mid.state.source, mid.state.until, mid.state.until_hm, mid.state.reason], [true, "schedule", sh("11:30").toISOString(), "11:30", "封盘中，到 11:30"]);
    assert.deepEqual(mid.state.pages, { board: true, feed: true, immersive: false });
    assert.deepEqual([mid.state.trading_day, mid.state.trading_day_basis], [true, "calendar"]);
    assert.equal((await watchLock(ctx, {}, signal, sh("12:00"), TD)).state.locked, false, "午休不封");
    assert.equal((await watchLock(ctx, {}, signal, sh("15:00"), TD)).state.locked, false, "结束时刻那一分钟不算在内");
    assert.equal((await watchLock(ctx, {}, signal, sh("10:00", "2026-10-10"))).state.reason, "周末不封盘", "没有交易日历缓存时按星期几");
    assert.equal((await watchLock(ctx, {}, signal, sh("10:00"), { is: false, basis: "calendar" })).state.reason, "今天休市，不封盘");
    assert.equal((await runView(ctx, "shortline_watch_lock", {}, signal) as { unlock_phrase: string }).unlock_phrase, UNLOCK_PHRASE);

    // 午休照封：上午、午休、下午连成一段
    const cfg = { enabled: true, windows: WINDOWS, lunch_locked: true, trading_days_only: false, pages: { board: true, feed: false, immersive: false } };
    assert.deepEqual([scheduleAt(cfg, 10 * 60), scheduleAt(cfg, 12 * 60), scheduleAt(cfg, 14 * 60), scheduleAt(cfg, 15 * 60), scheduleAt(cfg, 9 * 60)], ["schedule", "lunch", "schedule", null, null]);
    assert.deepEqual([segmentEnd(cfg, 10 * 60), segmentEnd({ ...cfg, lunch_locked: false }, 10 * 60)], [15 * 60, 11 * 60 + 30]);
    const lunch = lockStateOf({ config: cfg, temp: null, unlocked_until: null }, sh("12:00"), TD);
    assert.deepEqual([lunch.locked, lunch.source, lunch.until_hm, lunch.reason], [true, "lunch", "15:00", "午休封盘中，到 15:00"]);
    assert.equal(lockStateOf({ config: cfg, temp: null, unlocked_until: null }, sh("10:00", "2026-10-10"), { is: false, basis: "weekday" }).locked, true, "关掉「只在交易日」后周末也封");
    const wide = { ...cfg, windows: [{ start: "09:00", end: "15:00" }], lunch_locked: false };
    assert.equal(scheduleAt(wide, 12 * 60), null, "时段盖住了午休，但午休不封");
    assert.equal(lockStateOf({ config: { ...cfg, pages: { board: false, feed: false, immersive: false } }, temp: null, unlocked_until: null }, sh("10:00"), TD).reason, "封盘时段内，但三种形态都没选要遮");

    for (const c of [{ enabled: "yes", windows: [] }, { enabled: true, windows: [{ start: "10:00", end: "09:00" }] }, { enabled: true, windows: [{ start: "9:30", end: "10:00" }] },
      { enabled: true, windows: Array(7).fill({ start: "09:30", end: "10:00" }) }, { enabled: true, windows: [], pages: { board: "是" } }, null])
      await assert.rejects(watchLockAct(ctx, { action: "config", config: c }, signal, sh("16:00"), TD), bad(/封盘配置不对/));
    await assert.rejects(watchLockAct(ctx, { action: "别的" }, signal), bad(/action 只能是/));
  } finally { clean(ctx); }
});

test("强制解锁：要一字不差的确认文字和至少 4 个字的原因；只解到当前这一段结束，下一段照封；封盘中不能改配置；都进记录", async () => {
  const ctx = tmpCtx();
  try {
    const config = { enabled: true, windows: WINDOWS, lunch_locked: false };
    await watchLockAct(ctx, { action: "config", config }, signal, sh("09:00"), TD);
    await assert.rejects(watchLockAct(ctx, { action: "config", config: { ...config, enabled: false } }, signal, sh("10:00"), TD), bad(/封盘中不能改封盘配置/));
    await assert.rejects(watchLockAct(ctx, { action: "unlock", confirm: "我确认", reason: "看一眼持仓" }, signal, sh("10:00"), TD), bad(/确认文字不对.*「我确认解锁」/));
    await assert.rejects(watchLockAct(ctx, { action: "unlock", confirm: UNLOCK_PHRASE, reason: "嗯" }, signal, sh("10:00"), TD), bad(/要写原因（至少 4 个字）/));
    await assert.rejects(watchLockAct(ctx, { action: "unlock", confirm: UNLOCK_PHRASE, reason: "x".repeat(201) }, signal, sh("10:00"), TD), bad(/原因太长/));
    assert.equal((await watchLock(ctx, {}, signal, sh("10:01"), TD)).state.locked, true, "失败的解锁什么都没改");
    assert.equal((await watchLock(ctx, {}, signal, sh("10:01"), TD)).records.length, 1, "失败的也不记");

    const un = await watchLockAct(ctx, { action: "unlock", confirm: UNLOCK_PHRASE, reason: "要撤一笔挂单" }, signal, sh("10:05"), TD);
    assert.deepEqual([un.state.locked, un.state.reason, un.state.unlocked_until], [false, "已强制解锁到这一段结束（11:30）", sh("11:30").toISOString()]);
    assert.deepEqual([un.records[0]!.kind, un.records[0]!.reason, un.records[0]!.at, un.records[0]!.detail], ["force_unlock", "要撤一笔挂单", sh("10:05").toISOString(), "强制解锁：这一段（到 11:30）不再封，之后的时段照封"]);
    assert.equal((await watchLock(ctx, {}, signal, sh("11:29"), TD)).state.locked, false);
    const pm = await watchLock(ctx, {}, signal, sh("13:30"), TD);
    assert.deepEqual([pm.state.locked, pm.state.until_hm, pm.state.unlocked_until], [true, "15:00", null], "下午那一段照封");
    await assert.rejects(watchLockAct(ctx, { action: "unlock", confirm: UNLOCK_PHRASE, reason: "现在没封" }, signal, sh("12:00"), TD), bad(/现在没有在封盘/));
    assert.deepEqual((await watchLock(ctx, {}, signal, sh("16:00"), TD)).records.map((r) => r.kind), ["force_unlock", "config"], "新的在前");
  } finally { clean(ctx); }
});

test("临时封盘：30 分钟、1 小时、到收盘；不看配置和休市，三种形态都遮；到点自己解开；强制解锁就是取消它；记录最多留 500 条", async () => {
  const ctx = tmpCtx();
  try {
    await assert.rejects(watchLockAct(ctx, { action: "lock", minutes: 0 }, signal), bad(/1–480/));
    await assert.rejects(watchLockAct(ctx, { action: "lock", minutes: 1.5 }, signal), bad(/1–480/));
    await assert.rejects(watchLockAct(ctx, { action: "lock", until: "close" }, signal, sh("15:00")), bad(/15:00 已经过了/));
    const off = { is: false, basis: "calendar" as const };
    const t = await watchLockAct(ctx, { action: "lock", minutes: 30, reason: "冷静一下" }, signal, sh("14:00"), off);
    assert.deepEqual([t.state.locked, t.state.source, t.state.until, t.state.until_hm, t.state.reason, t.temp!.reason], [true, "temp", sh("14:30").toISOString(), "14:30", "临时封盘中，到 14:30（冷静一下）", "冷静一下"]);
    assert.deepEqual(t.state.pages, { board: true, feed: true, immersive: true });
    assert.deepEqual([t.records[0]!.kind, t.records[0]!.detail, t.records[0]!.reason], ["temp_lock", "临时封盘 30 分钟（到 14:30）", "冷静一下"]);
    assert.equal((await watchLock(ctx, {}, signal, sh("14:29"), off)).state.locked, true);
    const after = await watchLock(ctx, {}, signal, sh("14:30"), off);
    assert.deepEqual([after.state.locked, after.temp], [false, null]);
    assert.equal((await watchLockAct(ctx, { action: "lock", minutes: 60 }, signal, sh("10:00"), TD)).state.until_hm, "11:00");
    const close = await watchLockAct(ctx, { action: "lock", until: "close" }, signal, sh("13:20"), TD);
    assert.deepEqual([close.state.until, close.records[0]!.detail, close.records[0]!.reason], [sh("15:00").toISOString(), "临时封盘到 15:00", null]);
    const un = await watchLockAct(ctx, { action: "unlock", confirm: UNLOCK_PHRASE, reason: "点错了的" }, signal, sh("13:25"), TD);
    assert.deepEqual([un.state.locked, un.temp, un.records[0]!.detail], [false, null, "强制解锁：取消临时封盘"]);

    // 时段封盘里又加了临时封盘：解锁把这一段也解开，不然解了等于没解
    await watchLockAct(ctx, { action: "config", config: { enabled: true, windows: WINDOWS } }, signal, sh("16:00"), TD);
    await watchLockAct(ctx, { action: "lock", minutes: 10 }, signal, sh("13:30"), TD);
    const both = await watchLockAct(ctx, { action: "unlock", confirm: UNLOCK_PHRASE, reason: "两层一起解" }, signal, sh("13:31"), TD);
    assert.deepEqual([both.state.locked, both.state.unlocked_until, both.records[0]!.detail], [false, sh("15:00").toISOString(), "强制解锁：取消临时封盘，并解开到 15:00 的这一段"]);

    const file = path.join(ctx.dataRoot, "shortline", "watch-lock.json");
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    j.records = Array.from({ length: LOCK_RECORDS_KEEP + 20 }, (_, i) => ({ at: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`, kind: "config", detail: `第 ${i} 条`, reason: null }));
    fs.writeFileSync(file, JSON.stringify(j));
    const many = await watchLockAct(ctx, { action: "lock", minutes: 5 }, signal, sh("16:00"), TD);
    assert.equal(many.records.length, LOCK_RECORDS_KEEP);
    assert.deepEqual([many.records[0]!.kind, many.records.at(-1)!.detail], ["temp_lock", "第 21 条"], "新的在前，最老的丢掉");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 模版

/** 页面的整份版面文档：面板清单、联动编号与设置、各联动编号选中的个股与题材，外加服务端不认识的键 */
const DOC = {
  items: [{ i: "themes", panel: "themes", x: 0, y: 0, w: 12, h: 8, minW: 6, link: 1, settings: { level: 2, sort: ["limit_up", "desc"] } }, { i: "members-a", panel: "theme_members", x: 12, y: 0, w: 12, h: 8, link: 1 }],
  links: { 1: { stock: { code: "000001", name: "票一" }, theme: "热题材", last: "theme" } },
  页面以后加的键: { 任意: [1, 2, 3] },
};

test("盯盘模版：整份版面文档原样存取（含联动选中和服务端不认识的键）；内置默认改不了删不了；带版本号的乐观锁；设默认、复制内置、删除、重置", async () => {
  const ctx = tmpCtx();
  try {
    const v0 = await watchLayouts(ctx);
    assert.deepEqual([v0.schema, v0.default_id, v0.layouts.length, v0.layouts[0]!.id, v0.layouts[0]!.builtin, v0.cols], [2, BUILTIN_ID, 1, BUILTIN_ID, true, 24]);
    assert.deepEqual(v0.limits, { layouts: 20, items: 80, doc_bytes: 262144, name: 30 });
    assert.deepEqual(normalizeDoc(structuredClone(BUILTIN_LAYOUT.doc)), BUILTIN_LAYOUT.doc, "内置模版自己过得了校验");
    for (const it of BUILTIN_LAYOUT.doc.items) assert.ok((it.x as number) + (it.w as number) <= 24 && it.link === 0, String(it.panel));

    const v1 = await watchLayoutsAct(ctx, { action: "save", name: " 我的一套 ", doc: DOC }, signal, sh("16:00"));
    const mine = v1.layouts[1]!;
    assert.deepEqual([mine.name, mine.version, mine.builtin, mine.updated_at, v1.default_id], ["我的一套", 1, false, sh("16:00").toISOString(), BUILTIN_ID]);
    assert.deepEqual(mine.doc, DOC, "一个键都不动");
    const one = await runView(ctx, "shortline_watch_layouts", { id: mine.id }, signal) as { layout: typeof mine; is_default: boolean };
    assert.deepEqual([one.layout.doc, one.is_default], [DOC, false], "落盘后读回来还是这一份");
    assert.equal((await watchLayout(ctx, BUILTIN_ID)).is_default, true);
    await assert.rejects(watchLayout(ctx, "没有"), (e: unknown) => e instanceof ServiceError && e.code === "not_found");

    const doc2 = { ...DOC, links: { 1: { stock: null, theme: "另一个题材", last: "theme" } } };
    const v2 = await watchLayoutsAct(ctx, { action: "save", id: mine.id, version: 1, name: "改名", doc: doc2 }, signal, sh("16:05"));
    assert.deepEqual([v2.layouts[1]!.name, v2.layouts[1]!.version, v2.layouts[1]!.doc.links], ["改名", 2, doc2.links]);
    await assert.rejects(watchLayoutsAct(ctx, { action: "save", id: mine.id, version: 1, name: "旧页面", doc: DOC }, signal), (e: unknown) => e instanceof ServiceError && e.code === "conflict" && /现在是第 2 版，你手上是第 1 版/.test(e.message));
    await assert.rejects(watchLayoutsAct(ctx, { action: "save", id: mine.id, name: "没带版本", doc: DOC }, signal), (e: unknown) => e instanceof ServiceError && e.code === "conflict" && /要带 version/.test(e.message));
    assert.equal((await watchLayout(ctx, mine.id)).layout.name, "改名", "被拒的写入什么都没改");
    await assert.rejects(watchLayoutsAct(ctx, { action: "save", id: BUILTIN_ID, version: 1, name: "动内置", doc: DOC }, signal), bad(/内置默认模版不能改/));
    await assert.rejects(watchLayoutsAct(ctx, { action: "delete", id: BUILTIN_ID }, signal), bad(/内置默认模版不能改/));
    await assert.rejects(watchLayoutsAct(ctx, { action: "set_default", id: "没有" }, signal), (e: unknown) => e instanceof ServiceError && e.code === "not_found");

    // 页面自己带 id 新建（本机已有的模版搬上来）
    const v3 = await watchLayoutsAct(ctx, { action: "save", id: "tpl-local_1", name: "搬上来的", doc: DOC }, signal);
    assert.deepEqual(v3.layouts.map((l) => [l.id === "tpl-local_1", l.version]).at(-1), [true, 1]);
    await assert.rejects(watchLayoutsAct(ctx, { action: "save", id: "有 空格", name: "x", doc: DOC }, signal), bad(/id 只能是/));

    const v4 = await runViewAction(ctx, "shortline_watch_layouts", { action: "set_default", id: mine.id }, signal) as typeof v0;
    assert.equal(v4.default_id, mine.id);
    assert.equal((await watchLayouts(ctx)).default_id, mine.id, "落盘了");
    const v5 = await watchLayoutsAct(ctx, { action: "delete", id: mine.id }, signal);
    assert.deepEqual([v5.default_id, v5.layouts.length], [BUILTIN_ID, 2], "删掉默认的那套：默认回到内置");

    const v6 = await watchLayoutsAct(ctx, { action: "copy_builtin" }, signal, sh("16:10"));
    const copy = v6.layouts.at(-1)!;
    assert.deepEqual([copy.name, copy.builtin, copy.version, copy.doc], ["默认模版 副本", false, 1, BUILTIN_LAYOUT.doc]);
    assert.notEqual(copy.id, BUILTIN_ID);
    assert.equal((await watchLayoutsAct(ctx, { action: "copy_builtin", name: "我的默认" }, signal)).layouts.at(-1)!.name, "我的默认");
    const v7 = await watchLayoutsAct(ctx, { action: "reset" }, signal);
    assert.deepEqual([v7.default_id, v7.layouts.map((l) => l.id)], [BUILTIN_ID, [BUILTIN_ID]]);
    assert.equal((await watchLayoutsAct(ctx, { action: "set_default", id: BUILTIN_ID }, signal)).default_id, BUILTIN_ID);
    assert.equal(fs.statSync(path.join(ctx.dataRoot, "shortline", "watch-layouts.json")).mode & 0o777, 0o600);
  } finally { clean(ctx); }
});

test("盯盘模版：改名仅更新名称、时间和版本，改名和删除校验版本，旧保存不能恢复已删除的模版", async () => {
  const ctx = tmpCtx();
  const id = "mine";
  const doc = { ...DOC, deck: true };
  const save = { action: "save", id, name: "原名", doc };
  const rename = { action: "rename", id, version: 1, name: " 盘前 " };
  const conflict = (e: unknown) => e instanceof ServiceError && e.code === "conflict";
  try {
    const first = await watchLayoutsAct(ctx, save, signal, sh("16:00"));
    await watchLayoutsAct(ctx, { action: "set_default", id });
    await assert.rejects(watchLayoutsAct(ctx, { ...rename, id: BUILTIN_ID }), bad(/内置默认模版不能改/));
    await assert.rejects(watchLayoutsAct(ctx, { ...rename, name: " " }), bad(/1–30 个字/));
    await assert.rejects(watchLayoutsAct(ctx, { ...rename, name: "长".repeat(31) }), bad(/1–30 个字/));
    await assert.rejects(watchLayoutsAct(ctx, { action: "rename", id, name: "未传版本" }), conflict);
    const changed = await watchLayoutsAct(ctx, { ...rename, doc: { items: [] } }, signal, sh("16:05"));
    assert.deepEqual(changed.layouts[1], { ...first.layouts[1], name: "盘前", version: 2, updated_at: sh("16:05").toISOString() });
    assert.equal(changed.default_id, id);
    await assert.rejects(watchLayoutsAct(ctx, rename), conflict);
    await assert.rejects(watchLayoutsAct(ctx, { action: "delete", id, version: 1 }), conflict);
    await assert.rejects(watchLayoutsAct(ctx, { action: "delete", id, version: "2" }), conflict);
    assert.deepEqual(await watchLayouts(ctx), changed);
    const gone = await runViewAction(ctx, "shortline_watch_layouts", { action: "delete", id, version: 2 }, signal);
    assert.deepEqual(gone, { ...first, layouts: [BUILTIN_LAYOUT] });
    await assert.rejects(watchLayoutsAct(ctx, { ...save, version: 2 }), conflict);
    await assert.rejects(watchLayoutsAct(ctx, { ...rename, version: 2 }), (e: unknown) => e instanceof ServiceError && e.code === "not_found");
    assert.deepEqual(await watchLayouts(ctx), gone, "改名或更新失败不会重新生成被删的模版");
    const created = await watchLayoutsAct(ctx, save);
    assert.equal(created.layouts[1]!.version, 1, "明确重建时不传版本");
    assert.deepEqual(await watchLayoutsAct(ctx, { action: "delete", id }), gone, "旧客户端不带版本仍能删除");
  } finally { clean(ctx); }
});

test("盯盘模版：同一用户内禁止新增重名，自动复制避开已用名称，并发创建只成功一次", async () => {
  const ctx = tmpCtx();
  const duplicate = (e: unknown) => e instanceof ServiceError && e.code === "bad_request" && /换个名字/.test(e.message);
  const save = { action: "save", name: "开盘", doc: DOC };
  try {
    const pair = await Promise.allSettled([watchLayoutsAct(ctx, save), watchLayoutsAct(ctx, { ...save, name: " 开盘　" })]);
    assert.equal(pair.filter(r => r.status === "fulfilled").length, 1);
    assert.ok(pair.some(r => r.status === "rejected" && duplicate(r.reason)));
    const other = await watchLayoutsAct(ctx, { ...save, id: "other", name: "开 盘" });
    for (const name of [" 开盘 ", BUILTIN_LAYOUT.name]) {
      await assert.rejects(watchLayoutsAct(ctx, { ...save, name }), duplicate);
      await assert.rejects(watchLayoutsAct(ctx, { ...save, id: "other", version: 1, name }), duplicate);
      await assert.rejects(watchLayoutsAct(ctx, { action: "rename", id: "other", version: 1, name }), duplicate);
      await assert.rejects(watchLayoutsAct(ctx, { action: "copy_builtin", name }), duplicate);
    }
    assert.deepEqual(await watchLayouts(ctx), other);
    await watchLayoutsAct(ctx, { action: "copy_builtin" });
    await watchLayoutsAct(ctx, { ...save, name: "默认模版 副本 2" });
    const copied = await watchLayoutsAct(ctx, { action: "copy_builtin" });
    assert.equal(copied.layouts.at(-1)!.name, "默认模版 副本 3");
  } finally { clean(ctx); }
});

test("盯盘模版：历史同名可以沿用原名更新和改成新名，改名后不能再改回占用中的名字", async () => {
  const ctx = tmpCtx();
  try {
    const original = await watchLayoutsAct(ctx, { action: "save", id: "a", name: "历史", doc: DOC });
    const legacy = { ...original, layouts: [original.layouts[1], { ...original.layouts[1], id: "b" }] };
    await userStore(ctx.dataRoot).docs.put("watch-layouts", "watch-layouts", JSON.stringify(legacy));
    const doc = { ...DOC, deck: false };
    await watchLayoutsAct(ctx, { action: "save", id: "a", version: 1, name: " 历史 ", doc });
    assert.deepEqual((await watchLayout(ctx, "a")).layout.doc, doc);
    const changed = await runViewAction(ctx, "shortline_watch_layouts", { action: "rename", id: "b", version: 1, name: "新的" }, signal) as typeof original;
    assert.deepEqual(changed.layouts.slice(1).map(l => [l.name, l.version]), [["历史", 2], ["新的", 2]]);
    await assert.rejects(watchLayoutsAct(ctx, { action: "rename", id: "b", version: 2, name: "历史" }), bad(/换个名字/));
    assert.deepEqual(await watchLayouts(ctx), changed);
  } finally { clean(ctx); }
});

test("盯盘模版：只校验基本形状和大小——面板要有面板名和位置、文档不能太大、套数有上限；面板里面的设置不看", async () => {
  const ctx = tmpCtx();
  try {
    const ok = { panel: "themes", x: 0, y: 0, w: 6, h: 4 };
    const save = (doc: unknown, name: unknown = "x") => watchLayoutsAct(ctx, { action: "save", name, doc }, signal);
    await assert.rejects(save({ items: [ok] }, ""), bad(/1–30 个字/));
    await assert.rejects(save({ items: [ok] }, "字".repeat(31)), bad(/1–30 个字/));
    await assert.rejects(save("不是对象"), bad(/doc 要是一个对象/));
    await assert.rejects(save([ok]), bad(/doc 要是一个对象/));
    await assert.rejects(save({ items: "不是数组" }), bad(/doc.items 要是数组/));
    await assert.rejects(save({ items: Array(81).fill(ok) }), bad(/最多 80 个面板/));
    await assert.rejects(save({ items: [ok, { ...ok, panel: "" }] }), bad(/第 2 个面板没有面板名/));
    await assert.rejects(save({ items: [ok, null] }), bad(/第 2 个面板要是一个对象/));
    await assert.rejects(save({ items: [{ ...ok, w: "6" }] }), bad(/第 1 个面板的 w 要是不小于 0 的数/));
    await assert.rejects(save({ items: [{ ...ok, y: -1 }] }), bad(/y 要是不小于 0 的数/));
    await assert.rejects(save({ items: [ok], links: [] }), bad(/doc.links 要是一个对象/));
    await assert.rejects(save({ items: [{ ...ok, settings: { blob: "x".repeat(300_000) } }] }), bad(/版面文档太大（最多 256 KB）/));
    assert.equal((await watchLayouts(ctx)).layouts.length, 1, "失败的保存什么都没落盘");
    const odd = await save({ items: [{ ...ok, panel: "页面新加的面板", link: 99, x: 30, settings: { 随便: null } }] });
    assert.deepEqual(odd.layouts[1]!.doc.items[0], { ...ok, panel: "页面新加的面板", link: 99, x: 30, settings: { 随便: null } }, "面板认不认识、联动编号、越不越界由页面自己管");
    for (let i = 1; i < LAYOUTS_MAX; i++) await save({ items: [ok] }, `第 ${i} 套`);
    await assert.rejects(save({ items: [ok] }, "多一套"), bad(/最多存 20 套模版/));
    await assert.rejects(watchLayoutsAct(ctx, { action: "copy_builtin" }, signal), bad(/最多存 20 套模版/));
    await assert.rejects(watchLayoutsAct(ctx, { action: "别的" }, signal), bad(/action 只能是/));
    // 旧结构（schema 1）的文件不认，当没存过
    fs.writeFileSync(path.join(ctx.dataRoot, "shortline", "watch-layouts.json"), JSON.stringify({ schema: 1, default_id: "a", layouts: [{ id: "a", name: "旧", panels: [] }] }));
    assert.deepEqual((await watchLayouts(ctx)).layouts.map((l) => l.id), [BUILTIN_ID]);
  } finally { clean(ctx); }
});

test("封盘的交易日判定：没有日历缓存就去取官方交易日历——工作日的法定节假日不算交易日、不封；取不到才按星期几估，并写明节假日可能被误封", async () => {
  const ctx = tmpCtx();
  try {
    const config = { enabled: true, windows: [{ start: "09:00", end: "15:00" }] };
    await watchLockAct(ctx, { action: "config", config }, signal, sh("08:00"), TD);
    let calls = 0;
    const calendar = (isOpen: boolean, period: string, last: string) => (async (_c: ServiceContext, req: { endpoint: string }) => {
      calls++;
      assert.equal(req.endpoint, "fetch_trade_calendar");
      return { envelope: { status: "ok", evidence: [{ field: "last_trading_day", value: last }, { field: "previous_trading_day", value: "2026-09-29" },
        { field: "is_today_trading_day", value: isOpen, period }, { field: "session_phase", value: isOpen ? "trading" : "non_trading_day" }] } };
    }) as unknown as NonNullable<Parameters<typeof watchLock>[5]>;

    // 2026-10-01 是周四，国庆休市
    const holiday = await watchLock(ctx, {}, signal, sh("10:00", "2026-10-01"), undefined, calendar(false, "2026-10-01", "2026-09-30"));
    assert.deepEqual([holiday.state.trading_day, holiday.state.trading_day_basis, holiday.state.trading_day_note, holiday.state.locked, holiday.state.reason], [false, "calendar", null, false, "今天休市，不封盘"]);
    assert.equal(calls, 1, "没有缓存：主动取了一次日历");

    // 正常交易日：日历说开市，照封
    const open = await watchLock(ctx, {}, signal, sh("10:00", "2026-10-12"), undefined, calendar(true, "2026-10-12", "2026-10-12"));
    assert.deepEqual([open.state.trading_day, open.state.trading_day_basis, open.state.locked, open.state.reason], [true, "calendar", true, "封盘中，到 15:00"]);

    // 日历取不到：按星期几估，如实标明
    calls = 0;
    const down = (async () => { calls++; throw new Error("源站挂了"); }) as unknown as NonNullable<Parameters<typeof watchLock>[5]>;
    const guess = await watchLock(ctx, {}, signal, sh("10:00", "2026-10-01"), undefined, down);
    assert.deepEqual([guess.state.trading_day, guess.state.trading_day_basis, guess.state.trading_day_note, guess.state.locked], [true, "weekday", CALENDAR_UNKNOWN_NOTE, true]);
    assert.equal(guess.state.reason, `封盘中，到 15:00；${CALENDAR_UNKNOWN_NOTE}`, "按星期几估出来的封盘，理由里写明节假日可能被误封");
    // 后台在别的进程里取日历：这里只读共用的那份，还没有就先按星期几估，不等也不去取
    calls = 0;
    process.env[BACKGROUND_PROCESS_ENV] = "separate";
    try {
      const reader = await watchLock(ctx, {}, signal, sh("10:00", "2026-10-01"), undefined, down);
      assert.deepEqual([reader.state.trading_day_basis, reader.state.trading_day_note, calls], ["weekday", CALENDAR_UNKNOWN_NOTE, 0]);
    } finally { delete process.env[BACKGROUND_PROCESS_ENV]; }
    // 日期对不上的日历（源站回的是别的日子）不拿来用
    const stale = await watchLock(ctx, {}, signal, sh("10:00", "2026-10-01"), undefined, calendar(true, "2026-09-30", "2026-09-30"));
    assert.equal(stale.state.trading_day_basis, "weekday");

    // 周末：不用问日历
    calls = 0;
    const sat = await watchLock(ctx, {}, signal, sh("10:00", "2026-10-10"), undefined, down);
    assert.deepEqual([sat.state.trading_day, sat.state.locked, sat.state.reason, sat.state.trading_day_note, calls], [false, false, "周末不封盘", null, 0]);
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 规则配置

test("规则配置视图：存的是叠到默认值上的完整配置；等级规则打乱了按档位重排；文件坏了用默认值；reset 恢复", async () => {
  const ctx = tmpCtx();
  try {
    const v0 = await watchConfigView(ctx);
    assert.deepEqual([v0.customized, v0.file, v0.config], [false, "shortline/watch-config.json", CFG]);
    const v1 = await watchConfigAct(ctx, { action: "save", config: { gate: { long_min: 5, morning_at: "10:00" }, grades: { rules: [...CFG.grades.rules].reverse() }, 乱写: 1 } });
    assert.deepEqual([v1.customized, v1.config.gate.long_min, v1.config.gate.morning_at, v1.config.gate.short_max], [true, 5, "10:00", 1]);
    assert.deepEqual(v1.config.grades.rules.map((r) => r.grade), [5, 4, 3, 2]);
    assert.deepEqual(v1.defaults, CFG);
    const configFile = path.join(ctx.dataRoot, "shortline", "watch-config.json");
    assert.ok(!("乱写" in JSON.parse(fs.readFileSync(configFile, "utf8"))));
    assert.equal((await watchConfig(ctx)).gate.long_min, 5);
    // 旧版把多空门槛写成分数（60 / 40）：对不上判据条数，退回默认的 4 / 1
    fs.writeFileSync(configFile, JSON.stringify({ gate: { long_min: 60, short_max: 40 } }));
    const old = await watchConfig(ctx);
    assert.deepEqual([old.gate.long_min, old.gate.short_max], [4, 1]);
    await assert.rejects(watchConfigAct(ctx, { action: "save", config: [] }), bad(/config 要是一个对象/));
    await assert.rejects(watchConfigAct(ctx, { action: "别的" }), bad(/save 或 reset/));
    fs.writeFileSync(configFile, "{坏的");
    assert.deepEqual(await watchConfig(ctx), CFG);
    const v2 = await runViewAction(ctx, "shortline_watch_config", { action: "reset" }, signal) as typeof v0;
    assert.deepEqual([v2.customized, v2.config], [false, CFG]);
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 回放帧

const frame = (t: string, o: Partial<ReplayFrame> = {}): ReplayFrame => ({ t, at: `2026-10-12T00:00:00.000Z`, indices: null, breadth: null, themes: null, theme_limits: null, ranks: null, flow: null, gate: { score: 50, band_label: "中性", verdict_label: "震荡（按规则）" }, vane: null, dragon: null, ...o });

test("回放帧：一分钟最多一帧（先到的留下），09:25 之前不记；按日分文件，只留最近几个有帧的交易日", () => {
  const ctx = tmpCtx();
  try {
    assert.equal(appendFrame(ctx.dataRoot, "2026-10-12", frame("09:24"), 20), false);
    assert.equal(appendFrame(ctx.dataRoot, "2026/10/12", frame("09:30"), 20), false);
    assert.equal(appendFrame(ctx.dataRoot, "2026-10-12", frame("0930"), 20), false);
    assert.equal(appendFrame(ctx.dataRoot, "2026-10-12", frame("09:31", { rebuilt: true }), 20), true);
    assert.equal(appendFrame(ctx.dataRoot, "2026-10-12", frame("09:25"), 20), true);
    assert.equal(appendFrame(ctx.dataRoot, "2026-10-12", frame("09:31", { gate: null }), 20), false, "这一分钟已经有帧");
    assert.deepEqual(framesOf(ctx.dataRoot, "2026-10-12").map((f) => [f.t, f.rebuilt ?? false]), [["09:25", false], ["09:31", true]], "按时间排好");
    assert.equal(fs.statSync(replayFile(ctx.dataRoot, "2026-10-12")).mode & 0o777, 0o600);
    fs.appendFileSync(replayFile(ctx.dataRoot, "2026-10-12"), "{坏行\n");
    resetReplay();
    assert.equal(framesOf(ctx.dataRoot, "2026-10-12").length, 2, "坏行跳过");

    assert.deepEqual(frameAt(ctx.dataRoot, "2026-10-12", "09:31")!.exact, true);
    assert.deepEqual([frameAt(ctx.dataRoot, "2026-10-12", "10:00")!.frame.t, frameAt(ctx.dataRoot, "2026-10-12", "10:00")!.exact], ["09:31", false], "不晚于那一分钟的最近一帧");
    assert.deepEqual([frameAt(ctx.dataRoot, "2026-10-12", "09:00")!.frame.t, frameAt(ctx.dataRoot, "2026-10-12", "09:00")!.exact], ["09:25", false]);
    assert.equal(frameAt(ctx.dataRoot, "2026-10-13", "10:00"), null);

    for (const d of ["2026-10-13", "2026-10-14", "2026-10-15"]) appendFrame(ctx.dataRoot, d, frame("09:30"), 3);
    assert.deepEqual(replayDays(ctx.dataRoot), ["2026-10-13", "2026-10-14", "2026-10-15"], "保留 3 天：最老的那天删掉");
  } finally { clean(ctx); }
});

test("回放视图：不带参数列有帧的日子和每个面板支不支持；带日期列时间；带时间取帧；没有帧说原因，不给空帧", async () => {
  const ctx = tmpCtx();
  try {
    const empty = await watchReplay(ctx, {}) as { days: unknown[]; panels: typeof REPLAY_PANELS; start: string };
    assert.deepEqual([empty.days, empty.start], [[], "09:25"]);
    const off = empty.panels.filter((p) => !p.supported);
    assert.deepEqual(off.map((p) => p.id), ["positions"]);
    for (const p of off) assert.ok(p.reason && p.reason.length > 8, `${p.id} 写明了为什么不支持`);
    for (const p of empty.panels.filter((x) => x.supported)) assert.equal(p.reason, null);
    assert.match(off.find((p) => p.id === "positions")!.reason!, /持仓只在本机实时计算，不落帧/);

    appendFrame(ctx.dataRoot, "2026-10-12", frame("09:30"), 20);
    appendFrame(ctx.dataRoot, "2026-10-12", frame("09:31", { rebuilt: true, approx: ["近似"] }), 20);
    const idx = await runView(ctx, "shortline_watch_replay", {}, signal) as { days: unknown[] };
    assert.deepEqual(idx.days, [{ date: "2026-10-12", frames: 2, first: "09:30", last: "09:31", rebuilt: 1 }]);
    const day = await watchReplay(ctx, { date: "2026-10-12" }) as { times: string[]; rebuilt: number; reason: string | null };
    assert.deepEqual([day.times, day.rebuilt, day.reason], [["09:30", "09:31"], 1, null]);
    const none = await watchReplay(ctx, { date: "2026-10-09" }) as { times: string[]; reason: string | null };
    assert.deepEqual(none.times, []);
    assert.match(none.reason!, /没有留下回放帧/);
    const hit = await watchReplay(ctx, { date: "2026-10-12", time: "09:45" }) as { time: string; exact: boolean; frame: ReplayFrame };
    // 回填帧取出来时用分钟池补读数；这个数据根里没有分钟池，原样返回并写明补不上
    assert.deepEqual([hit.time, hit.exact, hit.frame.approx], ["09:31", false, ["近似", "分钟池里没有 2026-10-12 的分钟线，昨日梯队、题材涨停、昨日风向标、龙头逐只的报价补不上"]]);
    await assert.rejects(watchReplay(ctx, { date: "2026-10-09", time: "09:45" }), (e: unknown) => e instanceof ServiceError && e.code === "not_found");
    await assert.rejects(watchReplay(ctx, { date: "20261012" }), bad(/YYYY-MM-DD/));
    await assert.rejects(watchReplay(ctx, { date: "2026-10-12", time: "945" }), bad(/HH:MM/));
  } finally { clean(ctx); }
});

test("回放帧：以前存下的那些 23 档全是 0 的涨跌分布（撮合那一刻东财还没给出），读的时候当没有；有数的原样", async () => {
  const ctx = tmpCtx();
  try {
    const dist = (up: number) => ({ bins: [{ key: "up0", label: "0~2%", count: up, side: "up" as const, limit: false }], up, flat: 0, down: 0, total: up });
    const at = (t: string, up: number) => frame(t, {
      breadth: { up: 875, down: 4104, flat: 605, up_ratio: 15.67, limit_up: 6, limit_down: 33, amount_yuan: 1e10, bins: [["up0", up]] },
      board: { breadth: { date: "2026-10-12", dist: dist(up), dist_reason: null, volume: {} as never, notes: [] }, themes: null, ranks: null, vane: null } });
    fs.mkdirSync(path.dirname(replayFile(ctx.dataRoot, "2026-10-12")), { recursive: true });
    fs.writeFileSync(replayFile(ctx.dataRoot, "2026-10-12"), [at("09:25", 0), at("09:27", 819)].map((f) => JSON.stringify(f)).join("\n") + "\n");
    const [first, next] = await framesOfAsync(ctx.dataRoot, "2026-10-12");
    assert.deepEqual([first!.board!.breadth!.dist, first!.board!.breadth!.dist_reason, first!.breadth!.bins, first!.breadth!.down], [null, "东财还没给出涨跌家数", null, 4104], "家数是全市场扫描数的，照留");
    assert.deepEqual([next!.board!.breadth!.dist!.total, next!.breadth!.bins], [819, [["up0", 819]]]);
  } finally { clean(ctx); }
});

test("回放解压不卡事件循环:压好的那天异步解开、边解析边让出;缓存按字节封顶、按最近使用丢;追加一帧原地更新缓存", async () => {
  const ctx = tmpCtx();
  try {
    // 一天 300 帧、每帧约 20 KB 的压好的文件(换日后的样子)
    const pad = "x".repeat(20_000);
    const lines = Array.from({ length: 300 }, (_, i) => JSON.stringify(frame(`${String(9 + Math.floor((30 + i) / 60)).padStart(2, "0")}:${String((30 + i) % 60).padStart(2, "0")}`, { approx: [pad] }))).join("\n") + "\n";
    fs.mkdirSync(path.dirname(replayFile(ctx.dataRoot, "2026-10-12")), { recursive: true });
    fs.writeFileSync(`${replayFile(ctx.dataRoot, "2026-10-12")}.gz`, zlib.gzipSync(lines));
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 0);
    const pending = watchReplay(ctx, { date: "2026-10-12", time: "11:00" }) as Promise<{ time: string; exact: boolean }>;
    const hit = await pending;
    clearInterval(timer);
    assert.deepEqual([hit.time, hit.exact], ["11:00", true]);
    assert.ok(ticks >= 3, `解压和解析期间别的回调照常跑(跑了 ${ticks} 次)`);
    const stats = replayCacheStats();
    assert.equal(stats.days, 1);
    assert.ok(stats.bytes >= lines.length * 3 * 0.9, "按文本长度估算占用");

    // 同时打开同一天:只解一份(第二个请求直接命中缓存或等同一个结果)
    resetReplay();
    const [a, b] = await Promise.all([framesOfAsync(ctx.dataRoot, "2026-10-12"), framesOfAsync(ctx.dataRoot, "2026-10-12")]);
    assert.equal(a, b, "同一份解析结果");

    // 列日子只要概要:不为它把帧留在内存
    resetReplay();
    const idx = await watchReplay(ctx, {}) as { days: { frames: number }[] };
    assert.equal(idx.days[0]!.frames, 300);
    assert.equal(replayCacheStats().days, 0, "列日子不留帧");

    // 今天的未压文件:追加一帧原地更新缓存,下一次读不重读文件
    appendFrame(ctx.dataRoot, "2026-10-13", frame("09:30"), 20);
    const before = framesOf(ctx.dataRoot, "2026-10-13");
    appendFrame(ctx.dataRoot, "2026-10-13", frame("09:31"), 20);
    const after = framesOf(ctx.dataRoot, "2026-10-13");
    assert.equal(after, before, "还是缓存里那一份(原地插进去了)");
    assert.deepEqual(after.map((f) => f.t), ["09:30", "09:31"]);
    resetReplay();
    assert.deepEqual(framesOf(ctx.dataRoot, "2026-10-13").map((f) => f.t), ["09:30", "09:31"], "文件里也是两帧");
  } finally { clean(ctx); }
});

test("回放缓存的封顶:超过字节上限从最久没用的那份丢,单份超上限也留着最近这一份", () => {
  const lru = new ByteLru<string>(100, 3);
  lru.set("a", 1, "A", 40);
  lru.set("b", 1, "B", 40);
  assert.equal(lru.get("a", 1), "A", "a 刚用过");
  lru.set("c", 1, "C", 40);
  assert.equal(lru.get("b", 1), undefined, "超了 100:丢最久没用的 b");
  assert.equal(lru.get("a", 1), "A");
  assert.equal(lru.get("a", 2), undefined, "修改时间变了就不认");
  lru.set("big", 1, "BIG", 500);
  assert.deepEqual([lru.size, lru.get("big", 1)], [1, "BIG"]);
  lru.update("big", 2, 50);
  assert.deepEqual([lru.bytes, lru.get("big", 2)], [50, "BIG"]);
});

// ---------------------------------------------------------------- 事件源

const T0 = sh("10:00").getTime();
const snap = (sec: number, o: Partial<EventSnap> = {}): EventSnap => {
  const d = new Date(T0 + sec * 1000);
  const hms = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(d);
  return { t: d.getTime(), hms, indices: [{ symbol: "sh000001", name: "上证指数", price: 3000 }], limit_up: 30, limit_down: 5, grades: [{ code: "ptA", name: "甲", grade: 2, label: "零星" }],
    top: [{ code: "ptA", name: "甲", limit_up: 4 }], vane: [{ code: "000001", name: "票一", theme: "甲", limit: null }], ...o };
};

test("涨跌停家数突变：按读数自己的时刻算隔了多久；同一份读数不重复比；换了数法重新起算，不把两种数法的差当成突变", () => {
  const st = newEventState();
  const go = (sec: number, up: number, down: number, at = sec, from = "东财池") => detectEvents(st, snap(sec, { limit_up: up, limit_down: down, limit_at: T0 + at * 1000, limit_from: from }), CFG).map((e) => e.msg);
  assert.deepEqual(go(0, 30, 20, -10), []);
  assert.deepEqual(go(5, 30, 20, -10), [], "还是同一份");
  assert.deepEqual(go(60, 30, 25, 50), ["跌停家数 1 分钟内增加 5 家，现在 25 家"]);
  assert.deepEqual(go(400, 30, 25, 390), []);
  assert.deepEqual(go(430, 41, 32, 430, "扫描"), [], "东财那份断了、改成自己数，多出来的几只不是突变");
  assert.deepEqual(go(460, 41, 32, 460, "扫描"), []);
  assert.deepEqual(go(490, 30, 25, 485), [], "换回来也一样");
  assert.deepEqual(go(550, 40, 25, 545), ["涨停家数 1 分钟内增加 10 家，现在 40 家"]);
});

test("事件源：第一轮只记状态不出事件；指数急拉急跌、涨跌停家数突变、等级升降、新题材、风向标涨跌停各出一条，写的是已经发生的事", () => {
  const st = newEventState();
  assert.deepEqual(detectEvents(st, snap(0, { vane: [{ code: "000001", name: "票一", theme: "甲", limit: "up" }], grades: [{ code: "ptA", name: "甲", grade: 5, label: "主线" }] }), CFG), [], "刚启动时看到的涨停、主线不是此刻发生的");
  const st2 = newEventState();
  detectEvents(st2, snap(0), CFG);
  assert.deepEqual(detectEvents(st2, snap(30), CFG), [], "没变化不出事件");
  const ev = detectEvents(st2, snap(90, {
    indices: [{ symbol: "sh000001", name: "上证指数", price: 3015 }], limit_up: 42, limit_down: 11,
    grades: [{ code: "ptA", name: "甲", grade: 4, label: "强势" }], top: [{ code: "ptB", name: "乙", limit_up: 6 }, { code: "ptA", name: "甲", limit_up: 4 }, { code: "ptC", name: "丙", limit_up: 2 }],
    vane: [{ code: "000001", name: "票一", theme: "甲", limit: "up" }],
  }), CFG);
  assert.deepEqual(ev.map((e) => [e.kind, e.title, e.msg]), [
    ["market", "上证指数急拉", "上证指数 2 分钟内急拉 +0.50%"],
    ["market", "涨停家数增加", "涨停家数 2 分钟内增加 12 家，现在 42 家"],
    ["market", "跌停家数增加", "跌停家数 2 分钟内增加 6 家，现在 11 家"],
    ["grade", "题材等级升档", "题材「甲」升到强势（4 档）"],
    ["new_theme", "新题材", "题材「乙」进入涨停家数前 5（第 1，涨停 6 只）"],
    ["vane_limit", "风向标涨停", "风向标 票一（甲）到了涨停价"],
  ]);
  assert.deepEqual([ev[0]!.ts, ev[0]!.id, ev[3]!.theme, ev[5]!.code], ["10:01:30", "market|index|sh000001|急拉|10:01", "ptA", "000001"]);
  for (const e of ev) assert.doesNotMatch(e.msg, /建议|可以|应该|关注|机会|买|卖/, e.msg);

  const down = detectEvents(st2, snap(240, { indices: [{ symbol: "sh000001", name: "上证指数", price: 2990 }], limit_up: 42, limit_down: 11, grades: [{ code: "ptA", name: "甲", grade: 2, label: "零星" }],
    vane: [{ code: "000001", name: "票一", theme: "甲", limit: "down" }] }), CFG);
  assert.deepEqual(down.map((e) => e.title), ["上证指数急跌", "风向标跌停"], "题材刚掉档、还没稳住：先不记");
  const held = detectEvents(st2, snap(365, { limit_up: 42, limit_down: 11, grades: [{ code: "ptA", name: "甲", grade: 2, label: "零星" }], vane: [{ code: "000001", name: "票一", theme: "甲", limit: "down" }] }), CFG);
  assert.deepEqual(held.map((e) => [e.title, e.msg, e.id]), [["题材等级降档", "题材「甲」掉出强势，现在 2 档（零星）", "grade|ptA|down2|10:06"]], "连续 2 分钟都在低档才记");
});

test("指数急拉急跌的线按各指数平常的波动分开：上证动 0.2% 就记，科创 50 动 0.45% 还算平常", () => {
  const idx = (over: Record<string, number>) => ({ indices: Object.entries({ sh000001: 3000, sz399006: 2000, sh000688: 1000, ...over }).map(([symbol, price]) => ({ symbol, name: { sh000001: "上证指数", sz399006: "创业板指", sh000688: "科创50" }[symbol]!, price })) });
  const after = (over: Record<string, number>) => { const st = newEventState(); detectEvents(st, snap(0, idx({})), CFG); return detectEvents(st, snap(90, idx(over)), CFG).map((e) => e.msg); };
  assert.deepEqual(after({ sh000001: 2993.7 }), ["上证指数 2 分钟内急跌 -0.21%"]);
  assert.deepEqual(after({ sh000688: 1004.5, sz399006: 2009 }), [], "都是 +0.45%：对这两个指数不算急");
  assert.deepEqual(after({ sh000688: 1006.1, sz399006: 2010.2 }), ["创业板指 2 分钟内急拉 +0.51%", "科创50 2 分钟内急拉 +0.61%"]);
});

test("事件源：冷却时间内同一件事不重复记；等级在低档之间变不记；09:35 前进前列的题材不算新题材；涨跌停家数取不到时不比", () => {
  const st = newEventState();
  detectEvents(st, snap(0), CFG);
  const up = (sec: number, price: number) => detectEvents(st, snap(sec, { indices: [{ symbol: "sh000001", name: "上证指数", price }] }), CFG).map((e) => e.title);
  assert.deepEqual(up(90, 3015), ["上证指数急拉"]);
  assert.deepEqual(up(150, 3030), [], "5 分钟冷却");
  assert.deepEqual(up(300, 3045), [], "还在冷却里");
  assert.deepEqual(up(90 + 301, 3080), ["上证指数急拉"], "冷却过了，和窗口里最早那一帧（300 秒那帧）比");

  const low = newEventState();
  detectEvents(low, snap(0, { grades: [{ code: "ptA", name: "甲", grade: 1, label: "沉寂" }] }), CFG);
  assert.deepEqual(detectEvents(low, snap(60), CFG), [], "1 档 → 2 档：两边都没到 4 档");

  const early = newEventState();
  const at = (hm: string, top: EventSnap["top"]) => detectEvents(early, { ...snap(0, { top }), t: sh(hm).getTime(), hms: `${hm}:00` }, CFG).map((e) => e.msg);
  at("09:31", [{ code: "ptA", name: "甲", limit_up: 4 }]);
  assert.deepEqual(at("09:33", [{ code: "ptB", name: "乙", limit_up: 5 }, { code: "ptA", name: "甲", limit_up: 4 }]), []);
  assert.deepEqual(at("09:40", [{ code: "ptB", name: "乙", limit_up: 5 }, { code: "ptA", name: "甲", limit_up: 4 }]), [], "09:35 前已经见过");
  assert.deepEqual(at("09:41", [{ code: "ptC", name: "丙", limit_up: 3 }, { code: "ptD", name: "丁", limit_up: 2 }]), ["题材「丙」进入涨停家数前 5（第 1，涨停 3 只）"], "不到 3 只涨停的不算");

  const gap = newEventState();
  detectEvents(gap, snap(0), CFG);
  assert.deepEqual(detectEvents(gap, snap(60, { limit_up: null, limit_down: null }), CFG), []);
  assert.deepEqual(detectEvents(gap, snap(120, { limit_up: 45, limit_down: 5 }), CFG).map((e) => e.title), ["涨停家数增加"]);
});

test("后台中途重启：接着重启前记到的往下判——报过的「新题材」不重报、到过的档不当第一次、重启那会儿才涨停的照记；换了日子或读不懂就从头认", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vra-wstate-")), day = "2026-10-12";
  const grade = (g: number, label: string) => ({ grades: [{ code: "ptA", name: "甲", grade: g, label }] });
  const both = { top: [{ code: "ptA", name: "甲", limit_up: 8 }, { code: "ptB", name: "乙", limit_up: 5 }] };
  const up = { vane: [{ code: "000001", name: "票一", theme: "甲", limit: "up" as const }] };
  try {
    const st = newEventState();
    detectEvents(st, snap(0), CFG);
    assert.deepEqual(detectEvents(st, snap(60, { ...grade(5, "主线"), ...both }), CFG).map((e) => e.title), ["题材等级升档", "新题材"]);
    saveEventState(root, day, st);
    assert.equal(fs.statSync(eventStateFile(root)).mode & 0o777, 0o600);
    fs.rmSync(eventStateFile(root)); saveEventState(root, day, st);
    assert.ok(!fs.existsSync(eventStateFile(root)), "没有新记的就不重写");
    st.topSeen.add("ptZ"); saveEventState(root, day, st);

    const back = loadEventState(root, day);
    assert.deepEqual(detectEvents(back, snap(120, { ...grade(4, "强势"), ...up }), CFG).map((e) => e.msg), ["风向标 票一（甲）到了涨停价"], "乙这会儿不在前几名、甲刚掉一档；风向标是重启那会儿涨停的");
    assert.deepEqual(detectEvents(back, snap(150, { ...grade(5, "主线"), ...both, ...up }), CFG), [], "乙回到前几名、甲回到主线：都不是第一次");
    assert.deepEqual(detectEvents(back, snap(200, { ...grade(4, "强势"), ...both, ...up }), CFG), []);
    assert.deepEqual(detectEvents(back, snap(321, { ...grade(4, "强势"), ...both, ...up }), CFG).map((e) => e.msg), ["题材「甲」从主线降到强势（4 档）"], "记得重启前已经报过「升到主线」");

    assert.equal(loadEventState(root, "2026-10-13").primed, false, "昨天的不用");
    fs.writeFileSync(eventStateFile(root), "{坏的");
    assert.deepEqual(loadEventState(root, day), newEventState());
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("事件流：公共事件落盘去重；持仓事件存进使用者自己的不外传文档、带 personal，不写进公共事件文件；过了当天即清；新的在前", async () => {
  const ctx = tmpCtx();
  try {
    assert.equal(docKind(PERSONAL_KIND).sealed, true, "持仓那一类是不外传的种类");
    const e = (id: string, at: string, o: Partial<WatchEvent> = {}): WatchEvent => ({ id, ts: at.slice(11, 19), at, kind: "market", title: "题", msg: `事 ${id}`, ...o });
    appendEvents(ctx.dataRoot, "2026-10-12", [e("a", "2026-10-12T02:00:00.000Z"), e("b", "2026-10-12T02:01:00.000Z")]);
    appendEvents(ctx.dataRoot, "2026-10-12", [e("b", "2026-10-12T02:01:00.000Z"), e("c", "2026-10-12T02:02:00.000Z"), e("p0", "2026-10-12T02:02:30.000Z", { kind: "position", personal: true })]);
    assert.deepEqual(loadEvents(ctx.dataRoot, "2026-10-12").map((x) => x.id), ["a", "b", "c"], "重复的不再写，带 personal 的不进公共事件文件");
    await pushPersonalEvents(ctx.dataRoot, "2026-10-12", [e("p1", "2026-10-12T02:03:00.000Z", { kind: "position", msg: "持仓 甲：跌破分时均价" })]);
    await pushPersonalEvents(ctx.dataRoot, "2026-10-12", [e("p1", "2026-10-12T02:03:00.000Z", { kind: "position" })]);
    const all = await watchEvents(ctx.dataRoot, "2026-10-12");
    assert.deepEqual(all.map((x) => [x.id, x.personal ?? false]), [["p1", true], ["c", false], ["b", false], ["a", false]]);
    assert.doesNotMatch(fs.readFileSync(eventsFile(ctx.dataRoot, "2026-10-12"), "utf8"), /持仓|p1|p0/);
    assert.ok(fs.existsSync(path.join(ctx.dataRoot, "shortline", "watch-personal", "2026-10-12.json")), "默认实现落在使用者自己的数据目录里");
    assert.deepEqual((await watchEvents(ctx.dataRoot, "2026-10-12", 2)).map((x) => x.id), ["p1", "c"]);
    assert.deepEqual(await watchEvents(ctx.dataRoot, "2026-10-13"), []);
    await pushPersonalEvents(ctx.dataRoot, "2026-10-13", [e("p2", "2026-10-13T02:00:00.000Z", { kind: "position" })]);
    assert.deepEqual((await watchEvents(ctx.dataRoot, "2026-10-12")).map((x) => x.id), ["c", "b", "a"], "换了一天：前一天的持仓事件清掉");
    assert.deepEqual((await userStore(ctx.dataRoot).docs.list(PERSONAL_KIND)).map((d) => d.id), ["2026-10-13"]);
    // 上限 300 条，留最新的
    await pushPersonalEvents(ctx.dataRoot, "2026-10-13", Array.from({ length: 320 }, (_, i) => e(`q${i}`, `2026-10-13T03:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`, { kind: "position" })));
    const kept = await watchEvents(ctx.dataRoot, "2026-10-13", 1000);
    assert.equal(kept.length, 300);
    assert.equal(kept[0]!.id, "q319");
    fs.appendFileSync(eventsFile(ctx.dataRoot, "2026-10-12"), "{坏行\n");
    assert.equal(loadEvents(ctx.dataRoot, "2026-10-12").length, 3);
  } finally { clean(ctx); }
});

test("持仓那一类换一个存储也一样：数据目录下不落文件", async () => {
  const ctx = tmpCtx();
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "vra-wstore-alt-"));
  setUserStoreBackend((root) => (root === ctx.dataRoot ? userStore(other) : null));
  try {
    const n = await updatePersonal(ctx.dataRoot, "2026-10-12", () => ({ events: [], tags: { "000001": ["x"] } }));
    assert.deepEqual(n, []);
    const fresh = await updatePersonal(ctx.dataRoot, "2026-10-12", (doc) => ({ events: doc.tags?.["000001"]?.includes("y") ? [] : [{ id: "position|000001|y|10:00", ts: "10:00:00", at: "2026-10-12T02:00:00.000Z", kind: "position", title: "持仓状态变化", msg: "持仓 甲：y" }], tags: { "000001": ["x", "y"] } }));
    assert.deepEqual(fresh.map((x) => [x.id, x.personal]), [["position|000001|y|10:00", true]]);
    assert.deepEqual((await watchEvents(ctx.dataRoot, "2026-10-12")).map((x) => x.msg), ["持仓 甲：y"]);
    assert.ok(!fs.existsSync(path.join(ctx.dataRoot, "shortline", "watch-personal")), "原数据目录下不落文件");
    assert.ok(fs.existsSync(path.join(other, "shortline", "watch-personal", "2026-10-12.json")));
  } finally { setUserStoreBackend(null); clean(ctx); fs.rmSync(other, { recursive: true, force: true }); }
});

test("持仓状态没变：只读一遍，不进读-改-写；变了才写", async () => {
  const ctx = tmpCtx();
  const real = userStore(ctx.dataRoot);
  let updates = 0;
  setUserStoreBackend((root) => (root === ctx.dataRoot ? { ...real, docs: { ...real.docs, update: (k, id, fn) => { updates++; return real.docs.update(k, id, fn); } } } : null));
  try {
    const poll = (tags: string[]) => updatePersonal(ctx.dataRoot, "2026-10-12", (doc) => ({
      events: doc.tags ? tags.filter((t) => !doc.tags!["600000"]?.includes(t)).map((t) => ({ id: `position|600000|${t}`, ts: "10:00:00", at: "2026-10-12T02:00:00.000Z", kind: "position" as const, title: "持仓状态变化", msg: t })) : [],
      tags: { "600000": tags },
    }));
    const version = async () => (await real.docs.get(PERSONAL_KIND, "2026-10-12"))!.version;
    assert.deepEqual(await poll(["x"]), []);
    assert.equal(updates, 1, "当天第一轮记下状态");
    const v = await version();
    for (let i = 0; i < 3; i++) assert.deepEqual(await poll(["x"]), []);
    assert.deepEqual([updates, await version()], [1, v], "没变：不写");
    assert.deepEqual((await poll(["x", "y"])).map((e) => e.msg), ["y"]);
    assert.equal(updates, 2);
    assert.deepEqual(await poll(["x"]), [], "标签少了不算事件，但要记下");
    assert.equal(updates, 3);
  } finally { setUserStoreBackend(null); clean(ctx); }
});

function personalInChild(root: string, days: string[], tag: string): ChildProcess & { out: Promise<string> } {
  const mod = path.resolve("src/finance/shortline/watch_events.ts");
  // 和持仓读数同样的比法：上一轮没有的标签记一条事件，再存这一轮；事件编号带各自的进程标记（模拟两边各自的时刻）
  const code = `const m=await import(${JSON.stringify(mod)});let n=0;for(const day of ${JSON.stringify(days)}){const got=await m.updatePersonal(${JSON.stringify(root)},day,(doc)=>({events:doc.tags&&!doc.tags["000001"].includes("y")?[{id:"position|000001|y|"+${JSON.stringify(tag)},ts:"10:00:00",at:"2026-10-12T02:00:00.000Z",kind:"position",title:"持仓状态变化",msg:"持仓 甲：y"}]:[],tags:{"000001":["x","y"]}}));n+=got.length;}console.log(n);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] }) as ChildProcess & { out: Promise<string> };
  child.out = new Promise((resolve, reject) => {
    let buf = "";
    child.stdout!.on("data", (d) => { buf += d; });
    child.once("exit", (c) => (c === 0 ? resolve(buf.trim()) : reject(new Error(`子进程退出 ${c}`))));
  });
  return child;
}

test("两个进程同时为同一人比持仓状态：同一条状态变化只记一个事件", async () => {
  const ctx = tmpCtx();
  try {
    const days = Array.from({ length: 300 }, (_, i) => `d${String(i).padStart(3, "0")}`);
    // 每天先记下上一轮的状态（只有 x）
    for (const day of days) await userStore(ctx.dataRoot).docs.put(PERSONAL_KIND, day, JSON.stringify({ tags: { "000001": ["x"] }, events: [] }));
    const [c1, c2] = [personalInChild(ctx.dataRoot, days, "A"), personalInChild(ctx.dataRoot, days, "B")];
    const outs = (await Promise.all([c1.out, c2.out])).map(Number);
    assert.equal(outs[0]! + outs[1]!, days.length, "两边合起来每天正好一条");
    for (const day of days) assert.equal((await watchEvents(ctx.dataRoot, day)).length, 1, day);
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 竞价榜

const aq = (symbol: string, hms: string, o: Partial<MarketQuote> = {}): MarketQuote => ({ symbol, name: `名${symbol.slice(-2)}`, price: 10, pct: 1.234, open: null, last_close: 9.88, high: null, low: null, amount: null, limit_up: 10.87, quote_time: `20261012${hms}`, ...o });

test("竞价榜：撮合前按虚拟匹配额排并带没匹配上的买卖量；09:25 后按竞价成交额排；不在各自时间窗的报价不进榜", () => {
  const live = auctionMatching([
    aq("sz000001", "092000", { auction: { match: 5000, unmatched_buy: 300, unmatched_sell: 0 } }), aq("sz000002", "092010", { price: 20, auction: { match: 4000, unmatched_buy: 0, unmatched_sell: 90 } }),
    aq("sz000003", "092510", { auction: { match: 9999, unmatched_buy: 0, unmatched_sell: 0 } }), aq("sz000004", "092000"), aq("sz000005", "092000", { auction: { match: 0, unmatched_buy: 0, unmatched_sell: 0 } }),
    aq("sz000006", "092000", { quote_time: "20261009092000", auction: { match: 9999, unmatched_buy: 0, unmatched_sell: 0 } }),
  ], "2026-10-12", 50);
  assert.equal(live.sample, 2);
  assert.deepEqual(live.rows, [
    { rank: 1, code: "000002", name: "名02", price: 20, pct: 1.23, amount_yuan: 8_000_000, match_volume_lot: 4000, unmatched_buy_lot: 0, unmatched_sell_lot: 90 },
    { rank: 2, code: "000001", name: "名01", price: 10, pct: 1.23, amount_yuan: 5_000_000, match_volume_lot: 5000, unmatched_buy_lot: 300, unmatched_sell_lot: 0 },
  ]);
  const fixed = auctionFixed([aq("sz000001", "092503", { amount: 500, volume: 5000 }), aq("sz000002", "092505", { amount: 900 }), aq("sz000003", "093003", { amount: 9999 }), aq("sz000004", "092400", { amount: 9999 }), aq("sz000005", "092600")], "2026-10-12", 1);
  assert.equal(fixed.sample, 2);
  assert.deepEqual(fixed.rows, [{ rank: 1, code: "000002", name: "名02", price: 10, pct: 1.23, amount_yuan: 9_000_000, match_volume_lot: null, unmatched_buy_lot: null, unmatched_sell_lot: null }], "只留前 top 个");
});

test("竞价榜落盘：定格的那份更全才覆盖；收盘后补算的不覆盖盘中定格的；补算候选 = 成交额前列 + 涨停股，不含北交所", () => {
  const ctx = tmpCtx();
  try {
    const data = (sample: number, rebuilt = false): AuctionData => ({ date: "2026-10-12", stage: "fixed", as_of: "x", rebuilt, basis: "b", rows: [], sample, notes: [] });
    assert.equal(readAuction(ctx.dataRoot, "2026-10-12"), null);
    assert.equal(saveAuction(ctx.dataRoot, data(3000)), true);
    assert.equal(saveAuction(ctx.dataRoot, data(2000)), false);
    assert.equal(saveAuction(ctx.dataRoot, data(9999, true)), false);
    assert.equal(saveAuction(ctx.dataRoot, data(5000)), true);
    assert.equal(readAuction(ctx.dataRoot, "2026-10-12")!.sample, 5000);
    assert.equal(readAuction(ctx.dataRoot, "2026-10-13"), null);

    const quotes = [aq("sz000001", "150000", { amount: 100 }), aq("sh600001", "150000", { amount: 300 }), aq("bj830001", "150000", { amount: 900 }), aq("sz000002", "150000", { amount: 50 }), aq("sz000003", "150000", { quote_time: "20261009150000", amount: 999 })];
    assert.deepEqual(auctionCandidates(quotes, "2026-10-12", ["300001", "600001", "830002"], 2), ["sh600001", "sz000001", "sz300001"]);
    const rb = auctionRebuilt("2026-10-12", [{ symbol: "sz000001", price: 10.2, volume_lot: 100, amount_yuan: 102_000 }, { symbol: "sh600001", price: 5, volume_lot: 900, amount_yuan: 450_000 }, { symbol: "sz300001", price: 1, volume_lot: 0, amount_yuan: 0 }],
      new Map(quotes.map((x) => [x.symbol, x])), 50, 3, "2026-10-12T08:00:00.000Z");
    assert.deepEqual([rb.rebuilt, rb.stage, rb.sample, rb.rows.map((r) => [r.rank, r.code, r.pct, r.amount_yuan, r.match_volume_lot])], [true, "fixed", 2, [[1, "600001", -49.39, 450_000, 900], [2, "000001", 3.24, 102_000, 100]]]);
    assert.match(rb.basis, /补算/);
    assert.match(rb.notes[0]!, /候选 3 只.*取到竞价成交的 2 只.*北交所不在内/);
  } finally { clean(ctx); }
});

// ---------------------------------------------------------------- 自选题材

test("自选题材：首读是空的；整份保存带版本，版本对不上拒绝（conflict）；最多 40 个；代码、名字不合规整份拒绝；落盘 600，重读还在", async () => {
  const ctx = tmpCtx();
  const isBad = (e: unknown) => e instanceof ServiceError && e.code === "bad_request";
  try {
    assert.ok(listViews().some((v) => v.id === "shortline_watch_picks"));
    assert.deepEqual(await watchPicks(ctx), { themes: [], version: 0, updated_at: null, limits: { themes: PICKS_MAX } });
    const v1 = await watchPicksAct(ctx, { action: "save", version: 0, themes: [{ code: "pt02GN0001", name: " 热题材 " }, { code: "pt01801001", name: "甲行业", extra: 1 }, { code: "pt02GN0001", name: "重复的" }] }, signal, sh("10:00"));
    assert.deepEqual([v1.themes, v1.version, v1.updated_at], [[{ code: "pt02GN0001", name: "热题材" }, { code: "pt01801001", name: "甲行业" }], 1, sh("10:00").toISOString()], "名字去空白、重复代码只留第一个、多余字段不存");
    await assert.rejects(() => watchPicksAct(ctx, { action: "save", version: 0, themes: [] }), (e) => e instanceof ServiceError && e.code === "conflict" && /第 1 版/.test(e.message));
    await assert.rejects(() => watchPicksAct(ctx, { action: "save", themes: [] }), (e) => e instanceof ServiceError && e.code === "conflict", "不带版本也算对不上");
    assert.deepEqual((await watchPicks(ctx)).themes.length, 2, "被拒绝的那次没写进去");
    const pick = (i: number) => ({ code: `pt02GN${String(i).padStart(4, "0")}`, name: `题材${i}` });
    const full = await watchPicksAct(ctx, { action: "save", version: 1, themes: Array.from({ length: PICKS_MAX }, (_, i) => pick(i)) });
    assert.deepEqual([full.themes.length, full.version], [40, 2]);
    await assert.rejects(() => watchPicksAct(ctx, { action: "save", version: 2, themes: Array.from({ length: PICKS_MAX + 1 }, (_, i) => pick(i)) }), isBad);
    for (const themes of [[{ code: "", name: "空代码" }], [{ code: "有 空格", name: "x" }], [{ code: "../etc", name: "x" }], [{ code: "ok", name: "   " }], [{ code: "ok", name: "长".repeat(31) }], [{ code: 1, name: "x" }], [null], "不是数组", undefined]) {
      await assert.rejects(() => watchPicksAct(ctx, { action: "save", version: 2, themes }), isBad, JSON.stringify(themes));
    }
    await assert.rejects(() => watchPicksAct(ctx, { action: "delete" }), isBad);
    const file = path.join(ctx.dataRoot, "shortline", "watch-picks.json");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const again = await runView(ctx, "shortline_watch_picks", {}, signal) as Awaited<ReturnType<typeof watchPicks>>;
    assert.deepEqual([again.themes.length, again.version], [40, 2], "从文件读回（没有内存状态）");
    const cleared = await runViewAction(ctx, "shortline_watch_picks", { action: "save", version: 2, themes: [] }, signal) as typeof again;
    assert.deepEqual([cleared.themes, cleared.version], [[], 3]);
    fs.writeFileSync(file, "{坏的");
    assert.deepEqual([(await watchPicks(ctx)).themes, (await watchPicks(ctx)).version], [[], 0], "文件坏了当作没有");
  } finally { clean(ctx); }
});
