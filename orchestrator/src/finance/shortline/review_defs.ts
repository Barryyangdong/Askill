/**
 * AI 复盘的分段名单。单独成文件:台账种类(ledger_kinds.ts)要拿分段 id 做枚举,不该为此导入取数和调 AI 的代码。
 *
 * 2026-12-07 起按收盘后要回答的问题分段:情绪周期 / 主线 / 龙头与空间 / 资金 + 汇总。
 * 原来按数据目录分的五段(情绪 / 资金 / 题材 / 龙虎榜 / 龙头,移植自 Vibe AStock v2.0.0 的 ROLE_SOURCES)
 * 写出来只是把盘面页上的数再念一遍;旧版存下的记录和旧版导入仍用那几个 id,台账枚举两套都认。
 */
export const REVIEW_SECTIONS = [
  { id: "cycle", label: "情绪周期" },
  { id: "mainline", label: "主线" },
  { id: "leader", label: "龙头与空间" },
  { id: "capital", label: "资金" },
  { id: "summary", label: "汇总" },
] as const;

/** 旧版五段式(2026-12-07 之前写的、旧版 Vibe AStock 导入的):只用来读旧记录和导入,新复盘不再写 */
export const LEGACY_REVIEW_SECTIONS = [
  { id: "sentiment", label: "情绪" },
  { id: "capital", label: "资金" },
  { id: "theme", label: "题材" },
  { id: "dragon_tiger", label: "龙虎榜" },
  { id: "leader", label: "龙头" },
  { id: "summary", label: "汇总" },
] as const;

export type ReviewSectionId = (typeof REVIEW_SECTIONS)[number]["id"];
export type AnyReviewSectionId = ReviewSectionId | (typeof LEGACY_REVIEW_SECTIONS)[number]["id"];
/** 台账里认的分段 id(新旧两套) */
export const REVIEW_SECTION_IDS: AnyReviewSectionId[] = [...new Set([...REVIEW_SECTIONS, ...LEGACY_REVIEW_SECTIONS].map((s) => s.id))];
/** 一版复盘最多几段(旧版六段) */
export const REVIEW_SECTIONS_MAX = Math.max(REVIEW_SECTIONS.length, LEGACY_REVIEW_SECTIONS.length);

/** AI 周报的分段:情绪走势 / 题材轮动 / 验证回看 + 汇总(VA 没有,沿用日复盘那套分段写、程序核对) */
export const WEEKLY_SECTIONS = [
  { id: "trend", label: "情绪走势" },
  { id: "themes", label: "题材轮动" },
  { id: "verify", label: "验证回看" },
  { id: "summary", label: "本周汇总" },
] as const;

export type WeeklySectionId = (typeof WEEKLY_SECTIONS)[number]["id"];
export const WEEKLY_SECTION_IDS: WeeklySectionId[] = WEEKLY_SECTIONS.map((s) => s.id);
export const REVIEW_SECTION_STATUSES = ["done", "failed", "skipped", "cancelled"] as const;
/** 汇总里给明日验证提的建议最多几条 —— 多了就没重点 */
export const MAX_CONDITIONS = 4;
/** 一段正文最多存多少字(超了是模型跑偏,截断并在缺口里说) */
export const SECTION_TEXT_MAX = 20000;
/** 一段里引到的证据最多存几条(「查看依据」用) */
export const CITED_MAX = 80;

/**
 * 资料包和「查看依据」里读数叫什么:取数层的字段名是英文键,模型看见会照抄进正文,用户点开依据也看不懂。
 * 没登记的退回原键名(由测试盯着日报、周报用到的端点都登记了)。
 */
export const FIELD_LABELS: Record<string, string> = {
  limit_up_count: "涨停家数", limit_down_count: "全市场跌停家数", ladder_highest: "最高连板", ladder_note: "板位结构", consec_count: "2 板以上只数",
  broken_rate: "炸板率", broken_pool_count: "炸板只数",
  money_effect_sample: "前一日涨停只数", money_effect_avg_ret: "前一日涨停股当天平均涨跌", money_effect_median_ret: "前一日涨停股当天涨跌中位数",
  money_effect_positive_rate: "前一日涨停股当天上涨比例", money_effect_positive_count: "前一日涨停股当天上涨只数", money_effect_limit_up_again_rate: "前一日涨停股当天再涨停比例", money_effect_coverage_rate: "前一日涨停股取到涨跌的比例",
  promotion_base: "晋级基数", promotion_promoted: "晋级只数", promotion_rate: "晋级率",
  consec_premium_sample: "前一日 2 板以上只数", consec_premium_avg_ret: "前一日 2 板以上当天平均涨跌", consec_premium_median_ret: "前一日 2 板以上当天涨跌中位数", consec_premium_positive_rate: "前一日 2 板以上当天上涨比例",
  loss_sample: "前一日涨停只数", loss_deep5_count: "前一日涨停股当天跌超 5% 只数", loss_deep5_rate: "前一日涨停股当天跌超 5% 比例", loss_deep7_count: "前一日涨停股当天跌超 7% 只数",
  loss_limit_down_count: "前一日涨停股当天跌停只数", loss_worst_ret: "前一日涨停股当天最大跌幅",
  cycle_current_score: "情绪相对分(0 到 1,窗口内比)", cycle_trough_score: "窗口最低相对分", cycle_trough_date: "窗口最低点日期", cycle_day_n: "距窗口最低点第几天",
  cycle_pctile: "情绪在窗口里的位置", cycle_trend: "情绪走向", cycle_window: "窗口长度", cycle_day_score: "当天情绪相对分", cycle_day_limit_up: "当天涨停家数",
  cycle_day_highest_consec: "当天最高连板", cycle_day_broken_rate: "当天炸板率",
  seal_total: "涨停总数", seal_never_broken: "没开过板的涨停只数", seal_never_broken_rate: "没开过板的比例", seal_early: "9:35 前封板只数", seal_late: "14:30 后才封住只数",
  seal_reopened: "开板后回封只数", seal_avg_broken_times: "平均开板次数", seal_ever_opened_rate: "盘中开过板的比例",
  feedback_losers: "前一日涨停的票今天没收涨的", feedback_by_tier: "前一日涨停的票按昨天板位看今天", feedback_count: "前一日涨停按板位的当天结果", feedback_tier_total: "前一日该板位只数", feedback_tier_promotion_rate: "该板位晋级率",
  theme_count: "有涨停的行业数", theme_concentration: "第一行业占涨停比例", theme_limit_up: "行业涨停只数", theme_highest: "行业最高板", theme_broken: "行业炸板只数",
  theme_broken_rate: "行业炸板率", theme_first_seal: "行业首只封板时间", limit_up_by_slot: "按首封时段的涨停只数", event: "关键个股", event_ret: "关键个股涨跌幅",
  board_limit_up: "涨停只数", board_highest: "最高板", board_broken: "炸板只数", board_limit_down: "跌停只数", board_prev_base: "前一日涨停只数", board_promoted: "晋级只数", board_promotion_rate: "晋级率",
  topic_count: "有涨停的题材数", topic_concentration: "第一题材占涨停比例", topic_state: "题材状态", topic_limit_up: "题材涨停只数", topic_first_boards: "题材首板只数",
  topic_consec_boards: "题材 2 板以上只数", topic_highest: "题材最高板", topic_broken: "题材炸板只数", topic_limit_down: "题材跌停只数", topic_broken_rate: "题材炸板率",
  topic_first_seal: "题材首只封板时间", topic_last_seal: "题材最后封板时间", topic_prev_members: "题材前一日涨停只数", topic_prev_still_up: "前一日涨停当天仍涨停只数",
  topic_continuation_rate: "前一日涨停当天仍涨停比例", topic_members: "题材涨停个股", topic_tiers: "题材梯队", topic_dragon: "题材涨停股里上龙虎榜的", topic_overlap: "和其他题材重合的涨停票", topic_ways: "并了哪些写法", highest_line: "最高标在哪条线",
  first_board_count: "首板只数", first_board: "首板", first_board_seal_time: "首封时间", first_board_broken_times: "开板次数", first_board_reason: "涨停原因",
  ladder_tier_count: "该档只数", ladder_tier_base: "该档晋级基数", ladder_tier_promoted: "该档晋级只数", ladder_tier_promotion_rate: "该档晋级率",
  ladder_fell: "前一日涨停当天没接上", ladder_fell_ret: "没接上的当天涨跌幅", ladder_stock: "连板天梯个股", multi_board_today: "前一日 2 板以上的票今天", ladder_highest_change: "最高连板较前一日",
  rotation_topic_limit_up: "题材当天涨停只数", rotation_topic_status: "近 5 日状态", rotation_cooled: "昨天热、今天降温的题材线",
  turnover_amount: "成交额", change_pct: "涨跌幅", turnover_top_up: "成交额前十上涨只数", turnover_top_down: "成交额前十下跌只数", turnover_top_flat: "成交额前十平盘只数", turnover_top_sectors: "成交额前十各属哪个行业", turnover_vs_flow: "成交额前十和行业资金对照",
  index_close: "指数收盘", index_change_pct: "指数涨跌幅", index_ma20: "指数 20 日均线", market_amount_total: "两市成交额", market_amount_ma20: "两市成交额近 20 日均值", market_amount_change: "两市成交额比前一日、比均值",
  market_margin_balance: "两融余额", market_financing_net_buy: "融资净买入",
  board_main_net_today: "行业主力净额", board_main_pct_today: "行业主力净占比", board_change_pct_today: "行业涨跌幅",
  board_net_sw_close: "行业净额", board_net_in_count: "净流入的行业一共", board_net_out_count: "净流出的行业一共",
  board_net_sina: "行业净流入(新浪口径)", board_change_pct_sina: "行业涨跌幅",
  dragon_tiger_market_net_buy: "龙虎榜净买额", dragon_tiger_market_change_pct: "上榜当日涨跌幅", dragon_tiger_market_count: "龙虎榜上榜条数", dragon_tiger_market_stocks: "龙虎榜上榜只数",
  theme_news: "对应快讯", theme_news_lead: "消息到首只封板隔多久",
  verify_result: "对账结果", verify_prev: "前一晚读数", verify_cur: "对账当天读数", verify_hit: "成立条数", watch_quiet: "自选", watch_unknown: "自选",
  series_rank: "近 10 日位置",
  week_compare: "本周和上周", week_mainline: "本周走得最久的主线", week_top_line: "当天涨停最多的题材线", week_line_series: "本周每天的涨停只数", week_leaders: "本周每天的最高标",
  leader_name: "最高标", leader_boards: "最高标连板", leader_sector: "最高标行业",
};
