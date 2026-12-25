import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { privateDisplay } from "@/lib/privacy";
import { reminderTarget } from "../lib/reminderTarget";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import { Bell, BellOff, CheckCheck, Clock, Inbox as InboxIcon, Play, Send, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { backend, ApiError } from "@/lib/backend";
import { pollWhileVisible } from "@/lib/pollLoop";
import { peekNotify, publishNotify } from "@/hooks/useNotifyUnread";
import { formatInboxTime, jobStatusLabel, type ChannelKind, type NotifyJob, type NotifyOverview } from "@/lib/notify";
import { ChannelChip, ChannelList } from "@/components/notify/Channels";
import { ConnectChannel } from "@/components/notify/ConnectChannel";
import { useAiPage } from "../../../core/ai/pageContext";
import { cn } from "@/lib/utils";
import { Button } from "../components/ui/Button";
import { InfoButton } from "../components/ui/InfoButton";
import { Switch } from "../components/ui/Switch";
import { fieldClass } from "../components/ui/Field";

// 输入框 32px、4px 圆角、输入底色；按钮与 <Button> 同一套（这里保留原生 button，测试按原生按钮找）
const INPUT = fieldClass("md");
const BTN = "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-line-strong px-2.5 text-caption text-1 transition-colors hover:bg-layer disabled:pointer-events-none disabled:opacity-50";
const GHOST = "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2 text-caption text-2 transition-colors hover:bg-layer hover:text-1 disabled:pointer-events-none disabled:opacity-50";
// 任务状态不用红 / 绿:A 股里红绿是涨跌,「已运行」显示成绿色、「失败」显示成红色容易看反
const TONE = { ok: "text-2", warn: "text-warn", bad: "text-warn font-medium", muted: "text-3" } as const;

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

function Section({ title, icon, meta, info, actions, children }: { title: string; icon: ReactNode; meta?: ReactNode; info?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <Panel title={<span className="inline-flex items-center gap-1.5">{icon}{title}</span>} info={info} meta={meta} actions={actions} bodyClassName="px-3 py-1">
    {children}
  </Panel>;
}

function JobRow({ job, busy, onToggle, onTime, onRun }: { job: NotifyJob; busy: boolean; onToggle: (v: boolean) => void; onTime: (at: string) => void; onRun: () => void }) {
  const [at, setAt] = useState(job.at);
  useEffect(() => setAt(job.at), [job.at]);
  const st = jobStatusLabel(job);
  return <div className="py-3">
    <div className="flex flex-wrap items-center gap-3">
      <Switch on={job.enabled} label={`${job.enabled ? "关闭" : "开启"}「${job.label}」`} onChange={onToggle} />
      <span className="text-body font-medium text-1">{job.label}</span>
      <label className="flex items-center gap-1.5 text-caption text-2">
        每天
        <input type="time" value={at} aria-label={`「${job.label}」运行时刻`} onChange={(e) => setAt(e.target.value)}
          onBlur={() => { if (at && at !== job.at) onTime(at); }} className={cn(INPUT, "num h-7 w-[7.5rem]")} />
      </label>
      <span className={cn("text-caption", TONE[st.tone])}>{st.text}{job.last_run_at ? ` · ${formatInboxTime(job.last_run_at)}` : ""}</span>
      <button type="button" onClick={onRun} disabled={busy || job.running} className={cn(BTN, "ml-auto")}>
        <Play className="h-3.5 w-3.5" />{busy || job.running ? "运行中…" : "立即运行"}
      </button>
    </div>
    <p className="mt-1.5 pl-10 text-caption leading-5 text-3">{job.description}</p>
    {job.note && <p className="mt-0.5 pl-10 text-caption leading-5 text-2">上次：{job.note}</p>}
  </div>;
}

let returnMessage: {id:string;key:string} | null = null;
const POLL_MS = 15_000;

export function Inbox({ settings = false }: { settings?: boolean } = {}) {
  const { on: hide } = usePrivacyMode();
  const location=useLocation();
  const navigationType=useNavigationType();
  // 侧栏未读数那份收件箱总览（查询层，只在内存）先摆出来，再按原来的节奏重读
  const [data, setData] = useState<NotifyOverview | null>(() => peekNotify());
  // 读取失败和操作失败分开记:操作失败后会自动重读一次,重读成功不能把操作失败的原因冲掉(第四轮审计 C7)
  const [loadError, setLoadError] = useState("");
  const [actError, setActError] = useState("");
  const error = actError || loadError;
  const [busy, setBusy] = useState<string | null>(null);
  // 系统通知「发一条测试」的结果（微信、群机器人的写在表里自己那一行）
  const [systemNote, setSystemNote] = useState("");
  // 正在接哪一种去处（微信 / 飞书群 / 企业微信群 / 钉钉群）：开着分步的那个对话框
  const [connecting, setConnecting] = useState<ChannelKind | null>(null);

  const epoch = useRef(0);
  const reading = useRef<number | null>(null);
  const readAbort = useRef<AbortController | null>(null);
  const mutating = useRef(false);
  const mounted = useRef(false);
  const restoredFocus = useRef(false);
  const load = useCallback(async (replace = false) => {
    // Background refreshes share the current read; an explicit retry can
    // replace a stuck request. Writes and unmount also invalidate old reads.
    if (mutating.current || (!replace && reading.current === epoch.current)) return;
    const ticket = ++epoch.current;
    readAbort.current?.abort();
    const controller = new AbortController();
    readAbort.current = controller;
    reading.current = ticket;
    const deadline = setTimeout(() => controller.abort(new Error("消息读取超时，请重试。")), 60_000);
    // 被换掉、被作废的那次马上了结，不管请求认不认取消：轮询不会被一次卡住的请求拖住
    const dropped = new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }));
    try {
      const result = await Promise.race([backend.notify(controller.signal), dropped]);
      if (mounted.current && ticket === epoch.current) {
        setData(result);
        setLoadError("");
        publishNotify(result);
      }
    } catch (e) {
      if (mounted.current && ticket === epoch.current) { setLoadError(errText(e)); return e; }
    } finally {
      clearTimeout(deadline);
      if (reading.current === ticket) reading.current = null;
      if (readAbort.current === controller) readAbort.current = null;
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    // 开着时 15 秒看一次；没读到时隔多久再问走全站那一套（lib/pollLoop.ts）
    const stop = pollWhileVisible(async () => {
      const failed = await load();
      if (failed) throw failed;
      return POLL_MS;
    }, POLL_MS);
    const focused = () => stop.kick();
    window.addEventListener("focus", focused);
    return () => {
      mounted.current = false; ++epoch.current;
      readAbort.current?.abort();
      stop();
      window.removeEventListener("focus", focused);
    };
  }, [load]);
  useEffect(()=>{if(!data||restoredFocus.current)return;const target=returnMessage;returnMessage=null;if(target&&navigationType==='POP'&&target.key===location.key){document.getElementById(`message-${target.id}`)?.focus({preventScroll:true});}restoredFocus.current=true;},[data,location.key,navigationType]);

  const act = async (key: string, action: string, body: Record<string, unknown>): Promise<boolean> => {
    if(mutating.current)return false;
    mutating.current=true;const ticket=++epoch.current;setBusy(key);
    readAbort.current?.abort();
    try {
      const result=await backend.notifyAction(action, body);
      if(!mounted.current||ticket!==epoch.current)return true;
      setData(result);
      setActError(""); setLoadError("");
      publishNotify(result);
      return true;
    } catch (e) {
      if(!mounted.current||ticket!==epoch.current)return false;
      setActError(errText(e));
      // 失败时也刷新一次,比如「立即运行」失败后任务状态已经更新(只更新数据,不清操作失败的原因)
      mutating.current=false;void load();
      return false;
    } finally { mutating.current=false;if(mounted.current)setBusy(null); }
  };

  /** 往一个去处发一条测试；发完重读一次，「上次发到」跟着变 */
  const send = async (channel: string): Promise<{ ok: boolean; error?: string }> => {
    setBusy(`test:${channel}`);
    try { return await backend.notifyTest(channel); }
    catch (e) { return { ok: false, error: errText(e) }; }
    finally { if (mounted.current) setBusy(null); void load(true); }
  };
  const testSystem = async () => {
    setSystemNote("发送中…");
    const r = await send("system");
    setSystemNote(r.ok ? "已发出，去看看有没有收到" : `没发出去：${r.error ?? "原因不明"}`);
  };

  const inbox = data?.inbox;
  useAiPage(settings ? null : {
    key: "inbox",
    title: "提醒",
    context: inbox?.items.length
      ? `提醒收件箱(最近 ${Math.min(inbox.items.length, 20)} 条):\n` + inbox.items.slice(0, 20).map((x) => `- ${x.title}\n  ${x.lines.join("\n  ")}`).join("\n")
      : "提醒收件箱:还没有消息。",
    suggestions: ["今天的盘前提醒和收盘摘要说了什么", "自选里谁的公告值得我回去看原文"],
  });

  const s = data?.settings;
  const sched = data?.scheduler;
  return <div>
    <PageHeader title={settings ? "通知设置" : "提醒"}
      description={settings ? "安排定时任务、提醒发到哪和静默时段。" : "盘前提醒、收盘摘要和待复核事项。只列事实，不给买卖建议。"}
      actions={settings ? <Link to="/inbox" className={BTN}>查看收件箱</Link> : <>
        {inbox && inbox.total > 0 && <>
          <button type="button" onClick={() => void act("read", "inbox/read", { all: true })} disabled={!inbox.unread || busy !== null} className={GHOST}><CheckCheck className="h-3.5 w-3.5" />全部标为已读</button>
          <button type="button" onClick={() => { if (confirm("清空收件箱？")) void act("clear", "inbox/clear", {}); }} disabled={busy !== null} className={cn(GHOST, "hover:text-error")}><Trash2 className="h-3.5 w-3.5" />清空</button>
        </>}
        <Link to="/settings?section=notifications" className={BTN}>通知设置</Link>
      </>} />

    {settings && <div role="note" className="mb-4 space-y-1 rounded bg-layer px-3 py-2.5 text-caption leading-5 text-2">
      <p><b className="font-medium text-1">只在本程序运行时生效：</b>电脑关机或程序没开时不会运行；当天再打开时，过了时刻还没跑的任务会补跑一次。</p>
      {sched?.gate_note && <p>{sched.gate_note}</p>}
      {sched && !sched.running && <p className="warn-icon text-warn">后台的定时任务现在没有启动（可能设置了 VRA_SCHEDULER=off），下面的任务不会按点运行，只能手动运行。</p>}
      {sched?.gate?.status === "unavailable" && <p className="warn-icon text-warn">今天（{sched.gate.day}）还没判断出该不该运行：{sched.gate.reason}</p>}
      <p>推送里的链接是 <span className="font-mono">{sched?.ui_base ?? "本机地址"}</span>，只在运行本程序的电脑上能打开。</p>
    </div>}

    <div className="mb-3 flex flex-wrap items-center gap-3">
      <button type="button" className={GHOST} disabled={busy!==null} onClick={()=>void load(true)}>{settings ? "刷新通知设置" : "刷新消息 / 重试读取"}</button>
      {loadError && data && <p role="status" className="text-caption text-3">刷新失败，以下为上次读取的消息，尚未更新。</p>}
    </div>
    {error && <p role="alert" className="mb-4 text-caption alert-error">{error}</p>}
    {!data && !error && <div role="status" aria-label="正在读取" className="space-y-2"><div className="skeleton h-4 w-48" /><div className="skeleton h-16 w-full" /><div className="skeleton h-16 w-full" /></div>}

    {data && <div className="space-y-4">
      {!settings && <Section title="收件箱" icon={<InboxIcon className="h-3.5 w-3.5 text-3" />}
        meta={inbox!.unread ? <span className="num text-2">{inbox!.unread} 条未读</span> : <span className="num">共 {inbox!.total} 条</span>} actions={<ChannelChip />}>
        {inbox!.items.length === 0
          ? <p className="py-8 text-center text-body text-3">还没有消息。到点运行后会出现在这里，也可以在通知设置里点「立即运行」先看一眼。</p>
          : <ul className="divide-y divide-line">
            {inbox!.items.map((x) => { const target=reminderTarget(x);return <li key={x.id} id={`message-${x.id}`} tabIndex={-1}
              className={cn("relative py-3 pl-3 outline-none focus-visible:bg-layer", !x.read && "before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:rounded-xs before:bg-accent", x.kind === "notice" && "before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:bg-warn")}>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                {!x.read && <span className="sr-only">未读</span>}
                <span className={cn("text-body font-medium", x.read ? "text-2" : "text-1")}>{privateDisplay(hide, x.title)}</span>
                <span className="num text-micro text-3">{formatInboxTime(x.at)}</span>
                <span className="ml-auto flex items-center gap-1">
                  {target.link && <Link aria-label={`打开：${privateDisplay(hide, x.title)}`} to={target.link} state={{ inboxReturn: { source: "inbox-message", key: location.key } }} onClick={() => { returnMessage={id:x.id,key:location.key}; if (!x.read) void act(`read:${x.id}`, "inbox/read", { ids: [x.id] }); }} className={cn(GHOST, "text-1")}>打开</Link>}
                  {!x.read && <button type="button" onClick={() => void act(`read:${x.id}`, "inbox/read", { ids: [x.id] })} className={GHOST}>标为已读</button>}
                </span>
              </div>
              {target.note && <p role="note" className="mt-1.5 text-caption text-warn">{target.note}</p>}
              {x.lines.length > 0 && <ul className="mt-1.5 space-y-0.5 text-caption leading-5 text-2">
                {x.lines.map((l, i) => <li key={i} className="num">{privateDisplay(hide, l)}</li>)}
              </ul>}
            </li>;})}
          </ul>}
      </Section>}

      {settings && <div className="space-y-4">
        <Section title="提醒发到哪" icon={<Send className="h-3.5 w-3.5 text-3" />}
          info={<InfoButton label="哪些提醒会发过去">
            <p>下面开着的定时提醒，加上专属盯盘、观察条件的提醒，都会同时发到你接上的地方。内容和站内消息一样，外加一个本机链接。</p>
            <p>专属盯盘的提醒不带规则名和股票代码。观察条件的提醒带着你写的条件和股票代码：接到群里时，群里的人都能看到。</p>
          </InfoButton>}>
          <ChannelList settings={s!} onConnect={setConnecting}
            ops={{ busy: busy !== null, act: (action, body) => act(`channel:${action}`, action, body), test: send }}
            system={<div className="nc-row">
              <div>
                <p className="nc-name">系统通知<span>在这台电脑上弹出来</span></p>
                <p className="nc-line" data-tone="muted">{s!.system_supported ? "macOS 第一次使用时，如果没弹出来，到「系统设置 → 通知」里允许「脚本编辑器」。" : "系统通知目前只支持 macOS 和 Linux；Windows 请接到微信、飞书群、企业微信群或钉钉群。"}</p>
              </div>
              <div className="nc-acts">
                <Switch on={s!.system} label="系统通知" disabled={!s!.system_supported || busy !== null} onChange={(v) => void act("system", "settings", { system: v })} />
                <Button size="sm" variant="ghost" onClick={() => void testSystem()} disabled={!s!.system_supported || busy !== null}>发一条测试</Button>
              </div>
              {systemNote && <p role="status" className="nc-note">{systemNote}</p>}
            </div>} />
        </Section>

        <Section title="定时任务" icon={<Clock className="h-3.5 w-3.5 text-3" />}>
          {data.jobs.length === 0 ? <p className="py-3 text-body text-3">没有可用的定时任务。</p>
            : <div className="divide-y divide-line">{data.jobs.map((j) => <JobRow key={j.id} job={j} busy={busy === `run:${j.id}`}
              onToggle={(v) => void act(`job:${j.id}`, "settings", { jobs: { [j.id]: { enabled: v } } })}
              onTime={(at) => void act(`job:${j.id}`, "settings", { jobs: { [j.id]: { at } } })}
              onRun={() => void act(`run:${j.id}`, "jobs/run", { id: j.id })} />)}</div>}
        </Section>

        <Section title="免打扰" icon={s!.quiet.enabled ? <BellOff className="h-3.5 w-3.5 text-3" /> : <Bell className="h-3.5 w-3.5 text-3" />}>
          <div className="flex flex-wrap items-center gap-3 py-3 text-caption text-2">
            <Switch on={s!.quiet.enabled} label="静默时段" onChange={(v) => void act("quiet", "settings", { quiet: { enabled: v } })} />
            <span className="text-body text-1">静默时段</span>
            <input type="time" aria-label="静默开始" defaultValue={s!.quiet.from} key={`f${s!.quiet.from}`} onBlur={(e) => { if (e.target.value && e.target.value !== s!.quiet.from) void act("quiet", "settings", { quiet: { from: e.target.value } }); }} className={cn(INPUT, "num h-7 w-[7.5rem]")} />
            到
            <input type="time" aria-label="静默结束" defaultValue={s!.quiet.to} key={`t${s!.quiet.to}`} onBlur={(e) => { if (e.target.value && e.target.value !== s!.quiet.to) void act("quiet", "settings", { quiet: { to: e.target.value } }); }} className={cn(INPUT, "num h-7 w-[7.5rem]")} />
          </div>
          <p className="pb-3 pl-10 text-caption leading-6 text-3">静默时段里只进站内消息，不弹系统通知，也不往微信和群里发。同一条内容 24 小时内只发一次。手动运行和发一条测试不受这些限制。</p>
        </Section>
      </div>}
    </div>}
    {connecting && <ConnectChannel start={connecting} onBack={() => setConnecting(null)} onClose={() => { setConnecting(null); void load(true); }} />}
  </div>;
}
