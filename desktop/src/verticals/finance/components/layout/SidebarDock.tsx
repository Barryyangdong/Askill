/**
 * 侧栏面板的下半部「随手看」（2026-12-05 双栏重做）：每个栏目把它最要紧的几行读数放在页面列表下面，
 * 不进页面也能先看一眼。数据一律走页面同一套查询（同 key 全站只取一次），取不到写明原因，不显示成 0。
 * 只放公开读数和自己的自选；持仓、成交、金额不放（隐私模式下也没有可遮的金额）。
 */
import { useMemo, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { modeDeckHref } from "@/lib/nav";
import { INTRADAY_ID, INTRADAY_NAME, GROUPS } from "@/lib/intradayMode";
import { useQuery } from "@tanstack/react-query";
import { cn } from "@/lib/utils";
import { ATTITUDE_WORD } from "@/lib/mentorHall";
import { roomHref } from "@/lib/mentorWorld";
import { calendarQuery, ledgerQuery, mentorHallQuery, modeBookQuery, myReportsQuery, newsDeskQuery, tacticsViewQuery } from "@/lib/query/shared";
import { pollEvery } from "@/lib/query/pollRules";
import { defaultMode } from "@/lib/tactics";
import { useAiRuntime } from "@/hooks/useAiRuntime";
import { aiConnectionLabel } from "@/lib/aiConnection";
import { useLiveQuotes } from "@/hooks/useLiveQuotes";
import { useRecents } from "@/lib/recents";
import { openStock } from "@/lib/stockDrawer";
import { loadWatch } from "@/lib/watchlist";
import { groupOf } from "@/lib/calendar";
import { glanceStage, GLANCE_STAGE_TEXT, nextWeekday } from "@/lib/glance";
import { useShell } from "@/lib/shell";
import { maskPrivateText } from "@/lib/privacy";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import sectorsData from "@/data/sectors.json";
import { useWatchPoll } from "../../shortline/useWatchPoll";
import { useTradingDay } from "@/lib/tradingDay";
import { useReviewDay } from "../../shortline/useReviewDay";
import type { NewsDesk } from "../../../../../../orchestrator/src/finance/contract/news.ts";

// ---------------------------------------------------------------- 小零件

const Dot = ({ tone }: { tone: "live" | "accent" | "off" | "warn" }) =>
  <span aria-hidden="true" className="status-dot" style={{ background: `hsl(var(--${tone === "accent" ? "accent" : tone === "live" ? "live" : tone === "warn" ? "warn" : "offline"}))` }} />;

const Status = ({ tone, children }: { tone: "live" | "accent" | "off" | "warn"; children: ReactNode }) =>
  <p className="sb-sub"><Dot tone={tone} /><span>{children}</span></p>;

function Block({ title, more, children }: { title: string; more?: ReactNode; children: ReactNode }) {
  return <section className="sbd-blk" aria-label={title}><div className="sbd-bh"><span>{title}</span>{more}</div>{children}</section>;
}

const Pct = ({ v }: { v: number | null | undefined }) => v == null || !Number.isFinite(v)
  ? <span className="num text-3">—</span>
  : <span className={cn("num", v > 0 ? "text-up" : v < 0 ? "text-down" : "text-3")}>{v > 0 ? "+" : ""}{v.toFixed(2)}%</span>;

const Empty = ({ children }: { children: ReactNode }) => <p className="sbd-empty">{children}</p>;
const errText = (e: unknown) => e instanceof Error ? e.message : String(e);

// ---------------------------------------------------------------- 今日

function useStage() {
  const poll = useWatchPoll(true);
  const v = poll.data;
  return { v, stage: glanceStage(v), error: poll.error };
}

function TodayStatus() {
  const { v, stage, error } = useStage();
  if (!v) return <Status tone="off">{error ? `行情没取到：${error}` : "正在取行情…"}</Status>;
  const text = stage ? GLANCE_STAGE_TEXT[stage] : v.phase_label;
  return <Status tone={stage === "live" || stage === "auction" ? "live" : "off"}>{text} · {v.date.slice(5)} {v.clock}</Status>;
}

/** 下一个要盯的时点：按交易阶段给；非交易日按工作日估计并写明 */
function nextMoment(stage: string | null, date: string, clock: string): { at: string; what: string; note: string } {
  const hm = clock.slice(0, 5);
  if (stage === "pre") return { at: "09:15", what: "开盘集合竞价", note: `今天 ${date.slice(5)}` };
  if (stage === "auction") return { at: "09:30", what: "连续竞价开盘", note: `今天 ${date.slice(5)}` };
  if (stage === "live") return hm < "11:30" ? { at: "11:30", what: "上午收盘", note: "下午 13:00 开盘" } : { at: "15:00", what: "收盘", note: "收盘后看复盘" };
  const next = nextWeekday(date);
  return { at: "09:15", what: "开盘集合竞价", note: `${next.slice(5)} · 按工作日估计，节假日以交易日历为准` };
}

function TodayDock({ onPick }: { onPick: () => void }) {
  const { v, stage, error } = useStage();
  if (!v) return <Block title="盯盘"><Empty>{error ? `行情未取到：${error}` : "正在读取行情…"}</Empty></Block>;
  const m = nextMoment(stage, v.date, v.clock);
  const alerts = (v.alerts ?? []).slice(0, 6); // 后端给的就是新的在前
  return <>
    <Block title="下一个时点">
      <div className="sbd-card"><div className="sbd-big num">{m.at}<small>{m.what}</small></div><p className="sbd-k" style={{ marginTop: 2 }}>{m.note}</p></div>
    </Block>
    <Block title={stage === "live" || stage === "auction" ? "盘中异动" : "最近一次异动"} more={<Link to="/watch" onClick={onPick}>盯盘</Link>}>
      {alerts.length
        ? alerts.map((a, i) => <button key={`${a.ts}-${a.code}-${i}`} type="button" data-stock-code={a.code} className="sbd-row" onClick={() => { openStock(a.code, { name: a.name }); onPick(); }}>
            <span className="t num">{a.ts.match(/\d{2}:\d{2}/)?.[0] ?? a.ts}</span><span className="n">{a.name}</span><span className="sbd-chip">{a.kind}</span>
          </button>)
        : <Empty>{stage === "rest" || stage === "pre" ? "休市中，开盘后这里列急拉、封板、炸板" : "还没有异动"}</Empty>}
    </Block>
    <TodayNews onPick={onPick} />
  </>;
}

/** 后台还在取今天第一轮（刚装好、刚过零点），存档空着不等于没有快讯 */
const arranging = (desk: NewsDesk | undefined) => !!desk && !desk.items.length && desk.notes.some(n => n.includes("正在整理"));

function TodayNews({ onPick }: { onPick: () => void }) {
  const desk = useQuery({ ...newsDeskQuery(), refetchInterval: pollEvery<NewsDesk>(q => (arranging(q.state.data) ? 5_000 : false)) });
  const items = (desk.data?.items ?? []).slice(0, 5);
  return <Block title={desk.data?.day ? `快讯 · ${desk.data.day.slice(5)}` : "快讯"} more={<Link to="/intel" onClick={onPick}>市场资讯</Link>}>
    {desk.isError ? <Empty>没取到：{errText(desk.error)}</Empty>
      : !desk.data ? null
      : items.length
        ? items.map(n => <Link key={n.id} to="/intel" onClick={onPick} className="sbd-row sbd-two">
            <span className="sbd-clamp">{n.title || n.content}</span>
            <small className="num">{n.time.slice(11, 16)}{n.themes[0] ? ` · ${n.themes[0].name}` : ""}{n.stocks[0] ? ` · ${n.stocks[0].name}` : ""}</small>
          </Link>)
        : <Empty>{arranging(desk.data) ? "今天的消息正在整理，整理好就补上" : "这一天还没有快讯"}</Empty>}
  </Block>;
}

// ---------------------------------------------------------------- 复盘

function ReviewStatus() {
  const td = useTradingDay();
  const reviewDate = td.pinned ? td.date : undefined;
  const { head, defaultDay } = useReviewDay({ date: reviewDate, blocks: false });
  const day = head?.day ?? defaultDay;
  return day ? <Status tone="accent">复盘日 {day.slice(5)}</Status> : <Status tone="off">正在确定复盘日…</Status>;
}

function ReviewDock({ onPick }: { onPick: () => void }) {
  const td = useTradingDay();
  const reviewDate = td.pinned ? td.date : undefined;
  const { panels, head, defaultDay } = useReviewDay({ date: reviewDate, blocks: true });
  const day = head?.day ?? defaultDay;
  const facts = panels.facts.state === "done" ? panels.facts.result : null;
  const ladder = panels.ladder.state === "done" ? panels.ladder.result?.ladder : null;
  const themes = panels.themes.state === "done" ? panels.themes.result?.tree?.themes ?? [] : [];
  const why = (p: { state: string; why?: string }) => p.state === "done" ? p.why || "没取到" : "正在取…";
  const limitUp = ladder?.total_limit_up;
  const limitDown = facts?.loss_effect?.market_limit_down ?? facts?.loss_effect?.limit_down_count;
  const broken = facts?.seal_quality?.broken_rate;
  const levels = (ladder?.levels ?? []).filter(l => l.stocks.length).sort((a, b) => b.boards - a.boards);
  const topThemes = [...themes].sort((a, b) => b.limit_up - a.limit_up).slice(0, 4);
  const maxTheme = topThemes[0]?.limit_up || 1;
  return <>
    <Block title={day ? `当日读数 · ${day}` : "当日读数"}>
      <div className="sbd-card num">
        <div className="sbd-k"><span>最高板</span><span>{ladder?.highest ? "" : why(panels.ladder)}</span></div>
        <div className="sbd-big">{ladder?.highest ? <>{ladder.highest}<small>板</small></> : "—"}</div>
        <div className="sbd-kv">
          <span>涨停<b className="text-up">{limitUp ?? "—"}</b></span>
          <span>跌停<b className="text-down">{limitDown ?? "—"}</b></span>
          <span>炸板率<b>{broken == null ? "—" : `${Math.round(broken * 100)}%`}</b></span>
        </div>
      </div>
    </Block>
    <Block title="连板天梯" more={<Link to="/shortline" onClick={onPick}>盘面</Link>}>
      {levels.length
        ? <div className="sbd-card sbd-ladder">{levels.slice(0, 4).map(l => <div key={l.boards}>
            <b>{l.boards <= 1 ? "首板" : `${l.boards} 板`}</b>
            <span>{l.boards <= 1 ? `${l.stocks.length} 家` : l.stocks.slice(0, 3).map(s => s.name).join(" · ") + (l.stocks.length > 3 ? ` 等 ${l.stocks.length} 家` : "")}</span>
          </div>)}</div>
        : <Empty>{ladder?.reason ?? why(panels.ladder)}</Empty>}
    </Block>
    <Block title="涨停最多的题材" more={<Link to="/shortline/themes" onClick={onPick}>题材</Link>}>
      {topThemes.length
        ? topThemes.map(t => <Link key={t.tag} to={`/shortline/themes?theme=${encodeURIComponent(t.tag)}`} onClick={onPick} className="sbd-row sbd-two">
            <span className="flex justify-between gap-2"><span className="n">{t.tag}</span><span className="num text-up">{t.limit_up} 家</span></span>
            <span className="sbd-bar"><i style={{ width: `${Math.max(6, t.limit_up / maxTheme * 100)}%`, background: "hsl(var(--up) / .55)" }} /></span>
          </Link>)
        : <Empty>{why(panels.themes)}</Empty>}
    </Block>
  </>;
}

// ---------------------------------------------------------------- 模式

function useTactics() {
  return useQuery(tacticsViewQuery());
}

function ModeStatus() {
  const q = useTactics();
  const modes = q.data?.modes ?? [];
  if (q.isError) return <Status tone="off">没取到：{errText(q.error)}</Status>;
  if (!q.data) return <Status tone="off">正在取…</Status>;
  if (q.data.examples?.length) return <Status tone="live">{q.data.examples.length} 示例 · 1 分时 · {modes.length} 自建</Status>;
  const booked = modes.filter(m => m.book?.enabled).length;
  return <Status tone={booked ? "live" : "off"}>{modes.length} 个模式 · {booked} 个在模拟记账</Status>;
}

function ModeDock({ onPick }: { onPick: () => void }) {
  const q = useTactics();
  const modes = q.data?.modes ?? [];
  const examples = q.data?.examples ?? [];
  const location = useLocation();
  const requested = new URLSearchParams(location.search).get("m");
  const all = [...examples, ...modes];
  const minute = requested === INTRADAY_ID;
  // 没指名时和模式页同一套：先自己的（正在记账的优先），没有才是系统示例
  const active = minute ? undefined : all.find(m => m.id === requested) ?? defaultMode(examples, modes) ?? undefined;
  const booked = location.pathname === "/modes" && active?.book?.enabled ? active : null;
  const plan = useQuery({ ...modeBookQuery(booked?.id ?? ""), enabled: !!booked });
  const p = plan.data?.sim?.plan ?? null;
  return <>
    <Block title="分时模拟" more={<Link to={"/modes?m=" + INTRADAY_ID + "&pane=live"} onClick={onPick}>盘中选股</Link>}>
      <Link to={"/modes?m=" + INTRADAY_ID} onClick={onPick} className="sbd-row" aria-current={minute ? "page" : undefined}>
        <Dot tone={minute ? "accent" : "off"}/><span className="n">{INTRADAY_NAME}</span><span className="sbd-chip">回测</span>
      </Link>
    </Block>
    {examples.length > 0 && <Block title="系统示例">
      {examples.map(m => <Link key={m.id} to={`/modes?m=${encodeURIComponent(m.id)}`} onClick={onPick} className="sbd-row sbd-two">
        <span className="flex items-center gap-1.5"><Dot tone={m.book?.as_of ? "live" : "off"} /><span className="n">{m.name}</span><span className="sbd-chip num">v{m.version}</span></span>
        <small>{m.running ? "回测进行中" : m.book?.as_of ? "模拟至 " + m.book.as_of : "查看示例"}</small>
      </Link>)}
    </Block>}
    <Block title="我的模式" more={<Link to="/modes" onClick={onPick}>全部</Link>}>
      {q.isError ? <Empty>没取到：{errText(q.error)}</Empty>
        : !q.data ? <Empty>读取中…</Empty>
        : modes.length
          ? modes.slice(0, 5).map(m => <Link key={m.id} to={`/modes?m=${encodeURIComponent(m.id)}`} onClick={onPick} className="sbd-row sbd-two">
              <span className="flex items-center gap-1.5"><Dot tone={m.book?.enabled ? "live" : "off"} /><span className="n">{m.name}</span><span className="sbd-chip num">v{m.version}</span></span>
              <small>{m.running ? "回测进行中" : m.book?.enabled ? `模拟记账中${m.book.as_of ? ` · 记到 ${m.book.as_of.slice(5)}` : ""}` : m.last_run ? "已回测过" : "还没回测"}</small>
            </Link>)
          : <Empty>{examples.length ? "可从系统示例复制" : "还没有创建模式"}</Empty>}
    </Block>
    {minute ? <Block title="分时战法">
      {GROUPS.map((name, i) => <button key={name} type="button" className="sbd-row" onClick={() => {
        onPick();
        requestAnimationFrame(() => {
          const item = document.getElementById("intraday-group-" + i);
          item?.scrollIntoView({block:"center"});
          item?.focus({preventScroll:true});
        });
      }}><span className="n">{name}</span><span className="sbd-chip">调预算</span></button>)}
    </Block> : <Block title="模式内战法">
      {active?.refs?.filter(r=>r.enabled).map(r=>{
        const q = new URLSearchParams({m:active.id,[r.kind]:r.id});
        if (r.kind==="tactic" && r.version!=null) q.set("version",String(r.version));
        return <Link key={r.index} to={modeDeckHref(location, "/modes?" + q)} state={location.pathname === "/modes" ? {deck:"inspect"} : undefined} preventScrollReset onClick={onPick} className="sbd-row">
          <span className="n">{r.name}</span><span className="sbd-chip">{r.kind==="preset" ? "预设" : "v"+r.version}</span>
        </Link>;
      })}
      {!active?.refs?.some(r=>r.enabled) && <Empty>可直接从预设开始</Empty>}
    </Block>}
    {booked && <Block title="次日候选">
      <div className="sbd-card">
        {plan.isError ? <p className="sbd-k">没取到：{errText(plan.error)}</p>
          : !p ? <p className="sbd-k">{plan.isPending ? "正在取…" : "这个模式还没有算出候选"}</p>
          : <>
              <p className="sbd-k"><span>{!p.open ? "不开新仓" : !p.free_slots ? "暂无空位" : p.candidates.length ? `空余 ${p.free_slots} 个名额` : "无候选"}</span><span className="num">{p.candidates.length} 只</span></p>
              <p className="sbd-note">依据 {p.based_on} 收盘数据</p>
              {!p.open && p.open_reason && <p className="sbd-k" style={{ marginTop: 4 }}>{p.open_reason}</p>}
              {p.candidates.slice(0, 4).map(c => <button key={c.code} type="button" data-stock-code={c.code} className="flex w-full justify-between gap-2 pt-1.5 text-caption hover:text-1" onClick={() => { openStock(c.code, { name: c.name }); onPick(); }}>
                <span className="truncate">{c.name}</span><span className="shrink-0 text-micro text-3">{c.strategy_name}</span>
              </button>)}
              <p className="sbd-note">出自「{booked.name}」v{booked.book?.mode_version ?? booked.version}，按规则算出。历史统计不代表未来收益，不构成投资建议</p>
            </>}
      </div>
    </Block>}
  </>;
}

// ---------------------------------------------------------------- 个股

function StockDock({ onPick }: { onPick: () => void }) {
  const openPalette = useShell(x => x.openPalette);
  const recents = useRecents();
  const stocks = useMemo(() => recents.filter(r => r.kind === "stock").slice(0, 7), [recents]);
  const live = useLiveQuotes(stocks.map(s => s.id), stocks.length > 0);
  return <>
    <div className="sbd-blk"><button type="button" onClick={() => { openPalette(""); onPick(); }} className="sbd-row sbd-card" style={{ height: 32 }}>
      <span className="n text-3">代码 / 名称 / 拼音</span><kbd className="text-micro text-3">⌘K</kbd>
    </button></div>
    <Block title="最近看过">
      {stocks.length
        ? stocks.map(s => <button key={s.id} type="button" data-stock-code={s.id} className="sbd-row" onClick={() => { openStock(s.id, { name: s.label }); onPick(); }}>
            <span className="n">{s.label}</span><Pct v={live.quotes[s.id]?.change_pct} />
          </button>)
        : <Empty>打开过的个股会列在这里</Empty>}
    </Block>
  </>;
}

// ---------------------------------------------------------------- 研究

function ResearchDock({ onPick }: { onPick: () => void }) {
  const hideNames = usePrivacyMode().on;
  const reports = useQuery(myReportsQuery());
  const sectors = (sectorsData.sectors as { key: string; label: string; tagline?: string; hot?: boolean }[]);
  const shown = [...sectors.filter(s => s.hot), ...sectors.filter(s => !s.hot)].slice(0, 6);
  const recent = [...(reports.data ?? [])].sort((a, b) => b.ts - a.ts).slice(0, 3);
  return <>
    <Block title="产业链" more={<Link to="/sectors" onClick={onPick}>全部 {sectors.length}</Link>}>
      {shown.map(s => <Link key={s.key} to={`/sectors/${s.key}`} onClick={onPick} className="sbd-row sbd-two">
        <span className="n">{s.label}</span>{s.tagline && <small>{s.tagline}</small>}
      </Link>)}
    </Block>
    <Block title="最近资料" more={<Link to="/my-reports" onClick={onPick}>资料库</Link>}>
      {reports.isError ? <Empty>没取到：{errText(reports.error)}</Empty>
        : !reports.data ? null
        : recent.length
          ? recent.map(r => <Link key={r.id} to="/my-reports" onClick={onPick} className="sbd-row sbd-two">
              <span className="n">{hideNames ? "••••" : r.name}</span><small className="num">{r.ext.toUpperCase()}{r.pages ? ` · ${r.pages} 页` : ""} · {r.uploaded_at.slice(5, 10)}</small>
            </Link>)
          : <Empty>还没有上传资料</Empty>}
    </Block>
  </>;
}

// ---------------------------------------------------------------- 游资

function PeopleDock({ onPick }: { onPick: () => void }) {
  const hall = useQuery(mentorHallQuery);
  const seats = [...(hall.data?.mentors ?? [])].sort((a, b) => Number(!!b.today) - Number(!!a.today));
  return <Block title={hall.data?.date ? `AI 模拟 · ${hall.data.date.slice(5)}` : "游资 · AI 模拟"} more={<Link to="/distillation" onClick={onPick}>大厅</Link>}>
    {hall.isError ? <Empty>没取到：{errText(hall.error)}</Empty>
      : !hall.data ? <Empty>读取中…</Empty>
      : seats.slice(0, 8).map(m => <Link key={m.id} to={roomHref(m.id)} onClick={onPick} className="sbd-row" title={m.today?.line ?? m.card.tagline}>
          <span className="n">{m.name}</span><span className="text-micro text-3">{m.today ? ATTITUDE_WORD[m.today.attitude] : m.card.tags[0]}</span>
        </Link>)}
  </Block>;
}

// ---------------------------------------------------------------- 我的

function MineDock({ onPick }: { onPick: () => void }) {
  const hide = usePrivacyMode().on;
  // 台账和工作台启动时读的是同一份（LedgerBoundary）：自选（顺手刷新自选缓存）和观察条件都从这里来，不另取
  const ledger = useQuery(ledgerQuery());
  const watchCodes = useMemo(() => ledger.data ? loadWatch() : undefined, [ledger.data]);
  const watch = { ...ledger, data: watchCodes };
  const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const pending = (ledger.data?.records.criterion ?? []).filter(r => String(r.status ?? "pending") === "pending")
    .sort((a, b) => String(a.due ?? "9999").localeCompare(String(b.due ?? "9999")));
  const codes = useMemo(() => (watch.data ?? []).slice(0, 8), [watch.data]);
  const live = useLiveQuotes(codes, codes.length > 0);
  const cal = useQuery(calendarQuery(10));
  // 只列自选带出来的公司事件；只因持仓才出现的不放进侧栏
  const watched = new Set((cal.data?.symbols ?? []).filter(s => s.origin.includes("自选")).map(s => s.symbol));
  // 自选的公司事件在前，再补能对上题材的催化（宏观里认出题材的会议、政策），合起来最多 4 条
  const own = (cal.data?.events ?? []).filter(e => e.symbol && watched.has(e.symbol) && groupOf(e) === "company");
  const catalysts = (cal.data?.events ?? []).filter(e => groupOf(e) === "catalyst");
  const events = [...own.slice(0, 4), ...catalysts].slice(0, 4);
  return <>
    <Block title="自选" more={<Link to="/my-stocks" onClick={onPick}>{watch.data ? `全部 ${watch.data.length}` : "全部"}</Link>}>
      {watch.isError ? <Empty>没取到：{errText(watch.error)}</Empty>
        : !watch.data ? null
        : codes.length
          ? codes.map(c => { const q = live.quotes[c]; return <button key={c} type="button" data-stock-code={c} className="sbd-row" onClick={() => { openStock(c, q ? { name: q.name } : undefined); onPick(); }}>
              <span className="n">{q?.name ?? c}</span><Pct v={q?.change_pct} />
            </button>; })
          : <Empty>还没有自选</Empty>}
    </Block>
    <Block title="观察条件" more={<Link to="/observations" onClick={onPick}>{ledger.data ? `观察中 ${pending.length}` : "全部"}</Link>}>
      {ledger.isError ? null
        : !ledger.data ? null
        : pending.length
          ? pending.slice(0, 3).map(r => { const due = String(r.due ?? ""); const late = /^\d{4}-\d{2}-\d{2}$/.test(due) && due < today;
              return <Link key={r.id} to={late ? "/observations?due=1" : `/observations?id=${encodeURIComponent(r.id)}`} onClick={onPick} className="sbd-row sbd-two">
                <span className="sbd-clamp">{hide ? maskPrivateText(String(r.statement ?? "")) : String(r.statement ?? "")}</span>
                <small className={cn("num", late && "text-warn")}>{String(r.symbol ?? "未指定股票")}{due ? ` · ${due.slice(5)} 复核` : ""}{late ? " · 到期，去判定" : ""}</small>
              </Link>; })
          : <Empty>没有在观察的条件</Empty>}
    </Block>
    <Block title="近期事件" more={<Link to="/calendar" onClick={onPick}>日历</Link>}>
      {cal.isError ? <Empty>没取到：{errText(cal.error)}</Empty>
        : !cal.data ? null
        : events.length
          ? events.map((e, i) => <Link key={`${e.date}-${e.symbol}-${i}`} to="/calendar" onClick={onPick} className="sbd-row">
              <span className="t num">{e.date.slice(5)}</span><span className="n">{e.symbol ? `${e.name} · ${e.title}` : `${e.themes?.map(t => t.name).slice(0, 2).join("、")} · ${e.title}`}</span>
            </Link>)
          : cal.data.stale ? <Empty>正在取近期事件…</Empty>
          : <Empty>未来 10 天自选没有公司事件，也没有对得上题材的催化</Empty>}
    </Block>
  </>;
}

// ---------------------------------------------------------------- 设置

function SettingsDock({ onPick }: { onPick: () => void }) {
  const ai = useAiRuntime();
  const ok = ai.status === "ok";
  return <Block title="AI 接入">
    <div className="sbd-card">
      <p className="flex items-center gap-1.5 text-caption"><Dot tone={ok ? "live" : "off"} /><span className="truncate">{aiConnectionLabel(ai)}</span></p>
      {!ok && <Link to="/settings" onClick={onPick} className="mt-2 inline-block text-micro text-accent hover:underline">去接入</Link>}
    </div>
  </Block>;
}

// ---------------------------------------------------------------- 出口

const STATUS: Record<string, () => ReactNode> = {
  今日: TodayStatus,
  复盘: ReviewStatus,
  模式: ModeStatus,
  个股: () => <Status tone="off">点名称打开个股抽屉</Status>,
  研究: () => <Status tone="off">产业链 {sectorsData.sectors.length} 条 · 资料只在本机</Status>,
  游资: () => <Status tone="off">请游资按各自的打法看盘、看票</Status>,
  我的: () => <Status tone="off">只存本机，不发给 AI</Status>,
  设置: () => <Status tone="off">接入、显示与数据</Status>,
};
const DOCK: Record<string, (p: { onPick: () => void }) => ReactNode> = {
  今日: TodayDock, 复盘: ReviewDock, 模式: ModeDock, 个股: StockDock, 研究: ResearchDock, 游资: PeopleDock, 我的: MineDock, 设置: SettingsDock,
};

export function PanelStatus({ section }: { section: string }) {
  const S = STATUS[section];
  return S ? <S /> : <p className="sb-sub">&nbsp;</p>;
}

export function PanelDock({ section, onPick }: { section: string; onPick: () => void }) {
  const D = DOCK[section];
  return D ? <D onPick={onPick} /> : null;
}
