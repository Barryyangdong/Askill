/**
 * 交易日志 · 哪里亏的:自我体检、已实现损益曲线 · 含部分卖出、最近还在状态上吗、按情绪 / 板位 / 打法 / 持有分组、
 * 值得回头看的单子、是不是总在高点前就跑了。只统计自己的历史行为,不预测、不给下一笔建议。
 */
import { DrawdownReview } from "./DrawdownReview";
import { Button } from "@/components/ui/Button";
import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { hideIf } from "@/lib/privacy";
import { EChart } from "@/components/ui/EChart";
import { usePalette } from "@/components/ui/chartPalette";
import {
  LEADER_MIN, equityChart, lossLeaders, maskJournalText, moneySigned, pctSigned, ratePct, tone,
  type EnvView, type Equity, type ExcursionView, type Inbox, type JournalView, type Rolling, type WindowStats,
} from "@/lib/journal";
import { GroupTable, Notes, Panel, SMALL_SAMPLE, Slot, Tile, Tiles } from "./bits";
import { minus } from "./AtRiskPanel";
import type { Load } from "./useJournal";
import { Notice } from "@/components/ui/Notice";

type Ready = Extract<JournalView, { available: true }>;

function Overview({ v, hide }: { v: Ready; hide: boolean }) {
  const o = v.stats.overall;
  return (
    <Panel title="自我体检" hint="只统计你自己记的交易：胜率不算持平；平均、最好、最差按盈亏百分比算，和仓位无关；净盈亏只加有成交明细、已经卖出的部分，已扣费用。">
      <Tiles>
        <Tile k="平均每笔" v={pctSigned(o.avg)} cls={tone(o.avg)} />
        <Tile k="胜率" v={ratePct(o.win_rate)} />
        <Tile k="最好一笔" v={pctSigned(o.best)} cls={tone(o.best)} />
        <Tile k="最差一笔" v={pctSigned(o.worst)} cls={tone(o.worst)} />
        <Tile k="净盈亏（元）" v={hideIf(hide, moneySigned(o.net_pnl))} cls={tone(o.net_pnl)} sub={`${o.money_scored} 笔有成交明细`} />
      </Tiles>
      <p className="mt-3 text-caption text-3">
        共 {o.count} 笔（{o.scored} 笔有盈亏）。这是对你自己历史行为的统计，不预测市场，也不给下一笔建议。
      </p>
    </Panel>
  );
}

/** 情绪、板位两组(读入场那天的全市场收盘数据,单独加载) */
function EnvGroups({ env, hide }: { env: Load<EnvView>; hide: boolean }) {
  return (
    <Slot st={env} label="按入场日环境分组">
      {(e) => !e.available ? (
        <Panel title="按当时情绪 / 当时板位"><Notes items={[e.reason]} /></Panel>
      ) : (
        <>
          <GroupTable title="按当时情绪" hide={hide} groups={e.by_mood}
            hint="同一套打法在冰点和高潮的日子完全是两回事：这是最该看的一组。看的是入场那天收盘后的情绪分，0–100 分成五档。" />
          <GroupTable title="按当时板位" hide={hide} groups={e.by_board}
            hint="你买的那天它是首板、连板、炸板，还是根本没碰涨停。" />
          <div className="lg:col-span-2">
            <Notes items={[e.note]} />
            <Notes items={e.gaps} kind="warn" />
          </div>
        </>
      )}
    </Slot>
  );
}

function EquityPanel({ eq, hide }: { eq: Equity; hide: boolean }) {
  const palette = usePalette();
  const option = useMemo(() => (eq.available ? equityChart(eq.points, palette, hide) : null), [eq, palette, hide]);
  if (!eq.available) {
    return <Panel title="已实现损益曲线 · 含部分卖出" hint="部分卖出只计已实现净额，同一轮按最后卖出日合并。上方回撤分析只看完整清仓。"><p className="text-xs text-muted-foreground">{eq.reason}。</p></Panel>;
  }
  const onlyBest = eq.net_without_best1 < 0 && eq.net_pnl > 0;
  return (
    <Panel title="已实现损益曲线 · 含部分卖出" hint={<>部分卖出只计已实现净额，同一轮按最后卖出日合并。上方回撤分析只看完整清仓。{eq.date_note && <> {eq.date_note}</>}</>}>
      <Tiles>
        <Tile k={`净盈亏（${eq.trades} 笔，元）`} v={hideIf(hide, moneySigned(eq.net_pnl))} cls={tone(eq.net_pnl)} />
        <Tile k="距高点回撤（元）" v={minus(eq.current_drawdown, hide)} cls={eq.current_drawdown > 0 ? "text-success" : undefined} sub={`史上最大 ${minus(eq.max_drawdown, hide)}`} />
        <Tile k="没创新高" v={`${eq.trades_since_peak} 笔`} sub={eq.longest_underwater ? `最长 ${eq.longest_underwater} 笔没创新高` : undefined} />
        <Tile k="总赚 ÷ 总亏" v={eq.profit_factor === null ? "—" : String(eq.profit_factor)} sub={`胜率 ${ratePct(eq.win_rate)} · 盈亏比 ${eq.payoff_ratio ?? "—"}`} />
      </Tiles>
      {hide
        ? <p className="mt-3 text-xs text-muted-foreground">隐私模式下不画曲线：曲线的高低就是每笔盈亏的大小。</p>
        : option && <div className="mt-3"><EChart option={option} height={240} /></div>}
      <p className="mt-3 border-t border-border pt-2.5 text-xs tabular-nums">
        <span className="text-muted-foreground">去掉最好 1 笔：</span>
        <b className={tone(eq.net_without_best1)}>{hideIf(hide, moneySigned(eq.net_without_best1))}</b>
        <span className="mx-2 text-muted-foreground">·</span>
        <span className="text-muted-foreground">去掉最好 3 笔：</span>
        <b className={tone(eq.net_without_best3)}>{hideIf(hide, moneySigned(eq.net_without_best3))}</b>
        {onlyBest && <Notice as="span" className="ml-2 inline-flex text-micro text-2">去掉最好那一笔就是亏的</Notice>}
        <span className="ml-2 text-micro text-2">最长连亏 {eq.worst_losing_streak} 笔 · 最差一笔 {hideIf(hide, moneySigned(eq.worst_trade))}</span>
      </p>
    </Panel>
  );
}

const WINDOWS = ["10", "20", "50"] as const;

function RollingPanel({ r, hide }: { r: Rolling; hide: boolean }) {
  if (!r.available) return <Panel title="最近还在状态上吗" hint="终身统计会把最近的退化藏起来。"><p className="text-xs text-muted-foreground">{r.reason}。</p></Panel>;
  // 不够数的窗口和「终身」是同一份数，摆出来只是重复一遍：够了再出那一列
  const full = WINDOWS.filter((k) => r.windows[k]?.enough);
  const cols = full.map((k) => r.windows[k]!);
  const next = WINDOWS.find((k) => !full.includes(k));
  const ROWS: { label: string; get: (w?: WindowStats) => string; toneBy?: (w?: WindowStats) => number | null | undefined; title?: string }[] = [
    { label: "笔数", get: (w) => (w ? String(w.trades) : "—") },
    { label: "净盈亏（元）", get: (w) => hideIf(hide, moneySigned(w?.net_pnl)), toneBy: (w) => w?.net_pnl },
    { label: "胜率", get: (w) => ratePct(w?.win_rate) },
    { label: "盈亏比", get: (w) => (typeof w?.payoff_ratio === "number" ? String(w.payoff_ratio) : "—") },
    { label: "总赚 ÷ 总亏", title: "所有赚的加起来 ÷ 所有亏的加起来，大于 1 才是整体赚钱", get: (w) => (typeof w?.profit_factor === "number" ? String(w.profit_factor) : "—") },
    { label: "执行率", get: (w) => ratePct(w?.execution_rate), title: "按计划的笔数 ÷ 标过按计划 / 计划外的笔数" },
  ];
  const drift = r.win_rate_drift;
  return (
    <Panel title="最近还在状态上吗" hint={r.note}>
      <div className="overflow-x-auto">
        <table className="w-full text-xs tabular-nums sm:min-w-[440px]">
          <thead>
            <tr className="border-b border-border text-micro text-muted-foreground">
              <th className="py-1.5 pr-3 text-left font-normal"><span className="sr-only">指标</span></th>
              <th className="px-2 py-1.5 text-right font-normal max-sm:px-1">终身</th>
              {full.map((k) => <th key={k} className="px-2 py-1.5 text-right font-normal max-sm:px-1">近 {k} 笔</th>)}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.label} className="border-b border-border/40 last:border-0">
                <td className="py-1.5 pr-3 text-muted-foreground" title={row.title}>{row.label}</td>
                <td className={cn("px-2 py-1.5 text-right font-semibold max-sm:px-1", row.toneBy && tone(row.toneBy(r.lifetime)))}>{row.get(r.lifetime)}</td>
                {cols.map((w, i) => (
                  <td key={full[i]} className={cn("px-2 py-1.5 text-right font-semibold max-sm:px-1", row.toneBy && tone(row.toneBy(w)))}>{row.get(w)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {next && <p className="mt-2 text-micro text-3">满 {next} 笔后，会多一列最近 {next} 笔的对照。</p>}
      {typeof drift === "number" && (
        <p className="mt-2 text-xs text-muted-foreground">
          近 10 笔胜率比终身{drift >= 0 ? "高" : "低"} <b className={tone(drift)}>{Math.round(Math.abs(drift) * 100)} 个百分点</b>
          {typeof r.profit_factor_drift === "number" && `，总赚 ÷ 总亏差 ${r.profit_factor_drift > 0 ? "+" : ""}${r.profit_factor_drift}`}
          <span className="ml-1 text-micro opacity-70">（你自己的历史统计，不是对下一笔的预测）</span>
        </p>
      )}
    </Panel>
  );
}

function InboxPanel({ inbox, hide }: { inbox: Inbox; hide: boolean }) {
  const title = "值得回头看一眼的";
  if (!inbox.available) return <Panel title={title}><p className="text-xs text-muted-foreground">{inbox.reason}。</p></Panel>;
  return (
    <Panel title={<>{title}<span className="num ml-2 text-caption font-normal text-3">{inbox.count} / {inbox.scanned} 笔</span></>}
      hint={inbox.note}>
      <Notes kind="warn" items={[
        !inbox.baseline.history_enough && `交易还不到 ${inbox.baseline.min_history} 笔，「和自己的习惯比」那几类暂时不查：几笔的中位数不是习惯。`,
        inbox.rules_is_default && "规矩还是初值，「超过自己的规矩」那几类按初值查的。",
        inbox.excursion_hint,
      ]} />
      {!inbox.items.length ? <p className="mt-2 text-xs text-muted-foreground">最近的单子里没有特别不寻常的。</p> : (
        <div className="mt-2 max-h-[28rem] divide-y divide-line overflow-y-auto">
          {inbox.items.map((it) => (
            <div key={it.key} className="py-2.5">
              <div className="flex flex-wrap items-baseline gap-2 text-caption">
                <span className="num text-3">{it.date}</span>
                <b className="font-medium text-1">{it.name || it.symbol}</b>
                {it.playbook && <span className="rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2">{it.playbook}</span>}
                <span className={cn("num font-semibold", tone(it.pnl_pct))}>{pctSigned(it.pnl_pct)}</span>
                {!it.closed && <span className="rounded-xs border border-line-strong px-1.5 py-px text-micro text-2">还在手上</span>}
              </div>
              <ul className="mt-1 space-y-0.5">
                {it.flags.map((f) => <li key={f.key} className="text-caption text-2">· {maskJournalText(f.text, hide)}</li>)}
              </ul>
              {it.note && <p className="mt-1 text-micro text-2">备注：{hide ? "••••" : it.note}</p>}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function ExcursionPanel({ st }: { st: Load<ExcursionView> }) {
  const [open, setOpen] = useState(false);
  const title = "是不是总在最高点前就跑了";
  const hint = "结果只说了终点。最大浮盈 = 这笔最多曾赚到多少，最大浮亏 = 最多曾亏到多少，都按持有期的日线高低价算，是区间的边界，不代表盘中真能按那个价成交。";
  return (
    <Slot st={st} label="最大浮盈浮亏" slow="第一次要逐笔取日线，可能要一会儿；取过的会缓存">
      {(x) => {
        const foot = <Notes items={[x.not_counted_note && `没算进来：${x.not_counted_note}。`, x.intraday_note]} />;
        if (!x.available) return <Panel title={title} hint={hint}><p className="mb-2 text-xs text-muted-foreground">{x.reason}。</p>{foot}</Panel>;
        return (
          <Panel title={title} hint={hint}>
            <Tiles>
              <Tile k="浮盈拿到手几成" v={ratePct(x.median_capture_rate)} sub={`中位数 · ${x.capture_samples} 笔有过浮盈`} />
              <Tile k="从最高点吐回" v={pctSigned(x.median_give_back)} cls="text-warn" sub="中位数" />
              <Tile k="中途最多浮亏" v={pctSigned(x.median_mae)} cls={tone(x.median_mae)} sub="中位数" />
              <Tile k="进场就不对" v={`${x.bad_entry_count} 笔`} sub={`深亏又扛回来 ${x.endured_count} 笔${x.same_day_count ? ` · 同日进出 ${x.same_day_count} 笔` : ""}`} />
            </Tiles>
            {!x.enough_samples && <p role="status" className="mt-3 text-caption text-warning">只有 {x.trades} 笔，样本太少，别下结论。</p>}
            <details className="mt-3 border-t border-line pt-2.5 text-caption text-2">
              <summary className="cursor-pointer text-3">这几个数偏在哪边、怎么看</summary>
              <div className="mt-1.5 space-y-1.5 leading-relaxed">
                {x.capture_note && <p>{x.capture_note}</p>}
                <p>{x.bias_note}</p>
                <p>{x.caveat}</p>
              </div>
            </details>
            <div className="mt-1">{foot}</div>
            <Button size="sm" onClick={() => setOpen((o) => !o)} className="mt-2">{open ? "收起逐笔" : `看逐笔（${x.items.length} 笔）`}</Button>
            {open && (
              <div className="mt-2 max-h-80 overflow-auto">
                <table className="w-full min-w-[640px] text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-border text-micro text-muted-foreground">
                      {["买入 → 卖出", "标的", "落袋", "最大浮盈", "最大浮亏", "回吐", "捕获", "精度"].map((h, i) => (
                        <th key={h} className={cn("px-2 py-1.5 font-normal", i < 2 || i === 7 ? "text-left" : "text-right")}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {x.items.map((r) => (
                      <tr key={r.key} className="border-b border-border/40 last:border-0">
                        <td className="whitespace-nowrap px-2 py-1.5 text-muted-foreground">{r.date}{r.exit_date !== r.date && ` → ${r.exit_date}`}</td>
                        <td className="px-2 py-1.5">{r.name || r.symbol}</td>
                        <td className={cn("px-2 py-1.5 text-right font-semibold", tone(r.realized_pct))}>{pctSigned(r.realized_pct)}</td>
                        {/* 最大浮盈可能是负数:那段最高价从没超过成本,不能写成「+-」也不能涂成涨色 */}
                        <td className={cn("px-2 py-1.5 text-right", r.mfe_pct > 0 ? "text-danger" : "text-muted-foreground")}>
                          {pctSigned(r.mfe_pct)}
                          {r.mfe_certain !== null && <span className="ml-0.5 text-micro text-3" title="确定赚到过（只算中间完整交易日）">≥{r.mfe_certain}</span>}
                        </td>
                        <td className={cn("px-2 py-1.5 text-right", tone(r.mae_pct))} title={r.certain_note ?? undefined}>{pctSigned(r.mae_pct)}</td>
                        <td className="px-2 py-1.5 text-right text-warning">{pctSigned(r.give_back_pct)}</td>
                        <td className={cn("px-2 py-1.5 text-right", (r.capture_rate ?? 0) < 0 && "text-success")} title={r.capture_note ?? undefined}>{ratePct(r.capture_rate)}</td>
                        <td className={cn("px-2 py-1.5 text-micro", r.bars_inner > 0 ? "text-2" : "text-warning")} title={r.precision}>
                          {r.bars_inner > 0 ? `中间 ${r.bars_inner} 天可靠` : r.same_day ? "同日 · 只有上界" : "相邻两天 · 只有上界"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {x.failures.length > 0 && (
              <details className="mt-2 text-micro text-muted-foreground">
                <summary className="cursor-pointer">没取到行情的 {x.failures.length} 笔</summary>
                <ul className="mt-1 space-y-0.5">{x.failures.map((f) => <li key={f.key}>{f.date} {f.name || f.symbol}：{f.why}</li>)}</ul>
              </details>
            )}
          </Panel>
        );
      }}
    </Slot>
  );
}

/** 首屏一句话:平均每笔亏得最多的是哪几种情况(按情绪 / 板位 / 打法 / 是否按计划 / 持有周期) */
function LossHeadline({ v, env }: { v: Ready; env: Load<EnvView> }) {
  const e = env.state === "done" && env.data.available ? env.data : null;
  const leaders = lossLeaders([
    ...(e ? [{ dim: "情绪", groups: e.by_mood }, { dim: "板位", groups: e.by_board }] : []),
    { dim: "打法", groups: v.stats.by_playbook },
    { dim: "计划", groups: v.stats.by_planned },
    { dim: "持有", groups: v.stats.by_hold },
  ]);
  return (
    <Panel title="亏得最多的几种情况" hint={`按平均每笔盈亏 % 排，不按金额排；每组至少 ${LEADER_MIN} 笔有盈亏才参与，「未标注」这类不是一种做法的组不算。只是你自己历史的统计，不是对下一笔的预测。${e ? "" : "情绪和板位两组还没取到，取到才参与。"}`}>
      {!leaders.length ? (
        <p className="text-caption text-2">还没有哪一组平均是亏的（或者样本还不够 {LEADER_MIN} 笔）。记得越多，这里越能说明问题。</p>
      ) : (
        <ol className="space-y-1.5">
          {leaders.map(({ dim, group: g }, i) => (
            <li key={`${dim}-${g.key}`} className="flex flex-wrap items-baseline gap-x-2 text-body">
              <span className="num w-4 text-3">{i + 1}</span>
              <span className="text-3">{dim}</span>
              <b className="font-medium text-1">{g.key}</b>
              <span className="text-2">平均每笔 <b className={cn("num font-semibold", tone(g.avg))}>{pctSigned(g.avg)}</b></span>
              {/* 手机上一律另起一行，和上一行的文字对齐，不时换时不换 */}
              <span className="num text-caption text-3 max-sm:w-full max-sm:pl-6">胜率 {ratePct(g.win_rate)} · {g.scored} 笔{g.scored < SMALL_SAMPLE ? " · 样本少" : ""}</span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

export function LossTab({ v, env, excursion, hide }: { v: Ready; env: Load<EnvView>; excursion: Load<ExcursionView>; hide: boolean }) {
  return (
    <div className="space-y-4">
      <LossHeadline v={v} env={env} />
      <DrawdownReview v={v} env={env.state==="done" && env.data.available ? env.data.rows : []} hide={hide} />
      <Overview v={v} hide={hide} />
      <EquityPanel eq={v.risk.equity} hide={hide} />
      <div className="grid gap-4 lg:grid-cols-2">
        <EnvGroups env={env} hide={hide} />
        <GroupTable title="按打法" hide={hide} groups={v.stats.by_playbook} hint="打板、低吸、接力……哪种更适合你。没填打法的单独一组。" />
        <GroupTable title="按持有周期" hide={hide} groups={v.stats.by_hold} hint="天数按交易日数：买入后下一个交易日卖完就是隔日，周五买、下周一卖也算。同日买卖不等于核实过能做 T。" />
        <RollingPanel r={v.risk.rolling} hide={hide} />
      </div>
      <InboxPanel inbox={v.inbox} hide={hide} />
      <ExcursionPanel st={excursion} />
    </div>
  );
}
