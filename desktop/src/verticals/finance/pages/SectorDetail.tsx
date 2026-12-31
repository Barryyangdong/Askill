import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useSearchParams, Link } from "react-router-dom";
import { Check, Copy, Send } from "lucide-react";
import { ResearchPath } from "@/components/ResearchPath";
import { SectorChainBoard } from "@/components/SectorChainBoard";
import { chainAiContext, quotesAfterClose, readingLabel, sectorChainQuery, type ChainBrief } from "@/lib/sectorChain";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiDraft, useAiPage } from "../../../core/ai/pageContext";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { InfoButton } from "@/components/ui/InfoButton";
import { StatusChip } from "@/components/ui/StatusChip";
import { Tabs } from "@/components/ui/Tabs";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { OverseasNewsPanel } from "@/components/OverseasNewsPanel";
import sectorsData from "@/data/sectors.json";
import { sectorSteps, sectorTabs, type SectorStep } from "@/lib/sectorPrompts";
import { storageGet, storageSet } from "@/lib/storage";

/** 记住上次看的板块：进「产业链」直接落到它 */
export const LAST_SECTOR_KEY = "research-last-sector";
const stepKey = (sector: string) => `research-sector-step:${sector}`;

/**
 * 撤掉的产业信号：原来挂在板块下的「产业信号」视图，来源都没了就整路撤掉。
 * 从旧链接（?view=signal）进来的落到盘面，并写一句交代；平时不常驻这句话。
 */
export const RETIRED_SIGNALS: Record<string, string> = {
  "ai-computing": "原「产业信号 · GPU 租金」已撤（2026-12-17）：500.farm 不再开放匿名读取，Kalshi 的 GPU 算力合约已全部结算，找不到合法、免费、口径对得上的来源。",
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

type SectorView = "board" | "overseas" | "steps";

/** 涨停最多的几条链（并列按名单顺序），给页头那一行用 */
export function busiestChains(chains: readonly ChainBrief[], top = 5): ChainBrief[] {
  return chains.map((c, i) => ({ c, i })).filter(({ c }) => c.limit_up > 0).sort((a, b) => b.c.limit_up - a.c.limit_up || a.i - b.i).slice(0, top).map(({ c }) => c);
}

/**
 * 产业链：左边是全部板块，右边是选中板块的三个页签。
 * - 盘面（默认）：这条链分几个环节、每个环节当天涨停几只、谁在前排。读数由程序统计（lib/sectorChain.ts），成分股是题材名单。
 * - 海外产业线索：境外媒体近几天和这条链有关的消息。
 * - 研究提示词：分步研究这条链的提问模板。
 *
 * 🔴 研究结论不由我们填：填了就等于在给投资结论。盘面只摆已经发生的事实；研究给方法（先读研报、再按栏目逐页梳理），
 *    用户把提示词发给自己的 AI，结论由它当场查资料得出。
 */
export function SectorDesk({ sectorKey }: { sectorKey: string }) {
  const sectors = sectorsData.sectors;
  const sector = sectors.find((s) => s.key === sectorKey);
  const send = useAiDraft();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const asked = params.get("view");
  const retired = sector && asked === "signal" ? RETIRED_SIGNALS[sector.key] : undefined;
  const view: SectorView = asked === "steps" ? "steps" : asked === "overseas" ? "overseas" : "board";
  // 盘面读数：左侧每条链的涨停数、页头那一行也用它，所以不管在哪个页签都取
  const board = useQuery({ ...sectorChainQuery(sector?.key ?? ""), enabled: Boolean(sector) });
  const body = board.data;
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
      (body ? `${chainAiContext(sector.label, body)}\n` : "") +
      `研究栏目（分步提示词，用户会逐步发来）：${sectorTabs(sector).join("、")}`,
    suggestions: ["这条链上涨停集中在哪个环节", "这个板块的产业链大致分几段", "哪个环节最可能卡脖子"],
  } : null);

  if (!sector) {
    return (
      <div className="py-20 text-center text-body text-3">
        没有这个板块。<Link to="/sectors" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">回到产业链</Link>
      </div>
    );
  }

  const steps = sectorSteps(sector);
  const briefs = new Map((body?.available ? body.chains : []).map((c) => [c.key, c]));
  const labelOf = (key: string) => sectors.find((s) => s.key === key)?.label ?? key;
  const busiest = busiestChains(body?.available ? body.chains : []);
  const reading = body?.available ? readingLabel(body) : "";
  // 换一条链时留在当前页签；页头「涨停最多」那几条说的是盘面，一律回到盘面
  const chainHref = (key: string) => `/sectors/${key}${view === "board" ? "" : `?view=${view}`}`;

  return (
    <div>
      <PageHeader title="产业链"
        info={<InfoButton label="产业链怎么看">
          「盘面」把一条链拆成环节，数出每个环节当天的涨停和成分股；「海外产业线索」是境外媒体近几天和这条链有关的消息；「研究提示词」是分步研究的提问模板，复制或填入 AI 对话，确认发送后才会生成内容。
          环节的成分股取自腾讯、东财的概念板块和申万行业名单，每个交易日收盘后更新，是板块名单，不是推荐；涨停、炸板不含 ST，和复盘、盯盘同一口径；涨停原因是数据源归纳的，不是公司公告。
          {body?.universe && <> 现在用的名单是 <span className="num">{body.universe.date}</span> 的。</>}
        </InfoButton>}
        status={!reading ? <StatusChip text={`${sectors.length} 条链`} />
          : (
            <StatusChip tone={body!.live && !quotesAfterClose(body!) ? "live" : "idle"} text={reading} detailLabel="这份读数">
              <p>{body!.live ? `${quotesAfterClose(body!) ? "这是收盘时的全市场报价" : "这是此刻的全市场报价，约一分钟更新一次"}；涨停原因和定稿的连板数要等收盘读数（交易日 17:30 之后）。` : `这是 ${body!.date} 收盘定稿的读数。`}</p>
              <p className="mt-1.5">{body!.source}。</p>
            </StatusChip>
          )} />

      {busiest.length > 0 && (
        <p className="mb-3 flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-caption text-3" aria-label="涨停最多的几条链">
          <span>涨停最多</span>
          {busiest.map((s) => (
            <Link key={s.key} to={`/sectors/${s.key}`} className={`whitespace-nowrap hover:text-1 ${s.key === sector.key ? "text-1" : "text-2"}`}>
              {labelOf(s.key)} <span className="num text-up">{s.limit_up}</span>
            </Link>
          ))}
        </p>
      )}
      {/* 窄屏：板块用下拉切换 */}
      <label className="mb-2 flex items-center gap-2 text-caption text-2 lg:hidden">
        板块
        <select aria-label="切换板块" value={sector.key} onChange={(e) => navigate(chainHref(e.target.value))}
          className="h-11 min-w-0 flex-1 rounded border border-line-strong bg-selected px-2 text-body text-1">
          {sectors.map((s) => { const b = briefs.get(s.key); return <option key={s.key} value={s.key}>{s.label}{b ? ` · 涨停 ${b.limit_up}` : ""}</option>; })}
        </select>
      </label>

      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-[minmax(12rem,19%)_minmax(0,1fr)] lg:gap-9">
        <aside className="hidden min-w-0 self-start border-r border-line pr-4 lg:block">
          <nav aria-label="板块" className="grid gap-0.5">
            {sectors.map((s) => {
              const active = s.key === sector.key;
              const b = briefs.get(s.key);
              return (
                <Link key={s.key} to={chainHref(s.key)} aria-current={active ? "page" : undefined}
                  className={`relative flex min-h-9 items-center justify-between gap-2 rounded px-3 text-body transition-colors ${active
                    ? "bg-accent/10 font-medium text-accent"
                    : "text-2 hover:bg-layer hover:text-1"}`}>
                  <span className="truncate">{s.label}</span>
                  {b && <span className={`num shrink-0 text-caption ${b.limit_up > 0 ? "text-up" : "text-3"}`} title={`${reading}：涨停 ${b.limit_up} 只`}>{b.limit_up}</span>}
                </Link>
              );
            })}
          </nav>
          {briefs.size > 0 && <p className="mt-2 px-3 text-micro text-3">右边的数：各链涨停只数（{reading}）</p>}
        </aside>

        <div className="min-w-0 space-y-5">
          <section className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              {/* 窄屏上面的下拉已经写着板块名，不再重复一遍 */}
              <h2 className="sr-only text-page font-semibold text-1 lg:not-sr-only">{sector.label}</h2>
              <p className="text-body text-2">{sector.tagline}</p>
              <Link to={`/intel/flash?q=${encodeURIComponent(sector.label)}`} className="text-caption text-2 underline decoration-line-strong underline-offset-2 hover:text-1 hover:decoration-current">查这条链的资讯</Link>
            </div>
            <Tabs variant="nav" label="板块视图" className="mt-4" value={view}
              options={[{ key: "board" as const, label: "盘面" }, { key: "overseas" as const, label: "海外产业线索" }, { key: "steps" as const, label: "研究提示词" }]}
              onChange={(key) => setParams((previous) => {
                const next = new URLSearchParams(previous);
                if (key === "board") next.delete("view"); else next.set("view", key);
                return next;
              }, { replace: true })} />
            {retired && <p className="mt-2 text-caption text-3">{retired}</p>}
          </section>

          {view === "overseas" ? (
            <Panel title="海外产业线索" info={<InfoButton label="海外产业线索怎么来的">
              取自 106 个境外媒体和科技媒体的公开订阅源，近几天的报道，时间都是北京时间。
              「只看这条链」按标题里有没有提到这条链的公司、产品和环节来挑，是字面匹配，不经过模型，会有漏的和不准的；全部报道在「按行业全看」里。
              小标是它提到的环节，后面的数是这个环节涨停几只，点了去看那张环节卡。放在一起只是方便对照，不代表股价因它而动。
            </InfoButton>}>
              <OverseasNewsPanel key={sector.key} sectorKey={sector.key} body={body} />
            </Panel>
          ) : view === "steps" ? (
            <ResearchSteps key={sector.key} steps={steps} last={lastUsed?.key === sector.key ? lastUsed.n : null}
              onSend={send} onUsed={used}/>
          ) : (
            <SectorChainBoard key={sector.key} sectorKey={sector.key} label={sector.label} body={body}
              failed={board.isError ? (board.error instanceof Error ? board.error.message : "请稍后再试") : null} onRetry={() => void board.refetch()} />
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
