/**
 * 首板名单(东财连板数 = 1 的涨停股,按首封时间排)。移植自 Vibe AStock v2.0.0 的首板分析页。
 * 和 VA 的不同:每只票的「深入分析」不在表格里展开一段 AI 回答,而是把同一段问题放进右侧 AI 入口的输入框,
 * 用户看过再自己发(发出去用的是用户自己的 AI 额度);反包票单独标出来。
 */
import { AlertCircle, Flame, SquareTerminal } from "lucide-react";
import { useAiDraft } from "../../../core/ai/pageContext";
import { cn } from "@/lib/utils";
import { Caliber } from "./Caliber";
import { finite, hhmm, pctColor, safeArray, signed, yi } from "./format";
import type { FirstBoardResult, FirstBoardStock } from "./types";
import { useState } from "react";
import { useMarketSelection } from "@/components/MarketSelection";
import { StockLink } from "@/components/StockLink";
import { sectorName } from "./sectorName";

/** 问 AI 这只票为什么涨停:只给已发生的客观数据,约束照 VA 原样(不预测个股、不给参与倾向) */
export function firstBoardPrompt(date: string, s: FirstBoardStock): string {
  return `交易日(${date})A 股首板涨停股「${s.name}(${s.code})」的客观数据:\n` +
    `收盘价 ${finite(s.close) ?? "未知"} 元,当日涨幅 ${signed(s.ret)},首次封板时间 ${hhmm(s.first_seal)},` +
    `${s.broken_times === null ? "开板次数缺(用的候补来源没有这一列)" : `炸板 ${s.broken_times} 次`},成交额 ${yi(s.amount)},流通市值 ${yi(s.float_cap)},` +
    `所属行业 ${sectorName(s.sector) || "未知"},涨停原因题材:${s.reason || "(暂缺,需要自查)"}。\n\n` +
    "请深入分析这只股票在该交易日涨停的原因:\n" +
    "1. 查询该交易日及之前的新闻研报,结合题材串说明可能驱动;源站归因不是公司确认事实,不得用之后的新闻倒推当天原因;没有查到就直接说「新闻研报尚未核实」。\n" +
    "2. 材料只有单股数据,不能据此判定整个题材板块强度、阶段、扩散或持续性。缺少同日板块广度、梯队和历史对照时写「板块证据不足」,不要猜测情绪性一日游或产业趋势。\n" +
    "3. 按「已知事实」「尚未核实」「后续核验条件」三段,每段最多三条,全文约 300 字。首次封板 09:25 属于开盘集合竞价,不能称连续竞价中的早盘承接;炸板 0 次仅说明数据源未记录开板,不证明买盘强弱或持续性。流通市值只报原值,缺少横截面比较不能自定大中小盘。\n" +
    "后续核验条件只写需要补查的公开资料和可观察变化,不写交易动作、个股参与倾向、点位、仓位或价格预测。" +
    "个股层面只陈述已经发生的客观数据与事实;方向与强弱判断做到题材板块层面为止,且必须有这个题材板块整体的证据。不预测个股涨跌,不推荐任何标的,不构成投资建议。这是约束,不必在答案中复述。";
}

export function FirstBoardPanel({ fb, embedded, stockNotes }: { fb: FirstBoardResult; embedded?: boolean; stockNotes?: Map<string, string> }) {
  const draft = useAiDraft();
  const source = safeArray<FirstBoardStock>(fb.stocks);
  const selected = useMarketSelection();
  const [mode, setMode] = useState<"first" | "amount" | "broken">("first");
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState(false);
  const [all, setAll] = useState(false);
  const related = (s:FirstBoardStock) => selected?.stock ? selected.stock.code === s.code : !!selected?.related.has(s.code);
  const linked = selected?.stock || selected?.theme;
  const term = query.trim().toLowerCase();
  const stocks = selected ? source.filter(s=>(!only || !linked || related(s)) &&
    (!term || [s.code,s.name,s.reason,sectorName(s.sector)].some(text=>text?.toLowerCase().includes(term)))) : source;
  if (selected && mode === "amount") stocks.sort((a,b)=>(b.amount ?? -1)-(a.amount ?? -1));
  if (selected && mode === "broken") stocks.sort((a,b)=>(b.broken_times ?? -1)-(a.broken_times ?? -1));
  const peak = Math.max(1,...source.map(s=>s.amount ?? 0));
  return (
    <div className={embedded ? "min-w-0" : "glass p-4"}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {!embedded && <Flame className="h-4 w-4 text-3" />}
        <h3 className="text-sm font-semibold">首板明细</h3>
        <Caliber text={
          "「炸板」为数据源记录的当日开板次数；0 表示未记录开板，不证明买盘强弱或持续性。\n" +
          "没收盘时名单是取数时点仍涨停的股票，还会变；收盘后才是最终涨停名单。\n" +
          "名单按首次封板时间从早到晚排。\n" +
          "「反包」= 东财连板数是 1,但近几天涨停过（断板后又涨停）。\n" +
          "「行业」经常只有四个字 —— 是上游把名字截到四字，不是这里显示不全；怕猜错所以不替它补全称。"
        } />
        <span className="text-xs text-muted-foreground">
          涨停 {fb.total_limit_up ?? "—"} 家 · 首板 {fb.first_count ?? "—"} 家{fb.rebound_count === null ? "（反包判断不了：缺涨停统计）" : (fb.rebound_count ?? 0) > 0 && `（其中反包 ${fb.rebound_count}）`} · 客观公开榜单，非推荐 / 非预测
        </span>
      </div>
      {fb.reason_note && !selected && (
        <p className="mb-2 flex items-start gap-1.5 text-micro text-muted-foreground">
          <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" /> 涨停原因：{fb.reason_note}
        </p>
      )}
      {!fb.available ? (
        <p className="py-4 text-center text-sm text-muted-foreground">首板名单没取到：{fb.reason || "原因不明"}</p>
      ) : source.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">这一天没有首板涨停股</p>
      ) : (
        <>
        {selected && <div className="rd-first-tools">
          <input type="search" aria-label="筛选首板" placeholder="名称、代码、涨停原因" value={query} onChange={e=>setQuery(e.target.value)} />
          <select aria-label="首板排序" value={mode} onChange={e=>setMode(e.target.value as typeof mode)}>
            <option value="first">首封时间 ↑</option><option value="amount">成交额 ↓</option><option value="broken">炸板次数 ↓</option>
          </select>
          {linked && <button type="button" aria-pressed={only} onClick={()=>setOnly(!only)}>只看联动 · {source.filter(related).length}</button>}
          <small>{stocks.length} / {source.length} 只</small>
          {fb.reason_note && <Caliber text={fb.reason_note}/>}
          {stocks.length > 8 && <button className="rd-expand" type="button" aria-expanded={all} onClick={()=>setAll(!all)}>{all?"收起明细":"展开全部"}</button>}
        </div>}
        <div className={selected ? "rd-first-scroll" : "overflow-x-auto"} data-expanded={all || undefined}
          key={selected ? [mode,term,only,selected.stock?.code,selected.theme].join("-") : undefined}>
          {!stocks.length && <p className="py-3 text-caption text-3">没有匹配的首板记录</p>}
          <table className="w-full text-xs">
            <thead className="bg-card">
              <tr className="border-b border-border text-left text-micro text-muted-foreground">
                {["名称", "首封", "炸板", "收盘", "涨幅", "成交额", "流通市值", "涨停原因", "行业", ""].map((h) => (
                  <th key={h} className="whitespace-nowrap px-2 py-1.5 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {stocks.map((s) => (
                <tr key={s.code} title={stockNotes?.get(s.code)} className="border-b border-border/30">
                  <td className="whitespace-nowrap px-2 py-1.5">
                    <StockLink code={s.code} name={s.name} meta={{ boards: 1, date: fb.date }} /> <span className="text-micro text-muted-foreground">{s.code}</span>
                    {s.rebound && <span className="ml-1 rounded bg-warn/15 px-1 text-micro font-bold text-warn">反包</span>}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 font-mono text-3">{hhmm(s.first_seal)}</td>
                  <td className="num whitespace-nowrap px-2 py-1.5">{s.broken_times === null ? <span className="text-3" title="用的候补来源没有开板次数">缺</span> : s.broken_times > 0 ? <span className="text-warn">{s.broken_times} 次</span> : <span className="text-3">0</span>}</td>
                  <td className="px-2 py-1.5 num">{finite(s.close) ?? "—"}</td>
                  <td className={cn("px-2 py-1.5 num", pctColor(s.ret))}>{signed(s.ret)}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 num text-muted-foreground" style={selected && s.amount != null ? {
                    background:"linear-gradient(90deg,hsl(var(--accent)/.15) "+s.amount*100/peak+"%,transparent 0)"
                  }: undefined}>{yi(s.amount)}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 num text-muted-foreground">{yi(s.float_cap)}</td>
                  <td className="max-w-56 px-2 py-1.5 text-micro">{s.reason || <span className="text-muted-foreground">—</span>}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-micro text-muted-foreground">{sectorName(s.sector)}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right">
                    {draft && (
                      <button type="button" onClick={() => draft(firstBoardPrompt(fb.date, s))} aria-label={`问 AI:${s.name}为什么涨停`} title="把这只票的问题放进右侧 AI 输入框，看过再发"
                        className="inline-flex items-center gap-1 rounded border border-line-strong px-2 py-0.5 text-micro text-1 hover:bg-layer">
                        <SquareTerminal className="h-3 w-3" /> 问 AI
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}
