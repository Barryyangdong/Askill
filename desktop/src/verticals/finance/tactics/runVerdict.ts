/**
 * 回测跑完后的「小结」：把这次回测的几个数连成一句白话，再挑出最该留意的几处。
 * 全部由程序按固定写法从回测数字拼出来，不经过模型，也不下「能不能用」的判断：只说发生了什么、哪里不稳。
 * 数字照抄报告，不重算；报告里没有的读数那一句就不写。每个数说的是什么，照报告的来：
 * - 模式：笔数、胜率、连亏只数已平仓的；区间之后没卖掉的接着记到卖出或行情最后一天，「还没卖的」是记到那天的数；累计收益和回撤只算区间内。
 * - 战法：买入、平仓、胜率是「每个选股日等额买入」那本账的；选股日数、连亏、最大单笔亏损是逐笔样本的，提醒里写明。
 */
import { LOW_SAMPLE_N, fmtMoney, fmtNum, fmtPct, rangeLabel, type ModeRefInfo, type ModeReport, type ModeRunSummary, type RunSummary } from "@/lib/tactics";
import { tunedThrough } from "./TacticHistory";
import type { ReturnPath } from "./returnPath";

export interface Verdict {
  /** 一句话：区间里按规则走下来，结果是多少 */
  headline: string;
  /** 平仓了多少笔、赚钱的占多大比例、还有几只没卖 */
  detail: string;
  /** 最该留意的几处，最多三条；没有就是空的 */
  cautions: string[];
}

const period = (run: { range?: { start: string; end: string } | null; settings: { range: Parameters<typeof rangeLabel>[0] }; trading_days?: number | null }) =>
  `${run.range ? `${run.range.start} 至 ${run.range.end}` : rangeLabel(run.settings.range)}${run.trading_days != null ? `（${run.trading_days} 个交易日）` : ""}`;

/** 前后两段一赚一亏才值得单独说。交易日太少切不出两段时，两段都是空的 */
function splitCaution(split: ModeReport["split"] | undefined, total: number): string | null {
  const a = split?.in_sample?.equity_return_pct, b = split?.out_of_sample?.equity_return_pct;
  if (!split || a == null || b == null || !((a > 0 && b < 0) || (a < 0 && b > 0)) || Math.abs(a - b) < 3) return null;
  const tail = Math.round(split.ratio * 100);
  const front = a > 0;
  const outcome = total > 0 ? `累计为正靠的是${front ? "前" : "后"}一段` : front ? "前一段赚的没盖住后一段亏的" : "后一段赚的没补回前一段亏的";
  return `前 ${100 - tail}% 的交易日 ${fmtPct(a, 2, true)}，后 ${tail}% ${fmtPct(b, 2, true)}，一赚一亏，${outcome}。`;
}

/**
 * 交易只落在很少几个选股日时的那句事实：来自几个选股日、区间共几个交易日（不带句号，后面可以接话）。
 * 只陈述：光凭选股日少，推不出「少数几天决定了结果」。what = 这些选股日数的是哪一批交易
 */
function coverageFact(what: string, covered: number | null | undefined, days: number | null | undefined, count: number): string | null {
  if (covered == null || !days || count < 5 || covered > Math.max(5, days * 0.1)) return null;
  return `${what}只来自 ${covered} 个选股日，区间共 ${days} 个交易日`;
}
const TOO_FEW = "样本太少，这些数说明不了什么。";

/**
 * 盈利是不是靠最赚的几笔撑着：除了最赚的三笔以内，其余合起来是亏的；或者最赚的一两笔就占了一半以上。只是加减，不猜「没买到它们会怎样」。
 * gains = 最赚的几笔，从大到小，和净盈利 net 同一个单位；net 不是正数就不提。through = 区间之后还接着记，这几个数是记到哪天的
 */
function concentration(gains: readonly { name: string; gain: number }[], net: number | null | undefined, hide = false, through: string | null = null): string | null {
  if (net == null || !(net > 0)) return null;
  let sum = 0, half: string | null = null;
  for (let n = 1; n <= Math.min(3, gains.length) && gains[n - 1]!.gain > 0; n++) {
    sum += gains[n - 1]!.gain;
    const names = hide ? "" : `（${[...new Set(gains.slice(0, n).map(g => g.name))].join("、")}）`;
    if (sum > net) return `除了最赚的 ${n} 笔${names}，其余合起来是亏的。`;
    if (!half && n < 3 && sum >= net / 2) half = `${through ? `记到 ${through} 的` : ""}累计盈利里，${sum < net ? Math.min(99, Math.round(sum / net * 100)) : 100}% 来自 ${n} 笔${names}。`;
  }
  return half;
}

/** 只看逐笔统计就能说的几处：累计为正却多数亏、连亏、最大的一笔亏损。模式和战法共用；scope = 这几个数出自哪一批交易 */
function tradeCautions(s: { max_consecutive_losses: number | null; max_loss: number | null }, total: number, winRate: number | null | undefined, scope = ""): (string | null)[] {
  return [
    total > 0 && winRate != null && winRate < 50 ? "赚钱的笔数不到一半，累计仍为正。" : null,
    s.max_consecutive_losses != null && s.max_consecutive_losses >= 5 ? `${scope}最长连续亏了 ${s.max_consecutive_losses} 笔。` : null,
    s.max_loss != null && s.max_loss <= -15 ? `${scope}最大的一笔亏了 ${fmtPct(Math.abs(s.max_loss))}。` : null,
  ];
}

/** 用到了照历史挑过条件的系统战法：回测的又是挑条件时看过的行情，收益会偏高。回测的全是挑完之后的行情就不提 */
function tunedCaution(run: ModeRunSummary, refs: readonly ModeRefInfo[]): string | null {
  const tuned = refs.filter(r => r.enabled && r.experimental);
  if (!tuned.length || (run.range && run.range.start > tunedThrough)) return null;
  return `${tuned.length === 1 ? `「${tuned[0]!.name}」的条件` : `用到的 ${tuned.length} 条系统战法，条件`}是照这段行情挑出来的，收益偏高。`;
}

/** 模式回测的小结。report 是带资金曲线的完整报告，还没取到时只用摘要里的数；refs 是模式里的战法，用来提醒哪些条件是照历史挑的 */
export function modeVerdict(run: ModeRunSummary, report?: ModeReport | null, hide = false, refs: readonly ModeRefInfo[] = []): Verdict | null {
  const cap = run.capital, s = run.stats;
  if (run.status !== "done" || !cap || !s || cap.total_return_pct == null) return null;
  const total = cap.total_return_pct;
  const money = !hide && cap.initial != null && cap.final != null ? `${fmtMoney(cap.initial)} 元变成 ${fmtMoney(cap.final)} 元（${fmtPct(total, 2, true)}）` : `累计 ${fmtPct(total, 2, true)}`;
  const headline = `${period(run)}按这套规则走下来，${money}，期间最深回撤 ${cap.max_drawdown_pct == null ? "没算出来" : fmtPct(Math.abs(cap.max_drawdown_pct))}。`;
  const held = s.holding ?? 0;
  if (!s.n) {
    // 资金没动、也没有还拿着的：确实一笔都没买。否则是买了还没平仓，或平仓的没计入统计（除权算不清的）
    if (!held && !total) return { headline, detail: "区间里一笔都没买成。", cautions: ["没有成交不等于规则没问题：先在完整报告的「样本去向」里看是没有入选、择时没通过，还是开盘买不进。"] };
    return { headline, detail: `区间里没有计入统计的已平仓交易${held ? `，还有 ${held} 只没卖` : ""}。`, cautions: ["没有已平仓的交易，胜率、盈亏比这些数还算不出来。"] };
  }
  // 区间之后还接着记了几天：平仓笔数和没卖的只数都是记到那天的。老记录没有这两项，只说还有几只没卖
  const through = cap.tracked_days ? cap.tracked_through ?? null : null;
  const tail = through ? `；区间之后没卖掉的接着记到 ${through}，${held ? `到那天还有 ${held} 只没卖` : "到那天全部了结"}`
    : !held ? "" : cap.tracked_days === 0 ? `；区间结束时还拿着 ${held} 只` : `；还有 ${held} 只没卖`;
  const detail = `${s.n} 笔已平仓${s.win_rate == null ? "" : `，赚钱的占 ${fmtPct(s.win_rate, 1)}`}${s.profit_loss_ratio == null ? "" : `，平均一笔赚的是一笔亏的 ${fmtNum(s.profit_loss_ratio)} 倍`}${tail}。`;
  const dd = report?.capital.max_drawdown;
  const fewDays = coverageFact("平仓的交易", report?.stats.covered_days ?? s.covered_days, run.trading_days, s.n);
  // 各笔盈亏是记到卖出或行情最后一天的，净盈利也取记到那天的
  const tracked = report?.capital.tracked;
  const few = concentration((report?.attribution?.top_wins ?? []).map(t => ({ name: t.name || t.code, gain: t.pnl })),
    tracked ? tracked.pnl : report?.capital.pnl, hide, tracked?.days ? tracked.through : null);
  // 笔数够、但都挤在不到 5 个选股日里，报告同样标了样本不足：有选股日数就把数带上
  const crowded = s.n >= LOW_SAMPLE_N && !!s.low_sample;
  const cautions = [
    tunedCaution(run, refs),
    s.n < LOW_SAMPLE_N ? `已平仓只有 ${s.n} 笔，不到 ${LOW_SAMPLE_N} 笔，${TOO_FEW}`
      : crowded ? `${fewDays ?? "平仓的交易挤在很少几个选股日里"}，${TOO_FEW}` : null,
    few,
    splitCaution(report?.split, total),
    fewDays && !crowded ? `${fewDays}。` : null,
    dd && dd.pct && !dd.recovered_date ? `最深的那次回撤（${dd.peak_date ?? "—"} 起）到区间结束还没收复。` : null,
    report && report.capital.flat_days_pct >= 60 ? `${fmtPct(report.capital.flat_days_pct, 0)} 的交易日是空仓。` : null,
    ...tradeCautions(s, total, s.win_rate),
  ].filter((x): x is string => !!x).slice(0, 3);
  return { headline, detail, cautions };
}

/** 单条战法回测的小结：每个选股日入选的票等额买入，逐日算净值。nav 是带逐笔贡献的净值账，还没取到时只用摘要里的数 */
export function tacticVerdict(run: RunSummary, nav?: Pick<ReturnPath, "trades"> | null): Verdict | null {
  const s = run.stats;
  if (run.status !== "done" || !s) return null;
  if (s.nav_return_pct == null) {
    // 一笔可结算的样本都没有：原因不止一种，光看这几个数分不出是哪种，只说事实，各种去向有几笔在报告里
    if (!s.n) return {
      headline: `${period(run)}没有一笔可结算的样本。`, detail: "胜率、盈亏比和累计收益都没有数。",
      cautions: ["没有样本的原因不止一种：没有票入选，或入选的都没算进来（开盘涨停买不进、停牌、缺数据、盘中买点没触发、买入后还没卖出）。各有几笔，在完整报告的「样本去向」里。"],
    };
    return {
      headline: `${period(run)}共 ${s.n} 笔样本${s.avg_return == null ? "" : `，平均每笔 ${fmtPct(s.avg_return, 2, true)}`}。`,
      detail: `${s.win_rate == null ? "胜率没算出来" : `赚钱的占 ${fmtPct(s.win_rate, 1)}`}${s.profit_loss_ratio == null ? "" : `，平均一笔赚的是一笔亏的 ${fmtNum(s.profit_loss_ratio)} 倍`}。`,
      cautions: !s.low_sample ? [] : [s.n < LOW_SAMPLE_N ? `只有 ${s.n} 笔样本，不到 ${LOW_SAMPLE_N} 笔，${TOO_FEW}` : "样本挤在很少几个选股日里，这些数说明不了什么。"],
    };
  }
  const closed = s.nav_closed ?? 0;
  const headline = `${period(run)}每个选股日等额买入入选的票，累计 ${fmtPct(s.nav_return_pct, 2, true)}，期间最深回撤 ${s.nav_drawdown_pct == null ? "没算出来" : fmtPct(Math.abs(s.nav_drawdown_pct))}。`;
  // 累计收益算得出来，那本账里就一定买过（一笔没买的那种，累计收益是空的，上面已经写了）。
  // 早先的回测记录没有买入笔数：不拿平仓笔数去猜，不写成「一笔都没买成」
  if (!closed) return { headline, detail: `${s.nav_trades ? `${s.nav_trades} 笔买入，` : ""}还没有一笔平仓。`, cautions: ["没有已平仓的交易，胜率、单笔平均这些数还算不出来。"] };
  const detail = `${s.nav_trades == null ? "" : `${s.nav_trades} 笔买入、`}${closed} 笔已平仓${s.nav_win_rate == null ? "" : `，赚钱的占 ${fmtPct(s.nav_win_rate, 1)}`}${s.nav_avg_return_pct == null ? "" : `，单笔平均 ${fmtPct(s.nav_avg_return_pct, 2, true)}`}。`;
  const fewDays = coverageFact("逐笔样本", s.covered_days, s.total_days ?? run.trading_days, s.n);
  // 平仓笔数够、报告仍标了样本不足：逐笔样本不到 20 笔，或挤在不到 5 个选股日里
  const thin = closed >= LOW_SAMPLE_N && !!s.low_sample;
  const crowded = thin && s.n >= LOW_SAMPLE_N;
  const cautions = [
    closed < LOW_SAMPLE_N ? `平仓只有 ${closed} 笔，不到 ${LOW_SAMPLE_N} 笔，${TOO_FEW}`
      : crowded ? `${fewDays ?? "逐笔样本挤在很少几个选股日里"}，${TOO_FEW}`
      : thin ? `逐笔样本只有 ${s.n} 笔，不到 ${LOW_SAMPLE_N} 笔，${TOO_FEW}` : null,
    concentration((nav?.trades ?? []).map(t => ({ name: t.name || t.code, gain: t.contribution_pp })).sort((a, b) => b.gain - a.gain), s.nav_return_pct),
    fewDays && !crowded ? `${fewDays}。` : null,
    ...tradeCautions(s, s.nav_return_pct, s.nav_win_rate, "逐笔样本里"),
  ].filter((x): x is string => !!x).slice(0, 3);
  return { headline, detail, cautions };
}
