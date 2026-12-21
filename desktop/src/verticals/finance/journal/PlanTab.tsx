/**
 * 守规矩了吗（/journal/plans）：本周小结（在规矩内 / 规矩外各几笔、各自盈亏）→ 我的底线（自己写的 6 条）→ 逐笔核对。
 * 挂了「我的模式」的买入由程序按那个模式前一个交易日记下的计划自动判定在不在规矩内（后端 journal/mode_check.ts）；
 * 没挂的保留自己标的。页底给手写过旧「我的打法」的人一个只读入口。
 * 🔴 成交、金额、对账结果只给这一页看：不登记 AI 页面上下文（不调 useAiPage）；隐私模式遮金额。
 */
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { hideIf } from "@/lib/privacy";
import {
  moneySigned, pctSigned, ratePct, ruleValueText, tone, violationText,
  type Discipline, type JournalSettings, type JournalView, type RuleKey, type Violations,
} from "@/lib/journal";
import { Notes, Panel, Tile, Tiles } from "./bits";
import { RulesEditor, type Act } from "./forms";
import { PlanReview } from "./PlanReview";
import { OldModes } from "./OldModes";
import { latestBuyWeek, weekCountsText, weekDiscipline, weekStart, type WeekBucket } from "./discipline";

type Ready = Extract<JournalView, { available: true }>;

const md = (d: string) => d.slice(5);
/** 左边一栏已经写了日期：说明里开头的同一个日期去掉 */
const withoutDate = (text: string, date: string) => (text.startsWith(`${date} `) ? text.slice(date.length + 1) : text);

/**
 * 本周小结：本周有买入就按本周算；本周没有、以前有，显示最近有买入的那一周，下面小字「本周还没有买入」；
 * 一笔记录都没有时只留一句话和一个去记一笔的按钮。数字格只在有数据时出现。
 */
export function WeekPanel({ v, d, hide }: { v: Ready; d: Discipline; hide: boolean }) {
  const current = useMemo(() => weekDiscipline(v.rows, v.today), [v.rows, v.today]);
  const week = useMemo(() => current.total ? current : latestBuyWeek(v.rows, v.today), [current, v.rows, v.today]);
  const modes = v.my_modes ?? [];
  const navigate = useNavigate();
  if (!week) {
    return (
      <Panel title="本周小结">
        <p className="text-caption text-2">本周还没有买入。记一笔或导入成交单后，这里会告诉你几笔在规矩内。</p>
        <Button size="sm" className="mt-3" onClick={() => navigate("/journal/records?entry=record")}>记一笔</Button>
      </Panel>
    );
  }
  const isNow = week === current;
  const lastWeek = !isNow && week.from === weekStart(new Date(Date.parse(`${weekStart(v.today)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10));
  const span = `${md(week.from)} 至 ${md(week.friday)}`;
  const label = isNow ? "本周" : lastWeek ? `上周（${span}）` : `${span} 那一周`;
  const sub = (b: WeekBucket) => !b.count ? undefined
    : b.net === null ? "还没卖，盈亏没出来"
    : `合计 ${hideIf(hide, moneySigned(b.net))} 元 · 平均每笔 ${pctSigned(b.avg_pct)}`;
  const unlinked = week.total - week.linked;
  return (
    <Panel title="本周小结" hint={`${isNow ? `本周（${week.from} 起）` : "最近有买入的那一周"}入场的交易。挂了模式的由程序按模式记下的计划判定，没挂的按你自己标的。盈亏只算已经卖出的部分，已扣费用。`}>
      {!isNow && <>
        <p className="text-caption text-1">{label}买入 {week.total} 笔：{weekCountsText(week)}</p>
        <p className="mb-3 text-micro text-3">本周还没有买入</p>
      </>}
      <Tiles>
        <Tile k="在规矩内" v={`${week.planned.count} 笔`} sub={sub(week.planned)} />
        <Tile k="规矩外" v={`${week.unplanned.count} 笔`} cls={week.unplanned.count ? "text-warn" : undefined} sub={sub(week.unplanned)} />
        {week.unknown.count > 0 && <Tile k="没法判" v={`${week.unknown.count} 笔`} sub="买入前一天的计划缺失，见下面逐笔核对" />}
        {week.untagged.count > 0 && <Tile k="没标" v={`${week.untagged.count} 笔`} sub="没挂模式也没自己标" />}
      </Tiles>
      {!modes.length
        ? <p className="mt-3 text-caption text-3">还没有我的模式，上面是你自己标的。<Link className="link" to="/modes">把你的做法定成模式</Link>，以后买入挂上模式就自动核对。</p>
        : unlinked > 0 && <p className="mt-3 text-caption text-3">{isNow ? "本周" : "那一周"}有 {unlinked} 笔没挂模式：在交易记录里这一笔上挂上，就能自动核对。</p>}
      {d.available && <WholeLedger d={d} hide={hide} />}
    </Panel>
  );
}

function WholeLedger({ d, hide }: { d: Extract<Discipline, { available: true }>; hide: boolean }) {
  const w = d.what_if_only_planned;
  const rows: [string, typeof d.planned][] = [["在规矩内", d.planned], ["规矩外", d.unplanned], ["没标", d.untagged]];
  return (
    <details className="mt-3 border-t border-line pt-3">
      <summary className="cursor-pointer text-caption text-2">全部记录：只做规矩内的会怎样</summary>
      {w.cost_of_indiscipline !== null && (
        <div className="mt-3">
          <Tiles>
            <Tile k="实际净盈亏（元）" v={hideIf(hide, moneySigned(w.actual_net))} cls={tone(w.actual_net)} />
            <Tile k="只做规矩内的（元）" v={hideIf(hide, moneySigned(w.planned_only_net))} cls={tone(w.planned_only_net)} />
            <Tile k={w.cost_of_indiscipline < 0 ? "规矩外交易的代价" : "规矩外反而赚了"} v={hideIf(hide, moneySigned(w.cost_of_indiscipline))} cls={tone(w.cost_of_indiscipline)} />
            <Tile k="规矩内的占比" v={ratePct(d.execution_rate)} />
          </Tiles>
        </div>
      )}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[380px] text-xs tabular-nums">
          <thead>
            <tr className="border-b border-border text-micro text-muted-foreground">
              {["", "笔数", "胜率", "平均每笔", "净盈亏（元）"].map((h, i) => <th key={i} className={cn("px-2 py-1.5 font-normal", i ? "text-right" : "text-left")}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(([k, b]) => (
              <tr key={k} className="border-b border-border/40 last:border-0">
                <td className="px-2 py-1.5 font-medium">{k}</td>
                <td className="px-2 py-1.5 text-right">{b.count}</td>
                <td className="px-2 py-1.5 text-right">{ratePct(b.win_rate)}</td>
                <td className={cn("px-2 py-1.5 text-right", tone(b.avg_pct))}>{pctSigned(b.avg_pct)}</td>
                <td className={cn("px-2 py-1.5 text-right", tone(b.net_pnl))}>{hideIf(hide, moneySigned(b.net_pnl))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-micro text-3">{d.note}</p>
    </details>
  );
}

function RulesPanel({ vi, settings, hide, act }: { vi: Violations; settings: JournalSettings; hide: boolean; act: Act }) {
  const [editing, setEditing] = useState(false);
  const statuses = vi.available ? Object.entries(vi.rule_status).filter(([, s]) => s.startsWith("unavailable")) : [];
  const label = (k: string) => settings.labels.rules[k as RuleKey] ?? k;
  return (
    <Panel title="我的底线" hint="系统只检查你有没有违反自己写下的这几条底线，不替你判断该不该交易。"
      actions={(
        <Button size="sm" onClick={() => setEditing((x) => !x)}
          className={cn(settings.rules_default && !editing && "border-warning/40 text-warning")}>
          {editing ? "收起" : settings.rules_default ? "还在用初值 · 改成你自己的" : "改我的底线"}
        </Button>
      )}>
      {editing && <div className="mb-3"><RulesEditor settings={settings} act={act} onDone={() => setEditing(false)} /></div>}
      <p className="mb-2 text-micro text-muted-foreground">
        现在的底线：{(Object.keys(settings.rules) as RuleKey[]).map((k) => `${settings.labels.rules[k]} ${ruleValueText(k, settings.rules[k])}`).join(" · ")}
      </p>
      <Notes kind="warn" items={statuses.map(([k, s]) => `${label(k)}没法完整核对：${s.replace(/^unavailable[::]?/, "")}`)} />
      {!vi.available ? <p className="text-xs text-muted-foreground">{vi.reason}。</p>
        : vi.violation_count === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">{statuses.length ? "查得到的范围内没有违反；上面没法核对的底线不能算通过。" : "查过的底线都没有违反记录。"}</p>
        ) : (
          <div className="mt-1 max-h-60 space-y-1 overflow-y-auto">
            {vi.violations.map((v, i) => (
              <div key={`${v.date}-${v.rule}-${i}`} className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                <span className="w-20 shrink-0 text-muted-foreground">{v.date}</span>
                <span className="rounded bg-warning/15 px-1.5 py-0.5 text-micro font-semibold text-warning">{v.label}</span>
                <span className="text-muted-foreground">{withoutDate(violationText(v, hide), v.date)}</span>
                <span className="text-micro text-3">（你的上限 {ruleValueText(v.rule, v.limit)}）</span>
              </div>
            ))}
          </div>
        )}
      {vi.available && vi.after_loss_streak.trades > 0 && (
        <p className="mt-3 border-t border-border pt-2.5 text-xs text-muted-foreground">
          你连亏 {vi.after_loss_streak.threshold} 笔后又做了 <b className="text-foreground">{vi.after_loss_streak.trades}</b> 笔，
          平均 <b className={tone(vi.after_loss_streak.avg_pct)}>{pctSigned(vi.after_loss_streak.avg_pct)}</b>，胜率 <b className="text-foreground">{ratePct(vi.after_loss_streak.win_rate)}</b>
          <span className="ml-1 text-micro opacity-70">（你自己的历史，不是建议）</span>
        </p>
      )}
    </Panel>
  );
}

export function PlanTab({ v, hide, act, onSettings }: { v: Ready; hide: boolean; act: Act; onSettings?: () => void }) {
  return (
    <div className="space-y-4">
      <WeekPanel v={v} d={v.risk.discipline} hide={hide} />
      <RulesPanel vi={v.risk.violations} settings={v.settings} hide={hide} act={act} />
      <PlanReview rows={v.rows} hide={hide} onSettings={onSettings} />
      <OldModes modes={v.modes} />
    </div>
  );
}
