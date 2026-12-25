import { declareDocKind, userStore } from "./user_store.ts";

const KEYS = new Set(["workspace", "candidate-presets", "candidate-form", "workbench", "chart-settings", "panel-order", "panel-history", "panel-detail"]);
const MAX = 128000;
// All full preference entries, plus their keys and the export envelope.
export const PREFERENCE_BACKUP_MAX_BYTES = KEYS.size * MAX + 1024;

/** preferences/<key>.json 与 preferences/before-restore.json */
declareDocKind("preference", { dir: "preferences", maxBytes: PREFERENCE_BACKUP_MAX_BYTES });
/** preferences/<key>.json.backup:上一次保存前的内容 */
declareDocKind("preference-backup", { dir: "preferences", ext: ".json.backup", maxBytes: MAX });

type Entry = { revision: number; value: unknown };
const EMPTY: Entry = { revision: 0, value: null };
const parse = (body: string | null): Entry => (body === null ? { ...EMPTY } : JSON.parse(body) as Entry);

export async function preference(root: string, key: string): Promise<Entry> {
  if (!KEYS.has(key)) throw new Error("Unsupported preference");
  return parse((await userStore(root).docs.get("preference", key))?.body ?? null);
}
export async function savePreference(root: string, key: string, value: unknown, expected: number): Promise<Entry> {
  if (!KEYS.has(key)) throw new Error("Unsupported preference");
  const store = userStore(root);
  const { next, prevBody } = await store.docs.update("preference", key, (cur) => {
    const prev = parse(cur);
    if (prev.revision !== expected) throw new Error("设置已在其他窗口更新，请重新载入后修改。");
    const next = { revision: prev.revision + 1, value };
    const json = JSON.stringify(next);
    if (Buffer.byteLength(json) > MAX) throw new Error("设置内容过大");
    return { body: json, result: { next, prevBody: cur } };
  });
  if (prevBody !== null) await store.docs.put("preference-backup", key, prevBody);
  return next;
}

export async function preferenceBackup(root: string) {
  const docs = await userStore(root).docs.getMany("preference", [...KEYS]);
  const preferences: Record<string, Entry> = Object.fromEntries([...KEYS].map((key) => [key, parse(docs.get(key)?.body ?? null)]));
  return { version: 1, created_at: new Date().toISOString(), preferences };
}
export async function restorePreferences(root: string, input: unknown) {
  const bundle = input as Awaited<ReturnType<typeof preferenceBackup>>;
  if (!bundle || bundle.version !== 1 || !bundle.preferences || typeof bundle.preferences !== "object" || Array.isArray(bundle.preferences)) throw Error("Invalid backup format");
  const entries = Object.entries(bundle.preferences);
  if (!entries.length || entries.some(([key, item]) => !KEYS.has(key) || !item || !Number.isInteger(item.revision) || !Object.hasOwn(item, "value")) || Buffer.byteLength(JSON.stringify(bundle)) > PREFERENCE_BACKUP_MAX_BYTES) throw Error("Invalid backup entries");
  // Validate every entry before the first write. Preserve the previous complete bundle.
  for (const [, item] of entries) if (Buffer.byteLength(JSON.stringify(item)) > MAX) throw Error("Preference too large");
  const store = userStore(root);
  const before = await preferenceBackup(root);
  await store.docs.put("preference", "before-restore", JSON.stringify(before));
  try { for (const [key, item] of entries) await savePreference(root, key, item.value, (await preference(root, key)).revision); }
  catch (error) {
    for (const [key, item] of Object.entries(before.preferences)) {
      if (item.revision === 0) await store.docs.remove("preference", key);
      else await store.docs.put("preference", key, JSON.stringify(item));
    }
    throw error;
  }
  return { restored: entries.length };
}
