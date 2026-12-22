import type { LedgerRecord } from "@/lib/backend";
import { OBS_MODES, ruleText, type ObservationRule } from "@/lib/observationForm";
import { verdictLabel } from "@/lib/verdicts";
import { beijingText } from "../../../core/lib/beijingTime";
import "./observationTrail.css";

export interface ObservationCheck {
  status: string;
  checked_at: string;
  reason?: string;
  value?: number;
  limit?: number;
  quote_time?: string;
}
const checkLabel: Record<string, string> = {
  waiting: "尚未触及", triggered: "行情已触及", expired: "观察期结束", unknown: "无法判断",
};

const numberText = (n: number) => n.toLocaleString("zh-CN", { maximumFractionDigits: 4 });
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const checkTime = (check: ObservationCheck) => {
  const t = check.quote_time;
  return t && /^\d{14}$/.test(t)
    ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)} ${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12)}`
    : beijingText(check.checked_at);
};

/** 使用最近核对时的读数。程序核对与用户最终判定分开，旧命中不代表当前又已命中。 */
function distance(rule: ObservationRule, check: ObservationCheck) {
  const { metric } = rule;
  const limit = metric === "limit_up" || metric === "limit_down";
  const target = limit ? check.limit : rule.value;
  const value = check.value;
  if (target == null || value == null || !Number.isFinite(value) || !Number.isFinite(target) ||
      (limit && target <= 0) || !["waiting", "triggered"].includes(check.status)) return null;
  const gap = (metric === "limit_up" || (!limit && rule.operator === "gte")) ? target - value : value - target;
  const show = (n: number, diff = false) => numberText(n) + (metric === "pct" ? (diff ? " 个百分点" : "%") : " 元");
  return {
    value: show(value),
    target: show(target),
    gap: check.status === "waiting" && gap > 0 ? (gap < 0.0001 ? "< " + show(0.0001, true) : show(gap, true)) : "",
  };
}

export function ObservationTrail({ record, check, today, hide }: {
  record: LedgerRecord; check?: ObservationCheck; today: string; hide: boolean;
}) {
  const label = ruleText(record.rule);
  const rule = record.rule as ObservationRule;
  const status = String(record.status || "pending");
  const pending = status === "pending";
  const due = String(record.due ?? "");
  const dueDays = dayPattern.test(due) ? Math.round((Date.parse(due) - Date.parse(today)) / 86400000) : NaN;
  const dueLabel = !Number.isFinite(dueDays) ? "未设日期" : dueDays === 0 ? "今天复核"
    : dueDays < 0 ? `逾期 ${Math.abs(dueDays)} 天` : `${dueDays} 天后复核`;
  const first = record.first_hit as {quote_time:string;value:number}|undefined;
  const firstTime = first ? checkTime({status:"triggered",checked_at:"",quote_time:first.quote_time}) : "";
  const closeDue=rule?.mode==="close" && firstTime.startsWith(today) && beijingText(new Date(),"datetime")<`${today} 15:05`;
  const summary = !pending ? verdictLabel(record.type, status) : first ? (closeDue ? "已触达 · 待收盘核验" : rule?.mode==="close" ? "缺收盘读数 · 待人工复核" : "已触达 · 待人工复核") : dueLabel;
  const checked = label && check ? check : undefined;
  const current = checked && !hide ? distance(rule, checked) : null;
  const checkStatus = first && checked?.status==="waiting" ? "本次未满足" : !label ? "文字观察" : checked ? checkLabel[checked.status] ?? "未知状态" : "暂无核对记录";
  const ruleDisplay = !label ? "手动核验" : hide && !["limit_up", "limit_down"].includes(rule.metric) ? "••••" : label;
  const created = beijingText(String(record.created_at ?? ""), "datetime");
  const judged = String(record.judged_at ?? "");
  return <div className="obs-trail">
    <div className="obs-path">
      <div><small>观察条件{label && rule.mode && ` · ${OBS_MODES[rule.mode]}`}</small><b>{ruleDisplay}</b></div>
      {first && <div data-state="triggered"><small>首次触达</small><b className="num">{firstTime}{!hide && ` · ${numberText(first.value)}${rule?.metric==="pct"?"%":" 元"}`}</b></div>}
      <div data-state={checked?.status}>
        <small>最近核对{checked && <time>{checkTime(checked)}</time>}</small>
        <b>{checkStatus}{current && <span className="num"> · {current.value}</span>}</b>
        {checked?.reason && !hide && <span className="obs-reason">{checked.reason}</span>}
      </div>
      {current?.gap && pending && !(dueDays < 0) && <div data-state="distance">
        <small>距阈值 · 核对时</small><b className="num">{current.gap}</b>
      </div>}
      <div data-state={pending && dueDays <= 0 ? "due" : undefined}>
        <small>{pending ? "复核日" : "判定"} <time>{pending ? due : judged}</time></small>
        <b>{summary}</b>
      </div>
    </div>
    <details>
      <summary>查看记录</summary>
      <ol>
        {created && <li><time>{created}</time>建立观察</li>}
        {checked && <li><time>{beijingText(checked.checked_at, "datetime")}</time>最近一次行情核对 · {checkStatus}
          {current && <span> · 读数 {current.value} / 阈值 {current.target}</span>}</li>}
        {pending && due && <li><time>{due}</time>计划复核</li>}
        {!pending && <li><time>{judged || beijingText(String(record.updated_at ?? ""), "datetime")}</time>{summary}</li>}
        {!created && pending && !checked && !due && <li>暂无时间记录</li>}
      </ol>
    </details>
  </div>;
}
