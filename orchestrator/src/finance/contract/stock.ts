/**
 * 个股短线档案(stock_shortline)、个股分时(stock_minute)和个股日 K(stock_daily)的返回形状。前后端共用;纯类型,不许 import 别的模块。
 *
 * 个股页的定位:一只票的档案页。别的页面按「一天 / 一个题材 / 一个人」横着看市场,个股页竖着看一只票 ——
 * 把涨停池、连板天梯、题材线、龙虎榜、异动存档里和这只有关的读数按日子串起来。它不另存副本、不另下判断,
 * 每个数都和来源页面同一份。
 *
 * 🔴 只放公开盘面数据:持仓、成交、金额一律不进这两个视图(「我在这只上的交易」只在页面本机读交易日志)。
 */

/** 窗口里的一个交易日:这只当天在不在涨停池里,在的话几板、几点封、开了几次 */
export interface DossierDay {
  date: string;
  /** 当天收盘(或盘中最新一轮)在不在涨停池 */
  limit_up: boolean;
  /** 东财连板数;不在池里 = null */
  boards: number | null;
  /** 「3板」「5天3板」这类标签 */
  label: string | null;
  /** HH:MM:SS */
  first_seal: string | null;
  last_seal: string | null;
  /** 开板次数 */
  broken_times: number | null;
  /** 封单金额,元 */
  seal_fund: number | null;
  /** 涨停原因原文(同花顺涨停揭秘 / 问财,源站编辑归因) */
  reason: string | null;
  tags: string[];
  /** 这天的涨停池没取到:写原因,别当成「没涨停」 */
  missing: string | null;
}

/** 它的涨停原因所在的题材线,在所看交易日的位置。同一条线的几种写法并在一起数,和复盘页、题材页同一份排行 */
export interface DossierTheme {
  /** 线名 */
  tag: string;
  /** 它的涨停原因里写的叫法,和线名不一样时才有(「机器人关节模组壳体」归在「机器人」) */
  via?: string[];
  /** 所看交易日这条线的涨停只数 */
  limit_up: number;
  /** 按涨停只数排第几(1 起,只数一样的并列);这条线当天的票全在另一条线里时不排名 = null */
  rank: number | null;
  /** 当天有涨停的题材线一共几条 */
  of: number;
  /** 这条线当天的票全都同时在哪条线里(「减速器」的 7 只都在「机器人」里) */
  inside?: string;
  /** 题材最高板 */
  highest: number;
  /** 状态原文:扩散中 / 延续 / 分歧加大 / 降温 …… */
  state: string | null;
  /** 这只当天在不在这个题材的涨停成员里 */
  member: { boards: number; label: string } | null;
  /** 这只是不是题材当天的最高板(并列也算) */
  is_top: boolean;
}

export interface DossierSeat {
  /** 认出来的游资名;认不出 = 空串 */
  name: string;
  /** 营业部全称 */
  seat: string;
  buy: number | null; sell: number | null; net: number | null;
}
/** 这只上龙虎榜的一天 */
export interface DossierDragonDay {
  date: string;
  /** 上榜理由 / 榜单类别原文 */
  board: string;
  pct: number | null;
  /** 1 = 单日榜;3 = 三日累计榜 */
  span: number | null;
  total_net: number | null;
  hot_net: number | null;
  institution_net: number | null;
  /** 认得出的游资席位(按净额绝对值从大到小) */
  hot: DossierSeat[];
}

/** 盯盘异动存档里这只的记录(全市场扫描、自选;只因持仓才记下的不收) */
export interface DossierAlert {
  date: string;
  /** HH:MM:SS */
  ts: string;
  kind: string;
  msg: string;
  pct: number | null;
}

export interface StockDossier {
  symbol: string;
  /** 取到的名字;都没取到 = 空串 */
  name: string;
  /** 所看交易日(回看时是回看日;数据不晚于这天) */
  date: string;
  /** 窗口里的交易日,从早到晚,最后一个是 date */
  window: string[];
  /** 和 window 一一对应 */
  days: DossierDay[];
  limit_up_count: number;
  /** 窗口里最后一次涨停;没有 = null */
  last_limit_up: DossierDay | null;
  /** date 当天是不是还在连板(当天涨停且连板数 ≥ 2) */
  streak: number | null;
  themes: DossierTheme[];
  /** themes 是哪天的位置:一般是 date;那天和它同题材的一只涨停都没有时,是它最近一次涨停那天 */
  theme_date: string;
  dragon: DossierDragonDay[];
  alerts: DossierAlert[];
  /** 程序拼的一句话,只写已经发生的事 */
  sentence: string;
  /** 缺了哪些(某天涨停池没取到、龙虎榜没核验、涨停原因没取到……) */
  gaps: string[];
  generated_at: string;
  /**
   * date 当天的涨停池是什么时候存下的(读数本身不晚于它,盘中最多再早一分钟);题材的位置也是从这份名单里数的。
   * generated_at 只是拼这份档案的时刻:往日的档案是用当时存下的读数拼的。没取到、或不知道具体时刻 = null;
   * 没有这一项 = 不是按天读数现拼的(复盘存档里合成的那种)。拿这份档案核对「那天收盘到底怎样」的,要看它够不够晚。
   */
  pools_at?: { ladder: string | null };
  /** 有几分钟前的读数、或有哪天的还没取到(gaps 里写「正在取」),新的正在后台取:页面一两秒后再要一次就是新的。不给 = 就是最新的 */
  stale?: boolean;
}

/** 个股当日分时:价、均价、累计主力净流入 */
export interface MinutePoint {
  /** HH:MM */
  time: string;
  price: number | null;
  /** 当日均价(累计成交额 ÷ 累计股数):腾讯按它的累计量额算,东财用它自己给的;算不出 / 还没成交 = null */
  avg: number | null;
  /** 当日累计主力净流入,元;没取到 = null */
  main_net: number | null;
}
/** 一根日线（前复权）；成交量单位是手 */
export interface DailyBar { date: string; open: number; high: number; low: number; close: number; volume: number | null }

/** 个股日 K（视图 stock_daily）：和完整个股页的 K 线同一份（腾讯不复权价按新浪因子等比前复权，最后一根盘中按此刻报价），取最后 120 根给个股抽屉；沪深京都是这一份 */
export interface StockDaily {
  symbol: string;
  bars: DailyBar[];
  source: string;
  gaps: string[];
  fetched_at: string | null;
  /** 回的是以前存下的一份（fetched_at 是当初取到的时刻），新的正在后台取：页面一两秒后再要一次就是新的 */
  stale?: boolean;
}

/**
 * 个股分时（视图 stock_minute）：和盯盘点开个股同一条候补链，腾讯 → 东财。价、均价、昨收出自同一家；
 * 主力净流入只用腾讯（东财的主力口径不同，不拿来补）。
 */
export interface StockMinute {
  symbol: string;
  date: string | null;
  prev_close: number | null;
  points: MinutePoint[];
  /** 分时出自哪家（腾讯分时 / 东财分时）；两家都没取到 = null */
  source: string | null;
  /** 用了候补才有，一句话，如「腾讯没取到，用的东财」 */
  fallback?: string;
  /** 分时 / 资金哪样没取到 */
  gaps: string[];
  fetched_at: string | null;
  /** 回的是今天早些时候存下的一份，新的正在后台取：页面一两秒后再要一次就是新的。不给 = 就是最新的 */
  stale?: boolean;
}

/** 一只票所属的题材(题材全集里成分股有它的,stock_themes):二级(行业细分、概念)在前,一级行业在后 */
export interface StockThemeRow {
  code: string;
  name: string;
  level: 1 | 2;
  kind: "industry1" | "industry2" | "concept";
  /** 二级归到的一级题材名 */
  parent: string | null;
  /** 成分股只数 */
  members: number;
}
export interface StockThemes {
  symbol: string;
  /** 用的是哪个交易日的题材名单;还没有名单时是 null */
  date: string | null;
  source: string;
  themes: StockThemeRow[];
  /** 没有结果时说明原因 */
  note?: string;
}
