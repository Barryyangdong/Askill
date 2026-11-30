/**
 * 沉浸式复盘（/shortline/immersive?date=&mode=&scene=）：盘面页的全部面板编排成 7 个场景的全屏看板。
 * ┌ 顶栏 52px：品牌 · 交易日 · 定稿状态 · 场景导航 · 巡航 · 退出
 * └ 场景：一屏看板，不滚整屏；只挂载当前和相邻场景，横向滑动切换
 * 面板放大（Enter / 双击 / 右上角）、自动巡航（空格）、换日联动（[ ]）、个股抽屉、⌘K / ⌘J 照常。
 * 面板清单和排布来自面板注册表（review/panelRegistry.ts），状态逻辑在 sceneState.ts。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { readRhythm } from "@/components/ReviewSentimentRhythm";
import { DataState } from "@/components/ui/DataState";
import { useMarketReview, type ReviewData } from "../pages/DailyReview";
import { exchangeHeadline } from "@/lib/marketReview";
import { breadthLabelOf } from "../review/conclusion";
import { SCENES, sectionReadout } from "../review/panelRegistry";
import { useFeedReadings } from "../review/feed/useFeedReadings";
import { reviewPanel, type PanelToday } from "../review/panels";
import "../review/review.css";
import "./immersive.css";
import { PanelFocus } from "./PanelFocus";
import { SceneGrid, scenePages } from "./SceneGrid";
import { ImmersiveTopBar, type SceneNavItem, type SceneStatus } from "./TopBar";
import { clearEntry, leaveFullscreen } from "./entry";
import { useMarketTone } from "./overview";
import { REVIEW_ROUTE, mountedScenes, sceneOffset } from "./sceneState";
import { SceneSlide, useSceneShell, type SceneShell } from "./shell";
import { SCENE_DEFS, allTakeaways, type TileContext } from "./scenes";
import { useImmersiveDay, type ImmersiveDay } from "./useImmersiveData";

/** 情绪节奏当天的读数（和情绪节奏面板同一份缓存），顶栏「情绪 98」用 */
function useRhythmScore(day: string | null, refreshNonce: number): number | null {
  const [state, setState] = useState<{ day: string; score: number | null } | null>(null);
  useEffect(() => {
    if (!day) return;
    let active = true;
    void readRhythm(day, false).then(r => { if (active) setState({ day, score: r.series.find(p => p.date === day)?.score ?? null }); })
      .catch(() => { if (active) setState({ day, score: null }); });
    return () => { active = false; };
  }, [day, refreshNonce]);
  return state?.day === day ? state.score : null;
}

const panelStatus = (...list: PanelToday["panels"][keyof PanelToday["panels"]][]): SceneStatus =>
  list.some(p => p.state === "loading") ? "loading" : list.some(p => p.state === "done" && !p.result) ? "error" : "ready";

/** 各场景的加载状态：看这个场景主要吃的那几份数据 */
function sceneStatuses(data: ReviewData, today: PanelToday): SceneStatus[] {
  const P = today.panels;
  const page: SceneStatus = !data.ovDone ? "loading" : data.pageErr && !data.page && data.variant !== "historical" ? "error" : "ready";
  const worst = (...s: SceneStatus[]): SceneStatus => (s.includes("loading") ? "loading" : s.includes("error") ? "error" : "ready");
  return [
    worst(page, panelStatus(P.emotion, P.ladder, P.themes, P.facts)),
    page,
    panelStatus(P.emotion, P.cycle, P.facts),
    worst(page, panelStatus(P.ladder, P.firstboard, P.facts)),
    worst(panelStatus(P.themes, P.facts), data.fundsDone ? "ready" : "loading"),
    panelStatus(P.facts),
    worst(page, data.indicatorsDone ? (data.indicatorsError ? "error" : "ready") : "loading"),
  ];
}

type Shell = SceneShell & { day: ImmersiveDay };

function Board({ shell }: { shell: Shell }) {
  const { state, dispatch, mode, day } = shell;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { data } = useMarketReview({ day: day.date, recentDay: day.recentDay, refreshNonce: day.refreshNonce, mode: day.mode, section: "overview" });
  const leave = useCallback((path: string) => {
    void leaveFullscreen();
    clearEntry();
    const next = new URLSearchParams();
    for (const key of ["date", "mode"]) { const v = params.get(key); if (v) next.set(key, v); }
    const q = next.toString();
    navigate(q ? `${path}?${q}` : path);
  }, [navigate, params]);
  const today: PanelToday = useMemo(() => ({
    day: day.day, panels: day.panels, refreshNonce: day.refreshNonce,
    onThemes: () => leave("/shortline/themes"), onVerify: () => leave("/shortline/verify"),
  }), [day.day, day.panels, day.refreshNonce, leave]);
  const rhythmScore = useRhythmScore(data.day, day.refreshNonce);
  const takeaways = useMemo(() => allTakeaways({ data, today, rhythmScore }), [data, today, rhythmScore]);
  const ctx: TileContext = useMemo(() => ({ data, today, takeaways, rhythmScore }), [data, today, takeaways, rhythmScore]);
  const tone = useMarketTone(data);
  const { readings } = useFeedReadings(data, day.panels);

  const head = exchangeHeadline(data.breadth) ?? data.breadth;
  const statuses = sceneStatuses(data, today);
  const items: SceneNavItem[] = SCENES.map((s, i) => ({
    status: statuses[i]!,
    // 场景读数 = 信息流里同一章导航上的短读数（面板注册表的 sectionReadout，一条规则两处用）
    reading: s.section == null ? head?.label ?? breadthLabelOf(head?.upShare) : sectionReadout(s.section, readings).short || null,
  }));

  // 放大的面板：记下它从哪个格子长出来；收回时先播缩回动画再卸载
  const origin = useRef<DOMRect | null>(null);
  const [closing, setClosing] = useState(false);
  const expand = (id: string, rect: DOMRect) => { origin.current = rect; setClosing(false); dispatch({ type: "focus", id }); };
  const collapse = useCallback(() => setClosing(true), []);
  useEffect(() => { if (!state.focus) setClosing(false); }, [state.focus]);
  const focused = state.focus ? reviewPanel(state.focus) : undefined;
  shell.collapseRef.current = state.focus ? collapse : null;

  const pages = scenePages(SCENE_DEFS[state.scene]!, mode).length;
  shell.pagesRef.current = pages;
  const live = data.page?.context.live;
  const settled = data.variant !== "live" || live === false;
  const fetched = day.panels.emotion.state === "done" ? day.panels.emotion.fetched_at : null;
  const clock = fetched ? new Date(fetched).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" }) : "";
  // 整屏没取到（也不是只能按日取的历史日）：不谎报「定稿」
  const missing = data.ovDone && !data.page && data.variant !== "historical";
  const status = day.headBusy && !data.day ? null
    : !data.ovDone ? { settled: false, text: "加载中" }
    : missing ? { settled: false, text: "这一屏没取全" }
    : { settled: !live && settled, text: `${live ? "盘中" : settled ? "收盘定稿" : "收盘"}${clock ? ` ${clock}` : ""}` };

  return <>
    <ImmersiveTopBar td={day.td} status={status} scene={state.scene} items={items} cruising={state.cruising}
      cruiseKey={`${state.scene}:${state.page}`} fullscreen={shell.fullscreen} pages={pages} page={state.page}
      onScene={scene => dispatch({ type: "goto", scene })} onCruise={() => dispatch({ type: "toggleCruise" })}
      onFullscreen={shell.toggleFullscreen} onExit={shell.exit} />
    <main className="imm-stage" data-tone={tone} aria-label={`${SCENES[state.scene]!.title}场景`}>
      {mountedScenes(state.scene, shell.keep).map(id => (
        <SceneSlide key={id} offset={sceneOffset(id, state.scene)} enterFrom={shell.dir} covered={Boolean(focused)}>
          <SceneGrid scene={SCENE_DEFS[id]!} mode={mode} page={id === state.scene ? state.page : 0} ctx={ctx} onExpand={expand} />
        </SceneSlide>
      ))}
      {focused && <PanelFocus key={focused.id} panel={focused} origin={origin.current} ctx={ctx} closing={closing}
        onClose={collapse} onClosed={() => dispatch({ type: "blur" })} />}
    </main>
  </>;
}
export function ImmersiveReview() {
  const day = useImmersiveDay();
  const rootRef = useRef<HTMLDivElement>(null);
  const base = useSceneShell({ count: SCENES.length, route: REVIEW_ROUTE, group: "沉浸式", root: rootRef });
  const { state, dispatch, mode, fullscreen, toggleFullscreen, exit, right } = base;
  const shell: Shell = { ...base, day };

  return (
    <div ref={rootRef} className="imm-root" style={{ right }} data-layout={mode}>
      {day.blocked || !day.marketReady
        ? <>
          <ImmersiveTopBar td={day.td} status={null} scene={state.scene} items={[]} cruising={false} cruiseKey="" fullscreen={fullscreen} pages={1} page={0}
            onScene={scene => dispatch({ type: "goto", scene })} onCruise={() => {}} onFullscreen={toggleFullscreen} onExit={exit} />
          <main className="imm-stage imm-stage-empty">
            {day.blocked
              ? <div className="imm-blocked" role="status">
                  <p className="text-title font-semibold text-1">{day.blocked}，这一天没有可复盘的盘面。</p>
                  <p className="mt-2 text-body text-2">按 <kbd>[</kbd> <kbd>]</kbd> 换一个交易日，或
                    <button type="button" className="mx-1 text-1 underline underline-offset-2" onClick={() => day.td.goLatest()}>回到最近的复盘日</button>。</p>
                </div>
              : <div className="w-80"><DataState loading rows={3} source="复盘日" /></div>}
          </main>
        </>
        : <Board shell={shell} />}
    </div>
  );
}
