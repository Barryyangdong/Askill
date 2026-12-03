/**
 * 交易日志 · 按计划了吗:纪律值多少钱(计划外交易的代价)、看错了还是没执行好、自己的规矩违反了哪几条、
 * 计划 → 条件 → 执行复核。系统只对照用户自己写下的规矩和条件,不替他判断该不该交易。
 */
import { useState } from "react";
import { cn } from "@/lib/utils";
import { hideIf } from "@/lib/privacy";
import {
  moneySigned, pctSigned, ratePct, ruleValueText, tone, violationText,
  type AttributionView, type Discipline, type JournalSettings, type JournalView, type Quadrant, type RuleKey, type Violations,
} from "@/lib/journal";
import { BTN_GHOST, GroupTable, Notes, Panel, Slot, Tile } from "./bits";
import { RulesEditor, type Act } from "./forms";
import { PlanReview } from "./PlanReview";
import type { Load } from "./useJournal";

type Ready = Extract<JournalView, { available: true }>;

function DisciplinePanel({ d, hide }: { d: Discipline; hide: boolean }) {
  if (!d.available) return <Panel title="纪律值多少钱" hint="如果删掉所有「计划外」交易，账户会是什么样。"><p className="text-xs text-muted-foreground">{d.reason}。</p></Panel>;
  const w = d.what_if_only_planned;
  const rows: [string, typeof d.planned][] = [["按计划", d.planned], ["计划外", d.unplanned], ["没标", d.untagged]];
  return (
    <Panel title="纪律值多少钱" hint={`如果删掉所有「计划外」交易，账户会是什么样。${d.note}`}>
      {w.cost_of_indiscipline !== null && (
        <div className="flex flex-wrap items-center gap-3">
          <Tile k="实际净盈亏（元）" v={hideIf(hide, moneySigned(w.actual_net))} cls={tone(w.actual_net)} />
          <span className="text-lg text-muted-foreground">→</span>
          <Tile k="只做按计划的（元）" v={hideIf(hide, moneySigned(w.planned_only_net))} cls={tone(w.planned_only_net)} />
          <Tile k={w.cost_of_indiscipline < 0 ? "计划外交易的代价" : "计划外反而赚了"} v={hideIf(hide, moneySigned(w.cost_of_indiscipline))} cls={tone(w.cost_of_indiscipline)} />
          <Tile k="执行率" v={ratePct(d.execution_rate)} />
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
    </Panel>
  );
}

const CELLS: { key: Quadrant; tag?: string; tint: string }[] = [
  { key: "right_win", tint: "" },
  { key: "right_lose", tag: "执行问题", tint: "before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:bg-warn" },
  { key: "wrong_win", tag: "运气", tint: "before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:bg-warn" },
  { key: "wrong_lose", tag: "判断问题", tint: "" },
];

function AttributionPanel({ st, hide }: { st: Load<AttributionView>; hide: boolean }) {
  const title = "看错了，还是没执行好";
  const hint = "把「前一晚写给下一场的验证条件成立没成立」和「那天自己赚没赚」交叉起来。看对了却亏钱和看错了才亏钱是两个病：一个要改执行，一个要改读盘。";
  return (
    <Slot st={st} label="判断与执行归因">
      {(a) => {
        const skips = [
          a.skipped_no_read ? `${a.skipped_no_read} 笔那天前一晚没写验证条件（或还没对账），没算进来` : null,
          a.skipped_undecided ? `${a.skipped_undecided} 笔那天的条件一半成立一半不成立，不算判对也不算判错` : null,
          a.skipped_no_amount ? `${a.skipped_no_amount} 笔没有成交明细或还没卖，算不出金额` : null,
        ];
        if (!a.available) return <Panel title={title} hint={hint}><p className="mb-2 text-xs text-muted-foreground">{a.reason}。</p><Notes items={skips} /><Notes kind="warn" items={a.gaps ?? []} /></Panel>;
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

function RulesPanel({ vi, settings, hide, act }: { vi: Violations; settings: JournalSettings; hide: boolean; act: Act }) {
  const [editing, setEditing] = useState(false);
  const statuses = vi.available ? Object.entries(vi.rule_status).filter(([, s]) => s.startsWith("unavailable")) : [];
  const label = (k: string) => settings.labels.rules[k as RuleKey] ?? k;
  return (
    <Panel title="你自己的规矩" hint="系统只检查你有没有违反自己写下的规矩，不替你判断该不该交易。"
      actions={(
        <button type="button" onClick={() => setEditing((x) => !x)}
          className={cn(BTN_GHOST, settings.rules_default && !editing && "border-warning/40 text-warning")}>
          {editing ? "收起" : settings.rules_default ? "还在用初值 · 改成你自己的" : "改我的规矩"}
        </button>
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
          <div className="mt-1 max-h-60 space-y-1 overflow-y-auto">
            {vi.violations.map((v, i) => (
              <div key={`${v.date}-${v.rule}-${i}`} className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                <span className="w-20 shrink-0 text-muted-foreground">{v.date}</span>
                <span className="rounded bg-warning/15 px-1.5 py-0.5 text-micro font-semibold text-warning">{v.label}</span>
                <span className="text-muted-foreground">{violationText(v, hide)}</span>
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

export function PlanTab({ v, attribution, hide, act }: { v: Ready; attribution: Load<AttributionView>; hide: boolean; act: Act }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <DisciplinePanel d={v.risk.discipline} hide={hide} />
        <GroupTable title="按是否按计划" hide={hide} groups={v.stats.by_planned} hint="「计划外」的单子是不是亏得更多：最容易发现纪律问题的一组。" />
      </div>
      <AttributionPanel st={attribution} hide={hide} />
      <RulesPanel vi={v.risk.violations} settings={v.settings} hide={hide} act={act} />
      <PlanReview hide={hide} />
    </div>
  );
}
