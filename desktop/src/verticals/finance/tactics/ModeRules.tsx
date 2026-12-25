/**
 * 模式的「仓位与候选」：只读地列出仓位档位、名额、候选、战法分配和风控规则，右上角「编辑」开抽屉。
 * 优先使用 Python 生成的本版规则。示例在离线时没有报告，仍展示可精确读取的档位。
 */
import { Pencil } from "lucide-react";

import { cn } from "@/lib/utils";
import type { ModeRunRecord, ModeView } from "@/lib/tactics";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { Panel } from "@/components/ui/Panel";
import { splitRuleText } from "./RuleFlow";
import { RISK_TRAP_NOTE, THEME_LIMIT_NOTE, breadthBands, hasDrawdownRule, refStateText, refVersionText } from "./modeModel";
import { percentage } from "./allocation";

const TH = "px-2 py-1.5 text-left font-normal";
const TD = "px-2 py-1.5 text-left";

export function ModeRules({ mode, record, onEdit, busy }: { mode: ModeView; record?: ModeRunRecord | null; onEdit?: () => void; busy?: boolean }) {
  const v = mode.versions.find((x) => x.version === mode.version) ?? mode.versions.at(-1);
  if (!v) return null;
  const spec = v.spec;
  const bands = breadthBands(spec);
  const run = record?.mode_id === mode.id && record.mode_version === v.version && record.status === "done" ? record : null;
  const rules = v.rules.length ? v.rules : (v.rules_text.length ? v.rules_text : run?.rules_text ?? []).map(splitRuleText);
  const line = (section: string) => rules.find((r) => r.section === section)?.text;
  const strategyLine = (i: number) => line(`战法 ${i + 1}`);
  const riskLines = rules.filter((r) => r.section.startsWith("风控"));
  const tiles: { label: string; value: string; sub?: string }[] = [
    { label: "默认仓位", value: percentage(spec.default_tier), sub: spec.tiers.length ? `另有 ${spec.tiers.length} 档按条件` : "没有按条件的档位" },
    { label: "最多持有", value: `${spec.max_holdings} 只` },
    { label: "单票上限", value: percentage(spec.max_per_stock) },
    { label: "同题材上限", value: spec.max_per_theme === null ? "不限" : `${spec.max_per_theme} 只` },
    { label: "模式候选上限", value: `每天 ${spec.pick_cap} 只` },
    { label: "取票方式", value: spec.take_order === "round_robin" ? "各战法轮流" : "按战法顺序" },
  ];
  return (
    <Panel title="仓位与候选" meta={<span className="num">v{v.version} · 仓位按总资产的百分比</span>} dense
      actions={onEdit && <Button size="sm" variant="ghost" icon={<Pencil />} disabled={busy} onClick={onEdit}>编辑</Button>}>
      <dl className="metric-strip grid-cols-2 sm:grid-cols-3 xl:grid-cols-6" aria-label="仓位与名额">
        {tiles.map((t) => (
          <div key={t.label} className="metric-strip-cell">
            <dt className="truncate text-micro text-2">{t.label}</dt>
            <dd className="num mt-1 truncate text-body font-semibold text-1">{t.value}</dd>
            {t.sub && <dd className="mt-0.5 truncate text-micro text-3">{t.sub}</dd>}
          </div>
        ))}
      </dl>

      <div className="border-t border-line">
        <p className="px-3 pt-2 text-caption text-2">仓位档位 <span className="text-3">每天收盘后从上往下判，先满足的一档生效</span></p>
        <p className="px-3 pb-2 pt-1 text-body leading-6 text-1">{line("仓位档位")?.replace(/^每天收盘后从上往下判，先满足的一档生效[：:]\s*/, "")
          ?? (bands ? "上涨占比 · " + bands.map(b => b.label + " " + b.range + " → " + percentage(b.cap)).join(" · ")
            : spec.tiers.length ? `共 ${spec.tiers.length} 档，默认 ${percentage(spec.default_tier)}` : `没有按条件的档位，每天都是 ${percentage(spec.default_tier)}`)}</p>
      </div>

      <div className="border-t border-line">
        <p className="px-3 pt-2 text-caption text-2">战法分配 <span className="text-3">按这个顺序取票</span></p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-caption">
            <thead><tr className="border-b border-line text-micro text-3">
              <th className="px-3 py-1.5 text-left font-normal">顺序</th><th className={TH}>战法</th><th className={TH}>每天最多候选</th><th className={TH}>每只</th><th className={TH}>启用条件</th><th className={cn(TH, "pr-3")}>预留</th>
            </tr></thead>
            <tbody>
              {spec.strategies.map((s, i) => {
                const ref = mode.refs.find((r) => r.index === i);
                const st = ref ? refStateText(ref) : null;
                const on = s.enabled !== false;
                // 「首板：每天最多 …；每只 …；全部满足才启用：…；预留 …」里的启用条件那一段
                const gate = s.gate?.mode === "always" || !s.gate ? "一直启用" :
                  (strategyLine(i)?.match(/(?:全部满足|任一满足)才启用：.+?(?=；(?:不预留|预留)|$)/)?.[0]
                    ?? (bands ? bands.filter(b => b.active[i]).map(b => b.label).join(" / ") || "各档均暂停"
                      : s.gate.mode === "all" ? "全部满足才启用" : "任一满足就启用"));
                return (
                  <tr key={i} className={cn("border-b border-line align-top last:border-0", !on && "text-3")}>
                    <td className="num px-3 py-1.5 text-left text-3">{i + 1}</td>
                    <td className={TD}>
                      <span className={on ? "text-1" : "text-3"}>{ref?.name ?? "没选战法"}</span>
                      {ref && <span className="num ml-1.5 text-3">{refVersionText(ref)}</span>}
                      {st?.text && <span className={cn("ml-1.5 text-micro", st.warn ? "text-warn" : "text-3")}>{st.text}</span>}
                    </td>
                    <td className={cn(TD, "num", on ? "text-2" : "text-3")}>{s.pick_cap === "auto" ? "按战法自己的「每天取前几只」" : `${s.pick_cap} 只`}</td>
                    <td className={cn(TD, "num", on ? "text-2" : "text-3")}>{s.lot === "equal" ? "按最多持有只数等分" : percentage(s.lot)}</td>
                    <td className={cn(TD, on ? "text-2" : "text-3")}>{gate}</td>
                    <td className={cn(TD, "num pr-3", on ? "text-2" : "text-3")}>{s.reserve ? percentage(s.reserve) : "不预留"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="border-t border-line px-3 py-2">
        <p className="text-caption text-2">风控规则 <span className="text-3">收盘后判的下一个交易日执行；盘中判的在那一刻按当时的价格估算账户读数，当场执行</span></p>
        {riskLines.length ? <ul className="mt-1 space-y-0.5 text-body leading-6 text-1">{riskLines.map((r) => <li key={r.section}><span className="mr-2 text-caption text-3">{r.section}</span>{r.text}</li>)}</ul>
          : <p className="mt-1 text-caption text-3">{spec.risk.length ? `已配置 ${spec.risk.length} 条风控，回测后查看明细。` : "没有风控规则。"}</p>}
        {hasDrawdownRule(spec) && <Notice className="mt-2 text-caption text-2">{RISK_TRAP_NOTE}</Notice>}
      </div>

      <div className="border-t border-line px-3 py-2">
        <p className="text-caption text-2">开仓判定 <span className="text-3">把每天收盘后的大盘读数按固定公式折成情绪指数、多空日、开仓打分和风险档</span></p>
        <p className="mt-1 text-body leading-6 text-1">{line("开仓判定") ?? (spec.open_gate ? "配了开仓判定（规则文字没读到）" : "没有配。账本和次日计划里的开仓读数按默认公式算，只列出来，不影响开仓。")}</p>
      </div>
      <div className="space-y-0.5 border-t border-line px-3 py-2 text-caption leading-5 text-3">
        {line("名额") && <p>{line("名额")}</p>}
        {line("候选") && <p>{line("候选")}</p>}
        {line("记账") && <p>{line("记账")}</p>}
        {spec.max_per_theme !== null && !/快照/.test(line("名额") ?? "") && <p>{THEME_LIMIT_NOTE}</p>}
      </div>
    </Panel>
  );
}
