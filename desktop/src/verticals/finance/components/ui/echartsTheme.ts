/**
 * ECharts 全局主题 askill-dark / askill-light（设计规范“图表”一节）。
 * - 数值轴放右侧，最多 4 个刻度；网格线极淡；不画坐标轴刻度线
 * - 默认不标数据点（symbol: none），图例默认隐藏（图例内联到标题行）
 * - 系列色：强调色、琥珀、主文字色、灰；红绿只表示涨跌
 * - tooltip：浮层底色，1px 控件描边，12px，不加阴影
 * EChart 组件默认按当前 data-theme 选用；调用方 option 里写死的颜色仍然优先。
 */
type Tokens = {
  text1: string; text2: string; text3: string; text4: string; line: string; lineStrong: string; grid: string;
  bg2: string; up: string; down: string; warn: string; accent: string; flat: string;
};

const INK: Tokens = {
  text1: "#EEF5FC", text2: "#B2C1D1", text3: "#95A8BC", text4: "#434A55", line: "#232E39", lineStrong: "#3D4C5C", grid: "#202C38",
  bg2: "#17212C", up: "#FF7482", down: "#44D6A3", warn: "#F6BC70", accent: "#64DDF5", flat: "#8A929D",
};
const PAPER: Tokens = {
  text1: "#121417", text2: "#4B5360", text3: "#7B8390", text4: "#A9AFB8", line: "#E4E7EC", lineStrong: "#D0D5DD", grid: "#EEF0F3",
  bg2: "#FFFFFF", up: "#D92D3A", down: "#0E9F5E", warn: "#B7791F", accent: "#067BA7", flat: "#7B8390",
};

export const FONT_FAMILY = '"Inter Askill", -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';

export function buildEchartsTheme(t: Tokens) {
  const valueAxis = {
    position: "right",
    axisLine: { show: false }, axisTick: { show: false },
    axisLabel: { color: t.text3, fontSize: 12, hideOverlap: true },
    splitLine: { lineStyle: { color: t.grid } }, splitNumber: 4,
    nameTextStyle: { color: t.text3, fontSize: 12 },
  };
  const categoryAxis = {
    axisLine: { lineStyle: { color: t.lineStrong } }, axisTick: { show: false },
    axisLabel: { color: t.text3, fontSize: 12, hideOverlap: true }, splitLine: { show: false },
  };
  return {
    backgroundColor: "transparent",
    color: [t.accent, t.warn, t.text1, t.flat, t.text3],
    textStyle: { fontFamily: FONT_FAMILY, fontSize: 12, color: t.text3 },
    title: { textStyle: { color: t.text1, fontSize: 13, fontWeight: 600 }, subtextStyle: { color: t.text3, fontSize: 12 } },
    grid: { left: 8, right: 8, top: 16, bottom: 20, containLabel: true },
    categoryAxis, valueAxis, timeAxis: categoryAxis, logAxis: valueAxis,
    line: { symbol: "none", showSymbol: false, lineStyle: { width: 2 }, emphasis: { lineStyle: { width: 2 } } },
    bar: { itemStyle: { borderRadius: 0 } },
    candlestick: { itemStyle: { color: t.up, color0: t.down, borderColor: t.up, borderColor0: t.down } },
    tooltip: {
      backgroundColor: t.bg2, borderColor: t.lineStrong, borderWidth: 1, padding: [6, 8],
      textStyle: { color: t.text1, fontSize: 12, fontFamily: FONT_FAMILY },
      extraCssText: "box-shadow:none;border-radius:4px;",
      axisPointer: { lineStyle: { color: t.text4, type: "dashed" }, crossStyle: { color: t.text4 } },
    },
    axisPointer: { lineStyle: { color: t.text4, type: "dashed" }, label: { backgroundColor: t.lineStrong, color: t.text1, fontSize: 12 } },
    legend: { show: false, textStyle: { color: t.text2, fontSize: 12 }, itemWidth: 8, itemHeight: 8, icon: "circle" },
    markLine: { symbol: "none", lineStyle: { color: t.text4, type: "dashed", width: 1 }, label: { color: t.text3, fontSize: 12 } },
    markPoint: { label: { color: t.text1, fontSize: 12 } },
    dataZoom: {
      borderColor: t.line, backgroundColor: "transparent", fillerColor: "rgba(127,127,127,.12)",
      handleStyle: { color: t.lineStrong, borderColor: t.text4 }, textStyle: { color: t.text3 },
      dataBackground: { lineStyle: { color: t.text4 }, areaStyle: { color: t.grid } },
    },
    visualMap: { textStyle: { color: t.text3 } },
  };
}

export const ECHARTS_THEMES = { "askill-dark": buildEchartsTheme(INK), "askill-light": buildEchartsTheme(PAPER) } as const;
export type EchartsThemeName = keyof typeof ECHARTS_THEMES;

/** 当前页面主题 → ECharts 主题名 */
export function currentEchartsTheme(): EchartsThemeName {
  if (typeof document === "undefined") return "askill-dark";
  const t = document.documentElement.dataset.theme;
  return t === "paper" || t === "light" || t === "tonghuashun" ? "askill-light" : "askill-dark";
}

/** 图表里用到的 token 色（option 里需要显式写颜色时用，和主题一致） */
export function chartTokens(): Tokens {
  return currentEchartsTheme() === "askill-light" ? PAPER : INK;
}
