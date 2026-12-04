/**
 * 盯盘面板「语音盯盘」：语音播报的开关、静音，和最近播报的文字记录；规则（各类事件的开关、冷却、范围、幅度）在「数据 → 语音播报」里设。
 * - 实时：读 useVoiceAlerts.ts 的那份设置和文字记录（页头开关、数据抽屉、这个面板是同一份）。
 * - 回放：不播报，只把这一刻之前按当前规则会播的事件和异动列成文字。
 * 「持仓状态变化」只在本机播、只在本机显示：这个面板不登记进任何给 AI 的页面上下文。
 */
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/Switch";
import { cn } from "@/lib/utils";
import { usePanelVariant } from "../../review/panelVariant";
import { VOICE_UNSUPPORTED } from "../VoiceSettings";
import { useVoiceStore, voiceSupported } from "../useVoiceAlerts";
import { VOICE_EVENT_TYPES, VOICE_STATUS_TEXT, replayVoiceRows, voiceKindName, type VoiceItem, type VoiceSettings } from "../voiceAlerts";
import { useWatchData } from "./WatchData";

export interface VoicePanelViewProps {
  settings: VoiceSettings;
  supported: boolean;
  /** 文字记录，新的在前 */
  log: VoiceItem[];
  blocked?: string | null;
  /** 回放到的时刻（HH:MM）；不在回放 → null */
  replayClock?: string | null;
  onChange: (patch: Partial<Pick<VoiceSettings, "on" | "muted">>) => void;
  /** 打开「数据」抽屉（规则在里面的「语音播报」一节）；没有就只写去哪里设 */
  onOpenRules?: () => void;
}

export function VoicePanelView({ settings, supported, log, blocked, replayClock = null, onChange, onOpenRules }: VoicePanelViewProps) {
  const off = !supported;
  const replay = replayClock != null;
  const onTypes = VOICE_EVENT_TYPES.filter(t => settings.rules[t.key]?.on);
  const empty = replay ? `到 ${replayClock} 为止，按当前规则没有会播的事件。`
    : off ? "浏览器不支持语音，文字记录也不会有。"
    : settings.on ? "还没有播报。打开之后新到的事件才会记在这里。" : "打开语音播报后，播过的会记在这里。";
  return (
    <div className="voice-panel flex h-full min-h-0 flex-col text-caption text-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-3 py-2">
        <Switch on={!off && settings.on} disabled={off} onChange={on => onChange({ on })}>语音播报</Switch>
        <Switch on={settings.muted} disabled={off} onChange={muted => onChange({ muted })}>静音</Switch>
        {onOpenRules
          ? <Button size="sm" onClick={onOpenRules} title="各类事件的开关、冷却、范围和幅度门槛在「数据 → 语音播报」里">规则</Button>
          : <span className="text-3">规则在「数据 → 语音播报」里设</span>}
      </div>
      {off && <p role="status" className="px-3 pt-2 text-warn">{VOICE_UNSUPPORTED}</p>}
      {blocked && !off && <p role="status" className="px-3 pt-2 text-warn">{blocked}</p>}
      {replay && <p role="status" className="px-3 pt-2 text-3">回放不播报。下面是到 {replayClock} 为止、按当前规则会播的事件。</p>}
      <p className="px-3 pt-2 text-3">
        在播 <span className="num text-1">{onTypes.length}</span> / <span className="num">{VOICE_EVENT_TYPES.length}</span> 类：{onTypes.length ? onTypes.map(t => t.name).join("、") : "都关着"}
      </p>
      {log.length === 0 ? <p role="status" className="px-3 py-3 text-body text-3">{empty}</p> : (
        <ol aria-label={replay ? "回放里的事件记录" : "播报记录"} className="min-h-0 flex-1 divide-y divide-line overflow-auto overscroll-contain px-3 py-1">
          {log.map(item => (
            <li key={item.id} className="grid grid-cols-[56px_minmax(0,1fr)_auto] items-baseline gap-2 py-1.5" data-private={item.personal ? "true" : undefined}>
              <span className="font-mono text-3">{item.ts}</span>
              <span className="min-w-0">
                <span className="block break-words text-1">{item.text}</span>
                <span className="text-micro text-3">{voiceKindName(item.kind)}{item.personal ? " · 只在本机" : ""}</span>
              </span>
              {!replay && <span className={cn("shrink-0 text-micro", item.status === "spoken" ? "text-2" : "text-3")}>{VOICE_STATUS_TEXT[item.status]}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function VoicePanel() {
  const d = useWatchData("voice");
  const settings = useVoiceStore(s => s.settings);
  const liveLog = useVoiceStore(s => s.log);
  const blocked = useVoiceStore(s => s.blocked);
  const update = useVoiceStore(s => s.update);
  const board = usePanelVariant() === "board";
  const replay = d.mode === "replay";
  const log = replay ? replayVoiceRows(d.poll.data, settings) : liveLog;
  const body = <VoicePanelView settings={settings} supported={voiceSupported()} log={log} blocked={blocked}
    replayClock={replay ? d.replay?.clock ?? d.poll.data?.clock.slice(0, 5) ?? "这一刻" : null} onChange={update} onOpenRules={d.onOpenData} />;
  return board ? body : <Panel title="语音盯盘" dense bodyClassName="p-0">{body}</Panel>;
}
