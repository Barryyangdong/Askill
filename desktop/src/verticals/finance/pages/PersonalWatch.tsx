import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { pollEvery } from "@/lib/query/pollRules";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { Bell, Plus, Volume2 } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { callBackend } from "@/lib/backend";
import { subscribeView, usePushed } from "@/lib/viewStream";
import { beijingText } from "../../../core/lib/beijingTime";
import { RuleEditor } from "@/shortline/personal/RuleEditor";
import { Board } from "@/shortline/personal/Board";
import { Preview } from "@/shortline/personal/Preview";
import { askNotify, notifySupported, sayOnce, setAlertPrefs, speechSupported, useAlertPrefs } from "@/shortline/personal/alertPrefs";
import { baseKey, briefKey, draftOpens, endpoint, headline, observedPlans, railStatus, type Action, type Draft, type Plan, type View } from "@/shortline/personal/model";
import "@/shortline/personal/personal.css";
import { ChannelChip, type ChannelOpen } from "@/components/notify/Channels";

const key = (date: string) => [...baseKey(), date] as const;

/** 专属盯盘：固定一组股票和一个题材，盘中由后台按全市场扫描核对两个数，同时达到、不再达到、收盘各说一声。 */
export function PersonalWatch() {
  return <div className="pw-shell">
    <PageHeader title="专属盯盘" actionsLabel="盯盘导航" actions={<>
      <Link className="pw-link" to="/observations">单股观察</Link><Link className="pw-button" to="/watch">盘中看板</Link>
    </>} />
    <Workspace />
    <p className="pw-note">短线王开着时由后台核对，关掉页面不影响：09:25 竞价结果出来核对一次，交易时段约每半分钟核对一次，15:00 后核对收盘；涨停按当时的价格到了涨停价来数。只按你设的条件核对行情，不构成投资建议。</p>
  </div>;
}

function incoming(state: unknown): Draft | null {
  const data = (state as { watchDraft?: Draft } | null)?.watchDraft;
  if (!data || typeof data.name !== "string" || typeof data.origin !== "string" || !Array.isArray(data.stocks) ||
    !data.stocks.every(s => s && typeof s.name === "string" && /^\d{6}$/.test(s.code))) return null;
  return { name: data.name, stocks: data.stocks, origin: data.origin };
}

/** 触发时除了页面上的提示还要怎么提醒：两个小开关，就地试一下（念一句 / 问浏览器要许可） */
function AlertToggles() {
  const prefs = useAlertPrefs();
  const [hint, setHint] = useState("");
  const voice = () => {
    const on = !prefs.voice;
    setAlertPrefs({ ...prefs, voice: on });
    setHint(on ? (sayOnce("专属盯盘的声音提醒已打开") ? "已打开：条件满足时念一句。" : "这个浏览器不支持朗读。") : "");
  };
  const system = async () => {
    if (prefs.system) { setAlertPrefs({ ...prefs, system: false }); setHint(""); return; }
    const got = await askNotify();
    setAlertPrefs({ ...prefs, system: got === "granted" });
    setHint(got === "granted" ? "已打开：页面不在眼前时发系统通知。" : got === "unsupported" ? "这个浏览器不支持系统通知。" : "浏览器没允许通知，要在地址栏的网站设置里放开。");
  };
  return <>
    <span>触发时页面上会提示</span>
    {speechSupported() && <button type="button" className="pw-toggle" aria-pressed={prefs.voice} onClick={voice}><Volume2 size={14} />出声</button>}
    {notifySupported() && <button type="button" className="pw-toggle" aria-pressed={prefs.system} onClick={() => void system()}><Bell size={14} />系统通知</button>}
    {hint && <span role="status">{hint}</span>}
  </>;
}

function Workspace() {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const date = params.get("day") ?? "";
  const selected = params.get("plan");
  const location = useLocation();
  const [draft, edit] = useState<Draft | null>(() => incoming(location.state));
  const [confirmation, confirmStop] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // 开满了还点「新建规则」：这时才说怎么换，平时不挂着
  const [asked, ask] = useState(false);
  // 提醒去处的对话框归这一页拿着：看板来了新读数会整块换掉，扫码扫到一半不能跟着没了
  const [channels, openChannels] = useState<ChannelOpen>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLDivElement>(null);
  const pushed = usePushed("personal_watch");
  const query = useQuery({
    queryKey: key(date), queryFn: ({ signal }) => callBackend<View>(endpoint + (date ? "?" + new URLSearchParams({ date }) : ""), { signal }),
    staleTime: 10_000, retry: false, refetchOnWindowFocus: true,
    refetchInterval: pollEvery<View>((q) => busy || draftOpens(draft, q.state.data) || (date && date !== q.state.data?.today) ? false : pushed ? 60_000 : 20_000),
  });
  const { refetch } = query;
  const view = query.data;
  // 后台每核对完一轮推一下：有规则、看的是今天、没在编辑时马上取新读数
  const live = !!view && (!date || date === view.today) && view.plans.length > 0 && !draftOpens(draft, view);
  useEffect(() => (live ? subscribeView("personal_watch", () => { void refetch({ cancelRefetch: false }); }) : undefined), [live, refetch]);
  // 窄屏上名单在上、内容在下：在名单里点了哪条、从哪条规则的提醒点进来，就把它的内容带到眼前，不然看着像没反应。
  // 几条合成一条的提醒不带 event：停在名单上，先看到每条各是什么结果
  const show = !!params.get("event") || (location.state as { show?: boolean } | null)?.show === true, ready = !!view;
  useEffect(() => {
    const el = details.current, rail = el?.previousElementSibling;
    if (show && ready && el && rail && el.getBoundingClientRect().top >= rail.getBoundingClientRect().bottom) el.scrollIntoView({ block: "start" });
  }, [location.key, show, ready]);
  // 带着名单过来、条数又开满了：名单先放着，换着看哪条、停掉一条都不丢
  const waiting = draft && !draftOpens(draft, view) ? draft : null;
  const change = (plan: string | null, day = date) => {
    setError(""); confirmStop(null); ask(false); edit(waiting);
    setParams({ ...plan ? { plan } : {}, ...day ? { day } : {} }, { replace: true, state: plan ? { show: true } : null });
  };
  if (!view) return query.isError ? <div role="alert" className="pw-warn">{query.error.message}
    <button type="button" className="pw-link" onClick={() => void query.refetch()}>再读一次</button>
    {date && <button type="button" className="pw-link" onClick={() => change(null, "")}>回到今天</button>}</div> :
    <p role="status">正在读取…</p>;
  // 从站内消息点进来会带着日期：带的就是今天时，和没带一样看待（能调整、能停止、读数照常更新）
  const today = !date || date === view.today;
  const rows = observedPlans(view);
  const active = rows.find(r => r.plan.id === selected) ?? rows[0];
  const p = active?.plan;
  const r = active?.record;
  const enabled = p && view.plans.some(item => item.id === p.id);
  const full = view.plans.length >= view.max_plans;
  const start = (source?: Plan, replace = false) => {
    setError(""); confirmStop(null); ask(false);
    const names = new Map((source ? [view.live?.[source.id], r?.latest] : []).flatMap(s => s?.stocks ?? []).map(s => [s.code, s.name]));
    edit({ from: source, replace, stocks: source?.codes.map(code => ({ code, name: names.get(code) ?? code })) ?? [] });
    anchor.current?.scrollIntoView({ block: "start" });
  };
  async function submit(a: Action) {
    if (busy) return;
    setError(""); setBusy(true);
    try {
      const next = await callBackend<View>(endpoint, { method: "POST", body: JSON.stringify(a) });
      await client.cancelQueries({ queryKey: baseKey() });
      await client.invalidateQueries({ queryKey: baseKey(), refetchType: "none" });
      client.setQueryData(key(""), next);
      // 盯盘页上的那一条和全站提醒用的摘要马上跟着变
      void client.invalidateQueries({ queryKey: briefKey() });
      change(a.action === "save" ? next.plans[0]?.id ?? null : null, "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "没保存上，请稍后再试。");
    } finally { setBusy(false); }
  }
  return <div ref={anchor} className="pw-stack">
    {query.isError && <div className="pw-warn" role="alert">没刷新成，下面是上一次读到的。{query.error.message}</div>}
    {view.notice && <div className="pw-notice" role="status">{view.notice}</div>}
    {draft && draftOpens(draft, view) ? <RuleEditor view={view} draft={draft} error={error} busy={busy} submit={a => void submit(a)}
      cancel={() => change(selected)} /> : !rows.length && today ? <>
      {error && <p role="alert" className="pw-warn">{error}</p>}
      <Preview create={() => start()} disabled={busy} />
    </> : <>
      <div className="pw-toolbar">
        <div>
          <select aria-label="看哪一天" value={today ? "" : date} disabled={busy} onChange={e => change(null, e.target.value)}>
            <option value="">今天 · {view.today}</option>
            {[...new Set([...(today ? [] : [date]), ...view.dates.filter(d => d !== view.today)])].map(d => <option key={d} value={d}>{d}</option>)}
          </select>
          <AlertToggles />
          <ChannelChip open={channels} onOpen={openChannels} />
        </div>
        <div>
          <span>在盯 {view.plans.length} / {view.max_plans} 条</span>
          <button type="button" className={full ? "pw-button" : "pw-button pw-primary"} disabled={busy} onClick={() => full ? ask(true) : start()}><Plus size={15} />新建规则</button>
        </div>
      </div>
      {full && (asked || waiting) && <div className="pw-notice pw-line" role="status">
        <p>同时能开 {view.max_plans} 条，已经开满了。{waiting ? `停掉一条，就接着${waiting.stocks.length ? `用刚带来的 ${waiting.stocks.length} 只` : ""}新建` : "要盯别的，点「调整」换题材和名单，或者停掉一条再新建"}；停掉的规则，以前的记录还能看。</p>
        <button type="button" className="pw-link" disabled={busy} onClick={() => { ask(false); edit(null); }}>先不建了</button>
      </div>}
      {error && <p role="alert" className="pw-warn">{error}</p>}
      {selected && p?.id !== selected && <p>这一天没有这条规则的记录。{p ? "下面是别的规则。" : ""}</p>}
      {p ? <div className="pw-layout" data-single={rows.length < 2 || undefined}>
        {rows.length > 1 && <div className="pw-rail" role="group" aria-label="我的规则">
          {rows.map(({ plan, record }) => {
            const h = headline(view, plan, record), status = railStatus(view, plan, record);
            return <button key={plan.id} type="button" disabled={busy} aria-pressed={plan.id === p.id} onClick={() => change(plan.id)}>
              <div className="pw-line"><strong>{plan.name}</strong><span className="pw-dot" data-v={status.tone}>{status.text}</span></div>
              <div className="pw-line"><span>{status.note ? status.note + " · " : ""}{plan.theme_name} · {plan.codes.length} 只</span>
                {h.snap && h.snap.sealed !== null && h.snap.up !== null && <span>涨停 {h.snap.sealed}/{plan.min_sealed} · 名单 {h.snap.up}/{plan.min_up}</span>}</div>
            </button>;
          })}
        </div>}
        <div ref={p.id === selected ? details : null} className="pw-box pw-stack pw-details">
          <div className="pw-line">
            <h2>{p.name}</h2>
            <div className="pw-line">
              {enabled && today && <button className="pw-link" type="button" disabled={busy} onClick={() => start(p, true)}>调整</button>}
              {!full && <button className="pw-link" type="button" disabled={busy} onClick={() => start(p)}>复制</button>}
              {enabled && today && <button className="pw-link" type="button" disabled={busy} onClick={() => confirmStop(p.id)}>停止</button>}
            </div>
          </div>
          {confirmation === p.id && <div className="pw-line pw-warn"><strong>停掉后不再提醒，已有的记录会留着。</strong>
            <div className="pw-line"><button type="button" className="pw-link" disabled={busy} onClick={() => confirmStop(null)}>不停了</button>
              <button type="button" className="pw-button" disabled={busy} onClick={() => void submit({ action: "stop", id: p.id })}>确认停止</button></div></div>}
          <Board key={p.id + (r?.date ?? "") + (params.get("event") ?? "")} view={view} plan={p} record={r} event={p.id === selected ? params.get("event") : null} connect={() => openChannels("list")} />
          <p>{beijingText(p.created_at, "datetime")} 开始盯{enabled ? "" : p.stopped_at ? "，" + beijingText(p.stopped_at, "datetime") + " 停止" : "，已停止"}{p.version > 1 ? `，调整过 ${p.version - 1} 次` : ""}。</p>
        </div>
      </div> : <div><button type="button" className="pw-button" onClick={() => change(null, "")}>回到今天</button></div>}
      <p className="pw-note">每条规则每天最多提醒三次：首次满足、之后不再满足、收盘结果；几条一起变时合成一条。提醒也会进<Link className="pw-link" to="/inbox">站内消息</Link>。</p>
    </>}
  </div>;
}
