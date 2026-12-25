/**
 * 「让 AI 复盘」「写周报」按钮旁的一句话：这一天能不能写、资料到了哪一步。
 * 只说明，不拦着写；唯一拦的是休市日（那天没有盘面，后端也会拒绝）。
 */
import { useEffect, useState } from "react";
import { effectiveCalendar, useTradingDayStore } from "@/lib/tradingDay";
import { beijingToday, dayStatus, isWeekend, type CalendarFacts } from "@/lib/tradingCalendar";

/** 定稿时刻照抄后端 orchestrator/src/finance/review_archive.ts：TODAY_SETTLED_HM（涨停池）、DRAGON_HM（龙虎榜），那边改了这里跟着改 */
const POOL_FINAL = "17:00";
const DRAGON_FINAL = "18:30";
const CLOSE = "15:00";

export interface ReviewTiming {
  /** 这一天休市，写不了：按钮不可点，直接说原因 */
  closed: string | null;
  /** 资料到了哪一步；都定稿了就不说 */
  note: string | null;
}

const hm = (now: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);

function isClosed(day: string, today: string, cal: CalendarFacts): boolean {
  if (isWeekend(day)) return true;
  // 工作日休市的今天晚于最近交易日，按日历算是「还没到」，要看时段
  return day === today ? cal.phase === "non_trading_day" : dayStatus(day, cal) === "closed";
}

export function reviewTiming(day: string, kind: "daily" | "weekly", cal: CalendarFacts, now = new Date()): ReviewTiming {
  const today = beijingToday(now);
  if (kind === "daily" && isClosed(day, today, cal)) return { closed: `${day === today ? "今天" : `${day} `}休市，没有新的复盘`, note: null };
  if (day !== today) return { closed: null, note: kind === "daily" && isClosed(today, today, cal) ? `今天休市，写的是 ${day.slice(5)} 的复盘` : null };
  const t = hm(now);
  // 周报不用龙虎榜，只等涨停池
  const dragon = kind === "daily" ? `，龙虎榜 ${DRAGON_FINAL} 公布` : "";
  if (t < CLOSE) return { closed: null, note: `今天还没收盘，现在写的数字收盘后会变。涨停池 ${POOL_FINAL} 定稿${dragon}` };
  if (t < POOL_FINAL) return { closed: null, note: `涨停池 ${POOL_FINAL} 定稿${dragon}；现在写的这一版，涨停家数可能还会变${dragon ? "，也不含龙虎榜" : ""}` };
  if (dragon && t < DRAGON_FINAL) return { closed: null, note: `涨停池已定稿，龙虎榜 ${DRAGON_FINAL} 公布；现在写的这一版不含龙虎榜` };
  return { closed: null, note: null };
}

/** 组件里用：日历一到、过了一分钟就重算（页面开着跨过 17:00 / 18:30，那句话要跟着变） */
export function useReviewTiming(day: string, kind: "daily" | "weekly"): ReviewTiming {
  useTradingDayStore((s) => s.calendar);
  const [, tick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);
  return reviewTiming(day, kind, effectiveCalendar(useTradingDayStore.getState()));
}
