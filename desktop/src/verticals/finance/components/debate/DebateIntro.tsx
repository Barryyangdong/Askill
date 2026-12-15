/**
 * 开始之前：说清楚这是什么、会得到什么、要多久，深度用并排的选项卡选。
 */
import { isImeComposing } from "../../../../core/lib/hotkeys";
import "./debate.css";
import type { ReactNode } from "react";
import { Play } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { ResearchPath } from "../ResearchPath";

export const DEPTHS = [
  { rounds: 1, name: "快速对照", stages: 3, time: "约 40 秒" },
  { rounds: 2, name: "完整辩论", stages: 7, time: "约 1 分半" },
] as const;
export const depthLabel = (rounds: number) => DEPTHS.find(d => d.rounds === rounds)?.name ?? "";

const OPENING = { scene: "opening", title: "各自立论", detail: "独立查找依据" } as const;
const JUDGMENT = { scene: "compare", title: "给出倾向", detail: "核对证据与条件" } as const;
const EXCHANGE = [
  { scene: "challenge", title: "互相质询", detail: "检查推理缺口" },
  { scene: "revise", title: "回应修正", detail: "补依据或撤回论点" },
] as const;

export function DebateIntro({ name, symbol, rounds, onRounds, onStart, canStart, notice, onBack }: {
  name?: string; symbol: string; rounds: number; onRounds: (r: number) => void; onStart: () => void; canStart: boolean;
  /** 开不了的原因（港美股） */
  notice?: ReactNode;
  /** 已有结果时，回到结果 */
  onBack?: () => void;
}) {
  const quick = rounds === 1;
  const mode = quick ? DEPTHS[0] : DEPTHS[1];
  return <section className="dbt-intro" aria-label="开一场多空辩论">
    <header className="dbt-intro-head">
      <div>
        <h2>{quick ? "对照" : "让多方和空方就"}{name ? `「${name}」` : symbol ? ` ${symbol} ` : "这只股票"}{quick ? "的正反证据" : "当面对质"}</h2>
        <p>从同一份资料出发，核对关键数字，找出结论会改变的条件。</p>
      </div>
      {onBack && <Button variant="ghost" size="sm" onClick={onBack}>回到上一场结果</Button>}
    </header>
    <div aria-live="polite" aria-atomic="true" className="dbt-route">
      <ResearchPath label={mode.name + "流程"} steps={[OPENING, ...(quick ? [] : EXCHANGE), JUDGMENT]} />
    </div>
    <div className="dbt-depths" role="radiogroup" aria-label="辩论深度"
      onKeyDown={(e) => {
        if (isImeComposing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
        if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const index = e.key === "Home" ? 0 : e.key === "End" ? 1 : quick ? 1 : 0;
        e.currentTarget.querySelectorAll("button")[index]?.focus();
        onRounds(index + 1);
      }}>
      {DEPTHS.map(d => <button key={d.rounds} type="button" tabIndex={rounds === d.rounds ? 0 : -1} onClick={() => onRounds(d.rounds)}
        role="radio" aria-checked={rounds === d.rounds} className="dbt-depth">
        <span className="dbt-depth-top"><strong>{d.name}</strong>{d.rounds === 2 && <span className="dbt-depth-tag">推荐</span>}</span>
        <span className="dbt-depth-meta"><span>{d.stages} 个环节</span><span>{d.time}</span></span>
      </button>)}
    </div>
    {notice}
    <div className="dbt-intro-go">
      <Button variant="primary" onClick={onStart} disabled={!canStart} icon={<Play strokeWidth={1.75} />}>开始辩论</Button>
      <span className="dbt-intro-note">完成后自动存入辩论记录</span>
    </div>
  </section>;
}
