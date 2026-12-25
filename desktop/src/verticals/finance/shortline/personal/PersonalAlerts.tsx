/**
 * 专属盯盘的全站提醒：不管在哪个页面，自己的规则刚满足（或不再满足、收盘有了结果），右上角出一张卡片，
 * 开了出声就念一句，开了系统通知且页面不在眼前就发一条系统通知。点开去看那条规则。
 *
 * 后台核对完、有规则状态变了的那一轮会推一下（`personal_watch:events`），页面收到马上取摘要；推不了就定时取。
 * 同时开着几个标签页时每个都弹（眼前那个一定看得到），只有一个出声；在哪一个看过了（关掉、点开、停满时间），
 * 其余的跟着收起，刷新后也不再弹。打开页面时早就过去的事不补弹。
 * 没有规则时几分钟才看一眼。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { X } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { callBackend } from "@/lib/backend";
import { subscribeView, usePushed } from "@/lib/viewStream";
import { useStockDrawer } from "@/lib/stockDrawer";
import { DRAWER_WIDTH } from "@/lib/drawerFrame";
import { DOCK_SIDE_QUERY, useAiDockState } from "../../../../core/ai/dockState";
import { useMedia } from "../../../../core/lib/useMedia";
import { beijingText } from "../../../../core/lib/beijingTime";
import { alertPrefs, sayOnce, systemNotify } from "./alertPrefs";
import { SEEN_KEY, alertPath, briefKey, claimOnce, endpoint, loadSeen, markSeen, takeAlerts, type Summary, type WatchAlert } from "./model";
import "./alert.css";

const SHOW_MS = 30_000;
const EVENTS = "personal_watch:events";
/** 多久取一次摘要：没有规则、不在交易时段前后都放慢；有推送时轮询只是兜底 */
export function briefInterval(rows: number, hm: string, pushed: boolean): number {
  if (!rows || hm < "09:25" || hm > "15:12") return 5 * 60_000;
  return pushed ? 120_000 : 45_000;
}

export function AlertCard({ a, more, mobile, aside = 0, onOpen, onClose, onHold }: { a: WatchAlert; more: number; mobile?: boolean; /** 右边被个股抽屉、AI 侧栏占掉多宽 */ aside?: number;
  onOpen: () => void; onClose: () => void; onHold?: (on: boolean) => void }) {
  return <aside role="status" aria-label="专属盯盘提醒" className="pw-alert" data-kind={a.kind} data-mobile={mobile || undefined}
    style={aside ? { right: `min(${aside + 18}px, calc(100vw - 378px))` } : undefined}
    onMouseEnter={() => onHold?.(true)} onMouseLeave={() => onHold?.(false)}>
    <header><span>专属盯盘</span><span className="num">{beijingText(a.at, "time")}</span><IconButton label="关掉这条提醒" icon={<X />} onClick={onClose} /></header>
    <strong>{a.title}</strong>
    <p>{a.detail}</p>
    <footer><button type="button" onClick={onOpen}>去看看</button>{more > 0 && <span>还有 {more} 条</span>}</footer>
  </aside>;
}

export function PersonalAlerts({ mobile = false }: { mobile?: boolean }) {
  const navigate = useNavigate();
  const pushed = usePushed(EVENTS);
  // 右边开着个股抽屉或 AI 侧栏时往左让开，不盖在它们上面
  const dock = useAiDockState((s) => s.open), dockWidth = useAiDockState((s) => s.width), drawer = useStockDrawer((s) => s.current !== null);
  const dockAside = useMedia(DOCK_SIDE_QUERY);
  const aside = mobile ? 0 : (dock && dockAside ? dockWidth : 0) + (drawer ? DRAWER_WIDTH : 0);
  const query = useQuery<Summary>({
    queryKey: briefKey(), staleTime: 25_000,
    refetchInterval: (q) => briefInterval(q.state.data?.rows.length ?? 0, beijingText(Date.now(), "time"), pushed),
    refetchIntervalInBackground: true,
    queryFn: ({ signal }) => callBackend<Summary>(endpoint + "?summary=1", { signal }),
  });
  const { data, refetch } = query;
  const watching = (data?.rows.length ?? 0) > 0;
  useEffect(() => (watching ? subscribeView(EVENTS, () => { void refetch({ cancelRefetch: false }); }) : undefined), [watching, refetch]);
  /** 这个标签页已经排过队的事 */
  const mine = useRef(new Set<string>());
  const hold = useRef(false);
  const [cards, setCards] = useState<WatchAlert[]>([]);
  const day = data?.today;
  const open = useCallback((a: WatchAlert) => { navigate(alertPath(a)); }, [navigate]);
  /** 看过了（关掉、点开、在眼前停满时间）：记进浏览器，别的标签页跟着收起，刷新后也不再弹 */
  const settle = useCallback((a: WatchAlert) => {
    if (day) markSeen(day, a.keys);
    setCards((q) => q.filter((c) => c.key !== a.key));
  }, [day]);
  useEffect(() => {
    const next = takeAlerts(data, mine.current, Date.now());
    if (!next.length) return;
    setCards((q) => [...q, ...next].slice(-4));
    const prefs = alertPrefs();
    for (const a of next) {
      // 几个标签页都会弹，只让一个念
      if (prefs.voice) void claimOnce(a.key).then((ok) => { if (ok) sayOnce(a.speech); });
      if (prefs.system && typeof document !== "undefined" && document.hidden) systemNotify(a, () => { open(a); settle(a); });
    }
  }, [data, open, settle]);
  // 别的标签页看过了：这边还排着的同一件事收起
  useEffect(() => {
    if (!day) return;
    const sync = (e: StorageEvent) => {
      if (e.key !== null && e.key !== SEEN_KEY) return;
      const done = loadSeen(day);
      setCards((q) => (q.some((c) => done.has(c.key)) ? q.filter((c) => !done.has(c.key)) : q));
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [day]);
  const card = cards[0];
  useEffect(() => {
    // 换了一张（或没有了）：上一张留下的「鼠标停着」不带过来
    hold.current = false;
    if (!card) return;
    let shown = 0;
    // 页面不在眼前的时间不算：回来还看得到
    const t = window.setInterval(() => {
      if (hold.current || document.hidden) return;
      shown += 1000;
      if (shown >= SHOW_MS) settle(card);
    }, 1000);
    return () => window.clearInterval(t);
  }, [card, settle]);
  if (!card) return null;
  return <AlertCard key={card.key} a={card} more={cards.length - 1} mobile={mobile} aside={aside} onHold={(v) => { hold.current = v; }}
    onClose={() => settle(card)} onOpen={() => { open(card); settle(card); }} />;
}
