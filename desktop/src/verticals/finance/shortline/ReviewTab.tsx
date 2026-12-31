import { CohortButton } from "@/shortline/CohortReview";
/**
 * 情绪复盘 · AI 复盘:情绪周期 / 主线 / 龙头与空间 / 资金 四段,最后汇总(定性、要点、昨天写的验证、自选)并给明日验证提建议。
 * 2026-12-07 之前写的版本是情绪 / 资金 / 题材 / 龙虎榜 / 龙头五段,照原样显示。
 * 移植自 Vibe AStock v2.0.0 的五分项复盘。每段只看自己那几块数据、用一个新对话写;写完由程序核对:
 *   - 数字分三档(对得上资料包 / 写了算式且重算通过 / 没有交代出处),算式算错的单独标红 —— 和多空辩论同一套;
 *   - 「查看依据」:正文里引到的每条证据原样列出;引了资料包里没有的编号,也标出来。
 * 后台一段段写,切走页面不会打断;写完自动存一版,不覆盖旧版。
 * 版面(2026-12-07 重做,原来六张等大卡片、每个数后面一个角标、依据默认全展开,一份复盘九屏长、没有重点):
 *   汇总段当头条 —— 一句话定性、三条要点、存疑,下面接「明天看这几个读数」;五个分项各折叠成一行一句结论,
 *   点开看正文;核对明细(数字三档、依据原行)和资料缺口都默认收起。正文里的数点一下看依据,有问题的数标红。
 * 明日验证嵌在日报下面(/shortline/verify 也是这一页,明日验证排在前面):AI 汇总给的建议一键加进去,加完下面立刻重读。
 */
import { parseEvidenceLine, useRegisterEvidence } from "../../../core/ai/evidence";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { JourneyLink as Link } from "@/components/JourneyLink";
import { ArrowDown, ArrowRight, ArrowUp, ChevronRight, FileSearch, Loader2, SquareTerminal, Square } from "lucide-react";
import { backend, callBackend } from "@/lib/backend";
import { hasLlm } from "@/lib/llm";
import { cn } from "@/lib/utils";
import { zhText } from "@/lib/zhText";
import { Button } from "@/components/ui/Button";
import { useAiPage } from "../../../core/ai/pageContext";
import { cleanReason } from "./api";
import { safeArray } from "./format";
import { useShortlineView } from "./useView";
import type { Direction, PlanItem, ReviewAudit, ReviewCondition, ReviewDataChange, ReviewResult, ReviewRun, ReviewStage, SavedReview, VerifyResult } from "./viewTypes";
import { GapsAndSource, ViewSlot } from "./ViewBits";
import { digestStage, plainLine, prettyAmounts } from "./reviewDigest";
import { splitGaps } from "../../../../../orchestrator/src/finance/shortline/review_gaps.ts";
import { nextOpenWord } from "../../../../../orchestrator/src/finance/cn_trading_days.ts";
import { MAX_ITEMS, VERIFY_SUGGESTIONS, VerifyView, usePlanJump, verifySummary } from "./VerifyTab";
import type { ViewTabProps } from "./WeeklyTab";
import { CitedNumber, evidenceText } from "./CitedNumber";
import { ReviewOutline } from "./ReviewOutline";
import { useReviewTiming, type ReviewTiming } from "./reviewTiming";
import { InPageActions, usePageActionSlot } from "./pageActionSlot";
import { Notice } from "@/components/ui/Notice";

/** 写的时候多久查一次进度 */
export const POLL_MS = 3000;

const STATUS_TEXT: Record<ReviewStage["status"], string> = {
  pending: "排队中", running: "在写…", done: "", failed: "没写成", skipped: "跳过", cancelled: "已停止",
};
const DIR_TONE: Record<Direction, string> = { up: "bg-up/15 text-up", down: "bg-down/15 text-down", flat: "bg-layer text-2" };
const DIR_ICON: Record<Direction, typeof ArrowUp> = { up: ArrowUp, down: ArrowDown, flat: ArrowRight };

/** 时间按北京时间写成「10-10 18:25」;认不出就原样 */
export function clock(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** 证据编号:一个或几个连写(「[ev-a]」「[ev-a, ev-b]」「[ev-a][ev-b]」),挨着的算一处 */
const CITE_ONE = String.raw`\[(?:\s*ev-[0-9a-f]{6,}\s*[,，、]?\s*)+\]`;
const CITE = new RegExp(`(${CITE_ONE}(?:\\s*${CITE_ONE})*)`);
/** 证据编号前面紧挨着的那个数(连单位):点它看依据 */
const TAIL_NUM = /(-?\d[\d,]*(?:\.\d+)?\s*(?:%|个百分点|万亿元|亿元|万元|万亿|亿|万|元|连板|板|只|家|个|次|条|倍|名|天)?)\s*$/;
/** 紧跟在依据后面的标点 */
const STOP = /^[，。；：、！？）」』]+/;

/**
 * 一段文字里的证据编号不再打成 [1][2] 角标铺满全文(2026-12-07:一段 50 个角标,读不下去):
 * 编号前面的那个数加虚下划线,悬停或点一下看依据原行;前面不是数的,留一个小圆点。
 * 引了资料包里没有的编号:那个数标红波浪线,后面跟红色问号 —— 这是要让人看见的问题。
 * 数是按钮、圆点是小方块,浏览器会在它们两边断行:后面的标点、圆点前面那个字都和它捆在一起,免得一行以句号打头。
 * 大额金额换成万亿 / 亿显示(prettyAmounts),原值在依据行里。模型常写半角逗号、冒号,挤在汉字中间难读,显示时换成全角(zhText),存下的原文不动。
 */
function citedNodes(text: string, order: Map<string, number>, lineOf: Map<string, string>, fixed = false): ReactNode[] {
  const parts = text.split(CITE).map((p, i) => (i % 2 ? p : zhText(prettyAmounts(p))));
  const out: ReactNode[] = [];
  for (let j = 0; j < parts.length; j += 2) {
    const part = parts[j]!;
    const cite = parts[j + 1];
    if (!cite) { out.push(<Fragment key={j}>{part}</Fragment>); continue; }
    const ids = cite.match(/ev-[0-9a-f]{6,}/g) ?? [];
    const unknown = ids.filter((id) => !order.has(id));
    const notes = [...ids.filter((id) => order.has(id)).map((id) => evidenceText(lineOf.get(id) ?? "")), ...unknown.map(() => "资料里没有它标的这条依据")];
    const m = TAIL_NUM.exec(part);
    const missing = unknown.length > 0;
    const stop = STOP.exec(parts[j + 2] ?? "")?.[0] ?? "";
    if (stop) parts[j + 2] = parts[j + 2]!.slice(stop.length);
    const last = m ? "" : part.slice(-1);
    out.push(<Fragment key={j}>{part.slice(0, m ? m.index : part.length - last.length)}</Fragment>);
    out.push(
      <span key={`${j}n`} className="whitespace-nowrap">
        {m ? <CitedNumber notes={notes} missing={missing} fixed={fixed}>{m[1]}</CitedNumber> : last}
        {missing ? <sup title={notes.join("\n")} className="ml-px font-semibold text-error">?</sup>
          : !m && <CitedNumber notes={notes} missing={false} fixed={fixed}><span role="img" aria-label="依据" className="mx-0.5 inline-block h-1 w-1 rounded-full bg-current align-middle opacity-40" /></CitedNumber>}
        {stop}
      </span>);
  }
  return out;
}

function citeMaps(cited: { id: string; line: string }[]) {
  return { order: new Map(cited.map((c, i) => [c.id, i + 1])), lineOf: new Map(cited.map((c) => [c.id, c.line])) };
}

/** 正文(多段):每段一个 <p>,证据编号按 citedNodes 处理 */
export function CitedText({ text, cited, className }: { text: string; cited: { id: string; line: string }[]; className?: string }) {
  const { order, lineOf } = citeMaps(cited);
  const paras = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  return (
    <div className={cn("space-y-2 text-body leading-relaxed", className)}>
      {paras.map((p, i) => <p key={i}>{citedNodes(p, order, lineOf)}</p>)}
    </div>
  );
}

/** 一句话(标题、要点、折叠行上的结论):不分段。fixed = 所在的行自己要接点击,数只留悬停 */
function CitedLine({ text, cited, fixed }: { text: string; cited: { id: string; line: string }[]; fixed?: boolean }) {
  const { order, lineOf } = citeMaps(cited);
  return <>{citedNodes(text, order, lineOf, fixed)}</>;
}

/** 没给来源的是哪几处(后端 review_numbers.ts 的 LooseItem;2026-12-24 以前的旧稿没有) */
interface LooseItem { raw: string; near: string; miscited?: boolean }

/** 数字核对:三档分开说;算式算错是唯一能断言「错了」的一类,要显眼。「没有交代出处」不等于错 */
export function AuditLine({ a, unknown }: { a?: ReviewAudit; unknown: string[] }) {
  const bad = safeArray<ReviewAudit["bad_math"][number]>(a?.bad_math);
  const loose = safeArray<LooseItem>((a as { loose_items?: LooseItem[] } | undefined)?.loose_items);
  if (!a && !unknown.length) return null;
  return (
    <div className="space-y-1.5 text-micro">
      {bad.length > 0 && (
        <div className="rounded bg-error/[0.07] p-2">
          <Notice tone="error" className="font-semibold text-1">有 {bad.length} 处算式重算对不上（算式是它自己写的）：</Notice>
          <ul className="mt-1 space-y-0.5 font-mono text-2">
            {bad.slice(0, 4).map((b, i) => (
              <li key={i}>「{b.raw}」→ 重算应为 <b className="text-error">{b.recomputed.toFixed(2)}{b.percent ? "%" : ""}</b></li>
            ))}
          </ul>
        </div>
      )}
      {unknown.length > 0 && (
        <Notice tone="error" className="font-semibold text-1">引了 {unknown.length} 个资料包里没有的证据编号（正文里标成红色问号），那几处说法没有出处。</Notice>
      )}
      {a && a.total > 0 && (
        <p className="text-3">
          数字 {a.total} 个：<b className="text-2">{a.bound}</b> 个对得上资料包 ·{" "}
          <b className="text-2">{a.derived}</b> 个写了算式且重算通过 ·{" "}
          <b className={a.loose ? "text-warn" : "text-2"}>{a.loose}</b> 个没给来源
          {a.loose > 0 && <span className="text-3">（不等于错，但这一档没经过核对）</span>}
        </p>
      )}
      {loose.length > 0 && (
        <ul aria-label="没给来源的是这几处" className="space-y-1 text-2">
          {loose.map((x, i) => (
            <li key={i}><b className="num font-medium text-1">{x.raw}</b>{x.miscited ? "（标的那条依据里不是这个数）" : ""}：「{x.near}」</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 折叠行右边的核对小结:有问题才用颜色,没问题只是一行灰字 */
export function CheckBadge({ s }: { s: ReviewStage }) {
  const bad = safeArray(s.audit?.bad_math).length;
  const unknown = safeArray<string>(s.unknown_cites).length;
  const loose = s.audit?.loose ?? 0;
  const total = s.audit?.total ?? 0;
  const [tone, text] = bad ? ["text-error", `${bad} 处算式对不上`]
    : unknown ? ["text-error", `${unknown} 处编号没出处`]
    : loose ? ["text-warn", `${loose} 个数没给来源`]
    : total ? ["text-3", "数字已核对"] : ["", ""];
  if (!text) return null;
  return <span className={cn("num shrink-0 whitespace-nowrap text-micro", tone)}>{text}</span>;
}

/** 核对明细:数字三档 + 引到的依据原行。默认收起 —— 要核对的人自己点开 */
function CheckDetails({ s }: { s: ReviewStage }) {
  const cited = safeArray<{ id: string; line: string }>(s.cited);
  const unknown = safeArray<string>(s.unknown_cites);
  if (!cited.length && !s.audit?.total && !unknown.length && !safeArray(s.audit?.bad_math).length) return null;
  return (
    <details className="mt-3 text-micro">
      <summary className="inline-flex cursor-pointer items-center gap-1 text-3 hover:text-1"><FileSearch className="h-3.5 w-3.5" /> 核对明细 · 查看依据（{cited.length} 条）</summary>
      <div className="mt-2 space-y-2 border-l border-line pl-3">
        <AuditLine a={s.audit} unknown={unknown} />
        {cited.length > 0 && (
          <ol className="space-y-1 leading-relaxed text-3">
            {cited.map((c, i) => <li key={c.id} className="break-words"><span className="num text-1">{i + 1}.</span> {evidenceText(c.line)}</li>)}
          </ol>
        )}
      </div>
    </details>
  );
}

function StatusChip({ s }: { s: ReviewStage }) {
  if (s.status === "done") return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-xs px-1.5 py-0.5 text-micro font-medium",
      s.status === "failed" ? "border border-error/50 text-error" : s.status === "running" ? "bg-selected text-1" : "bg-layer text-3")}>
      {s.status === "running" && <Loader2 className="mr-0.5 inline h-3 w-3 animate-spin" />}{STATUS_TEXT[s.status]}
    </span>
  );
}

/** 没写成 / 跳过的原因(去掉错误码前缀) */
const stageReason = (s: ReviewStage) => s.error && s.status !== "pending" && s.status !== "running" ? zhText(cleanReason(s.error)) : "";

/**
 * 汇总段 = 整份复盘的头条:定性一句话(大字)、要点 3 条、昨天写的验证和自选各一句(没有就不显示)、存疑一句,下面接明天看什么。
 * 旧版没有这几行:定性从第一句取,原文放在下面。
 */
function VerdictNote({ label, text, cited }: { label: string; text: string; cited: { id: string; line: string }[] }) {
  return (
    <div className="flex gap-3 text-body leading-relaxed">
      <dt className="w-[4.75rem] shrink-0 pt-px text-caption text-3">{label}</dt>
      <dd className="min-w-0 text-1"><CitedLine text={text} cited={cited} /></dd>
    </div>
  );
}

export function Verdict({ s, label, children }: { s: ReviewStage; label: string; children?: ReactNode }) {
  const cited = safeArray<{ id: string; line: string }>(s.cited);
  useRegisterEvidence(cited.map((c) => parseEvidenceLine(c.id, c.line)));
  const d = s.status === "done" ? digestStage(s.text) : null;
  return (
    <section aria-label={label} className="panel p-5">
      <div className="flex items-center gap-2 text-caption text-3">
        <span className="font-medium">{label}</span>
        <StatusChip s={s} />
        <span className="flex-1" />
        {d && <CheckBadge s={s} />}
      </div>
      {d ? (
        <>
          <h3 className="mt-1.5 text-page font-semibold text-1"><CitedLine text={d.headline} cited={cited} /></h3>
          {d.points.length > 0 && (
            <ol className="mt-3 space-y-1.5">
              {d.points.map((p, i) => (
                <li key={i} className="flex gap-2.5 text-body leading-relaxed text-1">
                  <span className="num w-3 shrink-0 pt-px text-caption text-3">{i + 1}</span>
                  <span className="min-w-0"><CitedLine text={p} cited={cited} /></span>
                </li>
              ))}
            </ol>
          )}
          {(d.recap || d.mine) && (
            <dl className="mt-4 space-y-1.5 border-t border-line pt-3">
              {d.recap && <VerdictNote label="昨天写的验证" text={d.recap} cited={cited} />}
              {d.mine && <VerdictNote label="我的自选" text={d.mine} cited={cited} />}
            </dl>
          )}
          {d.body && <CitedText text={d.body} cited={cited} className="mt-3 text-2" />}
          {d.watch.length > 0 && (
            <div className="mt-4">
              <p className="mb-1.5 text-caption font-medium text-3">接下来看什么</p>
              <ul className="space-y-1">
                {d.watch.map((w, i) => <li key={i} className="flex gap-2.5 text-body text-1"><ArrowRight className="mt-1 h-3 w-3 shrink-0 text-3" aria-hidden="true" /><span className="min-w-0"><CitedLine text={w} cited={cited} /></span></li>)}
              </ul>
            </div>
          )}
          {d.doubt && (
            <p className="mt-3 flex gap-2 text-caption leading-relaxed text-2">
              <span className="shrink-0 font-medium text-warn">存疑</span>
              <span className="min-w-0"><CitedLine text={d.doubt} cited={cited} /></span>
            </p>
          )}
          <CheckDetails s={s} />
        </>
      ) : (
        <p className={cn("mt-1.5 text-body", s.status === "failed" ? "err-icon text-2" : "text-3")}>
          {stageReason(s) || (s.status === "running" ? "前面几段写完了，正在汇总成今天的定性。" : "汇总在最后写：前面几段写完后，这里是一句话定性、几条要点和下个交易日要看的读数。")}
        </p>
      )}
      {children}
    </section>
  );
}

/** 分项的一行:左边名字,中间一句结论,右边核对小结;点开看正文和依据 */
export function StageRow({ s, open = false }: { s: ReviewStage; open?: boolean }) {
  const cited = safeArray<{ id: string; line: string }>(s.cited);
  useRegisterEvidence(cited.map((c) => parseEvidenceLine(c.id, c.line)));
  const d = s.status === "done" ? digestStage(s.text) : null;
  const name = <span title={s.desc} className="w-[4.75rem] shrink-0 text-body font-medium text-1">{s.label}</span>;
  if (!d) {
    const why = stageReason(s);
    return (
      <div className="flex items-center gap-3 px-4 py-3">
        {name}
        <StatusChip s={s} />
        <span className={cn("min-w-0 flex-1 truncate text-caption", s.status === "failed" ? "err-icon text-2" : "text-3")}>{why || (s.status === "pending" ? s.desc : "")}</span>
      </div>
    );
  }
  return (
    <details open={open} className="group">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 transition-colors hover:bg-layer [&::-webkit-details-marker]:hidden">
        {name}
        <span className="min-w-0 flex-1 truncate text-body text-1 group-open:whitespace-normal"><CitedLine text={d.headline} cited={cited} fixed /></span>
        <CheckBadge s={s} />
        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-3 transition-transform group-open:rotate-90" aria-hidden="true" />
      </summary>
      <div className="px-4 pb-4 sm:pl-[5.25rem]">
        {d.body ? <CitedText text={d.body} cited={cited} className="text-2" /> : null}
        <CheckDetails s={s} />
      </div>
    </details>
  );
}

/**
 * 一份分段 AI 稿的版面(日报、周报共用):汇总在最上面当头条,分项折叠成一行一句结论,缺口收在最下面。
 * 读的顺序就是用的顺序:先知道今天怎么样 → 明天看什么 → 想追问哪一项再点开。
 */
export function ReportLayout({ stages, verdictLabel, conditions, gaps, source }: {
  stages: ReviewStage[]; verdictLabel: string; conditions?: ReactNode; gaps: string[]; source: string;
}) {
  const summary = stages.find((s) => s.id === "summary");
  const parts = stages.filter((s) => s.id !== "summary");
  const [allOpen, setAllOpen] = useState(false);
  const openable = parts.some((s) => s.status === "done");
  return (
    <div className="space-y-4">
      {stages.some((s) => s.status === "cancelled") && <p role="status" className="text-caption text-2">这一版中途停了，只留下已经写完的几段。</p>}
      {summary && <Verdict s={summary} label={verdictLabel}>{conditions}</Verdict>}
      {parts.length > 0 && (
        <section aria-label="分项">
          <div className="mb-1.5 flex items-center justify-between px-1">
            <h3 className="text-caption font-medium text-3">分项 · 点开看依据</h3>
            {openable && (
              <button type="button" onClick={() => setAllOpen((x) => !x)} className="text-caption text-3 transition-colors hover:text-1">
                {allOpen ? "全部收起" : "全部展开"}
              </button>
            )}
          </div>
          <div className="panel divide-y divide-line overflow-hidden p-0">
            {parts.map((s) => <StageRow key={`${s.id}-${allOpen ? 1 : 0}`} s={s} open={allOpen} />)}
          </div>
        </section>
      )}
      <GapsFold gaps={gaps} source={source} />
    </div>
  );
}

/** 资料缺口、取材范围和来源:收起来,写明缺几条;要核对的人点开 */
function GapsFold({ gaps, source }: { gaps: string[]; source: string }) {
  const { missing, scope } = splitGaps(gaps);
  if (!gaps.length) return <GapsAndSource gaps={[]} source={source} />;
  return (
    <details className="px-1 text-micro">
      <summary className="cursor-pointer text-3 hover:text-1">{[missing.length ? `资料缺口 ${missing.length} 条` : "", scope.length ? "取材范围" : "", "数据来源"].filter(Boolean).join(" · ")}</summary>
      <div className="mt-2 space-y-2">
        {missing.length > 0 && <GapsAndSource gaps={missing} source="" />}
        {scope.length > 0 && (
          <div className="leading-relaxed text-2">
            <p className="text-3">取材范围</p>
            <ul>{scope.map((g) => <li key={g}>{zhText(g)}</li>)}</ul>
          </div>
        )}
        <GapsAndSource gaps={[]} source={source} />
      </div>
    </details>
  );
}

type Draft = { metric: string; direction: Direction; reason: string };
/**
 * 把 AI 的建议并进这晚已写的条件:已写过的读数不改(人写的优先),满 MAX_ITEMS 条就不再加。
 * 返回要整晚保存的条件(null = 一条都没加,不用存)和一句给人看的结果。
 * AI 理由里的证据编号去掉再存:明日验证是人看、人改的条件,编号只会是一串看不懂的字。
 */
export function mergeConditions(have: Pick<PlanItem, "metric" | "direction" | "reason">[], conds: ReviewCondition[]): { items: Draft[] | null; text: string } {
  const used = new Set(have.map((x) => x.metric));
  const fresh = conds.filter((c) => !used.has(c.metric));
  const take = fresh.slice(0, Math.max(0, MAX_ITEMS - have.length));
  const parts: string[] = [];
  if (take.length) parts.push(`加了 ${take.length} 条到「明日验证」`);
  if (conds.length - fresh.length) parts.push(`${conds.length - fresh.length} 条的读数这晚已经写过，没改`);
  if (fresh.length - take.length) parts.push(`${fresh.length - take.length} 条超出 ${MAX_ITEMS} 条上限没加`);
  return {
    items: take.length ? [...have.map((x) => ({ metric: x.metric, direction: x.direction, reason: x.reason ?? "" })), ...take.map((c) => ({ metric: c.metric, direction: c.direction, reason: plainLine(c.reason) }))] : null,
    text: parts.join("；"),
  };
}

/** 汇总给的明日验证建议:点一下加进这晚的「明日验证」(已经写过的读数不改,满 8 条就不加) */
export function Conditions({ date, reportId, conds, note, metrics, directions, locked = false, onAdopted }: {
  date: string; reportId?:string; conds: ReviewCondition[]; note: string;
  metrics: ReviewResult["metrics"]; directions: ReviewResult["directions"];
  /** 下一场已开盘竞价,这晚的条件锁了:建议照样给人看,不给「加进明日验证」 */
  locked?: boolean; onAdopted?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!conds.length && !note) return null;
  const label = (k: string) => metrics.find((m) => m.key === k)?.label ?? k;
  const dirLabel = (d: Direction) => directions.find((x) => x.key === d)?.label ?? d;
  const adopt = async () => {
    setBusy(true); setMsg(null);
    try {
      const v = await backend.shortlineView<VerifyResult>("shortline_verify", { date });
      const m = mergeConditions(safeArray<PlanItem>(v.plan?.items), conds);
      if (m.items && reportId) {
        const items=m.items.slice(safeArray<PlanItem>(v.plan?.items).length);
        await callBackend("/view/shortline_verify",{method:"POST",body:JSON.stringify({action:"adopt",date,items,review_id:reportId})});
      } else if (m.items) await backend.shortlineVerifySave(date, m.items);
      setMsg({ ok: true, text: m.text });
      if (m.items) onAdopted?.();
    } catch (e) {
      setMsg({ ok: false, text: `没加上：${zhText(cleanReason(e instanceof Error ? e.message : String(e)))}` });
    } finally { setBusy(false); }
  };
  return (
    <div className="mt-5 border-t border-line pt-4">
      <p className="mb-2 text-caption font-medium text-3">{conds.length ? `${nextOpenWord(date)}看这几个读数` : "明日验证"}</p>
      {conds.length > 0 && (
        <ul className="grid gap-2 sm:grid-cols-2">
          {conds.map((c) => {
            const Icon = DIR_ICON[c.direction];
            return (
              <li key={c.metric} className="rounded bg-layer px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <span className="text-body font-medium text-1">{label(c.metric)}</span>
                  <span className={cn("inline-flex items-center gap-0.5 rounded-xs px-1.5 py-0.5 text-micro font-medium", DIR_TONE[c.direction])}><Icon className="h-3 w-3" aria-hidden="true" />{dirLabel(c.direction)}</span>
                </div>
                {c.reason && <p className="mt-1 text-caption leading-relaxed text-2">{plainLine(c.reason)}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {note && <p className="mt-2 text-micro text-3">{zhText(note)}</p>}
      {conds.length > 0 && locked && <p className="mt-2 text-micro text-3">下一个交易日已开盘竞价，这晚的条件锁了，建议只作参考。</p>}
      {conds.length > 0 && !locked && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={adopt} disabled={busy}>
            {busy ? "加入中…" : "加进明日验证"}
          </Button>
          <span className="text-micro text-3">下一个交易日收盘后自动对账，在「明日验证」里改。</span>
          {msg && <span role="status" className={cn("text-caption", msg.ok ? "text-2" : "err-icon text-error")}>{msg.text}</span>}
        </div>
      )}
    </div>
  );
}

type Shown = Pick<SavedReview, "date" | "settled" | "ai" | "gaps" | "conditions" | "conditions_note" | "imported"> & { reportId?:string; stages: ReviewStage[]; when: string; changes?: ReviewDataChange[] };

/**
 * 这一版生成以后它用到的数据哪儿变了(后端拿这一版存下的数据指纹和现在的快照比好的),写成一句话;没变、旧版没指纹是 null。
 * 日报和周报共用。例:这版复盘生成后，涨停池补全了（多了 3 只），龙虎榜也更新过，可以重新生成一版。
 */
export function dataChangeNote(changes: ReviewDataChange[] | undefined, noun: string): string | null {
  const list = safeArray<ReviewDataChange>(changes);
  if (!list.length) return null;
  const count = (c: ReviewDataChange) => (c.more ? `（${c.more > 0 ? "多" : "少"}了 ${Math.abs(c.more)}${c.unit ? ` ${c.unit}` : ""}）` : "");
  const clauses = [
    ...list.filter((c) => c.what === "filled").map((c) => `${c.name}补全了${count(c)}`),
    ...list.filter((c) => c.what === "appeared").map((c) => `${c.name}现在取到了`),
  ];
  const updated = list.filter((c) => c.what === "updated").map((c) => `${c.name}${count(c)}`);
  if (updated.length) {
    const names = updated.length > 4 ? `${updated.slice(0, 4).join("、")} 等 ${updated.length} 项` : updated.join("、");
    clauses.push(`${names}${clauses.length ? "也" : ""}更新过`);
  }
  return `这版${noun}生成后，${clauses.join("，")}，可以重新生成一版。`;
}

/** 数据变过的提示:放在这一版正文上方 */
export function DataChangeNote({ changes, noun }: { changes?: ReviewDataChange[]; noun: string }) {
  const note = dataChangeNote(changes, noun);
  return note ? <p role="status" className="warn-icon text-caption text-warn">{note}</p> : null;
}

const SOURCE = "AI 按这一天和近 10 个交易日的情绪、连板天梯、题材轮动与快讯、龙虎榜、资金数据写，并回看昨天写的明日验证（和其余分页同源）；数字和证据编号由程序核对";
/** 旧版导入的那几版:新版没有重算,不能说「由程序核对」 */
const IMPORTED_SOURCE = "旧版 Vibe AStock 当时写的复盘，原文照搬；证据编号对照的是旧版当时的资料包，数字没有重算";

/** 谁写的：接的是哪家 AI；旧版导入的写当时那家 */
export const writtenBy = (ai: string): string => (ai ? `${ai} 写` : "");

/** 日报页把明日验证的锁定状态和「加进去以后重读」接进来 */
export interface PlanLink { locked: boolean; onAdopted: () => void }

export function ReviewBody({ v, r, plan }: { v: Shown; r: ReviewResult; plan?: PlanLink }) {
  const summary = v.stages.find((s) => s.id === "summary");
  return (
    <div className="space-y-3">
      <p className="text-micro text-3">{[writtenBy(v.ai), v.when].filter(Boolean).join(" · ")}</p>
      <DataChangeNote changes={v.changes} noun="复盘" />
      {v.settled === false && (
        <p role="status" className="warn-icon text-caption text-warn">写的时候 {v.date} 还没收盘，里面的数字后来可能变了；收盘后可以再写一版。</p>
      )}
      <ReportLayout stages={v.stages} verdictLabel="今日定性" gaps={safeArray<string>(v.gaps)} source={v.imported ? IMPORTED_SOURCE : SOURCE}
        conditions={summary?.status === "done" ? (
          <Conditions date={v.date} reportId={v.reportId} conds={safeArray<ReviewCondition>(v.conditions)} note={v.conditions_note} metrics={safeArray(r.metrics)} directions={safeArray(r.directions)}
            locked={plan?.locked} onAdopted={plan?.onAdopted} />
        ) : undefined} />
    </div>
  );
}

const fromRun = (x: ReviewRun): Shown => ({ ...x, when: `${clock(x.started_at)} 开始` });
export const fromSaved = (x: SavedReview): Shown => ({ ...x, reportId:x.id, stages: safeArray<ReviewStage>(x.sections), when: `${clock(x.finished_at || x.created_at)} 写完`, changes: safeArray<ReviewDataChange>(x.data_changes) });

/** 刚结束但没存下来的那次:说清为什么 */
export function unsavedNote(x: ReviewRun): string | null {
  if (!x.done || x.saved_id) return null;
  if (x.outcome === "cancelled") return `${clock(x.started_at)} 开始的那次停得太早，一段都没写完，没存。`;
  if (x.save_error) return `${clock(x.started_at)} 开始的那次写完了但${zhText(x.save_error)}。`;
  const why = x.stages.map((s) => s.error).find(Boolean);
  return `${clock(x.started_at)} 开始的那次一段都没写成，没存${why ? `：${zhText(cleanReason(why))}` : ""}。`;
}

/**
 * 页面显示哪一份:有写好的版本就看它(没选 = 最新),正在重写也不撤下;第一次写、还没有版本时看正在写的那次。
 * Agent 面板的上下文用同一个函数取,页面和发给 AI 的始终是同一份(2026-10-11 审计)。
 */
export function shownReview(r: ReviewResult, pick: string | null): { running: ReviewRun | null; saved: SavedReview | null; index: number } {
  const running = safeArray<ReviewRun>(r.runs).find((x) => !x.done) ?? null;
  const versions = safeArray<SavedReview>(r.versions);
  const i = Math.max(0, versions.findIndex((x) => x.id === pick));
  return { running, saved: versions[i] ?? null, index: i };
}

/**
 * 日报和周报共用的「写一版 / 停止」那一块:按钮、写到第几段、没接 AI、出错、上一次没存下来。
 * start / stop 由各自页面给(调的后端动作不同)。
 */
export function useRunActions(start: () => Promise<unknown>, stop: () => Promise<unknown>, onStarted: () => void, onChanged: () => void) {
  const [needConfig, setNeedConfig] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, after: () => void) => {
    setBusy(true); setErr(null);
    try { await fn(); after(); onChanged(); }
    catch (e) { setErr(cleanReason(e instanceof Error ? e.message : String(e))); }
    finally { setBusy(false); }
  };
  return {
    needConfig, busy, err,
    start: () => { if (!hasLlm()) { setNeedConfig(true); return; } setNeedConfig(false); void run(start, onStarted); },
    stop: () => { void run(stop, () => {}); },
  };
}

/** 重写时旧版还在下面:一行说清新版写到哪、写完会怎样 */
export function RewriteProgress({ run }: { run: ReviewRun }) {
  return (
    <div role="status" className="border-l-2 border-line-strong pl-3 text-caption text-2">
      <p>新的一版正在写，写完自动换上来。下面是上一版。</p>
      <p className="mt-0.5 flex flex-wrap gap-x-4 text-3">
        {run.stages.map((s) => <span key={s.id}>{s.label} {s.status === "done" ? "写好了" : STATUS_TEXT[s.status]}</span>)}
      </p>
    </div>
  );
}

export function RunControls({ running, startLabel, startIcon, a, date, noun, lastUnsaved, extra, timing, quiet = false }: {
  running: ReviewRun | null; startLabel: string; startIcon: ReactNode; date: string; noun: string; lastUnsaved: string | null;
  /** 这一天能不能写、资料到了哪一步 */
  timing?: ReviewTiming;
  /** 这一页的主操作不是它(明日验证):按钮用描边样式,一屏只留一个实底 */
  quiet?: boolean;
  a: ReturnType<typeof useRunActions>;
  /** 和按钮同一行、靠右的东西(版本条) */
  extra?: ReactNode;
}) {
  // 在复盘页里：主按钮画到页头工具栏（刷新旁边）；单独渲染时原地一行
  const slot = usePageActionSlot();
  const closed = timing?.closed ?? null;
  const note = running ? null : closed ?? timing?.note ?? null;
  const startButton = <Button variant={quiet ? "secondary" : "primary"} onClick={a.start} disabled={a.busy || !!closed} loading={a.busy} icon={startIcon}>{startLabel}</Button>;
  const controls = running ? (
    <>
      <span role="status" className="num inline-flex items-center gap-1.5 whitespace-nowrap text-body text-1">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        正在写 {running.stages.filter((s) => s.status !== "pending" && s.status !== "running").length}/{running.stages.length} 段
      </span>
      <Button size={slot ? "md" : "sm"} variant="secondary" onClick={a.stop} disabled={a.busy} icon={<Square />} title="已经写完的几段会留下">停止</Button>
    </>
  ) : startButton;
  return (
    <div className={slot && !extra && !note && !a.needConfig && !a.err && !(lastUnsaved && !running) ? "hidden" : undefined}>
      <InPageActions slot={slot}>{controls}</InPageActions>
      {note && <p role="status" className={cn("text-caption text-2", (!slot || extra) && "mb-2")}>{note}。</p>}
      {(!slot || extra) && <div className="flex flex-wrap items-center gap-2">
        {!slot && controls}
        {extra && <div className="ml-auto min-w-0">{extra}</div>}
      </div>}
      {a.needConfig && (
        <div className="mt-3 text-body text-2 alert-warn">
          还没有接入 AI。<Link context={{date}} to="/settings" className="text-1 underline underline-offset-2">先接入 AI</Link>，之后再来写{noun}。
        </div>
      )}
      {a.err && <p role="alert" className="mt-3 text-caption text-error err-icon">{a.err}</p>}
      {!running && lastUnsaved && <p role="status" className="mt-2 text-caption text-warn">{lastUnsaved}</p>}
    </div>
  );
}

/** 写过几版时的版本条:最新在前,点哪版看哪版(旧版只读,不覆盖) */
export function VersionBar<T extends { id: string; finished_at?: string; created_at?: string }>({ versions, shownId, onPick, label, lead, text }: {
  versions: T[]; shownId: string; onPick: (id: string) => void; label: string; lead: string; text: (x: T) => string;
}) {
  if (versions.length < 2) return null;
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1 text-caption">
      <span className="text-3">{lead}</span>
      {versions.map((x, i) => (
        <button key={x.id} type="button" aria-pressed={x.id === shownId} onClick={() => onPick(x.id)}
          className={cn("num h-6 rounded border px-2 transition-colors", x.id === shownId ? "border-accent/60 bg-accent/10 text-1" : "border-line-strong text-2 hover:bg-layer hover:text-1")}>
          {text(x)}{i === 0 ? "（最新）" : ""}
        </button>
      ))}
    </div>
  );
}

export function ReviewView({ r, onChanged, pick: pickProp, onPick, plan, timing, quiet }: { r: ReviewResult; onChanged: () => void; pick?: string | null; onPick?: (id: string | null) => void; plan?: PlanLink; timing?: ReviewTiming; quiet?: boolean }) {
  const runs = safeArray<ReviewRun>(r.runs);
  const versions = safeArray<SavedReview>(r.versions);
  const lastUnsaved = runs.filter((x) => x.done).map(unsavedNote).find((x) => x !== null) ?? null;
  // 选中的版本由外层(ReviewTab)管,好让 Agent 面板拿到同一份;单独渲染时自己管
  const [ownPick, setOwnPick] = useState<string | null>(null);
  const pick = pickProp !== undefined ? pickProp : ownPick;
  const setPick = onPick ?? setOwnPick;
  const { running, saved: shown } = shownReview(r, pick);
  const a = useRunActions(() => backend.shortlineReviewStart(r.date), () => running ? backend.shortlineReviewCancel(running.id) : Promise.resolve(), () => setPick(null), onChanged);

  const startLabel = versions.length ? "再写一版" : `让 AI 复盘 ${r.date}`;
  return (
    <div className="space-y-4">
      <RunControls running={running} a={a} date={r.date} noun="复盘" lastUnsaved={lastUnsaved} startIcon={<SquareTerminal />} startLabel={startLabel} timing={timing} quiet={quiet}
        extra={!running && shown ? (
          <VersionBar versions={versions} shownId={shown.id} onPick={setPick} label="复盘版本" lead={`这一天写过 ${versions.length} 版：`}
            text={(x) => clock(x.finished_at || x.created_at)} />
        ) : undefined} />

      {running && shown && <RewriteProgress run={running} />}
      {shown ? <ReviewBody v={fromSaved(shown)} r={r} plan={plan} />
        : running ? <ReviewBody v={fromRun(running)} r={r} plan={plan} />
        : <ReviewStart date={r.date} closed={timing?.closed ?? null} />}
    </div>
  );
}

const stageLines = (stages: ReviewStage[]) => stages.map((s) => `【${s.label}】${s.status === "done" ? s.text : STATUS_TEXT[s.status] || "没写成"}`);

/** 给右下角 Agent 面板的页面上下文:页面上正显示的那一份的汇总和各段正文(证据编号原样保留) */
export function reviewSummary(r: ReviewResult, pick: string | null = null): string {
  const { running, saved: v, index } = shownReview(r, pick);
  if (running && !v) return [`${r.date} 的 AI 复盘正在写(${clock(running.started_at)} 开始),页面上是写到一半的这一版:`, ...stageLines(safeArray<ReviewStage>(running.stages))].join("\n");
  if (!v) return `${r.date} 还没写过 AI 复盘。`;
  const n = safeArray<SavedReview>(r.versions).length;
  const which = n > 1 ? `;这一天写过 ${n} 版,这是${index === 0 ? "最新一版" : "用户选的较早一版,不是最新"}` : "";
  const rewriting = running ? ";新的一版正在写,页面上还是这一版" : "";
  const changed = dataChangeNote(v.data_changes, "复盘");
  return [`${r.date} 的 AI 复盘(${clock(v.finished_at || v.created_at)} 写完${which}${rewriting}${v.imported ? ";从旧版导入,原文照搬,数字没按新版规则核对" : ""}):`,
    ...(changed ? [changed] : []), ...stageLines(safeArray<ReviewStage>(v.sections))].join("\n");
}

/** 这一天还没写过:四行说清写出来有什么,主操作是「让 AI 复盘」按钮(复盘页里在页头右侧) */
function ReviewStart({ date, closed }: { date: string; closed: string | null }) {
  return (
    <div className="panel p-4">
      <p className="text-body font-medium text-1">{closed ? `${closed}。` : `${date} 还没写过 AI 复盘。写出来有这些：`}</p>
      {!closed && <>
        <ReviewOutline kind="daily" />
        <p className="mt-1 text-caption text-3">写的时候可以去看别的页面，写完自动存一版，不覆盖旧版。</p>
      </>}
    </div>
  );
}

/**
 * 日报:AI 分段复盘 + 明日验证(昨天写的验证对账、今晚写给下一场的条件、累计战绩)。
 * /shortline/verify(verifyFirst)也是这一页,只是明日验证排在最前;从盘面「写明日验证」过来的再把焦点放进第一个输入。
 */
type ReviewTabProps = ViewTabProps & { verifyFirst?: boolean; focusPlan?: boolean };

export function ReviewTab({ day, verifyFirst = false, focusPlan = false }: ReviewTabProps) {
  // 写的时候隔几秒查一次进度(不带 refresh,只读内存里的状态和台账);标签页藏起来时暂停
  const [st, reload] = useShortlineView<ReviewResult>("shortline_review", day, undefined, {
    refetchInterval: (d) => d && safeArray<ReviewRun>(d.runs).some((x) => !x.done) ? POLL_MS : false,
  });
  const [vst, reloadVerify] = useShortlineView<VerifyResult>("shortline_verify", day, undefined);
  const r = st.state === "done" ? st.data : null;
  const v = vst.state === "done" ? vst.data : null;
  const [pick, setPick] = useState<string | null>(null);
  useEffect(() => { setPick(null); }, [day]);
  const planRef = usePlanJump(focusPlan);
  useAiPage(r || v ? {
    key: `shortline:review:${day}`,
    title: `AI 日报 ${day}`,
    context: [r ? reviewSummary(r, pick) : "", v ? verifySummary(v) : ""].filter(Boolean).join("\n\n"),
    suggestions: ["这份复盘里哪几句证据最弱", "各段之间有没有互相矛盾的地方", VERIFY_SUGGESTIONS[0]!],
  } : null);
  const plan: PlanLink = { locked: Boolean(v?.plan?.locked), onAdopted: reloadVerify };
  const timing = useReviewTiming(day, "daily");
  const report = <ViewSlot st={st} label="AI 复盘">{(d) => <ReviewView r={d} onChanged={reload} pick={pick} onPick={setPick} plan={plan} timing={timing} quiet={verifyFirst} />}</ViewSlot>;
  const verify = (
    <section aria-labelledby="review-verify-title" className="space-y-3">
      <h2 id="review-verify-title" className="text-body font-semibold text-1">明日验证　<CohortButton day={day}/></h2>
      <ViewSlot st={vst} label="明日验证">{(d) => <VerifyView r={d} onSaved={reloadVerify} planRef={planRef} primary={verifyFirst} />}</ViewSlot>
    </section>
  );
  return <div className="space-y-6">{verifyFirst ? <>{verify}{report}</> : <>{report}{verify}</>}</div>;
}
