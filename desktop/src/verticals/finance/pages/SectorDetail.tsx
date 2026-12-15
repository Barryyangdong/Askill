import "../components/trace.css";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams, Link } from "react-router-dom";
import { Check, Copy, Send, Flame } from "lucide-react";
import { ResearchPath } from "@/components/ResearchPath";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiDraft, useAiPage } from "../../../core/ai/pageContext";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { InfoButton } from "@/components/ui/InfoButton";
import { StatusChip } from "@/components/ui/StatusChip";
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
export function StepCard({ step, onSend, onUsed }: { step: SectorStep; onSend: ((text: string) => void) | null; onUsed?: (n: number) => void }) {
  const identity = useRef(step.prompt);
  identity.current = step.prompt;
  useEffect(() => { identity.current = step.prompt; setCopied(null); return () => { identity.current = ""; }; }, [step.prompt]);
  const [copied, setCopied] = useState<"ok" | "fail" | null>(null);
  const [drafted, setDrafted] = useState<string | null>(null);
  useEffect(() => {
    if (!drafted) return;
    const timer = setTimeout(() => setDrafted(null), 3000);
    return () => clearTimeout(timer);
  }, [drafted]);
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
    <section className="panel min-w-0 self-start p-5" aria-label="当前研究步骤">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="num text-caption text-accent">第 {step.n} 步</span>
      </div>
      <h3 className="my-3 text-title font-medium text-1">{step.title}</h3>
      {onSend && <div className="mb-3">
        <ResearchPath label="用提示词研究产业链" steps={[
          { scene: "query", title: "选步骤", detail: `第 ${step.n} 步`, state: "done" },
          { scene: "revise", title: "填入对话", detail: drafted === step.prompt ? "已交给对话框" : "可自行编辑", state: drafted === step.prompt ? "done" : "active" },
          { scene: "send", title: "自行发送", detail: "在 AI 中确认", state: drafted === step.prompt ? "active" : "pending" },
        ]}/>
      </div>}
      <details className="mb-4">
        <summary className="cursor-pointer text-caption text-2 hover:text-1">查看完整提示词</summary>
        <pre className="mt-3 max-h-[46vh] overflow-auto whitespace-pre-wrap break-words rounded bg-layer p-4 font-sans text-body leading-relaxed text-2" tabIndex={0}>{step.prompt}</pre>
      </details>
      <div className="flex flex-wrap items-center gap-2">
        {onSend && (
          <Button variant="primary" onClick={() => { onSend(step.prompt); setDrafted(step.prompt); onUsed?.(step.n); }}
            title="填入 AI 输入框，确认后发送" icon={<Send strokeWidth={1.75} />}>
            填入 AI 对话
          </Button>
        )}
        <Button variant="ghost" onClick={() => void copy()}
          icon={copied === "ok" ? <Check /> : <Copy strokeWidth={1.75} />}>
          {copied === "ok" ? "已复制" : "复制"}
        </Button>
      </div>
      {copied === "ok" && <p className="mt-2 text-caption text-2" role="status">已存入剪贴板，未自动发送。</p>}
      {copied === "fail" && <p role="alert" className="mt-2 text-caption text-warn">复制没成功，请展开全文手动复制。</p>}
    </section>
  );
}

/** 每个板块保留上次使用的步骤。浏览步骤不改变使用记录。 */
function ResearchSteps({ steps, last, onSend, onUsed }: {
  steps: SectorStep[]; last: number | null; onSend: ((text:string) => void) | null; onUsed: (n:number) => void;
}) {
  const [choice, setChoice] = useState<number | null>(null);
  const current = steps.find(s => s.n === (choice ?? last)) ?? steps[0]!;
  return <div className="grid min-w-0 items-start gap-4 md:grid-cols-[minmax(0,.8fr)_minmax(0,1.2fr)]">
    <select aria-label="切换研究步骤" className="h-11 w-full min-w-0 rounded border border-line-strong bg-layer px-3 text-body text-1 md:hidden"
      value={current.n} onChange={e => setChoice(Number(e.target.value))}>
      {steps.map(s => <option value={s.n} key={s.n}>{String(s.n).padStart(2, "0")}　{s.title.split("：")[0]}{last === s.n ? " · 上次" : ""}</option>)}
    </select>
    <nav aria-label="研究步骤" className="hidden min-w-0 content-start gap-1 md:grid">
      {steps.map(s => <button type="button" key={s.n} aria-pressed={s.n === current.n}
        className="flex min-h-11 items-center gap-4 rounded px-3 py-2 text-left text-body text-2 transition-colors hover:bg-layer hover:text-1 aria-pressed:bg-accent/10 aria-pressed:text-accent"
        onClick={() => setChoice(s.n)}>
        <span className="num shrink-0 text-caption">{String(s.n).padStart(2, "0")}</span>
        <span className="min-w-0 flex-1">{s.title.split("：")[0]}</span>
        {s.n === last && <span className="text-caption text-3">上次</span>}
      </button>)}
    </nav>
    <StepCard key={current.n} step={current} onSend={onSend} onUsed={onUsed}/>
  </div>;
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
  const [lastUsed, setLastUsed] = useState<{key:string; n:number} | null>(null);
  useEffect(() => {
    if (!sector) return;
    storageSet(LAST_SECTOR_KEY, sector.key);
    const n = Number(storageGet(stepKey(sector.key)));
    setLastUsed(Number.isInteger(n) && n > 0 ? {key:sector.key,n} : null);
  }, [sector?.key]);
  const used = (n: number) => { if (!sector) return; storageSet(stepKey(sector.key), String(n)); setLastUsed({key:sector.key,n}); };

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
        info={<InfoButton label="产业链怎么用">
          选择步骤可先查看提示词，再复制或填入 AI 对话。只有确认发送后才会生成研究内容。
        </InfoButton>}
        status={<StatusChip text={`${sectors.length} 个板块`} meta={`热门 ${hotCount}`} />} />

      <div className="dx-trace row-controls flex flex-wrap gap-2">
        <Link className="pick" to={`/intel/flash?q=${encodeURIComponent(sector.label)}`}>{sector.label} · 查最新依据</Link>
        {sector.nodes.slice(0,5).map(n=><Link key={n} className="pick" to={`/intel/flash?q=${encodeURIComponent(n)}`}>{n}</Link>)}
      </div>
      {/* 窄屏：板块用下拉切换 */}
      <label className="mb-2 flex items-center gap-2 text-caption text-2 lg:hidden">
        板块
        <select aria-label="切换板块" value={sector.key} onChange={(e) => navigate(`/sectors/${e.target.value}`)}
          className="h-11 min-w-0 flex-1 rounded border border-line-strong bg-selected px-2 text-body text-1">
          {sectors.map((s) => <option key={s.key} value={s.key}>{s.label}{s.hot ? " · 热门" : ""}</option>)}
        </select>
      </label>

      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-[minmax(12rem,19%)_minmax(0,1fr)] lg:gap-9">
        <aside className="hidden min-w-0 self-start border-r border-line pr-4 lg:block">
          <nav aria-label="板块" className="grid gap-0.5">
            {sectors.map((s) => {
              const active = s.key === sector.key;
              return (
                <Link key={s.key} to={`/sectors/${s.key}`} aria-current={active ? "page" : undefined}
                  className={`relative flex min-h-9 items-center justify-between gap-2 rounded px-3 text-body transition-colors ${active
                    ? "bg-accent/10 font-medium text-accent"
                    : "text-2 hover:bg-layer hover:text-1"}`}>
                  <span className="truncate">{s.label}</span>
                  {s.hot && <Flame aria-label="热门" size={14} strokeWidth={1.6} className="shrink-0 text-3" />}
                </Link>
              );
            })}
          </nav>
        </aside>

        <div className="min-w-0 space-y-5">
          <section className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="text-page font-semibold text-1">{sector.label}</h2>
              <p className="text-body text-2">{sector.tagline}</p>
            </div>
            {sector.verified && sector.nodes.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-caption text-3">已核实环节 <span className="num">{sector.nodes.length}</span></span>
                {sector.nodes.map((n) => <span key={n} className="rounded border border-line px-2.5 py-1 text-caption text-2">{n}</span>)}
              </div>
            )}
            <Tabs variant="nav" label="板块视图" className="mt-6" value={view}
              options={[{ key: "steps" as const, label: "研究步骤" }, ...signals.map((s) => ({ key: "signal" as const, label: `产业信号 · ${s.label}` })), { key: "overseas" as const, label: "海外产业线索" }]}
              onChange={(key) => setParams((previous) => {
                const next = new URLSearchParams(previous);
                if (key === "steps") next.delete("view"); else next.set("view", key);
                return next;
              }, { replace: true })} />
          </section>

          {view === "overseas" ? (
            <Panel title="海外产业线索" info={<InfoButton label="海外产业线索的来源">106 个境外 / 科技媒体 RSS 源 × 12 个行业，近几天的公开资讯；做产业研究的线索，不是盘中消息。</InfoButton>}>
              <OverseasNewsPanel key={sector.key} industry={SECTOR_OVERSEAS_INDUSTRY[sector.key]} />
            </Panel>
          ) : view === "signal" ? (
            <Panel title={signals[0]!.label} meta={signals[0]!.desc}>
              <GpuRentPanel />
              <p className="mt-4 border-t border-line pt-3 text-caption text-3">
                公开价格与合约报价，不构成投资建议。
              </p>
            </Panel>
          ) : (
            <ResearchSteps key={sector.key} steps={steps} last={lastUsed?.key === sector.key ? lastUsed.n : null}
              onSend={send} onUsed={used}/>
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
