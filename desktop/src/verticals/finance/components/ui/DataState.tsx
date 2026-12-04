import { useEffect, useState, type ReactNode } from "react";
import { CircleAlert, RotateCw } from "lucide-react";

import { cn } from "@/lib/utils";

export type DataStatus = "loading" | "empty" | "error" | "stale" | "ready";

export interface DataStateProps {
  /** 直接给状态；不给就按 loading / error / empty 推 */
  status?: DataStatus;
  loading?: boolean;
  /** 错误：字符串或 Error。显示一句话原因 + 重试，原文放“详情” */
  error?: unknown;
  empty?: boolean;
  /** 空态一句话，默认「没有数据」 */
  emptyText?: ReactNode;
  /** 空态的一个具体动作（按钮或链接） */
  emptyAction?: ReactNode;
  /** 错误时的一句话标题，默认「没取到」 */
  errorTitle?: ReactNode;
  onRetry?: () => void;
  /** 过期数据的时间（如「14:57」）。给了就把内容变灰，右上角标「14:57 的数据」 */
  staleAt?: string | null;
  /** 骨架形状 */
  skeleton?: "metric" | "table" | "text" | "chart";
  /** 骨架行数（table / text） */
  rows?: number;
  /** 多久还没好就提示「比平时慢」，默认 8000ms */
  slowAfter?: number;
  /** 慢的时候点名还在等的数据源 */
  source?: string;
  onCancel?: () => void;
  className?: string;
  children?: ReactNode;
}

function errorText(e: unknown): string {
  if (e == null || e === false) return "";
  if (typeof e === "string") return e;
  if (e instanceof Error) return typeof e.message === "string" ? e.message : errorText(e.message);
  // 不是文字的错误（接口回的对象）：有 message / reason 就用它，否则只说没取到，不把 [object Object] 写到页面上
  if (typeof e === "object") {
    const o = e as { message?: unknown; reason?: unknown; error?: unknown };
    const inner = [o.message, o.reason, o.error].find(x => typeof x === "string" && x.trim()) as string | undefined;
    return inner ?? "原因不明";
  }
  return String(e);
}

/**
 * 统一的数据状态：骨架 → 8 秒后「比平时慢」→ 空态一句话加一个动作 → 错误给原因和重试 → 过期变灰标时间。
 * 内容就绪时原样渲染 children。
 */
export function DataState({
  status, loading, error, empty, emptyText = "没有数据", emptyAction, errorTitle = "没取到", onRetry, staleAt,
  skeleton = "text", rows = 3, slowAfter = 8000, source, onCancel, className, children,
}: DataStateProps) {
  const err = errorText(error);
  const state: DataStatus = status ?? (loading ? "loading" : err ? "error" : empty ? "empty" : staleAt ? "stale" : "ready");
  const slow = useSlow(state === "loading", slowAfter);

  if (state === "loading") {
    return (
      <div role="status" aria-live="polite" aria-busy="true" className={cn("min-w-0", className)}>
        <Skeleton shape={skeleton} rows={rows} />
        {slow
          ? <p className="mt-2 flex items-center gap-2 text-caption text-3">
              比平时慢{source ? `，${source} 还在响应` : ""}
              {onCancel && <button type="button" onClick={onCancel} className="rounded px-1 text-2 hover:bg-layer hover:text-1">取消</button>}
            </p>
          : <span className="sr-only">加载中</span>}
      </div>
    );
  }
  if (state === "error") {
    const detail = err && err !== errorTitle ? err : "";
    return (
      <div role="alert" className={cn("flex min-w-0 items-start gap-2 py-2 text-body", className)}>
        <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-error" strokeWidth={1.75} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-1">{errorTitle}</p>
          {detail && <p className="mt-0.5 break-words text-caption text-2">{detail}</p>}
        </div>
        {onRetry && (
          <button type="button" onClick={onRetry} className="inline-flex h-7 shrink-0 items-center gap-1 rounded px-2 text-caption text-2 hover:bg-layer hover:text-1">
            <RotateCw className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />重试
          </button>
        )}
      </div>
    );
  }
  if (state === "empty") {
    return (
      <div className={cn("flex min-w-0 flex-wrap items-center gap-3 py-2 text-body text-3", className)}>
        <span>{emptyText}</span>{emptyAction}
      </div>
    );
  }
  if (state === "stale") {
    return (
      <div className={cn("relative min-w-0", className)} data-stale="true">
        <span className="num absolute right-0 top-0 z-[1] rounded-xs bg-layer px-1.5 text-micro text-warn">{staleAt} 的数据</span>
        <div className="data-stale">{children}</div>
      </div>
    );
  }
  return <>{children}</>;
}

function useSlow(active: boolean, after: number): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!active) { setSlow(false); return; }
    const timer = window.setTimeout(() => setSlow(true), after);
    return () => window.clearTimeout(timer);
  }, [active, after]);
  return slow;
}

/** 按内容形状画骨架：指标 = 两条灰条，表格 = N 行，图表 = 一块，文字 = N 行长短不一 */
export function Skeleton({ shape = "text", rows = 3, className }: { shape?: DataStateProps["skeleton"]; rows?: number; className?: string }) {
  if (shape === "metric") {
    return <div className={cn("space-y-2", className)} aria-hidden="true"><div className="skeleton h-2.5 w-12" /><div className="skeleton h-5 w-20" /></div>;
  }
  if (shape === "chart") return <div className={cn("skeleton h-40 w-full", className)} aria-hidden="true" />;
  const widths = shape === "table" ? ["100%"] : ["92%", "76%", "84%", "60%"];
  return (
    <div className={cn(shape === "table" ? "space-y-2.5" : "space-y-2", className)} aria-hidden="true">
      {Array.from({ length: shape === "table" ? Math.max(rows, 1) : rows }, (_, i) => (
        <div key={i} className={cn("skeleton", shape === "table" ? "h-3.5" : "h-3")} style={{ width: widths[i % widths.length] }} />
      ))}
    </div>
  );
}
