import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Play, Loader2, Share2 } from "lucide-react";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { InfoButton } from "@/components/ui/InfoButton";
import { useAiPage } from "../../../core/ai/pageContext";
import { backend, ApiError, type RunListItem, type ResearchStatus } from "@/lib/backend";
import { ResearchReport } from "./ResearchReport";
import { SaveNoteButton } from "./ui/SaveNoteButton";
import { ResearchPreview, ResearchProgress } from "./ResearchProgress";
import { marketOfSymbol, normalizeMarketSymbol } from "@/lib/marketSymbol";
import { ResearchRunItem, ResearchFailureNotice } from "./ResearchRunItem";
import { ReportCompare } from "./ReportCompare";
import { RunCompareCard } from "./RunCompareCard";
import { WeeklyCompareButton } from "./WeeklyCompareButton";
import { subscriptionConfig } from "@/lib/aiConnection";
import { ShareCardPanel } from "./ShareCardPanel";

/**
 * 个股页「深度研究」栏目：六阶段研究（公司画像 → 财务 → 一致预期 → 估值 → 风险 → 成稿）。
 *
 * 股票由个股页页头选定后传进来；这里只管开始、进度、取消、打开归档报告。
 * ⚠️ 完整研究会消耗模型额度，耗时受来源、取数与校验重试影响，所以：
 *    ① 必须用户显式点「开始」，打开栏目不自动跑；
 *    ② 阶段逐个显示，不是一个转圈 —— 用户要知道它在哪一步、卡在哪一步；
 *    ③ 失败照实说原因（ResearchFailureNotice），轮询断了也要说。
 */

/** 阶段的中文名。⚠️ 阶段由垂类包定义，这里只做显示；认不出的**原样显示**，不猜 */
export const STAGE_CN: Record<string, string> = {
  profile: "公司画像",
  financials: "财务",
  estimates: "一致预期",
  valuation: "估值",
  risk: "风险与卡口",
  report: "成稿",
};

export const STATUS_CN: Record<string, string> = {
  complete: "完成",
  running: "进行中",
  cancelling: "正在取消",
  finalizing: "正在归档收尾（已不能取消）",
  cancelled: "已取消",
  failed: "失败",
  pending: "待运行",
  incomplete: "资料不完整",
  unvalidated: "未通过校验",
};

const RUNNING = ["running", "cancelling", "finalizing"];

export function StockResearch({ symbol: chartSymbol, name: stockName, picked, active, explicit = true, onSymbol, onBusy }: {
  /** 规范代码；空 = 还没选股票 */
  symbol: string;
  name: string;
  /** 这只是从下拉候选里选的（港美股字母代码免二次确认） */
  picked: boolean;
  /** 栏目正在显示（藏起来时不登记 AI 上下文） */
  active: boolean;
  /** 股票是地址里点名的（false = 个股页按上次看的补的：带着运行编号进来时以那次运行为准） */
  explicit?: boolean;
  /** 打开别的股票的归档报告时，请页头把股票切过去 */
  onSymbol: (code: string) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const [params, setParams] = useSearchParams();
  const setQuery = (patch: Record<string, string | null>, replace: boolean) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(patch)) { if (v === null) next.delete(k); else next.set(k, v); }
    return next;
  }, { replace });

  const [runs, setRuns] = useState<RunListItem[]>([]);
  const [runsLoaded, setRunsLoaded] = useState(false);
  const openedFromQuery = useRef<string | null>(null);
  /** 每换一次股票加一：打开归档报告的途中人又换了股票，以人最后选的为准（见 openReport） */
  const pickSeq = useRef(0);
  const [confirm, setConfirm] = useState<{ code: string; text: string } | null>(null);
  const [archiveAll, setArchiveAll] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [scope, setScope] = useState<"core" | "full">("core");
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [err, setErr] = useState("");
  const [activeRun, setActive] = useState<ResearchStatus | null>(null);
  /** activeRun 那次运行是哪只（规范代码）；查不到时为 null */
  const [activeCode, setActiveCode] = useState<string | null>(null);
  /** 🔴 `null` = 还没取回；`[]` = 真的一次都没跑过。**两者不能混** ——
   *  接口挂了却渲染成"还没有研究运行",就是把故障说成了事实。 */
  const [runsErr, setRunsErr] = useState<string | null>(null);
  /** 归档删除:正在删的 run_id / 删除错误(不写成空,避免把故障说成"删掉了") */
  const [deleting, setDeleting] = useState<string | null>(null);
  const [delErr, setDelErr] = useState("");
  /** 轮询中断的原因。⚠️ 停掉轮询而不说话 = 页面永远停在"进行中"，开始按钮也一直禁用 */
  const [watchErr, setWatchErr] = useState<string | null>(null);
  /** 只认最后一次点击的运行：慢请求回来时不许覆盖已经切走的那一个 */
  const wantRun = useRef<string | null>(null);
  const watchGeneration = useRef(0);
  const [report, setReport] = useState<Awaited<ReturnType<typeof backend.report>> | null>(null);
  const timer = useRef<number | null>(null);
  // 换了另一只股票：上一只的报告收起来（它的归档还在下面，点开会把股票一起切回去）；
  // 上一只的报错不留；上一只已经结束的研究也收起来，还在跑的留着、卡片上写明是哪只
  const reportSymbol = report ? normalizeMarketSymbol(runs.find((r) => r.run_id === report.run_id)?.symbol) : null;
  useEffect(() => {
    pickSeq.current += 1;
    if (reportSymbol && reportSymbol !== chartSymbol) { setReport(null); setSharing(false); }
    setErr(""); setConfirm(null);
    if (activeRun?.finished_at != null && activeCode !== chartSymbol) setActive(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartSymbol]);

  const loadRuns = () =>
    backend.runs(30)
      .then((r) => { setRuns(r); setRunsErr(null); setRunsLoaded(true); })
      // 🔴 不写成空数组 —— 空数组会被读成"确实一次都没跑过"
      .catch((e) => setRunsErr(e instanceof ApiError ? e.message : String(e)));
  useEffect(() => {
    void loadRuns();
    // 组件卸载要停掉轮询，否则它会在后台一直打接口
    return () => { wantRun.current = null; watchGeneration.current += 1; if (timer.current) window.clearInterval(timer.current); };
  }, []);

  /** 删除一次研究运行(归档清理)。进行中的 run 由后端拒(run_in_progress),这里乐观刷新列表。
   *  🔴 删除不可逆:确认框带标的,二次确认后才调后端(后端另有 manifest/control 双防线)。 */
  const removeRun = async (id: string) => {
    if (deleting) return;
    const target = runs.find((r) => r.run_id === id);
    const label = target?.name ?? target?.symbol ?? id;
    if (!window.confirm(`删除「${label}」的这次研究归档？\n\n其原始数据 / 计算 / 报告会一并删除，不可恢复。`)) return;
    setDeleting(id); setDelErr("");
    try {
      await backend.deleteRun(id);
      await loadRuns();
    } catch (e) {
      setDelErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setDeleting(null);
    }
  };

  /** 轮询一次运行的状态，直到它不再是 running */
  const watch = (id: string) => {
    wantRun.current = id;
    const generation = ++watchGeneration.current;
    if (timer.current) window.clearInterval(timer.current);
    setWatchErr(null);
    // 🔴 一次网络抖动不该让整块永久停住(页面会一直显示"进行中"、开始按钮一直禁用)。
    //    连续失败到上限才停,并且**把原因说出来** —— 停掉却不说话是静默失败。
    let fails = 0;
    let pending = false;
    const MAX_FAILS = 3;
    timer.current = window.setInterval(() => {
      if (pending || generation !== watchGeneration.current) return;
      pending = true;
      backend
        .researchStatus(id)
        .then((st) => {
          if (wantRun.current !== id || generation !== watchGeneration.current) return;
          fails = 0; setWatchErr(null);
          setActive(st);
          if (st.finished_at !== null) {
            watchGeneration.current += 1;
            if (timer.current) window.clearInterval(timer.current);
            void loadRuns();
          }
        })
        .catch((e) => {
          if (wantRun.current !== id || generation !== watchGeneration.current) return;
          fails += 1;
          const msg = e instanceof ApiError ? e.message : String(e);
          if (fails >= MAX_FAILS) {
            watchGeneration.current += 1;
            if (timer.current) window.clearInterval(timer.current);
            setWatchErr(`连着 ${MAX_FAILS} 次没问到进度，已停止跟踪：${msg}。研究可能仍在后台跑，稍后从下面的归档里打开它。`);
          } else {
            setWatchErr(`第 ${fails} 次没问到进度（还在重试）：${msg}`);
          }
        }).finally(() => { pending = false; });
    }, 4000);
  };

  const start = async () => {
    setErr(""); setReport(null);
    const pending = confirm; setConfirm(null);
    const code = chartSymbol;
    const market = marketOfSymbol(code);
    if (!market) { setErr("先在页头选一只股票（A 股、港股、美股都行）"); return; }
    // 研究用的代码不带后缀:港股 00700.HK → 00700 + 市场 HK;美股原样 + 市场 US;A 股不传市场(后台按代码判断沪深北)
    const runSymbol = market === "HK" ? code.slice(0, 5) : code;
    setStarting(true);
    try {
      const quote = await backend.fetch(market === "CN" ? "tx_quote" : "global_quote_ref", { symbol: runSymbol }).catch(() => null);
      const companyName = quote?.envelope.evidence.find((e) => e.field === "security_name")?.value;
      // 🔴 港美股:字母既可能是代码也可能是拼音(md / ba / ms 都是真实美股代码)。查不到公司名不开跑;
      //    不是从下拉选的,先报出要研究的是哪家公司,再按一次才开始(阶段 D 审查 P2)
      if (market !== "CN") {
        const name = typeof companyName === "string" ? companyName.trim() : "";
        const label = market === "HK" ? "港股" : "美股";
        if (!name) { setErr(`没查到${label} ${runSymbol} 的报价和公司名。输入的是名称或拼音的话，请在下拉里选一个；是代码的话请核对后再试`); return; }
        if (!picked && pending?.code !== code) {
          setConfirm({ code, text: `将研究${label} ${runSymbol}（${name}）。确认是这家再按一次「开始」；输入的是拼音的话，请在页头下拉里选` });
          return;
        }
      }
      const r = await backend.startResearch({
        symbol: runSymbol,
        ...(market === "CN" ? {} : { market }),
        ...(typeof companyName === "string" && companyName.trim() ? { company_name: companyName.trim() } : {}),
        endpoints: scope,
        knowledge: "on",
      });
      setActive({
        run_id: r.run_id, exists: true, status: "running", exit_code: null,
        stages: [], evidence_count: null, calculation_count: null, finished_at: null, last_events: [], report: false, viewer: null,
      });
      setActiveCode(code);
      watch(r.run_id);
      void loadRuns();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };

  /** 研究对比里「请另一家 Agent 也研究这只」：对象、取数范围沿用这次，只这一次用那家的订阅。
   *  报告留着不收（对比卡就在它旁边）；进度照常显示在上方，错误交回对比卡显示 */
  const runWith = async (run: RunListItem, provider: string, endpoints: "core" | "full") => {
    const code = normalizeMarketSymbol(run.symbol);
    const market = marketOfSymbol(code);
    if (!code || !market) throw new Error("这次研究没记下是哪只股票，没法再研究一次");
    if (RUNNING.includes(activeRun?.status ?? "")) throw new Error("上方还有一次研究在跑，跑完才能再开");
    const r = await backend.startResearch({
      symbol: market === "HK" ? code.slice(0, 5) : code,
      ...(market === "CN" ? {} : { market }),
      ...(run.name?.trim() ? { company_name: run.name.trim() } : {}),
      endpoints,
      knowledge: "on",
    }, subscriptionConfig(provider));
    setErr("");
    setActive({
      run_id: r.run_id, exists: true, status: "running", exit_code: null,
      stages: [], evidence_count: null, calculation_count: null, finished_at: null, last_events: [], report: false, viewer: null,
    });
    setActiveCode(code);
    watch(r.run_id);
    void loadRuns();
  };

  const cancel = async () => {
    if (!activeRun || cancelling) return;
    const id = activeRun.run_id;
    const generation = ++watchGeneration.current;
    if (timer.current) window.clearInterval(timer.current);
    setCancelling(true); setErr("");
    try {
      const st = await backend.cancelResearch(id);
      if (wantRun.current === id && generation === watchGeneration.current) { setActive(st); if (!st.finished_at) watch(id); }
    } catch (e) {
      if (wantRun.current === id && generation === watchGeneration.current) {
        setErr(e instanceof ApiError ? e.message : String(e)); watch(id);
      }
    }
    finally { setCancelling(false); }
  };

  const openReport = async (id: string) => {
    openedFromQuery.current = id;
    setQuery({ run: id, tab: "research" }, true);
    setErr("");
    const generation = ++watchGeneration.current;
    if (timer.current) window.clearInterval(timer.current);
    // 🔴 连点两个运行时,慢的那个后回来会盖掉快的 —— 报告是 A 的、变化列表是 B 的,
    //    而页面上完全看不出这是两次运行拼起来的。⇒ 只认最后一次点击。
    wantRun.current = id;
    // 打开途中人在页头换了股票：这次打开作废，不然报告会先挂在新股票下面、地址再被跳回报告那只
    const pick = pickSeq.current;
    const stale = () => wantRun.current !== id || generation !== watchGeneration.current || pick !== pickSeq.current;
    try {
      const r = await backend.report(id);
      if (stale()) return;
      const st = await backend.researchStatus(id).catch(() => null);
      if (stale()) return;
      const c = normalizeMarketSymbol(runs.find((x) => x.run_id === id)?.symbol);
      // 报告那只和正在看的不同：请页头把股票切过去，报告随后挂在那只名下
      if (c && c !== chartSymbol) onSymbol(c);
      setReport(r);
      if (st) { setActive(st); setActiveCode(c); if (!st.finished_at) watch(id); }
    } catch (e) {
      if (wantRun.current !== id) return;
      setErr(e instanceof ApiError ? e.message : String(e));
    }
  };

  const requestedRun = params.get("run");
  useEffect(() => {
    if (!runsLoaded || !requestedRun || openedFromQuery.current === requestedRun) return;
    const match = runs.find(r => r.run_id === requestedRun);
    if (!match) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(requestedRun)) { setErr("研究运行编号无效；未打开其他运行。"); return; }
      const ctl = new AbortController();
      void fetch(`/api/runs/${encodeURIComponent(requestedRun)}/manifest`, {signal:ctl.signal}).then(async response => {
        if (!response.ok) throw new Error("原研究运行不存在或无法读取");
        const manifest: unknown = await response.json();
        if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("原研究运行信息无效");
        const m=manifest as {symbol?:unknown;market?:unknown};
        const symbol=typeof m.symbol === "string" ? normalizeMarketSymbol(m.symbol) : null;
        if (!symbol || (explicit && chartSymbol && chartSymbol!==symbol)) throw new Error("原研究运行与当前股票不匹配");
        setRuns(previous=>previous.some(r=>r.run_id===requestedRun)?previous:[{run_id:requestedRun,symbol,market:typeof m.market==='string'?m.market:null,name:null,status:null,started_at:null,finished_at:null,stages_done:null,stages_total:null,test_scenario:false},...previous]);
      }).catch(e=>{if(!ctl.signal.aborted)setErr(`${e instanceof Error?e.message:"原研究运行无法读取"}；未打开其他运行。`);});
      return () => ctl.abort();
    }
    openedFromQuery.current = requestedRun;
    if (explicit && chartSymbol && normalizeMarketSymbol(match.symbol) !== chartSymbol) { setErr("原研究运行与股票不匹配；未打开其他运行。"); return; }
    void openReport(requestedRun);
    // 路由身份变化才重新定位；打开过程有自己的序号隔离。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedRun, runsLoaded, runs]);

  const researchBusy = RUNNING.includes(activeRun?.status ?? "");
  useEffect(() => { onBusy?.(researchBusy); }, [researchBusy, onBusy]);

  useAiPage({
    key: `research:${chartSymbol || "none"}`,
    title: chartSymbol ? `深度研究 · ${stockName || chartSymbol}` : "深度研究",
    context: (chartSymbol ? `正在看：${stockName ? `${stockName}（${chartSymbol}）` : chartSymbol}\n\n` : "还没选股票。\n\n")
      + (activeRun && activeCode === chartSymbol
      ? `当前研究运行 ${activeRun.run_id}：状态 ${activeRun.status}｜证据 ${activeRun.evidence_count ?? "—"} 条｜计算 ${activeRun.calculation_count ?? "—"} 项｜` +
        `阶段 ${activeRun.stages.map((s) => `${STAGE_CN[s.stage] ?? s.stage}=${STATUS_CN[s.status] ?? s.status}`).join("、")}` +
        (report?.availability === "ready" && report.run_id === activeRun.run_id && report.report ? `\n\n报告全文：\n${report.report.slice(0, 6000)}` : "")
      : (activeRun ? `另有一次研究运行 ${activeRun.run_id}（${activeCode ?? "另一只股票"}，状态 ${activeRun.status}），不是正在看的这只。\n` : "")
        + `研究归档共 ${runs.length} 次运行。六阶段研究支持 A 股、港股、美股。`),
    suggestions: activeRun && activeCode === chartSymbol && report?.availability === "ready" && report.run_id === activeRun.run_id && report.report
      ? ["这份研究的裁决点是什么", "哪些数据有缺口", "反证部分说了什么"]
      : researchBusy && activeCode === chartSymbol ? ["目前进行到哪一步", "接下来要核对哪些资料"]
      : ["深度研究会查哪些资料", "如何选择取数范围", "如何核对报告里的证据"],
  }, active);

  const currentRun = report ? runs.find((r) => r.run_id === report.run_id) ?? null : null;
  const mineRuns = chartSymbol ? runs.filter((r) => normalizeMarketSymbol(r.symbol) === chartSymbol) : runs;
  const shownRuns = chartSymbol && !archiveAll ? mineRuns : runs;

  return <div className="sp-stack">
    <Panel title="跑一次研究" meta={chartSymbol ? (stockName ? `${stockName}（${chartSymbol}）` : chartSymbol) : undefined}
      info={<InfoButton label="研究怎么跑">
        {/* 不用固定时长承诺掩盖不同来源和校验重试的差异。 */}
        <p>公司画像 → 财务 → 一致预期 → 估值 → 风险 → 成稿。会多轮调用你接入的模型、消耗你自己的额度，资料范围和校验重试都会影响用时。</p>
        <p>报告里每个数字带证据编号，点开能追到来源和计算。</p>
      </InfoButton>}>
      {!activeRun && <ResearchPreview labels={STAGE_CN} scope={scope} />}
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedToggle label="取数范围" size="md" value={scope} disabled={researchBusy || starting}
          options={[{key: "core", label: "核心取数"}, {key: "full", label: "完整取数"}]}
          onChange={(v: "core" | "full") => setScope(v)} />
        <Button variant="primary" onClick={() => void start()} disabled={!chartSymbol || starting || researchBusy}
          icon={starting || activeRun?.status === "running" ? <Loader2 className="animate-spin" /> : <Play strokeWidth={1.75} />}>开始</Button>
        {(activeRun?.status === "running" || activeRun?.status === "cancelling") && (
          <Button onClick={() => void cancel()} disabled={cancelling || activeRun.status === "cancelling"}>
            {cancelling || activeRun.status === "cancelling" ? "正在取消，等待后台停止…" : "取消研究"}
          </Button>
        )}
      </div>
      {!chartSymbol && <p className="mt-2.5 text-caption text-2">先在页头选一只股票。</p>}
      {researchBusy && activeCode !== chartSymbol && (
        <p className="mt-2.5 text-caption text-warn">下面还在跑的是 {activeCode ?? "另一只股票"} 的研究；它结束后才能为当前这只开始。</p>
      )}
      {activeRun && !researchBusy && <p className="mt-2.5 text-caption text-3">
        {scope === "full" ? "下一次包含扩展数据，耗时较长。" : "下一次优先收集关键证据。"}研究可能需要数十分钟或更久。
      </p>}
      {err && <p role="alert" className="mt-2 text-caption text-1 err-icon">{err}</p>}
      {confirm && confirm.code === chartSymbol && <p role="status" className="mt-2 text-caption text-1">{confirm.text}</p>}
      {/* 🔴 轮询断了要说话:停掉却不说,页面会一直显示"进行中"、开始按钮一直禁用,
          而研究其实可能已经跑完了 —— 用户只会以为它卡住了。 */}
      {watchErr && <p className="mt-2 text-caption text-warn">{watchErr}</p>}
    </Panel>

    {activeRun && (
      <Panel>
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-body font-semibold text-1">{activeCode || "个股"} · 研究进度</h3>
          <span className="rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2">{(activeRun.status && STATUS_CN[activeRun.status]) ?? activeRun.status}</span>
          {activeRun.evidence_count !== null && <span className="num text-caption text-3">证据 {activeRun.evidence_count} 条</span>}
          {activeRun.calculation_count !== null && <span className="num text-caption text-3">计算 {activeRun.calculation_count} 项</span>}
          <span className="ml-auto break-all font-mono text-micro text-3">{activeRun.run_id}</span>
        </div>
        {/* 阶段逐个显示 —— 用户要知道它在哪一步，而不是看一个转圈 */}
        <ResearchProgress key={activeRun.run_id} run={activeRun} labels={STAGE_CN} statuses={STATUS_CN} />
        {activeRun.failure && <ResearchFailureNotice failure={activeRun.failure} />}
      </Panel>
    )}

    {report && (
      <Panel>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="text-body font-semibold text-1"><span className="font-mono">{report.run_id}</span> 的报告</h3>
          {report.availability === "ready" && report.report && <SaveNoteButton kind="研究报告" title={`研究报告 · ${report.run_id}`} content={report.report} context={{symbol: chartSymbol}} />}
          {/* 分享卡只给通过最终校验的报告(后端同一个判据,也会拒) */}
          {report.availability === "ready" && <Button size="sm" className="ml-auto" onClick={() => setSharing((v) => !v)} aria-expanded={sharing}
            icon={<Share2 strokeWidth={1.75} />}>{sharing ? "收起分享卡" : "分享卡"}</Button>}
        </div>
        {sharing && report.availability === "ready" && <ShareCardPanel runId={report.run_id} />}
        <ResearchReport result={report} />
      </Panel>
    )}
    {/* 「和上次比变了什么」:同一家公司任选两次研究,关键数据逐条对齐、报告逐节比 */}
    {report && currentRun && <ReportCompare key={report.run_id} current={currentRun} runs={runs} report={report} />}
    {/* 「各次研究过程对比」:换一家 Agent 再研究同一只,并排看取数、引用、数字核对、缺口(不比结论和收益) */}
    {report && currentRun && <RunCompareCard key={`cmp-${report.run_id}`} current={currentRun} researchBusy={researchBusy || starting}
      onRunWith={(provider, endpoints) => runWith(currentRun, provider, endpoints)} />}

    <Panel title="研究归档" actions={<div className="flex flex-wrap items-baseline gap-2">
      {chartSymbol && runs.length > 0 && (
        <SegmentedToggle label="归档范围" value={archiveAll ? "all" : "mine"} onChange={(v) => setArchiveAll(v === "all")}
          options={[{ key: "mine", label: `这只（${mineRuns.length}）` }, { key: "all", label: `全部（${runs.length}）` }]} />
      )}
      {runs.length > 1 && <WeeklyCompareButton />}
    </div>}>
      {runsErr ? (
        // 🔴 取不到 ≠ 没有:接口挂了要说是挂了,不能显示成"还没有研究运行"
        <p className="text-body text-1 err-icon">归档列表没取到：{runsErr}</p>
      ) : !runsLoaded ? (
        <p role="status" className="text-body text-3">正在读取研究归档…</p>
      ) : runs.length === 0 ? (
        <p className="text-body text-3">还没有研究运行。点上面的「开始」跑第一次。</p>
      ) : shownRuns.length === 0 ? (
        <p className="text-body text-3">这只还没跑过研究。<button onClick={() => setArchiveAll(true)} className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">看全部归档</button></p>
      ) : (
        <div className="divide-y divide-line">
          {shownRuns.map((r) => (
            <ResearchRunItem key={r.run_id} run={r} onOpen={(id) => void openReport(id)}
              onDelete={(id) => void removeRun(id)} deleting={deleting === r.run_id} />
          ))}
          {delErr && <p className="pt-1 text-caption text-1 err-icon">删除失败：{delErr}</p>}
        </div>
      )}
    </Panel>
  </div>;
}
