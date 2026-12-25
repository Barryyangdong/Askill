/** 单独成一个文件：只要这一个判断的地方，不用带上整份快捷键（hotkeys.ts 照旧转出去） */

/**
 * 输入法正在组字：这一下按键是给输入法的（拼音选词的回车、空格、Esc、字母），不是快捷键。
 * 原生事件和 React 合成事件都认（合成事件的 isComposing 在 nativeEvent 上）。
 */
export function isImeComposing(e: { isComposing?: boolean; key?: string; keyCode?: number; nativeEvent?: { isComposing?: boolean; keyCode?: number } }): boolean {
  return Boolean(e.isComposing || e.nativeEvent?.isComposing || e.key === "Process" || e.keyCode === 229 || e.nativeEvent?.keyCode === 229);
}
