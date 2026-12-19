/** 交易模式中的战法定位。旧链接也只打开一张卡，不切换工作台。 */
import { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import type { PanelUpdating, StrategyRef, TacticsView } from "@/lib/tactics";
import type { DeckAction } from "./DeckActions";
import type { DeckSearch } from "./TacticDeck";
import { reportOrigin, tacticDetailHref } from "./reportModel";

export function panelPollMs(up: PanelUpdating): number {
  return up.action === "update" && !up.inferred ? 4000 : 20000;
}

/** 缺失的战法或旧版本不能悄悄改成第一张卡或最新版。 */
export function requestedCard(view: TacticsView, params: URLSearchParams): StrategyRef | null {
  const rule = params.get("rule");
  if (params.has("tactic") || rule !== null) {
    const id = params.get("tactic") ?? (rule && view.migrated_rules?.[rule]) ?? "";
    const requested = params.get("version");
    const version = requested === null ? view.tactics.find(t => t.id === id)?.version
      : /^[1-9]\d{0,8}$/.test(requested) ? Number(requested) : undefined;
    return { kind: "tactic", id, version: version ?? 0 };
  }
  const preset = params.get("preset");
  return preset === null ? null : { kind: "preset", id: preset };
}

export function useDeckNavigation(view: TacticsView | null, modeId: string | undefined, setSearch: (s: DeckSearch) => void) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [editor, setEditor] = useState<DeckAction | null>(null);
  const card = view && requestedCard(view, params);
  const fromCard = location.state?.deck === "inspect" || location.state?.deck === "run";
  const action: DeckAction | null = editor ?? (card ? {
    kind: location.state?.deck === "run" ? "run" : "inspect", ref: card,
  } : null);
  const filter = params.get("lib");
  const create = params.get("new") === "1";
  const available = !!view;

  // 新建和聚焦卡片区是一次性入口，刷新或关闭后不会再弹出。
  useEffect(() => {
    if (!available || (!create && !filter) || params.has("simulate")) return;
    const next = new URLSearchParams(params);
    next.delete("new"); next.delete("lib");
    if (create) {
      for (const key of ["preset","tactic","version","rule"]) next.delete(key);
      setEditor({kind:"new"});
    } else if (filter === "mine" || filter === "preset") {
      setSearch({filter, text:""});
      if (!next.has("preset") && !next.has("tactic") && !next.has("rule")) document.getElementById("trading-deck")?.scrollIntoView({block:"start"});
    }
    setParams(next, {replace:true, preventScrollReset:true});
  }, [available, create, filter, params, setParams, setSearch]);

  function open(next: DeckAction) {
    if (next.kind === "new" || next.kind === "edit") { setEditor(next); return; }
    // 只有从本页主动打开才压入浏览历史，浏览器后退可关闭详情且不销毁模式草稿。
    navigate(tacticDetailHref(next.ref, reportOrigin(location.search, modeId)), {
      state: { deck: next.kind }, preventScrollReset: true,
    });
  }

  function close() {
    if (editor) { setEditor(null); return; }
    if (fromCard) { navigate(-1); return; }
    const next = new URLSearchParams(params);
    for (const key of ["preset","tactic","version","rule","lib","new"]) next.delete(key);
    setParams(next, {replace:true, preventScrollReset:true});
  }

  return { action, open, close, origin: reportOrigin(location.search, modeId).toString() };
}
