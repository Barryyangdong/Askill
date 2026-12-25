import { useQuery } from "@tanstack/react-query";
import { holdingsQuery } from "@/lib/query/personal";
import { StockDetail } from "@/components/StockDetail";
import { StockLink } from "@/components/StockLink";
import { openStock, useStockDrawer } from "@/lib/stockDrawer";
import { useRowNav } from "../../../core/lib/useRowNav";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowRight, Plus, Radio, X, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { InfoButton } from "@/components/ui/InfoButton";
import { StatusChip } from "@/components/ui/StatusChip";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiPage } from "../../../core/ai/pageContext";
import { GlassCard } from "@/components/ui/GlassCard";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { loadWatch, addWatchBatch, removeWatch, watchDisplayName, watchNameOf } from "@/lib/watchlist";
import { currencyOfSymbol, normalizeMarketSymbol } from "@/lib/marketSymbol";
import { backend } from "@/lib/backend";
import {
  BATCH_SEARCH_MAX, codeFallback, collectPicks, matchTag, offlineItems, parseBatch, planBatch, type BatchItem,
} from "@/lib/symbolSearch";
import { useLiveQuotes, isTradingHours } from "@/hooks/useLiveQuotes";
import { AbnormalCard } from "@/components/AbnormalCard";
import { ObservationCards } from "@/components/ObservationCards";
import { KlineCard } from "@/components/KlineCard";
import { SortTh } from "@/components/ui/SortTh";
import { useTableSort } from "@/hooks/useTableSort";
import { currencyRank, sortRows, type SortDir, type SortValue } from "@/lib/tableSort";
import { abnormalContext, type AbnormalResult } from "@/lib/abnormal";
import { cn } from "@/lib/utils";
import { formatNum, signClass } from "@/components/ui/numFormat";
import { limitMark } from "@/lib/myStocks";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { beijingText } from "../../../core/lib/beijingTime.ts";

// A 股红涨绿跌（与整个看板一致）。
const color = (v: number | null | undefined) =>
  signClass(v);
const pct = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : ""}${v}%`);

const LIVE_KEY = "vr-watchlist-live";

type WatchQuote = ReturnType<typeof useLiveQuotes>["quotes"][string] | undefined;
/** 自选总览的列：现价不同币种分开排（100 港元和 100 元不比大小），其余直接比 */
const WATCH_COLS: { key: string; label: string; firstDir?: SortDir; right?: boolean; byCurrency?: boolean; className?: string; value: (c: string, q: WatchQuote) => SortValue }[] = [
  { key: "name", label: "名称", firstDir: "asc", value: (c, q) => watchDisplayName(c, q?.name) },
  { key: "code", label: "代码", firstDir: "asc", className: "max-sm:hidden", value: (c) => c },
  { key: "price", label: "现价", right: true, byCurrency: true, value: (_c, q) => q?.price },
  { key: "change_pct", label: "涨跌%", right: true, value: (_c, q) => q?.change_pct },
  { key: "amount", label: "成交额", right: true, value: (_c, q) => q?.amount_yuan },
  { key: "turnover", label: "换手%", right: true, value: (_c, q) => q?.turnover_pct },
  { key: "pe", label: "市盈率", right: true, className: "max-sm:hidden", value: (_c, q) => q?.pe_ttm },
];
const WATCH_KEYS = WATCH_COLS.map((c) => c.key);
const NUM = "whitespace-nowrap px-2 max-sm:px-1 py-2.5 text-right num tabular-nums";

// localStorage 在隐私模式 / 嵌入式浏览器里可能直接抛异常。读写都要兜底，
// 否则初始化时一抛整个自选股页就白屏（与 lib/watchlist.ts 的处理保持一致）。
const loadLive = (): boolean => {
  try {
    return localStorage.getItem(LIVE_KEY) === "on";
  } catch {
    return false;
  }
};
const saveLive = (on: boolean) => {
  try {
    localStorage.setItem(LIVE_KEY, on ? "on" : "off");
  } catch {
    /* 存储不可用：开关本次会话内仍生效，只是不被记住 */
  }
};

/** `tabs`：放在页头下面的「自选 / 持仓」切换（这一页挂在「我的股票」里）。 */
export function Watchlist({ tabs }: { tabs?: ReactNode } = {}) {
  const [codes, setCodes] = useState<string[]>(loadWatch);
  // 自选里哪些也在持仓里：只是个标记，取不到不影响自选本身
  const heldRead = useQuery(holdingsQuery("average"));
  const held = useMemo<ReadonlySet<string> | null>(() => heldRead.data ? new Set(heldRead.data.holdings.filter((h) => h.shares > 0).map((h) => normalizeMarketSymbol(h.symbol) ?? h.symbol)) : null, [heldRead.data]);
  const heldErr = heldRead.isError && !heldRead.data;
  const [input, setInput] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [dual, setDual] = useState<string[]>([]);   // 两地上市、取了 A 股的
  const [pending, setPending] = useState<BatchItem[]>([]);
  const [busy, setBusy] = useState(0);   // 正在按名称搜的个数
  const ctl = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  useEffect(() => () => ctl.current?.abort(), []);
  // 实时行情默认**关闭**——开着会持续请求，让用户自己决定要不要开。
  const [live, setLive] = useState(loadLive);
  const [abnormal, setAbnormal] = useState<AbnormalResult | null>(null);

  const { quotes, loading, updatedAt, polling, error, settled, refresh } = useLiveQuotes(codes, live);

  // 点表头排序（只改显示的先后，不动自选本身）
  const { sort, onSort } = useTableSort("vr-sort-watchlist", WATCH_KEYS);
  const shown = useMemo(() => {
    const col = (k: string) => WATCH_COLS.find((x) => x.key === k);
    return sortRows(codes, sort, (c, k) => col(k)?.value(c, quotes[c]),
      (c, k) => (col(k)?.byCurrency ? currencyRank(quotes[c]?.currency ?? currencyOfSymbol(c)) : null));
  }, [codes, sort, quotes]);
  // 点哪行，下面的 K 线就画哪只；没点过默认第一行。
  // 行情完整取过一次（成功失败都算）以后定住，免得按涨跌排着时每次刷新都换图；
  // 按行情排着时，行情回来之前先不画（不然先画原顺序第一只、行情一到又换一只）
  const [picked, setPicked] = useState<string | null>(null);
  const location = useLocation();
  const target = new URLSearchParams(location.search).get("symbol");
  const hasTarget = !!target && codes.includes(target);
  const located = useRef<string | null>(null);
  const quotesSettled = settled !== null;
  /** 眼前这份名单取过一轮了没有：刚加的那只还在取，不能先写「没取到」 */
  const listSettled = settled === codes.join(",");
  const [previewOpen, setPreviewOpen] = useState(false);
  const current = picked && codes.includes(picked) ? picked : quotesSettled || !sort ? shown[0] ?? null : null;
  useEffect(() => { if (quotesSettled && current && current !== picked) setPicked(current); }, [quotesSettled, current, picked]);
  useEffect(() => {
    if (!target || !hasTarget || !quotesSettled || located.current === location.key) return;
    located.current = location.key;
    setPicked(target);
    const row = document.querySelector<HTMLElement>('[data-watch-symbol="' + CSS.escape(target) + '"]');
    row?.scrollIntoView({block: "nearest"});
  }, [target, hasTarget, quotesSettled, location.key]);
  // J / K 换当前行（下面的走势跟着换；个股抽屉开着时也跟着换），Enter 打开个股抽屉
  const rowNav = useRowNav({
    count: shown.length,
    onOpen: (i) => { const c = shown[i]; if (c) openStock(c, { name: watchDisplayName(c, quotes[c]?.name) }); },
    onActiveChange: (i) => { const c = shown[i]; if (!c) return; setPicked(c); useStockDrawer.getState().follow(c, { name: watchDisplayName(c, quotes[c]?.name) }); },
  });

  const toggleLive = () => {
    setLive((on) => {
      const next = !on;
      saveLive(next);
      return next;
    });
  };

  async function persist<T>(operation: () => Promise<T>): Promise<T | undefined> {
    if (writing.current) return;
    writing.current = true;
    setSaving(true);
    setHint(null);
    try {
      return await operation();
    } catch (e) {
      setHint(`没保存上，请重试：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setCodes(loadWatch());
      writing.current = false;
      setSaving(false);
    }
  }

  const add = async () => {
    if (busy || writing.current) return;
    const plan = planBatch(input);
    if (!plan.direct.length && !plan.search.length) {
      setNotes([]); setDual([]);
      setHint(plan.skipped.length ? `跳过 ${plan.skipped.length} 段太长的文字（不像代码也不像名称）` : null);
      return;
    }
    let items: BatchItem[] = [];
    let offline = "";
    if (plan.search.length) {
      const c = new AbortController();
      ctl.current = c;
      setBusy(plan.search.length);
      try {
        const r = parseBatch(await backend.runTool<unknown>("search", { queries: plan.search }, c.signal));
        if (c.signal.aborted) return;
        if (r.ok) items = r.items;
        else { offline = r.error; items = offlineItems(plan.search, "名称搜索不通"); }
      } catch (e) {
        if (c.signal.aborted) return;
        offline = `名称搜索暂时不通（${e instanceof Error ? e.message : String(e)}）`;
        items = offlineItems(plan.search, "名称搜索不通");
      } finally {
        if (!c.signal.aborted) setBusy(0);
      }
    }
    const { picks, notes: seen, dual: both, pending: unsure } = collectPicks(plan.direct, items);
    const added = picks.length ? await persist(() => addWatchBatch(picks)) : 0;
    if (added === undefined) return;
    setInput(current => current === input ? plan.rest.join(" ") : current);
    // 同一个词再粘一次：用新结果替换旧的待确认条目
    setPending((old) => [...unsure, ...old.filter((o) => !unsure.some((u) => u.query === o.query) && !items.some((i) => i.pick && i.query === o.query))]);
    setNotes(seen); setDual(both);
    const parts: string[] = [];
    if (added) parts.push(`已添加 ${added} 只`);
    if (picks.length > added) parts.push(`${picks.length - added} 只已在自选里`);
    if (unsure.length) parts.push(`${unsure.length} 个需要你点选（见下方）`);
    if (plan.rest.length) parts.push(`一次最多按名称查 ${BATCH_SEARCH_MAX} 个，剩下 ${plan.rest.length} 个留在输入框里，再点一次添加`);
    if (plan.skipped.length) parts.push(`跳过 ${plan.skipped.length} 段太长的文字`);
    if (offline) parts.push(`${offline}；能直接认出的代码已加上`);
    setHint(parts.length ? parts.join("；") : "没识别到新的标的");
  };

  const choose = async (it: BatchItem, symbol: string) => {
    const added = await persist(() => addWatchBatch([symbol]));
    if (added === undefined) return;
    setPending((old) => old.filter((o) => o.query !== it.query));
    setHint(added ? `已添加 ${symbol}` : `${symbol} 已在自选里`);
  };
  const dismiss = (query: string) => setPending((old) => old.filter((o) => o.query !== query));

  const remove = async (code: string) => {
    const removed = await persist(async () => { await removeWatch(code); return true; });
    if (removed) setHint(`已移除 ${code}`);
  };

  const aiContext = useMemo(
    () =>
      codes.length
        ? "我的自选股（本地）：\n" +
          codes
            .map((c) => {
              const q = quotes[c];
              return q
                ? `${q.name}(${c},${q.currency}) 现价${q.price ?? "未取到"} ${pct(q.change_pct)} PE(TTM)${q.pe_ttm ?? "—"} 换手${q.turnover_pct ?? "—"}%`
                : `${c}（行情未取到）`;
            })
            .join("\n") +
          (abnormalContext(abnormal) ? `\n\n${abnormalContext(abnormal)}` : "")
        : "还没有自选股。",
    [codes, quotes, abnormal],
  );

  useAiPage({
    key: "watchlist",
    title: "自选股",
    context: aiContext,
    suggestions: ["这几只今天谁强谁弱、量有没有放大", "帮我按题材分组看看", "哪几只离异动标准比较近"],
  });

  return (
    <div>
      <PageHeader
        title="自选股"
        status={
          <StatusChip tone={error ? "warn" : polling ? "live" : "idle"} detailLabel="行情状态"
            text={error ? "行情没取到" : polling ? "自动取数中" : `共 ${codes.length} 只`}
            meta={!error && updatedAt ? beijingText(updatedAt) : undefined}>
            <dl className="detail-list">
              <dt>自选</dt><dd>{codes.length} 只</dd>
              <dt>自动取数</dt>
              <dd>{!live ? "没开" : polling ? "开着 · 间隔 3 秒" : codes.length === 0 ? "开着 · 还没有自选" : isTradingHours(codes) ? "已暂停（页面未激活）" : "当前关注市场均为非交易时段"}</dd>
              {updatedAt && <><dt>最早快照取数</dt><dd>{beijingText(updatedAt)}</dd></>}
            </dl>
            {error && <p className="text-warn">{error}</p>}
            {heldErr && codes.length > 0 && <p>没取到持仓，「持有」标记暂缺。</p>}
            <p>时间是所显示价格中最早的源取数时刻，不是成交时间，上游可能延迟。</p>
          </StatusChip>
        }
        info={
          <InfoButton label="自选股的说明">
            <p>数据只存本地、不上传。</p>
            <p>批量添加：代码、中文名、拼音首字母都行，支持 A 股、港股、美股，用逗号、空格或换行分隔；⌘ / Ctrl + Enter 直接添加。</p>
            <p>自动取数默认关着；打开后交易时段每次请求结束后等 3 秒再取，上游可能延迟。</p>
            <p>点一行查看走势，列表位置保持不变；点表头排序（再点反过来，第三下恢复）。焦点在表里时 J / K 移动，Enter 打开个股抽屉。</p>
          </InfoButton>
        }
        actionsLabel="自选股工具"
        actions={
          <ToolbarGroup>
            <IconButton label="立即刷新" icon={<RefreshCw />} busy={loading} disabled={loading} onClick={refresh} />
            <IconButton label="自动取数" hint={live ? "点一下关闭" : "点一下开启"} icon={<Radio />} pressed={live} dot={polling ? "live" : undefined} onClick={toggleLive}>自动取数</IconButton>
          </ToolbarGroup>
        }
      />
      {tabs}

      <GlassCard className="mb-4">
        <label htmlFor="watch-batch-input" className="mb-1.5 block text-caption text-2">批量添加</label>
        <div className="flex flex-wrap items-start gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !isImeComposing(e)) void add();
            }}
            id="watch-batch-input"
            rows={input.includes("\n") ? 3 : 1}
            placeholder="代码、名称或拼音，支持批量粘贴"
            className="min-w-0 flex-[1_1_240px] resize-y rounded border border-line-strong bg-3 px-2.5 py-1.5 text-body text-1 outline-none placeholder:text-3 focus:border-accent"
          />
          <Button variant="primary" icon={<Plus />} loading={busy > 0} disabled={saving} onClick={() => void add()} className="self-start">
            {saving ? "保存中…" : "添加"}
          </Button>
        </div>
        {busy > 0 && <p className="mt-2 text-xs text-muted-foreground">正在按名称查 {busy} 个（东财限流，每个约 1 秒）…</p>}
        {!busy && hint && <p className="mt-2 text-xs text-3">{hint}</p>}
        {!busy && notes.length > 0 && (
          <p className="mt-1 text-micro leading-5 text-3">识别为：{notes.join(" · ")}</p>
        )}
        {!busy && dual.length > 0 && <p className="mt-1 text-micro leading-5 text-3">{dual.join("、")}：在别的市场也上市，加的是 A 股；要加另一只请直接输代码。</p>}
        {pending.length > 0 && (
          <div className="mt-3 space-y-1.5">
            <p className="text-xs text-muted-foreground">请选择匹配的股票</p>
            {pending.map((it) => {
              const code = codeFallback(it);
              return (
                <div key={it.query} className="flex flex-wrap items-center gap-1.5 rounded bg-layer px-2.5 py-1.5 text-caption">
                  <span className="font-medium">{it.query}</span>
                  <span className="text-3">{it.reason}</span>
                  {it.matches.map((m) => (
                    <button key={m.symbol} disabled={saving || !!busy} onClick={() => choose(it, m.symbol)}
                      className="rounded-md border border-border px-2 py-0.5 hover:border-line-strong hover:text-1">
                      {m.name} <span className="font-mono text-muted-foreground">{m.symbol}</span>{" "}
                      <span className="text-micro text-3">{matchTag(m)}</span>
                    </button>
                  ))}
                  {code && (
                    <button disabled={saving || !!busy} onClick={() => choose(it, code)} title="搜索里没有这个代码，请自己核对"
                      className="rounded-md border border-dashed border-border px-2 py-0.5 hover:border-line-strong hover:text-1">
                      按{/^[A-Z]/.test(code) ? "美股" : ""}代码 <span className="font-mono">{code}</span> 加
                    </button>
                  )}
                  <button onClick={() => dismiss(it.query)} title="不加了" aria-label={`不加 ${it.query}`}
                    className="ml-auto text-3 hover:text-foreground">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </GlassCard>

      <div className={cn("stock-list-detail grid-cols-1", current && previewOpen && "stock-list-detail-open")}>
      <GlassCard className="mb-4">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-body font-semibold text-1">
            自选总览<span className="num text-caption font-normal text-3">{codes.length}</span>
          </h3>
        </div>
        {codes.length === 0 ? (
          <p className="py-8 text-center text-sm text-3">
            还没有自选股。
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-micro text-3">
                  {WATCH_COLS.map((x) => (
                    <SortTh key={x.key} label={x.label} k={x.key} firstDir={x.firstDir} right={x.right} sort={sort} onSort={onSort}
                      title={x.byCurrency ? `按${x.label}排序，不同币种分开排` : x.key === "pe" ? "滚动市盈率（TTM）" : undefined} className={cn("px-2 max-sm:px-1 py-2 font-normal", x.className)} />
                  ))}
                  <th className="px-2 max-sm:px-0 py-2"><span className="sr-only">移除</span></th>
                </tr>
              </thead>
              <tbody {...rowNav.containerProps}>
                {shown.map((c) => {
                  const q = quotes[c];
                  const sel = c === current;
                  const index = shown.indexOf(c);
                  const limit = limitMark(q);
                  const limitTone = color(limit === "涨停" ? 1 : -1);
                  // 整行可点：点哪行，下面的 K 线换成哪只。名称是个真按钮，键盘和读屏都能用（读屏会念出「已按下」）
                  return (
                    <tr key={c} data-watch-symbol={c} aria-current={sel ? "true" : undefined}
                      {...rowNav.rowProps(index)}
                      onClick={() => { setPicked(c); setPreviewOpen(true); }}
                      className={cn("cursor-pointer border-b border-border/30 transition-colors hover:bg-muted/40",
                        sel && "bg-selected shadow-[inset_2px_0_0_hsl(var(--accent))]")}>
                      <td className="px-2 max-sm:px-1 py-2.5 font-medium">
                        {/* 骨架接线：名称点开个股抽屉（⌘ 点击开完整页）；点行的其它地方照旧在下面看走势 */}
                        <StockLink code={c} name={watchDisplayName(c, q?.name)} />
                        {/* 手机上名称格窄：涨停 / 跌停、持有都放到代码那一行，不单占一行 */}
                        {limit && <span className={cn("ml-1.5 whitespace-nowrap text-micro font-normal max-sm:hidden", limitTone)}>{limit}</span>}
                        {held?.has(c) && <span className="ml-1.5 whitespace-nowrap rounded bg-selected px-1 py-0.5 text-micro font-normal text-1 max-sm:hidden">持有</span>}
                        <span className="block whitespace-nowrap font-mono text-micro font-normal text-3 sm:hidden">{c}{limit && <span className={cn("ml-1.5 font-sans", limitTone)}>{limit}</span>}{held?.has(c) && <span className="ml-1.5 rounded bg-selected px-1 font-sans text-1">持有</span>}</span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 font-mono text-xs text-muted-foreground max-sm:hidden">
                        {c}
                        {q && q.currency !== "CNY" && <span className="ml-1.5 rounded border border-border px-1 py-0.5 text-micro">{q.currency}</span>}
                      </td>
                      <td className={cn(NUM, color(q?.change_pct))}>{q?.price ?? (listSettled ? <span className="text-caption text-3" title={error ?? "行情接口没给这只的现价"}>没取到</span> : "—")}</td>
                      <td className={cn(NUM, color(q?.change_pct))}>{q ? pct(q.change_pct) : "—"}</td>
                      <td className={cn(NUM, "text-2")}>{formatNum(q?.amount_yuan, { scale: "auto", digits: (q?.amount_yuan ?? 0) >= 1e8 ? 1 : 0, grouping: false })}</td>
                      <td className={cn(NUM, "text-muted-foreground")}>{q?.turnover_pct ?? "—"}</td>
                      <td className={cn(NUM, "text-muted-foreground max-sm:hidden")}>{q?.pe_ttm ?? "—"}</td>
                      <td className="px-2 max-sm:px-0 py-2.5 text-right">
                        <button
                          disabled={saving || !!busy} onClick={(e) => { e.stopPropagation(); void remove(c); }}
                          className="text-3 hover:text-destructive max-sm:-my-2 max-sm:-ml-2 max-sm:py-2 max-sm:pl-2"
                          title="移除"
                          aria-label={`从自选移除 ${watchDisplayName(c, q?.name)}`}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>

      {current && previewOpen && (
        <StockDetail title={quotes[current]?.name || current} onClose={() => setPreviewOpen(false)}>
        <KlineCard compact symbol={normalizeMarketSymbol(current) ?? current} title={quotes[current]?.name || watchNameOf(current) || undefined}
          action={<Link to={`/research?symbol=${encodeURIComponent(current)}`} title="在个股页看财报、事件回看和研究"
            className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">个股页<ArrowRight className="h-3.5 w-3.5" /></Link>} />
        <ObservationCards symbol={normalizeMarketSymbol(current) ?? current} />
        </StockDetail>
      )}

      </div>

      <AbnormalCard codes={codes} onData={setAbnormal} />

      <Disclaimer />
    </div>
  );
}
