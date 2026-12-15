import { Panel } from "@/components/ui/Panel";
import { fmtMoney, fmtPct, toneOf, type ModeStress } from "@/lib/tactics";

function Meter({ ratio }: { ratio: number }) {
  return <span className="relative h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-layer" aria-hidden>
    <span className="absolute inset-y-0 left-0 rounded-full bg-current opacity-70" style={{ width: `${100 * Math.min(ratio, 1)}%` }} />
  </span>;
}

/** 固定成交路径的敏感度，只用回测截止日内成交，不将样本外的尾部卖出带入。 */
export function ModeStressView({ stress: s }: { stress: ModeStress }) {
  const metrics = [
    ["区间双边成交额", fmtMoney(s.gross)], ["税费合计", fmtMoney(s.fees, 2)],
    ["平均仓位", s.avg_invested == null ? "—" : fmtPct(s.avg_invested, 1)],
    ["最长回撤期", `${s.underwater} 个交易日`],
    ["买入占前日成交额峰值", s.max_ratio == null ? "暂无可测成交" : fmtPct(s.max_ratio, 4)],
    ["缩量或容量不足", s.limit == null ? "未设硬上限" : `${s.limited} 笔`],
  ] as const;
  return <Panel title="容量与执行成本" meta="按原成交路径估算 · 不含区间结束后的交易" dense>
    <dl className="metric-strip grid-cols-2 sm:grid-cols-3 xl:grid-cols-6">
      {metrics.map(([label, value]) => <div className="metric-strip-cell" key={label}>
        <dt className="text-micro text-2">{label}</dt>
        <dd className="num mt-1 text-body font-semibold text-1">{value}</dd>
      </div>)}
    </dl>
    <div className="grid gap-2 border-t border-line text-caption text-2 md:grid-cols-2">
      <div className="px-3 py-2">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <h4 className="font-medium text-1">等比放大买入金额</h4>
          <span className="num text-micro text-3">超过前日成交额 {s.assumed_limit}% · {s.limit == null ? "参考线" : "规则上限"}</span>
        </div>
        {s.measured ? s.scale.map(({ multiple, over }) => <div key={multiple} className="num mt-2 flex items-center gap-3">
          <span className="w-8">{multiple}×</span>
          <span className="flex flex-1 items-center text-warn"><Meter ratio={over / s.measured} /></span>
          <span className="w-24 text-right text-1">{over} / {s.measured} 笔</span>
        </div>) : <p className="py-3 text-3">{s.filled ? "成交额资料不全，容量无法验证。" : "区间内没有买入成交。"}</p>}
        <p className="mt-2 text-micro text-3">可测 {s.measured} / {s.filled} 笔买入 · 仅以前日成交额估计，未模拟盘口深度。</p>
      </div>
      <div className="border-line px-3 py-2 md:border-l">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <h4 className="font-medium text-1">每笔追加滑点</h4>
          <span className="text-micro text-3">新增成本（元） · 压力后累计收益</span>
        </div>
        {s.gross > 0 ? s.slippage.map(({ bps, drag, return_pct: pct }) => <div key={bps} className="num mt-2 flex items-center gap-3">
          <span className="w-12">+{bps} bp</span>
          <span className="flex flex-1 items-center text-accent"><Meter ratio={bps / 20} /></span>
          <span className="text-right text-2">{fmtMoney(drag, 2)}</span>
          <span className={`w-20 text-right ${toneOf(pct)}`}>{fmtPct(pct, 2, true)}</span>
        </div>) : <p className="py-3 text-3">区间内没有成交。</p>}
        <p className="mt-2 text-micro text-3">1 bp = 0.01% · 按买卖双边金额计费，未重排仓位和后续委托。</p>
      </div>
    </div>
  </Panel>;
}
