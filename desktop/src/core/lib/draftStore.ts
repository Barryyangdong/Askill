/**
 * 没写完的长文字（提问、观察条件、复核依据……）的临时保管，免得刷新或页面重开时丢掉。
 *
 * - 平时只放在内存里：在站内换页再回来还在；提交成功或清空输入框就删。
 * - 页面要重开的那一刻（刷新、一键更新后重载）才写进本标签页的 sessionStorage；
 *   重开后第一次用到时全部读回内存并从 sessionStorage 删掉 —— 浏览器里不长期留着。关掉标签页就没了。
 * - 键名带「归属」（由上层用 configureDrafts 接上，本机版固定是 local）：没有归属时不读不写，
 *   换了账号读不到别人的草稿。
 */
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export const DRAFT_PREFIX = "askill-draft:";
/** 单条草稿最长留多少字；再长的不进 sessionStorage（内存里照留） */
export const DRAFT_MAX_CHARS = 20_000;
/** 最多留多少条 */
export const DRAFT_MAX_ITEMS = 40;

let scopeOf: () => string | null = () => "local";
const live = new Map<string, string>();
let absorbed: string | null = null;

/** 接上「现在是谁」：返回 null = 没有归属，草稿不读不写 */
export function configureDrafts(next: { scope: () => string | null }): void {
  scopeOf = next.scope;
}

function browserStorage(): DraftStorage | null {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; }
}

const fullKey = (scope: string, key: string) => `${DRAFT_PREFIX}${scope}:${key}`;

/** 重开后的第一次：把这个归属的草稿读回内存，sessionStorage 里的草稿（不管是谁的）全部删掉 */
function absorb(scope: string, storage: DraftStorage | null): void {
  if (absorbed === scope || !storage) return;
  absorbed = scope;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k?.startsWith(DRAFT_PREFIX)) keys.push(k); }
    for (const k of keys) {
      const v = storage.getItem(k);
      if (v && k.startsWith(fullKey(scope, "")) && !live.has(k)) live.set(k, v);
      storage.removeItem(k);
    }
  } catch { /* 读不了就当没有草稿 */ }
}

export function readDraft(key: string, storage: DraftStorage | null = browserStorage()): string {
  const scope = scopeOf();
  if (!scope) return "";
  absorb(scope, storage);
  return live.get(fullKey(scope, key)) ?? "";
}

/** 记下草稿；空字符串 = 删掉（提交成功、主动清空时传空） */
export function writeDraft(key: string, text: string): void {
  const scope = scopeOf();
  if (!scope) return;
  const k = fullKey(scope, key);
  live.delete(k);
  if (!text) return;
  live.set(k, text);
  // 条数有上限：超了丢最早写的
  while (live.size > DRAFT_MAX_ITEMS) live.delete(live.keys().next().value as string);
}

export function clearDraft(key: string): void {
  writeDraft(key, "");
}

/** 没有记录编号的输入框（比如针对某一段文字的草稿）：拿那段文字算一个短标记拼进 key，不同文字不串 */
export function draftId(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${(h >>> 0).toString(36)}${text.length.toString(36)}`;
}

/** 页面要重开了：把内存里这个归属的草稿写进 sessionStorage。返回写了几条 */
export function flushDrafts(storage: DraftStorage | null = browserStorage()): number {
  const scope = scopeOf();
  if (!scope || !storage) return 0;
  let n = 0;
  for (const [k, v] of live) {
    if (!k.startsWith(fullKey(scope, "")) || v.length > DRAFT_MAX_CHARS) continue;
    try { storage.setItem(k, v); n++; } catch { /* 存满了：这条不留 */ }
  }
  return n;
}

/** 测试用：回到刚加载的样子 */
export function resetDraftsForTest(): void {
  live.clear();
  absorbed = null;
  scopeOf = () => "local";
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("pagehide", () => { flushDrafts(); });
