/**
 * 交易日志 · 最近做了什么(进门的默认视图):某一天的复盘(跟着全局交易日,默认最近一个有交易的日子)、
 * 手上还没卖的在险资金、算不了的记录、逐笔表(可排序、Chip 筛选、整行点开详情、J/K 上下)。
 * 记一笔、导入、费率都在页头按钮打开的抽屉里。
 */
import { TradingGuide } from "@/components/TradingGuide";
import { Button } from "@/components/ui/Button";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronLeft, ChevronRight, PenLine, Upload } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { cn } from "@/lib/utils";
import { hideIf, maskPrivateText } from "@/lib/privacy";
import { SortTh, PRIVATE_SORT_TITLE } from "@/components/ui/SortTh";
import { loadSort, nextSort, saveSort, sortRows, visibleSort, type SortDir, type SortState } from "@/lib/tableSort";
import {
  TRADE_FILTERS, TRADE_SORT_KEYS, boardText, dayRecap, filterTrades, journalDays, maskJournalText, moneySigned, pctSigned,
  pickJournalDay, sharesText, tone, tradeSortMasked, tradeSortValue, violationText,
  type EnvView, type JournalRow, type JournalView, type TradeFilter,
} from "@/lib/journal";
import { isImeComposing, isTypingTarget } from "../../../core/lib/hotkeys";
import { useRowNav } from "../../../core/lib/useRowNav";
import { Chips, Drawer, Panel, Tile, Tiles } from "./bits";
import { EnvCell, MoneyCell } from "./cells";
import type { Act } from "./forms";
import { AtRiskPanel } from "./AtRiskPanel";
import { TradeDetail } from "./TradeDetail";
import type { Load } from "./useJournal";
import { Notice } from "@/components/ui/Notice";

type Ready = Extract<JournalView, { available: true }>;
const PAGE = 100;
const SORT_KEY = "journal.trades.sort";
const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const weekday = (d: string) => WEEK[new Date(`${d}T00:00:00Z`).getUTCDay()] ?? "";

/** 某一天做了什么:当天的买卖、落袋、违反了哪几条自己的规矩、被点名值得回头看的 */
export function DayPanel({ v, day, days, onDay, hide, onOpen }: {
  v: Ready; day: string; days: readonly string[]; onDay: (d: string) => void; hide: boolean; onOpen: (key: string) => void;
}) {
  const recap = useMemo(() => dayRecap(v, day), [v, day]);
  const i = days.indexOf(day);
  const older = i >= 0 ? days[i + 1] : undefined, newer = i > 0 ? days[i - 1] : undefined;
  return (
    <Panel
      title={<>{day} {weekday(day)} 做了什么</>}
      hint="这一天有买卖的每一笔（补记按记的日子）。落袋 = 这一天卖出的净额，已扣费用；分两天卖的按卖出那天分开算。顶栏换交易日，这里跟着跳到不晚于那天的最近一个有交易的日子。"
      actions={(
        <div className="flex items-center gap-1">
          <IconButton label="上一个有交易的日子" hint={older ?? "更早没有交易了"} icon={<ChevronLeft />} disabled={!older} onClick={() => older && onDay(older)} />
          <IconButton label="下一个有交易的日子" hint={newer ?? "这已经是最近一天"} icon={<ChevronRight />} disabled={!newer} onClick={() => newer && onDay(newer)} />
        </div>
      )}>
      <Tiles>
        <Tile k="买 / 卖" v={`${recap.buys} / ${recap.sells} 笔`} />
        <Tile k="当天落袋（元）" v={recap.realized === null ? "—" : hideIf(hide, moneySigned(recap.realized))} cls={tone(recap.realized)}
          sub={recap.closedWin + recap.closedLoss ? `卖完 ${recap.closedWin} 赚 ${recap.closedLoss} 亏` : recap.sells ? undefined : "这天没卖"} />
        <Tile k="违反自己的规矩" v={`${recap.violations.length} 条`} cls={recap.violations.length ? "text-warn" : undefined} />
        <Tile k="值得回头看" v={`${recap.flags.length} 笔`} cls={recap.flags.length ? "text-warn" : undefined} />
      </Tiles>
      <div className="mt-2">
        {recap.lines.map((l) => {
          const r = l.row;
          const acts = [l.buys ? `买 ${hideIf(hide, sharesText(l.bought))} 股` : "", l.sells ? `卖 ${hideIf(hide, sharesText(l.sold))} 股` : ""].filter(Boolean).join(" · ");
          return (
            <div key={r.key} role="button" tabIndex={0} className="jr-day-line" onClick={() => onOpen(r.key)} onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) onOpen(r.key); }}>
              <span className="min-w-0 truncate"><b className="font-medium text-1">{r.name || r.symbol}</b>{r.name && r.name !== r.symbol && <span className="ml-1 font-mono text-micro text-3">{r.symbol}</span>}</span>
              <span className="min-w-0 truncate text-caption text-2">
                {r.kind === "manual" ? "补记" : acts}
                {l.entry && r.kind !== "manual" && <span className="ml-1 text-3">· 入场</span>}
                {r.playbook && <span className="ml-1 text-3">· {r.playbook}</span>}
                {r.as_planned === false && <span className="ml-1 text-warn">· 计划外</span>}
                {r.note && <span className="ml-1 text-3">· {hide ? maskPrivateText(maskJournalText(r.note, true)) : r.note}</span>}
              </span>
              <span className="num whitespace-nowrap text-right text-caption">
                {l.realized !== null && <b className={tone(l.realized)}>{hideIf(hide, moneySigned(l.realized))}</b>}
                {r.episode?.closed && r.episode.last_sell === day
                  ? <span className={cn("ml-2", tone(r.pnl_pct))}>{pctSigned(r.pnl_pct)}</span>
                  : r.kind === "manual" ? <span className={tone(r.pnl_pct)}>{pctSigned(r.pnl_pct)}</span>
                    : r.episode && !r.episode.closed ? <span className="ml-2 text-3">还没卖完</span> : null}
              </span>
            </div>
          );
        })}
      </div>
      {(recap.violations.length > 0 || recap.flags.length > 0) && (
        <ul className="mt-3 space-y-1 border-t border-line pt-2.5 text-caption text-2">
          {recap.violations.map((x, k) => <li key={`v${k}`}><span className="text-warn">{x.label}</span> · {violationText(x, hide)}</li>)}
          {recap.flags.flatMap((it) => it.flags.map((f) => <li key={`${it.key}-${f.key}`}><b className="font-medium text-1">{it.name || it.symbol}</b> · {maskJournalText(f.text, hide)}</li>))}
        </ul>
      )}
    </Panel>
  );
}

function Problems({ v, act }: { v: Ready; act: Act }) {
  const [msg, setMsg] = useState("");
  const drop = async (id: string, what: string) => {
    if (!window.confirm(`删掉这条${what}？删了不能恢复。`)) return;
    setMsg("");
    try { await act({ action: "delete_tag", id }); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
  };
  const tags = [...v.orphans.map((p) => ({ ...p, what: "对不上交易的标注" })), ...v.conflicts.map((p) => ({ ...p, what: "重复的标注" }))];
  if (!v.issues.length && !tags.length && !v.skipped_non_a.length && !v.orphan_dividends && !v.invalid_cards) return null;
  return (
    <Panel title="有几条记录算不了" hint="这些没进统计。成交流水的问题去「我的股票」的交易流水里改；多出来的标注可以直接删。">
      <div className="space-y-1.5 text-xs">
        {v.issues.map((p) => (
          <Notice key={p.id} className="text-2">{p.date} {p.symbol} 的一笔流水：{p.why}</Notice>
        ))}
        {tags.map((p) => (
          <p key={p.id} className="flex flex-wrap items-center gap-2 text-2">
            <Notice as="span">{p.symbol} 有一条{p.what}:{p.why}</Notice>
            <Button size="sm" onClick={() => drop(p.id, p.what)}>删掉</Button>
          </p>
        ))}
        {v.skipped_non_a.length > 0 && <p className="text-muted-foreground">不是 A 股股票（港美股、ETF、基金、债券等）、没算进来的代码：{v.skipped_non_a.join("、")}</p>}
        {v.orphan_dividends > 0 && <p className="text-muted-foreground">{v.orphan_dividends} 笔分红找不到对应的持有期，没算进盈亏。</p>}
        {v.invalid_cards > 0 && <Notice className="text-2">{v.invalid_cards} 条打法不合台账规则，没参与统计（可能在台账里被改过）。</Notice>}
        {msg && <Notice tone="error" role="status" className="text-1">{msg}</Notice>}
      </div>
      <Link to="/my-stocks?tab=hold" className="mt-2 inline-block text-xs text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">去「我的股票」看交易流水</Link>
    </Panel>
  );
}

const COLS: { k: string; label: string; first?: SortDir; right?: boolean }[] = [
  { k: "date", label: "入场日" }, { k: "name", label: "标的", first: "asc" }, { k: "playbook", label: "打法", first: "asc" },
  { k: "pnl", label: "盈亏", right: true }, { k: "money", label: "金额 / 持有" },
];

/** 逐笔:表头排序、Chip 筛选、整行点开详情、焦点在表里时 J/K 上下、Enter 打开 */
export function TradeTable({ v, env, hide, onOpen, selected }: { v: Ready; env: Load<EnvView>; hide: boolean; onOpen: (key: string, list: readonly string[]) => void; selected: string | null }) {
  const [shown, setShown] = useState(PAGE);
  const [filter, setFilter] = useState<TradeFilter>("all");
  const [sortRaw, setSortRaw] = useState<SortState | null>(() => loadSort(SORT_KEY, TRADE_SORT_KEYS));
  const sort = visibleSort(sortRaw, hide, tradeSortMasked);
  const onSort = (k: string, first?: SortDir) => { const s = nextSort(sortRaw, k, first); setSortRaw(s); saveSort(SORT_KEY, s); };
  const envBy = useMemo(() => new Map(env.state === "done" && env.data.available ? env.data.rows.map((e) => [e.key, e]) : []), [env]);
  const all = useMemo(() => sortRows(filterTrades(v.rows, filter), sort, tradeSortValue), [v.rows, filter, sort]);
  const rows = all.slice(0, shown);
  const keys = useMemo(() => all.map((r) => r.key), [all]);
  const nav = useRowNav({ count: rows.length, onOpen: (i) => onOpen(rows[i]!.key, keys) });
  const counts = useMemo(() => Object.fromEntries(TRADE_FILTERS.map((f) => [f.key, filterTrades(v.rows, f.key).length])), [v.rows]);
  return (
    <Panel title={`逐笔（${v.rows.length} 笔）`} hint="点表头排序，再点反过来，第三下恢复入场日新的在前。整行点开看成交、价位和标注；焦点在表里时 J / K 上下、Enter 打开；详情开着时 J / K 换上一笔、下一笔。成交要改要删去「我的股票」的交易流水。"
      actions={<Chips label="筛选逐笔" value={filter} onChange={(f) => { setFilter(f); setShown(PAGE); }} options={TRADE_FILTERS.map((f) => ({ ...f, count: counts[f.key] }))} />}>
      {!all.length ? <p className="text-caption text-3">这个筛选下没有交易。</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-xs tabular-nums">
            <thead>
              <tr className="border-b border-line text-micro text-3 [&>th]:px-2 [&>th]:py-2 [&>th:not(.text-right)]:text-left [&>th]:font-normal">
                {COLS.map((c) => (
                  <SortTh key={c.k} k={c.k} label={c.label} sort={sort} onSort={onSort} firstDir={c.first} right={c.right}
                    disabled={hide && tradeSortMasked(c.k)} disabledTitle={PRIVATE_SORT_TITLE} />
                ))}
                <th>当时情绪</th><th>当时板位</th><th>备注</th>
              </tr>
            </thead>
            <tbody {...nav.containerProps} aria-label="逐笔交易">
              {rows.map((r: JournalRow, i) => {
                const e = envBy.get(r.key);
                return (
                    <tr key={r.key} {...nav.rowProps(i)} aria-selected={nav.active === i || selected === r.key}
                      onClick={() => { nav.setActive(i); onOpen(r.key, keys); }}
                      className="jr-row border-b border-border/40 align-top last:border-0">
                      <td className="whitespace-nowrap px-2 py-2">{r.date}</td>
                      <td className="whitespace-nowrap px-2 py-2">
                        <b>{r.name || r.symbol}</b>{r.name && r.name !== r.symbol && <span className="ml-1 text-micro text-muted-foreground">{r.symbol}</span>}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2">
                        {r.playbook ? <span className="rounded bg-muted px-1.5 py-0.5 text-micro">{r.playbook}</span> : <span className="text-3">—</span>}
                        {r.as_planned === false && <span className="ml-1 text-micro text-warning">计划外</span>}
                        {r.as_planned === true && <span className="ml-1 text-micro text-muted-foreground">按计划</span>}
                      </td>
                      <td className={cn("whitespace-nowrap px-2 py-2 text-right font-semibold", tone(r.pnl_pct))}>{pctSigned(r.pnl_pct)}</td>
                      <td className="px-2 py-2"><MoneyCell r={r} hide={hide} /></td>
                      <td className="px-2 py-2"><EnvCell e={e} env={env} /></td>
                      <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">{env.state === "loading" ? "…" : boardText(e)}</td>
                      <td className="max-w-[220px] px-2 py-2 text-muted-foreground">
                        <span className="line-clamp-2" title={hide ? maskPrivateText(maskJournalText(r.note, true)) : r.note}>{hide ? maskPrivateText(maskJournalText(r.note, true)) : r.note}</span>
                        {r.planned_stop !== null && (
                          <span className="block text-micro text-2">
                            止损 {hideIf(hide, String(r.planned_stop))}{r.planned_target !== null && ` · 目标 ${hideIf(hide, String(r.planned_target))}`}
                            {r.plan_late && <span className="text-warning"> · 事后补</span>}
                          </span>
                        )}
                      </td>
                    </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {all.length > shown && (
        <Button size="sm" onClick={() => setShown((n) => n + PAGE)} className="mt-3">
          再显示 {Math.min(PAGE, all.length - shown)} 笔（还有 {all.length - shown} 笔）
        </Button>
      )}
    </Panel>
  );
}

/** 空着的时候说清楚：记进来以后，另外四页各回答什么问题 */
const ANSWERS = [
  ["个人报告", "每笔买入像哪种战法，哪一类做得多、哪一类赚得稳。"],
  ["盈亏分析", "亏钱集中在什么时候：高潮还是冰点、首板还是连板、拿了几天；每笔最多赚到过多少，最后落袋多少。"],
  ["按计划了吗", "有没有破自己定的规矩，临时起意的单子是赚是亏。"],
  ["我的打法", "把打法写下来，以后按打法分开算胜率和盈亏。"],
] as const;

export function StartPage({ onImport, onRecord }: { onImport: () => void; onRecord: () => void }) {
  return (
    <>
    <TradingGuide kind="journal" title="还没有交易记录" note="选择同花顺或券商导出的成交单（Excel、CSV），也可以粘贴表格。有行情时自动匹配入场当天的情绪和板位。成交只存在本机。">
      <Button variant="primary" icon={<Upload />} onClick={onImport}>导入成交单</Button>
      <Button icon={<PenLine />} onClick={onRecord}>记一笔</Button>
      <span className="text-micro text-3">用过旧版 Vibe AStock？到<Link to="/settings" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">「接入 AI」</Link>页最下面的「从旧版导入」。</span>
    </TradingGuide>
    <section className="mt-6" aria-label="记进来以后能看到什么">
      <h3 className="text-caption text-3">记进来以后能看到</h3>
      <dl className="mt-3 grid gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
        {ANSWERS.map(([name, what]) => (
          <div key={name} className="border-t border-line pt-3">
            <dt className="text-body font-medium text-1">{name}</dt>
            <dd className="mt-1 text-caption leading-5 text-2">{what}</dd>
          </div>
        ))}
      </dl>
    </section>
    </>
  );
}

export function RecordsTab({ v, env, hide, act, want = null, onImport, onRecord }: {
  v: Ready; env: Load<EnvView>; hide: boolean; act: Act;
  /** 全局交易日(钉了某天时):复盘跳到不晚于它的最近一个有交易的日子 */
  want?: string | null;
  onImport?: () => void; onRecord?: () => void;
}) {
  const days = useMemo(() => journalDays(v.rows), [v.rows]);
  const [picked, setPicked] = useState<string | null>(null);
  // 顶栏换了交易日:跟着跳;自己点了前后翻页就用点的
  useEffect(() => { setPicked(null); }, [want]);
  const day = picked && days.includes(picked) ? picked : pickJournalDay(days, want);
  const [detail, setDetail] = useState<{ key: string; list: readonly string[] } | null>(null);
  const open = useCallback((key: string, list?: readonly string[]) => setDetail({ key, list: list ?? v.rows.map((r) => r.key) }), [v.rows]);
  const row = detail ? v.rows.find((r) => r.key === detail.key) : undefined;
  // 详情开着:J/K 换上一笔 / 下一笔(按表里现在的先后)
  useEffect(() => {
    if (!detail) return;
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target) || (e.key !== "j" && e.key !== "k")) return;
      const i = detail.list.indexOf(detail.key);
      const next = detail.list[Math.max(0, Math.min(detail.list.length - 1, i + (e.key === "j" ? 1 : -1)))];
      if (!next || next === detail.key) return;
      e.preventDefault(); e.stopPropagation();
      setDetail({ ...detail, key: next });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [detail]);

  if (!v.rows.length) return <StartPage onImport={onImport ?? (() => undefined)} onRecord={onRecord ?? (() => undefined)} />;
  return (
    <div className="space-y-4">
      {day && <DayPanel v={v} day={day} days={days} onDay={setPicked} hide={hide} onOpen={(k) => open(k)} />}
      {v.at_risk.available && v.at_risk.position_count > 0 && <AtRiskPanel a={v.at_risk} settings={v.settings} hide={hide} act={act} />}
      <Problems v={v} act={act} />
      <TradeTable v={v} env={env} hide={hide} onOpen={open} selected={detail?.key ?? null} />
      <Drawer open={!!row} onClose={() => setDetail(null)} title="这一笔"
        actions={detail && detail.list.length > 1 ? <span className="num text-micro text-3">{detail.list.indexOf(detail.key) + 1} / {detail.list.length}</span> : undefined}>
        {row && <TradeDetail key={row.key} r={row} v={v} env={env} hide={hide} act={act} onDone={() => setDetail(null)} />}
      </Drawer>
    </div>
  );
}
