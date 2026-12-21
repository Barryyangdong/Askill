/** 「我的」接上模式的返回形状:自动对账(mode_check.ts)、持仓卖法(mode_sell.ts)。页面和后端共用,不依赖别的模块,页面可以直接引 */
export type Verdict = "in" | "out" | "unknown";
export interface ModeCheckItem {
  key: "plan" | "action" | "list" | "size";
  /** true = 过了；false = 没过；null = 没核对（原因在 text） */
  ok: boolean | null;
  text: string;
}
export interface ModeCheck {
  mode_id: string;
  /** 依据的那一版的名字和版本号；模式删了是 null */
  mode_name: string | null;
  version: number | null;
  verdict: Verdict;
  /** 一句话结论（规矩外 / 没法判时是原因） */
  reason: string;
  checks: ModeCheckItem[];
  /** 用的是哪天收盘后记下的计划 */
  plan_day: string | null;
  /** 那天没有按时记下的计划，用的是按规矩重算的 */
  replayed: boolean;
  /** 核对的是哪天的买入 */
  buy_day: string;
  /** 买入金额、每只上限（元）。🔴 个人金额：页面隐私模式遮 */
  amount: number | null;
  limit: number | null;
  /** 每只最多几成 */
  per_stock: number | null;
}


/* ---------------- 持仓按我的模式的卖法(mode_sell.ts) ---------------- */

export interface SellReading {
  /** 止损价 / 止盈价 / 移动止损价（元）；这个模式没有这条卖法是 null。🔴 个人价位 */
  stop_price: number | null;
  target_price: number | null;
  trail_price: number | null;
  /** 已拿几天（交易日）；日线没取到是 null */
  hold_days: number | null;
  max_hold: number | null;
  /** 今天触发了的卖法（一条一句） */
  fired: string[];
  /** 一句话：触发了写哪条，没触发写「没到卖点」，算不了写原因 */
  state: string;
  /** 这里没核对的卖法 */
  unchecked: string[];
  /** 按哪天的日线算的 */
  as_of: string | null;
}

export interface ModeSellItem extends SellReading {
  /** 这一轮的编号（开这一轮的流水 id） */
  key: string;
  symbol: string; name: string;
  buy_day: string;
  mode_id: string;
  /** 依据的那一版：模式名、版本号、用的哪条打法的卖法 */
  mode_name: string | null; version: number | null; strategy: string | null;
  /** 补充说明（按哪条打法算的、模式删了……） */
  note: string | null;
}
export interface ModeSellView { items: ModeSellItem[]; statement: string; computed_by: string }

