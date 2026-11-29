/**
 * 外壳级快捷键（挂一次）和 ? 速查浮层。
 * 键位表见 design-brief「交互骨架」：[ ] 换交易日、I 盘中/收盘、. 隐私、? 速查、G 加字母跳转。
 * ⌘K 在命令面板里登记，⌘J 在 AI 侧栏里登记；J / K / Enter 由各表格的 useRowNav 处理。
 */
import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { X } from "lucide-react";

import { tradingDayActions } from "@/lib/tradingDay";
import { togglePrivacyMode } from "@/hooks/usePrivacyMode";
import { useShell } from "@/lib/shell";
import { formatCombo, registerHotkey, useHotkey, useHotkeyList } from "../../../core/lib/hotkeys";

/** G 再按一个字母：去哪 */
export const GO_TO: { key: string; to: string; label: string }[] = [
  { key: "t", to: "/watch", label: "今日" },
  { key: "r", to: "/shortline", label: "复盘" },
  { key: "h", to: "/shortline/themes", label: "题材" },
  { key: "s", to: "/workbench", label: "个股" },
  { key: "p", to: "/distillation", label: "人物" },
  { key: "m", to: "/my-stocks", label: "我的" },
  { key: "j", to: "/journal", label: "交易日志" },
];

export function GlobalHotkeys() {
  const navigate = useNavigate();
  const setHelp = useShell((s) => s.setHelp);
  useHotkey("[", () => { tradingDayActions.step(-1); }, { description: "上一个交易日", group: "交易日" });
  useHotkey("]", () => { tradingDayActions.step(1); }, { description: "下一个交易日", group: "交易日" });
  useHotkey("i", () => tradingDayActions.toggleMode(), { description: "盘中 / 收盘", group: "交易日" });
  useHotkey(".", () => togglePrivacyMode(), { description: "隐私模式", group: "通用" });
  useHotkey(["?", "shift+/"], () => setHelp(!useShell.getState().help), { description: "快捷键速查", group: "通用" });
  const go = useRef(navigate);
  go.current = navigate;
  useEffect(() => {
    const offs = GO_TO.map((g) => registerHotkey(`g ${g.key}`, () => { void go.current(g.to); }, { description: `去${g.label}`, group: "跳转" }));
    return () => offs.forEach((off) => off());
  }, []);
  return <ShortcutHelp />;
}

const STATIC_ROWS: { spec: string; description: string; group: string }[] = [
  { spec: "j", description: "表格下一行（焦点在表格里）", group: "表格" },
  { spec: "k", description: "表格上一行", group: "表格" },
  { spec: "enter", description: "打开个股抽屉", group: "表格" },
  { spec: "escape", description: "关闭最上层浮层", group: "通用" },
];
const GROUP_ORDER = ["通用", "交易日", "表格", "跳转"];

function ShortcutHelp() {
  const open = useShell((s) => s.help);
  const setHelp = useShell((s) => s.setHelp);
  const listed = useHotkeyList();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setHelp(false); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [open, setHelp]);
  if (!open) return null;
  const rows = [...listed, ...STATIC_ROWS];
  const groups = [...GROUP_ORDER, ...new Set(rows.map((r) => r.group))].filter((g, i, a) => a.indexOf(g) === i);
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-canvas/60 px-2 pt-[12vh]" data-overlay-open
      onMouseDown={(e) => { if (e.target === e.currentTarget) setHelp(false); }}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="快捷键速查" className="floating w-full max-w-lg p-4 outline-none">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-title font-semibold text-1">快捷键</h2>
          <button type="button" onClick={() => setHelp(false)} aria-label="关闭" className="grid h-7 w-7 place-items-center rounded text-3 hover:bg-selected hover:text-1"><X className="h-4 w-4" strokeWidth={1.75} /></button>
        </div>
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {groups.map((g) => {
            const items = rows.filter((r) => r.group === g);
            if (!items.length) return null;
            return (
              <section key={g}>
                <h3 className="mb-1 text-micro font-medium text-3">{g}</h3>
                <dl className="space-y-0.5">
                  {items.map((r) => (
                    <div key={r.spec} className="flex h-6 items-center justify-between gap-3 text-body">
                      <dt className="text-2">{r.description}</dt>
                      <dd><kbd className="rounded-xs border border-line-strong px-1.5 py-px font-sans text-micro text-1">{formatCombo(r.spec)}</kbd></dd>
                    </div>
                  ))}
                </dl>
              </section>
            );
          })}
        </div>
        <p className="mt-3 border-t border-line pt-2 text-caption text-3">不在输入框里时，直接敲代码或拼音就能搜股票（键盘精灵）。</p>
      </div>
    </div>
  );
}
