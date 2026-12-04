import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams, Link } from "react-router-dom";
import { Check, Copy, Send } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiDraft, useAiPage } from "../../../core/ai/pageContext";
import { Panel } from "@/components/ui/Panel";
import { Tabs } from "@/components/ui/Tabs";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { GpuRentPanel } from "@/components/GpuRentPanel";
import { OverseasNewsPanel, SECTOR_OVERSEAS_INDUSTRY } from "@/components/OverseasNewsPanel";
import sectorsData from "@/data/sectors.json";
import { sectorSteps, sectorTabs, type SectorStep } from "@/lib/sectorPrompts";
import { storageGet, storageSet } from "@/lib/storage";

/** 记住上次看的板块：进「产业链」直接落到它 */
export const LAST_SECTOR_KEY = "research-last-sector";
const stepKey = (sector: string) => `research-sector-step:${sector}`;

/**
 * 挂在板块下的产业信号（原 /signals 页并入）。信号是公开价格事实，跟着它所属的产业看，
 * 不再单独占一个栏目。以后加信号就在这里登记到对应板块。
 */
export const SECTOR_SIGNALS: Record<string, { key: string; label: string; desc: string }[]> = {
  "ai-computing": [{ key: "gpu-rent", label: "GPU 租金", desc: "近一年走势、现货中位价、远期资金预期" }],
};

/** 上次进的板块；没有或已下线时落到名单第一个 */
export function rememberedSector(): string {
  const saved = storageGet(LAST_SECTOR_KEY);
  return sectorsData.sectors.some((s) => s.key === saved) ? saved! : sectorsData.sectors[0]!.key;
}

/** 一步提示词：复制到自己常用的 AI，或填进右侧「问 Agent」（不自动发送） */
export function StepCard({ step, onSend, last = false, onUsed }: { step: SectorStep; onSend: ((text: string) => void) | null; last?: boolean; onUsed?: (n: number) => void }) {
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
      if (identity.current === prompt) { setCopied("ok"); onUsed?.(step.n); }
    } catch {
      if (identity.current === prompt) setCopied("fail");
    }
  };
  return (
    <li className="px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="num w-6 shrink-0 text-caption text-3">{String(step.n).padStart(2, "0")}</span>
          <h3 className="min-w-0 text-body font-medium text-1">{step.title}</h3>
          {last && <span className="shrink-0 rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2">上次到这一步</span>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" onClick={() => void copy()}
            className="inline-flex h-7 items-center gap-1 rounded px-2 text-caption text-2 hover:bg-layer hover:text-1">
            {copied === "ok" ? <Check className="h-3.5 w-3.5 text-2" /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />}
            {copied === "ok" ? "已复制" : "复制"}
          </button>
          {onSend && (
            <button type="button" onClick={() => { onSend(step.prompt); onUsed?.(step.n); }} title="填进右侧「问 Agent」的输入框，看过再发送"
              className="inline-flex h-7 items-center gap-1 rounded border border-line-strong px-2 text-caption text-1 hover:bg-layer">
              <Send className="h-3.5 w-3.5" strokeWidth={1.75} /> 发给 Agent
            </button>
          )}
        </div>
      </div>
      <details className="mt-1 pl-8">
        <summary className="cursor-pointer text-caption text-3 hover:text-1">看提示词全文</summary>
        <pre className="mt-2 whitespace-pre-wrap rounded bg-layer p-3 font-sans text-caption leading-relaxed text-2">{step.prompt}</pre>
      </details>
      {copied === "fail" && <p className="mt-2 pl-8 text-caption text-warn">复制没成功，可以展开全文手动选中复制。</p>}
    </li>
  );
}

/**
 * 产业链：左边是全部板块，右边是选中板块的研究步骤（和挂在它下面的产业信号）。
 * 原来的「板块卡片墙 → 点进板块页」两层并成一页；进门落到上次看的板块。
 *
 * 🔴 板块里的内容不由我们填：填了就等于在给投资结论。我们给方法（先读研报、再按栏目逐页梳理），
 *    用户把提示词发给自己的 AI，结论由它当场查资料得出。
 */
export function SectorDesk({ sectorKey }: { sectorKey: string }) {
  const sectors = sectorsData.sectors;
  const sector = sectors.find((s) => s.key === sectorKey);
  const send = useAiDraft();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const signals = sector ? SECTOR_SIGNALS[sector.key] ?? [] : [];
  const rawView = params.get("view");
  // 海外产业线索（原「市场资讯 · 赛道资讯」）每个板块都有；产业信号只挂在登记过的板块
  const view: "steps" | "signal" | "overseas" = rawView === "overseas" ? "overseas" : signals.length && rawView === "signal" ? "signal" : "steps";
  const [lastStep, setLastStep] = useState<number | null>(null);
  useEffect(() => {
    if (!sector) return;
    storageSet(LAST_SECTOR_KEY, sector.key);
    const n = Number(storageGet(stepKey(sector.key)));
    setLastStep(Number.isInteger(n) && n > 0 ? n : null);
  }, [sector?.key]);
  const used = (n: number) => { if (!sector) return; storageSet(stepKey(sector.key), String(n)); setLastStep(n); };

  // 🔴 必须在下面那个 early return **之前**调：条件调用 hook 会让
  //    "找不到板块"和"找到了"两种渲染的 hook 数量不一致，React 直接报错。
  useAiPage(sector ? {
    key: `sector:${sector.key}`,
    title: sector.label,
    context:
      `板块：${sector.label}\n定位：${sector.tagline}\n` +
      (sector.verified && sector.nodes.length ? `已核实的产业链环节：${sector.nodes.join("、")}\n` : "") +
      `研究栏目（分步提示词，用户会逐步发来）：${sectorTabs(sector).join("、")}` +
      (signals.length ? `\n挂在这个板块下的产业信号：${signals.map((s) => s.label).join("、")}（工具名 query_gpu_rent）` : ""),
    suggestions: ["第 1 步该先读哪些资料", "这个板块的产业链大致分几段", "哪个环节最可能卡脖子"],
  } : null);

  if (!sector) {
    return (
      <div className="py-20 text-center text-body text-3">
        没有这个板块。<Link to="/sectors" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">回到产业链</Link>
      </div>
    );
  }

  const steps = sectorSteps(sector);
  const hotCount = sectors.filter((s) => s.hot).length;

  return (
    <div>
      <PageHeader title="产业链"
        description="每个板块一套分步研究提示词：先读研报，再按栏目一页页写。内容由你的 AI 当场查资料产出，每个数字都要它写明来源。" />

      {/* 窄屏：板块用下拉切换 */}
      <label className="mb-2 flex items-center gap-2 text-caption text-2 lg:hidden">
        板块
        <select aria-label="切换板块" value={sector.key} onChange={(e) => navigate(`/sectors/${e.target.value}`)}
          className="h-8 min-w-0 flex-1 rounded border border-line-strong bg-selected px-2 text-body text-1">
          {sectors.map((s) => <option key={s.key} value={s.key}>{s.label}{s.hot ? " · 热门" : ""}</option>)}
        </select>
      </label>

      <div className="grid gap-2 lg:grid-cols-[208px_minmax(0,1fr)]">
        <Panel className="hidden self-start lg:block" title="板块" meta={<span className="num">{sectors.length} 个 · 热门 {hotCount}</span>} dense>
          <nav aria-label="板块" className="py-1">
            {sectors.map((s) => {
              const active = s.key === sector.key;
              return (
                <Link key={s.key} to={`/sectors/${s.key}`} aria-current={active ? "page" : undefined}
                  className={`relative flex h-8 items-center justify-between gap-2 px-3 text-body transition-colors ${active
                    ? "bg-selected font-medium text-1 before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:bg-accent"
                    : "text-2 hover:bg-layer hover:text-1"}`}>
                  <span className="truncate">{s.label}</span>
                  {s.hot && <span className="shrink-0 text-micro text-3">热门</span>}
                </Link>
              );
            })}
          </nav>
        </Panel>

        <div className="min-w-0 space-y-2">
          <Panel>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="text-title font-semibold text-1">{sector.label}</h2>
              <p className="text-body text-2">{sector.tagline}</p>
            </div>
            {sector.verified && sector.nodes.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-caption text-3">已核实环节 <span className="num">{sector.nodes.length}</span></span>
                {sector.nodes.map((n) => <span key={n} className="rounded-xs bg-layer px-2 py-0.5 text-caption text-1">{n}</span>)}
              </div>
            )}
            <Tabs variant="segment" size="sm" label="板块视图" className="mt-3" value={view}
              options={[{ key: "steps" as const, label: "研究步骤" }, ...signals.map((s) => ({ key: "signal" as const, label: `产业信号 · ${s.label}` })), { key: "overseas" as const, label: "海外产业线索" }]}
              onChange={(key) => setParams((previous) => {
                const next = new URLSearchParams(previous);
                if (key === "steps") next.delete("view"); else next.set("view", key);
                return next;
              }, { replace: true })} />
          </Panel>

          {view === "overseas" ? (
            <Panel title="海外产业线索" meta="106 个境外 / 科技媒体 RSS 源 × 12 个行业，近几天的公开资讯；做产业研究的线索，不是盘中消息">
              <OverseasNewsPanel key={sector.key} industry={SECTOR_OVERSEAS_INDUSTRY[sector.key]} />
            </Panel>
          ) : view === "signal" ? (
            <Panel title={signals[0]!.label} meta={signals[0]!.desc}>
              <GpuRentPanel />
              <p className="mt-4 border-t border-line pt-3 text-caption text-3">
                只呈现公开接口的价格事实与合约报价，不产出「过剩 / 短缺」的判断，不构成任何建议；怎么解读交给你自己接入的 AI（工具名 query_gpu_rent）。
              </p>
            </Panel>
          ) : (
            <Panel title="让 AI 一步步梳理这个板块" meta={<span className="num">{steps.length} 步{lastStep ? ` · 上次到第 ${lastStep} 步` : ""}</span>} dense>
              <p className="border-b border-line px-3 py-2 text-caption leading-relaxed text-3">
                按顺序来：「发给 Agent」把这一步填进右侧 AI 的输入框，看过再发送；回答下面点「存进记录」，攒成这个板块的研究笔记。也可以「复制」贴到你自己常用的 AI 里。
              </p>
              <ol className="divide-y divide-line">
                {steps.map((s) => <StepCard key={`${sector.key}:${s.n}`} step={s} onSend={send} last={s.n === lastStep} onUsed={used} />)}
              </ol>
            </Panel>
          )}
        </div>
      </div>

      <Disclaimer />
    </div>
  );
}

export function SectorDetail() {
  const { key } = useParams();
  return <SectorDesk sectorKey={key ?? ""} />;
}
