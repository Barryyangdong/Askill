import { useEffect, useMemo, useState } from "react";
import { WatchPanelLinkContext, type WatchData, type WatchPanelLink } from "../shortline/watch/WatchData";
import { useReplayStore } from "../shortline/watch/stores";
import { minuteToPos } from "../shortline/watch/replay";
import { useChartTarget } from "../shortline/watch/ChartPanels";
import { useThemePicks, useWatchDetail } from "../shortline/watch/themesData";
import { useVoiceStore } from "../shortline/useVoiceAlerts";
import { cutSeries } from "../shortline/watch/frameViews";
import { todayPanelMeta } from "../shortline/todayBoard";
import { PANEL_ICONS, renderWatchPanel } from "../shortline/watch/panelViews";
import { watchMarket } from "./watch";
import { signed, stock, tone, type Picked } from "./model";
import { Atlas, type AtlasControls } from "./Atlas";

function Linked({
  data,
  selection,
  onSelect,
  ...props
}: AtlasControls & { data: WatchData; selection: Picked; onSelect: (p: Picked) => void }) {
  const market = useMemo(() => watchMarket(data), [data]);
  const voice = useVoiceStore((s) => s.settings.on);
  const picks = useThemePicks((s) => s.themes);
  const hydrate = useThemePicks((s) => s.hydrate);
  useEffect(() => {
    hydrate();
  }, [hydrate]);
  const { target } = useChartTarget(data.themes);
  const details = useWatchDetail(target?.kind ?? "stock", target?.code ?? null, !!target, data.mode === "live", data.replay);
  const detail = details.data?.code === target?.code ? details.data : null;
  const clock = data.frame?.t ?? data.replay?.clock ?? null;
  const minutes = detail?.minute?.date === market.day ? cutSeries(detail.minute.points, clock) : [];
  const bars =
    detail?.kline?.bars
      .filter((b) => b.date < market.day || ((!market.replay || (clock ?? "") >= "15:00") && b.date === market.day))
      .slice(-40) ?? [];
  const members = detail?.kind === "theme" ? detail.members : null;
  const panels = market.panels.map((p) => {
    if (p.id === "minute" || p.id === "kline") {
      return {
        ...p,
        title: p.title,
        caption: target?.name ?? "",
        kind: "line" as const,
        unit: p.id === "minute" ? "%" : "",
        points:
          p.id === "minute"
            ? minutes.map((t) => ({ label: t.time, y: t.pct }))
            : bars.map((t) => ({ label: t.date.slice(5), y: t.close })),
        empty: details.loading ? "正在取走势" : target ? "未取得对应走势" : p.empty,
      };
    }
    if (p.id === "members" && !members) {
      const group = target && market.topics.find((t) => t.name === target.name);
      return {
        ...p,
        title: "题材成分 · 代表股",
        rows: group?.members.map((t) => ({ label: t.name, value: t.code, stock: stock(t) })) ?? [],
        empty: target ? "该题材未附名单" : p.empty,
      };
    }
    if (p.id === "members" && members)
      return {
        ...p,
        rows: [...members.ranked, ...members.others].map((t) => ({
          label: t.name,
          stock: stock(t),
          value: signed(t.pct),
          tone: tone(t.pct),
        })),
      };
    if (p.id === "watchStocks" && data.poll.data && !data.poll.data.personal_unavailable) {
      const watch = data.poll.data.watchlist;
      return { ...p, empty: watch.length ? "自选 " + watch.length + " 只" : "暂无自选股" };
    }
    if (p.id === "voice") return { ...p, empty: market.replay ? "回放不播报" : voice ? "已启用播报" : "播报已关闭" };
    if (p.id === "watchThemes" || p.id === "themeOverview")
      return { ...p, empty: picks.length ? "自选 " + picks.length + " 个题材" : "未选题材" };
    return p;
  });
  return (
    <Atlas
      market={{ ...market, panels }}
      {...props}
      picked={selection}
      onPick={onSelect}
      icon={(id) => PANEL_ICONS[todayPanelMeta(id)?.icon ?? "rank"]}
      detail={(id) => (id === "amount" || id === "speed" ? null : renderWatchPanel(id, data))}
      choose={(p) => {
        if (p.minute != null) useReplayStore.getState().dispatch({ type: "enter", pos: minuteToPos(p.minute) });
      }}
    />
  );
}
export function WatchAtlas({ data, ...props }: AtlasControls & { data: WatchData }) {
  const [picked, set] = useState<Picked>(null);
  // Native panels can include user-only rows. Conservatively keep selections made there out of chat.
  const [localOnly, markLocal] = useState(false);
  const select = (v: Picked, local = false) => {
    markLocal(!!v && local);
    set(v);
  };
  const day = data.replay?.date ?? data.board.view?.quote_day ?? data.poll.data?.quote_day;
  useEffect(() => {
    set(null);
    markLocal(false);
  }, [day]);
  const link: WatchPanelLink = {
    group: 1,
    selection: {
      stock: picked && "stock" in picked ? picked.stock : null,
      theme: picked && "topic" in picked ? picked.topic : null,
      last: picked ? ("topic" in picked ? "theme" : "stock") : null,
    },
    pickStock: (s) => select(s ? { stock: stock(s) } : null, true),
    pickTheme: (name) => select(name ? { topic: name } : null, true),
  };
  return (
    <WatchPanelLinkContext.Provider value={link}>
      <Linked data={data} selection={picked} onSelect={select} {...props} active={props.active && !localOnly} />
    </WatchPanelLinkContext.Provider>
  );
}
