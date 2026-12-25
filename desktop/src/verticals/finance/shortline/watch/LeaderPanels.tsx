/**
 * 盯盘 · 题材强弱那几块：实时题材天梯（左逐日历史、右当日）、龙头模式·实时、今日风向标、大盘风向标、竞价榜。
 * 读数都来自视图 shortline_watch_themes（天梯 ladder、龙头 dragon、风向标 vane、竞价榜 auction），由程序按固定规则算出，
 * 写的是已经发生的事（谁涨停了、谁领涨、谁分歧），不是推荐。点题材名、个股名发出联动，跟着联动的题材 / 个股置顶。
 */
import { Fragment, useMemo, useState } from "react";
import { StockLink } from "@/components/StockLink";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { sealText } from "../watchBoard";
import type { DragonTheme, Leader, LadderRow } from "../watchTypes";
import { BoardTip, LinkFocusBar, LiteMark, ThemesFoot, ThemesPending, focusRows, useLinkFocus } from "./panelBits";
import type { WatchThemes } from "./themesData";
import { ThemeTag } from "./WatchData";

const EVERY = 30;
const GRADE_SHORT = ["", "沉", "零", "活", "强", "主"];

/** 联动选中的题材（按代码或名字）排到最前 */
function pinTheme<T extends { code: string; name: string }>(rows: readonly T[], code: string | null | undefined, name: string | null | undefined): T[] {
  if (!code && !name) return [...rows];
  const hit = rows.filter(r => r.code === code || r.name === name);
  return [...hit, ...rows.filter(r => !hit.includes(r))];
}

// ---------------------------------------------------------------- 实时题材天梯

export const LADDER_HISTORY_NOTE = "历史按今日名单回算";

export function ThemeLadderPanel({ themes }: { themes: WatchThemes }) {
  const focus = useLinkFocus(["theme"]);
  const [days, setDays] = useState<"5" | "10">("10");
  const block = themes.view?.ladder;
  const data = block?.data ?? null;
  const rows = useMemo(() => {
    if (!data) return [];
    const sorted = [...data.rows].sort((a, b) => (b.today?.grade ?? 0) - (a.today?.grade ?? 0) || (b.today?.limit_up ?? 0) - (a.today?.limit_up ?? 0) || (b.today?.pct ?? -99) - (a.today?.pct ?? -99));
    return pinTheme(sorted, focus.stat?.code, focus.theme);
  }, [data, focus.stat?.code, focus.theme]);
  const tip = <BoardTip label="题材天梯的规则">{`${data?.rule ?? "等级 1–5 档：主线、强势、活跃、零星、沉寂，按涨停家数和最高连板或持续天数判。"}左边是近几个交易日每天的等级（格子里写档位的头一个字：主 / 强 / 活 / 零 / 沉，悬停看涨停家数和最高板），右边是当日的等级和相对上一交易日的升降。只列近期或今日到过「活跃」的二级题材；按地区、按政策口号圈的大名单（粤港澳自贸区、乡村振兴这类）不列，在「全部题材」里照常能查到。${LADDER_HISTORY_NOTE}：历史上的成分股名单没有逐日留存，和当时实际看到的会有出入。`}</BoardTip>;
  const actions = <span className="watch-board-actions"><SegmentedToggle value={days} options={[{ key: "5", label: "5 日" }, { key: "10", label: "10 日" }]} onChange={setDays} label="历史天数" />{tip}</span>;
  if (!data && themes.view?.themes?.data?.level2.length) {
    const current = pinTheme([...themes.view.themes.data.level2].sort((a, b) => Number(!!a.wide) - Number(!!b.wide) ||
      b.grade - a.grade || b.limit_up - a.limit_up), focus.stat?.code, focus.theme);
    return <Panel title="实时题材天梯" dense actions={tip}>
      <div className="wp-col">
        <p className="wp-note">历史梯队未取到，仅展示当前读数 · 二级题材</p>
        <div className="wp-scroll">
          <table className="wp-table" aria-label="当前题材等级">
            <thead><tr><th>题材</th><th>等级</th><th className="r">涨停</th><th className="r">加权涨幅</th></tr></thead>
            <tbody>{current.map(t => <tr key={t.code} data-picked={focus.stat?.code === t.code || undefined}>
              <td><ThemeTag tag={t.name}/></td><td><span className="wp-grade" data-g={t.grade}>{GRADE_SHORT[t.grade] ?? t.grade_label}</span></td>
              <td className="r">{t.limit_up}</td><td className="r"><Num value={t.pct} unit="%" signed colorBy="sign"/></td>
            </tr>)}</tbody>
          </table>
        </div>
      </div>
    </Panel>;
  }
  if (!data) return <Panel title="实时题材天梯" dense actions={tip}><ThemesPending themes={themes} block={block} what="题材天梯" /></Panel>;
  const n = Number(days);
  const dates = data.dates.slice(-n);
  const off = data.dates.length - dates.length;
  const cell = (r: LadderRow, i: number) => {
    const h = r.history[off + i];
    return h ? <td key={i} className="g" title={`${dates[i]} · 等级 ${h[0]} · 涨停 ${h[1]} · 最高 ${h[2]} 板`}><span className="wp-grade" data-g={h[0]}>{GRADE_SHORT[h[0]] ?? h[0]}</span></td>
      : <td key={i} className="g text-3">—</td>;
  };
  return (
    <Panel title="实时题材天梯" dense actions={actions} meta={<span className="num">{data.today}{data.settled ? " 收盘" : " 盘中"} · {data.rows.length} 个题材 · <span className="text-warn">{LADDER_HISTORY_NOTE}</span></span>}>
      <div className="wp-col">
        <LinkFocusBar focus={{ ...focus, active: focus.active && !focus.stat }} what="题材天梯" />
        <div className="wp-scroll">
          <table className="wp-table wp-ladder" aria-label="题材天梯">
            <thead><tr>
              <th className="name">题材</th>
              {dates.map(dt => <th key={dt} className="g num" title={dt}>{dt.slice(8)}</th>)}
              <th className="today">当日</th>
              <th className="r w-[40px]">涨停</th>
              <th className="r w-[40px]">升降</th>
            </tr></thead>
            <tbody>
              {rows.map(r => <tr key={r.code} data-picked={focus.stat?.code === r.code ? "true" : undefined}>
                <td className="name" title={`${r.name}${r.parent_name ? ` · ${r.parent_name}` : ""}`}><ThemeTag tag={r.name} /></td>
                {dates.map((_, i) => cell(r, i))}
                <td className="today">{r.today ? <span className="inline-flex items-center gap-1"><span className="wp-grade" data-g={r.today.grade}>{GRADE_SHORT[r.today.grade]}</span><span className="text-caption text-2">{r.today.label}</span></span> : <span className="text-3">—</span>}</td>
                <td className="r"><Num value={r.today?.limit_up ?? null} digits={0} colorBy={r.today?.limit_up ? "up" : "none"} /></td>
                <td className="r num text-caption">{r.change == null ? <span className="text-3">—</span> : r.change > 0 ? <span className="text-1">升 {r.change}</span> : r.change < 0 ? <span className="text-2">降 {-r.change}</span> : <span className="text-3">平</span>}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <ThemesFoot themes={themes} block={block} every={EVERY} extra={data.notes.filter(x => !x.includes("今日名单") && !x.includes("今天这份")).join("；") || null} />
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- 龙头模式 · 实时

function LeaderChip({ l, prev }: { l: Leader & { prev_pct?: number | null }; prev?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1" title={`${l.name} ${l.code}${l.roles.length ? ` · ${l.roles.join("、")}` : ""}${l.facts.length ? ` · ${l.facts.join("、")}` : ""}${l.first_seal ? ` · 首封 ${sealText(l.first_seal)}` : ""}`}>
      <StockLink code={l.code} name={l.name} meta={{ boards: l.boards }} />
      {l.roles[0] && <span className="wp-role" data-role={l.roles[0]}>{l.roles[0]}</span>}
      {l.boards >= 2 && <span className="wp-sub num">{l.boards}板</span>}
      {prev && <span className="wp-sub">昨 <Num value={l.prev_pct ?? null} unit="%" signed colorBy="sign" /> 今</span>}
      <Num value={l.pct} unit="%" signed colorBy="sign" />
    </span>
  );
}

const SAME_NAMES = 3;
/** 涨停的是同一批票的其他题材：名字写在这一行里，点一下照样联动 */
function SameBatch({ names }: { names?: readonly string[] }) {
  if (!names?.length) return null;
  const more = names.length - SAME_NAMES;
  return <p className="wp-sub" title={names.join("、")}>同一批票：{names.slice(0, SAME_NAMES).map((n, i) => <Fragment key={n}>{i ? "、" : ""}<ThemeTag tag={n} /></Fragment>)}{more > 0 ? ` 等 ${names.length} 个题材` : ""}</p>;
}

function TodayTheme({ t }: { t: DragonTheme }) {
  return (
    <div className="wp-block">
      <p><span className="text-body font-semibold text-1"><ThemeTag tag={t.name} /></span>
        <span className="num text-caption text-3">{t.grade_label} · 涨停 <span className="text-up">{t.limit_up}</span>{t.limit_down ? <> · 跌停 <span className="text-down">{t.limit_down}</span></> : null} · <Num value={t.pct} unit="%" signed colorBy="sign" /></span>
        {t.new_entry && <span className="wp-lite" style={{ borderColor: "hsl(var(--accent) / .6)", color: "hsl(var(--accent))" }}>盘中新进{t.entered_at ? ` ${t.entered_at}` : ""}</span>}</p>
      <SameBatch names={t.same} />
      {t.leaders.length > 0 && <div className="wp-chips mt-1">{t.leaders.map(l => <LeaderChip key={l.code} l={l} />)}</div>}
      {t.tiers.length > 0 && <ul className="wp-tiers" aria-label={`${t.name}涨停梯队`}>
        {t.tiers.map(tier => <li key={tier.boards}><b className="num">{tier.boards >= 2 ? `${tier.boards} 板` : "首板"}</b>
          <span className="wp-chips">{tier.stocks.map(s => <span key={s.code} className="inline-flex items-baseline gap-1"><StockLink code={s.code} name={s.name} /><span className="wp-sub num">{sealText(s.first_seal)}</span></span>)}</span></li>)}
      </ul>}
    </div>
  );
}

export function DragonPanel({ themes }: { themes: WatchThemes }) {
  const focus = useLinkFocus(["theme", "stock"]);
  const block = themes.view?.dragon;
  const data = block?.data ?? null;
  const tip = <BoardTip label="龙头模式的规则">左边是上一交易日的龙头池：那天的主线题材和最强题材（最多 8 个），各自的龙一、龙二、领涨，带那天的涨幅（昨）和今天此刻的涨幅（今）。右边是今日主线题材（等级到「强势」；一个都没有时取涨停家数最多的前 3 个）的龙头和按连板数排的涨停梯队；「盘中新进」是开盘后才进入涨停家数前 5 的题材。涨停股有七成以上和前面某个题材重合的，并到那一行的「同一批票」里；按地区、按政策口号圈的大名单（粤港澳自贸区、乡村振兴这类）不算主线。龙一 / 龙二 / 领涨按固定规则映射（涨停的按连板高、首封早排），是已经发生的事，不是推荐。</BoardTip>;
  if (!data) return <Panel title="龙头模式 · 实时" dense actions={tip}><ThemesPending themes={themes} block={block} what="龙头读数" /></Panel>;
  const todays = focus.kind === "stock" && focus.stock
    ? [...data.today.themes.filter(t => t.leaders.some(l => l.code === focus.stock!.code) || t.tiers.some(x => x.stocks.some(s => s.code === focus.stock!.code))), ...data.today.themes.filter(t => !t.leaders.some(l => l.code === focus.stock!.code) && !t.tiers.some(x => x.stocks.some(s => s.code === focus.stock!.code)))]
    : pinTheme(data.today.themes, focus.stat?.code, focus.theme);
  const prevs = data.prev ? pinTheme(data.prev.themes, focus.stat?.code, focus.theme) : [];
  return (
    <Panel title="龙头模式 · 实时" dense actions={tip} meta={<span className="num">{data.today.date} · 主线 {data.today.themes.length} 个<LiteMark on={data.lite} /></span>}>
      <div className="wp-two-wrap">
        <div className="wp-two">
          <section aria-label="上一交易日龙头池">
            <p className="wp-two-head">上一交易日龙头池{data.prev ? <span className="num"> · {data.prev.date}</span> : null}</p>
            {data.prev?.note ? <p className="wp-note">{data.prev.note}。</p> : null}
            {!data.prev ? <p className="wp-note" role="status">{data.prev_reason ?? "上一交易日的龙头池没取到"}。</p>
              : prevs.map(t => <div key={t.code} className="wp-block">
                  <p><span className="text-body font-semibold text-1"><ThemeTag tag={t.name} /></span><span className="num text-caption text-3">涨停 {t.limit_up} · 最高 {t.highest} 板</span></p>
                  <SameBatch names={t.same} />
                  <div className="wp-chips mt-1">{t.leaders.map(l => <LeaderChip key={l.code} l={l} prev />)}</div>
                </div>)}
          </section>
          <section aria-label="今日主线的龙头">
            <p className="wp-two-head">今日主线 · 龙头与涨停梯队</p>
            {!todays.length ? <p className="wp-note" role="status">这一刻还没有主线题材。</p> : todays.map(t => <TodayTheme key={t.code} t={t} />)}
            {data.lite && <p className="wp-note">回填的精简帧只有各主线题材的龙头，没有涨停梯队和上一交易日龙头池。</p>}
          </section>
        </div>
      </div>
      <ThemesFoot themes={themes} block={block} every={EVERY} />
    </Panel>
  );
}

// ---------------------------------------------------------------- 今日风向标

export function VaneTodayPanel({ themes }: { themes: WatchThemes }) {
  const focus = useLinkFocus(["theme", "stock"]);
  const block = themes.view?.vane;
  const data = block?.data ?? null;
  const tip = <BoardTip label="今日风向标的规则">今日最强：有 2 只以上涨停的二级题材，按涨停家数排一个名次、按加权涨跌幅排一个名次，两个名次相加最小的前几个，带各自的龙头和领涨（一个都不到 2 只时，只有 1 只的也排）；涨停的是同一批票的并成一个。今日分歧：昨日最强的那几个题材里，分歧度 = 上涨与下跌家数里少的一方 ÷ 有报价的家数，到 0.3 的前几个。都是已经发生的事，不是推荐。</BoardTip>;
  if (!data) return <Panel title="今日风向标" dense actions={tip}><ThemesPending themes={themes} block={block} what="今日风向标" /></Panel>;
  const strongest = pinTheme(data.strongest, focus.stat?.code, focus.theme);
  return (
    <Panel title="今日风向标" dense actions={tip} meta={data.lite ? <LiteMark on /> : undefined}>
      <div className="wp-scroll" style={{ height: "100%" }}>
        <p className="wp-two-head">今日最强</p>
        {!strongest.length ? <p className="wp-note">这一刻没有排得出名次的题材。</p> : strongest.map((t, i) => <div key={t.code} className="wp-block">
          <p><span className="num text-caption text-3">{i + 1}</span><span className="text-body font-semibold text-1"><ThemeTag tag={t.name} /></span>
            <span className="num text-caption text-3"><Num value={t.pct} unit="%" signed colorBy="sign" /> · 涨停 <span className="text-up">{t.limit_up}</span>{t.limit_down ? <> · 跌停 <span className="text-down">{t.limit_down}</span></> : null}{data.lite ? "" : ` · 家数第 ${t.rank_limit_up}、涨幅第 ${t.rank_pct}`}</span></p>
          <SameBatch names={t.same} />
          {t.leaders.length > 0 && <div className="wp-chips mt-1">{focusRows(t.leaders, focus, l => l.code).map(l => <LeaderChip key={l.code} l={l} />)}</div>}
        </div>)}
        <p className="wp-two-head">今日分歧{data.divergent_base_date ? <span className="num"> · 以 {data.divergent_base_date} 最强为基</span> : null}</p>
        {!data.divergent.length ? <p className="wp-note">{data.divergent_reason ?? "昨日最强的题材今天都没有明显分歧"}。</p> : data.divergent.map(t => <div key={t.code} className="wp-block">
          <p><span className="text-body font-semibold text-1"><ThemeTag tag={t.name} /></span>
            <span className="num text-caption text-3">分歧度 {data.lite ? "—" : t.divergence.toFixed(2)} · 上涨 {data.lite ? "—" : t.up} / 下跌 {data.lite ? "—" : t.down} · <Num value={t.pct} unit="%" signed colorBy="sign" /></span></p>
        </div>)}
      </div>
      <ThemesFoot themes={themes} block={block} every={EVERY} />
    </Panel>
  );
}

// ---------------------------------------------------------------- 大盘风向标

export function VaneMarketPanel({ themes }: { themes: WatchThemes }) {
  const focus = useLinkFocus(["theme"]);
  const block = themes.view?.vane;
  const data = block?.data ?? null;
  const tip = <BoardTip label="大盘风向标的口径">六个指数取腾讯报价（盘中约 15 秒一次）；权重行业是流通市值最大的 8 个申万一级行业（回填的精简帧没有流通市值，按成交额排），写加权涨跌、涨停跌停家数和上涨占比。</BoardTip>;
  if (!data) return <Panel title="大盘风向标" dense actions={tip}><ThemesPending themes={themes} block={block} what="大盘风向标" /></Panel>;
  const weights = pinTheme(data.market.weights, focus.stat?.code, focus.theme);
  return (
    <Panel title="大盘风向标" dense actions={tip} meta={data.lite ? <LiteMark on /> : undefined}>
      <div className="wp-scroll" style={{ height: "100%" }}>
        {data.market.indices_reason && !data.market.indices.length ? <p className="wp-note" role="status">{data.market.indices_reason}</p> : (
          <table className="wp-table" aria-label="指数">
            <thead><tr><th className="name">指数</th><th className="r w-[84px]">点位</th><th className="r w-[72px]">涨跌</th></tr></thead>
            <tbody>{data.market.indices.map(x => <tr key={x.symbol}><td className="name">{x.name}</td><td className="r num text-2">{x.price == null ? "—" : x.price.toFixed(2)}</td><td className="r"><Num value={x.pct} unit="%" signed colorBy="sign" /></td></tr>)}</tbody>
          </table>
        )}
        <table className="wp-table" aria-label="权重行业">
          <thead><tr><th className="name">权重行业</th><th className="r w-[72px]">加权涨跌</th><th className="r w-[40px]">涨停</th><th className="r w-[40px]">跌停</th><th className="r w-[60px]">上涨占比</th></tr></thead>
          <tbody>{weights.map(w => <tr key={w.code} data-picked={focus.stat?.code === w.code ? "true" : undefined}>
            <td className="name" title={w.float_cap_yi ? `流通市值约 ${Math.round(w.float_cap_yi)} 亿` : undefined}><ThemeTag tag={w.name} /></td>
            <td className="r"><Num value={w.pct} unit="%" signed colorBy="sign" /></td>
            <td className="r"><Num value={w.limit_up} digits={0} colorBy={w.limit_up ? "up" : "none"} /></td>
            <td className="r"><Num value={w.limit_down} digits={0} colorBy={w.limit_down ? "down" : "none"} /></td>
            <td className="r num text-2">{w.up_ratio == null ? "—" : `${Math.round(w.up_ratio)}%`}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <ThemesFoot themes={themes} block={block} every={15} />
    </Panel>
  );
}

// ---------------------------------------------------------------- 竞价榜

export const AUCTION_NO_BID = "无委买额，按竞价成交额";

export function AuctionRankPanel({ themes }: { themes: WatchThemes }) {
  const focus = useLinkFocus(["stock"]);
  const block = themes.view?.auction;
  const data = block?.data ?? null;
  const tip = <BoardTip label="竞价榜的口径">{`源站（腾讯五档）不给委买额，所以榜${AUCTION_NO_BID}排。09:15–09:25 撮合中按虚拟匹配额（匹配价 × 匹配量）排，带匹配量和没匹配上的买量、卖量；09:25 定格后按竞价成交额排前 50，当天之后一直是这一份。09:25 那会儿程序没开时，收盘后按候选名单（当日成交额前 240 加涨停股，不含北交所）从逐笔第一笔补算，候选之外的票没算。`}</BoardTip>;
  if (!data) return <Panel title="竞价榜" dense actions={tip} meta={<span className="text-warn">{AUCTION_NO_BID}</span>}><ThemesPending themes={themes} block={block} what="竞价榜" /></Panel>;
  const rows = focusRows(data.rows, focus, r => r.code);
  const matching = data.stage === "matching";
  return (
    <Panel title="竞价榜" dense actions={tip}
      meta={<span className="num">{data.date} · {matching ? "撮合中" : "09:25 定格"}{data.rebuilt ? " · 收盘后补算" : ""} · <span className="text-warn">{AUCTION_NO_BID}</span></span>}>
      <div className="wp-col">
        <LinkFocusBar focus={focus} what="竞价榜" />
        <div className="wp-scroll">
          <table className="wp-table" aria-label="竞价榜">
            <thead><tr><th className="no">#</th><th className="name">名称</th><th className="r w-[80px]">竞价涨幅</th><th className="r w-[80px]">{matching ? "匹配额" : "竞价成交额"}</th><th className="r w-[80px]">{matching ? "匹配量" : "成交量"}</th></tr></thead>
            <tbody>{rows.map(r => <tr key={r.code} data-picked={focus.codes?.has(r.code) && focus.kind === "stock" ? "true" : undefined}>
              <td className="no num">{r.rank}</td>
              <td className="name"><StockLink code={r.code} name={r.name} /></td>
              <td className="r"><Num value={r.pct} unit="%" signed colorBy="sign" /></td>
              <td className="r"><Num value={r.amount_yuan} scale="auto" digits={2} /></td>
              <td className="r num text-2" title={matching && (r.unmatched_buy_lot != null || r.unmatched_sell_lot != null) ? `未匹配买 ${r.unmatched_buy_lot ?? "—"} 手 / 卖 ${r.unmatched_sell_lot ?? "—"} 手` : undefined}>{r.match_volume_lot == null ? "—" : `${Math.round(r.match_volume_lot).toLocaleString("zh-CN")} 手`}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <ThemesFoot themes={themes} block={block} every={EVERY} extra={data.notes.length ? data.notes.join("；") : null} />
      </div>
    </Panel>
  );
}
