/**
 * 看板格里的列表 / 表格一屏看全：量出这一格还有多高，算放得下几行；放得下就把行撑匀，放不下就只画前几行，
 * 底下写明「还有 N 行」，点它放大看全。不出滚动条，也不无声裁掉。
 * 手机上格子按内容高，不用量：全画，太长的表给 cap，超出的同样写明。
 */
import { createContext, useContext, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

/** 格子交给正文的两件事：是不是手机（按内容高排）、怎么放大（没有 = 这一格不能放大） */
export const TileFitContext = createContext<{ phone: boolean; onMore?: () => void }>({ phone: false });

/** 「还有 N 行」那一条的高度 */
export const MORE_HEIGHT = 28;
/** 手机上一行的高度 */
const PHONE_ROW = 36;

export interface RowFit { count: number; rowHeight: number }

/** 放得下几行、每行多高。height 还没量到（0）时先全画 */
export function fitRowCount({ total, height, head, row, max }: { total: number; height: number; head: number; row: number; max: number }): RowFit {
  if (height <= 0 || total <= 0) return { count: total, rowHeight: row };
  const room = height - head;
  if (total * row <= room) return { count: total, rowHeight: Math.min(max, Math.floor(room / total)) };
  // 要留出「还有 N 行」那一条；再矮也至少画一行
  const left = room - MORE_HEIGHT;
  const count = Math.max(1, Math.floor(left / row));
  return { count, rowHeight: Math.max(row, Math.min(max, Math.floor(left / count))) };
}

export function MoreButton({ onClick, children }: { onClick?: () => void; children: ReactNode }) {
  return onClick
    ? <button type="button" className="imm-more" onClick={onClick}>{children}</button>
    : <p className="imm-more">{children}</p>;
}

export function FitRows({ total, row, max = 44, head = 28, cap, rest, children }: {
  /** 一共几行 */
  total: number;
  /** 一行最矮、最高多少像素（行里的字不换行，高度由这里定） */
  row: number; max?: number;
  /** 表头高度 */
  head?: number;
  /** 手机上最多画几行 */
  cap?: number;
  /** 没画的部分怎么说（「还有 12 天」）；参数 = 画了几行 */
  rest: (shown: number) => string;
  children: (shown: number) => ReactNode;
}) {
  const { phone, onMore } = useContext(TileFitContext);
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || phone || typeof ResizeObserver === "undefined") return;
    const read = () => setHeight(el.clientHeight);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [phone]);
  const fit = phone ? { count: Math.min(total, cap ?? total), rowHeight: Math.max(row, PHONE_ROW) } : fitRowCount({ total, height, head, row, max });
  return (
    <div ref={box} className="fit-rows" style={{ "--fit-row": `${fit.rowHeight}px`, "--fit-head": `${head}px` } as CSSProperties}>
      <div className="fit-scroll">{children(fit.count)}</div>
      {fit.count < total && <MoreButton onClick={onMore}>{rest(fit.count)}{onMore ? "，点开看全" : ""}</MoreButton>}
    </div>
  );
}
