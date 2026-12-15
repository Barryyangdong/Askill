import { EvidenceTimeline } from "./EvidenceTimeline";
import { useState } from "react";
import { ExternalLink } from "lucide-react";
import type { DeskItem, StockReaction } from "../../../../../orchestrator/src/finance/contract/news.ts";
import { StockLink } from "@/components/StockLink";
import { cn } from "@/lib/utils";

const pctText = (p: number) => `${p > 0 ? "+" : ""}${p.toFixed(2)}%`;

/** 点名个股的盘面：此刻涨跌、是否涨停、消息后几分钟封板。全是程序算的已发生事实 */
export function StockChip({ s }: { s: StockReaction }) {
  return (
    <span className="inline-flex items-baseline gap-1 whitespace-nowrap">
      <StockLink code={s.code} name={s.name} />
      {s.pct !== null && <span className={cn("num", s.pct > 0 ? "text-up" : s.pct < 0 ? "text-down" : "text-3")}>{pctText(s.pct)}</span>}
      {s.limit_up && <span className="text-up">涨停{s.first_seal ? ` ${s.first_seal.slice(0, 5)}` : ""}</span>}
      {s.seal_after_min !== null && <span className="text-3">· 消息后 {s.seal_after_min} 分钟封板</span>}
    </span>
  );
}

/**
 * 一条快讯。题材标签写明是源站给的还是正文命中的（鼠标停在标签上看），点名个股带盘面。
 * 正文默认收起，点标题展开；原文链接单独放，不和展开抢点击。
 */
export function FlashItemRow({ it, fresh = false, onTheme,all }: { it: DeskItem;all?:DeskItem[]; fresh?: boolean; onTheme?: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [trace, setTrace] = useState(false);
  const extra = it.content && it.content !== it.title && !it.content.startsWith(it.title) ? it.content : it.content.slice(it.title.length).replace(/^[】，,。\s]+/, "");
  return (
    <li className="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-3 py-2.5">
      <span className="num pt-px text-caption text-3">
        {fresh && <span aria-label="新到" className="mr-1 inline-block h-1.5 w-1.5 -translate-y-px rounded-full bg-accent align-middle" />}
        {it.time.slice(11, 16)}
      </span>
      <div className="min-w-0">
        <button type="button" onClick={() => extra && setOpen((v) => !v)} aria-expanded={extra ? open : undefined}
          className={cn("block text-left text-body", it.important ? "font-semibold text-1" : "text-1", extra ? "cursor-pointer" : "cursor-default")}>
          {it.title}
        </button>
        {open && extra && <p className="mt-1 text-caption leading-relaxed text-2">{extra}</p>}
        <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-caption text-3">
          {it.themes.map((t) => (
            <button key={t.name} type="button" title={t.via === "源站" ? "源站给的主题" : "正文里出现这个题材名"} onClick={() => onTheme?.(t.name)}
              className={cn("rounded-xs border px-1.5 leading-5", (t.limit_up ?? 0) > 0 ? "border-up/40 text-up" : "border-line-strong text-2 hover:text-1")}>
              {t.name}{(t.limit_up ?? 0) > 0 && <span className="num ml-1">{t.limit_up} 家涨停</span>}
            </button>
          ))}
          {it.stocks.map((s) => <StockChip key={s.code} s={s} />)}
          <span className="whitespace-nowrap">{it.source}{it.also.length > 0 && ` · 另有 ${it.also.join("、")}`}</span>
          <button className="link" aria-expanded={trace} onClick={()=>setTrace(!trace)}>{trace?"收起时间线":"追踪依据"}{it.revision_count?` · 修订 ${it.revision_count} 次`:""}</button>
          {/^https?:\/\//i.test(it.url) && (
            <a href={it.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 whitespace-nowrap hover:text-1">
              原文<ExternalLink className="h-3 w-3" strokeWidth={1.75} />
            </a>
          )}
        </div>
        {trace&&<EvidenceTimeline item={it} items={all??[it]}/>}
      </div>
    </li>
  );
}
