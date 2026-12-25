/**
 * 一个场景的看板：大屏按场景配置的栅格排（12 列 × 若干行，总览按设计稿的三列），整屏不滚动；
 * 小屏（不到 1280×720）每个场景分两屏，每屏两列等高，条状的格子（指标带）独占一行。
 * 够宽但矮的屏（1280×720 这类，档位 short）：通栏多、下面的格子会被压到一百多像素高的场景也分两屏，其余照栅格排。
 * 手机（phone）：全部格子排成一列，按内容高，场景自己往下滚。
 */
import { useMemo, type CSSProperties } from "react";
import { PanelFrame } from "./PanelFrame";
import { pageTiles, sceneMode, type LayoutMode } from "./sceneState";
export { sceneMode };
import type { GridScene, TileDef } from "./scenes";

/** 小屏一屏里的摆法：条状格子各占一整行（按内容高），其余两两一行（等高） */
export function pagedLayout(tiles: Pick<TileDef<unknown>, "key" | "bare">[]): { rows: string; place: Record<string, { column: string; row: string }> } {
  const rows: string[] = [];
  const place: Record<string, { column: string; row: string }> = {};
  const cells = tiles.filter(t => !t.bare);
  for (const t of tiles.filter(x => x.bare)) { rows.push("auto"); place[t.key] = { column: "1 / -1", row: String(rows.length) }; }
  cells.forEach((t, i) => {
    if (i % 2 === 0) rows.push("minmax(0, 1fr)");
    const last = i === cells.length - 1 && i % 2 === 0;
    place[t.key] = { column: last ? "1 / -1" : String((i % 2) + 1), row: String(rows.length) };
  });
  return { rows: rows.join(" "), place };
}

export function scenePages<C>(scene: GridScene<C>, mode: LayoutMode): TileDef<C>[][] {
  return sceneMode(scene, mode) === "paged" ? pageTiles(scene.tiles) : [scene.tiles];
}

export function SceneGrid<C>({ scene, mode: screenMode, page, ctx, onExpand }: {
  scene: GridScene<C>; mode: LayoutMode; page: number; ctx: C;
  onExpand: (panelId: string, origin: DOMRect) => void;
}) {
  const mode = sceneMode(scene, screenMode);
  const pages = useMemo(() => scenePages(scene, mode), [scene, mode]);
  const tiles = pages[Math.min(page, pages.length - 1)] ?? [];
  const paged = useMemo(() => (mode === "paged" ? pagedLayout(tiles) : null), [mode, tiles]);
  const style: CSSProperties | undefined = mode === "phone" ? undefined : paged
    ? { gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gridTemplateRows: paged.rows }
    : { gridTemplateColumns: scene.columns, gridTemplateRows: scene.rows };
  return (
    <div className="imm-grid" style={style} data-scene={scene.id} data-mode={mode}>
      {tiles.map((t, i) => {
        const at = paged ? paged.place[t.key]! : { column: t.column, row: t.row };
        return (
          <PanelFrame key={t.key} tileId={t.key} title={t.title} bare={t.bare} flush={t.flush} fit={t.fit} phone={mode === "phone"} chart={t.chart} index={i} className={t.className}
            style={mode === "phone" ? undefined : { gridColumn: at.column, gridRow: at.row }} meta={t.meta?.(ctx)} aside={t.aside?.(ctx)}
            onExpand={t.focusId ? origin => onExpand(t.focusId!, origin) : undefined}>
            {t.render(ctx)}
          </PanelFrame>
        );
      })}
    </div>
  );
}
