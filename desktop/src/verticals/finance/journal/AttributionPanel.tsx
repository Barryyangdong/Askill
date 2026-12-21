/**
 * 入场日市场条件 × 已实现损益（看错了还是没执行好）：按入场前一晚写下的验证条件成立与否、这一天赚没赚分四格。
 * 原在「按计划了吗」，2026-12-21 挪到交易记录的「分析」页（它是盈亏的拆法，不是纪律检查）。
 */
import { cn } from "@/lib/utils";
import { hideIf } from "@/lib/privacy";
import { moneySigned, tone, type AttributionView, type Quadrant } from "@/lib/journal";
import { Notes, Panel, Slot } from "./bits";
import type { Load } from "./useJournal";

const CELLS: { key: Quadrant; tag?: string; tint: string }[] = [
  { key: "right_win", tint: "" },
  { key: "right_lose", tag: "复核执行记录", tint: "before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:bg-warn" },
  { key: "wrong_win", tag: "复核盈利来源", tint: "before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:bg-warn" },
  { key: "wrong_lose", tag: "复核当时条件", tint: "" },
];

export function AttributionPanel({ st, hide }: { st: Load<AttributionView>; hide: boolean }) {
  const title = "入场日市场条件 × 已实现损益";
  const hint = "按入场日分组，含部分卖出。市场条件的命中情况不能证明某笔交易存在执行偏差。";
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

