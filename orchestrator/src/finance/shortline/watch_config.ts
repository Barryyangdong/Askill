/**
 * 盯盘 · 题材、等级、开仓读数、事件这几块的规则与阈值。
 *
 * 全部是**确定性规则**：默认值写在这里，用户可以改（存在用户数据的 `watch-config` 文档里，默认是 `<数据根>/shortline/watch-config.json`）（只认下面出现过的键、只认有限数字 / 布尔 / 字符串数组，
 * 别的原样忽略）。视图 `shortline_watch_config`：GET 读当前生效的值和默认值，POST `{action:"save", config}` 存、`{action:"reset"}` 恢复默认。
 * 改了以后下一轮计算就生效；已经定格落盘的读数（10:30 / 14:30 的判定、竞价榜、回放帧）不回头重算。
 */
import { ServiceError, type ServiceContext } from "../../service.ts";
import { declareDocKind, userStore } from "../../user_store.ts";

export interface GradeRule { grade: number; label: string; min_limit_up: number; min_highest: number; min_persist: number }

export interface WatchConfig {
  universe: {
    /** 概念板块成分股多于这个数就不当题材（太宽，是风格 / 属性，不是题材） */
    concept_max_members: number;
    concept_min_members: number;
    /** 名字里含这些词的概念板块不当题材（属性、风格、指数成分、持股类） */
    concept_name_deny: string[];
    /** 二级题材和它归到的一级行业重合不到这个比例时，标「跨行业」 */
    cross_parent_below: number;
    /** 东财独有的概念补成题材时，除了 concept_name_deny 再多滤掉名字含这些词的（东财特有的统计 / 风格类板块） */
    em_extra_name_deny: string[];
  };
  grades: {
    /** 从高到低：涨停家数达标，并且（最高连板达标 或 持续天数达标）就是这一档；都不满足是 1 档 */
    rules: GradeRule[];
    lowest_label: string;
    /** 一个题材当天涨停家数到这个数，才算「持续」了一天 */
    persist_min_limit_up: number;
    /** 这一档及以上算主线题材；一个都没有时取涨停家数最多的前几个 */
    mainline_min_grade: number;
    mainline_fallback_top: number;
    history_days: number;
    /** 名字含这些词的题材是按地区、按政策口号圈的大名单：照常列在全部题材里，不算主线、不进题材天梯、不报升降 */
    wide_names: string[];
  };
  roles: { recent_days: number };
  vane: {
    strongest_top: number; divergent_top: number;
    /** 分歧度 = 上涨与下跌家数里少的一方 ÷ 有报价的家数；到这个数才算分歧 */
    divergent_min: number;
    weight_themes: number;
    /** 盘中首次进入涨停家数前几名、且至少几只涨停，记一次「新题材」；开盘后这个时刻之前不记 */
    new_theme_top: number; new_theme_min_limit_up: number; new_theme_after: string;
  };
  gate: {
    /** 情绪指数的打分项（读数名 → 权重和锚点）：lo 记 0 分、hi 记 100 分（lo 大于 hi 表示越小越好），超出截断，再按权重加权平均。和 backtest/tactics/gate.py 的 DEFAULT.emotion.items 同值 */
    items: Record<string, { weight: number; lo: number; hi: number }>;
    /** 五档的下界（从低到高第 2–5 档） */
    bands: number[];
    band_labels: string[];
    /** 多空日判据；满足 ≥ long_min 条是多头日，满足的加不知道的 ≤ short_max 条是空头日（是条数，不是分数） */
    criteria: { ind: string; op: string; value: number }[];
    long_min: number; short_max: number;
    /** 开仓打分的打分项；emotion_index 是上面算出的情绪指数 */
    score_items: Record<string, { weight: number; lo: number; hi: number }>;
    /** 绝对规则：命中任意一条就是 blocked。op 是 >= <= > < is；is 用于布尔读数，value 写 1（是）或 0（否） */
    rules: { ind: string; op: string; value: number }[];
    /** 风险档：开仓打分 ≥ risk_low_min 低，≤ risk_high_max 高，其间中 */
    risk_low_min: number; risk_high_max: number;
    morning_at: string; closing_at: string;
  };
  health: { base: number; pct_weight: number; pct_cap: number; above_vwap: number; below_vwap: number; below_open: number; limit_up: number; limit_down: number;
    theme_grade_step: number; theme_limit_down_each: number; theme_limit_down_cap: number; theme_pct_weight: number; theme_pct_cap: number };
  events: {
    index_window_sec: number; index_move_pct: number;
    limit_window_sec: number; limit_up_jump: number; limit_down_jump: number;
    grade_min: number; cooldown_sec: number;
  };
  flow: { top: number; series_top: number };
  auction: { top: number; backfill_candidates: number };
  replay: { keep_days: number; themes_top: number };
}

export const DEFAULT_WATCH_CONFIG: WatchConfig = {
  universe: {
    concept_max_members: 500, concept_min_members: 4, cross_parent_below: 0.3,
    concept_name_deny: [
      "融资融券", "转融券", "沪股通", "深股通", "MSCI", "标普", "富时", "上证50", "茅指数", "中特估", "科特估", "昨日", "季报", "年报", "中报", "预增", "预减", "业绩",
      "高送转", "破净", "低价股", "高价股", "微盘", "小盘股", "中盘股", "大盘股", "微利", "高商誉", "含可转债", "AB股", "AH股", "GDR", "举牌", "股权转让", "股权激励", "并购重组",
      "壳资源", "摘帽", "ST概念", "次新", "持股", "重仓", "参股", "红利", "高股息", "价值股", "白马股", "周期股", "顺周期", "行业龙头", "龙头股", "筹码集中", "独角兽", "创投",
      "同股同", "同股不同", "做市", "政府控股", "央企央资", "国企改革", "国资改革", "中字头", "双百企业", "回购", "分拆上市", "债转股", "TMT", "大消费", "专精特新", "沪伦通",
      "中概股", "消费精选", "出海50", "HALO", "REITs", "北交所概念", "高振幅", "高换手", "触板", "连板", "首板", "涨停",
      // 指数成分、风格、财务属性、股东变动、热度榜这类(腾讯 / 东财都有),不是题材
      "HS300", "沪深300", "中证500", "中证1000", "上证180", "上证380", "深成500", "深证100", "创业成份", "宁组合", "权重股",
      "盘成长", "盘价值", "高成长股", "超跌", "反转股", "题材股", "市净率", "市盈率", "ST股", "转债标的", "IPO受益",
      "私募", "外资背景", "养老金", "股权集中", "密集调研", "海外业务", "定增", "增发", "增持", "减持", "股东户数", "控制权变更",
      "热股", "最近多板",
    ],
    em_extra_name_deny: ["一季报", "三季报", "扭亏", "首亏", "预减", "预增", "新高", "趋势股", "风格", "精选", "B股", "央视50", "百元股", "基金", "QFII", "社保", "券商", "保险", "信托", "机构", "股权分散", "破发", "贬值受益", "升值受益"],
  },
  grades: {
    rules: [
      { grade: 5, label: "主线", min_limit_up: 8, min_highest: 3, min_persist: 3 },
      { grade: 4, label: "强势", min_limit_up: 5, min_highest: 2, min_persist: 2 },
      { grade: 3, label: "活跃", min_limit_up: 3, min_highest: 1, min_persist: 1 },
      { grade: 2, label: "零星", min_limit_up: 1, min_highest: 1, min_persist: 0 },
    ],
    lowest_label: "沉寂", persist_min_limit_up: 2, mainline_min_grade: 4, mainline_fallback_top: 3, history_days: 10,
    wide_names: ["西部大开发", "粤港澳自贸区", "长江三角", "长三角一体化", "京津冀一体化", "深圳特区", "乡村振兴", "新型城镇化", "新型工业化", "大央企重组", "健康中国", "数字经济", "数字中国", "解禁"],
  },
  roles: { recent_days: 10 },
  vane: { strongest_top: 5, divergent_top: 3, divergent_min: 0.3, weight_themes: 8, new_theme_top: 5, new_theme_min_limit_up: 3, new_theme_after: "09:35" },
  gate: {
    items: {
      zt_count: { weight: 20, lo: 20, hi: 100 },
      zb_rate: { weight: 15, lo: 50, hi: 15 },
      promote_rate: { weight: 15, lo: 10, hi: 50 },
      zt_premium: { weight: 20, lo: -3, hi: 4 },
      up_ratio: { weight: 15, lo: 20, hi: 75 },
      dt_count: { weight: 15, lo: 30, hi: 2 },
    },
    bands: [20, 40, 60, 80], band_labels: ["冰点", "低迷", "中性", "活跃", "高潮"],
    criteria: [
      { ind: "sh_index_pct", op: ">=", value: 0 },
      { ind: "up_ratio", op: ">=", value: 50 },
      { ind: "zt_premium", op: ">=", value: 0 },
      { ind: "zb_rate", op: "<=", value: 35 },
      { ind: "promote_rate", op: ">=", value: 25 },
    ],
    long_min: 4, short_max: 1,
    score_items: {
      emotion_index: { weight: 40, lo: 0, hi: 100 },
      promote_rate: { weight: 15, lo: 10, hi: 50 },
      zt_premium: { weight: 15, lo: -3, hi: 4 },
      main_zt_count: { weight: 15, lo: 3, hi: 10 },
      sh_ma20_dist: { weight: 15, lo: -3, hi: 3 },
    },
    rules: [
      { ind: "main_dt_count", op: ">=", value: 2 },
      { ind: "leader_dt_count", op: ">=", value: 2 },
      { ind: "prev_top_dt", op: "is", value: 1 },
    ],
    risk_low_min: 65, risk_high_max: 35,
    morning_at: "10:30", closing_at: "14:30",
  },
  health: { base: 50, pct_weight: 3, pct_cap: 20, above_vwap: 8, below_vwap: -8, below_open: -5, limit_up: 10, limit_down: -20,
    theme_grade_step: 4, theme_limit_down_each: -5, theme_limit_down_cap: -15, theme_pct_weight: 2, theme_pct_cap: 10 },
  events: { index_window_sec: 180, index_move_pct: 0.4, limit_window_sec: 180, limit_up_jump: 10, limit_down_jump: 5, grade_min: 4, cooldown_sec: 300 },
  flow: { top: 20, series_top: 5 },
  auction: { top: 50, backfill_candidates: 240 },
  replay: { keep_days: 20, themes_top: 40 },
};

/** 存在 <数据根>/shortline/watch-config.json */
declareDocKind("watch-config", { dir: "shortline" });
const DOC = "watch-config";

/** 把用户写的值叠到默认值上：结构以默认值为准，类型对不上的键忽略 */
export function mergeConfig<T>(base: T, over: unknown): T {
  if (Array.isArray(base)) {
    if (!Array.isArray(over) || !over.length || over.length > 400) return base;
    const sample = base[0] as unknown;
    if (typeof sample === "string") return (over.every((x) => typeof x === "string" && x.length > 0 && x.length <= 40) ? over : base) as T;
    if (typeof sample === "number") return (over.every((x) => typeof x === "number" && Number.isFinite(x)) && over.length === base.length ? over : base) as T;
    if (sample && typeof sample === "object") {
      const merged = over.map((x) => (x && typeof x === "object" && !Array.isArray(x) ? mergeConfig(sample, x) : null));
      return (merged.every(Boolean) && over.length <= 12 ? merged : base) as T;
    }
    return base;
  }
  if (base && typeof base === "object") {
    if (!over || typeof over !== "object" || Array.isArray(over)) return base;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(base as Record<string, unknown>)) out[k] = mergeConfig(v, (over as Record<string, unknown>)[k]);
    return out as T;
  }
  if (typeof base === "number") return (typeof over === "number" && Number.isFinite(over) ? over : base) as T;
  if (typeof base === "string") return (typeof over === "string" && over.length > 0 && over.length <= 40 ? over : base) as T;
  if (typeof base === "boolean") return (typeof over === "boolean" ? over : base) as T;
  return base;
}

/** 按数据目录记住解析好的配置,文档版本变了才重新解析;最多记这么多个数据目录,最久没用的先丢 */
const CACHE_MAX = 500;
const cache = new Map<string, { version: number; config: WatchConfig }>();
function parseConfig(text: string): WatchConfig {
  let config = DEFAULT_WATCH_CONFIG;
  try {
    config = mergeConfig(DEFAULT_WATCH_CONFIG, JSON.parse(text));
    // 等级规则要从高到低；打乱了就按档位重排
    config = { ...config, grades: { ...config.grades, rules: [...config.grades.rules].sort((a, b) => b.grade - a.grade) } };
    // 多空日的门槛是「满足几条判据」：对不上判据条数的（比如旧版按分数写的 60 / 40）退回默认
    const g = config.gate, n = g.criteria.length;
    if (!(Number.isInteger(g.long_min) && Number.isInteger(g.short_max) && g.short_max >= 0 && g.short_max < g.long_min && g.long_min <= n)) {
      const d = DEFAULT_WATCH_CONFIG.gate;
      config = { ...config, gate: { ...g, criteria: d.criteria, long_min: d.long_min, short_max: d.short_max } };
    }
  } catch { /* 内容坏了：用默认值 */ }
  return config;
}

/**
 * 当前生效的盯盘规则(用户改过的叠在默认值上)。每次都读一遍存储;
 * 同一次请求 / 同一轮计算里只取一次,往下传(见 ThemesDeps.cfg、positionsRead 的 cfg 参数)。
 */
export async function watchConfig(ctx: Pick<ServiceContext, "dataRoot">): Promise<WatchConfig> {
  const doc = await userStore(ctx.dataRoot).docs.get(DOC, DOC);
  if (!doc) { cache.delete(ctx.dataRoot); return DEFAULT_WATCH_CONFIG; }
  const hit = cache.get(ctx.dataRoot);
  if (hit && hit.version === doc.version) { cache.delete(ctx.dataRoot); cache.set(ctx.dataRoot, hit); return hit.config; }
  const config = parseConfig(doc.body);
  cache.delete(ctx.dataRoot);
  cache.set(ctx.dataRoot, { version: doc.version, config });
  for (const k of cache.keys()) { if (cache.size <= CACHE_MAX) break; cache.delete(k); }
  return config;
}

export interface WatchConfigView { config: WatchConfig; defaults: WatchConfig; customized: boolean; file: string }
export async function watchConfigView(ctx: ServiceContext): Promise<WatchConfigView> {
  const customized = (await userStore(ctx.dataRoot).docs.get(DOC, DOC)) !== null;
  return { config: await watchConfig(ctx), defaults: DEFAULT_WATCH_CONFIG, customized, file: "shortline/watch-config.json" };
}
export async function watchConfigAct(ctx: ServiceContext, body: Record<string, unknown>): Promise<WatchConfigView> {
  if (body.action === "reset") {
    await userStore(ctx.dataRoot).docs.remove(DOC, DOC);
  } else if (body.action === "save") {
    if (!body.config || typeof body.config !== "object" || Array.isArray(body.config)) throw new ServiceError("bad_request", "config 要是一个对象");
    // 存的是叠完以后的完整配置：写错的键不会留在文件里
    await userStore(ctx.dataRoot).docs.put(DOC, DOC, JSON.stringify(mergeConfig(DEFAULT_WATCH_CONFIG, body.config)));
  } else throw new ServiceError("bad_request", "action 只能是 save 或 reset");
  return watchConfigView(ctx);
}
