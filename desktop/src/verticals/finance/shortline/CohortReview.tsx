import { Link } from "react-router-dom";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, CheckCircle2, Clock3, ListChecks, X } from "lucide-react";
import { callBackend } from "@/lib/backend";
import { latestClosedDay } from "@/lib/tradingCalendar";
import { effectiveCalendar, useTradingDayStore } from "@/lib/tradingDay";
import { useDraft } from "@/lib/useDraft";
import { beijingText } from "../../../core/lib/beijingTime";
import "./observation.css";

interface Stock { code: string; name: string; boards: number }
/** definition = 自建题材的成分代码；tags = 题材线并进来的涨停原因标签（服务端按它从定稿天梯里认名单，次日新增也按它认） */
interface Group { id: string; name: string; members: Stock[]; definition?: string[]; tags?: string[] }
const criteria = { original: "原名单续板", leader: "最高板晋级", expansion: "题材新增涨停" };
type Criterion = keyof typeof criteria;
interface Frozen extends Group { criterion: Criterion; written: string; reason: string }
interface Outcome {
  date: string;
  late: boolean | null;
  times: (string | null)[];
  rows: (Stock & { high: boolean; phases: (number | null)[]; next: number | null; outcome: string; ret: number | null })[];
  more: Stock[] | null;
}
interface Cohorts {
  date: string; groups: Group[]; items: Frozen[]; previous: string | null;
  prior: { id: string; name: string }[]; available: boolean; result?: Outcome | null;
}
interface Props { day: string; initial?: string; custom?: Group }
const endpoint = "/view/shortline_cohorts";
const pct = (n: number | null | undefined) => n == null ? "—" : (n > 0 ? "+" : "") + n.toFixed(2) + "%";
const tone = (n: number | null | undefined) => !n ? "" : n > 0 ? "text-up" : "text-down";
const phases = ["竞价", "早盘", "尾盘"] as const;
const filters = ["全部", "晋级", "未晋级", "待核"] as const;
type Filter = typeof filters[number];

export function cohortBuckets(rows: Outcome["rows"]) {
  const groups: Record<Filter, Outcome["rows"]> = { 全部: rows, 晋级: [], 未晋级: [], 待核: [] };
  for (const row of rows) {
    const group = row.next != null ? "晋级" : row.outcome === "待核" ? "待核" : "未晋级";
    groups[group].push(row);
  }
  return groups;
}

export function CohortResult({ result: r, criterion, level }: { result: Outcome; criterion: Criterion; level?: boolean }) {
  const [filter, setFilter] = useState<Filter>("全部");
  const groups = cohortBuckets(r.rows);
  const high = r.rows.filter(s => s.high);
  const status = r.late === null ? "历史对照 · 未保存观察" : r.late ? "事后补记 · 不计入事前判断" : "事前记录 · 已锁定";
  return <section className="co-result" aria-label="次日收盘结果">
    <header className="co-line"><h3>{r.date} 收盘核对</h3><span className="co-badge">{status}</span></header>
    <div className="co-stats">
      <span data-active={criterion === "original"}>原名单续板 <b>{groups.晋级.length} / {r.rows.length}</b></span>
      <span data-active={criterion === "leader"}>最高板晋级 <b>{high.filter(s => s.next != null).length} / {high.length}</b></span>
      {!level && <span data-active={criterion === "expansion"}>题材新增涨停 <b>{r.more?.length ?? "—"}</b></span>}
    </div>
    <div className="co-filters" role="group" aria-label="筛选收盘结果">
      {filters.map(f => <button type="button" key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f} <b>{groups[f].length}</b></button>)}
    </div>
    <div className="co-table" tabIndex={0} role="region" aria-label="逐股核对明细" key={filter}>
      {groups[filter].length ? <table>
        <thead><tr><th scope="col">股票</th><th scope="col">复盘日</th>
          {phases.map((name, i) => <th scope="col" key={name}>{name}<small>{r.times[i] ?? "未留存"}</small></th>)}
          <th scope="col">次日收盘</th>
        </tr></thead>
        <tbody>{groups[filter].map(s => <tr key={s.code}>
          <th scope="row">{s.name}<small>{s.code}</small></th>
          <td>{s.boards} 板</td>
          {phases.map((name, i) => <td key={name} className={tone(s.phases[i])}>
            <small className="co-mobile">{name} {r.times[i] ?? "未留存"}</small>{pct(s.phases[i])}
          </td>)}
          <td>{s.next != null ? <strong className="text-up">晋级至 {s.next} 板</strong>
            : s.outcome === "待核" ? <strong className="text-warn">待核</strong>
              : <>{s.outcome} <span className={tone(s.ret)}>{pct(s.ret)}</span></>}</td>
        </tr>)}</tbody>
      </table> : <p className="co-empty" role="status">没有符合「{filter}」的股票。</p>}
    </div>
    {groups.待核.length > 0 && <p className="co-note">待核表示收盘资料不全，未计入「未晋级」。</p>}
    {!level && (r.more === null ? <p className="co-note">题材归因资料不全，暂不能确认新增涨停数量。</p>
      : r.more.length > 0 && <p>题材新增（不计入原名单）　{r.more.map(s => s.name + " " + s.code).join("、")}</p>)}
    <p className="co-note">按股票代码与下一交易日的定稿天梯核对。盘中涨跌幅来自留存报价，— 表示缺少读数或不适用。涨跌幅不代表可成交收益。</p>
  </section>;
}

function Freeze({ day, group, quiet }: { day: string; group: Group; quiet: boolean }) {
  const client = useQueryClient();
  const [criterion, choose] = useState<Criterion>("original");
  const [reason, write, clear] = useDraft("cohort:" + day + ":" + group.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const noteId = useId();
  const freeze = async () => {
    if (!reason.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const item = await callBackend<Frozen>(endpoint, { method: "POST", body: JSON.stringify({
        action: "freeze", date: day, id: group.id, name: group.name, codes: group.definition, tags: group.tags, criterion, reason: reason.trim(),
      }) });
      clear();
      const queryKey = ["shortline_cohorts", day];
      await client.cancelQueries({ queryKey });
      client.setQueryData<Cohorts>(queryKey, data => data && ({ ...data, items: [...data.items.filter(g => g.id !== item.id), item] }));
      void client.invalidateQueries({ queryKey: ["shortline_cohorts"], refetchType: "none" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败，请重试。");
    } finally {
      setBusy(false);
    }
  };
  return <form className="co-write" onSubmit={e => { e.preventDefault(); void freeze(); }}>
    <div className="co-line">
      <h3>记录观察</h3>
      <div className="co-filters" role="group" aria-label="观察重点">
        {(Object.keys(criteria) as Criterion[]).filter(k => k !== "expansion" || !group.id.startsWith("level:")).map(k =>
          <button type="button" key={k} disabled={busy} aria-pressed={criterion === k} onClick={() => choose(k)}>{criteria[k]}</button>)}
      </div>
    </div>
    <label className="co-label">观察理由
      <textarea rows={2} maxLength={400} required disabled={busy} value={reason} onChange={e => write(e.target.value)}
        placeholder="例如，想核对今天的首板股中，有几只次日继续涨停。" />
    </label>
    <div className="co-line co-save">
      <p id={noteId} className="co-note">保存后名单和理由锁定，不能修改。<br />下一交易日北京时间 09:15 前保存算事前记录，09:15 起算事后补记。</p>
      <button type="submit" className={quiet ? "co-button co-quiet" : "co-button"} aria-describedby={noteId} disabled={busy || !reason.trim()}>{busy ? "保存中…" : "保存名单和理由"}</button>
    </div>
    {error && <p role="alert" className="text-warn">{error}</p>}
  </form>;
}

function GroupReview({ day, group, saved, revealInitially }: { day: string; group: Group; saved?: Frozen; revealInitially: boolean }) {
  const [reveal, show] = useState(revealInitially);
  // 自建题材在保存前没有可供服务端核对的名单。普通题材和板位可按定稿名单直接查。
  const canCompare = !group.definition || !!saved;
  // 下一交易日收了盘才有结果可看：这时「查看」是主按钮；还没收盘时先做的是记下名单
  const due = useTradingDayStore(s => day < (latestClosedDay(effectiveCalendar(s)) ?? "9999"));
  const level = group.id.startsWith("level:");
  const query = useQuery({
    queryKey: ["shortline_cohorts", day, group.id, saved?.written ?? ""],
    enabled: canCompare && reveal, retry: false,
    queryFn: ({ signal }) => callBackend<Cohorts>(endpoint + "?" + new URLSearchParams({ date: day, id: group.id, ...(group.tags && { tags: group.tags.join("+") }) }), { signal }),
  });
  const result = query.data?.result;
  const regionId = useId();
  if (!group.members.length) return <p className="co-empty">这组股票在复盘日的定稿天梯中没有涨停记录，请换个题材或板位。</p>;
  return <>
    <div className="co-line co-actions">
      <p>{saved ? <span role="status" className="co-saved"><CheckCircle2 size={15} aria-hidden />已保存 · {criteria[saved.criterion]}</span>
        : canCompare ? due ? "下一交易日已经收盘，可以直接看结果，不用先保存。" : "下一交易日收盘后，来这里看谁接着涨停。" : "自建题材请先保存名单和理由，再核对次日结果。"}</p>
      <Link className="co-retry" to="/watch/personal" state={{watchDraft:{name:group.name,origin:day+" 复盘名单",
        stocks:group.members.map(({code,name})=>({code,name}))}}}>带到专属盯盘 <ArrowRight size={14} aria-hidden /></Link>
      {canCompare && <button type="button" className={due ? "co-button" : "co-button co-quiet"} aria-expanded={reveal} aria-controls={regionId} onClick={() => show(!reveal)}>
        {reveal ? "收起次日结果" : <>查看次日结果 <ArrowRight size={14} aria-hidden /></>}
      </button>}
    </div>
    {saved && <div className="co-record"><small>{beijingText(saved.written, "datetime")} 记录 · 北京时间</small><p>{saved.reason}</p></div>}
    <div id={regionId} hidden={!reveal}>
      {reveal && (query.isPending ? <p role="status">正在核对下一交易日的收盘名单…</p>
        : query.isError ? <p role="alert">{query.error.message} <button type="button" className="co-retry" onClick={() => void query.refetch()}>重试</button></p>
          : result ? <CohortResult result={result} criterion={saved?.criterion ?? "original"} level={level} />
            : <div className="co-pending" role="status"><Clock3 size={17} aria-hidden />
              <div><b>等待下一交易日的定稿天梯</b><p>收盘后取得相邻交易日的定稿数据才能确认晋级。暂未取到时会保留原名单。</p></div>
              <button type="button" className="co-retry" disabled={query.isFetching} onClick={() => void query.refetch()}>{query.isFetching ? "核对中…" : "重新核对"}</button>
            </div>)}
    </div>
    <div hidden={reveal && !!result}>
      <div className="co-roster" role="region" aria-label="复盘日涨停股" tabIndex={0}>
        {group.members.map(s => <span key={s.code}>{s.name} <small>{s.code}</small> <b>{s.boards} 板</b></span>)}
      </div>
      {saved ? <p className="co-note">名单和理由已锁定。次日结果会标明事前记录或事后补记，以下一交易日北京时间 09:15 为界。</p>
        : <Freeze day={day} group={group} quiet={canCompare && due} />}
    </div>
  </>;
}

interface ReviewProps extends Props {
  back?: () => void;
  prior: (date: string, id: string, from: string) => void;
}
export function ReviewGroups({ day, initial, custom, back, prior }: ReviewProps) {
  const [id, choose] = useState(initial ?? "");
  const q = useQuery({
    queryKey: ["shortline_cohorts", day], retry: false,
    queryFn: ({ signal }) => callBackend<Cohorts>(endpoint + "?" + new URLSearchParams({ date: day }), { signal }),
  });
  const data = q.data;
  const items = data?.items ?? [];
  const groups = data?.groups ?? [];
  const choices = new Map<string, Group>();
  if (custom && data?.available) {
    const codes = new Set(custom.definition ?? custom.members.map(s => s.code));
    const members = groups.filter(g => g.id.startsWith("level:")).flatMap(g => g.members).filter(s => codes.has(s.code));
    choices.set(custom.id, { ...custom, members });
  }
  for (const group of [...items, ...groups]) if (!choices.has(group.id)) choices.set(group.id, group);
  const activeId = id || choices.keys().next().value || "";
  const saved = items.find(g => g.id === activeId);
  const group = saved ?? choices.get(activeId);
  const sets = [
    { title: "已保存", entries: items },
    { title: "自建题材", entries: [] as Group[] },
    { title: "连板梯队", entries: [] as Group[] },
    { title: "题材", entries: [] as Group[] },
  ] as const;
  const locked = new Set(items.map(x => x.id));
  for (const g of choices.values()) if (!locked.has(g.id)) {
    const section = g.definition ? sets[1] : g.id.startsWith("level:") ? sets[2] : sets[3];
    section.entries.push(g);
  }
  return <div className="co-body">
    {back && <button type="button" className="co-retry" onClick={back}><ArrowLeft size={14} aria-hidden />返回原复盘日</button>}
    {q.isPending ? <p role="status">正在读取 {day} 的定稿名单…</p>
      : q.isError ? <p role="alert">{q.error.message} <button type="button" className="co-retry" onClick={() => void q.refetch()}>重试</button></p>
        : <>
          {!back && data?.previous && data.prior.length > 0 && <div className="co-line co-prior">
            <span>核对 {data.previous} 的记录</span>
            {data.prior.map(p => <button type="button" className="co-retry" key={p.id} onClick={() => prior(data.previous!, p.id, activeId)}>{p.name} →</button>)}
          </div>}
          <div className="co-line co-pick">
            <span>复盘日 <b>{day}</b></span>
            {choices.size > 0 && <label>题材或板位
              <select aria-label="观察题材或板位" value={group?.id ?? ""} onChange={e => choose(e.target.value)}>
                {!group && <option value="" disabled>请选择其他分组</option>}
                {sets.map(set => set.entries.length > 0 && <optgroup key={set.title} label={set.title}>
                  {set.entries.map(x => <option key={x.id} value={x.id}>{x.name} · {x.members.length} 只</option>)}
                </optgroup>)}
              </select>
            </label>}
            {group && <strong>涨停 {group.members.length} 只</strong>}
          </div>
          {group ? <GroupReview key={group.id} day={day} group={group} saved={saved} revealInitially={!!back && activeId === initial} />
            : !data?.available ? <div className="co-pending" role="status">
              <Clock3 size={17} aria-hidden /><div><b>等待复盘日的定稿天梯</b><p>当日名单尚未定稿或暂未取到。数据齐备后即可查看和保存。</p></div>
              <button type="button" className="co-retry" disabled={q.isFetching} onClick={() => void q.refetch()}>重新读取</button>
            </div> : <p className="co-empty">{choices.size ? "该组没有定稿的涨停名单，请选择其他题材或板位。" : "这一天没有可跟踪的涨停名单。"}</p>}
        </>}
  </div>;
}

function ObservationDialog({ day, initial, custom, close }: Props & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [older, setOlder] = useState<{ day: string; id: string } | null>(null);
  const from = useRef(initial);
  const title = useId();
  // 在 React 移除弹窗节点前调用 close，让浏览器将键盘焦点还给打开它的按钮。
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog ref={ref} className="co-dialog" data-overlay-open onCancel={close} aria-labelledby={title}
    onClick={e => e.stopPropagation()}>
    <header className="co-heading">
      <div><h2 id={title}><ListChecks size={19} aria-hidden />涨停次日跟踪</h2>
        <p>按题材或板位查看复盘日的涨停股，下一交易日收盘后核对谁继续涨停。</p></div>
      <button type="button" className="co-close" onClick={close} aria-label="关闭"><X size={18} aria-hidden /></button>
    </header>
    <ReviewGroups key={older?.day ?? day} day={older?.day ?? day} initial={older?.id ?? from.current}
      custom={older ? undefined : custom} back={older ? () => setOlder(null) : undefined}
      prior={(day, id, previous) => { from.current = previous; setOlder({ day, id }); }} />
  </dialog>, document.fullscreenElement ?? document.body);
}

export function CohortButton(props: Props) {
  const [open, set] = useState(false);
  return <><button type="button" className="ob-open co-open" aria-haspopup="dialog"
    title="跟踪复盘日的涨停股，查看下一交易日的晋级结果" onClick={() => set(true)}>
    <ListChecks size={14} aria-hidden />涨停次日跟踪
  </button>
    {open && <ObservationDialog key={props.day} {...props} close={() => set(false)} />}</>;
}
