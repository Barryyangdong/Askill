/**
 * AI 回答里的证据编号（[ev-xxxx]）：登记处 + 正文里的可点 chip。
 *
 * - 页面把自己手里的证据登记进来（`useRegisterEvidence`），例如页面上「查看依据」那一份；
 *   chip 悬停时按编号查：字段、值、来源、取数时间。
 * - 查不到的编号照样渲染成 chip，但说清楚「本页没有这条的明细」——不编造。
 * - `evidenceRemark()` 是 remark 插件：只改正文里的文字节点，不碰代码、链接、图片。
 *
 * 🔴 Core：不认识任何行业词，只认编号格式。
 */
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Link, Root, RootContent, Text } from "mdast";
import { isImeComposing } from "../lib/hotkeys";

export interface EvidenceRef {
  id: string;
  field?: string;
  value?: string | number | null;
  unit?: string;
  period?: string;
  source?: string;
  fetchedAt?: string;
  /** 原文一行（解析不出字段时整行显示） */
  line?: string;
}

const registry = new Map<string, EvidenceRef>();
const listeners = new Set<() => void>();
let version = 0;
const emit = () => { version += 1; listeners.forEach((l) => l()); };

export function registerEvidence(items: EvidenceRef[]): () => void {
  for (const it of items) registry.set(it.id, it);
  emit();
  return () => {
    let changed = false;
    for (const it of items) if (registry.get(it.id) === it) { registry.delete(it.id); changed = true; }
    if (changed) emit();
  };
}

export function useRegisterEvidence(items: EvidenceRef[] | null | undefined): void {
  const sig = (items ?? []).map((x) => `${x.id}\u0001${x.line ?? ""}\u0001${x.value ?? ""}`).join("\u0000");
  const latest = useRef(items);
  latest.current = items;
  useEffect(() => (latest.current?.length ? registerEvidence(latest.current) : undefined), [sig]);
}

export function useEvidence(id: string): EvidenceRef | undefined {
  useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => version, () => version);
  return registry.get(id);
}

/**
 * 解析「key field = value unit (period) [id] — note」这种一行证据（后端 evidenceLine 的写法）。
 * 认不出就只留原文。
 */
export function parseEvidenceLine(id: string, line: string): EvidenceRef {
  const m = /^(?:(.+?)\s+)?([A-Za-z_][\w.]*)\s*=\s*(.+?)(?:\s+\(([^)]*)\))?\s*\[[^\]]+\](?:\s*—\s*(.*))?$/.exec(line.trim());
  if (!m) return { id, line };
  const [, key, field, value, period] = m;
  return { id, field: key ? `${key} · ${field}` : field, value: value?.trim(), period, line };
}

/** 只在 GROUP 认出的方括号里用：编号之间一定隔着空格或标点，不用再看前后是什么字 */
const EVIDENCE_ID = /(?:ev|calc)-[A-Za-z0-9-]{4,}/g;
const GROUP = /\[\s*(?:(?:ev|calc)-[A-Za-z0-9-]{4,}\s*[,，、;；]?\s*)+\]/g;

/** remark 插件：正文里方括号包着的证据编号 → 链接节点 #evidence:<id>，再由 `a` 组件渲染成 chip */
export function evidenceRemark() {
  return () => (tree: Root) => {
    const order = new Map<string, number>();
    const visit = (parent: Root | RootContent) => {
      if (!("children" in parent) || ["link", "linkReference", "image", "imageReference", "inlineCode", "code"].includes(parent.type)) return;
      const out: RootContent[] = [];
      for (const child of parent.children as RootContent[]) {
        if (child.type !== "text") { visit(child); out.push(child); continue; }
        let at = 0;
        for (const g of child.value.matchAll(GROUP)) {
          const start = g.index!;
          if (start > at) out.push({ type: "text", value: child.value.slice(at, start) } as Text);
          for (const id of g[0].match(EVIDENCE_ID) ?? []) {
            if (!order.has(id)) order.set(id, order.size + 1);
            out.push({ type: "link", url: `#evidence:${id}`, title: id, children: [{ type: "text", value: `E${order.get(id)}` }] } as Link);
          }
          at = start + g[0].length;
        }
        if (at === 0) out.push(child);
        else if (at < child.value.length) out.push({ type: "text", value: child.value.slice(at) } as Text);
      }
      (parent as { children: RootContent[] }).children = out;
    };
    visit(tree);
  };
}

const timeText = (iso?: string) => {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(t);
};

/** 证据 chip：悬停 / 聚焦显示明细，点一下钉住 */
export function EvidenceChip({ id, children }: { id: string; children?: ReactNode }) {
  const ev = useEvidence(id);
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const tip = useId();
  const open = hover || pinned;
  const wrap = useRef<HTMLSpanElement>(null);
  // 靠右放不下就往左展开（侧栏只有 400 宽）
  const [alignRight, setAlignRight] = useState(false);
  useEffect(() => {
    if (!open || !wrap.current) return;
    const r = wrap.current.getBoundingClientRect();
    setAlignRight(r.left + 268 > window.innerWidth);
  }, [open]);
  const rows: [string, ReactNode][] = ev ? [
    ...(ev.field ? [["字段", ev.field] as [string, ReactNode]] : []),
    ...(ev.value != null && ev.value !== "" ? [["值", `${ev.value}${ev.unit ?? ""}`] as [string, ReactNode]] : []),
    ...(ev.period ? [["日期", ev.period] as [string, ReactNode]] : []),
    ...(ev.source ? [["来源", ev.source] as [string, ReactNode]] : []),
    ...(ev.fetchedAt ? [["取数", timeText(ev.fetchedAt)] as [string, ReactNode]] : []),
  ] : [];
  return (
    <span ref={wrap} className="relative inline-block align-baseline" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button type="button" aria-describedby={open ? tip : undefined} aria-expanded={pinned}
        onClick={() => setPinned((v) => !v)} onFocus={() => setHover(true)} onBlur={() => { setHover(false); }}
        onKeyDown={(e) => { if (!isImeComposing(e) && e.key === "Escape" && pinned) { e.preventDefault(); e.stopPropagation(); setPinned(false); } }}
        data-evidence={id}
        className={`evidence-chip ${ev ? "" : "evidence-chip-missing"}`}>
        {children ?? id}
      </button>
      {open && (
        <span id={tip} role="tooltip" className="evidence-pop" style={alignRight ? { left: "auto", right: 0 } : undefined}>
          <span className="block font-mono text-micro text-3">{id}</span>
          {ev ? (rows.length
            ? rows.map(([k, v]) => <span key={k} className="flex gap-2"><span className="w-8 shrink-0 text-3">{k}</span><span className="min-w-0 break-words text-1">{v}</span></span>)
            : <span className="block break-words text-1">{ev.line}</span>)
            : <span className="block text-2">本页没有这条证据的明细，无法核对。</span>}
        </span>
      )}
    </span>
  );
}
