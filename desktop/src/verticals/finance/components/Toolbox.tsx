import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { modeDeckHref } from "@/lib/nav";
import { Activity, BookOpen, ChartNoAxesCombined, ChevronRight, Files, FileSearch, History, MessageCircle, Scale, SlidersHorizontal, Sparkles, X, type LucideIcon } from "lucide-react";
import { formatCombo, isImeComposing } from "../../../core/lib/hotkeys";
import { useAiDockState } from "../../../core/ai/dockState";
import { useCurrentAiPage } from "../../../core/ai/pageContext";
import { useDrawerReplayAt, useStockDrawer } from "@/lib/stockDrawer";
import { useTradingDay } from "@/lib/tradingDay";
import { directCode } from "@/lib/symbolSearch";
import { stockTaskHref, visibleStock, type ResearchTool, type StockTask, type ToolSource } from "@/lib/researchTools";
import { tableHref } from "@/lib/mentorWorld";
import { recordTool, useToolAccess } from "@/lib/toolAccess";
import { SymbolSearch } from "./SymbolSearch";
import "./toolbox.css";

const titles = {debate: "多空辩论", research: "深度研究"};
function Choice({icon: Icon, name, description, badge, choose, active}: {
  icon: LucideIcon; name: string; description: string; badge?: string; choose: () => void; active?: boolean;
}) {
  return <button type="button" className="tb-choice" onClick={choose} data-active={active || undefined}>
    <span><Icon size={17} aria-hidden /><strong>{name}</strong>{badge && <small>{badge}</small>}</span>
    <span>{description}</span>
  </button>;
}
export default function Toolbox({task, source, close: unmount}: {task?: StockTask; source: ToolSource; close: () => void}) {
  const location = useLocation();
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const access = useToolAccess();
  const page = useCurrentAiPage();
  const td = useTradingDay();
  const latest = td.verified ? td.latest : undefined;
  const replay = useDrawerReplayAt(s => !!s.at);
  const drawer = useStockDrawer(s => s.current);
  const stock = visibleStock(location, drawer, replay);
  const [pending, setPending] = useState(task);
  const [editing, edit] = useState(!stock);
  const [value, change] = useState("");
  const [error, warn] = useState("");
  const [picked, pick] = useState<string>();
  const entered = access.guest ? (/^\d{6}$/.test(value) ? value : null) : picked ?? directCode(value);
  const code = editing ? entered : stock?.symbol;
  const cn = code && /^\d{6}$/.test(code) ? code : null;
  function close() {
    // 先让原生对话框把焦点还给入口，侧栏才能记住关闭后的返回位置。
    dialog.current?.close();
    unmount();
  }
  const focusSearch = () => requestAnimationFrame(() => dialog.current?.querySelector("input")?.focus());
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    if (task && !stock) focusSearch();
    if (task && stock) node.querySelector<HTMLButtonElement>("[data-active]")?.focus();
    return () => node.close();
  }, []);

  function go(tool: ResearchTool, url: string, gated?: string) {
    recordTool(tool, source);
    close();
    if (gated && access.guest) return access.login(gated, url);
    useStockDrawer.getState().close();
    navigate(url);
  }
  function ask() {
    recordTool("chat", source);
    close();
    if (access.guest) return access.login("AI 对话");
    useStockDrawer.getState().close();
    // 入口上写的是「问当前页」：回到这一页自己的对话，不停在别处问过的那份上
    useAiDockState.getState().openForPage();
  }
  function open(which: StockTask, chosen = code) {
    if (replay) return warn("回放期间只展示当时的资料，请先退出回放。");
    if (!chosen || ((which === "debate" || access.guest) && !/^\d{6}$/.test(chosen))) {
      if (chosen) input("");
      setPending(which);
      edit(true);
      warn(chosen ? "请选择一只 A 股" : value ? "请选择搜索结果或输入完整股票代码" : "");
      focusSearch();
      return;
    }
    const selected = chosen === stock?.symbol ? stock : {symbol: chosen, meta: {}};
    go(which, stockTaskHref(which, selected, location, latest), titles[which]);
  }
  const input = (text: string) => { change(text); warn(""); pick(undefined); };
  const day = new URLSearchParams(location.search).get("date");
  return <dialog className="toolbox" data-overlay-open="" aria-labelledby="tb-title" ref={dialog}
    onCancel={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="tb-body">
      <header>
        <h2 id="tb-title"><Sparkles size={19} aria-hidden />AI 工具</h2>
        <button type="button" className="tb-close" onClick={close} aria-label="关闭 AI 工具"><X size={18} /></button>
      </header>
      <button type="button" className="tb-ask" onClick={ask}>
        <MessageCircle size={17} aria-hidden /><strong>{page ? "问当前页" : "AI 对话"}</strong>
        <span>{page?.title || (access.guest ? "登录后向 AI 提问" : "开始对话")}</span>
        {!access.guest && <kbd className="hidden sm:inline text-caption text-2">{formatCombo("mod+j")}</kbd>}
        <small>{access.hint("chat")}</small><ChevronRight size={15} aria-hidden />
      </button>
      <section aria-label="个股研究">
        <div className="tb-context">
          <h3>{pending ? titles[pending] : "研究个股"}</h3>
          {!editing && stock ? <><b>{stock.meta.name} {stock.symbol}</b>
            <button type="button" onClick={() => { edit(true); focusSearch(); }}>换一只</button></>
            : replay ? <span>请先退出回放</span> : <>
              {access.guest ? <input aria-label="股票代码" placeholder="输入 6 位 A 股代码" inputMode="numeric" maxLength={6} value={value}
                onChange={e => input(e.target.value)} onKeyDown={e => { if (!isImeComposing(e) && e.key === "Enter" && pending) {
                  e.preventDefault();
                  open(pending);
                } }} />
              : <SymbolSearch ariaLabel="选择研究股票" placeholder="股票名称、代码或拼音" value={value} onChange={input}
                  markets={pending === "debate" ? ["CN"] : undefined}
                  onPick={m => { pick(m.symbol); if (pending) open(pending, m.symbol); }} onEnter={() => { if (pending) open(pending); }} />}
              {(stock || pending) && <button type="button" onClick={() => { edit(!stock); input(""); setPending(undefined); }}>取消</button>}
            </>}
        </div>
        {error ? <p role="alert">{error}</p> : pending && editing && !replay ? <p role="status">
          {access.guest ? <>输入代码后点「{titles[pending]}」。
            <button type="button" className="text-accent hover:underline" onClick={() => {
              close(); access.login(titles[pending], undefined, true);
            }}>先看示例</button></> : <>选择搜索结果，或输入完整代码后按回车。</>}
        </p>
          : ((!editing && stock?.meta.date && stock.meta.date !== latest) || day || (td.pinned && !td.isLatest)) && <p>回看历史时，研究与辩论需先切换至最新资料。</p>}
        <div className="tb-grid">
          <Choice icon={Scale} name="多空辩论" description="对照双方证据，找出分歧和待验证项" badge={access.hint("debate")} active={pending === "debate"} choose={() => open("debate")} />
          <Choice icon={FileSearch} name="深度研究" description="查财报、行业与估值，生成研究报告" badge={access.hint("research")} active={pending === "research"} choose={() => open("research")} />
        </div>
      </section>
      <section aria-label="历史回测">
        <h3>历史回测</h3>
        <div className="tb-grid">
          <Choice icon={SlidersHorizontal} name="战法回测" badge="程序计算" description="首板、连板等预设规则，修改参数重跑" choose={() => go("tactics", modeDeckHref(location, "/modes?lib=preset"))} />
          <Choice icon={ChartNoAxesCombined} name="AI 回测" badge={access.hint("chat")} description={cn ? "带入 " + cn + "，编辑问题后发送" : "用一句话验证个股、均线或自定区间"} choose={() => go("backtest", "/backtest" + (cn ? "?symbol=" + cn : ""), "AI 回测")} />
        </div>
      </section>
      <section aria-label="复盘学习">
        <h3>复盘与学习</h3>
        <div className="tb-grid">
          <Choice icon={BookOpen} name="问问游资" description={cn ? "让几位游资按各自的打法看 " + cn : "看他们今天怎么看盘，或拿一只票去问"} choose={() => go("mentor", cn ? tableHref(cn) : "/distillation")} />
          <Choice icon={History} name="AI 复盘" badge={access.hint("review")} description="从市场读数生成日报与周报" choose={() => go("review", "/shortline/review" + (day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? "?date=" + day : ""))} />
        </div>
      </section>
      <footer>
        <span>{access.note}</span>
        {!access.guest && <div><button type="button" onClick={() => go("tasks", "/tasks")}><Activity size={14} />任务中心</button>
          <button type="button" onClick={() => go("reports", "/notes")}><Files size={14} />研究记录</button></div>}
      </footer>
    </div>
  </dialog>;
}
