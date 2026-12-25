import { CohortButton } from "@/shortline/CohortReview";
import { ReviewAtlas } from "../atlas/ReviewAtlas";
import { useCallback, useMemo, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { DataState } from "@/components/ui/DataState";
import { useMarketReview } from "../pages/DailyReview";
import { useFeedReadings } from "../review/feed/useFeedReadings";
import type { PanelToday } from "../review/panels";
import "../review/review.css";
import "./immersive.css";
import { ImmersiveTopBar } from "./TopBar";
import { clearEntry, leaveFullscreen } from "./entry";
import { REVIEW_ROUTE } from "./sceneState";
import { useSceneShell, type SceneShell } from "./shell";
import { useImmersiveDay, type ImmersiveDay } from "./useImmersiveData";
import { beijingText } from "../../../core/lib/beijingTime.ts";

type Shell = SceneShell & { day: ImmersiveDay };

function Board({ shell }: { shell: Shell }) {
  const { state, dispatch, day } = shell;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { data } = useMarketReview({ day: day.date, recentDay: day.recentDay, mode: day.mode, section: "overview", hintDay: day.day });
  const leave = useCallback((path: string) => {
    void leaveFullscreen();
    clearEntry();
    const next = new URLSearchParams();
    for (const key of ["date", "mode"]) { const v = params.get(key); if (v) next.set(key, v); }
    const q = next.toString();
    navigate(q ? `${path}?${q}` : path);
  }, [navigate, params]);
  const today: PanelToday = useMemo(() => ({
    day: day.day, panels: day.panels,
    onThemes: () => leave("/shortline/themes"), onVerify: () => leave("/shortline/verify"),
  }), [day.day, day.panels, leave]);
  const { readings } = useFeedReadings(data, day.panels);
  const live = data.page?.context.live;
  const settled = data.variant !== "live" || live === false;
  const fetched = day.panels.emotion.state === "done" ? day.panels.emotion.fetched_at : null;
  const clock = fetched ? beijingText(fetched, "time") : "";
  // 整屏没取到（也不是只能按日取的历史日）：不谎报「定稿」
  const missing = data.ovDone && !data.page && data.variant !== "historical";
  const status = day.headBusy && !data.day ? null
    : !data.ovDone ? { settled: false, text: "加载中" }
    : missing ? { settled: false, text: "这一屏没取全" }
    : { settled: !live && settled, text: `${live ? "盘中" : settled ? "收盘定稿" : "收盘"}${clock ? ` ${clock}` : ""}` };

  return <>
    <ImmersiveTopBar slot={day.day && <CohortButton day={day.day}/>} td={day.td} status={status} scene={0} items={[]} scenes={[]} cruising={false}
      cruiseKey="" fullscreen={shell.fullscreen} pages={1} page={0} compact={shell.mode === "phone"} hints={<span>[ / ] 换日　F 全屏　Esc 收回</span>}
      onScene={() => {}} onCruise={() => {}} onFullscreen={shell.toggleFullscreen} onExit={shell.exit} />
    <main className="imm-stage" aria-label="复盘全屏">
      <ReviewAtlas key={day.day} data={data} today={today} panels={day.panels} day={day.day ?? ""} r={readings}
        active focus={state.focus ? Number(state.focus) : null}
        onFocus={index => dispatch(index == null ? { type: "blur" } : { type: "focus", id: String(index) })} />
    </main>
  </>;
}
export function ImmersiveReview() {
  const day = useImmersiveDay();
  const rootRef = useRef<HTMLDivElement>(null);
  const base = useSceneShell({ count: 1, route: REVIEW_ROUTE, group: "沉浸式", root: rootRef });
  const { state, dispatch, mode, fullscreen, toggleFullscreen, exit, right } = base;
  const shell: Shell = { ...base, day };

  return (
    <div ref={rootRef} className="imm-root" style={{ right }} data-layout={mode}>
      {day.blocked || !day.marketReady
        ? <>
          <ImmersiveTopBar td={day.td} status={null} scenes={[]} hints={<span>[ / ] 换日</span>} scene={state.scene} items={[]} cruising={false} cruiseKey="" fullscreen={fullscreen} pages={1} page={0} compact={mode === "phone"}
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
