/**
 * **界面查询声明**(金融垂类):每一屏要哪些数据、在回答什么问题。
 *
 * 🔴 这是"页面不再认识物理端点名"的那一层。前端只说 `page("today")`,
 *    端点 id、参数、分页上限全在这里 —— 端点改名或换源,前端一行不用改,
 *    界面上也就不会再印出 `em_limit_up_sentiment` 这种东西。
 *
 * 🔴 **今日总览与每日复盘的分工是产品定义,不是排版偏好**:
 *    · 今日总览 = **盘中**。今天在发生什么:指数、情绪、涨停、人气、资金、成交额榜。
 *    · 每日复盘 = **过去**。看的是**已经收完盘的那一天** —— 盘中打开显示上一个交易日,
 *      盘后打开显示今天。半天的盘中数据不是复盘,而且"不完整"这件事从数字上看不出来。
 *    判定不在前端做(用户机器的时区与时钟都不可信),由 `session.ts` 解析后注入。
 */
import type { PageContextDef, PageQueryDef } from "../plugin.ts";
import { calendarFromEnvelope, liveSession, realtimeMatchesReviewDay, resolveSession } from "./session.ts";
import { SHORTLINE_PAGE_QUERIES } from "./shortline/pages.ts";
import { closedReviewBlock } from "./review_business_day.ts";

/** 主要指数 + 宽基 ETF(端点自带默认代码表,这里不重复写死) */
const INDEX_BLOCK = { id: "indices", title: "大盘", note: "A股四大指数 + 美股道指纳指 + 港股恒生与恒生科技;红涨绿跌", endpoint: "tx_quotes_batch", required: true } as const;

/**
 * 行业资金:只要 31 个一级行业,**全取**(只取前几名就看不到净流出那一侧)。
 * 东财的「industry」把一、二、三级混在一张榜里,同一笔钱会出现几次:2026-12-28 净流入前三是「通信设备、通信、通信线缆及配套」。
 */
const BOARD_FLOW_ARGS = { board_type: "industry1", period: "today", top_n: 50 } as const;

/**
 * 东财列表接口(clist)2026-09-22 起成片取不到,板块资金流与成交额榜整块空白 —— 复盘页最下面那几块就是这么坏的。
 * 板块资金流的备源换新浪,**口径不同要说出来**(界面照抄 note)。
 * 成交额榜两家同口径(都按当天成交额排),由取数层 em_turnover_rank 自己换新浪,信封里的 fallback_notes 写明用了候补。
 */
const BOARD_FLOW_FALLBACK = {
  endpoint: "sina_board_flow", args: { board_type: "industry" },
  note: "东财这次没取到,改用新浪板块资金流:新浪自己的行业分类(约 48 个),净额 = 流入 − 流出,和东财「主力净额」不是一个口径,两边的数不要互相比",
} as const;

/**
 * 复盘各屏的整屏存取(定稿的日子进数据仓、今天的读后台常备,见 review_page_store.ts)。
 * 实现晚绑定:那边要用到服务层,顶层导入会经插件注册表绕回本文件;由 register_tasks.ts 加载时绑上。没绑(六阶段 CLI)就照常取数。
 */
type PageStore = NonNullable<PageContextDef["store"]>;
let pageStore: PageStore | null = null;
export function bindReviewPageStore(store: PageStore | null): void { pageStore = store; }
/**
 * 明确要看的日子能不能看:还没到的、不是交易日的直接拒绝,不悄悄换成默认那天。
 * 日历取到了的范围按日历判;更早的、日历没取到的只认周末 —— 拿不准就放行,由各数据源和存档自己核对。
 * 今天还没收盘不在这里拦:照旧显示上一个交易日,并写明原因。
 */
async function checkAskedDay(ctx: Parameters<NonNullable<PageContextDef["guard"]>>[0], day: string): Promise<void> {
  // 用时再加载,原因同下面的 probe
  const [{ ServiceError }, { clockOf, isWeekend }, { cachedCalendar }] =
    await Promise.all([import("../service.ts"), import("./shortline/intraday.ts"), import("./shortline/calendar_cache.ts")]);
  const { day: today, hm } = clockOf(new Date());
  if (day > today) throw new ServiceError("bad_query", `${day} 还没到`);
  const known = cachedCalendar(ctx.dataRoot, today, hm)?.tradingDates ?? [];
  if (known.length && day >= known[0]! ? !known.includes(day) : isWeekend(day)) throw new ServiceError("bad_query", `${day} 不是交易日`);
}

export const FINANCE_PAGE_CONTEXT: PageContextDef = {
  verifyBusinessDate: closedReviewBlock,
  guard: async (ctx, req) => { if (req.requestedDay && req.mode === undefined) await checkAskedDay(ctx, req.requestedDay); },
  store: {
    read: (ctx, req) => pageStore?.read(ctx, req),
    write: (ctx, req, result) => (pageStore ? pageStore.write(ctx, req, result) : result),
  },
  endpoint: "fetch_trade_calendar",
  // 复盘每一页都先解析这个:读存着的当天日历,此刻的时段按北京时间本地现算(见 calendar_cache.ts)
  probe: async (ctx, signal) => {
    // 用时再加载:这两个模块经插件注册表绕回本文件,顶层导入会让插件在初始化前被读
    const [{ fetchEndpoint }, { clockOf, fetchTodayCalendar }] = await Promise.all([import("../service.ts"), import("./shortline/intraday.ts")]);
    const day = clockOf(new Date()).day;
    const facts = await fetchTodayCalendar(ctx, day, fetchEndpoint, signal ?? new AbortController().signal);
    if (!facts) return null;
    return { status: "ok", evidence: Object.entries(facts).map(([field, value]) => ({ field, value })) };
  },
  // 日历端点要一个主体,但只用来定位市场;给一个稳定的大盘股即可
  symbol: "300308",
  unavailable: "拿不到交易日历,无法确定该看哪一天 —— 下面的数据可能不是你以为的那一天",
  // live = 盘中看今天(进行中、收盘前还会变);不选 = 看已经收完盘的那一天
  modes: ["live"],
  resolve: (envelope, mode, day) => {
    const facts = calendarFromEnvelope(envelope as never);
    if (!facts) return null;
    const base = resolveSession(facts);
    const s0 = mode === "live" ? liveSession(base) : { ...base, live: false };
    // 看往日:只能看不晚于默认复盘日的日子(更晚的还没收完盘,不当复盘);盘中「看今天」不接受指定日期
    const s = day && mode !== "live" && day < s0.review_date
      ? { ...s0, review_date: day, review_reason: "按所选日期", intraday: false, live: false }
      : s0;
    /**
     * 同一个"看哪一天",**产出两种写法**,由各块用 `injectAs` 显式挑:
     *   `date`         → `YYYY-MM-DD`(全市场龙虎榜要这个)
     *   `date_compact` → `YYYYMMDD` (涨停情绪 / 涨停梯队要这个)
     *
     * 🔴 写法挑错**不会报错**:上游返回空集,端点如实报「四池皆空」「池为空」
     *    「无龙虎榜数据(非交易日或盘后未更新)」—— 三句都读起来像真实行情,
     *    不像格式不对。实测涨停 77 家因此被显示成 **0 家**,而页面上看不出异常。
     * ⚠️ 哪个端点要哪种,只能真跑一次比证据条数;签名核不出取值写法。
     * ⚠️ 声明了 `injectAs` 就**只注入列出的键** —— 否则多出来的那个会被参数白名单拒掉。
     */
    const compact = s.review_date ? s.review_date.replace(/-/g, "") : s.review_date;
    return {
      values: {
        ...s,
        // 此刻能不能切到"看今天"(只有交易时段能)
        live_available: base.intraday,
        realtime_matches_review_day: realtimeMatchesReviewDay(s),
      },
      inject: { date: s.review_date, date_compact: compact },
    };
  },
};

const MARKET_REVIEW: PageQueryDef = {
  title: "每日复盘",
  intent: "市场处在什么状态:涨跌面与短线情绪、中长线趋势与量能、资金去了哪",
  // 🔴 默认:盘中打开 → 上一个交易日(完整的一天);盘后 → 今天。由后端解析,不让前端按本地时间猜。
  //    用户可在盘中切到 mode=live 看今天(进行中,收盘前还会变)。
  needsContext: true,
  blocks: [
    // ── 短线:当天的涨停 / 跌停 / 接力 ──
    { id: "sentiment", title: "情绪", note: "涨停 / 炸板 / 跌停三个计数", endpoint: "em_limit_up_sentiment", injectContext: true, injectAs: { date_compact: "date" } },
    { id: "zt_pool", title: "涨停梯队", note: "按连板数排;说明栏是取数层原文(含首封时间)", endpoint: "em_zt_pool", injectContext: true, injectAs: { date_compact: "date" } },
    // 昨天涨停的那批今天怎么走 = 打板接力赚不赚钱;晋级(连板)也从这里和今天的涨停池对出来
    { id: "yzt", title: "昨日涨停今日表现", note: "上一个交易日涨停的股票在这一天的涨跌;平均值、红盘比例是按这份名单逐只算的", endpoint: "em_yzt_pool", injectContext: true, injectAs: { date_compact: "date" } },
    { id: "reason", title: "强势股原因", note: "同花顺的题材归因:是市场叙事,不是核验过的因果", endpoint: "ths_hot_reason", injectContext: true, injectAs: { date: "date" } },
    // ⚠️ 要的是**市场级日榜** `em_daily_dragon_tiger`(symbol_kind=none);
    //    `em_dragon_tiger` 是**单只主体**的上榜记录,需要 symbol,放在这一页会永远缺 symbol 报错。
    //    (我先前正是拿错了那个,把它当成"这一页不该有龙虎榜"给删了 —— 删错了。)
    // ⚠️ 这个端点的参数叫 `trade_date`,不是 `date` —— 整包注入过去会 TypeError,
    //    信封 failed、证据 0 条。(它就这么静默失败过一段时间。)
    { id: "dragon", title: "龙虎榜", note: "按净买额排;同一只标的可能因多条上榜理由重复出现", endpoint: "em_daily_dragon_tiger", injectContext: true, injectAs: { date: "trade_date" } },
    // ── 当天快照:下面三个源**只给当天**(不认日期)——
    //    盘中看上一个交易日时,它们是今天的此刻,与本页业务日不是同一天。页面按 realtime_matches_review_day 标出来。
    { id: "breadth", title: "涨跌分布", note: "全市场按涨跌幅分档的家数 + 沪深京三所的涨跌家数与成交额。⚠️ 只给当天:盘中是此刻的快照", endpoint: "em_market_breadth" },
    { id: "board_flow", title: "板块资金流(行业)", note: "主力净额从大到小;全市场口径。⚠️ 此源只给当日:盘中看到的是今天的进行时", endpoint: "em_board_fund_flow", args: BOARD_FLOW_ARGS, fallback: BOARD_FLOW_FALLBACK },
    { id: "turnover", title: "成交额榜", note: "全市场成交最活跃的 20 只;客观榜单,不含推荐。⚠️ 只给当天", endpoint: "em_turnover_rank", args: { top_n: 20 } },
    // ── 中长线:趋势、量能、杠杆、估值(都是按固定公式算的事实,不下判断) ──
    { id: "trend", title: "主要指数中长线", note: "8 条主要指数的 5 / 20 / 60 / 250 日涨跌、年初至今、均线、离一年高点多远 + 沪深两市成交额;按收盘价的固定算法,不是趋势判断", endpoint: "em_market_trend", args: { days: 300 },
      // 截到本页业务日:盘中看上一个交易日时,不把今天没收完的那根算进「当日 / 5 日涨跌」
      injectContext: true, injectAs: { date: "end" } },
    { id: "margin", title: "两融余额", note: "全市场融资融券余额与融资净买入;T 日数据 T+1 才发布", endpoint: "em_market_margin", args: { days: 60 } },
    { id: "valuation", title: "沪深300 估值", note: "中证指数官网指标文件:市盈率与股息率(总股本口径);不含市净率", endpoint: "index_valuation", symbol: "000300" },
    { id: "bond", title: "国债收益率", note: "中债国债收益率曲线(%);和指数股息率放在一起看股债的相对回报", endpoint: "chinabond_yield_curve", args: { curve: "treasury" } },
  ],
};

const CLOSED_MARKET_REVIEW: PageQueryDef = {
  ...MARKET_REVIEW, modes: [], verifyBusinessDate: true,
  blocks: MARKET_REVIEW.blocks.map(block => {
    if (block.id === "breadth") return {
      ...block, endpoint: "cn_market_breadth_history", injectContext: true, injectAs: { date: "date" },
      note: "按复盘交易日读取收盘涨跌家数和涨跌分布。",
    };
    if (block.id === "turnover") return {
      id: block.id, title: block.title, endpoint: "cn_shortline_turnover_top", args: {top: 20},
      injectContext: true, injectAs: { date: "date" }, note: "沪深京 A 股按该交易日成交额排序。",
    };
    if (block.id === "board_flow") return {
      id: block.id, title: block.title, endpoint: "cn_review_industry_close",
      injectContext: true, injectAs: { date: "date" }, note: "按所选交易日读取行业资金榜，覆盖范围见来源说明。",
      fallback: { endpoint: "em_board_fund_flow", args: BOARD_FLOW_ARGS,
        note: "申万一级日榜还没出，先用东方财富同一天的主力净额，同样按一级行业列。" },
    };
    return block;
  }),
};

/**
 * 盘中脉搏：复盘页（只有收盘口径）在顶栏切到「盘中」时用的一小条当天读数 —— 涨停 / 炸板 / 跌停三个计数和涨跌家数。
 * 取自盘中版的那一屏（MARKET_REVIEW，认 mode=live），只要两块，所以很轻；
 * 复盘的其余查询（review_*）声明了 `modes: []`，带 live 去取会被拒，页面改为回落到最近收盘日并显示这一条。
 */
const REVIEW_PULSE: PageQueryDef = {
  ...MARKET_REVIEW,
  title: "盘中脉搏",
  intent: "此刻的市场温度:涨停 / 炸板 / 跌停与涨跌家数(盘中,收盘前还会变)",
  blocks: MARKET_REVIEW.blocks.filter(block => block.id === "sentiment" || block.id === "breadth"),
};

function marketProjection(ids: string[]): PageQueryDef {
  return { ...CLOSED_MARKET_REVIEW, blocks: CLOSED_MARKET_REVIEW.blocks.filter(block => ids.includes(block.id)) };
}

export const FINANCE_PAGE_QUERIES: Record<string, PageQueryDef> = {
  today: {
    title: "今日总览",
    intent: "今天在发生什么 —— 盘中的市场温度",
    blocks: [
      INDEX_BLOCK,
      { id: "sentiment", title: "今日情绪", note: "涨停 / 炸板 / 跌停三个计数", endpoint: "em_limit_up_sentiment" },
      { id: "turnover", title: "成交额榜", note: "全市场成交最活跃的标的;客观榜单,不含推荐", endpoint: "em_turnover_rank", args: { top_n: 20 } },
      { id: "hot", title: "人气榜", note: "东财人气排名 = 关注度,不是资金也不是基本面", endpoint: "em_hot_rank", args: { top: 20 } },
      { id: "board_flow", title: "资金去了哪", note: "主力净额;全市场口径,不等于某一只标的的买卖", endpoint: "em_board_fund_flow", args: BOARD_FLOW_ARGS, fallback: BOARD_FLOW_FALLBACK },
    ],
  },

  market_snapshot: MARKET_REVIEW,
  review_pulse: REVIEW_PULSE,
  review: CLOSED_MARKET_REVIEW,
  review_summary: marketProjection(["breadth", "trend", "sentiment", "zt_pool"]),
  review_limits: marketProjection(["sentiment", "zt_pool"]),
  review_breadth: marketProjection(["breadth"]),
  review_trend: marketProjection(["trend"]),
  review_indicators: marketProjection(["yzt", "reason", "margin", "valuation", "bond"]),
  review_funds: marketProjection(["board_flow", "turnover", "dragon"]),

  signals: {
    title: "产业信号",
    intent: "上下游温度计:产业链本身冷还是热 —— 这些不是本公司的业绩,是它所在的链条",
    blocks: [
      { id: "tw_revenue", title: "台系月营收", note: "法定月披露,滞后约 10 天 —— 追排产最快的硬数据。⚠️ 必须做差分归因,单看一家会归错因", endpoint: "tw_monthly_revenue" },
      { id: "dram", title: "DRAM 现货", note: "社区转录的影子指标,**不是官方一手价**,也不是 HBM 价格", endpoint: "dram_spot_thermo" },
      { id: "commodity", title: "大宗原材料", note: "全市场定价,**不是本公司的采购价**", endpoint: "cn_commodity_futures", collapsed: true },
      { id: "hiring", title: "招聘信号", note: "锚点公司的公开在招岗位 = 招聘意图,**不是产能**;看变化不看绝对值。未接入 ≠ 零岗位", endpoint: "hiring_anchor_signal", collapsed: true },
    ],
  },

  radar: {
    title: "市场资讯",
    intent: "A 股消息台:快讯(三源合流)、新闻联播、外围事件概率 —— 只当线索,不当事实",
    blocks: [
      // 🔴 和页面同一套栏目:页面是「快讯 / 我的票 / 政策与外围」。我的票含持仓,不进这里(持仓不进 AI)
      { id: "flash", title: "快讯", note: "财联社电报 + 东财 7×24 + 华尔街见闻 A 股频道合流去重,北京时间到秒;题材标签与盘面反应见视图 news_desk", endpoint: "cn_news_flash" },
      { id: "cctv", title: "新闻联播", note: "文字稿原文;只陈述原文,不做政策解读", endpoint: "cctv_news", collapsed: true },
      { id: "events", title: "事件概率", note: "预测市场对宏观事件的定价,不是事实也不是预测;页面只显示货币政策、宏观经济、股指大宗三类、未到结算日的合约", endpoint: "macro_probability", collapsed: true },
    ],
  },

  sectors: {
    title: "产业研究",
    intent: "板块之间此刻的强弱与资金流向",
    blocks: [
      { id: "comparison", title: "行业涨跌排名", endpoint: "em_industry_comparison" },
      { id: "board_flow", title: "行业资金流", note: "31 个一级行业的主力净额", endpoint: "em_board_fund_flow", args: BOARD_FLOW_ARGS, fallback: BOARD_FLOW_FALLBACK },
    ],
  },

  // 短线(情绪复盘等)单独一个文件,VR 合并上游时不打架;放在最后,不改原有各页的顺序
  ...SHORTLINE_PAGE_QUERIES,
};
