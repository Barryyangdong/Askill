import {
  Activity, BellRing, BookOpenCheck, ChartCandlestick, ChartColumn, ChartNoAxesCombined, ChartPie,
  ChartSpline, CircleDollarSign, Clock3, Compass, Gauge, Grid2X2, Landmark, Layers3, ListFilter, ListTree,
  Newspaper, PanelsTopLeft, ShieldCheck, Telescope, TrendingDown, TrendingUp, Unplug, Waypoints, Zap,
  type LucideIcon,
} from "lucide-react";

export const chapterIcons: Record<string, LucideIcon> = {
  market: ChartNoAxesCombined, emotion: Activity, relay: Layers3,
  themes: Landmark, risk: ShieldCheck, background: Telescope,
};

const unitIcons: Record<string, LucideIcon> = {
  "market.indices": ChartCandlestick, "market.breadth": ChartColumn, "market.exchanges": Landmark,
  "emotion.rhythm": Activity, "emotion.cycle": ChartSpline, "emotion.money": CircleDollarSign,
  "emotion.premium": TrendingUp, "emotion.matrix": Grid2X2, "emotion.loss": TrendingDown,
  "relay.ladder": ListTree, "relay.firstboard": Zap, "relay.metrics": Gauge,
  "relay.lianban": Layers3, "relay.seal": ChartPie, "relay.system": ListFilter, "relay.broken": Unplug,
  "themes.tree": Grid2X2, "themes.news": Newspaper, "themes.tiers": Waypoints, "themes.timing": Clock3,
  "themes.funds": CircleDollarSign, "themes.dragon": Landmark,
  "risk.alerts": BellRing, "risk.events": Zap, "risk.check": BookOpenCheck,
  "background.charts": Compass,
};

export const panelIcon = (id: string) => unitIcons[id] ?? PanelsTopLeft;
