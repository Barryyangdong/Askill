/** 草稿期间只改本地设置。用户确认后才把设置交给主界面。 */
import type { PanelStatus, RunSettings } from "@/lib/tactics";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { RunSettingsForm } from "./Detail";
import { settingsBrief, settingsProblem } from "./settingsModel";
import "./creation.css";

export function runBlocker(settings: RunSettings, panel?: PanelStatus | null) {
  if (!panel?.first || !panel.last || panel.ready === false || panel.empty) return "本机暂无可用行情。可以先保存，回测前请先更新数据。";
  return settingsProblem(settings, panel);
}

export function CreationRun({ settings, panel, onChange }: {
  settings: RunSettings; panel?: PanelStatus | null; onChange: (s: RunSettings) => void;
}) {
  const mode = "capital" in settings;
  return <details className="tc-create-run">
    <summary>
      <strong>回测设置</strong>
      <span>{settings.execution === "explore" ? "历史探索" : "严格执行"} · {settingsBrief(settings)}</span>
      <span className="text-accent">调整</span>
    </summary>
    {!mode && <div className="flex flex-wrap items-center gap-2 px-3 pt-3 text-caption">
      <SegmentedToggle label="成交口径" value={settings.execution ?? "strict"}
        options={[{ key: "strict", label: "严格执行" }, { key: "explore", label: "历史探索" }]}
        onChange={execution => onChange({ ...settings, execution })} />
      <span>严格执行时，收盘确认的信号最快在下一交易日成交。</span>
    </div>}
    <RunSettingsForm settings={settings} panel={panel ?? null} onChange={onChange} />
  </details>;
}
