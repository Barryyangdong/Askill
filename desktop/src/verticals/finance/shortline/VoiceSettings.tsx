/**
 * 语音盯盘的界面：页头的开关（VoiceToggle）和「数据」抽屉里的「语音播报」一节（VoiceSettingsBlock）。
 * 两个 *View 组件只收 props（测试直接渲染它们）；带状态的包装读 useVoiceAlerts.ts 里的那一份设置。
 */
import { Volume2, VolumeX } from "lucide-react";
import { IconButton } from "@/components/ui/IconButton";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { Tabs } from "@/components/ui/Tabs";
import { cn } from "@/lib/utils";
import { VOICE_NEEDS_GESTURE, testVoice, useChineseVoices, useVoiceStore, voiceSupported, type VoiceOption } from "./useVoiceAlerts";
import { Fragment } from "react";
import {
  ALERT_THRESHOLDS, COOLDOWN_MAX, COOLDOWN_MIN, VOICE_EVENT_TYPES, VOICE_GROUPS, VOICE_STATUS_TEXT, clampCooldown,
  type VoiceItem, type VoiceRule, type VoiceScope, type VoiceSettings,
} from "./voiceAlerts";

export const VOICE_UNSUPPORTED = "这个浏览器不支持语音合成（speechSynthesis），没法播报。";
const CONTROL = "h-7 rounded border border-line-strong bg-selected px-2 text-caption text-1 disabled:opacity-50";

/**
 * 页头：语音开关，一个带状态的图标按钮（开着亮起、静音换成划掉的喇叭）。
 * 最近一条播报的文字不再常驻在页头：悬停提示里看得到，读屏照旧实时念（aria-live）；完整记录在「语音播报」面板和「数据」抽屉。
 */
export function VoiceToggleView({ on, muted, supported, latest, needsGesture = false, onChange }: {
  on: boolean; muted: boolean; supported: boolean; latest: VoiceItem | null;
  /** 刷新页面后开关仍开着、还没点过页面：浏览器还不让出声 */
  needsGesture?: boolean;
  onChange: (next: boolean) => void;
}) {
  const active = supported && on;
  const waiting = active && !muted && needsGesture;
  const label = !supported ? "语音（浏览器不支持语音）" : active ? (muted ? "语音（静音）：已开" : waiting ? "语音：已开，点一下页面恢复出声" : "语音：已开") : "语音：已关";
  const hint = !supported ? VOICE_UNSUPPORTED
    : waiting ? VOICE_NEEDS_GESTURE
    : active ? (latest ? `最近：${latest.ts} ${latest.text}（${VOICE_STATUS_TEXT[latest.status]}）。点一下关掉语音播报` : "点一下关掉语音播报")
    : "打开后，新到的急拉、急跌、封板、开板等事件会念出来；规则在「数据」里的「语音播报」";
  return <>
    {active && latest && <span role="status" aria-live="polite" className="sr-only"><span>{latest.ts}</span> {latest.text}</span>}
    {waiting && <span role="status" className="whitespace-nowrap text-caption text-warn">点一下页面恢复语音</span>}
    <IconButton role="switch" aria-checked={active} label={label} hint={hint} disabled={!supported} active={active}
      icon={active && !muted ? <Volume2 /> : <VolumeX />} dot={active ? (muted || waiting ? "warn" : "accent") : undefined} onClick={() => onChange(!on)} />
  </>;
}

export function VoiceToggle() {
  const on = useVoiceStore(s => s.settings.on);
  const muted = useVoiceStore(s => s.settings.muted);
  const latest = useVoiceStore(s => s.log[0] ?? null);
  const needsGesture = useVoiceStore(s => s.needsGesture);
  const update = useVoiceStore(s => s.update);
  return <VoiceToggleView on={on} muted={muted} supported={voiceSupported()} latest={latest} needsGesture={needsGesture} onChange={next => update({ on: next })} />;
}

export interface VoiceSettingsViewProps {
  settings: VoiceSettings;
  supported: boolean;
  voices: VoiceOption[];
  log: VoiceItem[];
  blocked?: string | null;
  /** 最近一次试播用了哪个音色、中途换过哪些 */
  heard?: string | null;
  /** 异动按几分钟窗口判（后端口径，只用来写说明） */
  windowMin?: number;
  onChange: (patch: Partial<Omit<VoiceSettings, "rules">>) => void;
  /** kind = 事件类型注册表里的 key */
  onRule: (kind: string, patch: Partial<VoiceRule>) => void;
  onTest: () => void;
}

export function VoiceSettingsView({ settings, supported, voices, log, blocked, heard = null, windowMin = 3, onChange, onRule, onTest }: VoiceSettingsViewProps) {
  const off = !supported;
  return (
    <div className="space-y-3 text-caption text-2">
      {off && <p role="status" className="text-warn">{VOICE_UNSUPPORTED}</p>}
      {blocked && !off && <p role="status" className="text-warn">{blocked}</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Switch on={!off && settings.on} disabled={off} onChange={on => onChange({ on })}>语音播报</Switch>
        <Switch on={settings.muted} disabled={off} onChange={muted => onChange({ muted })}>静音，只留文字记录</Switch>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-2">音色
          <select aria-label="音色" className={cn(CONTROL, "max-w-56")} disabled={off} value={voices.some(v => v.id === settings.voice) ? settings.voice : ""} onChange={e => onChange({ voice: e.target.value })}>
            <option value="">自动（自然音色优先）</option>
            {voices.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
        </label>
        <Button size="sm" disabled={off} onClick={onTest}>试播</Button>
        {heard && !off && <span role="status" className="text-3">{heard}</span>}
        {!off && voices.length === 0 && <span className="text-3">没列出中文音色，用浏览器默认的</span>}
      </div>

      <table className="data-table w-full text-left" aria-label="播报哪些事件">
        <thead className="text-micro text-3"><tr><th className="py-1 pr-2 font-medium">事件</th><th className="px-2 py-1 font-medium">播报</th><th className="px-2 py-1 font-medium">同一对象冷却</th></tr></thead>
        <tbody>{VOICE_GROUPS.map(group => {
          const types = VOICE_EVENT_TYPES.filter(t => t.group === group);
          if (!types.length) return null;
          return <Fragment key={group}>
            <tr className="border-t border-line"><th scope="rowgroup" colSpan={3} className="pb-0.5 pt-2 text-left text-micro font-medium text-3">{group}{group === "持仓" && " · 只在本机播，文案不含金额和股数"}</th></tr>
            {types.map(t => {
              const rule = settings.rules[t.key] ?? { on: t.defaultOn, cooldownMin: t.defaultCooldownMin };
              return <tr key={t.key} className="border-t border-line">
                <td className="py-1.5 pr-2 text-1" title={t.desc}>{t.name}</td>
                <td className="px-2 py-1.5"><Switch on={rule.on} disabled={off} label={`播报${t.name}`} onChange={on => onRule(t.key, { on })} /></td>
                <td className="px-2 py-1.5">
                  <label className="inline-flex items-center gap-1.5">
                    <input type="number" inputMode="numeric" min={COOLDOWN_MIN} max={COOLDOWN_MAX} step={1} aria-label={`${t.name}冷却分钟数`} disabled={off || !rule.on}
                      className={cn(CONTROL, "num w-14")} value={rule.cooldownMin} onChange={e => onRule(t.key, { cooldownMin: clampCooldown(e.target.value) })} />
                    分钟
                  </label>
                </td>
              </tr>;
            })}
          </Fragment>;
        })}</tbody>
      </table>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="inline-flex items-center gap-2">范围
          <Tabs variant="chip" size="sm" label="语音播报范围" value={settings.scope} onChange={(scope: VoiceScope) => onChange({ scope })}
            options={[{ key: "all", label: "全部" }, { key: "mine", label: "只播持仓与自选" }]} />
        </span>
        <span className="inline-flex items-center gap-2">急拉急跌幅度
          <Tabs variant="chip" size="sm" label="语音播报的幅度门槛" value={String(settings.threshold)} onChange={k => onChange({ threshold: Number(k) })}
            options={ALERT_THRESHOLDS.map(t => ({ key: String(t), label: `≥${t}%` }))} />
        </span>
      </div>

      <ul className="space-y-1 text-3">
        <li>只播打开之后新到的异动（{windowMin} 分钟内的急拉、急跌，封板、开板）；打开前已有的不补播，封板、开板不受幅度限制。</li>
        <li>风向标涨跌停、大盘监控、题材等级升降、新题材、持仓状态变化这五类跟着盯盘轮询回来的事件播，各有各的开关和冷却；范围选「只播持仓与自选」只筛个股异动。</li>
        <li>「持仓状态变化」开着时，页面会在后台每 15 秒算一次持仓读数（只在本机，不发给任何 AI）；没有持仓就没有这类播报。</li>
        <li>一次念一条，最多排 3 条，积压时丢掉最旧的；到手时已过去两分钟以上的不念；页面切到后台不念。</li>
        <li>文案只说名称、事件和幅度，不含价格、金额、股数，也不是买卖建议。「只播持仓与自选」在本机浏览器里筛，不发给任何接口。</li>
      </ul>

      <div>
        <p className="mb-1 font-medium text-1">文字记录 <span className="num font-normal text-3">{log.length} 条</span></p>
        {log.length === 0 ? <p className="text-3">{settings.on && !off ? "还没有播报。" : "打开语音播报后，播过的会记在这里。"}</p>
          : <ol aria-label="播报记录" className="divide-y divide-line">{log.slice(0, 12).map(item => <li key={item.id} className="flex items-baseline gap-2 py-1">
              <span className="font-mono text-3">{item.ts}</span>
              <span className="min-w-0 flex-1 truncate text-1">{item.text}</span>
              <span className={cn("shrink-0 text-micro", item.status === "spoken" ? "text-2" : "text-3")}>{VOICE_STATUS_TEXT[item.status]}</span>
            </li>)}</ol>}
      </div>
    </div>
  );
}

export function VoiceSettingsBlock({ windowMin }: { windowMin?: number }) {
  const { settings, log, blocked, heard, update, updateRule } = useVoiceStore();
  const voices = useChineseVoices();
  return <VoiceSettingsView settings={settings} supported={voiceSupported()} voices={voices} log={log} blocked={blocked} heard={heard} windowMin={windowMin}
    onChange={update} onRule={updateRule} onTest={testVoice} />;
}
