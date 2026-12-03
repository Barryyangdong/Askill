/**
 * 外壳级快捷键（挂一次）和 ? 速查浮层。
 * 键位表见 design-brief「交互骨架」：[ ] 换交易日、I 盘中/收盘、. 隐私、? 速查。
 * ⌘K 在命令面板里登记，⌘J 在 AI 侧栏里登记；J / K / Enter 由各表格的 useRowNav 处理。
 * 🔴 不登记 G 加字母的跳转，也不登记拼音会打头的单字母：键盘精灵靠第一个字母打开（敲 gjzq 找国金证券、gtja 找国泰君安），
 *    `g j` 这类序列会把拼音吞掉一半。去各页用 ⌘K 命令面板敲页面名（jr / jyrz …）。
 */
import { useEffect, useRef } from "react";
import { X } from "lucide-react";

import { tradingDayActions } from "@/lib/tradingDay";
import { togglePrivacyMode } from "@/hooks/usePrivacyMode";
import { useShell } from "@/lib/shell";
import { formatCombo, isImeComposing, useHotkey, useHotkeyList } from "../../../core/lib/hotkeys";
import { GLOBAL_KEYS } from "@/lib/commandItems";

export function GlobalHotkeys() {
  const setHelp = useShell((s) => s.setHelp);
  useHotkey(GLOBAL_KEYS.dayPrev, () => { tradingDayActions.step(-1); }, { description: "上一个交易日", group: "交易日" });
  useHotkey(GLOBAL_KEYS.dayNext, () => { tradingDayActions.step(1); }, { description: "下一个交易日", group: "交易日" });
  useHotkey(GLOBAL_KEYS.mode, () => tradingDayActions.toggleMode(), { description: "盘中 / 收盘", group: "交易日" });
  useHotkey(GLOBAL_KEYS.privacy, () => togglePrivacyMode(), { description: "隐私模式", group: "通用" });
  useHotkey([GLOBAL_KEYS.help, "shift+/"], () => setHelp(!useShell.getState().help), { description: "快捷键速查", group: "通用" });
  return <ShortcutHelp />;
}

const STATIC_ROWS: { spec: string; description: string; group: string }[] = [
  { spec: "j", description: "表格下一行（焦点在表格里）", group: "表格" },
  { spec: "k", description: "表格上一行", group: "表格" },
  { spec: "enter", description: "打开个股抽屉", group: "表格" },
  { spec: "escape", description: "关闭最上层浮层", group: "通用" },
];
const GROUP_ORDER = ["通用", "交易日", "表格"];

/** 登记的快捷键里有没有裸数字键（有 = 这一屏敲数字不会唤起键盘精灵） */
export function digitsRegistered(listed: readonly { spec: string }[]): boolean {
  return listed.some(r => /^[0-9]$/.test(r.spec));
}

function ShortcutHelp() {
  const open = useShell((s) => s.help);
  const setHelp = useShell((s) => s.setHelp);
  const listed = useHotkeyList();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => { if (isImeComposing(e)) return; if (e.key === "Escape") { e.preventDefault(); setHelp(false); } };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [open, setHelp]);
  if (!open) return null;
  const rows = [...listed, ...STATIC_ROWS];
  // 当前页面把数字键登记成了快捷键（沉浸式的场景直达）：脚注别再说「直接敲代码」
  const digitsTaken = digitsRegistered(listed);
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
        <p className="mt-3 border-t border-line pt-2 text-caption text-3">{digitsTaken
          ? <>这一屏的数字键用来切场景：搜股票用 {formatCombo("mod+k")}，或直接敲拼音字母（键盘精灵）。</>
          : <>不在输入框里时，直接敲代码或拼音就能搜股票（键盘精灵）；去别的页面用 {formatCombo("mod+k")} 敲页面名。</>}</p>
      </div>
    </div>
  );
}
