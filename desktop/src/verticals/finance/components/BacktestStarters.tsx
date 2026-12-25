import { Link, useInRouterContext } from "react-router-dom";
import { HoldoutTimeline } from "./BacktestHoldout";
import { InfoButton } from "@/components/ui/InfoButton";

const LIBRARY = "/modes?workspace=tactics";
/** 去战法库：在路由里是站内跳转；单独渲染（静态、测试）时退成普通链接 */
function LibraryLink() {
  const style = "ml-1 text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current";
  return useInRouterContext() ? <Link className={style} to={LIBRARY}>去战法库</Link> : <a className={style} href={LIBRARY}>去战法库</a>;
}
const presets=[
 {name:'留出验证',rule:'固定同一参数，分开检查开发区间与后续验证区间。',question:'我想做固定参数留出验证。先问清股票、策略参数、整体日期、holdout_start 验证起始日和假设资金，再调用正式工具。前后每段保留最低样本和预热要求，不自动挑最优参数，不拼接两段收益；若我看过验证结果再调参，请提醒该段已不是未见样本。',tag:'分段对照'},
 {name:'规则组合',rule:'区间突破优先，均线趋势补充；去重后最多 3 个名额，空缺留现金。',question:'验证 rule_combination 日线组合，capacity=3，rules 按顺序为 [{"strategy":"range_breakout","params":{"entry":20,"exit":10}},{"strategy":"ma_cross","params":{"fast":20,"slow":60}}]。先问清固定股票样本、区间与资金假设。解释按规则和代码顺序分配名额、每日再分配、次根开盘成交及选样偏差，再调用正式工具，报告成本和基准对照。这不是历史全市场龙头筛选。',tag:'组合实验'},
 {name:'区间突破',rule:'收盘突破此前 20 根最高价；跌破此前 10 根最低价退出。',question:'验证 range_breakout 区间突破，参数 entry=20、exit=10，使用日线。信号在下一根开盘尝试成交，保留市场约束和实际费用。先问清我想测的股票、区间及资金假设，再调用正式工具。',tag:'新增 · 可执行'},
 {name:'均线趋势',rule:'MA20 在 MA60 上方持有，下方空仓。',question:'验证 ma_cross，fast=20、slow=60，用日线。请先补问股票、区间和资金假设，再运行正式工具，比较基准、回撤和成本。',tag:'可执行'},
 {name:'RSI 回归',rule:'RSI14 低于 30 建立模拟持仓，高于 70 退出。',question:'验证 rsi_reversion，window=14、buy_below=30、sell_above=70，用日线。请先补问股票、区间和资金假设，解释震荡和单边走势下的局限，再运行正式工具。',tag:'可执行'},
 {name:'买入持有对照',rule:'等权持有选定标的，作为其他规则的历史参照。',question:'使用 buy_and_hold 建立历史对照。先问清股票、区间和资金假设，运行正式工具并报告收益、回撤、费用和未平仓状态。',tag:'基准实验'},
];

/** 规则图例，表示关系，不代表行情或回测结果。 */
const symbols = [
  ["M4 12h16M28 12h16", "M24 5v14M4 8v8M44 8v8"],
  ["M3 5h12l8 7h20M3 19h12l8-7", "M38 8l5 4-5 4"],
  ["M3 9h42M3 18h42", "M3 16l9-5 9 4 11-3 10-9"],
  ["M3 17Q12 21 23 11T45 6", "M3 9Q13 5 26 14T45 18"],
  ["M3 6h42M3 18h42", "M3 13L10 4l10 16 7-6 8-11 8 13"],
  ["M6 5v14M42 5v14", "M6 12H42M6 9v6M42 9v6"],
];

export function BacktestStarters({ onChoose, disabled = false, draft = "", symbol }: {
  symbol?: string | null;
  onChoose: (text: string) => void; disabled?: boolean; draft?: string;
}) {
  const question = (text: string) => symbol ? "本次验证的股票是 " + symbol + "。" + text : text;
  const active = presets.find(p => question(p.question) === draft);
  return (
    <section aria-label="回测实验预设" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-1.5 text-caption text-2">
        <span>实验预设{symbol && !disabled ? " · " + symbol : ""}</span>
        <InfoButton label="怎么用预设" described>选择规则 → 补齐实验范围 → 正式回测 → 对照结果</InfoButton>
        <span className="ml-auto text-micro text-3">点击填入草稿，确认后发送</span>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        {presets.map((p, index) => (
          <button type="button" key={p.name} disabled={disabled} onClick={() => onChoose(question(p.question))}
            title={p.rule} aria-pressed={active === p}
            className="flex min-h-11 flex-wrap items-center gap-x-2 rounded-lg border border-line bg-2 px-2.5 py-1.5 text-left text-body text-1 transition-colors hover:border-accent/50 hover:bg-accent/10 aria-pressed:border-accent/60 aria-pressed:bg-accent/10 disabled:opacity-50">
            <svg viewBox="0 0 48 24" aria-hidden="true" fill="none" className="w-8 shrink-0 text-accent sm:w-10" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d={symbols[index]?.[0]} stroke="currentColor" opacity=".5" />
              <path d={symbols[index]?.[1]} stroke="currentColor" />
            </svg>
            <span>{p.name}</span><span className="sr-only"> · {p.rule} · 带入实验草稿</span>
          </button>
        ))}
      </div>
      <div aria-live="polite" className="rounded-lg border border-line px-3 py-2 text-caption text-2">
        {draft.trim() && !active ? <p>当前为自定义草稿。发送后，AI 先确认实验范围和规则。</p> : active && active !== presets[0] ? <p><strong className="mr-2 text-accent">{active.name}</strong>{active.rule}</p> : <>
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <span className="text-1">留出验证 · 时间轴示意</span><span>两段收益分开看</span>
          </div>
          <HoldoutTimeline />
        </>}
      </div>
      <details className="text-caption text-3">
        <summary className="cursor-pointer">龙头、首板、弱转强为什么还不能直接跑？</summary>
        <p className="mt-2">当时的题材身份、连板与封板状态、入选范围及成交规则尚无完整历史覆盖，不能用今天的身份回填。日线预设无法替代这些战法，也不代表盈利有效。</p>
        <p className="mt-1">按涨停、连板、题材选股的战法，在「交易模式」的战法库里用全市场历史行情回测，那里有现成的首板、二板等预设。<LibraryLink /></p>
      </details>
    </section>
  );
}
