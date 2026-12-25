/**
 * 消息台(news_desk / news_review / news_digest)的返回形状。前后端共用;纯类型,不许 import 别的模块。
 */

export interface FlashVersion { time:string;title:string;content:string;url:string;source:string;captured_at?:string }
export interface FlashItem {
  captured_at?:string; revised_at?:string; original_time?:string; revision_count?:number;
  previous?:FlashVersion; original?:FlashVersion; related?:{id:string;source:string;url:string;time:string}[];
  /** 正文出自并进来的哪一家(那家写得更长);没有就是 source 自己的 */
  content_from?:string;
  id: string; source: string; also: string[]; time: string; title: string; content: string; url: string;
  important: boolean; src_themes: string[]; src_stocks: string[];
}
export interface ThemeTag { name: string; via: "源站" | "正文" }
export interface StockTag { code: string; name: string; via: "源站" | "正文" }
export interface StockReaction extends StockTag {
  pct: number | null;
  limit_up: boolean;
  /** 当天首次封板 HH:MM:SS(东财涨停池) */
  first_seal: string | null;
  /** 消息发出后几分钟封板;封板在消息前、没封板或不是同一天 = null */
  seal_after_min: number | null;
}
export interface DeskItem extends Omit<FlashItem, "src_themes" | "src_stocks"> {
  themes: (ThemeTag & { limit_up: number | null })[];
  stocks: StockReaction[];
}
export interface NewsDesk {
  day: string;
  today: string;
  updated_at: string | null;
  /** 当天存档里最早一条的时间:之前的时段没存到 */
  coverage_from: string | null;
  sources_ok: string[];
  failures: { source: string; error: string }[];
  items: DeskItem[];
  hot_themes: { name: string; limit_up: number }[];
  notes: string[];
}

export interface ThemePairing {
  name: string;
  limit_up: number;
  /** 题材里最早一只的首次封板时间 HH:MM:SS */
  first_seal: string | null;
  members: { code: string; name: string; first_seal: string | null }[];
  /** 首封之前、标题就写到这个题材(或点名了它今天涨停的票)的优先,没有才用正文里提到的;从早到晚,最多 5 条。quote = 标题开头没提到这个题材(按个股配的:没提到那只票)时,标题后半句或正文里提到它的那一句;页面拿它代替标题显示 */
  news: { id: string; time: string; title: string; source: string; url: string; via: "题材" | "个股"; quote?: string }[];
  earliest: string | null;
  /** `news` 里最早一条比题材首封早几分钟(前一晚、周末的消息也算);在首封之后、没有消息或首封时间没取到 = null */
  lead_min: number | null;
}
export interface NewsReview {
  day: string;
  window: { from: string; to: string };
  coverage_from: string | null;
  themes: ThemePairing[];
  matched: number;
  notes: string[];
}

export type DigestWindow = "pre" | "session" | "all";
export interface DigestBullet { text: string; cites: number[] }
export interface PackRef { n: number; id: string; time: string; source: string; title: string; url: string }
export interface DigestVersion {
  id: string; at: string; day: string; window: DigestWindow; window_label: string;
  brain: string; prompt_ref: string; attempts: number;
  bullets: DigestBullet[];
  pack: PackRef[];
}
export interface DigestStartRequest { action: "start"; day: string; window: DigestWindow; llm?: unknown; executionMode?: unknown }
