/** 盘面各块共用的小件：块头、没取到的原因、指标格、成对家数，以及几个格式化函数。 */
import type { ReactNode } from "react";
import type { PageBlock, PageResult } from "@/lib/backend";
import { blockOf, staleNote, yiText, type ReviewBlockId } from "@/lib/marketReview";
import { DataState } from "@/components/ui/DataState";
import { Num } from "@/components/ui/Num";
import { signClass } from "@/components/ui/numFormat";
import { cn } from "@/lib/utils";

// A股红涨绿跌。全球市场（美股/港股指数）**也沿用红涨**——与整个看板及东财等中国平台一致，
// 对中国用户最不易看错（Simon 2026-07-05 确认；非国际绿涨惯例，是有意选择，勿改）。
// 容 null:行情缺项时显示灰色的「—」,不套涨跌色
export const pctColor = (p: number | null | undefined) => signClass(p);
export const fmt = (v: number | null, digits = 2) => v == null ? "—" : v.toLocaleString("zh-CN", { maximumFractionDigits: digits });
export const pctText = (v: number | null | undefined, digits = 2) => v == null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
export const shareText = (v: number | null | undefined) => v == null ? "—" : `${(v * 100).toFixed(1)}%`;
export const signedYi = (v: number | null) => v == null ? "—" : `${v > 0 ? "+" : ""}${yiText(v)}`;

/** 块没取到的原因:主源抛错 / 信封写的原因 / 备源也失败 */
export function blockWhy(b: PageBlock | undefined): string {
  if (!b) return "这一块没有返回";
  const env = b.envelope as { reason?: unknown; missing?: { reason?: unknown }[] } | undefined;
  const why = b.error ?? (typeof env?.reason === "string" ? env.reason : "");
  const miss = Array.isArray(env?.missing) ? String(env!.missing[0]?.reason ?? "") : "";
  return [why || miss || (b.id === "board_flow" ? "该交易日暂未取得可核验的行业资金收盘榜" : "上游没回数据"), b.fallback_error ? `备用来源也没取到:${b.fallback_error}` : ""].filter(Boolean).join(";").slice(0, 200);
}

/** 一块数据的小标题行:标题 + 数据日 / 此刻快照 / 备用来源 */
export function BlockHead({ title, page, id, date, note, extra }: {
  title: string; page: PageResult | null; id: ReviewBlockId; date: string | null; extra?: ReactNode;
  /** 数据日比复盘日早是正常情况（两融 T+1 这类）：写这一句说明，不标警示 */
  note?: string;
}) {
  const b = blockOf(page, id);
  const stale = note ? "" : staleNote(page, id, date);
  return <div className="mb-2">
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <h3 className="text-body font-semibold text-1">{title}</h3>
      {note && <span className="text-caption text-3">{note}</span>}
      {date && !stale && !note && <span className="num text-caption text-3">{date}</span>}
      {stale && <span className="text-caption text-warn">{stale}</span>}
      {extra}
    </div>
    {b?.via_fallback && <p className="mt-0.5 text-caption text-warn">{b.via_fallback.note}</p>}
  </div>;
}

/** 块没取到 / 还在取：统一交给 DataState */
export function Pending({ page, id, done, skeleton = "text" }: { page: PageResult | null; id: ReviewBlockId; done: boolean; skeleton?: "text" | "table" | "chart" | "metric" }) {
  if (!done) return <DataState loading skeleton={skeleton} rows={3} />;
  return <DataState status="empty" emptyText={`${blockWhy(blockOf(page, id)).replace(/[。.!！]+$/, "")}。`} />;
}

/** 指标带里的一格：11px 标签 + 22px 数值 + 12px 补充（放在 .metric-strip 容器里，格间竖线分隔） */
export function Stat({ k, v, sub, tone, title }: { k: string; v: ReactNode; sub?: ReactNode; tone?: string; title?: string }) {
  return <div className="metric-strip-cell" title={title}>
    <p className="truncate text-micro text-2">{k}</p>
    <p className={cn("mt-1 truncate num text-metric font-semibold text-1", tone)}>{v}</p>
    {sub && <p className="mt-0.5 truncate text-xs text-3">{sub}</p>}
  </div>;
}

/** 「上涨 / 下跌」这类成对的家数：固定方向着色，斜杠用三级文字色 */
export function UpDown({ up, down }: { up: number | null | undefined; down: number | null | undefined }) {
  return <><Num value={up} digits={0} colorBy="up" /><span className="mx-1 text-3">/</span><Num value={down} digits={0} colorBy="down" /></>;
}
