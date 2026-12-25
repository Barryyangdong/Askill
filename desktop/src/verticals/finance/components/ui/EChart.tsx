import { useEffect, useRef, useState } from "react";
import type { ECharts, EChartsCoreOption } from "echarts/core";

import { currentEchartsTheme, type EchartsThemeName } from "./echartsTheme";
import { useThemeVersion } from "./chartPalette";
import { useBoardChartHeight } from "../../review/panelVariant";

/**
 * 图表库按需取（echartsCore.ts）：没有图的页面不下它；有图的页面先出文字和图框，库到了再画。
 * 用到图的页面代码一载入就开始取，不等图挂上来。
 */
type ChartLib = typeof import("./echartsCore");
let lib: ChartLib | null = null;
let libPending: Promise<ChartLib> | null = null;
function chartLib(): Promise<ChartLib> {
  return libPending ??= import("./echartsCore").then(m => (lib = m), (error: unknown) => { libPending = null; throw error; });
}
if (typeof document !== "undefined") void chartLib().catch(() => undefined);

interface Props {
  option: EChartsCoreOption;
  height?: number;
  syncGroup?: string;
  chartRef?: { current: ECharts | null };
  /** 默认跟随页面主题（askill-dark / askill-light） */
  theme?: EchartsThemeName;
}
const groupUsers=new Map<string,number>();

/**
 * 图表建实例排队：一帧里最多花约 8ms 建图，剩下的下一帧接着建。
 * 换视图、开看板时一次挂十几张图，同一帧全建要卡几百毫秒；排开以后界面一直能响应，图一张张出来。
 */
const initQueue: Array<() => void> = [];
let initScheduled = false;
const INIT_BUDGET_MS = 8;
function flushInit() {
  initScheduled = false;
  const start = performance.now();
  while (initQueue.length && performance.now() - start < INIT_BUDGET_MS) initQueue.shift()!();
  if (initQueue.length) scheduleInit();
}
function scheduleInit() {
  if (initScheduled) return;
  initScheduled = true;
  // 页面在后台时 requestAnimationFrame 不跑：用定时器兜底，回到前台不至于一片空白
  let ran = false;
  const run = () => { if (!ran) { ran = true; flushInit(); } };
  requestAnimationFrame(run);
  setTimeout(run, 100);
}
/** 排一个建图任务；返回取消函数（组件在轮到之前就卸掉了） */
export function queueChartInit(job: () => void): () => void {
  let cancelled = false;
  initQueue.push(() => { if (!cancelled) job(); });
  scheduleInit();
  return () => { cancelled = true; };
}

// 轻量 ECharts 容器：初始化 / 跟随窗口 resize / 卸载时 dispose。
// 主题策略：默认套全局主题 askill-dark / askill-light（坐标轴、网格、tooltip、系列色），
// 页面切换主题时整图按新主题重建。option 里写死的颜色仍然优先。
export function EChart({ option, height: ownHeight = 300, syncGroup, theme, chartRef }: Props) {
  // 看板格里高度由格子给（沉浸式面板填满格子），其余地方用调用方写的高度
  const height = useBoardChartHeight() ?? ownHeight;
  const ref = useRef<HTMLDivElement>(null);
  const inst = useRef<ECharts | null>(null);
  const [failed, setFailed] = useState(false);
  // 建好实例后 +1：同步组、option 的 effect 据此在实例建好后再跑一遍
  const [ready, setReady] = useState(0);
  const latest = useRef(option);
  latest.current = option;
  /** 实例上现在画的是哪份 option（建实例时已经画过的，option effect 不再画一遍） */
  const applied = useRef<EChartsCoreOption | null>(null);
  const themeVersion = useThemeVersion();
  const themeName = theme ?? currentEchartsTheme();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let ro: ResizeObserver | null = null;
    // 建实例排队（见 queueChartInit），不和同一屏的其他图挤在一帧里
    let cancel: () => void = () => undefined;
    let gone = false;
    const build = (charts: ChartLib) => { if (!gone) cancel = queueChartInit(() => {
      inst.current = charts.init(el, themeName);
      try { inst.current.setOption(latest.current, true); applied.current = latest.current; } catch { /* 下面的 option effect 会再试一次并给出失败提示 */ }
      // ResizeObserver 而非 window.resize：侧栏收起/展开改变容器宽度时
      // 并不触发窗口 resize 事件，只监听 window 会让图表保持旧尺寸被裁切
      ro = new ResizeObserver(() => inst.current?.resize());
      ro.observe(el);
      setReady(n => n + 1);
    }); };
    if (lib) build(lib);
    else chartLib().then(build, (error: unknown) => { console.error("图表库没取到", error); if (!gone) setFailed(true); });
    return () => {
      gone = true;
      cancel();
      ro?.disconnect();
      inst.current?.dispose();
      inst.current = null;
      applied.current = null;
    };
    // option 由下一个 effect 负责更新；这里只在主题变了时重建
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeName, themeVersion]);

  useEffect(() => {
    if (!chartRef) return;
    chartRef.current = inst.current;
    return () => { chartRef.current = null; };
  }, [chartRef, ready]);

  useEffect(()=>{
    const chart=inst.current,charts=lib;if(!chart||!charts||!syncGroup)return;
    chart.group=syncGroup;groupUsers.set(syncGroup,(groupUsers.get(syncGroup)??0)+1);charts.connect(syncGroup);
    return()=>{
      chart.group='';const remaining=(groupUsers.get(syncGroup)??1)-1;
      if(remaining>0)groupUsers.set(syncGroup,remaining);else{groupUsers.delete(syncGroup);charts.disconnect(syncGroup);}
    };
  },[syncGroup, ready]);

  useEffect(() => {
    // notMerge=true：整份替换，避免旧 series 残留（刷新后型号增减时）
    // 配置有误时 ECharts 会同步抛错；在 effect 里不接住会让 React 卸掉整页，只剩一片空白
    try {
      if (!inst.current || applied.current === option) return;
      inst.current.setOption(option, true);
      applied.current = option;
      setFailed(false);
    } catch (e) {
      console.error("图表渲染失败", e);
      setFailed(true);
    }
  }, [option, ready]);

  return (
    <div className="relative" style={{ height }}>
      <div ref={ref} style={{ height }} />
      {failed && <p className="absolute inset-0 grid place-items-center text-xs text-2">这张图没画出来，数据见正文</p>}
    </div>
  );
}
