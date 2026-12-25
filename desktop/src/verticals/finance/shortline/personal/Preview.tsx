import { useState } from "react";

/** 示例里的四个时刻。数字是编的，只为说明什么时候提醒、什么时候不提醒 */
const moments = [
  { time: "09:40", label: "还差一点", sealed: 2, up: 4, text: "名单里 4 只在涨，够了；题材里只有 2 家涨停，还差 3 家。不提醒。" },
  { time: "10:12", label: "条件满足", sealed: 5, up: 4, text: "题材涨停到了 5 家，名单 4 只在涨：两个数第一次同时达到，马上提醒你。" },
  { time: "10:31", label: "不再满足", sealed: 7, up: 2, text: "题材更热了（7 家），可名单里只剩 2 只在涨：题材在走，你的票没跟。再提醒一次。" },
  { time: "15:00", label: "收盘结果", sealed: 8, up: 2, text: "收盘没同时满足。回头可以点回 10:12 和 10:31，看当时名单里各只的价。" },
] as const;
const GOAL = { sealed: 5, up: 4, total: 6 };

function Meter({ label, value, goal, unit }: { label: string; value: number; goal: number; unit: string }) {
  return <div className="pw-metric" data-ok={value >= goal}>
    <h3>{label}</h3>
    <div className="pw-value">{value}<small>{unit} · 要 {goal} {unit}</small></div>
    <div className="pw-meter" aria-hidden="true"><i style={{ width: Math.min(100, 100 * value / goal) + "%" }} /></div>
  </div>;
}

/** 四个时刻的可点示例 */
function WatchDemo() {
  const [idx, set] = useState(1);
  const m = moments[idx]!;
  return <div className="pw-example">
    <div className="pw-line"><span>示例 · 数字是编的</span>
      <div className="pw-story" role="group" aria-label="切换示例时刻">
        {moments.map((x, i) => <button type="button" key={x.time} aria-pressed={i === idx} onClick={() => set(i)}><b>{x.time}</b>{x.label}</button>)}
      </div>
    </div>
    <div className="pw-stats" aria-live="polite">
      <Meter label="题材里涨停" value={m.sealed} goal={GOAL.sealed} unit="家" />
      <Meter label={`名单 ${GOAL.total} 只里高于昨收`} value={m.up} goal={GOAL.up} unit="只" />
    </div>
    <p>{m.text}</p>
  </div>;
}

/** 还没有规则时：说清这一页盯什么、什么时候提醒，给一个「新建规则」 */
export function Preview({ create, disabled }: { create: () => void; disabled?: boolean }) {
  return <div className="pw-box pw-intro">
    <div className="pw-stack">
      <h2>题材起来了，我的票跟上没有？</h2>
      <p>挑一个题材，定一组自己的票，再设两个数：题材里涨停达到几家、名单里几只跟上（高于昨收、涨 3% 或 5% 以上、涨停，四档任选）。09:25 竞价结果出来先核对一次，交易时段约每半分钟核对一次，两个数同时达到的那一刻提醒你；之后不再满足、收盘结果也各说一声。</p>
      <WatchDemo />
      <ul className="pw-facts">
        <li>在短线王任何页面都会弹出提示，可以打开出声和系统通知；也可以接到微信、飞书群、企业微信群或钉钉群，短线王开着就能收到，不用守着页面。</li>
        <li>名单最多 50 只。每条规则每天最多提醒三次（首次满足、之后不再满足、收盘结果），几条一起变时合成一条，不会刷屏。</li>
        <li>只按你设的条件核对行情，不读你的持仓和成交，不给买卖建议。</li>
      </ul>
    </div>
    <div className="pw-foot"><button type="button" className="pw-button pw-primary" disabled={disabled} onClick={create}>新建规则</button></div>
  </div>;
}
