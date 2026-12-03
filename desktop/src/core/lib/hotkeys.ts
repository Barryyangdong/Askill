/**
 * 全局快捷键注册表。
 *
 * - 整个应用只在 document 上挂**一个** keydown 监听；组件用 `useHotkey` 登记，卸载时自动注销。
 * - 写法：`"mod+k"`（Mac 是 ⌘，其余是 Ctrl）、`"["`、`"shift+enter"`、`"?"`、两键序列 `"g t"`。
 * - 焦点在输入框 / 文本域 / 下拉 / 可编辑区里时不触发，除非登记时写了 `allowInInput`（⌘K、⌘J 这类）。
 * - 后登记的优先（打开的浮层比页面先拿到 Esc）；一个键被处理了就不再往下传。
 *   handler 返回 false = 「这次不归我管」：接着交给同一个键的其他登记，最后交给键盘精灵。
 * - 输入法正在组字（isComposing / Process / keyCode 229）时任何快捷键都不触发；页面自己的 onKeyDown 用 `isImeComposing` 判断。
 * - 速查浮层（?）读 `listHotkeys()`：只列写了 `description` 的。
 * - 页面登记的裸字母键（盘面 F / J / K）会和拼音抢第一个字母：这类键先「压住」HOLD_MS，
 *   期间接着敲了别的字母或数字，就当是在打拼音，两个字一起交给键盘精灵（fz → 方正证券）；
 *   没接着敲（或按住连发、再按同一个字母、按了别的键）才执行。i / u / v 不会打头拼音，不压；登记时写 `immediate` 也不压。
 *
 * 🔴 Core：这里不认识任何页面和行业词，只管键。
 */
import { useEffect, useRef, useSyncExternalStore } from "react";

export interface KeyLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  /** 按住不放的连发 */
  repeat?: boolean;
}

export interface Combo {
  key: string;
  mod: boolean;
  shift: boolean;
  alt: boolean;
}

const ALIASES: Record<string, string> = { esc: "escape", return: "enter", space: " ", up: "arrowup", down: "arrowdown", left: "arrowleft", right: "arrowright" };

/** 「mod+k」→ { key:"k", mod:true }；序列用空格分开，返回多个 */
export function parseCombo(spec: string): Combo[] {
  return spec.trim().split(/\s+/).map((part) => {
    const tokens = part === "+" ? ["+"] : part.split("+").filter(Boolean);
    const combo: Combo = { key: "", mod: false, shift: false, alt: false };
    for (const raw of tokens) {
      const t = raw.toLowerCase();
      if (t === "mod" || t === "cmd" || t === "meta" || t === "ctrl") combo.mod = true;
      else if (t === "shift") combo.shift = true;
      else if (t === "alt" || t === "option") combo.alt = true;
      else combo.key = ALIASES[t] ?? t;
    }
    return combo;
  });
}

/** 这个按键对不对得上；字符键（? [ ] .）本身已经带了 shift 的结果，不再要求 shift 一致 */
export function matchCombo(e: KeyLike, c: Combo, isMac: boolean): boolean {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  if (key !== c.key) return false;
  const mod = isMac ? !!e.metaKey : !!e.ctrlKey;
  if (mod !== c.mod) return false;
  // 非 Mac 上 meta（Win 键）、Mac 上 ctrl 一律不当快捷键
  if (isMac ? e.ctrlKey : e.metaKey) return false;
  if (!!e.altKey !== c.alt) return false;
  const printable = c.key.length === 1 && !/[a-z0-9]/.test(c.key);
  // 符号键（? [ ] .）的 shift 已经体现在字符里，不再要求一致；但写明了 shift 的（shift+/）必须按着 shift
  if (printable ? c.shift && !e.shiftKey : !!e.shiftKey !== c.shift) return false;
  return true;
}

/**
 * 输入法正在组字：这一下按键是给输入法的（拼音选词的回车、空格、Esc、字母），不是快捷键。
 * 原生事件和 React 合成事件都认（合成事件的 isComposing 在 nativeEvent 上）。
 */
export function isImeComposing(e: { isComposing?: boolean; key?: string; keyCode?: number; nativeEvent?: { isComposing?: boolean; keyCode?: number } }): boolean {
  return Boolean(e.isComposing || e.nativeEvent?.isComposing || e.key === "Process" || e.keyCode === 229 || e.nativeEvent?.keyCode === 229);
}

/** 正在打字的地方：输入框、文本域、下拉、可编辑区 */
export function isTypingTarget(el: unknown): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as { tagName?: string; isContentEditable?: boolean; type?: string; getAttribute?: (n: string) => string | null };
  const tag = (node.tagName ?? "").toUpperCase();
  if (node.isContentEditable) return true;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (node.type ?? "text").toLowerCase();
    return !["button", "submit", "reset", "checkbox", "radio", "range", "color", "file", "image"].includes(type);
  }
  return node.getAttribute?.("role") === "textbox";
}

export const isMacPlatform = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** 速查浮层上的写法：mod+k → ⌘K / Ctrl K */
export function formatCombo(spec: string, isMac = isMacPlatform()): string {
  return parseCombo(spec).map((c) => {
    const key = c.key === " " ? "Space" : c.key === "escape" ? "Esc" : c.key === "enter" ? "Enter" : c.key.length === 1 ? c.key.toUpperCase() : c.key.replace(/^arrow/, "");
    const parts = [c.mod ? (isMac ? "⌘" : "Ctrl ") : "", c.alt ? (isMac ? "⌥" : "Alt ") : "", c.shift ? (isMac ? "⇧" : "Shift ") : "", key];
    return parts.join("");
  }).join(" ");
}

export interface HotkeyOptions {
  /** 速查浮层上的说明；不写就不列 */
  description?: string;
  /** 速查浮层上的分组 */
  group?: string;
  /** 在输入框里也触发（⌘K、⌘J） */
  allowInInput?: boolean;
  enabled?: boolean;
  /** 默认 true */
  preventDefault?: boolean;
  /** 裸字母键也立刻执行，不为键盘精灵压住（见文件头） */
  immediate?: boolean;
}

export type HotkeyHandler = (e: KeyboardEvent) => void | boolean;

interface Entry { id: number; spec: string; combos: Combo[]; handler: { current: HotkeyHandler }; options: HotkeyOptions }

let nextId = 1;
let entries: Entry[] = [];
let listed: { spec: string; description: string; group: string }[] = [];
const subscribers = new Set<() => void>();
let installed = false;
/** 序列的第一键已按下：等第二键（1.2 秒内） */
let pending: { combo: Combo; at: number } | null = null;
const SEQUENCE_MS = 1200;
/** 裸字母快捷键压住多久等下一个字（拼音首字母连敲的间隔一般在 200ms 内） */
export const HOLD_MS = 320;
/** 压住的裸字母快捷键：等下一键或超时 */
let held: Held | null = null;
export interface Held { key: string; fire: () => void }
/** 序列没接上时，第一键和第二键怎么办（交给键盘精灵：gz → 命令面板带入 "gz"） */
let sequenceFallback: ((keys: string) => void) | null = null;
/** 没有任何快捷键处理的可打印键（键盘精灵用） */
let unhandled: ((e: KeyboardEvent) => boolean) | null = null;

function relist() {
  const seen = new Set<string>();
  listed = [];
  for (const e of entries) {
    if (!e.options.description || seen.has(e.spec)) continue;
    seen.add(e.spec);
    listed.push({ spec: e.spec, description: e.options.description, group: e.options.group ?? "通用" });
  }
  subscribers.forEach((s) => s());
}

/**
 * 一次按键交给谁：返回处理它的那条登记（没有就是 null）。纯逻辑，单测用。
 * `entriesNewestFirst` 是按登记先后倒序的列表。
 */
export function resolveKey(
  e: KeyLike & { target?: unknown },
  list: { combos: Combo[]; options: HotkeyOptions }[],
  state: { pending: Combo | null },
  isMac: boolean,
): { kind: "fire"; index: number } | { kind: "start-sequence"; combo: Combo } | { kind: "sequence-miss"; first: Combo } | { kind: "none" } {
  const typing = isTypingTarget(e.target);
  if (state.pending) {
    for (let i = 0; i < list.length; i += 1) {
      const it = list[i]!;
      if (it.options.enabled === false || it.combos.length !== 2) continue;
      if (typing && !it.options.allowInInput) continue;
      if (it.combos[0]!.key === state.pending.key && matchCombo(e, it.combos[1]!, isMac)) return { kind: "fire", index: i };
    }
    return { kind: "sequence-miss", first: state.pending };
  }
  for (let i = 0; i < list.length; i += 1) {
    const it = list[i]!;
    if (it.options.enabled === false || it.combos.length !== 1) continue;
    if (typing && !it.options.allowInInput) continue;
    if (matchCombo(e, it.combos[0]!, isMac)) return { kind: "fire", index: i };
  }
  for (const it of list) {
    if (it.options.enabled === false || it.combos.length !== 2) continue;
    if (typing && !it.options.allowInInput) continue;
    if (matchCombo(e, it.combos[0]!, isMac)) return { kind: "start-sequence", combo: it.combos[0]! };
  }
  return { kind: "none" };
}

/** 一次按键的分派（onKeyDown 的全部逻辑；测试里传假的事件和登记表） */
export function dispatchKeyDown(
  e: KeyLike & { target?: unknown; defaultPrevented?: boolean; isComposing?: boolean; keyCode?: number; preventDefault: () => void },
  env: {
    entries: readonly { combos: Combo[]; handler: { current: (e: never) => void | boolean }; options: HotkeyOptions }[];
    pending: { combo: Combo; at: number } | null;
    now: number;
    isMac: boolean;
    sequenceFallback?: ((keys: string) => void) | null;
    unhandled?: ((e: never) => boolean) | null;
    /** 压住裸字母快捷键（不传 = 立刻执行，单测里的老写法） */
    hold?: (h: Held) => void;
    /** 当前压着的（没有就是 null） */
    held?: () => Held | null;
    /** 清掉压着的（并取消它的计时） */
    release?: () => void;
  },
): { pending: { combo: Combo; at: number } | null } {
  if (e.defaultPrevented || isImeComposing(e)) return { pending: env.pending };
  // 压着一个裸字母：接着敲的是别的字母 / 数字 = 在打拼音，两个字一起进键盘精灵；否则先把压着的执行掉
  const prior = env.held?.();
  if (prior) {
    env.release?.();
    const k = e.key.toLowerCase();
    if (env.sequenceFallback && isElfKey(e) && k !== prior.key) {
      e.preventDefault();
      env.sequenceFallback(prior.key + e.key);
      return { pending: null };
    }
    prior.fire();
  }
  let pend = env.pending && env.now - env.pending.at > SEQUENCE_MS ? null : env.pending;
  let list = [...env.entries].reverse();
  for (;;) {
    const r = resolveKey(e, list, { pending: pend?.combo ?? null }, env.isMac);
    if (r.kind === "fire") {
      pend = null;
      const entry = list[r.index]!;
      const combo = entry.combos[0]!;
      if (env.hold && entry.combos.length === 1 && holdable(combo) && !entry.options.immediate && !e.repeat) {
        // 先压住：这一下可能是拼音的第一个字母
        e.preventDefault();
        const rest = list.slice(r.index);
        env.hold({ key: combo.key, fire: () => { runChain(e, rest, env.unhandled ?? null); } });
        return { pending: null };
      }
      const result = entry.handler.current(e as never);
      // 返回 false：这次不归它管，往下传（同键的其他登记、再到键盘精灵），不吞键
      if (result === false) { list = list.filter((_, i) => i !== r.index); continue; }
      if (entry.options.preventDefault !== false) e.preventDefault();
      return { pending: null };
    }
    if (r.kind === "start-sequence") {
      e.preventDefault();
      return { pending: { combo: r.combo, at: env.now } };
    }
    if (r.kind === "sequence-miss") {
      if (env.sequenceFallback && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && !isTypingTarget(e.target)) {
        e.preventDefault();
        env.sequenceFallback(r.first.key + e.key);
      }
      return { pending: null };
    }
    if (env.unhandled && env.unhandled(e as never)) e.preventDefault();
    return { pending: pend };
  }
}

/** 能压住的键：不带修饰键的单个字母，拼音不会用它打头的 i / u / v 除外 */
function holdable(c: Combo): boolean {
  return !c.mod && !c.alt && !c.shift && /^[a-z]$/.test(c.key) && !"iuv".includes(c.key);
}

/** 压住的键超时或被下一键冲掉时执行：同一个键的登记按顺序问，都说不归它管就交给键盘精灵 */
function runChain(e: KeyLike & { target?: unknown }, list: readonly { combos: Combo[]; handler: { current: (e: never) => void | boolean }; options: HotkeyOptions }[], elf: ((e: never) => boolean) | null) {
  for (const it of list) {
    if (it.options.enabled === false || it.combos.length !== 1 || !matchCombo(e, it.combos[0]!, isMacPlatform())) continue;
    if (it.handler.current(e as never) !== false) return;
  }
  elf?.(e as never);
}

let heldTimer: ReturnType<typeof setTimeout> | null = null;
function releaseHeld() {
  if (heldTimer) clearTimeout(heldTimer);
  heldTimer = null;
  held = null;
}

function onKeyDown(e: KeyboardEvent) {
  const r = dispatchKeyDown(e, {
    entries, pending, now: Date.now(), isMac: isMacPlatform(), sequenceFallback, unhandled,
    held: () => held,
    release: releaseHeld,
    hold: (h) => {
      releaseHeld();
      held = h;
      heldTimer = setTimeout(() => { const x = held; releaseHeld(); x?.fire(); }, HOLD_MS);
    },
  });
  pending = r.pending;
}

function install() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("keydown", onKeyDown);
}

/** 登记一个快捷键（不在 React 里用；返回注销函数） */
export function registerHotkey(spec: string, handler: HotkeyHandler, options: HotkeyOptions = {}): () => void {
  install();
  const entry: Entry = { id: nextId++, spec, combos: parseCombo(spec), handler: { current: handler }, options };
  entries.push(entry);
  relist();
  return () => { entries = entries.filter((x) => x.id !== entry.id); relist(); };
}

/** 组件里登记快捷键；handler 可以每次渲染都是新函数（不会反复注销重登） */
export function useHotkey(spec: string | string[], handler: HotkeyHandler, options: HotkeyOptions = {}): void {
  const ref = useRef(handler);
  ref.current = handler;
  const specs = Array.isArray(spec) ? spec : [spec];
  const sig = specs.join("\u0000");
  const { description, group, allowInInput, enabled, preventDefault } = options;
  useEffect(() => {
    if (enabled === false) return;
    const offs = sig.split("\u0000").map((s, i) =>
      registerHotkey(s, (e) => ref.current(e), { description: i === 0 ? description : undefined, group, allowInInput, preventDefault }));
    return () => offs.forEach((off) => off());
  }, [sig, description, group, allowInInput, enabled, preventDefault]);
}

/** 键盘精灵接口：序列没接上、或者没人处理的可打印键，交给它（命令面板） */
export function setKeyboardElf(handlers: { sequenceMiss: (keys: string) => void; unhandled: (e: KeyboardEvent) => boolean } | null): void {
  install();
  sequenceFallback = handlers?.sequenceMiss ?? null;
  unhandled = handlers?.unhandled ?? null;
}

/** 速查浮层：当前登记的、带说明的快捷键 */
export function listHotkeys() { return listed; }
export function useHotkeyList() {
  return useSyncExternalStore((cb) => { subscribers.add(cb); return () => { subscribers.delete(cb); }; }, () => listed, () => listed);
}

/** 键盘精灵认不认这个键：单个数字或字母，没按修饰键，不在输入框里 */
export function isElfKey(e: KeyLike & { target?: unknown }): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  if (isTypingTarget(e.target)) return false;
  return /^[0-9a-zA-Z]$/.test(e.key);
}

/** 测试用：清空登记 */
export function __resetHotkeys() { entries = []; pending = null; releaseHeld(); relist(); }
