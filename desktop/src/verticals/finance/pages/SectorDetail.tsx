import { useEffect, useRef, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { ArrowLeft, Check, Copy, Send } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiDraft, useAiPage } from "../../../core/ai/pageContext";
import { Panel } from "@/components/ui/Panel";
import { Disclaimer } from "@/components/ui/Disclaimer";
import sectorsData from "@/data/sectors.json";
import { sectorSteps, sectorTabs, type SectorStep } from "@/lib/sectorPrompts";

/** 一步提示词：复制到自己常用的 AI，或填进右上角「问 Agent」（不自动发送） */
export function StepCard({ step, onSend }: { step: SectorStep; onSend: ((text: string) => void) | null }) {
  const identity = useRef(step.prompt);
  identity.current = step.prompt;
  useEffect(() => { identity.current = step.prompt; setCopied(null); return () => { identity.current = ""; }; }, [step.prompt]);
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  useEffect(() => {
    if (copied !== "ok") return;
    const t = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    const prompt = step.prompt;
    try {
      await navigator.clipboard.writeText(step.prompt);
      if (identity.current === prompt) setCopied("ok");
    } catch {
      if (identity.current === prompt) setCopied("fail");
    }
  };
  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="num shrink-0 rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2">第 {step.n} 步</span>
          <h3 className="min-w-0 text-body font-semibold text-1">{step.title}</h3>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={() => void copy()}
            className="inline-flex h-7 items-center gap-1 rounded px-2 text-caption text-2 hover:bg-layer hover:text-1">
            {copied === "ok" ? <Check className="h-3.5 w-3.5 text-2" /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />}
            {copied === "ok" ? "已复制" : "复制"}
          </button>
          {onSend && (
            <button type="button" onClick={() => onSend(step.prompt)} title="填进右上角「问 Agent」的输入框，看过再发送"
              className="inline-flex h-7 items-center gap-1 rounded border border-line-strong px-2 text-caption text-1 hover:bg-layer">
              <Send className="h-3.5 w-3.5" strokeWidth={1.75} /> 发给 Agent
            </button>
          )}
        </div>
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-caption text-3 hover:text-1">看提示词全文</summary>
        <pre className="mt-2 whitespace-pre-wrap rounded bg-layer p-3 font-sans text-caption leading-relaxed text-2">{step.prompt}</pre>
      </details>
      {copied === "fail" && <p className="mt-2 text-caption text-warn">复制没成功，可以展开全文手动选中复制。</p>}
    </Panel>
  );
}

export function SectorDetail() {
  const { key } = useParams();
  const sector = sectorsData.sectors.find((s) => s.key === key);
  const send = useAiDraft();

  // 🔴 必须在下面那个 early return **之前**调：条件调用 hook 会让
  //    "找不到板块"和"找到了"两种渲染的 hook 数量不一致，React 直接报错。
  useAiPage(sector ? {
    key: `sector:${sector.key}`,
    title: sector.label,
    context:
      `板块：${sector.label}\n定位：${sector.tagline}\n` +
      (sector.verified && sector.nodes.length ? `已核实的产业链环节：${sector.nodes.join("、")}\n` : "") +
      `研究栏目（分步提示词，用户会逐步发来）：${sectorTabs(sector).join("、")}`,
    suggestions: ["第 1 步该先读哪些资料", "这个板块的产业链大致分几段", "哪个环节最可能卡脖子"],
  } : null);

  if (!sector) {
    return (
      <div className="py-20 text-center text-body text-3">
        未找到该板块。<Link to="/sectors" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">返回产业研究</Link>
      </div>
    );
  }

  const steps = sectorSteps(sector);

  return (
    <div>
      <Link to="/sectors" className="mb-3 inline-flex items-center gap-1 text-caption text-2 hover:text-1">
        <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} /> 产业研究
      </Link>

      <PageHeader
        title={sector.label}
        subtitle={sector.tagline}
      />

      {sector.verified && sector.nodes.length > 0 && (
        <div className="mb-6">
          <h3 className="mb-2 text-body font-semibold text-1">核心环节 <span className="num font-normal text-3">{sector.nodes.length}</span></h3>
          <div className="flex flex-wrap gap-1.5">
            {sector.nodes.map((n) => (
              <span key={n} className="rounded bg-layer px-2.5 py-1 text-body text-1">
                {n}
              </span>
            ))}
          </div>
        </div>
      )}

      <section>
        <h3 className="text-body font-semibold text-1">让 AI 一步步梳理这个板块 <span className="num font-normal text-3">{steps.length} 步</span></h3>
        <p className="mb-3 mt-1 text-caption leading-relaxed text-3">
          先读研报，再按栏目一页页写。按顺序来：点「发给 Agent」把这一步填进右上角的输入框，看过再发送；
          回答下面点「存进记录」，攒成这个板块的研究笔记。也可以「复制」贴到你自己常用的 AI 里。
          这里只给研究方法，内容由 AI 当场查资料产出，每个数字都要它写明来源。
        </p>
        <div className="space-y-2">
          {steps.map((s) => <StepCard key={`${sector.key}:${s.n}`} step={s} onSend={send} />)}
        </div>
      </section>

      <Disclaimer />
    </div>
  );
}
