/**
 * 事件发生的时刻（回测时间、保存时间、账本更新时间、删除时间）：按这台电脑现在的时区显示，悬停是带秒和时区的完整写法。
 * `zone` 时把时区写在旁边：「12-03 22:08（UTC+9）」。交易日、行情时刻是交易所时间（北京时间），不用这个组件。
 */
import { EXCHANGE_TIME_NOTE, localZone, whenParts, type WhenOptions } from "@/lib/tactics";

export function When({ iso, zone = false, className, timeZone, now }: { iso: string | null | undefined; zone?: boolean; className?: string } & WhenOptions) {
  const p = whenParts(iso, { timeZone, now });
  if (!p) return <span className={className}>{iso || "—"}</span>;
  return <time dateTime={iso ?? undefined} title={p.full} className={className}>{p.text}{zone && <span className="text-3">（{p.zone}）</span>}</time>;
}

/** 页面上两种时间各是什么口径的那一句：几点跑的按这台电脑的时区，日期是交易日（北京时间） */
export function TimeNote({ what = "回测时间", className, timeZone, now }: { what?: string; className?: string } & WhenOptions) {
  return <p className={className ?? "mt-2 text-micro text-3"}>{what}按这台电脑的时区（<span className="num">{localZone({ timeZone, now })}</span>）显示；数据截止、区间和表里的日期都是{EXCHANGE_TIME_NOTE}。</p>;
}
