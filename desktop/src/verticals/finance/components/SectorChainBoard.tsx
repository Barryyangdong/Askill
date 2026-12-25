/**
 * 产业链「盘面」：这条链分几个环节、每个环节涨停几只、谁在前排、涨停原因集中在哪。
 * 读数来自后端视图 sector_chain（程序统计，成分股是题材名单），这里只管摆出来；取不到写原因，不显示成 0。
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";

import { StockLink } from "@/components/StockLink";
import { Button } from "@/components/ui/Button";
import { InfoButton } from "@/components/ui/InfoButton";
import { Panel } from "@/components/ui/Panel";
import {
  REST_SEGMENT, briefRows, chainHeadline, followLine, pctText, sectorChainQuery, segmentAnchor, shownReasons, stockMarks,
  type ChainDetail, type ChainFollow, type ChainSegment, type ChainStat, type ChainStock, type ChainTrendDay, type SectorChainBody,
} from "@/lib/sectorChain";

const toneOf = (v: number | null) => (v === null || v === 0 ? "text-3" : v > 0 ? "text-up" : "text-down");
const themeHref = (name: string, date: string | null) => `/shortline/themes?theme=${encodeURIComponent(name)}${date ? `&date=${date}` : ""}`;

/** 近几个交易日的涨停只数：几根小柱子 + 最后一天的数。没读到的那天留空位 */
export function TrendBars({ trend }: { trend: ChainTrendDay[] }) {
  if (trend.length < 2 || !trend.some((d) => d.limit_up)) return null;
  const max = Math.max(1, ...trend.map((d) => d.limit_up ?? 0));
  const label = `近 ${trend.length} 个交易日涨停：${trend.map((d) => `${d.date.slice(5)} ${d.limit_up === null ? "没读到" : `${d.limit_up} 只`}`).join("、")}`;
  return (
    <span className="inline-flex items-end gap-1.5 align-baseline" role="img" aria-label={label} title={label}>
      <svg width={trend.length * 6 - 2} height={14} viewBox={`0 0 ${trend.length * 6 - 2} 14`} aria-hidden="true" className="shrink-0">
        {trend.map((d, i) => {
          const h = d.limit_up === null ? 0 : Math.max(1.5, (d.limit_up / max) * 14);
          return <rect key={d.date} x={i * 6} y={14 - h} width={4} height={h} rx={1} fill="currentColor" className={i === trend.length - 1 ? "text-up" : "text-3 opacity-50"} />;
        })}
      </svg>
      <span className="num text-caption text-3">{trend.map((d) => d.limit_up ?? "—").join(" · ")}</span>
    </span>
  );
}

function StatLine({ stat }: { stat: ChainStat }) {
  return (
    <span className="num text-caption text-3">
      {stat.stocks} 只 · 涨 {stat.up} 跌 {stat.down}
      {stat.avg_pct !== null && <> · 平均 <span className={toneOf(stat.avg_pct)}>{pctText(stat.avg_pct)}</span></>}
      {stat.halted > 0 && <> · 停牌 {stat.halted}</>}
    </span>
  );
}

function Counts({ stat }: { stat: ChainStat }) {
  return (
    <span className="num shrink-0 text-caption text-3">
      {stat.limit_up > 0 ? <>涨停 <b className="font-semibold text-up">{stat.limit_up}</b></> : "没有涨停"}
      {stat.broke > 0 && <> · 炸板 {stat.broke}</>}
      {stat.limit_down > 0 && <> · 跌停 <b className="font-semibold text-down">{stat.limit_down}</b></>}
    </span>
  );
}

/** 一只票一行：名字、位置、几板和首封、涨停原因、涨跌幅 */
export function ChainStockRow({ row, date, showSegments }: { row: ChainStock; date: string | null; showSegments?: boolean }) {
  const marks = stockMarks(row);
  const reason = row.reasons.join(" · ");
  const tail = showSegments ? [row.segments.length ? `在 ${row.segments.join("、")}` : "", ...row.facts].filter(Boolean).join(" · ") : reason || row.facts.join(" · ");
  return (
    <li className={`flex min-h-8 min-w-0 items-center gap-x-2 py-0.5 text-body ${showSegments ? "max-sm:flex-wrap max-sm:py-1.5" : ""}`}>
      <StockLink code={row.code} name={row.name} meta={{ boards: row.limit === "up" ? row.boards : null, reason: reason || null, date }} />
      {row.roles.map((r) => <span key={r} className="shrink-0 rounded-xs bg-accent/10 px-1.5 py-0.5 text-micro font-medium text-accent">{r}</span>)}
      {marks.length > 0 && <span className={`num shrink-0 text-caption ${row.limit === "up" ? "text-up" : row.limit === "down" ? "text-down" : "text-3"}`}>{marks.join(" ")}</span>}
      {/* 前排在手机上：「在哪几个环节」另起一行写全，不截断 */}
      <span className={`min-w-0 flex-1 truncate text-caption text-3 ${showSegments ? "max-sm:order-last max-sm:basis-full max-sm:whitespace-normal" : ""}`} title={tail || undefined}>{tail}</span>
      <span className={`num shrink-0 ${showSegments ? "max-sm:ml-auto" : ""} ${toneOf(row.pct)}`}>{row.halted ? "停牌" : pctText(row.pct)}</span>
    </li>
  );
}

/** 一格的底色：平均涨跌越大越深，涨跌 5% 以上封顶；字的颜色照旧，看得清 */
const tint = (avg: number | null) => (avg === null || Math.abs(avg) < 0.05 ? undefined
  : { backgroundColor: `hsl(var(--${avg > 0 ? "up" : "down"}) / ${(Math.min(Math.abs(avg), 5) / 5 * 0.2 + 0.03).toFixed(3)})` });

/** 环节一览：整条链一眼看完——每个环节涨停几只、平均涨跌多少，点一格跳到下面那张卡 */
export function SegmentMap({ stages }: { stages: ChainDetail["stages"] }) {
  return (
    <section aria-label="环节一览" className="min-w-0 space-y-2">
      {stages.map((stage) => (
        <div key={stage.name} className="grid min-w-0 gap-x-3 gap-y-1 sm:grid-cols-[5.5rem_minmax(0,1fr)]">
          <p className="text-caption text-3 sm:pt-3">{stage.name}</p>
          <ul className="grid min-w-0 grid-cols-3 gap-1.5 sm:grid-cols-[repeat(auto-fill,minmax(8.25rem,1fr))]">
            {stage.segments.map(({ name, stat }) => (
              <li key={name} className="min-w-0">
                <a href={`#${segmentAnchor(name)}`} style={tint(stat.avg_pct)} title={`${name}：${stat.stocks} 只，涨 ${stat.up} 跌 ${stat.down}`}
                  className="block h-11 min-w-0 rounded bg-layer px-2 py-1 transition-opacity hover:opacity-80">
                  <span className="block truncate text-caption text-1">{name}</span>
                  {stat.stocks === 0 ? <span className="block text-micro text-3">没有成分股</span> : (
                    <span className="num flex min-w-0 items-baseline justify-between gap-1 text-micro">
                      {stat.limit_up > 0 ? <span className="truncate text-up">涨停 <b className="text-caption font-semibold">{stat.limit_up}</b></span>
                        : stat.limit_down > 0 ? <span className="truncate text-down">跌停 <b className="text-caption font-semibold">{stat.limit_down}</b></span>
                          : <span className="text-3">—</span>}
                      <span className={`shrink-0 ${toneOf(stat.avg_pct)}`}>{pctText(stat.avg_pct)}</span>
                    </span>
                  )}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

const FOLLOW_ROWS = 5;
/** 接力：上个交易日这条链上涨停的，这一天怎么走 */
export function FollowPanel({ follow, date, live }: { follow: ChainFollow; date: string | null; live: boolean }) {
  const more = follow.more + Math.max(0, follow.stocks.length - FOLLOW_ROWS);
  return (
    <Panel title={`上个交易日涨停的，${live ? "今天" : `${date?.slice(5) ?? "这一天"} `}怎么样`}
      info={<InfoButton label="接力怎么数">把这条链上个交易日收盘涨停的票，逐只看这一天的涨跌：再封住的算再涨停，到过涨停价没封住的算炸板。前几只按上个交易日的连板数排。</InfoButton>}>
      <p className="text-body text-1">{followLine(follow)}。</p>
      <ul className="mt-1.5 divide-y divide-line">
        {follow.stocks.slice(0, FOLLOW_ROWS).map((r) => {
          const now = r.limit === "up" ? `再涨停 ${r.boards} 板` : r.limit === "down" ? "跌停" : r.broke ? "炸板" : "";
          return (
            <li key={r.code} className="flex min-h-8 min-w-0 items-center gap-2 py-0.5 text-body">
              <StockLink code={r.code} name={r.name} meta={{ date }} />
              <span className="num min-w-0 flex-1 truncate text-caption text-3">{follow.date.slice(5)} {r.prev_boards >= 2 ? `${r.prev_boards} 板` : "首板"}</span>
              {now && <span className={`num shrink-0 text-caption ${r.limit === "up" ? "text-up" : r.limit === "down" ? "text-down" : "text-3"}`}>{now}</span>}
              <span className={`num w-16 shrink-0 text-right ${toneOf(r.pct)}`}>{r.halted ? "停牌" : pctText(r.pct)}</span>
            </li>
          );
        })}
      </ul>
      {more > 0 && <p className="num mt-1.5 text-caption text-3">另有 {more} 只没列出，已算进上面的数里。</p>}
    </Panel>
  );
}

/** 展开一个环节的全部成分：点了才取 */
function FullList({ sectorKey, seg, date }: { sectorKey: string; seg: string; date: string | null }) {
  const read = useQuery(sectorChainQuery(sectorKey, seg));
  const rows = read.data?.expanded?.stocks;
  if (rows) return <ul className="mt-2 max-h-[26rem] divide-y divide-line overflow-y-auto pr-1">{rows.map((r) => <ChainStockRow key={r.code} row={r} date={date} />)}</ul>;
  if (read.isError || (read.data && !read.data.available)) {
    return <p className="mt-2 text-caption text-warn" role="alert">{read.data?.reason ?? "全部成分这次没取到"}
      <Button variant="link" className="ml-2" onClick={() => void read.refetch()}>再试一次</Button></p>;
  }
  return <p className="mt-2 text-caption text-3" role="status">正在读取全部成分…</p>;
}

function ExpandToggle({ open, total, onToggle }: { open: boolean; total: number; onToggle: () => void }) {
  return <button type="button" aria-expanded={open} onClick={onToggle}
    className="shrink-0 rounded px-1.5 py-1 text-caption text-2 transition-colors hover:bg-layer hover:text-1">
    {open ? "收起" : `全部 ${total} 只`}
  </button>;
}

/** 地址里 # 后面指着哪张环节卡（从环节一览、海外线索的小标点过来的） */
function useSegmentTarget(ready: boolean): string {
  const { hash } = useLocation();
  let target = "";
  try { target = hash.startsWith("#seg-") ? decodeURIComponent(hash.slice(1)) : ""; } catch { /* 手改坏的地址：当没有 */ }
  useEffect(() => {
    if (ready && target) document.getElementById(target)?.scrollIntoView({ block: "start" });
  }, [ready, target]);
  return target;
}

export function SegmentCard({ sectorKey, stage, segment, date, target }: { sectorKey: string; stage: string; segment: ChainSegment; date: string | null; /** 正指着这一张：描一圈边 */ target?: boolean }) {
  const [open, setOpen] = useState(false);
  const { stat } = segment, brief = briefRows(segment);
  const from = segment.boards.map((b) => `${b.name}（${b.members} 只）`).join("、");
  return (
    <article id={segmentAnchor(segment.name)} aria-label={segment.name}
      className={`panel min-w-0 scroll-mt-20 p-3 ${target ? "outline outline-1 outline-accent/50" : ""}`}>
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <h4 className="min-w-0 truncate text-body font-semibold text-1">{segment.name}<span className="ml-2 text-caption font-normal text-3">{stage}</span></h4>
        {stat.stocks > 0 && <Counts stat={stat} />}
      </div>
      {stat.stocks > 0 && (
        <div className="mt-1 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <StatLine stat={stat} />
          <TrendBars trend={segment.trend} />
        </div>
      )}
      {stat.stocks === 0
        ? <p className="mt-2 text-caption text-3">名单里这个环节现在没有成分股。</p>
        : open
          ? <FullList sectorKey={sectorKey} seg={segment.name} date={date} />
          : <ul className="mt-2 divide-y divide-line">{brief.map((r) => <ChainStockRow key={r.code} row={r} date={date} />)}</ul>}
      <div className="mt-1.5 flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-micro text-3" title={`成分取自 ${from}${segment.whole ? "" : "，只算同时在这条链总概念里的"}`}>
          取自 {from}{segment.whole ? "" : " · 只算链内的"}
        </span>
        {(segment.more > 0 || segment.stocks.length > brief.length || open) && <ExpandToggle open={open} total={stat.stocks} onToggle={() => setOpen((v) => !v)} />}
      </div>
    </article>
  );
}

function RestBlock({ sectorKey, rest, date }: { sectorKey: string; rest: NonNullable<NonNullable<SectorChainBody["chain"]>["rest"]>; date: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="panel min-w-0 p-3">
      <summary className="flex min-w-0 cursor-pointer flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-body text-1">
        <span className="font-semibold">还没归进环节的</span>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-3"><StatLine stat={rest.stat} /><Counts stat={rest.stat} /></span>
      </summary>
      <p className="mt-2 text-caption text-3">
        在这条链的总概念里、但不属于上面任何一个环节的成分股。
        {rest.industries.length > 0 && <> 按申万二级行业看：{rest.industries.map((g) => `${g.name} ${g.stocks} 只${g.limit_up ? `（涨停 ${g.limit_up}）` : ""}`).join("、")}。</>}
      </p>
      {open ? <FullList sectorKey={sectorKey} seg={REST_SEGMENT} date={date} />
        : <ul className="mt-2 divide-y divide-line">{rest.stocks.map((r) => <ChainStockRow key={r.code} row={r} date={date} />)}</ul>}
      {(rest.more > 0 || open) && <div className="mt-1.5 flex justify-end"><ExpandToggle open={open} total={rest.stat.stocks} onToggle={() => setOpen((v) => !v)} /></div>}
    </details>
  );
}

/**
 * 盘面主体。`body` 没到时显示加载中；取不到、这一天没有读数时写明原因。
 */
export function SectorChainBoard({ sectorKey, label, body, failed, onRetry }: {
  sectorKey: string; label: string; body: SectorChainBody | undefined; failed?: string | null; onRetry?: () => void;
}) {
  const target = useSegmentTarget(Boolean(body?.chain));
  if (!body) {
    return failed
      ? <p className="panel p-4 text-body text-warn" role="alert">盘面这次没取到：{failed}{onRetry && <Button variant="link" className="ml-2" onClick={onRetry}>再试一次</Button>}</p>
      : <p className="panel p-4 text-body text-3" role="status">正在读取{label}的盘面…</p>;
  }
  if (!body.available || !body.chain) {
    return <p className="panel p-4 text-body text-2" role="status">{body.reason ?? "这条链的盘面暂时没有读数"}。可以先看「海外产业线索」和「研究提示词」。</p>;
  }
  const { chain, date, coverage } = body;
  return (
    <div className="min-w-0 space-y-5">
      <section aria-label={`${label}这一天`} className="min-w-0">
        {body.behind && <p className="mb-1.5 text-body text-warn" role="status">{body.behind}</p>}
        <p className="text-title leading-relaxed text-1">{chainHeadline(chain)}。</p>
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1.5 text-caption text-2">
          <span className="inline-flex items-center gap-2">近 {chain.trend.length} 日涨停 <TrendBars trend={chain.trend} /></span>
        </div>
        {chain.fallen.length > 0 && (
          <p className="mt-1.5 text-caption leading-relaxed text-2">
            跌停 <span className="num text-down">{chain.totals.limit_down}</span>：
            {chain.fallen.map((r, i) => <span key={r.code}>{i > 0 && "、"}<StockLink code={r.code} name={r.name} meta={{ date }} />{r.prev_boards > 0 && <span className="text-3">（上个交易日涨停）</span>}</span>)}
            {chain.totals.limit_down > chain.fallen.length && " 等"}
          </p>
        )}
        {chain.reasons.length > 0 && (
          <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5 text-caption text-3">
            <span>涨停原因</span>
            {shownReasons(chain.reasons).map((r) => (
              <Link key={r.tag} to={themeHref(r.tag, date)} className="rounded-xs bg-layer px-1.5 py-0.5 text-2 transition-colors hover:bg-selected hover:text-1">
                {r.tag} <span className="num text-3">{r.count}</span>
              </Link>
            ))}
          </div>
        )}
      </section>

      <SegmentMap stages={chain.stages} />

      {(chain.lead.length > 0 || chain.follow) && <div className={`grid min-w-0 gap-3 ${chain.lead.length > 0 && chain.follow ? "xl:grid-cols-2" : ""}`}>
      {chain.lead.length > 0 && (
        <Panel title="链上前排" info={<InfoButton label="前排怎么定">龙一是这条链上连板最多的（同板数看谁首封早），龙二次之，领涨是涨幅第一的；另列首封最早、近 5 日涨停最多的。都是当天已经发生的事实，不是买卖建议。</InfoButton>}>
          <ul className="divide-y divide-line">{chain.lead.map((r) => <ChainStockRow key={r.code} row={r} date={date} showSegments />)}</ul>
        </Panel>
      )}
      {chain.follow && <FollowPanel follow={chain.follow} date={date} live={body.live} />}
      </div>}

      {/* 各阶段的卡连着排（阶段名写在卡上），只有一个环节的阶段不在旁边空一大片 */}
      <section aria-label="各环节" className="grid min-w-0 items-start gap-3 md:grid-cols-2 xl:grid-cols-3">
        {chain.stages.flatMap((stage) => stage.segments.map((g) => (
          <SegmentCard key={g.name} sectorKey={sectorKey} stage={stage.name} segment={g} date={date} target={target === segmentAnchor(g.name)} />
        )))}
      </section>

      {chain.rest && chain.rest.stat.stocks > 0 && <RestBlock sectorKey={sectorKey} rest={chain.rest} date={date} />}

      {coverage && coverage.market_limit_up > 0 && (
        <section aria-label="这些链之外" className="min-w-0 text-caption leading-relaxed text-2">
          全市场涨停 <span className="num text-1">{coverage.market_limit_up}</span> 只，其中 <span className="num text-1">{coverage.on_chains}</span> 只在这里的产业链上。
          {coverage.uncovered.length > 0 && <> 不在链上的集中在{" "}
            {coverage.uncovered.map((u, i) => <span key={u.code}>{i > 0 && "、"}{u.name} <span className="num">{u.limit_up}</span> 只（{u.stocks.map((s) => s.name).join("、")}{u.limit_up > u.stocks.length ? " 等" : ""}）</span>)}。</>}
          {" "}<Link to={body.live ? "/watch" : `/shortline/themes${date ? `?date=${date}` : ""}`} className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">{body.live ? "去盯盘看全部题材" : "去题材页看全貌"}</Link>
        </section>
      )}

      {body.notes.length > 0 && <ul className="space-y-1 text-caption text-3">{body.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    </div>
  );
}
