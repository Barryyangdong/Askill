/**
 * AI 复盘和周报资料里的题材按题材线数:和复盘首屏、题材页同一份排行(./theme_lines.ts)。
 *
 * 为什么:资料包原来直接放取数层按单个涨停原因标签归的组,稿子写的主线和页面对不上 ——
 * 2026-12-21 页面写「机器人 21 家」,稿子写「数据安全 12 只」;12-24 页面 36 家,稿子 19 只。
 *
 * 做法:近 5 个交易日的连板天梯并成线(./theme_line_day.ts),把「题材轮动」「当日题材」两份证据换成按线数的。字段、单位、说明的写法都不变,
 * 后面由程序推梯队、对龙虎榜、对重合的那几步(review.ts 的 withThemeTiers 等)照旧;每条线另写明今天并了哪几种原因写法。
 * 当天的天梯或涨停原因没取到、列不出前几天是哪几天时,两份原样不动(按单个标签),并写进缺口。
 */
import type { Evidence, Fetched } from "./review.ts";
import type { DayLines } from "./theme_line_day.ts";
import { isMain, MAIN_FEW, MAIN_MIN, MAIN_SHARE, type LineBook } from "./theme_lines.ts";

/** 拼一条证据(review.ts 的 synthEvidence):两个文件互相引用会成环,由调用方传进来 */
type Synth = (date: string, field: string, record_key: string, value: unknown, unit: string, note?: string, period?: string) => Evidence;

/** 资料包里放几条:今天的前几条,另加昨天有、今天退下来的几条(和取数层那两份的条数一样);昨天热、今天降温的最多点几条的名 */
const TREE_SHOWN = 6, ROTATION_SHOWN = 8, FADED_SHOWN = 4, COOLED_SHOWN = 3;
/** 一条线最多写几种原因写法、几只票 */
const WAYS_SHOWN = 8, MEMBERS_SHOWN = 8;
/** 周报放几条线;同一条线连着几天是主线才算走出来了(那一段第一句就问有没有) */
const WEEK_SHOWN = 8, WEEK_RUN = 3;

/**
 * 昨天热、今天掉了一半以上的线,掉得多的在前。和题材页写「降温」同一条规则(./theme_line_tree.ts 的 stateOf)。
 * 轮动只放今天靠前的几条,昨天最热的那条退了反而看不见:2026-12-21 海南自贸港从 8 只掉到 1 只,稿子说的退潮却只有电力(3 只变 0 只)。
 */
const cooledLines = ({ book }: DayLines) => book.rows.filter((r) => !r.event && (r.prev ?? 0) >= 4 && r.today * 2 <= r.prev!)
  .sort((a, b) => (b.prev! - b.today) - (a.prev! - a.today)).slice(0, COOLED_SHOWN).map((r) => `${r.tag}从昨天 ${r.prev} 只掉到今天 ${r.today} 只`).join("、");

/** 「题材轮动」换成按线数的 */
export function rotationByLine(rotation: Fetched, lines: DayLines, synth: Synth): Fetched {
  const { book, date } = lines, cooled = cooledLines(lines);
  const rows = book.rows.filter((r) => !r.event), up = rows.filter((r) => r.today > 0 && !r.inside), gone = rows.filter((r) => !up.includes(r));
  const shown = [...up.slice(0, ROTATION_SHOWN), ...gone.slice(0, FADED_SHOWN)], span = `${book.dates[0]}..${date}`;
  const some = rows.length > shown.length ? `今天的前 ${Math.min(up.length, ROTATION_SHOWN)} 条${gone.length ? `和昨天有、今天退下来的 ${Math.min(gone.length, FADED_SHOWN)} 条` : ""}` : "";
  return {
    ...rotation, source: { ...rotation.source, title: "题材轮动(近 5 个交易日每条题材线每天的涨停只数、连续几天)" },
    listed: some ? `一共 ${rows.length} 条题材线,这里列了${some}` : undefined,
    evidence: [
      ...(cooled ? [synth(date, "rotation_cooled", "", cooled, "text", "昨天 4 只以上、今天剩一半或更少的才算,掉得多的在前")] : []),
      ...shown.flatMap((r) => [
        ...r.series.flatMap((n, i) => n === null ? [] : [synth(date, "rotation_topic_limit_up", r.tag, n, "只", "这条题材线当天的涨停只数", book.dates[i])]),
        synth(date, "rotation_topic_status", r.tag, r.status, "text", "只由这几天的读数推出,不含对明天的判断", span),
      ]),
    ],
    gaps: [...withoutCap(rotation.gaps), ...(some ? [`题材轮动:共 ${rows.length} 条题材线,资料包只放了${some}`] : [])],
  };
}

/** 「当日题材」换成按线数的;lineTags = 每条线并了哪些标签,后面按标签对名单时用 */
export function themesByLine(themes: Fetched, { tree, book, date }: DayLines, synth: Synth): Fetched {
  const up = tree.themes.filter((t) => t.limit_up > 0), shown = up.slice(0, TREE_SHOWN);
  const count = `按题材线归组(同一条线的几种涨停原因写法并在一起,一只票只数一次;一只票可以属于几条线);昨日 = ${book.dates.at(-2)}`;
  return {
    ...themes, source: { ...themes.source, title: "当日题材(按题材线)" }, lineTags: new Map(tree.themes.map((t) => [t.tag, t.tags])),
    listed: up.length > shown.length ? `今天有涨停的题材线一共 ${up.length} 条,这里列了涨停最多的 ${shown.length} 条` : undefined,
    evidence: [
      ...(tree.concentration === null ? [] : [synth(date, "topic_concentration", "", tree.concentration, "小数", "第一条题材线的涨停只数 ÷ 全部涨停")]),
      ...shown.flatMap((t) => {
        const ways = book.facts(t.tag, date)?.parts ?? [];
        return [
          synth(date, "topic_state", t.tag, t.state, "text", "只由已发生的读数推出,不含对明天的判断"),
          synth(date, "topic_limit_up", t.tag, t.limit_up, "只", count),
          synth(date, "topic_consec_boards", t.tag, t.consec_boards, "只"),
          synth(date, "topic_highest", t.tag, t.highest, "板"),
          ...(t.broken_rate === null ? [] : [synth(date, "topic_broken_rate", t.tag, t.broken_rate, "小数", "炸板 ÷ (涨停 + 炸板)")]),
          ...(t.first_seal ? [synth(date, "topic_first_seal", t.tag, t.first_seal, "text", "这条线第一只涨停的首封时间(HHMMSS)")] : []),
          ...(t.continuation_rate === null ? [] : [synth(date, "topic_continuation_rate", t.tag, t.continuation_rate, "小数")]),
          ...(ways.length > 1 ? [synth(date, "topic_ways", t.tag, `${ways.slice(0, WAYS_SHOWN).map((w) => `${w.tag} ${w.count} 只`).join("、")}${ways.length > WAYS_SHOWN ? ` 等 ${ways.length} 种` : ""}`, "text",
            "都是这一条线,程序已经并在一起数过;一只票可以有几种写法,这里的只数不能相加")] : []),
          synth(date, "topic_members", t.tag, t.members.slice(0, MEMBERS_SHOWN).map((m) => `${m.name}（${m.code}）${m.label ?? `${m.boards}板`}`).join("、"), "text", `按板数从高到低排的前 ${MEMBERS_SHOWN} 只`),
        ];
      }),
    ],
    gaps: [...withoutCap(themes.gaps), ...(up.length > shown.length ? [`当日题材:今天有涨停的题材线排前 ${shown.length} 条的放进来了,后面的没放`] : [])],
  };
}

/** 那天的题材线,涨停多的在前;公司自己的事、票全在另一条线里的不算(窗口最后一天就是题材页的排行) */
function linesOn(book: LineBook, date: string): { tag: string; n: number; codes: Set<string> }[] {
  const i = book.dates.indexOf(date), names = new Set(book.lines.map((l) => l.name));
  return book.all.filter((r) => names.has(r.tag) && !r.event && (r.series[i] ?? 0) > 0 && !book.insideOn(r.tag, date))
    .sort((a, b) => b.series[i]! - a.series[i]!).map((r) => ({ tag: r.tag, n: r.series[i]!, codes: new Set(book.facts(r.tag, date)?.codes) }));
}

/** 那天全市场最高的几只(2 板以上才算);全是首板为空 */
function topOf(book: LineBook, date: string) {
  const day = book.days.find((d) => d.date === date)!, top = Math.max(0, ...day.stocks.map((s) => s.boards));
  return { top, stocks: top < 2 ? [] : day.stocks.filter((s) => s.boards === top) };
}

/** 最高的几只各在哪条线里。when = 那天怎么称呼:日报说「今天」,周报说「当天」 */
function highestOn(book: LineBook, date: string, when: "今天" | "当天"): string {
  const { top, stocks } = topOf(book, date), shown = stocks.slice(0, 3), lines = linesOn(book, date);
  const text = shown.map((s) => {
    const at = lines.findIndex((l) => l.codes.has(s.code)), line = lines[at];
    if (!line) return `${s.name} ${top} 板,${s.tags.length ? `原因写的是「${s.tags.join("+")}」,没有归进哪条题材线` : "没有涨停原因,说不出属于哪条线"}`;
    return `${s.name} ${top} 板,在「${line.tag}」这条线里(${when} ${line.n} 只,${at === 0 ? `${when}涨停最多的就是它` : `${when}涨停最多的是「${lines[0]!.tag}」${lines[0]!.n} 只`})`;
  }).join(";");
  return `${text}${stocks.length > shown.length ? `;同是 ${top} 板的共 ${stocks.length} 只` : ""}`;
}

/** 全市场最高的几只各在哪条线里:龙头段要说最高标在不在主线上,它的原因写的常常是线里的一个分支(「机器人关节模组壳体」),看名字对不出来 */
export function highestByLine({ book, date }: DayLines, synth: Synth): Evidence[] {
  const text = highestOn(book, date, "今天");
  return text ? [synth(date, "highest_line", "", text, "text", "程序按涨停名单对的")] : [];
}

/**
 * 周报「题材轮动」的资料:有没有哪条线连着几天是主线、每天涨停最多的是哪条、本周最强的几条逐日几只、最高标换没换。
 * 一周最多 5 个交易日,题材页那个窗口正好装得下,数和页面的矩阵一样。
 *
 * 为什么不逐天放取数层的前几个标签:2026-12-21 到 12-25 机器人五天都是当天最多(21、10、4、36、4 只),
 * 按单个标签数,第一名是数据安全、人形机器人、算力租赁、人形机器人、AI安全,照着写就成了每天换方向。
 */
export function weekByLine({ book }: DayLines, week: readonly string[], synth: Synth): { lines: Evidence[]; leaders: Evidence[]; gaps: string[]; listed: string | undefined } {
  const last = week.at(-1)!, span = week.length > 1 ? `${week[0]}..${last}` : last;
  const days = week.map((date) => {
    const day = book.days.find((d) => d.date === date), known = !!day?.available, lines = known ? linesOn(book, date) : [];
    const n = lines[0]?.n ?? 0, share = n && day!.total ? n / day!.total : null;
    return { date, known, total: day?.total ?? 0, unknown: known ? day!.unknown : 0, lines, n, share, main: isMain(n, share), top: lines.filter((l) => l.n === n).map((l) => l.tag) };
  });
  const seen = days.filter((d) => d.known);

  // 每条线连得最久的那几天:当天涨停最多(并列也算)、够得上主线;断一天、缺一天都重新数
  const open = new Map<string, string[]>(), best = new Map<string, string[]>();
  for (const d of days) {
    const main = new Set(d.main ? d.top : []);
    for (const tag of [...open.keys()]) if (!main.has(tag)) open.delete(tag);
    for (const tag of main) {
      const run = [...(open.get(tag) ?? []), d.date];
      open.set(tag, run);
      if (run.length > (best.get(tag)?.length ?? 0)) best.set(tag, run);
    }
  }
  const most = Math.max(0, ...[...best.values()].map((r) => r.length));
  const longest = [...best].filter(([, r]) => r.length === most).map(([tag, r]) => `${tag}(${r.length > 1 ? `${r[0]} 到 ${r.at(-1)},连续 ${r.length} 个交易日` : r[0]})`).join("、");
  const run = !most ? "没有哪天的题材线够得上主线"
    : most >= WEEK_RUN ? `${longest},每天都是当天涨停最多、够得上主线的题材线`
      : seen.length < WEEK_RUN ? `本周只有 ${seen.length} 个交易日的名单,看不出有没有走满 ${WEEK_RUN} 天;当天涨停最多、够得上主线的是 ${longest}`
        : `没有哪条线连着 ${WEEK_RUN} 个交易日是当天的主线;最长的是 ${longest}`;

  const sum = new Map<string, number>();
  for (const d of days) for (const l of d.lines) sum.set(l.tag, (sum.get(l.tag) ?? 0) + l.n);
  const shown = [...sum].sort((a, b) => b[1] - a[1]).slice(0, WEEK_SHOWN).map(([tag]) => tag);
  const series = shown.map((tag) => {
    const row = book.all.find((r) => r.tag === tag)!, counts = seen.flatMap((d) => { const n = row.series[book.dates.indexOf(d.date)]; return n == null ? [] : [{ date: d.date, n }]; });
    const max = Math.max(...counts.map((c) => c.n)), peak = counts.filter((c) => c.n === max).map((c) => c.date);
    return synth(last, "week_line_series", tag, `${counts.map((c) => `${c.date} ${c.n} 只`).join("、")}${peak.length < counts.length ? `;最多的是 ${peak.join("、")}` : ""}`, "text", "这条题材线每天的涨停只数,和题材页的矩阵一样", span);
  });

  const tops = seen.map((d) => ({ date: d.date, ...topOf(book, d.date) }));
  // 只比两天都有最高标的:全是首板的那天说不上换没换人
  const pairs = tops.slice(1).map((d, k) => [tops[k]!.stocks, d.stocks] as const).filter(([a, b]) => a.length && b.length);
  const changed = pairs.filter(([a, b]) => !b.some((s) => a.some((x) => x.code === s.code))).length;
  const names = tops.map(({ date, top, stocks }) => stocks.length ? `${date} ${stocks.slice(0, 3).map((s) => s.name).join("、")}${stocks.length > 3 ? ` 等 ${stocks.length} 只` : ""} ${top} 板` : `${date} 全是首板`);
  return {
    lines: [
      synth(last, "week_mainline", "", run, "text", "程序按每天的名单数的,并列最多也算;只说已经发生的,不含对下周的判断", span),
      ...seen.filter((d) => d.n).map((d) => synth(last, "week_top_line", "",
        `${d.top.slice(0, 3).join("、")}${d.top.length > 3 ? ` 等 ${d.top.length} 条` : ""}${d.top.length > 1 ? "并列,各" : ""} ${d.n} 只,${d.top.length > 1 ? "各" : ""}占当天全部涨停 ${d.total} 只的 ${Number((d.share! * 100).toFixed(1))}%,${d.main ? "够得上主线" : "没到主线的门槛"}`,
        "text", `主线的门槛和复盘页一样:至少 ${MAIN_MIN} 只,或至少 ${MAIN_FEW} 只且占当天全部涨停 ${MAIN_SHARE * 100}% 以上`, d.date)),
      ...series,
    ],
    leaders: tops.some((d) => d.stocks.length) ? [
      synth(last, "week_leaders", "", `${names.join(";")}${!pairs.length ? "" : changed ? `;换过 ${changed} 次` : ";没换过"}`, "text", "全市场连板最高的那几只;前后两天的最高标没有同一只,算换过一次", span),
      ...tops.filter((d) => d.stocks.length).map((d) => synth(last, "highest_line", "", highestOn(book, d.date, "当天"), "text", "程序按涨停名单对的", d.date)),
    ] : [],
    listed: sum.size > shown.length ? `有涨停的题材线一共 ${sum.size} 条,这里列了一周里涨停最多的 ${shown.length} 条` : undefined,
    gaps: [
      ...days.filter((d) => !d.known).map((d) => `题材线 ${d.date}:当天的涨停名单没取到,那天的题材和最高标没放进来,数连续几天时从它后面重新数`),
      ...seen.filter((d) => d.unknown).map((d) => `题材线 ${d.date}:有 ${d.unknown} 只涨停股没有涨停原因,没归进任何一条线`),
      ...(sum.size > shown.length ? [`本周的题材线:有涨停的一共 ${sum.size} 条,资料包只放了一周里涨停最多的 ${shown.length} 条`] : []),
    ],
  };
}

/** 取数层那份「只放了前几条」说的是单个标签,换成按线数的以后不作数 */
const withoutCap = (gaps: string[]) => gaps.filter((g) => !g.includes("资料包只放了"));
