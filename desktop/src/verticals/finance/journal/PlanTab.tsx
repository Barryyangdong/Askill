/**
 * 交易日志 · 按计划了吗:纪律值多少钱(计划外交易的代价)、看错了还是没执行好、自己的规矩违反了哪几条、
 * 计划 → 条件 → 执行复核。系统只对照用户自己写下的规矩和条件,不替他判断该不该交易。
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { hideIf } from "@/lib/privacy";
import {
  moneySigned, pctSigned, ratePct, ruleValueText, tone, violationText,
  type AttributionView, type Discipline, type JournalSettings, type JournalView, type Quadrant, type RuleKey, type Violations,
} from "@/lib/journal";
import { GroupTable, Notes, Panel, Slot, Tile, Tiles } from "./bits";
import { RulesEditor, type Act } from "./forms";
import { PlanReview } from "./PlanReview";
import type { Load } from "./useJournal";

type Ready = Extract<JournalView, { available: true }>;

/** 标过至少一笔「按计划 / 计划外」。一笔都没标时，两张对比表都只会剩「没标」一行，说清楚怎么标就够了 */
const isTagged = (d: Discipline) => d.available && d.planned.count + d.unplanned.count > 0;

function DisciplinePanel({ d, hide }: { d: Discipline; hide: boolean }) {
  if (!d.available) return <Panel title="纪律值多少钱" hint="如果删掉所有「计划外」交易，账户会是什么样。"><p className="text-xs text-muted-foreground">{d.reason}。</p></Panel>;
  if (!isTagged(d)) {
    return (
      <Panel title="纪律值多少钱" hint="如果删掉所有「计划外」交易，账户会是什么样。">
        <p className="text-caption leading-relaxed text-2">
          {d.untagged.count} 笔都还没标是按计划还是计划外。到<Link className="link mx-0.5" to="/journal/records">交易记录</Link>点开一笔，选「改标注」就能标；标过以后，这里会算出计划外的单子一共让你多亏（或多赚）了多少。
        </p>
      </Panel>
    );
  }
  const w = d.what_if_only_planned;
  const rows: [string, typeof d.planned][] = [["按计划", d.planned], ["计划外", d.unplanned], ["没标", d.untagged]];
  return (
    <Panel title="纪律值多少钱" hint={`如果删掉所有「计划外」交易，账户会是什么样。${d.note}`}>
      {w.cost_of_indiscipline !== null && (
        <Tiles>
          <Tile k="实际净盈亏（元）" v={hideIf(hide, moneySigned(w.actual_net))} cls={tone(w.actual_net)} />
          <Tile k="只做按计划的（元）" v={hideIf(hide, moneySigned(w.planned_only_net))} cls={tone(w.planned_only_net)} />
          <Tile k={w.cost_of_indiscipline < 0 ? "计划外交易的代价" : "计划外反而赚了"} v={hideIf(hide, moneySigned(w.cost_of_indiscipline))} cls={tone(w.cost_of_indiscipline)} />
          <Tile k="执行率" v={ratePct(d.execution_rate)} />
        </Tiles>
      )}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-xs tabular-nums sm:min-w-[380px]">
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
    </Panel>
  );
}

const CELLS: { key: Quadrant; tag?: string; tint: string }[] = [
  { key: "right_win", tint: "" },
  { key: "right_lose", tag: "复核执行记录", tint: "before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:bg-warn" },
  { key: "wrong_win", tag: "复核盈利来源", tint: "before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:bg-warn" },
  { key: "wrong_lose", tag: "复核当时条件", tint: "" },
];

function AttributionPanel({ st, hide }: { st: Load<AttributionView>; hide: boolean }) {
  const title = "判断对没对 × 赚没赚";
  const hint = "按入场日分组，含部分卖出。市场条件的命中情况不能证明某笔交易存在执行偏差。";
  return (
    <Slot st={st} label="判断对没对">
      {(a) => {
        const skips = [
          a.skipped_no_read ? `${a.skipped_no_read} 笔那天前一晚没写验证条件（或还没对账），没算进来` : null,
          a.skipped_undecided ? `${a.skipped_undecided} 笔那天的条件一半成立一半不成立，不算判对也不算判错` : null,
          a.skipped_no_amount ? `${a.skipped_no_amount} 笔没有成交明细或还没卖，算不出金额` : null,
        ];
        if (!a.available) return <Panel title={title} hint={hint}><p className="mb-2 text-xs text-muted-foreground">{a.reason}。<Link className="link ml-1" to="/shortline/verify">去写次日验证</Link></p><Notes items={skips} /><Notes kind="warn" items={a.gaps ?? []} /></Panel>;
        return (
          <Panel title={title} hint={<>{hint} {a.note}</>}>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {CELLS.map((c) => {
                const q = a.quadrants[c.key];
                return (
                  <div key={c.key} className={cn("relative rounded bg-layer p-3", q.days > 0 && c.tint)}>
                    <div className="flex flex-wrap items-baseline gap-1.5">
                      <span className="text-caption font-semibold text-1">{a.quadrant_labels[c.key]}</span>
                      {c.tag && q.days > 0 && <span className="text-micro text-warn">{c.tag}</span>}
                    </div>
                    <div className="mt-1 flex items-baseline gap-2">
                      <span className={cn("num text-metric font-medium", q.days ? "text-1" : "text-4")}>{q.days}</span>
                      <span className="text-micro text-muted-foreground">天</span>
                      {q.days > 0 && <span className={cn("num text-caption font-semibold", tone(q.pnl))}>{hideIf(hide, moneySigned(q.pnl))} 元</span>}
                    </div>
                    {q.days > 0 && <p className="mt-1 text-micro text-2">{q.days_list.slice(-6).join("、")}{q.days_list.length > 6 && " 等"}</p>}
                  </div>
                );
              })}
            </div>
            <p className="mt-2.5 text-micro text-muted-foreground">
              共 {a.days_counted} 个有盈亏的交易日（{a.window.from} 至 {a.window.to}）
              {!a.enough_samples && <b className="font-medium text-warn"> · 不到 {a.min_days} 天，样本太少，别急着下结论</b>}
            </p>
            <Notes items={skips} />
            <Notes kind="warn" items={a.gaps} />
          </Panel>
        );
      }}
    </Slot>
  );
}

/** 违反记录先列这么多条，其余点「显示全部」 */
const FIRST = 10;

function RulesPanel({ vi, settings, today, hide, act }: { vi: Violations; settings: JournalSettings; today: string; hide: boolean; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [all, setAll] = useState(false);
  // 新的在前：只列前几条时，先看到的是最近犯的
  const list = vi.available ? [...vi.violations].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)) : [];
  const statuses = vi.available ? Object.entries(vi.rule_status).filter(([, s]) => s.startsWith("unavailable")) : [];
  const label = (k: string) => settings.labels.rules[k as RuleKey] ?? k;
  return (
    <Panel title="你自己的规矩" hint="系统只检查你有没有违反自己写下的规矩，不替你判断该不该交易。"
      actions={(
        <Button size="sm" onClick={() => setEditing((x) => !x)}
          className={cn(settings.rules_default && !editing && "border-warning/40 text-warning")}>
          {editing ? "收起" : settings.rules_default ? "还在用初值 · 改成你自己的" : "改我的规矩"}
        </Button>
      )}>
      {editing && <div className="mb-3"><RulesEditor settings={settings} act={act} onDone={() => setEditing(false)} /></div>}
      <p className="mb-2 text-micro text-muted-foreground">
        现在的规矩：{(Object.keys(settings.rules) as RuleKey[]).map((k) => `${settings.labels.rules[k]} ${ruleValueText(k, settings.rules[k])}`).join(" · ")}
      </p>
      <Notes kind="warn" items={statuses.map(([k, s]) => `${label(k)}没法完整核对：${s.replace(/^unavailable[::]?/, "")}`)} />
      {!vi.available ? <p className="text-xs text-muted-foreground">{vi.reason}。</p>
        : vi.violation_count === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">{statuses.length ? "查得到的范围内没有违反；上面没法核对的规矩不能算通过。" : "查过的规矩都没有违反记录。"}</p>
        ) : (
          <div className="mt-1 space-y-1">
            {(all ? list : list.slice(0, FIRST)).map((v, i) => (
              <div key={`${v.date}-${v.rule}-${i}`} className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                {/* 手机上今年的省掉年份，一条正好一行 */}
                <span className="shrink-0 text-muted-foreground sm:w-20"><span className={cn(v.date.startsWith(today.slice(0, 4)) && "max-sm:hidden")}>{v.date.slice(0, 5)}</span>{v.date.slice(5)}</span>
                <span className="rounded bg-warning/15 px-1.5 py-0.5 text-micro font-semibold text-warning">{v.label}</span>
                <span className="text-muted-foreground">{violationText(v, hide)}<span className="ml-1 text-micro text-3">（上限 {ruleValueText(v.rule, v.limit)}）</span></span>
              </div>
            ))}
            {list.length > FIRST && <button type="button" className="link text-caption" aria-expanded={all} onClick={() => setAll((x) => !x)}>{all ? "收起" : `显示全部 ${list.length} 条`}</button>}
          </div>
        )}
      {vi.available && vi.after_loss_streak.trades > 0 && (
        <p className="mt-3 border-t border-border pt-2.5 text-xs text-muted-foreground">
          你连亏 {vi.after_loss_streak.threshold} 笔后又做了 <b className="text-foreground">{vi.after_loss_streak.trades}</b> 笔，平均 <b className={tone(vi.after_loss_streak.avg_pct)}>{pctSigned(vi.after_loss_streak.avg_pct)}</b>，胜率 <b className="text-foreground">{ratePct(vi.after_loss_streak.win_rate)}</b>
          <span className="ml-1 text-micro opacity-70">（你自己的历史，不是建议）</span>
        </p>
      )}
    </Panel>
  );
}

export function PlanTab({ v, attribution, hide, act }: { v: Ready; attribution: Load<AttributionView>; hide: boolean; act: Act }) {
  return (
    <div className="space-y-4">
      {isTagged(v.risk.discipline) ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <DisciplinePanel d={v.risk.discipline} hide={hide} />
          <GroupTable title="按是否按计划" hide={hide} groups={v.stats.by_planned} hint="「计划外」的单子是不是亏得更多：最容易发现纪律问题的一组。" />
        </div>
      ) : <DisciplinePanel d={v.risk.discipline} hide={hide} />}
      <AttributionPanel st={attribution} hide={hide} />
      <RulesPanel vi={v.risk.violations} settings={v.settings} today={v.today} hide={hide} act={act} />
      <PlanReview hide={hide} />
    </div>
  );
}
