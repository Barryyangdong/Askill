/**
 * 浮层 / 侧栏关上以后焦点该回到哪里（纯逻辑，单测用）。
 * 焦点已经掉到 body（或没有焦点）时还给打开它的那个元素；用户已经点到别处、或那个元素已经不在页面上，就不动。
 *
 * 🔴 Core：不认识任何页面。
 */
export function focusBackTarget<T extends { isConnected?: boolean }>(active: unknown, body: unknown, opener: T | null): T | null {
  if (!opener || opener.isConnected === false) return null;
  if (active && active !== body) return null;
  return opener;
}
