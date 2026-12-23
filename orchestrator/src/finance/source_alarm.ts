/**
 * 数据源报警线:盘中哪个来源的故障率或冷却次数过了线。只读按小时的统计(source_health.ts 的 source_hourly),不取数。
 *
 * 线是拿网站版服务器 2026-12-17、12-18、12-21、12-22、12-23 五个交易日的盘中数据定的(依据和回放结果见 docs/data-routing.md「报警线」)。
 *
 * 只看交易日 09–14 点这六个整点小时(09:15–15:00):收盘后、夜里取得少,一两次失败就是很高的比例,由 15:10、17:30 的自检盯着。
 * - 端点登记的来源(iface 为空)看故障率:「坏了」和「内容不全」分开算,各有各的线;一小时到不了 FEW 次故障的不看。
 * - 有先后候补的接口(PRIMARY)看主用的冷却次数:坏一次就冷却 5 分钟,故障率会被冷却前的成功次数冲淡,次数才说明断了多久。
 *   一小时冷却 COOLDOWNS_HOUR 次就算;或者连着 FALLBACK_HOURS 个小时每小时都坏过、又都有候补顶上。
 *   候补来源自己坏了不报(主用好着,页面不受影响)。
 */
import type { SourceAlarmRow } from "./contract/sources.ts";
import type { SourceHourRow } from "../source_health.ts";
import type { Iface, SourceId } from "./shortline/source_fallback.ts";

export const ALARM_HOURS = [9, 10, 11, 12, 13, 14] as const;

/** 取得多的来源:一小时至少坏这么多次,才看比例过没过线 */
export const MANY = 20;
/** 取得少的来源:至少坏这么多次、并且占一半以上 */
export const FEW = 5;
export const FEW_RATE = 0.5;
export const BROKEN_LINE = 0.1;
export const INCOMPLETE_LINE = 0.3;
export const COOLDOWNS_HOUR = 3;
export const FALLBACK_HOURS = 2;

interface Line { all?: number; /** 只用在 09 点那个小时(开盘前后常态就高) */ open?: number }
/** 常态比默认线高的来源,单独定线。值是比例 */
const OWN_LINES: Record<string, { broken?: Line; incomplete?: Line }> = {
  // 09 点常态最高 24%(开盘前腾讯还没有当天的分时,去问东财 push2,服务器连不上);真断的两天 32%、36%
  eastmoney: { broken: { open: 0.3 } },
  // 09 点常态最高 51%(同花顺还没写完涨停原因),其余小时 2% 以内
  "eastmoney+ths+calc": { incomplete: { open: 0.8 } },
};
/** 常态就是取不到的来源,再坏也看不出变化,不报:预测市场在国外,网站服务器上五天一次都没连上 */
const ALWAYS_DOWN = new Set(["prediction-markets(kalshi+polymarket)"]);

/** 有先后候补的接口,主用是谁(和 docs/data-routing.md「各数据走哪」一致) */
export const PRIMARY: Record<Iface, SourceId> = {
  quotes: "tencent", board_rank: "tencent", stock_flow: "tencent", minute: "tencent", kline: "tencent", fund: "tencent", auction: "tencent",
  em_boards: "em_relay", limit_pools: "em_push2ex", dragon: "em_datacenter", search: "em_search",
};
const primaryOf = (iface: string): SourceId | null => (Object.prototype.hasOwnProperty.call(PRIMARY, iface) ? PRIMARY[iface as Iface] : null);

type Kind = SourceAlarmRow["kind"];
type Counts = Pick<SourceHourRow, "ok" | "broken" | "incomplete">;
const totalOf = (r: Counts) => r.ok + r.broken + r.incomplete;
const pct = (x: number) => `${Math.round(x * 100)}%`;
const pad = (h: number) => String(h).padStart(2, "0");

/** 这个来源在这个小时的线(比例) */
export function rateLine(source: string, kind: "broken" | "incomplete", hour: number): number {
  const own = OWN_LINES[source]?.[kind];
  return (hour === 9 ? own?.open : undefined) ?? own?.all ?? (kind === "broken" ? BROKEN_LINE : INCOMPLETE_LINE);
}

/** 一个小时的故障率过没过线;过了返回那条线 */
export function rateBreach(source: string, kind: "broken" | "incomplete", hour: number, r: Counts): number | null {
  if (ALWAYS_DOWN.has(source)) return null;
  const n = r[kind], total = totalOf(r);
  if (!total) return null;
  const line = rateLine(source, kind, hour), few = Math.max(line, FEW_RATE);
  if (n >= MANY && n / total >= line) return line;
  if (n >= FEW && n / total >= few) return few;
  return null;
}

/** 此刻在不在看的时段里(北京时间 HH:MM;是不是交易日由调用方给) */
export const inAlarmWindow = (hm: string): boolean => hm >= "09:15" && hm < "15:00";

/**
 * 某一天过线的来源(还在过线的在前)。rows 是那一天按小时的行;hm 是此刻的北京时间,看往日给 "24:00"。
 * 还在过线(active)= 此刻在盘中,并且最近一次过线就是这个小时;或者是上个小时、而这个小时还看不出好了没有。
 */
export function sourceAlarms(rows: readonly SourceHourRow[], day: string, hm: string, labelOf: (source: string, iface: string) => string): SourceAlarmRow[] {
  const nowHour = Number(hm.slice(0, 2));
  const by = new Map<string, Map<number, SourceHourRow>>();
  for (const r of rows) {
    if (!r.hour.startsWith(`${day} `)) continue;
    const h = Number(r.hour.slice(11, 13));
    if (!(ALARM_HOURS as readonly number[]).includes(h) || h > nowHour) continue;
    const k = `${r.source}|${r.iface}`;
    const m = by.get(k) ?? new Map<number, SourceHourRow>();
    m.set(h, r);
    by.set(k, m);
  }
  /** 这个小时同一个接口有没有别的来源顶上 */
  const covered = (iface: string, primary: string, h: number) =>
    [...by].some(([k, m]) => { const [s, i] = k.split("|"); return i === iface && s !== primary && (m.get(h)?.ok ?? 0) > 0; });

  const out: SourceAlarmRow[] = [];
  const push = (kind: Kind, source: string, iface: string, hit: Map<number, string>, unsure: (h: number) => boolean) => {
    const hours = [...hit.keys()].sort((a, b) => a - b);
    const last = hours.at(-1);
    if (last === undefined) return;
    let since = last;
    while (hit.has(since - 1)) since--;
    const active = inAlarmWindow(hm) && (last === nowHour || (last === nowHour - 1 && unsure(nowHour)));
    const label = labelOf(source, iface);
    const span = since === last ? `${pad(last)} 点` : `${pad(since)}–${pad(last)} 点`;
    out.push({ kind, source, iface, label, since: pad(since), hour: pad(last), active, text: `${label}：${span}${hit.get(last)}` });
  };

  for (const [k, m] of by) {
    const [source, iface] = k.split("|") as [string, string];
    if (iface === "") {
      for (const kind of ["broken", "incomplete"] as const) {
        const hit = new Map<number, string>();
        for (const [h, r] of m) {
          const line = rateBreach(source, kind, h, r);
          if (line !== null) hit.set(h, `${kind === "broken" ? "坏了" : "内容不全"} ${r[kind]} 次，占 ${pct(r[kind] / totalOf(r))}（报警线 ${pct(line)}）`);
        }
        // 这个小时才取了几次,还看不出好了没有
        push(kind, source, iface, hit, (h) => { const r = m.get(h); return !r || totalOf(r) < 10; });
      }
    } else if (primaryOf(iface) === source) {
      const hit = new Map<number, string>();
      const usedBackup = (h: number) => (m.get(h)?.broken ?? 0) > 0 && covered(iface, source, h);
      for (const [h, r] of m) {
        if (r.broken >= COOLDOWNS_HOUR) hit.set(h, `主用坏了 ${r.broken} 次、每次冷却 5 分钟（报警线一小时 ${COOLDOWNS_HOUR} 次）`);
        else if (Array.from({ length: FALLBACK_HOURS }, (_, i) => h - i).every(usedBackup)) hit.set(h, `连着 ${FALLBACK_HOURS} 个小时都用过候补（这一小时主用坏了 ${r.broken} 次）`);
      }
      // 这个小时主用还没取到过
      push("cooldown", source, iface, hit, (h) => !(m.get(h)?.ok));
    }
  }
  return out.sort((a, b) => Number(b.active) - Number(a.active) || b.hour.localeCompare(a.hour) || a.label.localeCompare(b.label, "zh"));
}
