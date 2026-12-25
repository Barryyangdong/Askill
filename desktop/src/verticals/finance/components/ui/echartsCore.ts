/**
 * 图表库本体（压缩后约 200 KB）。只有 EChart.tsx 用 import() 按需取它，别处不要直接引用：
 * 静态引进来就会跟着外壳进首屏（test/light_entry.test.ts 守着）。
 */
import { init, connect, disconnect, registerTheme, use } from "echarts/core";
import { LineChart, BarChart, HeatmapChart, CandlestickChart } from "echarts/charts";
import {
  GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, MarkPointComponent, MarkAreaComponent,
  VisualMapContinuousComponent, DataZoomInsideComponent, DataZoomSliderComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

import { ECHARTS_THEMES } from "./echartsTheme";

// 按需注册：全量 echarts 约 1MB，这里只打包用到的折线 / 柱状 / 热力图 / K 线与基础组件。
// 热力图要配连续型 visualMap；长序列（回测净值、K 线）要配缩放条。
// 标注三件：markLine（参考线）、markPoint（极值点）、markArea（区间底色，如资金曲线上的最大回撤起止）。
// 没注册的标注写进 option 不报错、只是不画，所以要用哪种就在这里登记哪种。
use([
  LineChart, BarChart, HeatmapChart, CandlestickChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, MarkPointComponent, MarkAreaComponent,
  VisualMapContinuousComponent, DataZoomInsideComponent, DataZoomSliderComponent, CanvasRenderer,
]);
for (const [name, theme] of Object.entries(ECHARTS_THEMES)) registerTheme(name, theme);

export { init, connect, disconnect };
