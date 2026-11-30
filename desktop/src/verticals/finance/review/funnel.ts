/**
 * 晋级漏斗：首板 → 2板 → 3板 …，每一级标出晋级率。
 * 口径和连板天梯同一套：「k 板」这一级的晋级率 = 今天 k 板里由昨天 (k−1) 板升上来的只数 ÷ 昨天 (k−1) 板的只数（后端 levels[].promoted / base）。
 * 反包（N天M板）也算在 M 板这一层；首板层没有晋级率。昨天的池子没取到时 base 是 null，晋级率写「—」，不写 0。
 */

export interface FunnelLevelInput {
  boards: number;
  stocks?: unknown[] | null;
  base?: number | null;
  promoted?: number | null;
  rate?: number | null;
}

export interface FunnelStep {
  boards: number;
  label: string;
  /** 今天这一层的只数 */
  count: number;
  /** 昨天下一层的只数（晋级的分母） */
  base: number | null;
  promoted: number | null;
  /** 0~1；首板或昨天没取到为 null */
  rate: number | null;
  /** 条形宽度 0~1（按开方压缩，首板几十只时高位也看得见） */
  width: number;
}

const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * 把天梯各层排成漏斗。中间缺的层（今天没有 3 板）补一层 0 只，晋级率按后端给的；最高层以上不补。
 * `maxSteps` 之上的高位合并到最后一级（如「5板+」），晋级率取合并前最低一层的。
 */
export function promotionFunnel(levels: FunnelLevelInput[] | null | undefined, maxSteps = 6): FunnelStep[] {
  const valid = (levels ?? []).filter(l => finite(l.boards) != null && l.boards >= 1);
  if (!valid.length) return [];
  const by = new Map(valid.map(l => [l.boards, l]));
  const top = Math.max(...valid.map(l => l.boards));
  const raw: Omit<FunnelStep, "width">[] = [];
  for (let k = 1; k <= top; k++) {
    const l = by.get(k);
    const count = Array.isArray(l?.stocks) ? l!.stocks!.length : 0;
    const base = k === 1 ? null : finite(l?.base);
    const promoted = k === 1 ? null : finite(l?.promoted);
    const rate = k === 1 ? null : finite(l?.rate) ?? (base && promoted != null ? promoted / base : null);
    raw.push({ boards: k, label: k === 1 ? "首板" : `${k}板`, count, base, promoted, rate });
  }
  let steps = raw;
  if (raw.length > maxSteps) {
    const head = raw.slice(0, maxSteps - 1);
    const tail = raw.slice(maxSteps - 1);
    const first = tail[0]!;
    steps = [...head, { ...first, label: `${first.boards}板+`, count: tail.reduce((n, s) => n + s.count, 0) }];
  }
  const max = Math.max(1, ...steps.map(s => s.count));
  return steps.map(s => ({ ...s, width: s.count === 0 ? 0 : Math.max(0.04, Math.sqrt(s.count / max)) }));
}

/** 「首板 120 → 2板 24（1进2 20%）→ …」纯文本 */
export function funnelText(steps: FunnelStep[]): string {
  return steps.map(s => `${s.label} ${s.count}${s.rate != null ? `（${s.boards - 1}进${s.boards} ${Math.round(s.rate * 100)}%）` : ""}`).join(" → ");
}
