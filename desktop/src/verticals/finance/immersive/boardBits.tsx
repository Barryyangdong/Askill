/**
 * 看板总览的两块通用格子（今日看板、历史与统计看板用；盘面总览有自己的 overview.tsx）：
 *   BoardHero    结论：前 lead 段大号（默认两段），其余一行小字；规则在 ⓘ 里
 *   BoardMetrics 读数带：一行多格，格间细线（标签 / 22px 数值 / 补充）
 */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { InfoTip } from "../review/blocks/InfoTip";

export function BoardHero({ kicker, rule, parts, loading, lead = 2, empty = "还没有可以下结论的读数" }: {
  kicker: string; rule: string; parts: string[]; loading: boolean; lead?: 1 | 2; empty?: string;
}) {
  const [a, ...tail] = parts;
  const b = lead === 2 ? tail[0] : undefined;
  const rest = lead === 2 ? tail.slice(1) : tail;
  return (
    <div className="imm-hero-body">
      <p className="imm-kicker">{kicker} · 程序按规则生成 <InfoTip label={`${kicker}的规则`}>{rule}</InfoTip></p>
      <p className="imm-hero-line" title={parts.join(" · ")}>
        {!a ? (loading ? <span className="skeleton inline-block h-8 w-72 align-middle" aria-label="加载中" /> : <span className="text-page font-normal text-3">{empty}</span>)
          : <span className="num">{a}{b && <><span className="imm-hero-sep" aria-hidden="true"> · </span>{b}</>}</span>}
      </p>
      <p className="imm-hero-sub">{rest.map(t => <span key={t} className="num whitespace-nowrap">{t}</span>)}</p>
    </div>
  );
}

export interface BoardMetric { key: string; label: string; value: ReactNode; sub?: ReactNode; tone?: "up" | "down" }
export function BoardMetrics({ items, label }: { items: BoardMetric[]; label: string }) {
  return (
    <div className="imm-metrics" role="group" aria-label={label}>
      {items.map(m => <div key={m.key} className="imm-metric">
        <span className="imm-metric-label">{m.label}</span>
        <span className={cn("num imm-metric-value", m.tone === "up" ? "text-up" : m.tone === "down" ? "text-down" : "text-1")}>{m.value}</span>
        {m.sub != null && <span className="imm-metric-sub">{m.sub}</span>}
      </div>)}
    </div>
  );
}
