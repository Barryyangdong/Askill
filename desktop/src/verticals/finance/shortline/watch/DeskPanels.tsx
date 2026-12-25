/**
 * 盯盘 · 开仓与持仓、自选、计划那几块：开仓管理（读数与规则判定）、持仓管理（只在本机）、自选股、盘中计划对照。
 *
 * - 开仓管理：情绪指数与五档、10:30 / 14:30 多空日定格、多空判据、打分明细、绝对规则——都是固定规则算出的读数，只写数字和文字，不画表盘；
 *   页面原样写「历史统计不代表未来收益，不构成投资建议」（AGENTS.md 6.2 交易模式那一条的口径）。
 * - 持仓管理：🔴 只在本机计算和显示，不登记进任何给 AI 的页面上下文；隐私模式下金额遮成 ••••（hide 从父组件传进来）；金额元素带 data-private，分享截图一律遮掉。
 *   只写所属题材、健康分和状态标签这些事实，不给买卖动作。
 * - 自选股：自选里的 A 股，报价、流通市值、所属题材（只把代码交给本机服务，不带股数成本）。
 * - 盘中计划对照：昨晚「明日验证」写的条件，按 09:25、09:35、10:00、11:30、14:00、15:00 各时点的读数对照预期方向（复用「明日验证 · 盘中读数」那份数据）。
 */
import { useMemo } from "react";
import { StockLink } from "@/components/StockLink";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { MASK } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { reading } from "../format";
import type { GateItem, GateRead, GateRule, IntradayResult, PositionsView, Slot, StocksView, WatchRow } from "../watchTypes";
import { BoardTip, LinkFocusBar, LiteMark, ThemesFoot, ThemesPending, focusRows, useLinkFocus } from "./panelBits";
import { useWatchStocks, type WatchPositions, type WatchThemes } from "./themesData";
import { ThemeTag, useWatchData } from "./WatchData";

// ---------------------------------------------------------------- 开仓管理

export const GATE_STATEMENT = "历史统计不代表未来收益，不构成投资建议";
const BANDS = [{ label: "冰点", lo: 0 }, { label: "低迷", lo: 20 }, { label: "中性", lo: 40 }, { label: "活跃", lo: 60 }, { label: "高潮", lo: 80 }];
/** 读数带单位：% 和空单位紧跟数字，其余隔一个空格（「51.72%」「28 家」），和规则文字的写法一致 */
const fmt = (v: number | null, unit = "") => (v == null ? "—" : `${Number.isInteger(v) ? v : v.toFixed(2)}${unit === "%" || unit === "" ? unit : ` ${unit}`}`);
/** 布尔规则（op 为 is）的读数是 1 / 0，写成是 / 否 */
const ruleValue = (v: number | null, op: string | undefined, unit: string | undefined) => (v == null ? "—" : op === "is" ? (v ? "是" : "否") : fmt(v, unit));
const metText = (met: boolean | null) => (met === true ? "满足" : met === false ? "不满足" : "取不到");
const hitText = (hit: boolean | null) => (hit === true ? "触发" : hit === false ? "未触发" : "取不到");

function Items({ items, title }: { items: GateItem[]; title: string }) {
  if (!items.length) return null;
  return (
    <div className="wp-gate-sec">
      <h4>{title}</h4>
      <div className="wp-kv" role="table" aria-label={title}>
        {items.map(it => [
          <span key={`${it.id}l`} title={it.note ?? `${it.lo} 记 0 分、${it.hi} 记 100 分，权重 ${it.weight}`}>{it.label}{it.note ? <span className="wp-mark"> · {it.note}</span> : null}</span>,
          <span key={`${it.id}r`} className="text-2">{fmt(it.raw, it.unit)}</span>,
          <span key={`${it.id}s`}>{it.score == null ? <span className="text-3">不计</span> : <><span className="text-1">{Math.round(it.score)}</span><span className="wp-mark"> 分 ×{it.weight}</span></>}</span>,
        ])}
      </div>
    </div>
  );
}

function Rules({ rules }: { rules: GateRule[] }) {
  if (!rules.length) return null;
  return (
    <div className="wp-gate-sec">
      <h4>绝对规则（命中任意一条即「绝对规则触发」）</h4>
      <div className="wp-kv" role="table" aria-label="绝对规则">
        {rules.map(r => [
          <span key={`${r.id}l`}>{r.label}</span>,
          <span key={`${r.id}v`} className="text-2">{ruleValue(r.value, r.op, r.unit)}</span>,
          <span key={`${r.id}h`} className="wp-mark" data-v={r.hit ? "hit" : undefined}>{hitText(r.hit)}</span>,
        ])}
      </div>
    </div>
  );
}

function Frozen({ label, slot, reason }: { label: string; slot: { clock: string; late: boolean; read: GateRead } | null; reason: string | null }) {
  return (
    <div>
      <p className="text-3">{label}</p>
      {slot ? <p className="text-1"><span className="font-medium">{slot.read.verdict_label}</span>
        <span className="num text-2"> · 情绪指数 {slot.read.score == null ? "—" : Math.round(slot.read.score)}{slot.read.open?.score != null ? ` · 开仓打分 ${Math.round(slot.read.open.score)}` : ""}</span>
        <span className="wp-mark num"> · {slot.clock.slice(0, 5)} 定格{slot.late ? "（晚了 3 分钟以上）" : ""}</span></p>
        : <p className="text-3">{reason ?? "还没到"}</p>}
    </div>
  );
}

export function GatePanel({ themes }: { themes: WatchThemes }) {
  const block = themes.view?.gate;
  const data = block?.data ?? null;
  const tip = <BoardTip label="开仓管理的规则">情绪指数（0–100）是六项读数（涨停家数、炸板率、连板晋级率、昨日涨停溢价、上涨占比、跌停家数）各自线性映射成 0–100 分后的加权平均，取不到的项不参与；跌停家数按全市场报价数、含 ST，比页面最上面那一排（东财跌停池，不含 ST）多；分五档：冰点、低迷、中性、活跃、高潮。多空日看五条判据满足几条（满足 ≥ 4 条多头日；满足的加不知道的 ≤ 1 条空头日；其余中性日）。开仓打分另按情绪指数、晋级率、溢价、主线题材涨停家数、上证距 20 日均线加权。绝对规则命中任意一条判「绝对规则触发」。10:30、14:30 到点后第一次算出的读数定格，之后不变。公式和回测战法的开仓判定是同一套，阈值都能在配置里改。{GATE_STATEMENT}。</BoardTip>;
  if (!data) return <Panel title="开仓管理" dense actions={tip}><ThemesPending themes={themes} block={block} what="开仓读数" /><p className="wp-statement">{GATE_STATEMENT}。</p></Panel>;
  const read = data.read;
  // 后端的档位从 1 数（1 = 冰点）
  const bandIndex = read.band != null ? read.band - 1 : read.score == null ? -1 : BANDS.filter(b => read.score! >= b.lo).length - 1;
  const crit = read.day?.criteria ?? [];
  return (
    <Panel title="开仓管理" dense actions={tip} meta={data.lite ? <LiteMark on /> : undefined}>
      <div className="wp-scroll wp-gate" style={{ height: "100%" }}>
        <div className="wp-gate-top">
          <div>
            <p className="text-caption text-3">情绪指数</p>
            <p><span className="wp-gate-score num">{read.score == null ? "—" : Math.round(read.score)}</span>{read.band_label && <span className="ml-2 text-body text-1">{read.band_label}</span>}</p>
            <div className="wp-bands" aria-label="五档">{BANDS.map((b, i) => <span key={b.label} data-on={i === bandIndex ? "true" : undefined}>{b.label}</span>)}</div>
          </div>
          <div>
            <p className="text-caption text-3">此刻判定</p>
            <p className="text-title font-semibold text-1">{read.verdict_label}</p>
            {read.day && <p className="num text-caption text-3">判据满足 {read.day.met}/{read.day.total} 条{read.day.unknown ? `，${read.day.unknown} 条取不到` : ""}</p>}
          </div>
          {read.open && <div>
            <p className="text-caption text-3">开仓打分</p>
            <p><span className="num text-title font-semibold text-1">{read.open.score == null ? "—" : Math.round(read.open.score)}</span>{read.open.risk_label && <span className="ml-2 text-caption text-2">风险档 {read.open.risk_label}</span>}</p>
          </div>}
          {read.reason && <p className="w-full text-caption text-warn">{read.reason}</p>}
          {read.blocked && read.blocked_text && <p className="w-full text-caption text-warn">{read.blocked_text}</p>}
        </div>
        <div className="wp-frozen border-b border-line">
          <Frozen label="早盘 10:30 定格" slot={data.morning} reason={data.morning_reason} />
          <Frozen label="尾盘 14:30 定格" slot={data.closing} reason={data.closing_reason} />
        </div>
        {crit.length > 0 && <div className="wp-gate-sec">
          <h4>多空判据（满足 ≥ {read.day!.long_min} 条为多头日）</h4>
          <div className="wp-kv" role="table" aria-label="多空判据">
            {crit.map(c => [
              <span key={`${c.id}l`}>{c.label}</span>,
              <span key={`${c.id}r`} className="text-2">{ruleValue(c.raw, c.op, c.unit)}</span>,
              <span key={`${c.id}m`} className="wp-mark" data-v={c.met ? "yes" : undefined}>{metText(c.met)}</span>,
            ])}
          </div>
        </div>}
        <Items items={read.items} title={`情绪指数打分明细（能算的权重占 ${Math.round(read.coverage * 100)}%）`} />
        {read.open && <Items items={read.open.items} title="开仓打分明细" />}
        <Rules rules={read.rules} />
        {!data.lite && <div className="wp-gate-sec">
          <h4>盘面</h4>
          <div className="wp-kv">
            <span>全市场上涨 / 下跌</span><span className="text-2">{data.breadth.up} / {data.breadth.down}</span><span className="wp-mark">上涨占比 {data.breadth.up_ratio == null ? "—" : `${data.breadth.up_ratio}%`}</span>
            {data.prev_limit_up && <><span>昨日涨停股今天（{data.prev_limit_up.priced}/{data.prev_limit_up.count} 只有报价）</span><span className="text-2">均 {fmt(data.prev_limit_up.avg_pct, "%")}</span><span className="wp-mark">下跌占比 {fmt(data.prev_limit_up.down_share, "%")}</span></>}
            {data.strongest && <><span>最强题材 <ThemeTag tag={data.strongest.name} /></span><span className="text-2">{fmt(data.strongest.pct, "%")}</span><span className="wp-mark">离日内高点 {fmt(data.strongest.pullback_pct, "%")}</span></>}
            {data.mainline.length > 0 && <><span>主线题材</span><span className="text-2 col-span-2 text-right">{data.mainline.map(m => `${m.name} ${m.limit_up}`).join("、")}</span></>}
          </div>
        </div>}
        {data.notes.length > 0 && <p className="wp-note">{data.notes.join("；")}</p>}
        <p className="wp-statement">{read.statement && read.statement !== GATE_STATEMENT ? `${read.statement} ` : ""}{GATE_STATEMENT}。</p>
      </div>
      <ThemesFoot themes={themes} block={block} every={30} />
    </Panel>
  );
}

// ---------------------------------------------------------------- 持仓管理（只在本机）

export const POSITIONS_LOCAL_NOTE = "只在本机计算和显示，不进 AI";

export function PositionsPanel({ positions, hide, replay }: { positions: WatchPositions; hide: boolean; replay?: boolean }) {
  const focus = useLinkFocus(["stock"]);
  const v: PositionsView | null = positions.view;
  const tip = <BoardTip label="持仓管理的口径">{`${POSITIONS_LOCAL_NOTE}：这个面板的任何内容都不登记给 AI，隐私模式下金额遮成 ••••，分享截图时金额一律遮掉。健康分 = 50 起步，按当日涨跌、相对分时均价和开盘价、在不在涨跌停价、所属题材的等级 / 跌停家数 / 加权涨跌加减，封在 0–100（悬停看每一项）。状态标签只陈述事实，不是买卖建议。占比是占持仓市值的比例，不是占总资产的仓位。`}</BoardTip>;
  const money = (n: number | null | undefined, signed = false) => (hide && n != null ? <span data-private>{MASK}</span>
    : <span data-private><Num value={n} scale="auto" digits={2} signed={signed} colorBy={signed ? "sign" : "none"} /></span>);
  if (replay) return <Panel title="持仓管理" dense actions={tip}><p className="wp-empty" role="status">持仓只在本机实时计算，不落帧，回放时没有。</p></Panel>;
  if (!v) return <Panel title="持仓管理" dense actions={tip}><p className="wp-empty" role={positions.error ? "alert" : "status"}>{positions.error ? `持仓读数没取到：${positions.error}` : "在算持仓读数…"}</p></Panel>;
  const rows = focusRows(v.rows, focus, r => r.code);
  const s = v.summary;
  return (
    <Panel title="持仓管理" dense actions={tip} meta={<span className="num">{[v.quote_day, POSITIONS_LOCAL_NOTE].filter(Boolean).join(" · ")}</span>}>
      <div className="wp-col">
        {s && <div className="wp-tools">
          <span className="text-caption text-3">持仓市值 {money(s.market_value_yuan)}</span>
          <span className="text-caption text-3">当日盈亏 {money(s.day_pnl_yuan, true)}{s.day_pnl_pct != null && <> <Num value={s.day_pnl_pct} unit="%" signed colorBy="sign" /></>}</span>
          <span className="text-caption text-3">平均健康分 <span className="num text-1">{s.avg_health == null ? "—" : Math.round(s.avg_health)}</span></span>
          {s.by_theme.length > 0 && <span className="wp-sub min-w-0 truncate">按题材：{s.by_theme.map(t => `${t.name} ${Math.round(t.weight_pct)}%`).join("、")}</span>}
        </div>}
        <LinkFocusBar focus={focus} what="持仓" />
        <div className="wp-scroll wp-pos">
          {!v.rows.length ? <p className="wp-empty" role="status">{v.reason ?? "没有持仓。"}</p> : (
            <table className="wp-table" aria-label="持仓管理">
              <thead><tr><th className="name">名称</th><th className="r w-[72px]">涨幅</th><th className="w-[96px] opt">所属题材</th><th className="r w-[44px]">健康</th><th>状态</th><th className="r w-[80px]">市值</th><th className="r w-[48px] opt">占比</th></tr></thead>
              <tbody>{rows.map(r => <tr key={r.code} data-picked={focus.kind === "stock" && focus.codes?.has(r.code) ? "true" : undefined}>
                <td className="name" title={r.theme ? `所属题材 ${r.theme.name}` : undefined}><StockLink code={r.code} name={r.name} /></td>
                <td className="r"><Num value={r.pct} unit="%" signed colorBy="sign" /></td>
                <td className="opt" title={r.theme ? `${r.theme.name} · ${r.theme.grade_label} · 涨停 ${r.theme.limit_up} · 跌停 ${r.theme.limit_down}${r.other_themes.length ? ` · 另属 ${r.other_themes.join("、")}` : ""}` : "不在题材名单里"}>{r.theme ? <ThemeTag tag={r.theme.name} /> : <span className="text-3">—</span>}</td>
                <td className="r num text-1" title={r.health.parts.map(p => `${p.label} ${p.delta > 0 ? "+" : ""}${p.delta}`).join("；")}>{r.health.score == null ? "—" : Math.round(r.health.score)}</td>
                <td className="wrap text-caption text-2" title={r.health.tags.join("、")}><span className="clamp">{r.health.tags.join(" · ") || "—"}</span></td>
                <td className="r">{money(r.market_value_yuan)}</td>
                <td className="r num text-2 opt">{r.weight_pct == null ? "—" : `${Math.round(r.weight_pct)}%`}</td>
              </tr>)}</tbody>
            </table>
          )}
        </div>
        {v.notes.length > 0 && <p className="watch-board-foot">{v.notes.join("；")}</p>}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- 自选股

/** 自选里的 A 股（六位代码）；回放时用帧里的自选报价 */
const watchCodes = (rows: readonly WatchRow[] | undefined) => (rows ?? []).filter(r => /^\d{6}$/.test(r.code));

export function WatchStocksPanel() {
  const d = useWatchData();
  const focus = useLinkFocus(["stock"]);
  const list = watchCodes(d.poll.data?.watchlist);
  const codes = useMemo(() => list.map(r => r.code), [list.map(r => r.code).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const live = d.mode === "live";
  const read = useWatchStocks(codes, live);
  const stocks: StocksView | null = live ? read.data : null;
  const byCode = new Map((stocks?.rows ?? []).map(r => [r.code, r]));
  const rows = focusRows(list, focus, r => r.code);
  const tip = <BoardTip label="自选股的口径">自选里的 A 股，报价取全市场扫描（约 30 秒一轮），流通市值、所属题材取题材名单（所属题材 = 所在二级题材里等级最高的那个）。只把代码交给本机服务，不带股数、成本。回放时只有帧里记下的现价和涨幅。</BoardTip>;
  if (!d.poll.data) return <Panel title="自选股" dense actions={tip}><p className="wp-empty" role={d.poll.error ? "alert" : "status"}>{d.poll.error ? `自选没取到：${d.poll.error}` : d.mode === "replay" ? "这一分钟的帧里没有自选的报价。" : "在取自选…"}</p></Panel>;
  return (
    <Panel title="自选股" dense actions={tip} meta={<span className="num">{list.length} 只{stocks?.as_of ? "" : ""}</span>}>
      <div className="wp-col">
        <LinkFocusBar focus={focus} what="自选股" />
        <div className="wp-scroll wp-narrow">
          {!list.length ? <p className="wp-empty">自选里没有 A 股。在「我的股票」里加自选。</p> : (
            <table className="wp-table" aria-label="自选股">
              <thead><tr><th className="name">名称</th><th className="r w-[72px]">涨幅</th><th className="r w-[64px]">现价</th><th className="r w-[72px] opt">流通市值</th><th className="w-[96px]">所属题材</th></tr></thead>
              <tbody>{rows.map(r => {
                const x = byCode.get(r.code);
                return <tr key={r.code} data-picked={focus.kind === "stock" && focus.codes?.has(r.code) ? "true" : undefined}>
                  <td className="name"><StockLink code={r.code} name={r.name} /></td>
                  <td className="r"><Num value={x?.pct ?? r.pct} unit="%" signed colorBy="sign" /></td>
                  <td className="r num text-2">{(x?.price ?? r.price) == null ? "—" : (x?.price ?? r.price)!.toFixed(2)}</td>
                  <td className="r opt"><Num value={x?.float_cap_yuan ?? null} scale="auto" digits={0} className="text-2" /></td>
                  <td className="truncate" title={x?.other_themes.length ? `另属 ${x.other_themes.join("、")}` : undefined}>{x?.theme ? <ThemeTag tag={x.theme.name} /> : <span className="text-3">{live ? (read.loading ? "…" : "—") : "—"}</span>}</td>
                </tr>;
              })}</tbody>
            </table>
          )}
        </div>
        {live && (read.error || stocks?.reason || stocks?.notes.length) ? <p className="watch-board-foot" role="status">{read.error ? `市值和所属题材没取到：${read.error}` : stocks?.reason ?? stocks?.notes.join("；")}</p> : null}
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- 盘中计划对照

const PLAN_SLOTS: Slot[] = ["09:25", "09:35", "10:00", "11:30", "14:00", "15:00"];
const sameText = (v: boolean | null) => (v === true ? "同向" : v === false ? "反向" : "判不了");

export function PlanLivePanel({ r }: { r: IntradayResult | null }) {
  const d = useWatchData();
  const tip = <BoardTip label="盘中计划对照的口径">前一晚在情绪复盘「明日验证」里写的条件，拿今天 09:25、09:35、10:00、11:30、14:00、15:00 各时点快照的读数对照：和预期方向一致写「同向」，相反写「反向」，读数取不到写「判不了」。盘中只是临时对照，成不成立以收盘为准；只在收盘后才有的读数标出来，不硬凑。数据和「明日验证 · 盘中读数」是同一份。</BoardTip>;
  if (!r) return <Panel title="盘中计划对照" dense actions={tip}><p className="wp-empty" role="status">{d.intraday.state === "failed" ? `时点快照没取到：${d.intraday.why}` : "在取时点快照…"}</p></Panel>;
  const items = r.checks?.items ?? [];
  const filled = new Set(r.slots.filter(s => s.snapshot).map(s => s.slot));
  const now = [...PLAN_SLOTS].reverse().find(s => filled.has(s)) ?? null;
  const sum = (slot: Slot) => {
    const pts = items.flatMap(it => (it.close_only ? [] : it.points.filter(p => p.slot === slot && p.verified != null)));
    return { same: pts.filter(p => p.verified).length, judged: pts.length };
  };
  return (
    <Panel title="盘中计划对照" dense actions={tip} meta={<span className="num">{r.checks?.set_date ? `${r.checks.set_date} 晚上写的 ${items.length} 条` : "上一个交易日"} · 对照 {r.date}</span>}>
      <div className="wp-col">
        {!items.length ? <p className="wp-empty">{r.trading_day === false ? `${r.date} 休市。` : !r.checks ? "验证条件还没读到。" : r.checks.set_date ? `${r.checks.set_date} 晚上没写验证条件。在情绪复盘的「明日验证」里写。` : "前一晚没写验证条件。"}</p> : (
          <div className="wp-scroll">
            <table className="wp-table wp-plan" aria-label="盘中计划对照">
              <thead><tr><th className="name">条件 · 预期</th>{PLAN_SLOTS.map(s => {
                const x = sum(s);
                return <th key={s} className="slot num" data-now={s === now ? "true" : undefined} title={x.judged ? `${s}：${x.same}/${x.judged} 条同向` : `${s}：还没有读数`}>{s}{x.judged ? <span className="block text-micro">{x.same}/{x.judged} 同向</span> : null}</th>;
              })}</tr></thead>
              <tbody>{items.map(it => <tr key={it.id}>
                <td className="name wrap" title={it.reason || undefined}><span className="block truncate text-1">{it.label}</span><span className="wp-sub block truncate">预期{it.direction_label} · 昨 {reading(it.base_value, it.kind, it.unit)}</span></td>
                {PLAN_SLOTS.map(s => {
                  if (it.close_only) return <td key={s} className="slot text-micro text-3" data-now={s === now ? "true" : undefined}>{s === "15:00" ? "收盘后" : "—"}</td>;
                  const p = it.points.find(x => x.slot === s);
                  return <td key={s} className="slot" data-now={s === now ? "true" : undefined}>{p && p.value != null
                    ? <><span className="v num">{reading(p.value, it.kind, it.unit)}</span><span className={cn("t")} data-v={p.verified ? "same" : undefined}>{sameText(p.verified)}</span></>
                    : <span className="t">{filled.has(s) ? "取不到" : "—"}</span>}</td>;
                })}
              </tr>)}</tbody>
            </table>
          </div>
        )}
        <p className="watch-board-foot">{now ? `最新读数是 ${now} 的时点快照` : "还没有时点快照"}；盘中只是临时对照，以收盘为准。</p>
      </div>
    </Panel>
  );
}
