import { useState } from "react";
import { ArchiveLink } from "./MentorArchive";
import { mentorApi, type Example, type Lesson, type Method } from "@/lib/distillation";
const sub = "text-sm leading-6 text-muted-foreground";
const button = "inline-flex min-h-7 items-center rounded border border-line-strong px-3 py-1 text-body font-medium text-1 transition-colors hover:bg-layer disabled:opacity-50";

export function HistoricalScene({ lesson }: { lesson: Lesson }) {
  const { scene, market } = lesson;
  const pct = market?.pct;
  const week = market?.d5;
  const trend = (v: number) => v > 0 ? "上涨" : v < 0 ? "下跌" : "持平";
  const metric = (key: string) => scene?.metrics.find(m => m.key === key)?.value;
  const up = metric("up"), down = metric("dn"), median = metric("med");
  const nearUp = metric("zt"), nearDown = metric("dt"), premium = metric("premium");
  const ladder = ["ladder1", "ladder2", "ladder3", "ladder4"].map(metric);
  const groupFor = (key: string) => {
    if (["indexOpen", "indexHigh", "indexLow", "indexClose"].includes(key)) return "上证指数";
    if (/^ladder|^maxHeight$/.test(key)) return "接力梯队";
    if (["zt","dt","premium","premiumN","big_up","big_dn"].includes(key)) return "强弱反馈";
    return "市场广度";
  };
  return <section className="space-y-3" aria-label="还原收盘现场">
    <h3 className="font-semibold">当时能看到什么</h3>
    {pct != null && week != null && <p className="text-sm">当日上证{trend(pct)}，近五日累计{trend(week)}。</p>}
    {scene && <p className="text-xs text-muted-foreground">历史数据截至 {scene.asOf}</p>}
    {scene?.metrics.length ? <div className="grid items-start gap-3 md:grid-cols-3">
      {["上证指数","市场广度","强弱反馈","接力梯队"].map(group => {
        const metrics = scene.metrics.filter(m => groupFor(m.key) === group);
        if (!metrics.length) return null;
        return <article key={group} className="rounded bg-layer p-3">
          <h4 className="mb-2 font-semibold">{group}</h4>
          {group === "上证指数" && <dl className="grid grid-cols-2 gap-2 text-sm">{metrics.map(m =>
            <div key={m.key}><dt>{m.label}</dt><dd>{m.value}{m.unit}</dd></div>)}</dl>}
          {group === "市场广度" && <div className="space-y-1 text-sm">
            {up != null && down != null && <p>上涨 {up} 家，下跌 {down} 家。</p>}
            {median != null && <p>涨跌幅中位数 {median}%。</p>}
          </div>}
          {group === "强弱反馈" && <div className="space-y-1 text-sm">
            {nearUp != null && nearDown != null && <p>收盘近涨停 {nearUp} 家，近跌停 {nearDown} 家。</p>}
            {premium != null && <p>昨日近涨停组今日均值 {premium}%（样本 {metric("premiumN") ?? "未记载"}）。</p>}
          </div>}
          {group === "接力梯队" && ladder.every(n => n != null) && <div className="space-y-2">
            {ladder.map((n,i) => {
              const members = metrics.find(m => m.key === "ladder" + (i + 1))?.members;
              return <div key={i} className="space-y-1 text-xs"><div className="flex items-center gap-2">
              <span className="w-12">{["一板","二板","三板","四板以上"][i]}</span>
              <div aria-hidden="true" className="h-2 flex-1 overflow-hidden rounded-xs bg-selected">
                <div className="h-full bg-[hsl(var(--text-3))]" style={{width: (100 * n / Math.max(1,...ladder)) + "%"}}/>
              </div><span className="w-9 text-right tabular-nums">{n} 家</span>
              </div>
                {!!members?.length && <p className="text-xs text-muted-foreground">代表代码 · {members.join("、")}</p>}
              </div>;
            })}
            <p className="text-xs text-muted-foreground">按连续收盘近涨停估算</p>
          </div>}
          <details className="mt-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer text-2 hover:text-1">指标口径与来源</summary>
            <dl>{metrics.map(m => <div key={m.key} className="mt-2 border-t border-line pt-2">
              <dt className="font-semibold">{m.label} · {m.value}{m.unit}</dt><dd>{m.definition}</dd><dd>{m.source}</dd>
            </div>)}</dl>
          </details>
        </article>;
      })}
    </div> : <p className={sub}>市场情绪、连板和板块强弱缺少同期证据。</p>}
    <div className="rounded border-l-2 border-accent bg-layer p-3">
      <h4 className="text-sm font-medium">判断之前，先核对两件事</h4>
      <ol className="ml-5 mt-1 list-decimal space-y-1 text-sm">
        <li>{up != null && down != null && pct != null
          ? "上证指数的方向与多数个股一致吗？用上涨、下跌家数解释你看到的赚钱效应。"
          : "指数当日和近五日的方向是否一致？只凭指数还有哪些问题判断不了？"}</li>
        <li>{premium != null && median != null
          ? "昨日强势股今天的平均涨跌幅，与全样本的涨跌幅中位数相比如何？这种差异会改变你的新开仓条件吗？"
          : lesson.positionPct == null ? "原帖披露了哪些操作条件？要作出开仓判断，还需要什么证据？" : "现有仓位占用了多少空间？新增标的前，你还要看到哪条可核对的条件？"}</li>
      </ol>
    </div>
    {!!scene?.missing.length && <div className="rounded bg-layer p-3">
      <h4 className="text-sm font-medium">现有史料未覆盖</h4>
      <ul className="mt-1 space-y-1 text-sm">{scene.missing.map(x => <li key={x.label}>{x.label} · {x.reason}</li>)}</ul>
    </div>}
  </section>;
}

function ExampleReview({ example }: { example: Example }) {
  return <div className="space-y-2 rounded bg-layer p-3 text-sm">
    <strong>{example.date} · {example.role === "support" ? "支持案例" : "边界与反例"}</strong>
    <p>历史记录 · {example.reveal.summary}</p>
    <p>方法解读 · {example.note}</p>
    <details className={sub}>
      <summary>核对原始记录</summary>
      {example.reveal.sources.map((source, i) => <p key={i}>{source}</p>)}
      {example.reveal.sourcePosts?.map(p =>
        <p key={p.archivePath ?? p.url}>{/^https?:\/\//i.test(p.url) ? <a className="text-2 underline underline-offset-2 hover:text-1" href={p.url} target="_blank" rel="noreferrer">{p.title}</a> : p.title}
          <ArchiveLink path={p.archivePath}/></p>)}
    </details>
  </div>;
}

export function MethodExamples({ profileId, method, cases, onHint, practice }: {
  profileId: string; method: Method; cases: Lesson[]; onHint: (id: string) => void;
  practice?: (id: string) => void;
}) {
  const [example, setExample] = useState<Example>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function show(caseId: string) {
    setBusy(true); setError("");
    try {
      const result = await mentorApi.example(profileId, method.id, caseId);
      method.exampleIds.forEach(onHint); setExample(result);
    } catch (e) { setError(e instanceof Error ? e.message : "读取案例失败，请重试。"); }
    finally { setBusy(false); }
  }
  const linked = cases.filter(c => method.exampleIds.includes(c.id));
  if (!linked.length) return null;
  return <div className="space-y-2">
    {practice && <p className={sub}>先盲练可保留独立初答；直接看解读会将该方法的配对题标为已提示。</p>}
    {linked.map(c => <div key={c.id} className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
      <span className="mr-auto text-sm">{c.date} 收盘{c.hinted && " · 已看对照"}</span>
      {practice && <button className={button} onClick={() => practice(c.id)}>练习这个现场</button>}
      <button className={button} disabled={busy} onClick={() => void show(c.id)}>查看历史记录与方法解读</button>
    </div>)}
    {error && <p role="alert" className="text-body text-error">{error}</p>}
    {example && <ExampleReview example={example}/>}
  </div>;
}





