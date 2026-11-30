import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { privateDisplay } from "@/lib/privacy";
import { reminderTarget } from "../lib/reminderTarget";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import { Bell, BellOff, CheckCheck, Clock, Inbox as InboxIcon, Play, Plus, Send, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { backend, ApiError } from "@/lib/backend";
import { NOTIFY_CHANGED, WEBHOOK_KINDS, formatInboxTime, jobStatusLabel, type NotifyJob, type NotifyOverview, type WebhookKind } from "@/lib/notify";
import { useAiPage } from "../../../core/ai/pageContext";
import { cn } from "@/lib/utils";

// 输入框 32px、4px 圆角、输入底色；按钮与 <Button> 同一套（这里保留原生 button，测试按原生按钮找）
const INPUT = "h-8 rounded border border-line-strong bg-3 px-2.5 text-body text-1 placeholder:text-3 focus:border-accent focus:outline-none";
const BTN = "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-line-strong px-2.5 text-caption text-1 transition-colors hover:bg-layer disabled:pointer-events-none disabled:opacity-50";
const GHOST = "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2 text-caption text-2 transition-colors hover:bg-layer hover:text-1 disabled:pointer-events-none disabled:opacity-50";
// 任务状态不用红 / 绿:A 股里红绿是涨跌,「已运行」显示成绿色、「失败」显示成红色容易看反
const TONE = { ok: "text-2", warn: "text-warn", bad: "text-warn font-medium", muted: "text-3" } as const;

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (v: boolean) => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
    className="inline-flex shrink-0 items-center disabled:cursor-not-allowed disabled:opacity-50">
    <span aria-hidden="true" className={`relative inline-flex h-4 w-7 items-center rounded border transition-colors ${on ? "border-accent bg-accent" : "border-line-strong bg-3"}`}>
      <span className={`h-2.5 w-2.5 rounded-xs transition-transform ${on ? "translate-x-[14px] bg-white" : "translate-x-[2px] bg-[hsl(var(--text-3))]"}`} />
    </span>
  </button>;
}

function Section({ title, icon, meta, actions, children }: { title: string; icon: ReactNode; meta?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return <Panel title={<span className="inline-flex items-center gap-1.5">{icon}{title}</span>} meta={meta} actions={actions} bodyClassName="px-3 py-1">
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

function AddWebhook({ onAdd }: { onAdd: (b: { kind: WebhookKind; url: string; secret: string; label: string }) => Promise<boolean> }) {
  const [kind, setKind] = useState<WebhookKind>("feishu");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const meta = WEBHOOK_KINDS.find((k) => k.kind === kind)!;
  return <form className="space-y-2 border-t border-line py-3" onSubmit={async (e) => {
    e.preventDefault();
    setSaving(true);
    // 地址只在这次请求里带上;加成功就清空输入框,页面上不留原文
    if (await onAdd({ kind, url, secret, label })) { setUrl(""); setSecret(""); setLabel(""); }
    setSaving(false);
  }}>
    <p className="text-caption font-medium text-2">添加群机器人</p>
    <div className="flex flex-wrap gap-2">
      <select aria-label="机器人类型" value={kind} onChange={(e) => { setKind(e.target.value as WebhookKind); setSecret(""); }} className={INPUT}>
        {WEBHOOK_KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
      </select>
      <input aria-label="备注名" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="备注名(可不填,如:投研群)" maxLength={40} className={cn(INPUT, "min-w-40 flex-1")} />
    </div>
    <input aria-label="Webhook 地址" type="password" autoComplete="off" spellCheck={false} value={url} onChange={(e) => setUrl(e.target.value)}
      placeholder={`${meta.label}机器人的 Webhook 地址`} className={cn(INPUT, "w-full font-mono")} />
    {meta.signLabel && <input aria-label={meta.signLabel} type="password" autoComplete="off" spellCheck={false} value={secret} onChange={(e) => setSecret(e.target.value)}
      placeholder={`${meta.signLabel}(可不填)`} className={cn(INPUT, "w-full font-mono")} />}
    <p className="text-caption leading-5 text-3">{meta.hint} 只用「自定义关键词」校验时,消息可能被平台拒收。</p>
    <button type="submit" disabled={saving || !url.trim()} className={BTN}><Plus className="h-3.5 w-3.5" />{saving ? "添加中…" : "添加"}</button>
  </form>;
}

let returnMessage: {id:string;key:string} | null = null;
export function Inbox({ settings = false }: { settings?: boolean } = {}) {
  const { on: hide } = usePrivacyMode();
  const location=useLocation();
  const navigationType=useNavigationType();
  const [data, setData] = useState<NotifyOverview | null>(null);
  // 读取失败和操作失败分开记:操作失败后会自动重读一次,重读成功不能把操作失败的原因冲掉(第四轮审计 C7)
  const [loadError, setLoadError] = useState("");
  const [actError, setActError] = useState("");
  const error = actError || loadError;
  const [busy, setBusy] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, string>>({});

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
    try {
      const result = await backend.notify(controller.signal);
      if (mounted.current && ticket === epoch.current) {
        setData(result);
        setLoadError("");
      }
    } catch (e) {
      if (mounted.current && ticket === epoch.current) setLoadError(errText(e));
    } finally {
      clearTimeout(deadline);
      if (reading.current === ticket) reading.current = null;
      if (readAbort.current === controller) readAbort.current = null;
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    const refresh = () => { if (!document.hidden) void load(); };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      mounted.current = false; ++epoch.current;
      readAbort.current?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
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
      window.dispatchEvent(new Event(NOTIFY_CHANGED));
      return true;
    } catch (e) {
      if(!mounted.current||ticket!==epoch.current)return false;
      setActError(errText(e));
      // 失败时也刷新一次,比如「立即运行」失败后任务状态已经更新(只更新数据,不清操作失败的原因)
      mutating.current=false;void load();
      return false;
    } finally { mutating.current=false;if(mounted.current)setBusy(null); }
  };

  const test = async (channel: string) => {
    setBusy(`test:${channel}`);
    setTestResult((r) => ({ ...r, [channel]: "发送中…" }));
    try {
      const r = await backend.notifyTest(channel);
      setTestResult((x) => ({ ...x, [channel]: r.ok ? "已发出,去看看有没有收到" : `没发出去:${r.error ?? "原因不明"}` }));
    } catch (e) { setTestResult((x) => ({ ...x, [channel]: `没发出去:${errText(e)}` })); } finally { setBusy(null); }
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
      description={settings ? "安排定时任务、推送渠道和静默时段。" : "盘前提醒、收盘摘要和待复核事项。只列事实,不给买卖建议。"}
      actions={settings ? <Link to="/inbox" className={BTN}>查看收件箱</Link> : <>
        {inbox && inbox.total > 0 && <>
          <button type="button" onClick={() => void act("read", "inbox/read", { all: true })} disabled={!inbox.unread || busy !== null} className={GHOST}><CheckCheck className="h-3.5 w-3.5" />全部标为已读</button>
          <button type="button" onClick={() => { if (confirm("清空收件箱？")) void act("clear", "inbox/clear", {}); }} disabled={busy !== null} className={cn(GHOST, "hover:text-error")}><Trash2 className="h-3.5 w-3.5" />清空</button>
        </>}
        <Link to="/settings?section=notifications" className={BTN}>通知设置</Link>
      </>} />

    {settings && <div role="note" className="mb-4 space-y-1 rounded bg-layer px-3 py-2.5 text-caption leading-5 text-2">
      <p><b className="font-medium text-1">只在本程序运行时生效：</b>电脑关机或程序没开时不会运行;当天再打开时，过了时刻还没跑的任务会补跑一次。</p>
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
        meta={inbox!.unread ? <span className="num text-2">{inbox!.unread} 条未读</span> : <span className="num">共 {inbox!.total} 条</span>}>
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
        <Section title="定时任务" icon={<Clock className="h-3.5 w-3.5 text-3" />}>
          {data.jobs.length === 0 ? <p className="py-3 text-body text-3">没有可用的定时任务。</p>
            : <div className="divide-y divide-line">{data.jobs.map((j) => <JobRow key={j.id} job={j} busy={busy === `run:${j.id}`}
              onToggle={(v) => void act(`job:${j.id}`, "settings", { jobs: { [j.id]: { enabled: v } } })}
              onTime={(at) => void act(`job:${j.id}`, "settings", { jobs: { [j.id]: { at } } })}
              onRun={() => void act(`run:${j.id}`, "jobs/run", { id: j.id })} />)}</div>}
        </Section>

        <Section title="推送渠道" icon={<Send className="h-3.5 w-3.5 text-3" />} meta="不开渠道也照样进收件箱">
          <p className="pt-2 text-caption leading-5 text-3">推送内容和收件箱里一样，外加一个本机链接。</p>
          <div className="divide-y divide-line">
            <div className="flex flex-wrap items-center gap-3 py-3">
              <Switch on={s!.system} label="系统通知" disabled={!s!.system_supported} onChange={(v) => void act("system", "settings", { system: v })} />
              <span className="text-body text-1">系统通知</span>
              <button type="button" onClick={() => void test("system")} disabled={!s!.system_supported || busy !== null} className={cn(BTN, "ml-auto")}><Send className="h-3.5 w-3.5" />发送测试</button>
              <p className="w-full pl-10 text-caption leading-5 text-3">
                {s!.system_supported ? "macOS 第一次使用时，如果没弹出来，到「系统设置 → 通知」里允许「脚本编辑器」。" : "系统通知目前只支持 macOS 和 Linux；Windows 请用群机器人推送。"}
                {testResult.system && <span className="ml-1 text-1">{testResult.system}</span>}
              </p>
            </div>
            {s!.webhooks.map((h) => <div key={h.id} className="flex flex-wrap items-center gap-3 py-3">
              <Switch on={h.enabled} label={`${h.enabled ? "停用" : "启用"}${h.label || h.kind_label}`} onChange={(v) => void act(`hook:${h.id}`, "webhooks/update", { id: h.id, enabled: v })} />
              <span className="text-body text-1">{h.label || h.kind_label}</span>
              <span className="min-w-0 truncate text-caption text-3">{h.kind_label} · <span className="font-mono">{h.url}</span>{h.signed ? " · 已签名" : ""}</span>
              <span className="ml-auto flex gap-1">
                <button type="button" onClick={() => void test(h.id)} disabled={busy !== null} className={BTN}><Send className="h-3.5 w-3.5" />发送测试</button>
                <button type="button" aria-label={`删除${h.label || h.kind_label}`} onClick={() => { if (confirm(`删除「${h.label || h.kind_label}」？`)) void act(`hook:${h.id}`, "webhooks/remove", { id: h.id }); }} disabled={busy !== null} className={cn(GHOST, "hover:text-error")}><Trash2 className="h-3.5 w-3.5" /></button>
              </span>
              {testResult[h.id] && <p className="w-full pl-10 text-caption text-1">{testResult[h.id]}</p>}
            </div>)}
          </div>
          <AddWebhook onAdd={(b) => act("hook:add", "webhooks/add", { kind: b.kind, url: b.url.trim(), ...(b.secret.trim() ? { secret: b.secret.trim() } : {}), ...(b.label.trim() ? { label: b.label.trim() } : {}) })} />
        </Section>

        <Section title="免打扰" icon={s!.quiet.enabled ? <BellOff className="h-3.5 w-3.5 text-3" /> : <Bell className="h-3.5 w-3.5 text-3" />}>
          <div className="flex flex-wrap items-center gap-3 py-3 text-caption text-2">
            <Switch on={s!.quiet.enabled} label="静默时段" onChange={(v) => void act("quiet", "settings", { quiet: { enabled: v } })} />
            <span className="text-body text-1">静默时段</span>
            <input type="time" aria-label="静默开始" defaultValue={s!.quiet.from} key={`f${s!.quiet.from}`} onBlur={(e) => { if (e.target.value && e.target.value !== s!.quiet.from) void act("quiet", "settings", { quiet: { from: e.target.value } }); }} className={cn(INPUT, "num h-7 w-[7.5rem]")} />
            到
            <input type="time" aria-label="静默结束" defaultValue={s!.quiet.to} key={`t${s!.quiet.to}`} onBlur={(e) => { if (e.target.value && e.target.value !== s!.quiet.to) void act("quiet", "settings", { quiet: { to: e.target.value } }); }} className={cn(INPUT, "num h-7 w-[7.5rem]")} />
          </div>
          <p className="pb-3 pl-10 text-caption leading-6 text-3">静默时段里只进收件箱、不推送。同一条内容 24 小时内只推一次；同一个任务两次推送至少间隔
            <input type="number" min={0} max={1440} aria-label="冷却分钟" defaultValue={s!.cooldown_min} key={`c${s!.cooldown_min}`}
              onBlur={(e) => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 0 && n <= 1440 && n !== s!.cooldown_min) void act("cooldown", "settings", { cooldown_min: n }); }}
              className={cn(INPUT, "num mx-1 h-6 w-14 px-1.5 text-caption")} />分钟。手动运行和发送测试不受这些限制。</p>
        </Section>
      </div>}
    </div>}
  </div>;
}
