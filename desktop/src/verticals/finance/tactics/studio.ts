import { useEffect, useMemo, useState } from "react";
import type { RunSettings, TodayResult, TodayTarget, TacticAst, RunRecord } from "@/lib/tactics";

export const why = (e: unknown) => e instanceof Error ? e.message : "本次请求未完成，请重试";

/** 任何时点只接受当前规则、区间与版本的结果，切走即取消。 */
export function useResearch<T>(signature: string | null, request: (signal: AbortSignal) => Promise<T>, delay = 0) {
  const [revision, set] = useState(0);
  // A → B → A 也重新预检，不能临时复用上一个 A 的通过状态。
  const id = useMemo(() => signature == null ? null : {revision,signature},[revision,signature]);
  const [state, change] = useState<{ id: NonNullable<typeof id>; data?: T; error?: string }>();
  useEffect(() => {
    if (!id) return;
    const c = new AbortController();
    const handle = window.setTimeout(async () => {
      try {
        const data = await request(c.signal);
        if (!c.signal.aborted) change({ id, data });
      } catch (e) {
        if (!c.signal.aborted) change({ id, error: why(e) });
      }
    }, delay);
    return () => { c.abort(); window.clearTimeout(handle); };
    // signature 序列化所有影响请求的参数，忽略每次渲染创建的函数。
  }, [id, delay]);
  const active = state?.id === id ? state : undefined;
  return { loading: !!id && !active, data: active?.data, error: active?.error, retry: () => set(n => n + 1) };
}

export const reportTarget = (r: Pick<RunRecord,"owner">): TodayTarget => r.owner.kind === "preset"
  ? { preset: r.owner.id } : { tactic_id: r.owner.id, version: r.owner.version };

export function simulationHref(target: TodayTarget, s: RunSettings) {
  const q = new URLSearchParams({ simulate: "preset" in target ? "preset:" + target.preset : target.tactic_id });
  if ("version" in target && target.version !== undefined) q.set("version", String(target.version));
  for (const [key, value] of Object.entries(s.range)) q.set(key, String(value));
  for (const key of ["commission_bps", "slippage_pct", "oos_ratio", "execution", "ex_right"] as const)
    if (s[key] != null) q.set(key, String(s[key]));
  return "/modes/advanced?" + q.toString();
}

export function outlineConditions(ast: TacticAst) {
  const paths: { path: string; label: string; id: string }[] = [];
  for (const [area, section] of [["pool_exclude", "股票池"], ["timing", "择时"], ["theme", "题材"], ["stock", "择股"]] as const) {
    if (area === "theme" && ast.scope !== "theme") continue;
    const items = area === "pool_exclude" ? ast[area] : ast[area]?.items;
    items?.forEach((item, i) => paths.push({ path: area+"."+i, label: section+" · "+(i+1), id: item.ind }));
  }
  return paths;
}

export function difference(before: TodayResult, after: TodayResult) {
  const old = new Map(before.picks.map(p => [p.code, p]));
  const next = new Map(after.picks.map(p => [p.code, p]));
  return {
    added: after.picks.filter(p => !old.has(p.code)),
    removed: before.picks.filter(p => !next.has(p.code)),
    shared: after.picks.filter(p => old.has(p.code)),
    reordered: after.picks.filter(p => old.has(p.code) && old.get(p.code)?.order !== p.order),
  };
}


/** 手动实验不随输入启动；参数一改，旧结果立刻隐去，需用户重新确认。 */
export function useExperiment<T>(params: unknown, request: (signal: AbortSignal) => Promise<T>) {
  const id = JSON.stringify(params);
  const [submitted, submit] = useState("");
  const result = useResearch(submitted === id ? id : null, request);
  useEffect(() => { submit(v => v === id ? v : ""); }, [id]);
  return { ...result, run: () => { submit(id); result.retry(); } };
}


/** 复制选股层的单条件变体；只开草稿，保存仍走完整校验。 */
export function withoutCondition(ast: TacticAst, path: string): TacticAst {
  const [area, index] = path.split(".");
  const clone = structuredClone(ast);
  if (area === "stock" || area === "theme" || area === "timing" || area === "pool_exclude") {
    const items = area === "pool_exclude" ? clone[area] : clone[area].items;
    if (Number.isInteger(Number(index)) && Number(index)>=0) items.splice(Number(index),1);
  }
  if (!clone.theme?.items?.length) clone.scope = "stock";
  clone.name = clone.name + " · 变体";
  return clone;
}


/** 最近公布交易日与上海日期相隔多少个自然日，不推断假期或任务状态。 */
export function historyLag(last?: string|null, now = Date.now()): number {
  const midnight = last ? Date.parse(last+"T00:00:00+08:00") : NaN;
  return Number.isFinite(midnight) ? Math.max(0,Math.floor((now-midnight)/86_400_000)) : 0;
}
