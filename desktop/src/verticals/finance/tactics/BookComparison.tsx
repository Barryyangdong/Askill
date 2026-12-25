/** 多模式持续验证：两套个人模式各记一本模拟账，按共同交易日逐日对照，找出从哪一天、哪一笔开始不同。只读，不改原账。 */
import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronDown, Columns2, Copy } from "lucide-react";

import { Button } from "@/components/ui/Button";
import { storageGet, storageSet } from "@/lib/storage";
import { fmtPct, tacticsApi, type BookComparedRow, type ModeBooksComparison, type ModeVersion, type ModeView } from "@/lib/tactics";
import { MODE_FOOTNOTE } from "./modeModel";
import { percentage } from "./allocation";
import { splitRuleText } from "./RuleFlow";
import "./bookComparison.css";

type OpenBook = (mode: ModeView, day?: string) => void;

function Evidence({ row, plan }: { row: BookComparedRow; plan: boolean }) {
  return <div className="bc-entry" data-diff={row.different}>
    <strong>{row.name}<small>{row.code}</small></strong>
    {[row.left, row.right].map((detail, i) =>
      <span key={i}><b>{i ? "B" : "A"}</b>{detail || (plan ? "未列为候选" : "无对应买卖或跳过记录")}</span>)}
  </div>;
}

function EvidenceList({ rows, plan = false }: { rows: BookComparedRow[] | null; plan?: boolean }) {
  const [filter, setFilter] = useState("全部");
  const selected = (row: BookComparedRow, label: string) => label === "仅 A" ? !row.right : label === "仅 B" ? !row.left
    : label === "共同" ? row.left && row.right : label === "只看不同" ? row.different : true;
  if (!rows) return <p className="text-warn">{plan ? "至少一边缺少当日完整计划，无法核对候选。" : "至少一边缺少当日完整流水，无法核对成交。"}</p>;
  if (!rows.length) return <p>{plan ? "这天收盘后，两套模式都没有候选。" : "两边当天都没有模拟买卖或未成交记录。"}</p>;
  const visible = rows.filter(r => selected(r, filter));
  const options = plan ? ["全部", "共同", "仅 A", "仅 B"] : ["全部", "只看不同"];
  return <>
    <div className="bc-filters" role="group" aria-label={plan ? "筛选次日候选" : "筛选当日流水"}>
      {options.map(label => {
        const count = rows.filter(r => selected(r, label)).length;
        return <button type="button" key={label} aria-pressed={filter === label} onClick={() => setFilter(label)}>{label} {count}</button>;
      })}
    </div>
    {visible.length ? <div className="bc-list">{visible.map(row => <Evidence key={row.code} row={row} plan={plan} />)}</div>
      : <p>没有符合筛选的记录。</p>}
  </>;
}

// 名额这一行同时包含三种限制。两边都有结构化参数时拆开，只展示真正不同的项。
function bookRules(version: ModeVersion, structured: boolean) {
  const params = new Map<string, string>();
  const spec = version.spec;
  if (structured) {
    params.set("持股名额", "最多 " + spec.max_holdings + " 只");
    params.set("同题材上限", spec.max_per_theme == null ? "不限" : "最多 " + spec.max_per_theme + " 只");
    params.set("单只仓位上限", percentage(spec.max_per_stock));
    params.set("单次买入上限", spec.max_turnover_pct == null ? "不限制成交额占比" : "前日成交额的 " + spec.max_turnover_pct + "%");
    params.set("每天候选上限", spec.pick_cap + " 只");
    params.set("取票顺序", spec.take_order === "by_order" ? "按战法顺序" : "战法间轮流取票");
  }
  const lines = version.rules?.length ? version.rules : (version.rules_text ?? []).map(splitRuleText);
  for (const { section, text } of lines) {
    if (structured && ["名额", "候选", "流动性"].includes(section)) continue;
    const key = section || "其他规则";
    params.set(key, [params.get(key), text].filter(Boolean).join("、"));
  }
  if (structured && !spec.tiers?.length && !params.has("仓位档位")) params.set("仓位档位", "固定 " + percentage(spec.default_tier));
  return params;
}

function RuleChanges({ data, modes }: { data: ModeBooksComparison; modes: [ModeView, ModeView] }) {
  const a = modes[0].versions.find(v => v.version === data.left.version);
  const b = modes[1].versions.find(v => v.version === data.right.version);
  if (!a || !b) return <p className="bc-warn">缺少{[!a && " A v" + data.left.version, !b && " B v" + data.right.version].filter(Boolean).join("、")} 的规则存档，无法核对参数。</p>;
  const structured = [a, b].every(v => v.spec && v.spec.max_per_theme !== undefined && v.spec.take_order &&
    [v.spec.max_holdings, v.spec.max_per_stock, v.spec.pick_cap, v.spec.default_tier].every(Number.isFinite));
  const left = bookRules(a, structured), right = bookRules(b, structured);
  if (!left.size || !right.size) return <p className="bc-warn">账本版本未留存完整规则，无法核对参数。</p>;
  const complete = [a, b].every(v => v.rules?.length || v.rules_text?.length);
  const keys = [...new Set([...left.keys(), ...right.keys()])].filter(k =>
    (complete || (left.has(k) && right.has(k))) && left.get(k) !== right.get(k));
  const priority = (k: string) => k.startsWith("战法") ? 2 : k.startsWith("风控") || k === "开仓判定" ? 1 : 0;
  keys.sort((x, y) => priority(x) - priority(y));
  const equal = [a, b].some(v => v.spec?.strategies?.some(s => s.enabled && s.lot === "equal"));
  return <section className="bc-rules">
    <strong>账本规则 · A v{a.version} 与 B v{b.version}</strong>
    {!complete && <p className="text-warn">部分规则文字未留存，仅列出可核对的参数。</p>}
    {keys.length ? <div className="bc-list">{keys.map(key => <div className="bc-entry" key={key}>
      <strong>{key}</strong>
      <span><b>A</b>{left.get(key) ?? "无对应记录"}</span><span><b>B</b>{right.get(key) ?? "无对应记录"}</span>
    </div>)}</div> : <p>可核对的规则文字和上限参数未见差异。</p>}
    {keys.includes("同题材上限") && <small>缺少题材数据的交易日，同题材上限不生效。</small>}
    {equal && keys.includes("持股名额") && <p className="bc-warn">有战法按名额等分。单只预算按当天仓位上限除以持股名额计算，改名额也会改变单只预算。</p>}
  </section>;
}

function DayCounts({ rows, label }: { rows: BookComparedRow[] | null; label: string }) {
  if (!rows) return <p>{label} · 缺少完整记录</p>;
  const both = rows.filter(r => r.left != null && r.right != null);
  return <div className="bc-day num"><strong>{label}</strong>
    <span>仅 A {rows.filter(r => r.right == null).length} 只</span>
    <span>仅 B {rows.filter(r => r.left == null).length} 只</span>
    <span>共同 {both.length} 只</span>
    {both.length > 0 && <span>其中 {both.filter(r => r.different).length} 只处理不同</span>}
  </div>;
}

export function BookResult({ data, modes, onDate, onOpen }: {
  data: ModeBooksComparison; modes: [ModeView, ModeView]; onDate: (date: string) => void; onOpen: OpenBook;
}) {
  const sides = [data.left, data.right];
  const first = data.first;
  return <>
    <div className="bc-period num">
      <span>{data.start} 至 {data.date} · {data.count} 个交易日</span>
      <label>截至 <select aria-label="对照交易日" value={data.date} onChange={e => onDate(e.target.value)}>
        {[...data.dates].reverse().map(d => <option key={d} value={d}>{d}{d === data.dates.at(-1) ? " · 最新共同日" : ""}</option>)}
      </select></label>
    </div>
    <div className="bc-pair">
      {modes.map((m, i) => {
        const s = sides[i]!;
        return <div key={m.id} className="bc-metric">
          <strong><b>{i ? "B" : "A"}</b>{m.versions.find(v => v.version === s.version)?.name ?? m.name} · v{s.version}</strong>
          {s.version !== m.version && <span className="text-warn">当前规则已是 v{m.version}，账本待更新</span>}
          <dl className="num">
            <div><dt>区间收益</dt><dd>{fmtPct(s.metrics?.gain, 2, true)}</dd></div>
            <div><dt>最大回撤</dt><dd>{fmtPct(s.metrics ? -s.metrics.drawdown : null)}</dd></div>
          </dl>
          <small>{m.book?.enabled ? "记账中" : "已停用"} · 记至 {s.asOf}</small>
          <small>{s.source}</small>
          {m.book?.pending && <p className="text-warn">{m.book.pending}</p>}
          {m.book?.error && <p className="text-warn">{m.book.error}</p>}
          <button type="button" className="bc-link" onClick={() => onOpen(m, data.date)}>查看 {i ? "B" : "A"} 原账 <ArrowRight size={13} /></button>
        </div>;
      })}
    </div>
    {!!data.warnings.length && <ul className="bc-warn">{data.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
    <RuleChanges data={data} modes={modes} />
    <div className="bc-counts num">
      <span>流水不同 <strong>{data.comparedTrades ? data.changes.filter(d => d.trades).length + " / " + data.comparedTrades + " 天" : "缺记录"}</strong></span>
      <span>候选不同 <strong>{data.comparedPlans ? data.changes.filter(d => d.candidates).length + " / " + data.comparedPlans + " 天" : "缺记录"}</strong></span>
    </div>
    {first ? <div className="bc-first">
      <div className="bc-period"><strong>区间内可核对的首处分歧</strong>
        {first.date === data.date ? <small>{first.date} · {first.scope}</small> :
          <button type="button" className="bc-link" onClick={() => onDate(first.date)}>{first.date} · {first.scope} <ArrowRight size={13}/></button>}</div>
      <Evidence row={first.row} plan={first.scope === "收盘后候选"} />
      {data.changes.length > 1 && <details className="bc-days">
        <summary>查看 {data.changes.length} 个分歧日</summary>
        <p>按股票代码计数。点日期可将对照区间移到该日为止。</p>
        <div className="bc-list">{[...data.changes].reverse().map(d =>
          <button key={d.date} type="button" onClick={() => onDate(d.date)}>
            <strong>{d.date}</strong><span>流水 {d.trades == null ? "缺记录" : d.trades + " 只"}</span>
            <span>候选 {d.candidates == null ? "缺记录" : d.candidates + " 只"}</span><ArrowRight size={13}/>
          </button>)}</div>
      </details>}
    </div> : (data.comparedTrades > 0 || data.comparedPlans > 0) && <p>区间内可核对的流水和候选未发现差异。</p>}
    <h4>{data.date} · 当日对照</h4>
    {data.trades && data.candidates && !data.trades.some(r => r.different) && !data.candidates.some(r => r.different) &&
      <p>当天的模拟流水和候选没有新增差异。</p>}
    <DayCounts rows={data.trades} label="当日模拟流水" />
    <DayCounts rows={data.candidates} label="收盘后候选" />
    <h4>上一交易日共同入选，{data.date} 都成交了吗？</h4>
    <p>{data.prior.note}</p>
    {data.prior.rows && (data.prior.rows.length ? <div className="bc-list">{data.prior.rows.map(row =>
      <Evidence key={row.code} row={row} plan={false} />)}</div> : <p>两套模式上日没有共同候选。</p>)}
    <h4>{data.date} 当日模拟流水</h4>
    <EvidenceList rows={data.trades} />
    <h4>{data.date} 收盘后 · 下一交易日候选</h4>
    <div className="bc-pair">{sides.map((s, i) => <div key={i}>
      <span><b>{i ? "B" : "A"}</b>{s.reason ?? "开仓原因未留存"}</span>
      {!!s.screening.length && <details><summary>查看筛选记录</summary>{s.screening.map((reason, j) => <p key={j}>{reason}</p>)}</details>}
    </div>)}</div>
    <EvidenceList rows={data.candidates} plan />
    <details className="bc-method">
      <summary>对照口径与数据来源</summary>
      <p>两边各自从 {data.left.start} 和 {data.right.start} 开始记账。区间收益以首日开始前的模拟权益为基准，最大回撤按区间内的逐日权益重新计算。</p>
      <p>按股票代码合并同日记录。先查当日模拟流水，再查收盘后候选，依次找出买卖、成交数量和价格、未成交原因、候选顺序、计划金额或战法等记录的首个不同点。当天收盘后出现的候选不解释当天成交。</p>
      <p>使用现行模拟账。调整规则、补齐行情后可能重算，当时留存的计划可在原账中核对。候选包含顺延记录，具体执行仍受模式规则限制。</p>
    </details>
    <small>程序按个人规则模拟，不涉及真实下单。{MODE_FOOTNOTE}。</small>
  </>;
}

// 只记用户主动选择的两本账和窗口。回看日期不保存，下次打开自动核对最新共同交易日。
const pairPreference = "askill-mode-book-pair";
function preferredPair(books: ModeView[], current: ModeView) {
  try {
    const saved = JSON.parse(storageGet(pairPreference) ?? "null");
    const ids = saved?.pair;
    if (Array.isArray(ids) && ids.length === 2 && ids[0] !== ids[1] &&
        ids.every(id => books.some(m => m.id === id)) &&
        (ids.includes(current.id) || saved.from === current.id || !books.some(m => m.id === current.id))) {
      return { pair: ids as string[], limit: [5,20,60,250].includes(saved.limit) ? Number(saved.limit) : 20 };
    }
  } catch { /* 本地偏好不可用时从当前模式开始 */ }
  return { pair: [current.id, ""], limit: 20 };
}

function PairView({ books, current, onOpen }: { books: ModeView[]; current: ModeView; onOpen: OpenBook }) {
  const [{pair, limit}, setPreference] = useState(() => preferredPair(books, current));
  function remember(pair: string[], limit: number) {
    setPreference({pair, limit});
    storageSet(pairPreference, JSON.stringify({from:current.id, pair, limit}));
  }
  const [date, setDate] = useState("");
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: ModeBooksComparison; error?: string }>();
  const left = books.find(m => m.id === pair[0]) ?? books[0]!;
  const right = books.find(m => m.id === pair[1] && m.id !== left.id) ?? books.find(m => m.id !== left.id)!;
  const sides: [ModeView, ModeView] = [left, right];
  const key = JSON.stringify([sides.map(m => [m.id, m.book?.mode_version, m.book?.updated_at, m.book?.as_of, m.book?.updating]), limit, date, retry]);
  const shown = result?.key === key ? result : null;
  const waiting = sides.some(m => m.book?.updating);
  useEffect(() => {
    if (waiting) return;
    const ctl = new AbortController();
    tacticsApi.modeBooksCompare(left.id, right.id, limit, date || undefined, ctl.signal)
      .then(data => { if (!ctl.signal.aborted) setResult({ key, data }); })
      .catch(e => { if (!ctl.signal.aborted) setResult({ key, error: e instanceof Error ? e.message : "对照没有读到" }); });
    return () => ctl.abort();
  }, [key, waiting, left.id, right.id, limit, date]);
  return <>
    <div className="bc-pair">
      {sides.map((m, i) => <label key={i}><b>{i ? "B" : "A"}</b>个人模式
        <select value={m.id} onChange={e => {
          const next = [left.id, right.id];
          if (next[1 - i] === e.target.value) next.reverse();
          else next[i] = e.target.value;
          remember(next, limit); setDate("");
        }}>
          {books.map(b => <option value={b.id} key={b.id}>{b.name}{b.book?.enabled ? "" : " · 已停用"}</option>)}
        </select>
      </label>)}
    </div>
    <div className="bc-filters" role="group" aria-label="对照区间">
      {[5, 20, 60, 250].map(n => <button type="button" key={n} aria-pressed={limit === n}
        onClick={() => remember([left.id, right.id], n)}>{n === 250 ? "全部留存" : "近 " + n + " 日"}</button>)}
      {date && <button type="button" className="bc-link" onClick={() => setDate("")}>回到最新</button>}
    </div>
    {waiting ? <p role="status">模拟账本正在更新，完成后自动对照…</p> :
      shown?.error ? <p role="alert">{shown.error} <button type="button" className="bc-link" onClick={() => setRetry(n => n + 1)}>重试</button></p>
      : shown?.data ? <BookResult key={key} data={shown.data} modes={sides} onDate={setDate} onOpen={onOpen} />
      : <p role="status">正在核对两本账…</p>}
  </>;
}

export function BookComparison({ current, modes, open, toggle, hide, onOpen, copy }: {
  current: ModeView; modes: ModeView[]; open: boolean; toggle: () => void;
  hide: boolean; onOpen: OpenBook; copy?: (from: ModeView) => void;
}) {
  const books = modes.filter(m => m.book && !m.example).sort((a, b) => Number(b.book?.enabled) - Number(a.book?.enabled));
  const active = books.find(m => m.book?.enabled);
  const source = active ?? modes[0] ?? current;
  // 这一块排在自己的账本和次日计划后面。从别处的入口直接来看对照（地址里已经点开）时滚到它；在页面上点开不动
  const box = useRef<HTMLElement>(null);
  const arrivedOpen = useRef(open);
  useEffect(() => { if (arrivedOpen.current) box.current?.scrollIntoView?.({ block: "start" }); }, []);
  return <section className="bc-box" aria-label="多模式持续验证" ref={box}>
    <button type="button" className="bc-toggle" aria-expanded={open} onClick={toggle}>
      <Columns2 size={17} aria-hidden="true" /><span><strong>多模式持续验证</strong>
        <small>两套规则每天分开记账，差异从哪一笔开始？</small></span>
      <span><ChevronDown size={15} /></span>
    </button>
    {open && <div className="bc-body">
      {hide ? <p>隐私模式已隐藏模拟账本对照。</p>
        : books.length >= 2 ? <PairView books={books} current={current} onOpen={onOpen} />
        : <>
          <p>{active ? "保留现有账本，复制规则后只改一项，方便观察差异。" : "先为两套个人模式分别开启每日模拟。系统示例可复制，示例账本不参与对照。"}</p>
          <div className="bc-actions">
            {copy && <Button size="sm" variant="secondary" icon={<Copy/>} onClick={() => copy(source)}>{active ? "复制这套，改一条规则" : "复制到我的模式"}</Button>}
            {modes.filter(m => !m.book?.enabled).map(m => <button className="bc-link" key={m.id} type="button" onClick={() => onOpen(m)}>去「{m.name}」设置 →</button>)}
          </div>
          <p>保存后点模式名旁的「开始每日模拟」。两本账有共同交易日后，即可逐日核对。</p>
        </>}
    </div>}
  </section>;
}
