/**
 * 回收区：删掉的战法或模式先放在这里，留 30 天，到期连它的回测记录（模式还有账本）一起清理。
 * 期间可以恢复（回测记录跟着回来），也可以现在就彻底删除（恢复不了，要再点一次确认）。纯展示。
 */
import { useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";

import type { TrashItem } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { When } from "./When";

/** 离清理还有几天（向上取整）；到期了是 0 */
export function daysLeft(purgeAt: string, now: Date = new Date()): number | null {
  const t = new Date(purgeAt).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.ceil((t - now.getTime()) / 86_400_000));
}

export function leftText(purgeAt: string, now?: Date): string {
  const d = daysLeft(purgeAt, now);
  return d === null ? "清理时间不明" : d === 0 ? "今天清理" : `还剩 ${d} 天`;
}

export interface TrashListProps {
  kind: "战法" | "模式";
  items: readonly TrashItem[];
  /** 留几天（服务端定的，现在是 30） */
  days: number;
  busy?: boolean;
  /** 进门就展开（测试用） */
  defaultOpen?: boolean;
  now?: Date;
  timeZone?: string;
  onRestore: (id: string) => void;
  onPurge: (id: string) => void;
}

export function TrashList({ kind, items, days, busy, defaultOpen = false, now, timeZone, onRestore, onPurge }: TrashListProps) {
  const [asking, setAsking] = useState("");
  if (!items.length) return null;
  const extra = kind === "模式" ? "回测记录和账本" : "回测记录";
  return (
    <details className="border-t border-line" open={defaultOpen || undefined}>
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-caption text-2 hover:text-1">
        <Trash2 className="h-3.5 w-3.5 shrink-0 text-3" strokeWidth={1.75} aria-hidden="true" /><span className="shrink-0 whitespace-nowrap">回收区</span><span className="num shrink-0 text-3">{items.length}</span>
        <span className="min-w-0 truncate text-micro text-3">删掉的{kind}留 {days} 天，到期连{extra}一起清理</span>
      </summary>
      <ul className="divide-y divide-line border-t border-line">
        {items.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body text-2">{t.name} <span className="num text-caption text-3">v{t.version}</span></span>
              <span className="num block text-micro text-3">
                <When iso={t.deleted_at} zone now={now} timeZone={timeZone} /> 删除
              </span>
              <span className="num block text-micro text-3">{leftText(t.purge_at, now)} · {t.run_count} 次回测{t.booking ? " · 删之前在记账" : ""}</span>
            </span>
            {asking === t.id ? (
              <span className="flex flex-wrap items-center gap-1" role="alert">
                <span className="text-caption text-1">彻底删除后恢复不了，{extra}一起删。</span>
                <Button size="sm" variant="danger" disabled={busy} onClick={() => { setAsking(""); onPurge(t.id); }}>彻底删除</Button>
                <Button size="sm" variant="ghost" onClick={() => setAsking("")}>不删</Button>
              </span>
            ) : (
              <span className="flex shrink-0 items-center gap-1">
                <Button size="sm" variant="secondary" icon={<RotateCcw />} disabled={busy} title={`恢复这个${kind}，${extra}跟着回来`} onClick={() => onRestore(t.id)}>恢复</Button>
                <Button size="sm" variant="ghost" disabled={busy} aria-label={`彻底删除 ${t.name}`} onClick={() => setAsking(t.id)}>彻底删除</Button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
