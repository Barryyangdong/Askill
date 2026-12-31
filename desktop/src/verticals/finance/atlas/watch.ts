import type { WatchData } from "../shortline/watch/WatchData";
import type { SlotState, WatchView } from "../shortline/watchTypes.ts";
import { publicPart } from "../shortline/watchPublic.ts";
import { nowReading, sessionRows, sessionSlots } from "../shortline/todayReadings.ts";
import { minuteOf } from "../shortline/watch/replay.ts";
import { TODAY_PANELS } from "../shortline/todayBoard.ts";
import { FEEDBACK_LABELS, liveFeedback } from "../shortline/liveFeedback.ts";
import { hotFirst, reasonRows, yiText } from "../shortline/watchBoard.ts";
import {
  arrange,
  type Lens,
  signed,
  tone,
  ratio,
  stock,
  count,
  money,
  topicRows,
  type Market,
  type Row,
  type Topic,
} from "./model.ts";

/** 不进总览的盯盘面板（只是设置，没有盘面读数） */
export const ATLAS_SKIP: ReadonlySet<string> = new Set(["voice"]);

/** 收盘那份时点快照走到哪一步；盘中还没到点不是出错，不写「未保存」 */
const CLOSE_STATE: Record<SlotState, string> = { saved: "已保存", upcoming: "15:00 后存", skipped: "休市", failed: "没存上", missing: "没存上" };
const NO_CHECKS = "没写验证条件";

/**
 * 一条盘面事件在一行里怎么写：先是哪个题材、哪个指数，再是变成什么样。原来只写标题，连着两行「题材等级升档」看不出是谁。
 * 窗口长短、第几档这些细节在看板的事件流里有完整的一句。
 */
const eventLine = (msg: string) => msg.replace(/^题材(?=「)/, "").replace(/\s*[\d.]+\s*(?:秒|分钟)内/, "").replace(/（\d 档）/, "");

/** 全屏「自选股」格：今天动得最大的在前（按涨跌幅的绝对值），还没取到今天行情的不列 */
export const watchStockRows = (list: WatchView["watchlist"]): Row[] => list
  .filter((s) => s.today && s.pct != null)
  .sort((a, b) => Math.abs(b.pct!) - Math.abs(a.pct!))
  .map((s) => ({ stock: stock(s), label: s.name, value: signed(s.pct), tone: tone(s.pct) }));

/** 只收公开的盘面读数：自选持仓、计划和个人事件都不进来（这里的内容会登记给 AI） */
export function watchMarket(d: WatchData): Market {
  const { frame, replay, r } = d;
  // 各时点快照：休市日看上一个交易日的
  const slots = sessionSlots(d);
  const raw = d.poll.data ? publicPart(d.poll.data) : null;
  const board = d.board.view,
    view = d.themes.view;
  const day = replay?.date ?? board?.quote_day ?? raw?.quote_day ?? view?.quote_day ?? raw?.date ?? "";
  const v = raw && (raw.quote_day ?? raw.date) === day ? raw : null;
  const current = <T extends { date: string | null }>(x?: T | null) => (x && x.date === day ? x : null);
  const breadth = current(board?.breadth.data),
    dist = breadth?.dist;
  const limits = current(board?.themes.data);
  const ranks = current(board?.ranks.data)?.boards.all;
  const auction = current(view?.auction?.data);
  const flow = view?.flow?.data;
  const f = flow && (flow.date === day || (frame && !flow.date)) ? flow : null;
  const indices = frame?.indices ?? (view?.quote_day === day ? view.vane?.data?.market.indices : null);
  const dragon = current(view?.dragon?.data?.today)?.themes ?? [];
  const now = nowReading(v && v.ladder?.quote_date !== day ? { ...v, ladder: null } : v, r?.date === day ? r : null);
  const live = now.live,
    snap = frame?.breadth;
  const topics: Topic[] = reasonRows(limits, 10).map((t) => ({
    name: t.tag,
    count: t.limit_up,
    highest: t.highest,
    detail: "最高 " + t.highest + " 板",
    members: t.stocks.map(stock),
  }));
  const useTags = topics.length > 0;
  if (!useTags) {
    const themes = frame ? (frame.themes ?? []) : (current(view?.themes?.data)?.level2 ?? []);
    for (const t of hotFirst(themes.filter((t) => t.limit_up != null)).slice(0, 30)) {
      const leaders = dragon.find((l) => l.code === t.code);
      topics.push({
        name: t.name,
        count: t.limit_up!,
        detail: signed(t.pct),
        members: leaders?.leaders.map(stock) ?? [],
      });
    }
  }
  // 休市日停在上一个交易日收盘：那天的逐只报价照样进各格
  const ladder = v?.ladder?.quote_date === day ? sessionRows(v)! : [];
  const prices: Row[] = ladder
    .filter((s) => s.today && s.pct != null)
    .sort((a, b) => b.boards - a.boards || b.pct! - a.pct!)
    .map((s) => ({
      stock: stock(s),
      label: s.name,
      note: "昨 " + s.boards + " 板",
      value: signed(s.pct),
      tone: tone(s.pct),
    }));
  const alerts: Row[] = (v?.alerts ?? []).map((a) => ({
    stock: stock(a),
    // 小格子里只露得出名字和右边那个数：写出是急拉还是急跌、几点的（和下面题材、大盘那几行一样，右边都是时刻）
    label: `${a.name} ${a.kind}`,
    note: `今天 ${signed(a.pct)}`,
    time: a.ts,
    value: a.ts.slice(-8, -3),
    tone: a.kind === "急拉" || a.kind === "封板" ? "up" : "down",
  }));
  const topicNames = new Map([...dragon, ...(frame?.themes ?? current(view?.themes?.data)?.level2 ?? [])].map(t => [t.code,t.name]));
  const movements: Row[] = (v?.events ?? [])
    .filter((e) => e.kind !== "position" && !e.personal)
    .map((e) => ({ eventId: e.id, label: eventLine(e.msg || e.title), topic: e.theme ? topicNames.get(e.theme) ?? e.theme : undefined, value: e.ts.slice(0, 5), time: e.ts }));
  const flows: Row[] = [];
  if (f)
    for (let i = 0; i < Math.max(f.net_in.length, f.net_out.length); i++) {
      for (const t of [f.net_in[i], f.net_out[i]])
        if (t)
          flows.push({
            label: t.name,
            topic: t.name,
            note: signed(t.pct),
            value: money(t.net_yuan),
            weight: t.net_yuan == null ? undefined : Math.abs(t.net_yuan),
            tone: tone(t.net_yuan),
          });
    }
  const quotes: Row[] = [];
  const up = ranks?.gainers ?? frame?.ranks?.gainers ?? [],
    down = ranks?.losers ?? frame?.ranks?.losers ?? [];
  for (let i = 0; i < Math.max(up.length, down.length); i++) {
    for (const t of [up[i], down[i]])
      if (t) quotes.push({ stock: stock(t), label: t.name, note: t.code, value: signed(t.pct), tone: tone(t.pct) });
  }
  const saved = slots?.date === day ? slots : null;
  const path = (saved?.slots ?? []).flatMap((s) =>
    s.snapshot
      ? [
          {
            label: s.slot,
            minute: minuteOf(s.slot) ?? undefined,
            y: s.snapshot.cohort.median,
            extra: "涨停 " + count(s.snapshot.live?.limit_up),
          },
        ]
      : [],
  );
  const stale = [
    ["广度", board?.breadth],
    ["题材", board?.themes],
    ["榜单", board?.ranks],
    ["资金", view?.flow],
    ["指数", view?.vane],
    ["竞价", view?.auction],
  ].flatMap(([k, b]) => (typeof b === "object" && b?.stale ? [k] : []));
  const leaders: Row[] = dragon.flatMap((t) =>
    t.leaders.map((s) => ({
      stock: stock(s),
      topic: t.name,
      label: s.name,
      note: t.name,
      value: signed(s.pct),
      tone: tone(s.pct),
    })),
  );
  const reason = replay ? "该时点没有留存这项读数" : "等待对应交易日行情";
  const auctionRows: Row[] = (auction?.rows ?? []).map((s) => ({
    label: s.name,
    note: signed(s.pct),
    value: money(s.amount_yuan),
    stock: stock(s),
    tone: tone(s.pct),
  }));
  if (!auctionRows.length && saved?.auction) {
    for (const [label, t] of Object.entries(saved.auction.cohort.by_tier))
      auctionRows.push({ label, note: "样本 " + t.sample, value: signed(t.median), tone: tone(t.median) });
  }
  const m: Market = {
    day,
    topics,
    live: !replay,
    replay: !!replay,
    // 休市日停在上一个交易日收盘：不把那天的日子和现在的钟点拼在一起（页脚后面接着写「12-25 收盘」）
    stamp: !replay && raw?.trading_day === false ? "今天休市" : day.slice(5) + " " + (frame?.t ?? replay?.clock ?? v?.clock ?? ""),
    status: replay
      ? frame
        ? "读数截至 " + frame.t + (frame.rebuilt ? " · 补录摘要" : "")
        : "仅显示已留存的时点"
      : d.poll.error
          ? "轮询中断 · 保留上次读数"
          : stale.length
            ? stale.join("、") + " · 沿用上次读数"
            : now.label,
    metrics: [
      // 与 ReplaySnapshot 一致。东财分档另有覆盖范围，不用分档数替换已留存的报价快照。
      { label: snap ? "快照上涨" : "分档上涨", text: count(snap ? snap.up : dist?.up), tone: "up" },
      { label: snap ? "快照下跌" : "分档下跌", text: count(snap ? snap.down : dist?.down), tone: "down" },
      ...(snap ? [{ label: "平盘", text: count(snap.flat) }] : []),
      { label: "涨停", text: count(snap?.limit_up ?? live?.limit_up), tone: "up" },
      // 炸板、最高板和盯盘页指标带同一份（此刻的盘中情绪）。原来这里放的是「异动」条数：名单只留最近 100 条，盘中很快就一直是 100
      { label: "炸板", text: count(live?.broken) },
      { label: "跌停", text: count(snap?.limit_down ?? live?.limit_down), tone: "down" },
      { label: "最高板", text: live?.highest_board != null ? live.highest_board + " 板" : "—" },
      { label: "昨涨停中位", text: signed(now.median), tone: tone(now.median) },
      { label: "昨涨停红盘率", text: ratio(now.up_rate) },
      { label: "成交额", text: yiText(snap ? snap.amount_yuan : breadth?.volume.amount_yuan) },
    ],
    panels: [
      {
        title: "主要指数",
        caption: "点位 · 涨跌",
        rows: (indices ?? []).map((t) => ({
          label: t.name,
          note: t.price?.toFixed(2),
          value: signed(t.pct),
          tone: tone(t.pct),
        })),
        empty: view?.vane?.data?.market.indices_reason || reason,
      },
      {
        title: "题材强度",
        caption: useTags ? "涨停家数 · 色阶为最高板" : "题材成分 · 涨停家数",
        kind: "topics",
        rows: topicRows(topics),
        empty: board?.themes.reason || reason,
      },
      { title: "昨日梯队", caption: "当前涨跌幅", rows: prices, empty: reason },
      {
        title: "涨跌分布",
        caption: "分档样本 · 与全市场快照覆盖范围不同",
        distribution: dist ? { up: dist.up, down: dist.down } : undefined,
        points: dist?.bins.map((b) => ({ label: b.label, y: b.count, tone: b.side === "flat" ? undefined : b.side })),
        kind: "bars",
        rows: (dist?.bins ?? []).map((b) => ({
          label: b.label,
          value: b.count + " 家",
          tone: b.side === "flat" ? undefined : b.side,
        })),
        empty: breadth?.dist_reason || board?.breadth.reason || reason,
      },
      {
        title: "市场异动",
        caption: alerts.length || movements.length ? "公开行情 · 最新在前" : "暂无事件 · 题材代表股",
        rows:
          alerts.length || movements.length
            ? [...alerts, ...movements].sort((a, b) => b.time!.slice(-8).localeCompare(a.time!.slice(-8)))
            : leaders,
        empty: v ? "当前未记录公开异动" : reason,
      },
      {
        title: "资金流向",
        caption: f?.source_label || "净流入 / 净流出",
        rows: flows,
        empty: view?.flow?.reason || reason,
      },
      {
        title: "集合竞价",
        caption: auction ? (auction.stage === "fixed" ? "成交额" : "虚拟匹配额") : "昨涨停分层中位",
        rows: auctionRows,
        empty: view?.auction?.reason || reason,
      },
      {
        title: "情绪路径",
        caption: "昨涨停中位",
        unit: "%",
        points: path,
        kind: "line",
        rows: path.length
          ? path.map((p) => ({ label: p.label, note: p.extra, value: signed(p.y), tone: tone(p.y) }))
          // 一个时点都还没存上（每天 09:35 之前）：摆此刻的读数
          : now.median != null ? [{ label: v?.trading_day === false ? "收盘" : "此刻", note: "涨停 " + count(live?.limit_up), value: signed(now.median), tone: tone(now.median) }] : [],
        empty: "09:35 起每个时点存一次",
      },
      { title: "涨跌幅榜", caption: "涨幅 / 跌幅交替", rows: quotes, empty: board?.ranks.reason || reason },
    ],
  };

  const [market, themeMap, previous, distribution, stream, funds, auctionList, history, rank] = m.panels;
  const stats = current(view?.themes?.data)?.level2 ?? [];
  const vane = view?.quote_day === day ? view.vane?.data : null;
  const gate = view?.quote_day === day ? (view.gate?.data?.read ?? frame?.gate) : null;
  const prior = board?.vane.data?.quote_date === day ? board.vane.data : null;
  const table = (title: string, rows: Row[], empty = reason): Lens => ({ title, rows, caption: "", empty });
  const info = (label: string, value: string): Row => ({ label, value });
  const pct = (label: string, y: number | null): Row => ({ label, value: signed(y), tone: tone(y) });
  const personal = (title: string, empty: string): Lens => ({ ...table(title, [], empty), private: true });
  const check = saved?.checks?.items ?? null;
  const snapRows = path.map((p) => ({ ...pct(p.label, p.y), note: p.extra }));
  // 一格只放得下六个：大名单排后面，留给真正的热点
  const overview = hotFirst((stats.length ? stats : (frame?.themes ?? [])).filter((t) => t.limit_up != null));
  const actualTopics = overview.map((t) => ({
    name: t.name,
    count: t.limit_up!,
    detail: signed(t.pct),
    members: dragon.find((d) => d.code === t.code)?.leaders.map(stock) ?? [],
  }));
  const ranked = ladder
    .filter((t) => t.today && t.pct != null)
    .sort((a, b) => b.pct! - a.pct!)
    .map((t) => ({ ...pct(t.name, t.pct), stock: stock(t) }));
  const tiers = [...new Set(ladder.map((t) => t.boards))]
    .sort((a, b) => b - a)
    .map((n) => {
      // 强的在前：一格只放得下一两只，摆出来的应该是还封着的那几只
      const group = ladder.filter((t) => t.boards === n && t.today && t.pct != null).sort((a, b) => b.pct! - a.pct!);
      // 竞价、午休没有封单，按价格在不在涨停价算；老的回放帧两样都没有才写「—」
      const sealed = group.some((t) => t.at_limit != null) ? group.filter((t) => t.at_limit).length
        : group.some((t) => t.limit !== undefined) ? group.filter((t) => t.limit === "up").length : null;
      return { label: "昨 " + n + " 板", value: count(sealed) + " / " + group.length, members: group.map(stock) };
    })
    .filter((t) => t.members.length > 0);
  const stage = v?.phase === "closed" ? "收盘" : v?.phase === "weekend" ? "休市" : v?.clock;
  // 分板位反馈：每个板位一行，写涨停（竞价是竞价涨停、收盘是晋级）、跌停和最后一列
  const fb = v ? liveFeedback(v) : null;
  const fbLabels = fb && fb.stage !== "pre" ? FEEDBACK_LABELS[fb.stage] : null;
  const feedbackRows: Row[] = fb && fbLabels ? fb.tiers.map((t) => {
    const c = fb.matrix[t]!;
    return { label: t, value: fbLabels.cols.晋级涨停 + " " + c.晋级涨停 + " · 跌停 " + c.跌停 + " / " + c.合计, note: fbLabels.rate + " " + ratio(c.晋级率),
      members: fb.details.filter((x) => x.prev_tier === t).map(stock) };
  }) : [];
  const listings: Record<string, Lens> = {
    vaneMarket: market!,
    ladderNames: previous!,
    breadth: distribution!,
    alerts: alerts.length || movements.length ? stream! : table("市场异动", [], v ? "暂无公开异动" : reason),
    flow: funds!,
    path: history!,
    ranks: rank!,
    themes: useTags
      ? themeMap!
      : table(
          "题材涨停",
          (frame?.theme_limits ?? []).map((t) => ({ ...info(t.tag, count(t.limit_up)), topic: t.tag })),
        ),
    allThemes: { ...table("全部题材", topicRows(actualTopics)), kind: "topics", caption: "按题材成分涨停数" },
    auctionRank: auction ? auctionList! : table("竞价榜", [], view?.auction?.reason || reason),
    auction: table(
      "竞价强弱",
      saved?.auction
        ? [pct("昨板中位", saved.auction.cohort.median), info("高开占比", ratio(saved.auction.cohort.up_rate))]
        : [],
      slots?.auction_reason || reason,
    ),
    auctionTop: table("竞价强股 · 现涨幅", ranked.slice(0, 10)),
    boardFeedback: table("昨日涨停 · 分板位反馈", feedbackRows, fb?.stage === "pre" ? "09:15 竞价开始后出数" : reason),
    liveLadder: {
      ...table(
        "实时连板天梯",
        frame?.board_ladder?.date === day
          ? frame.board_ladder.levels.map((l) => ({
              label: l.boards + " 板",
              value: l.stocks.length + " 家",
              members: l.stocks.map(stock),
            }))
          : tiers,
      ),
      kind: "ladder",
      caption: frame?.board_ladder?.date === day ? "涨停家数" : "封住 / 有报价",
    },
    yesterday: table(
      "昨日复盘",
      v?.ladder ? [info(v.ladder.sample_date, "样本 " + ladder.length), info("最高板", count(v.ladder.highest))] : [],
    ),
    slots: table("各时点读数", snapRows, "未取得已保存快照"),
    status: table(
      "交易阶段与报价",
      day
        ? [
            info(day, frame?.t ?? stage ?? "—"),
            info("行情", replay ? "回放" : d.poll.error ? "中断" : "正常"),
          ]
        : [],
    ),
    close: table(
      "收盘定稿",
      saved
        ? [info("收盘快照", CLOSE_STATE[saved.slots.find((s) => s.slot === "15:00")?.state ?? "upcoming"])]
        : [],
    ),
    pool: table(
      "行情池 · 昨板",
      ranked.length
        ? [
            info("有报价", count(ranked.length)),
            info("红盘", count(ranked.filter((r) => r.tone === "up").length)),
            info("绿盘", count(ranked.filter((r) => r.tone === "down").length)),
          ]
        : [],
    ),
    amount: table(
      "成交额榜",
      (ranks?.amount ?? []).map((t) => ({
        label: t.name,
        stock: stock(t),
        value: money(t.amount_yuan),
        weight: t.amount_yuan ?? undefined,
      })),
    ),
    speed: table(
      "涨速榜",
      (ranks?.speed ?? []).map((t) => ({ ...pct(t.name, t.speed_pct), stock: stock(t) })),
      current(board?.ranks.data)?.speed_reason || reason,
    ),
    vane: table(
      "昨日风向标",
      (prior?.themes ?? []).map((t) => ({ ...pct(t.tag, t.avg_pct), topic: t.tag, members: t.stocks.map(stock) })),
    ),
    vaneToday: table(
      "今日风向标",
      (vane?.strongest ?? []).map((t) => ({ ...pct(t.name, t.pct), topic: t.name, members: t.leaders.map(stock) })),
    ),
    dragon: table("实时龙头", leaders),
    themeLadder: table(
      "实时题材天梯",
      (view?.ladder?.data?.today === day ? view.ladder.data.rows : []).flatMap((t) =>
        t.today ? [{ label: t.name, topic: t.name, value: t.today.label, weight: t.today.grade }] : [],
      ),
    ),
    members: table("题材成分股", [], "点题材查看成分"),
    minute: table("联动分时", [], "选择题材或股票"),
    kline: table("联动日 K", [], "选择题材或股票"),
    gate: {
      ...table("开仓管理", gate ? [info("情绪分", count(gate.score)), info("档位", gate.band_label ?? "—")] : []),
      private: true,
    },
    plan: personal("今日待验证", check ? (check.length ? "共 " + check.length + " 条" : NO_CHECKS) : "未取得验证条件"),
    checks: personal(
      "盘中验证",
      check
        ? check.length ? "已有读数 " + check.filter((c) => c.points.some((p) => p.value != null)).length + " / " + check.length + " 条" : NO_CHECKS
        : "未取得条件",
    ),
    planLive: personal("盘中计划对照", check ? (check.length ? "按时点对照 " + check.length + " 条" : NO_CHECKS) : "未取得计划"),
    positions: personal("持仓管理", replay ? "仅实时可见" : "仅本人可见"),
    watchStocks: personal("自选股", "点开查看自选"),
    watchThemes: personal("自选题材", "点开查看自选题材"),
    themeOverview: personal("题材全览", "按自选题材对照"),
  };
  m.panels = arrange(
    // 总览是一张 6 × 6 的盘面地图：语音开关只是播报设置（盯盘工具栏里就有），不占格子
    TODAY_PANELS.filter((p) => !ATLAS_SKIP.has(p.id)),
    [
      "vaneMarket",
      "breadth",
      "path",
      "liveLadder",
      "boardFeedback",
      "alerts",
      "flow",
      "allThemes",
      "themes",
      "members",
      "themeLadder",
      "dragon",
      "vaneToday",
      "ranks",
      "speed",
      "amount",
      "pool",
      "minute",
      "kline",
      "auctionRank",
      "auction",
      "auctionTop",
      "ladderNames",
      "vane",
      "yesterday",
      "slots",
      "gate",
      "plan",
      "checks",
      "planLive",
      "close",
      "status",
      "watchStocks",
      "watchThemes",
      "themeOverview",
      "positions",
    ],
    listings,
    ["speed", "amount"],
  );
  if (useTags) m.topics.push(...actualTopics.filter((t) => !topics.some((n) => n.name === t.name)));
  return m;
}
