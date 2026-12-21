import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { beijingText } from "../../../core/lib/beijingTime.ts";
import { backend } from "../lib/backend";
import { isRealDay } from "../lib/holdings";
import { digestStage, stripCites } from "../shortline/reviewDigest";
import type { ReviewResult, ReviewStage } from "../shortline/viewTypes";

// 与日复盘的 SHARED_SECTIONS 一致。汇总段含自选和个人验证，不能拿来做市场背景。
const MARKET = new Map([
  ["cycle", "情绪周期"], ["mainline", "主线"], ["leader", "龙头与空间"], ["capital", "资金"],
]);
const PRIVATE = /自选|交易日志|交易记录|我的(?:持仓|交易|盈亏)|watch_(?:quiet|unknown)/i;
type Paragraph = { title: string; headline: string; sources: { id: string; line: string }[] };
export type Excerpt =
  | { state: "empty" | "unverified" | "failed" }
  | { state: "ready"; generated: string; paragraphs: Paragraph[] };

function verifiedParagraph(stage: ReviewStage): Paragraph | null {
  const title = MARKET.get(stage.id);
  if (!title || stage.status !== "done" || !stage.text || PRIVATE.test(stage.text)) return null;
  const { audit, cited, unknown_cites } = stage;
  if (!audit || ![audit.bound, audit.derived, audit.total].every(n => Number.isSafeInteger(n) && n >= 0)
    || audit.total !== audit.bound + audit.derived || audit.loose !== 0
    || !Array.isArray(audit.bad_math) || audit.bad_math.length) return null;
  if (!Array.isArray(unknown_cites) || unknown_cites.length || !Array.isArray(cited) || !cited.length
    || !Number.isSafeInteger(stage.evidence_count) || stage.evidence_count < cited.length) return null;

  // 复盘保存依据有条数上限。原段出现的每个编号都要有可展开的原行。
  const ids = new Set(stage.text.match(/ev-[0-9a-f]{6,}/g));
  if (ids.size !== cited.length) return null;
  const sources: Paragraph["sources"] = [];
  for (const source of cited) {
    if (!source || !ids.delete(source.id) || typeof source.line !== "string" || PRIVATE.test(source.line)) return null;
    if (source.line.match(/ev-[0-9a-f]{6,}/g)?.some(id => id !== source.id)) return null;
    const line = source.line.replace("[" + source.id + "]", "").trim();
    if (!line) return null;
    sources.push({ id: source.id, line });
  }
  const headline = stripCites(digestStage(stage.text).headline);
  return headline ? { title, headline, sources } : null;
}

/** 只读本机按完成时间倒排的档案。只把市场摘要和原行留在组件内，不缓存整份复盘。 */
export async function readMarketReviewExcerpt(date: string, signal: AbortSignal): Promise<Excerpt> {
  if (!isRealDay(date)) return { state: "failed" };
  signal.throwIfAborted();
  const view = await backend.shortlineView<ReviewResult>("shortline_review", { date }, signal);
  signal.throwIfAborted();
  if (view.date !== date || !Array.isArray(view.versions)) return { state: "failed" };
  const versions = view.versions.filter(v => v.date === date);
  if (!versions.length) return { state: "empty" };
  for (const v of versions) {
    if (v.imported || v.settled !== true || !Array.isArray(v.data_changes) || v.data_changes.length) continue;
    const generated = beijingText(v.finished_at);
    if (!generated || generated.slice(0, 10) < date || !Array.isArray(v.sections)) continue;
    const paragraphs = v.sections.map(verifiedParagraph).filter((p): p is Paragraph => p !== null);
    if (paragraphs.length) return { state: "ready", generated, paragraphs };
  }
  return { state: "unverified" };
}

export function MarketReviewBody({ date, result }: { date: string; result: Excerpt | null }) {
  if (!result) return <p>正在读取 {date} 的复盘档案…</p>;
  if (result.state === "empty") return <p>本机没有 {date} 的 AI 复盘档案。这里仅查看已有复盘，不会自动生成。</p>;
  if (result.state === "unverified") return (
    <p>{date} 的档案中没有可展示的市场段落。这里只摘录已定稿、数据未见更新且数字与引用核对通过的内容。</p>
  );
  if (result.state !== "ready") return <p>暂时无法读取 {date} 的复盘档案，请收起后重试。</p>;
  return (
    <>
      <p>来源于「情绪复盘 · AI 复盘」中最近通过核对的市场段落。{date} 收盘数据已定稿，档案于 {result.generated}（北京时间）生成。</p>
      <ul className="my-2 divide-y divide-border/60">
        {result.paragraphs.map(p => (
          <li key={p.title} className="py-2">
            <p className="text-foreground"><strong className="mr-2 font-medium">{p.title}</strong>{p.headline}</p>
            <details className="mt-1">
              <summary className="cursor-pointer text-primary">查看本段 {p.sources.length} 条依据</summary>
              <ul className="mt-1 space-y-1">
                {p.sources.map(s => <li key={s.id}><code className="mr-2 text-micro">{s.id}</code>{s.line}</li>)}
              </ul>
            </details>
          </li>
        ))}
      </ul>
      <p>仅供事后对照，生成时间可能晚于入场。核对数字和引用不能保证解读正确。查看时不会调用 AI 或发送个人交易。</p>
    </>
  );
}

function ExcerptToggle({ date }: { date: string }) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<Excerpt | null>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readMarketReviewExcerpt(date, signal).then(
      value => { if (!signal.aborted) setResult(value); },
      () => { if (!signal.aborted) setResult({ state: "failed" }); },
    );
    return () => controller.abort();
  }, [date, open]);

  return (
    <div className="mt-2 min-w-0 text-xs leading-relaxed">
      <button type="button" aria-expanded={open} onClick={() => { setResult(null); setOpen(!open); }}
        className="inline-flex items-center gap-1 rounded py-1.5 font-medium text-primary hover:underline">
        <ChevronDown aria-hidden="true" size={14} className={open ? "rotate-180" : ""} />
        {open ? "收起" : "查看"}前一交易日 AI 市场复盘
      </button>
      {open && (
        <div role="status" className="mt-1 break-words rounded-lg border border-border bg-muted/30 p-3 text-muted-foreground">
          <MarketReviewBody date={date} result={result} />
        </div>
      )}
    </div>
  );
}

export function MarketReviewExcerpt({ date }: { date: string }) {
  // 按日期重新挂载，切换轮次后不沿用前一份内容或展开状态。
  return isRealDay(date) ? <ExcerptToggle key={date} date={date} /> : null;
}
