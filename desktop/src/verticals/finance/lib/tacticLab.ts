import { callBackend } from "./backend";
import type { TodayReply, TodayTarget, RunSettings, TacticAst } from "./tactics";

type Target = TodayTarget | { tactic: TacticAst };
export type Preflight = {
  ready: boolean; blockers: string[]; warnings: string[];
  first: string | null; last: string | null; days: number; warmup: number;
  needs: { key: string; label: string; first: string | null; days: number | null; ok: boolean }[];
  snapshot: string;
};
export type Replay = {
  code: string; name: string; date: string; previous: number | null; frequency: "minute" | "daily";
  bars: { time: string; open: number; high: number; low: number; close: number; volume: number }[];
  note: string;
};
export type Freeze = {
  id: string; run_id: string; name: string; version: number | null; question: string;
  at: string; after: string; snapshot: string; signature: string; seen: number; forward_days: number;
};
export type Comparison = { shared: number; only_before: number; only_after: number; changed: number };
type Scores = { n: number; days: number; avg: number | null; win: number | null };
export type Ablation = Comparison & {label: string; before: Scores; after: Scores};
const post = <T>(action: string, body: Record<string, unknown>, signal?: AbortSignal) =>
  callBackend<T>("/view/tactics", { method: "POST", body: JSON.stringify({ ...body, action }), signal });

export const labApi = {
  preflight: (target: Target, settings: RunSettings, signal?: AbortSignal) =>
    post<Preflight>("preflight", { ...target, settings }, signal),
  preview: (target: Target, options: {date?: string; explain_code?: string; execution?: RunSettings["execution"]; omit?: string} = {}, signal?: AbortSignal) =>
    post<TodayReply>("preview", { ...target, ...options }, signal),
  replay: (target: Target, code: string, date: string, signal?: AbortSignal, until?: string) =>
    post<Replay>("replay_until", { ...target, code, date, until }, signal),
  freeze: (run_id: string, question: string, signal?: AbortSignal) =>
    post<{ frozen: Freeze }>("freeze", { run_id, question }, signal),
  frozen: (target: TodayTarget, signal?: AbortSignal) =>
    post<{ items: Freeze[] }>("frozen", target, signal),
  forget: (id: string, signal?: AbortSignal) =>
    post<{ ok: boolean }>("forget_freeze", { id }, signal),
  forward: (id: string, signal?: AbortSignal) =>
    post<{ run_id: string; status: "running" | "done" }>("forward", { id }, signal),
  compare: (run_id: string, previous_id: string, signal?: AbortSignal) =>
    post<Comparison & { comparable: boolean; reasons: string[] }>("compare_runs", { run_id, previous_id }, signal),
  ablate: (target: TodayTarget, settings: RunSettings, omit: string, signal?: AbortSignal) =>
    post<Ablation>("ablate", { ...target, settings, omit }, signal),
};
