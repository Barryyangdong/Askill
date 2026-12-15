import { useCallback, useState } from "react";

import { readDraft, writeDraft } from "./draftStore.ts";

/**
 * 会自己保管草稿的输入框状态，用法和 `useState("")` 一样：`const [text, setText, clear] = useDraft("observation-new")`。
 * 刷新、页面重开后回来，没提交的字还在（规则见 draftStore.ts）。提交成功后 `setText("")` 或 `clear()` 就删掉草稿。
 * key 在全站要唯一；针对某一条记录的输入框把记录编号拼进 key。传 null = 不保管，就是普通的 useState。
 */
export function useDraft(key: string | null, initial = ""): [string, (text: string) => void, () => void] {
  const [value, setValue] = useState(() => (key ? readDraft(key) : "") || initial);
  const set = useCallback((text: string) => {
    setValue(text);
    if (key) writeDraft(key, text);
  }, [key]);
  const clear = useCallback(() => set(""), [set]);
  return [value, set, clear];
}
