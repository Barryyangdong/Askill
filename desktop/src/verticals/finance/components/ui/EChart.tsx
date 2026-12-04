import { useEffect, useRef, useState } from "react";
import * as echarts from "echarts/core";
import { LineChart, BarChart, HeatmapChart, CandlestickChart } from "echarts/charts";
import {
  GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, MarkPointComponent, MarkAreaComponent,
  VisualMapContinuousComponent, DataZoomInsideComponent, DataZoomSliderComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

import { ECHARTS_THEMES, currentEchartsTheme, type EchartsThemeName } from "./echartsTheme";
import { useThemeVersion } from "./chartPalette";
import { useBoardChartHeight } from "../../review/panelVariant";

// 按需注册：全量 echarts 约 1MB，这里只打包用到的折线 / 柱状 / 热力图 / K 线与基础组件。
// 热力图要配连续型 visualMap；长序列（回测净值、K 线）要配缩放条。
// 标注三件：markLine（参考线）、markPoint（极值点）、markArea（区间底色，如资金曲线上的最大回撤起止）。
// 没注册的标注写进 option 不报错、只是不画，所以要用哪种就在这里登记哪种。
echarts.use([
  LineChart, BarChart, HeatmapChart, CandlestickChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, MarkPointComponent, MarkAreaComponent,
  VisualMapContinuousComponent, DataZoomInsideComponent, DataZoomSliderComponent, CanvasRenderer,
]);
for (const [name, theme] of Object.entries(ECHARTS_THEMES)) echarts.registerTheme(name, theme);

interface Props {
  option: echarts.EChartsCoreOption;
  height?: number;
  syncGroup?: string;
  /** 默认跟随页面主题（askill-dark / askill-light） */
  theme?: EchartsThemeName;
}
const groupUsers=new Map<string,number>();

// 轻量 ECharts 容器：初始化 / 跟随窗口 resize / 卸载时 dispose。
// 主题策略：默认套全局主题 askill-dark / askill-light（坐标轴、网格、tooltip、系列色），
// 页面切换主题时整图按新主题重建。option 里写死的颜色仍然优先。
export function EChart({ option, height: ownHeight = 300, syncGroup, theme }: Props) {
  // 看板格里高度由格子给（沉浸式面板填满格子），其余地方用调用方写的高度
  const height = useBoardChartHeight() ?? ownHeight;
  const ref = useRef<HTMLDivElement>(null);
  const inst = useRef<echarts.ECharts | null>(null);
  const [failed, setFailed] = useState(false);
  const themeVersion = useThemeVersion();
  const themeName = theme ?? currentEchartsTheme();

  useEffect(() => {
    if (!ref.current) return;
    inst.current = echarts.init(ref.current, themeName);
    try { inst.current.setOption(option, true); } catch { /* 下面的 option effect 会再试一次并给出失败提示 */ }
    // ResizeObserver 而非 window.resize：侧栏收起/展开改变容器宽度时
    // 并不触发窗口 resize 事件，只监听 window 会让图表保持旧尺寸被裁切
    const ro = new ResizeObserver(() => inst.current?.resize());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      inst.current?.dispose();
      inst.current = null;
    };
    // option 由下一个 effect 负责更新；这里只在主题变了时重建
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeName, themeVersion]);

  useEffect(()=>{
    const chart=inst.current;if(!chart||!syncGroup)return;
    chart.group=syncGroup;groupUsers.set(syncGroup,(groupUsers.get(syncGroup)??0)+1);echarts.connect(syncGroup);
    return()=>{
      chart.group='';const remaining=(groupUsers.get(syncGroup)??1)-1;
      if(remaining>0)groupUsers.set(syncGroup,remaining);else{groupUsers.delete(syncGroup);echarts.disconnect(syncGroup);}
    };
  },[syncGroup, themeName, themeVersion]);

  useEffect(() => {
    // notMerge=true：整份替换，避免旧 series 残留（刷新后型号增减时）
    // 配置有误时 ECharts 会同步抛错；在 effect 里不接住会让 React 卸掉整页，只剩一片空白
    try {
      inst.current?.setOption(option, true);
      setFailed(false);
    } catch (e) {
      console.error("图表渲染失败", e);
      setFailed(true);
    }
  }, [option]);

  return (
    <div className="relative" style={{ height }}>
      <div ref={ref} style={{ height }} />
      {failed && <p className="absolute inset-0 grid place-items-center text-xs text-2">这张图没画出来，数据见正文</p>}
    </div>
  );
}
