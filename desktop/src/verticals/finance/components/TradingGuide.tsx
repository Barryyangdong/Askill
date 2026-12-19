import type { ReactNode } from "react";
import "./tradingGuide.css";

const paths = {
  modes: [
    ["rules", "选择战法", "勾选卡片加入模式"],
    ["limits", "分配仓位", "设置每只投入比例"],
    ["simulate", "运行模式", "回测或模拟记账"],
  ],
  journal: [
    ["ledger", "记入成交", "手记或 CSV"],
    ["group", "合并进出", "空仓到清仓"],
    ["review", "复核交易", "盈亏与执行"],
  ],
  positions: [
    ["ledger", "录入流水", "期初或逐笔"],
    ["verify", "核对再保存", "按代码与日期"],
    ["group", "重算持仓", "成本与盈亏"],
  ],
} as const;

type Sketch = typeof paths[keyof typeof paths][number][0];

/** 示意图只解释数据流向，不画虚构的收益曲线。 */
function Diagram({ kind }: { kind: Sketch }) {
  return (
    <svg viewBox="0 0 90 54" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {kind === "rules" && <>
        <path d="M38 15H48V39H38M48 27H60" />
        <rect x="9" y="8" width="29" height="14" rx="4" fill="currentColor" fillOpacity=".13" />
        <rect x="9" y="32" width="29" height="14" rx="4" fill="currentColor" fillOpacity=".13" />
        <path d="M16 15H30M16 39H26" /><circle cx="70" cy="27" r="10" fill="currentColor" fillOpacity=".18" />
        <path d="M66 27l3 3 5-6" />
      </>}
      {kind === "limits" && <>
        <path d="M15 12H75M15 27H75M15 42H75" opacity=".45" />
        <path d="M15 12H42M15 27H62M15 42H29" strokeWidth="3" />
        {[42,62,29].map((cx,i)=><circle key={cx} cx={cx} cy={12+i*15} r="4" fill="currentColor" />)}
      </>}
      {kind === "simulate" && <>
        <rect x="14" y="7" width="62" height="39" rx="6" fill="currentColor" fillOpacity=".09" />
        <path d="M14 18H76M34 18V46M20 12H22M26 12H28" />
        <path d="M21 26l2 2 4-5M21 36l2 2 4-5M42 26H61M42 36H53" strokeWidth="2.5" />
      </>}
      {kind === "ledger" && <>
        <rect x="22" y="6" width="45" height="35" rx="5" opacity=".4"/>
        <rect x="15" y="12" width="45" height="35" rx="5" fill="currentColor" fillOpacity=".1"/>
        <path d="M24 22H49M24 29H43M24 36H35M55 31H78L72 25M78 31L72 37" strokeWidth="2.2"/>
      </>}
      {kind === "group" && <>
        <path d="M19 11H37L51 27M19 27H55M19 43H37L51 27" opacity=".8" />
        {[11,27,43].map(cy=><circle key={cy} cx="15" cy={cy} r="4" fill="currentColor" fillOpacity=".3"/>)}
        <circle cx="66" cy="27" r="11" fill="currentColor" fillOpacity=".18"/><path d="M61 27H71" strokeWidth="3"/>
      </>}
      {kind === "review" && <>
        <circle cx="37" cy="23" r="16" fill="currentColor" fillOpacity=".1"/>
        <path d="M50 35L64 47" strokeWidth="5"/><path d="M31 23l4 4 8-9" strokeWidth="2.4"/>
      </>}
      {kind === "verify" && <>
        <path d="M21 9H69V45H21ZM30 19H53M30 26H46M30 33H40"/>
        <circle cx="63" cy="36" r="11" fill="currentColor" /><path d="M58 36l4 4 6-8" stroke="var(--trade-ink)" strokeWidth="2" />
      </>}
    </svg>
  );
}

export function TradingGuide({ kind, title, note, children }: {
  kind: keyof typeof paths; title: string; note: ReactNode; children: ReactNode;
}) {
  return (
    <section className="panel trade-guide" aria-label={title}>
      <div className="trade-lead">
        <h2>{title}</h2>
        <p>{note}</p>
        <div className="mt-5 flex flex-wrap gap-3 [&_.btn]:min-h-11 sm:[&_.btn]:min-h-9">{children}</div>
      </div>
      <ol aria-label="操作流程" className="trade-path">
        {paths[kind].map(([sketch, name, sub]) => (
          <li key={sketch}>
            <Diagram kind={sketch} />
            <strong>{name}</strong>
            <span>{sub}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
