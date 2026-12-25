/** 「上次看到」那一行：隔一阵再打开盯盘或今日速览时出现，几分钟后自己收起。算法在 lastLook.ts */
import { useEffect, useState } from "react";
import { Eye, X } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { StockLink } from "@/components/StockLink";
import { storageGet, storageSet } from "@/lib/storage";
import type { IntradayResult, WatchView } from "../watchTypes";
import { AWAY_MINUTES, awayMinutes, lookOf, sinceAway, type Away, type Look } from "./lastLook";
import "./sinceAway.css";

const KEY = "watch:last-look";
const SHOW_MS = 5 * 60_000;
const readLook = (): Look | null => {
  try { const x = JSON.parse(storageGet(KEY) ?? "null") as Look | null; return x && typeof x.day === "string" && typeof x.clock === "string" ? x : null; } catch { return null; }
};

export function SinceLine({ away, onClose }: { away: Away; onClose: () => void }) {
  return <section className="since-away" aria-label="上次看到以后">
    <Eye aria-hidden />
    <p>
      <span>上次看到 <b className="num">{away.from}</b>，到现在</span>
      {away.items.map(i => <span key={i.label}>{i.label} <span className="num text-3">{i.from}</span> → <b className={`num ${i.tone === "up" ? "text-up" : i.tone === "down" ? "text-down" : "text-1"}`}>{i.to}</b></span>)}
      {away.stocks.map(s => <span key={s.code}><StockLink code={s.code} name={s.name} className="stock-name" /> {s.kind}{s.n > 1 ? `（${s.n} 次异动）` : ""}</span>)}
      {away.more > 0 && <span className="text-3">另有 {away.more} 只有异动</span>}
    </p>
    <span className="since-away-x"><IconButton label="收起" icon={<X aria-hidden />} onClick={onClose} /></span>
  </section>;
}

/** 记下「看到哪一刻了」；隔了一阵再看到新读数时给出上一次的。全屏看板只用它来记，不出那一行 */
export function useLastLook(v: WatchView | null, r: IntradayResult | null) {
  const [gap, setGap] = useState<Look | null>(null);
  const look = lookOf(v, r);
  // 一分钟记一次；每次都从本机读上一次的：盯盘、全屏看板、今日速览和别的标签页记的是同一份
  const stamp = look ? `${look.day} ${look.clock.slice(0, 5)}` : null;
  useEffect(() => {
    if (!look) return;
    const prev = readLook();
    // 刚打开先摆的是上一次记住的那份，时刻不比记着的新：等这一轮的读数
    if (prev && prev.day === look.day && look.clock <= prev.clock) return;
    if (awayMinutes(prev, look) >= AWAY_MINUTES) setGap(prev);
    storageSet(KEY, JSON.stringify(look));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp]);
  useEffect(() => {
    if (!gap) return;
    const t = setTimeout(() => setGap(null), SHOW_MS);
    return () => clearTimeout(t);
  }, [gap]);
  return { gap, look, close: () => setGap(null) };
}

/** v 给 null（回放、回看）时不出现，也不更新「上次看到」 */
export function SinceAway({ v, r, hide }: { v: WatchView | null; r: IntradayResult | null; hide: boolean }) {
  const { gap, look, close } = useLastLook(v, r);
  const away = gap && look && v && gap.day === look.day ? sinceAway(gap, look, v.alerts, hide) : null;
  return away ? <SinceLine away={away} onClose={close} /> : null;
}
