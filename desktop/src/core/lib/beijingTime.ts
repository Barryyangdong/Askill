/**
 * 页面上的时间一律按北京时间写，不跟着电脑或手机的时区走。
 * 🔴 人在国外、或者系统时区没跟着改时，按本机时区显示会让下午 15:40 生成的提醒显示成「16:40」（实测本机是日本时间）。
 * 新代码格式化时间只用这里的函数；`toLocaleString` / `toLocaleTimeString` / `toLocaleDateString` 套在日期上会被测试拦下。
 */
export const BEIJING_TZ = "Asia/Shanghai";

export type BeijingStyle =
  /** 2026-12-05 08:49:33 */
  | "datetime-sec"
  /** 2026-12-05 08:49 */
  | "datetime"
  /** 2026-12-05 */
  | "date"
  /** 12-05 08:49 */
  | "md-time"
  /** 12-05 */
  | "md"
  /** 08:49:33 */
  | "time-sec"
  /** 08:49 */
  | "time";

export interface BeijingParts { year: string; month: string; day: string; hour: string; minute: string; second: string }

const FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: BEIJING_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function toDate(input: Date | string | number): Date | null {
  const d = input instanceof Date ? input : new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 某一刻在北京是几年几月几日几点几分；认不出的时间返回 null */
export function beijingParts(input: Date | string | number): BeijingParts | null {
  const d = toDate(input);
  if (!d) return null;
  const p = Object.fromEntries(FMT.formatToParts(d).map((x) => [x.type, x.value]));
  return { year: p.year!, month: p.month!, day: p.day!, hour: p.hour!, minute: p.minute!, second: p.second! };
}

/** 按北京时间写成文字；认不出的时间返回 fallback（默认空串） */
export function beijingText(input: Date | string | number | null | undefined, style: BeijingStyle = "datetime-sec", fallback = ""): string {
  if (input === null || input === undefined || input === "") return fallback;
  const p = beijingParts(input);
  if (!p) return fallback;
  const date = `${p.year}-${p.month}-${p.day}`;
  const md = `${p.month}-${p.day}`;
  switch (style) {
    case "datetime-sec": return `${date} ${p.hour}:${p.minute}:${p.second}`;
    case "datetime": return `${date} ${p.hour}:${p.minute}`;
    case "date": return date;
    case "md-time": return `${md} ${p.hour}:${p.minute}`;
    case "md": return md;
    case "time-sec": return `${p.hour}:${p.minute}:${p.second}`;
    case "time": return `${p.hour}:${p.minute}`;
  }
}

/** 北京时间的今天 YYYY-MM-DD */
export const beijingToday = (now: Date = new Date()): string => beijingText(now, "date");

/** 两个时刻在北京是不是同一天 */
export const sameBeijingDay = (a: Date | string | number, b: Date | string | number): boolean => {
  const x = beijingText(a, "date");
  return x !== "" && x === beijingText(b, "date");
};
