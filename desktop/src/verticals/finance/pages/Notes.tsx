import { queryClient } from "@/lib/query/client";
import { readLedger } from "@/lib/query/personal";
import { ReportAnswer } from "../components/ReportAnswer";
import { useEffect, useRef, useState } from "react";
import { Trash2, ChevronDown, ChevronRight, NotebookPen, RefreshCw, ScanSearch, Save, Search } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { noRemoteImages } from "../../../core/ai/noRemoteImages";
import { TaskCenterHeader } from "@/components/TaskCenterHeader";
import { useAiPage } from "../../../core/ai/pageContext";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { InfoButton } from "@/components/ui/InfoButton";
import { OverflowMenu } from "@/components/ui/OverflowMenu";
import { StatusChip } from "@/components/ui/StatusChip";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { Tooltip } from "@/components/ui/Tooltip";
import { Tabs } from "@/components/ui/Tabs";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { hydrateNotes, loadNotes, deleteNote, clearNotes, addNote, type Note } from "@/lib/notes";
import { reflectStream } from "@/lib/agents";
import { ApiError } from "@/lib/api";
import { useStockNames } from "@/lib/useStockNames";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { maskPrivateText } from "@/lib/privacy";
import { AuditCard } from "@/components/AuditCard";
import { Link, useSearchParams } from "react-router-dom";
import { workspaceReturn } from "../lib/workspaceJourney";
import { recordSourceHref } from "../lib/recordSource";
import { JourneyLink } from "../components/JourneyLink";
import { beijingText } from "../../../core/lib/beijingTime.ts";
import "./tasks.css";

// 类型标签一律中性灰：类型不是好坏，不用彩色区分（规范只允许行情色表示涨跌）
const KIND_TAG = "bg-layer text-2";

/** 列表里的标题：分类左边已经标了，开头重复的那截不写；辩论自动存的只剩六位代码，换成股票名（没取到就先写代码） */
const bareTitle = ({ kind, title }: Pick<Note, "kind" | "title">) => (title.startsWith(kind + " · ") && title.slice(kind.length + 3).trim()) || title;
export function noteTitle(note: Pick<Note, "kind" | "title">, nameOf: (code: string) => string | undefined) {
  const title = bareTitle(note);
  return nameOf(title) ?? title;
}

/**
 * 一条记录都没有时：写明记录从哪来，给一个真能产生记录的去处。
 * 实际存进来的记录绝大多数是多空辩论做完自动存的，所以去处指到多空辩论（原来指到产业链，那里不会产生记录）。
 */
export function NotesEmpty() {
  return (
    <Panel bodyClassName="grid justify-items-center gap-3 px-4 py-14 text-center">
      <NotebookPen className="mb-2 h-10 w-10 text-accent" strokeWidth={1.35} aria-hidden="true" />
      <h2 className="text-title font-semibold text-1">还没有研究记录</h2>
      <p className="text-body text-2">多空辩论做完会自动存到这里；AI 回答、资讯解读下面点「存进研究记录」的也在这里。</p>
      <Link className="mt-2 text-body font-medium text-accent hover:underline" to="/debate">做一场多空辩论</Link>
    </Panel>
  );
}

export function Notes({ infoOpen = false }: { /** 一进来就展开页头的说明（测试用） */ infoOpen?: boolean } = {}) {
  const [params, setParams] = useSearchParams();
  const returnTo = workspaceReturn(params.get("returnTo"));
  const requestedId = params.get("id");
  // 隐私模式：存下来的对话里自己的金额和股数同样显示成 ••••（记录本身不改）
  const { on: hide } = usePrivacyMode();
  const shown = (text: string) => (hide ? maskPrivateText(text) : text);
  const [notes, setNotes] = useState<Note[]>(loadNotes);
  // 存的标题不改：搜股票名、搜代码、搜原来的标题都找得到
  const nameOf = useStockNames(notes.map(bareTitle));
  const titleOf = (n: Note) => shown(noteTitle(n, nameOf));
  const [query,setQuery]=useState('');
  const [kind,setKind]=useState('all');
  const [listError,setListError]=useState('');
  const [loading,setLoading]=useState(true);
  const [deleting,setDeleting]=useState(false);
  const [saving,setSaving]=useState(false);
  const visibleNotes=notes.filter(note=>(!requestedId || note.id===requestedId)&&(kind==='all'||note.kind===kind)&&`${titleOf(note)} ${shown(`${note.title} ${note.content}`)}`.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(()=>{let alive=true;void hydrateNotes(readLedger(queryClient)).then(()=>{if(alive)setNotes(loadNotes());}).catch(()=>{if(alive)setListError('研究记录未更新，保留已读取的内容。');}).finally(()=>{if(alive)setLoading(false);});return()=>{alive=false;};},[]);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(()=>{if(requestedId)setOpenId(requestedId);},[requestedId]);
  // 反思：对某条记录做推理审计。只保留「当前这条」的结果，避免一堆长文同时挂在页面上。
  const [reflectId, setReflectId] = useState<string | null>(null);
  const [reflectText, setReflectText] = useState("");
  const [reflectErr, setReflectErr] = useState("");
  const [saveError, setSaveError] = useState("");
  const [reflecting, setReflecting] = useState(false);
  const [reflectSaved, setReflectSaved] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(()=>()=>abortRef.current?.abort(),[]);

  async function runReflect(n: Note) {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setSaveError(""); setReflectId(n.id); setReflectText(""); setReflectErr(""); setReflectSaved(false); setReflecting(true);
    try {
      await reflectStream(n.content, n.title, {
        onDelta: (t) => {if(!ctrl.signal.aborted)setReflectText((s) => s + t);},
        onError: (error) => {if(!ctrl.signal.aborted)setReflectErr(error);},
      }, ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted && !(e instanceof DOMException && e.name === "AbortError")) {
        setReflectErr(e instanceof ApiError ? e.message : String(e));
      }
    } finally {
      if(abortRef.current===ctrl)setReflecting(false);
    }
  }

  // 存成功了才置"已保存" —— 写失败还显示成功等于骗自己
  async function saveReflection(n: Note) {
    if(saving||reflectSaved)return;
    setSaving(true); setSaveError("");
    try {
      setNotes(await addNote("反思审计", `反思 · ${n.title}`, reflectText, n.source));
      setReflectSaved(true);
    } catch (e) {
      setSaveError(e instanceof ApiError ? e.message : String(e));
    } finally {setSaving(false);}
  }

  const fmt = (ts: number) => beijingText(ts, "md-time");
  const refreshNotes = async () => { setLoading(true); setListError(''); try { await hydrateNotes(); setNotes(loadNotes()); } catch { setListError('刷新失败，原记录仍保留。'); } finally { setLoading(false); } };
  const clearAll = async () => {
    if(deleting||reflecting||saving||!confirm("清空所有研究记录？")) return;
    setDeleting(true);setListError('');
    // 逐条删可能删到一半失败 —— 用删完后的真实剩余刷新列表，别直接置空
    try { await clearNotes(); } catch {setListError("部分记录未删除，请查看剩余列表后重试。");} finally { setNotes(loadNotes());setDeleting(false); }
  };

  useAiPage({
    key: "notes",
    title: "研究记录",
    context: notes.length
      ? `研究记录（本地，共 ${notes.length} 条）：\n` +
        notes.slice(0, 40).map((n) => `- [${n.kind}] ${n.title}`).join("\n")
      : "研究记录：还没有攒下任何一条。",
    suggestions: ["帮我把这些记录归个类", "我最近在关注什么", "哪些结论该复查了"],
  });

  return (
    <div className="ac-center">
      <TaskCenterHeader tab="notes"
        status={!loading && listError ? <StatusChip tone="warn" text="没更新上" detailLabel="研究记录状态">{listError}</StatusChip> : undefined}
        info={<InfoButton label="研究记录说明" defaultOpen={infoOpen}>
          <p>多空辩论、复盘、回测和对话里存下来的分析都在这里，只存在本机。</p>
          <p>本页问 AI 会带上最近 40 条标题；反思审计会发送那一条的标题与正文。</p>
        </InfoButton>}
        actionsLabel="研究记录工具"
        actions={<ToolbarGroup>
          <IconButton label="刷新记录" icon={<RefreshCw />} busy={loading} disabled={loading} onClick={refreshNotes}>刷新</IconButton>
          {notes.length > 0 && <OverflowMenu items={[{ key: "clear", label: "清空所有研究记录", icon: <Trash2 />, disabled: loading||deleting||reflecting||saving, onSelect: clearAll }]} />}
        </ToolbarGroup>}
      />
      {returnTo && <p className="mb-3 text-caption"><Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={returnTo}>← 返回来源</Link></p>}

      {notes.length > 0 && <label className="notes-search mb-3 flex h-8 items-center gap-2 rounded-md bg-layer px-2.5 text-3 focus-within:shadow-[inset_0_0_0_1px_hsl(var(--accent))]">
        <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
        <input aria-label="搜索研究记录" placeholder="搜索标题或正文" value={query} onChange={e=>setQuery(e.target.value)} className="h-full min-w-0 flex-1 bg-transparent text-body text-1 outline-none placeholder:text-3" />
      </label>}
      {notes.length>0&&<Tabs variant="chip" size="sm" label="研究记录类型" className="mb-3" value={kind} onChange={setKind}
        options={[{key:'all',label:'全部',badge:notes.length},...[...new Set(notes.map(n=>n.kind))].map(k=>({key:k,label:k,badge:notes.filter(n=>n.kind===k).length}))]}/>}
      {listError&&<p role="alert" className="mb-3 text-body text-warn">{listError}</p>}
      {loading&&<p role="status" className="mb-3 text-caption text-3">正在同步研究记录…</p>}
      {!loading&&!listError&&requestedId&&!notes.some(n=>n.id===requestedId)&&<p role="status" className="mb-3 text-body">原记录已删除或无法定位；未选择其他记录。</p>}
      {!loading&&!listError&&notes.length === 0 ? (
        <NotesEmpty />
      ) : (
        <div className="space-y-2">
          {!loading&&notes.length>0&&!visibleNotes.length&&<p role="status" className="py-8 text-center text-body text-3">没有匹配的记录。<button type="button" className="ml-2 text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" onClick={()=>{setQuery('');setKind('all');setOpenId(null);setParams(previous=>{const next=new URLSearchParams(previous);next.delete('id');return next;});}}>清除筛选</button></p>}
          {visibleNotes.map((n) => {
            const open = openId === n.id;
            const sourceHref = recordSourceHref(n.source);
            const sourceDate = sourceHref ? new URL(sourceHref, "https://workspace.invalid").searchParams.get("date") : null;
            // 目标日期只认记录来源；空 context 阻止旧记录继承列表页无关日期，且不改返回路径。
            const destination = new URLSearchParams();
            if (n.symbol) destination.set("symbol", n.symbol);
            if (sourceDate) destination.set("date", sourceDate);
            return (
              <div key={n.id} className="panel overflow-hidden">
                <div className="flex items-center gap-2 py-1 pl-3 pr-1.5">
                  <button aria-expanded={open} onClick={() => setOpenId(open ? null : n.id)} className="flex flex-1 items-center gap-2 text-left">
                    {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-3" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-3" />}
                    <span className={`shrink-0 rounded-xs px-1.5 py-0.5 text-micro ${KIND_TAG}`}>{n.kind}</span>
                    <span className="flex-1 truncate text-body font-medium text-1">{titleOf(n)}</span>
                    <span className="shrink-0 num text-micro text-3">{fmt(n.ts)}</span>
                  </button>
                  <IconButton disabled={deleting||reflecting||saving} label={`删除记录 ${titleOf(n)}`} icon={<Trash2 />} tooltipAlign="end" onClick={async() => { if(!confirm('删除这条研究记录？'))return;setDeleting(true);setListError('');try{setNotes(await deleteNote(n.id));}catch{setListError('删除失败，记录仍保留，请重试。');}finally{setDeleting(false);} }} />
                </div>
                {open && (
                  <div className="border-t border-line px-3 py-3">
                    <div className="mb-3 flex gap-3 text-caption">{sourceHref && <Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={sourceHref}>{n.source?.page === "/debate" && n.source.job ? "打开这场辩论" : "返回记录来源"}</Link>}{n.symbol && <><JourneyLink className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" context={{date:""}} to={`/research?${destination}`}>继续研究</JourneyLink><JourneyLink className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" context={{date:""}} to={`/observations?${destination}`}>继续观察</JourneyLink></>}</div>
                    <div className="prose prose-sm dark:prose-invert max-w-none text-1">
                      <ReportAnswer content={shown(n.content)} displayName={hide ? maskPrivateText : undefined} />
                    </div>

                    <div className="mt-3 flex items-center gap-2 border-t border-line pt-3">
                      <Tooltip label="反思审计" hint="让 Agent 回头审这段推理：哪些有数据撑着、哪些是脑补、最脆弱的一环在哪" align="start">
                        <Button size="sm" variant="secondary" onClick={() => runReflect(n)} disabled={reflecting||saving} icon={<ScanSearch />}>
                          {reflecting && reflectId === n.id ? "审计中…" : "反思审计"}
                        </Button>
                      </Tooltip>
                    </div>

                    {reflectId===n.id&&reflecting&&<div role="status" className="mt-3 text-caption text-3">正在审计这条记录… <button type="button" className="ml-2 underline" onClick={()=>{abortRef.current?.abort();setReflecting(false);setReflectErr('已停止审计，本次内容未保存为完整结果。');}}>停止</button></div>}
                    {reflectId === n.id && (reflectText || reflectErr) && (
                      <div className="mt-3 rounded bg-layer p-3">
                        {reflectErr ? (
                          <p className="text-caption text-error err-icon">{reflectErr}</p>
                        ) : (
                          <>
                            <div className="prose prose-sm dark:prose-invert max-w-none text-1">
                              <ReactMarkdown remarkPlugins={[remarkGfm]} components={noRemoteImages}>{shown(reflectText)}</ReactMarkdown>
                            </div>
                            {saveError && <p role="alert" className="text-caption text-error err-icon">保存失败：{saveError}，请重试。</p>}
                            {!reflecting && (
                              <Button size="sm" variant="ghost" className="mt-2 -ml-2" onClick={() => saveReflection(n)} disabled={reflectSaved||saving} icon={<Save />}>
                                {saving ? "保存中…" : reflectSaved ? "已存为新记录" : "把审计结果存为新记录"}
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <AuditCard />

      <Disclaimer />
    </div>
  );
}
