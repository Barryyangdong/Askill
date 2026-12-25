/**
 * 开始之前：一屏只做一件事 —— 点「开始辩论」。
 * 上面说清会得到什么；中间一行写这只票手上有多少短线材料（材料少的先说，免得白等一场）；
 * 按钮旁边写要等多久、能不能离开。深度默认完整辩论，快速对照收成一行小选项。
 */
import { isImeComposing } from "../../../../core/lib/hotkeys";
import "./debate.css";
import type { ReactNode } from "react";
import { Play } from "lucide-react";

import { Button } from "@/components/ui/Button";
import type { DebateMaterial } from "@/lib/debateModel";
import { ResearchPath } from "../ResearchPath";

/** 耗时按接模型 API 实测写（完整一场：取资料加七个环节约 50 秒）；接本机 Agent 会更久，按钮旁边写明看接入的 AI */
export const DEPTHS = [
  { rounds: 2, name: "完整辩论", stages: 7, time: "约 1 分钟" },
  { rounds: 1, name: "快速对照", stages: 3, time: "约半分钟" },
] as const;
export const depthLabel = (rounds: number) => DEPTHS.find(d => d.rounds === rounds)?.name ?? "";

const OPENING = { scene: "opening", title: "各自立论", detail: "独立查找依据" } as const;
const JUDGMENT = { scene: "compare", title: "给出倾向", detail: "核对证据与条件" } as const;
const EXCHANGE = [
  { scene: "challenge", title: "互相质询", detail: "检查推理缺口" },
  { scene: "revise", title: "回应修正", detail: "补依据或撤回论点" },
] as const;

export function DebateIntro({ name, symbol, rounds, onRounds, onStart, canStart, notice, onBack, material }: {
  name?: string; symbol: string; rounds: number; onRounds: (r: number) => void; onStart: () => void; canStart: boolean;
  /** 开不了的原因（港美股） */
  notice?: ReactNode;
  /** 已有结果时，回到结果 */
  onBack?: () => void;
  /** 这只票手上的短线材料（个股短线档案里的公开读数拼的一句） */
  material?: DebateMaterial | null;
}) {
  const quick = rounds === 1;
  const mode = DEPTHS.find(d => d.rounds === rounds) ?? DEPTHS[0];
  // 股票名不拆行（窄屏上「上 / 纬新材」这种断法很难看）
  const who = name ? <span className="whitespace-nowrap">「{name}」</span> : symbol ? <span className="whitespace-nowrap"> {symbol} </span> : "这只股票";
  return <section className="dbt-intro" aria-label="开一场多空辩论">
    <header className="dbt-intro-head">
      <div>
        <h2>{quick ? <>对照{who}的正反证据</> : <>让多方和空方就{who}当面对质</>}</h2>
        <p>{quick ? "两边拿同一份实时资料各自立论，第三方直接判断哪一方的论据更站得住。"
          : "两边拿同一份实时资料各自立论、互相质询、再回应修正。最后告诉你哪一方的论据更站得住、凭的是哪几个数、接下来该盯什么。"}</p>
      </div>
      {onBack && <Button variant="ghost" size="sm" onClick={onBack}>回到上一场结果</Button>}
    </header>
    <div aria-live="polite" aria-atomic="true" className="dbt-route">
      <ResearchPath label={mode.name + "流程"} steps={[OPENING, ...(quick ? [] : EXCHANGE), JUDGMENT]} />
    </div>
    {material && <p className="dbt-material" data-thin={material.thin || undefined}>
      <span className="dbt-material-label">这只票的短线材料</span>{material.text}
      {material.thin && <span className="dbt-material-warn">眼下不在短线焦点里，可辩的材料少，结论多半是「证据不足」。</span>}
    </p>}
    {notice}
    <div className="dbt-intro-go">
      <Button variant="primary" onClick={onStart} disabled={!canStart} icon={<Play strokeWidth={1.75} />}>开始辩论</Button>
      <span className="dbt-intro-note">{mode.time}，快慢看接入的 AI · 开始后可以离开，跑完自动存进辩论记录</span>
    </div>
    <div className="dbt-depths" role="radiogroup" aria-label="辩论深度"
      onKeyDown={(e) => {
        if (isImeComposing(e) || e.metaKey || e.ctrlKey || e.altKey) return;
        if (!["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const at = DEPTHS.findIndex(d => d.rounds === rounds);
        const index = e.key === "Home" ? 0 : e.key === "End" ? DEPTHS.length - 1 : (at + 1) % DEPTHS.length;
        e.currentTarget.querySelectorAll("button")[index]?.focus();
        onRounds(DEPTHS[index]!.rounds);
      }}>
      <span className="dbt-depths-label">深度</span>
      {DEPTHS.map(d => <button key={d.rounds} type="button" tabIndex={rounds === d.rounds ? 0 : -1} onClick={() => onRounds(d.rounds)}
        role="radio" aria-checked={rounds === d.rounds} className="dbt-depth">
        <strong>{d.name}</strong><span>{d.stages} 个环节 · {d.time}</span>
      </button>)}
    </div>
  </section>;
}
